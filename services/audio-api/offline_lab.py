"""Offline synthetic experiments only. No API routes, external media or model downloads."""
from base64 import b64encode
from dataclasses import dataclass
from hashlib import sha256
import json
from pathlib import Path
from uuid import uuid4

import numpy as np

from app.audio_engine import (WavAudio, analyze, decode_pcm_wav, encode_pcm16_wav,
                              reference_profile, restore_to_reference, to_mono)

RATE = 16000
TAPS = 33


def audio(samples):
    x = np.asarray(samples, dtype=np.float32)
    if x.ndim == 1:
        x = x[:, None]
    return WavAudio(x, RATE, x.shape[1], 2)


def ingest(data: bytes):
    # A deliberately narrow benchmark format, with bounded allocation.
    if not 44 <= len(data) <= 44 + 30 * RATE * 4 or int.from_bytes(data[4:8], "little") != len(data)-8:
        raise ValueError("Invalid or oversized RIFF")
    if data[12:16] != b"fmt " or data[16:20] != (16).to_bytes(4, "little") or data[36:40] != b"data":
        raise ValueError("Canonical PCM WAV required")
    if int.from_bytes(data[40:44], "little") != len(data)-44:
        raise ValueError("Truncated PCM")
    wav = decode_pcm_wav(data)
    if (wav.sample_rate != RATE or not RATE//2 <= len(wav.samples) <= 30*RATE
            or wav.samples.size*2 != len(data)-44
            or int.from_bytes(data[32:34], "little") != wav.channels*2
            or int.from_bytes(data[28:32], "little") != RATE*wav.channels*2):
        raise ValueError("Expected 0.5–30 s of 16 kHz PCM16")
    return wav


def center_stem(wav):
    # Mid-channel estimate cancels opposite-phase side content only.
    x = to_mono(wav)
    x -= x.mean()
    if np.sqrt(np.mean(x*x)) < 0.003:
        raise ValueError("No usable center signal")
    return audio(x)


def describe(wav):
    x = to_mono(wav).astype(float)
    frames = np.lib.stride_tricks.sliding_window_view(x, 800)[::320]
    levels = 10*np.log10(np.mean(frames**2, axis=1)+1e-12)
    pitches = []
    for frame, level in zip(frames, levels):
        if level < -50:
            continue
        frame = frame-frame.mean()
        corr = np.correlate(frame, frame, "full")[len(frame)-1:]
        # First strong local maximum over approximately 70–800 Hz.
        peaks = np.where((corr[20:229] > corr[19:228]) & (corr[20:229] >= corr[21:230])
                         & (corr[20:229] > .55*corr[0]))[0]
        if len(peaks):
            pitches.append(RATE/(20+int(peaks[0])))
    quality = analyze(wav)
    quality.pop("training_readiness")  # A level heuristic cannot establish training suitability.
    return {**quality, **reference_profile(wav),
            "pitch_hz": round(float(np.median(pitches)), 2) if pitches else None,
            "voiced_fraction": round(len(pitches)/len(frames), 3),
            "dynamic_range_db": round(float(np.ptp(np.percentile(levels, [10,90]))), 2)}


@dataclass(frozen=True)
class Scope:
    organization: str
    artist: str
    authorization: str


@dataclass(frozen=True)
class Profile:
    scope: Scope
    references: tuple[str, ...]
    version: str
    taps: tuple[float, ...]


