"""Development-only, operator-approved test excerpts. No hosted data source."""
import base64
import hashlib
import io
import json
import os
from studio_vault import archive, job, observe, vault, log
from native_audio import EXPORTS, adaptive, encode, read_native
from pathlib import Path
from datetime import date
from time import perf_counter

import numpy as np
from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile
from fastapi.responses import Response, JSONResponse

from app.security import poc_user
from app.settings import get_settings
from offline_lab import RATE, Scope, SyntheticLab, audio, describe, encode_pcm16_wav, to_mono

router = APIRouter(prefix="/v1/poc/studio")
formats = {"wav":"wav", "flac":"flac", "mp3":"mp3", "m4a":"mov", "aif":"aiff", "aiff":"aiff"}


def digest(data):
    return hashlib.sha256(data).hexdigest()


def decode(data, filename):
    import av
    kind = formats.get(Path(filename).suffix.lower()[1:])
    if not kind or not 32 <= len(data) <= 24*1024**2:
        raise ValueError("Unsupported format or size")
    if kind == "wav" and (data[:4] != b"RIFF" or int.from_bytes(data[4:8],"little")+8 != len(data)):
        raise ValueError("Incomplete WAV")
    if kind == "aiff" and (data[:4] != b"FORM" or int.from_bytes(data[4:8],"big")+8 != len(data)):
        raise ValueError("Incomplete AIFF")
    with av.open(io.BytesIO(data), options={"protocol_whitelist":"pipe", "format_whitelist":"wav,flac,mp3,mov,aiff"}) as container:
        if kind not in container.format.name.split(",") or len(container.streams)!=1 or len(container.streams.audio)!=1:
            raise ValueError("Unexpected container")
        stream = container.streams.audio[0]
        codec = stream.codec_context
        rate, channels = codec.sample_rate, codec.channels
        if not 16000 <= rate <= 192000 or channels not in (1,2):
            raise ValueError("Unsupported sample layout")
        if not (codec.name.startswith("pcm_") if kind in ("wav","aiff") else
                codec.name in ({"aac","alac"} if kind=="mov" else {"flac"} if kind=="flac" else {"mp3","mp3float"})):
            raise ValueError("Unexpected codec")
        resample = av.AudioResampler(format="fltp",layout="mono",rate=RATE)
        parts, count = [], 0
        for frame in container.decode(stream):
            count += frame.samples
            if frame.is_corrupt or frame.sample_rate != rate or count > rate*30:
                raise ValueError("Corrupt or long recording")
            parts.extend(f.to_ndarray().ravel() for f in resample.resample(frame))
        parts.extend(f.to_ndarray().ravel() for f in resample.resample(None))
        if count < rate or (stream.duration and abs(float(stream.duration*stream.time_base)-count/rate)>.15):
            raise ValueError("Unexpected recording length")
        x = np.concatenate(parts)
        if not np.isfinite(x).all() or np.std(x)<.003 or np.max(abs(x))>1.01:
            raise ValueError("Invalid levels")
        return audio(x), dict(rate=rate, channels=channels, codec=codec.name, sha256=digest(data))


def neural(x, refs, store=None, version=None):
    # Train a small nonlinear spectral autoencoder on clean historical frames.
    # Predict a bounded gain envelope, keeping the current complex phase.
    win = np.hanning(512)
    def frames(y):
        return np.lib.stride_tricks.sliding_window_view(np.pad(y,512),512)[::128]*win
    def features(m):
        return np.log1p(m / (np.mean(m,axis=1,keepdims=True)+1e-6))
    rng = np.random.default_rng(701)
    w = rng.normal(0,.065,(257,48))
    cached = None
    if store is not None:
        store.execute("CREATE TABLE IF NOT EXISTS neural(version TEXT PRIMARY KEY, weights BLOB NOT NULL)")
        cached = store.execute("SELECT weights FROM neural WHERE version=?", (version,)).fetchone()
    if cached:
        readout = np.frombuffer(cached[0],dtype="<f8").reshape(48,257)
    else:
        clean = features(abs(np.fft.rfft(frames(refs)[::3])))
        h = np.tanh((clean+rng.normal(0,.08,clean.shape))@w)
        readout = np.linalg.solve(h.T@h+.15*np.eye(48), h.T@clean)
        if store is not None:
            store.execute("INSERT OR IGNORE INTO neural VALUES(?,?)", (version,readout.astype("<f8").tobytes()))
    spec = np.fft.rfft(frames(x))
    z = features(abs(spec))
    estimate = np.tanh(z@w)@readout
    gain = np.exp(np.clip((estimate-z)*.45,-.45,.22))
    gain = (gain + np.vstack([gain[:1],gain[:-1]]) + np.vstack([gain[1:],gain[-1:]]))/3
    y = np.zeros(len(x)+1024)
    norm = np.zeros_like(y)
    for i, frame in enumerate(np.fft.irfft(spec*gain)):
        sl = slice(i*128,i*128+512)
        y[sl] += frame*win
        norm[sl] += win**2
    return (y/np.maximum(norm,1e-8))[512:-512]


