from __future__ import annotations


def sniff_audio_format(data: bytes) -> str | None:
    """Identify an audio container from magic bytes, ignoring client-declared type."""
    head = data[:16]
    if head[:4] == b"RIFF" and head[8:12] == b"WAVE":
        return "wav"
    if head[:4] == b"fLaC":
        return "flac"
    if head[:4] == b"OggS":
        return "ogg"
    if head[4:8] == b"ftyp":
        return "mp4"
    if head[:3] == b"ID3":
        return "mp3"
    if len(head) >= 2 and head[0] == 0xFF and (head[1] & 0xE0) == 0xE0:
        # MPEG audio frame sync; layer bits 00 mean ADTS AAC.
        return "aac" if (head[1] & 0x06) == 0 else "mp3"
    return None