def windows(x):
    return np.lib.stride_tricks.sliding_window_view(np.pad(x,TAPS//2), TAPS)


class SyntheticLab:
    """In-memory fixture catalog. Scope checks simulate, never replace, server authorization."""
    def __init__(self):
        self._records = {}
        self._active = set()
        self._profiles = {}

    def register(self, scope, recording, purpose, data):
        if not all((scope.organization, scope.artist, scope.authorization, recording)):
            raise ValueError("Missing fixture identity")
        if recording in self._records or purpose not in ("history", "current"):
            raise ValueError("Invalid recording or purpose")
        wav = ingest(data)
        stem = center_stem(wav)
        if purpose == "history" and (np.max(abs(wav.samples)) >= .999 or
                                     describe(stem)["voiced_fraction"] < .5):
            raise ValueError("Unusable reference")
        self._records[recording] = (scope, purpose, bytes(data))
        self._active.add(recording)

    def revoke(self, recording):
        self._active.discard(recording)

    def read(self, scope, recording, purpose):
        if recording not in self._active or self._records[recording][:2] != (scope, purpose):
            raise PermissionError("Recording unavailable for this scope")
        return center_stem(ingest(self._records[recording][2]))

    def fit(self, scope, references):
        ids = tuple(sorted(references))
        if not 1 <= len(ids) <= 8 or len(set(ids)) != len(ids):
            raise ValueError("Select 1–8 unique references")
        rng = np.random.default_rng(711)
        gram = np.eye(TAPS)*.01
        rhs = np.zeros(TAPS)
        version = sha256(repr(("ridge-v1", scope, ids)).encode())
        seen = set()
        for key in ids:
            clean = to_mono(self.read(scope, key, "history")).astype(float)
            digest = sha256(clean.tobytes()).digest()
            if digest in seen:
                raise ValueError("Duplicate reference content")
            seen.add(digest)
            version.update(digest)
            # Supervised least squares on artificially corrupted historical audio.
            noisy = clean + rng.normal(0,.045,len(clean))
            for block, target in zip(np.array_split(windows(noisy), 8), np.array_split(clean, 8)):
                x = np.ascontiguousarray(block)
                gram += x.T @ x
                rhs += x.T @ target
        profile = Profile(scope, ids, version.hexdigest(), tuple(np.linalg.solve(gram,rhs)))
        self._profiles[profile.version] = profile
        return profile

    def infer(self, scope, profile, current):
        if profile.scope != scope or self._profiles.get(profile.version) != profile:
            raise PermissionError("Profile scope mismatch")
        refs = [self.read(scope, key, "history") for key in profile.references]
        source = self.read(scope, current, "current")
        reference = audio(np.concatenate([to_mono(w) for w in refs]))
        dsp, _ = restore_to_reference(source, reference, .6)
        learned = windows(to_mono(source)) @ np.asarray(profile.taps)
        return {"original":source, "dsp":dsp, "ridge":audio(np.clip(learned,-.98,.98))}


def synthetic(base, brightness, take, rate=RATE):
    t = np.arange(3*rate)/rate
    f0 = base*(1 + .022*np.sin(2*np.pi*5*t) + .025*take)
    phase = 2*np.pi*np.cumsum(f0)/rate
    envelope = .24 + .09*np.sin(2*np.pi*(1+.1*take)*t)
    return envelope*sum(np.sin(n*phase)/n**brightness for n in range(1,9))


def listening_room(directory, report):
    template = Path(__file__).with_name("listening_room.html").read_text(encoding="utf8")
    logo = Path(__file__).resolve().parents[2]/"public"/"evolve-ai-vocal-logo.png"
    image = b64encode(logo.read_bytes()).decode("ascii")
    sections = []
    for i, metrics in enumerate(report.values()):
        folder = f"fixture-{i}"
        buttons = []
        for name, label in [("mix","Stereo mix"), ("original","Original"), ("dsp","DSP"),
                            ("ridge","Learned"), ("target","Target")]:
            score = metrics["comparison"].get(name)
            detail = f'{score["snr_db"]:.2f} dB' if score else ("Clean" if name=="target" else "Input")
            pressed = "true" if name=="original" else "false"
            buttons.append(f'<button aria-pressed="{pressed}" data-path="{folder}/{name}.wav">'
                           f'{label}<span>{detail}</span></button>')
        sections.append(f'<section><h2>Synthetic voice {i+1}</h2><div class="choices">{"".join(buttons)}</div>'
                        f'<audio controls loop preload="metadata" src="{folder}/original.wav"></audio></section>')
    html = template.replace("LOGO_SLOT",f'<img alt="Evolve AI Vocal" src="data:image/png;base64,{image}">')
    (directory/"index.html").write_text(html.replace("SECTIONS_SLOT","".join(sections)),encoding="utf8")


def benchmark(directory):
    lab = SyntheticLab()
    report = {}
    for index, (base, brightness) in enumerate([(165,1.6),(260,1.1)]):
        artist = f"fixture-{index}"
        scope = Scope("studio",artist,"synthetic-"+artist)
        keys = []
        for take in (0,1):
            key = f"{artist}-history-{take}"
            keys.append(key)
            lab.register(scope,key,"history",encode_pcm16_wav(audio(synthetic(base,brightness,take))))
        profile = lab.fit(scope,keys)
        clean = synthetic(base,brightness,3)
        # Held-out take and independent noise. The clean target is evaluation-only.
        noisy = clean + np.random.default_rng(91+index).normal(0,.045,len(clean))
        side = .08*np.sin(2*np.pi*930*np.arange(len(clean))/RATE)
        mix = encode_pcm16_wav(audio(np.column_stack((noisy+side,noisy-side))))
        lab.register(scope,artist,"current",mix)
        outputs = lab.infer(scope,profile,artist)
        folder = directory / artist
        folder.mkdir()
        (folder/"mix.wav").write_bytes(mix)
        (folder/"target.wav").write_bytes(encode_pcm16_wav(audio(clean)))
        scores = {}
        for name, wav in outputs.items():
            data = encode_pcm16_wav(wav)
            (folder/(name+".wav")).write_bytes(data)
            rendered = ingest(data)
            mse = np.mean((clean-to_mono(rendered))**2)
            scores[name] = {**describe(rendered),"snr_db":round(float(10*np.log10(np.mean(clean**2)/max(mse,1e-12))),2)}
        report[artist] = {"profile":profile.version,"references":keys,
                          "reference_features":[describe(lab.read(scope,k,"history")) for k in keys],
                          "comparison":scores}
    (directory/"comparison.json").write_text(json.dumps(report,indent=2,allow_nan=False),encoding="utf8")
    listening_room(directory, report)
    return report


if __name__ == "__main__":
    root = Path(__file__).resolve().parents[2]/"build"
    root.mkdir(exist_ok=True)
    output = root / ("synthetic-"+uuid4().hex[:12])
    output.mkdir()
    print(output)
    for artist, result in benchmark(output).items():
        print(artist, {k:v["snr_db"] for k,v in result["comparison"].items()})
