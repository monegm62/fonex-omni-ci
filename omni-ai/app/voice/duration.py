"""How long a voice note is, before any engine sees it.

WhatsApp voice notes are Ogg/Opus: their length is read from the Ogg pages in pure Python.
The sender controls the page positions, and the length bounds the cloud minutes, so it is the
longer of the last page's granule position (minus Opus pre-skip, at 48 kHz) and the durations
of all the Opus packets, chained streams included. Ogg/Vorbis uses the granule position with the
stream's own rate. Any other container (MP3, M4A, AMR) is measured with PyAV
when the optional ``voice`` extra is installed; otherwise the length is unknown (``None``).
"""

import io
import struct
from typing import Any

OGG_MAGIC = b"OggS"
PAGE_HEADER_BYTES = 27
OPUS_RATE = 48_000


def probe_seconds(audio: bytes) -> float | None:
    seconds = _ogg_seconds(audio)
    if seconds is not None:
        return seconds
    return _pyav_seconds(audio)


def _ogg_seconds(audio: bytes) -> float | None:
    if not audio.startswith(OGG_MAGIC) or len(audio) < PAGE_HEADER_BYTES:
        return None
    segment_count = audio[26]
    start = PAGE_HEADER_BYTES + segment_count
    head = audio[start : start + 19]
    if head.startswith(b"OpusHead") and len(head) >= 12:
        pre_skip = struct.unpack("<H", head[10:12])[0]
        rate, offset = OPUS_RATE, pre_skip
    elif head.startswith(b"\x01vorbis") and len(head) >= 16:
        rate, offset = struct.unpack("<I", head[12:16])[0], 0
    else:
        return None
    granule = _last_granule(audio)
    if rate <= 0:
        return None
    seconds = max(0, (granule or 0) - offset) / rate
    if rate == OPUS_RATE and head.startswith(b"OpusHead"):
        seconds = max(seconds, _opus_packet_seconds(audio))
    return seconds or None


def _opus_packet_seconds(audio: bytes) -> float:
    """The sum of every Opus packet's duration, from its first byte or two (RFC 6716 §3.1)."""
    total_ms, at, continued = 0.0, 0, False
    while (at := audio.find(OGG_MAGIC, at)) >= 0 and at + PAGE_HEADER_BYTES <= len(audio):
        lacing = audio[at + PAGE_HEADER_BYTES : at + PAGE_HEADER_BYTES + audio[at + 26]]
        data = at + PAGE_HEADER_BYTES + len(lacing)
        for size in lacing:
            if not continued and size:
                total_ms += _opus_packet_ms(audio[data : data + min(size, 8)])
            continued = size == 255
            data += size
        at = max(data, at + 4)
    return total_ms / 1000


def _opus_packet_ms(packet: bytes) -> float:
    if not packet or packet.startswith((b"OpusHead", b"OpusTags")):
        return 0.0
    config, code = packet[0] >> 3, packet[0] & 3
    if config < 12:
        frame = (10.0, 20.0, 40.0, 60.0)[config & 3]
    elif config < 16:
        frame = (10.0, 20.0)[config & 1]
    else:
        frame = (2.5, 5.0, 10.0, 20.0)[config & 3]
    frames = (1, 2, 2, packet[1] & 0x3F if len(packet) > 1 else 0)[code]
    return min(frame * frames, 120.0)


def _last_granule(audio: bytes) -> int | None:
    """The granule of the last page that ends a packet (-1 marks a page that ends none)."""
    end = len(audio)
    while (at := audio.rfind(OGG_MAGIC, 0, end)) >= 0:
        raw = audio[at + 6 : at + 14]
        if len(raw) == 8:
            granule = int.from_bytes(raw, "little", signed=True)
            if granule >= 0:
                return granule
        end = at
    return None


def _pyav_seconds(audio: bytes) -> float | None:
    try:
        import av
    except ImportError:
        return None
    try:
        container: Any = av.open(io.BytesIO(audio))
    except Exception:  # noqa: BLE001 - any unreadable file is "unknown length"
        return None
    try:
        duration = container.duration
        return float(duration) / 1_000_000 if duration else None
    finally:
        container.close()