def grants(user, sync=True):
    settings = get_settings()
    path = os.getenv("STUDIO_TEST_CATALOG")
    if (not path or settings.app_env!="development" or user.aal!="aal2"
            or str(user.id) not in settings.poc_test_user_ids):
        raise HTTPException(403,"Local test catalog requires explicit access and MFA.")
    try:
        root = Path(path).resolve()
        if root.is_relative_to(Path(__file__).resolve().parents[2]):
            raise HTTPException(403,"Keep the private fixture catalog outside the application tree.")
        rows = json.loads(root.read_text(encoding="utf-8-sig"))
        allowed = {}
        seen = set()
        for a in rows:
            if a["user"] != str(user.id):
                continue
            active = (a["consent"] is True and a["test_only"] is True
                      and all(a[k] for k in ("organization","artist","authorization"))
                      and date.fromisoformat(a["expires"]) >= date.today())
            key = digest(json.dumps([a[k] for k in ("organization","artist","authorization")]).encode())
            if key in seen:
                raise ValueError()
            seen.add(key)
            if sync:
                with vault(root.parent,key,user.id) as db:
                    observe(db,a,active)
            if not active:
                continue
            allowed[key] = a
        return root.parent, allowed
    except (OSError,ValueError,KeyError,TypeError):
        raise HTTPException(403,"Check the local authorization catalog.")


def eligible(r):
    return r["approved"] is True and r["track"]=="isolated"


@router.get("")
def roster(user=Depends(poc_user)):
    _, rows = grants(user)
    return JSONResponse([dict(id=k,name=a["artist"],export=a["export"] is True,
        refs=[dict(id=r["sha256"], year=r["year"],name=r["name"]) for r in a["references"] if eligible(r)])
        for k,a in rows.items()], headers={"Cache-Control":"no-store"})


