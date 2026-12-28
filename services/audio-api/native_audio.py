"""Native, phase-preserving DSP. No resampling in the master signal path."""
import io
import numpy as np

EXPORTS = {"wav16":("WAV","PCM_16"), "wav24":("WAV","PCM_24"),
           "float":("WAV","FLOAT"), "flac":("FLAC","PCM_24")}


def read_native(raw):
    import soundfile as sf
    with sf.SoundFile(io.BytesIO(raw)) as f:
        if (f.format not in ("WAV","WAVEX","FLAC","AIFF") or f.channels not in (1,2)
                or f.samplerate not in (44100,48000,96000) or not f.samplerate<=len(f)<=30*f.samplerate
                or f.subtype not in ("PCM_16","PCM_24","PCM_32","FLOAT")):
            raise ValueError("Expected native PCM or FLAC")
        x = f.read(dtype="float64",always_2d=True)
        if len(x)!=len(f) or not np.isfinite(x).all() or np.max(abs(x))>1:
            raise ValueError("Check master levels and integrity")
        return x, f.samplerate


def encode(x, rate, kind):
    import soundfile as sf
    target = io.BytesIO()
    fmt, subtype = EXPORTS[kind]
    sf.write(target,x,rate,format=fmt,subtype=subtype)
    return target.getvalue()


def adaptive(x, rate, strength, reference):
    """Linked short-time spectral attenuation with a 16 kHz reference prior."""
    if strength==0:
        return x.copy()
    n = 1 << round(np.log2(rate*.046))
    hop = n//4
    win = np.hanning(n)
    # A soft prior over broad reference bands helps reject unrelated partials.
    ref = np.lib.stride_tricks.sliding_window_view(reference,1024)[::512]
    profile = np.mean(abs(np.fft.rfft(ref*np.hanning(1024))),axis=0)
    bins = np.fft.rfftfreq(n,1/rate)
    prior = np.interp(bins,np.fft.rfftfreq(1024,1/16000),profile)
    prior = np.minimum(1,np.sqrt(prior/(np.max(profile)*.02+1e-10)))
    prior[bins>7800] = 1
    padded = np.pad(x,((n,n),(0,0)))
    y = np.zeros_like(padded)
    norm = np.zeros(len(y))
    previous = np.ones(len(bins))
    tail = np.zeros(len(bins))
    for pos in range(0,len(y)-n+1,hop):
        sl = slice(pos,pos+n)
        block = padded[sl]
        spec = np.fft.rfft(block*win[:,None],axis=0)
        mag = np.sqrt(np.mean(abs(spec)**2,axis=1))
        floor = np.median(mag)
        noise = np.minimum(1,(floor/(mag+1e-9))**2)
        decay = np.clip((tail-mag)/(tail+1e-9),0,1)
        tail = np.maximum(mag,tail*.84)
        gain = np.clip(1-.72*noise-.24*decay-.32*(1-prior),.23,1)
        # Reduce processing around flattened peaks. Never replace missing samples.
        plateau = np.any((abs(np.diff(block,axis=0))<1e-7)&(abs(block[1:])>.05))
        if plateau:
            gain = .78+.22*gain
        previous = .45*previous+.55*gain
        y[sl] += np.fft.irfft(spec*previous[:,None],axis=0)*win[:,None]
        norm[sl] += win**2
    wet = y[n:-n]/norm[n:-n,None]
    mix = x+(wet-x)*(strength/100)
    return mix/max(1,float(np.max(abs(mix)))/.9999)
