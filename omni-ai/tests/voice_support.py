"""Builders for the voice-note tests: tiny Ogg files whose length is known."""

import struct


def _page(granule: int, data: bytes, *, header_type: int = 0, seq: int = 0) -> bytes:
    segments = []
    rest = len(data)
    while rest >= 255:
        segments.append(255)
        rest -= 255
    segments.append(rest)
    return (
        b"OggS"
        + bytes([0, header_type])
        + struct.pack("<q", granule)
        + struct.pack("<I", 1)
        + struct.pack("<I", seq)
        + b"\x00\x00\x00\x00"
        + bytes([len(segments)])
        + bytes(segments)
        + data
    )


def ogg_opus(seconds: float, *, pre_skip: int = 312) -> bytes:
    """An Ogg/Opus file (WhatsApp voice notes) whose last page ends at ``seconds``."""
    head = b"OpusHead" + bytes([1, 1]) + struct.pack("<H", pre_skip) + struct.pack("<I", 16000)
    head += b"\x00\x00\x00"
    end = int(seconds * 48000) + pre_skip
    return (
        _page(0, head, header_type=2)
        + _page(0, b"OpusTags" + b"\x00" * 8, seq=1)
        + _page(end // 2, b"\x01" * 300, seq=2)
        + _page(end, b"\x02" * 40, header_type=4, seq=3)
    )


def ogg_vorbis(seconds: float, *, rate: int = 44100) -> bytes:
    head = b"\x01vorbis" + struct.pack("<I", 0) + bytes([1]) + struct.pack("<I", rate)
    head += b"\x00" * 13
    return _page(0, head, header_type=2) + _page(int(seconds * rate), b"\x03" * 50, seq=1)