def preview(wav):
    x = to_mono(wav)
    spectrum = np.mean(abs(np.fft.rfft(x[:len(x)//512*512].reshape(-1,512)*np.hanning(512))),axis=0)
    envelope = np.convolve(spectrum,np.ones(9)/9,mode="same")
    metrics = describe(wav)
    metrics["resonance_band_hz"] = round((16+int(np.argmax(envelope[16:129])))*RATE/512)
    return dict(metrics=metrics, peaks=[round(float(np.max(abs(p))),3) for p in np.array_split(x,180)],
                wav=base64.b64encode(encode_pcm16_wav(wav)).decode())


@router.post("")
def process(delivery: str=Form("review"), artist: str=Form(), refs: list[str]=Form(), mode: str=Form(), strength: int=Form(ge=0,le=100),
            action: str=Form(), current: UploadFile | None=File(None),
            source_hash: str=Form(""), user=Depends(poc_user)):
    start = perf_counter()
    root, rows = grants(user)
    a = rows.get(artist)
    if (not a or action not in ("analyze","restore","export","listen","reference_check") or mode not in ("ridge","dsp","neural","native")
            or mode not in a["processors"] or action in ("restore","export","listen") and a["export"] is not True):
        raise HTTPException(403,"Artist, processor or export permission unavailable.")
    if delivery!="review" and (mode!="native" or delivery not in EXPORTS):
        raise HTTPException(400,"Native exports require the native adaptive DSP processor.")
    if current is None:
        entry = next((r for r in a["current"] if eligible(r) and r["sha256"]==source_hash),None)
        if not entry:
            raise HTTPException(403,"Current take is not authorized.")
        with vault(root,artist,user.id) as db:
            cached = db.execute("SELECT bytes FROM masters WHERE purpose='current' AND hash=?",
                                (source_hash,)).fetchone()
        if not cached or digest(cached[0])!=source_hash:
            raise HTTPException(400,"Processing copy unavailable. Analyze the file again.")
        raw,filename = cached[0],entry["file"]
    else:
        raw = current.file.read(24*1024**2+1)
        filename = current.filename or ""
    if not any(eligible(r) and r["sha256"]==digest(raw) for r in a["current"]):
        raise HTTPException(403,"Select an approved isolated current take for this artist.")
    choices = {r["sha256"]:r for r in a["references"] if eligible(r)}
    if not 1<=len(refs)<=4 or len(set(refs))!=len(refs) or not set(refs)<=choices.keys() or digest(raw) in refs:
        raise HTTPException(403,"Choose one to four distinct approved references.")
    version = digest(json.dumps(["studio-v2",artist,mode,sorted(refs)]).encode())
    with vault(root,artist,user.id) as db:
        if action in ("listen","reference_check"):
            if grants(user,False)!=(root,rows):
                raise HTTPException(403,"Playback permission changed.")
            with db:
                log(db,"playback",version)
            return JSONResponse({"allowed":True},headers={"Cache-Control":"no-store"})
        with job(db,action,version,digest(raw),refs) as ident:
            if grants(user,False)!=(root,rows):
                raise HTTPException(403,"Authorization changed.")
            return render(db,ident,version,raw,filename,a,root,refs,choices,
                          mode,action,strength,delivery,user,rows,start)


def render(db,ident,version,raw,filename,a,root,refs,choices,mode,action,strength,delivery,user,rows,start):
    try:
        source, info = decode(raw,filename)
        archive(db,raw,"current")
        if mode=="native":
            master, rate = read_native(raw)
        lab = SyntheticLab()
        scope = Scope(a["organization"],a["artist"],a["authorization"])
        history = []
        for key in sorted(refs):
            path = (root/choices[key]["file"]).resolve()
            if not path.is_relative_to(root) or path.stat().st_size>24*1024**2:
                raise ValueError()
            data = path.read_bytes()
            if digest(data)!=key:
                raise ValueError()
            wav,_ = decode(data,path.name)
            archive(db,data,"history")
            lab.register(scope,key,"history",encode_pcm16_wav(wav))
            history.append(wav)
        x = to_mono(source)
        result = dict(version=version,job=ident,info=info,original=preview(source),
                      history={k:preview(v) for k,v in zip(sorted(refs),history)})
        if action!="analyze":
            reference = np.concatenate([to_mono(w) for w in history])
            if mode=="native":
                full = adaptive(master,rate,strength,reference)
                # Review conversion happens only after the native signal path.
                output,_ = decode(encode(full,rate,"float"),"review.wav")
                if delivery!="review":
                    payload = encode(full,rate,delivery)
            else:
                if mode=="neural":
                    wet = neural(x,reference,db,version)
                else:
                    profile = lab.fit(scope,refs)
                    lab.register(scope,"current","current",encode_pcm16_wav(source))
                    wet = to_mono(lab.infer(scope,profile,"current")[mode])
                y = x+(wet-x)*(strength/100)
                if not np.isfinite(y).all():
                    raise ValueError()
                output = audio(y/max(1,float(np.max(abs(y)))/.999))
            result["restored"] = preview(output)
            if action=="restore":
                result["matched"] = match_levels(x,to_mono(output))
            if action=="export" and delivery=="review":
                payload = encode_pcm16_wav(output)
    except (ValueError,OSError,RuntimeError,IndexError,OverflowError):
        raise HTTPException(400,"Check approval and integrity. Use 1–30 s up to 24 MiB. Native DSP needs 44.1, 48 or 96 kHz PCM WAV, AIFF or FLAC.")
    if grants(user,False)!=(root,rows):
        raise HTTPException(403,"Permissions changed. Reload Studio.")
    headers = {"Cache-Control":"no-store","X-Studio-Job":ident}
    if action=="export":
        return Response(payload,media_type="audio/flac" if delivery=="flac" else "audio/wav",headers=headers)
    result["ms"] = round((perf_counter()-start)*1000)
    return JSONResponse(result,headers=headers)


def match_levels(*signals):
    # Equal full-clip RMS, no boost. Shared peak margin for quantization.
    levels = [float(np.sqrt(np.mean(x.astype(float)**2))) for x in signals]
    if min(levels)<1e-6:
        raise ValueError("Insufficient listening level")
    target = min(levels)*.95
    return [base64.b64encode(encode_pcm16_wav(audio(x*(target/rms)))).decode()
            for x,rms in zip(signals,levels)]
