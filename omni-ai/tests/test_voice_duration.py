"""How long a voice note is, measured before it reaches an engine (Phase 7 voice add-on)."""

import sys
import types

import pytest
from voice_support import ogg_opus, ogg_vorbis

from app.voice.duration import probe_seconds


def test_reads_the_length_of_a_whatsapp_ogg_opus_note() -> None:
    assert probe_seconds(ogg_opus(12.5)) == pytest.approx(12.5, abs=0.01)


def test_reads_the_length_of_an_ogg_vorbis_file() -> None:
    assert probe_seconds(ogg_vorbis(3.0)) == pytest.approx(3.0, abs=0.01)


def test_skips_a_last_page_that_ends_no_packet() -> None:
    audio = ogg_opus(7.0) + b"OggS" + bytes([0, 4]) + (-1).to_bytes(8, "little", signed=True)
    assert probe_seconds(audio + b"\x00" * 13) == pytest.approx(7.0, abs=0.01)


def test_unknown_format_without_pyav_is_unknown(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setitem(sys.modules, "av", None)
    assert probe_seconds(b"ID3\x03not an ogg file") is None


def test_uses_pyav_for_other_formats_when_installed(monkeypatch: pytest.MonkeyPatch) -> None:
    opened: list[object] = []

    class Container:
        duration = 61_500_000  # microseconds

        def close(self) -> None:
            opened.append("closed")

    fake_av = types.SimpleNamespace(open=lambda source: Container())
    monkeypatch.setitem(sys.modules, "av", fake_av)
    assert probe_seconds(b"ID3 mp3 bytes") == pytest.approx(61.5)
    assert opened == ["closed"]


def test_pyav_that_cannot_read_the_file_gives_unknown(monkeypatch: pytest.MonkeyPatch) -> None:
    def broken(source: object) -> object:
        raise ValueError("invalid data")

    monkeypatch.setitem(sys.modules, "av", types.SimpleNamespace(open=broken))
    assert probe_seconds(b"garbage") is None


def test_truncated_ogg_header_is_unknown(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setitem(sys.modules, "av", None)
    assert probe_seconds(b"OggS\x00\x02") is None


def _opus_second() -> bytes:
    """Fifty 20 ms Opus packets (TOC 0x08: SILK, one frame), on pages of 50."""
    packets = [b"\x08\x00\x00"] * 50
    return b"OggS" + bytes([0, 0]) + bytes(20) + bytes([50]) + bytes([3] * 50) + b"".join(packets)


def test_a_forged_end_position_does_not_shorten_the_note() -> None:
    # The sender controls the page positions: the packets themselves give the real length.
    tail = b"OggS" + bytes([0, 4]) + (0).to_bytes(8, "little") + bytes(12) + b"\x00"
    audio = ogg_opus(0.0) + _opus_second() * 400 + tail
    assert probe_seconds(audio) == pytest.approx(400.0, abs=1.0)


def test_chained_streams_are_all_counted() -> None:
    audio = ogg_opus(0.0) + _opus_second() * 400 + ogg_opus(1.0)
    assert probe_seconds(audio) == pytest.approx(400.0, abs=1.0)


def test_headers_alone_have_no_length(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setitem(sys.modules, "av", None)
    assert probe_seconds(ogg_opus(0.0)[:47]) is None
