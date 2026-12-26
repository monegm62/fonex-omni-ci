"""Every kind of sound a customer can send is still read (app/voice/service.py, CONTENT types).

Needs the voice packages, so CI runs it inside the voice image, where the GPL encoders of `av` are
replaced (scripts/drop_gpl_encoders.sh).
"""

import io
import struct

import pytest

from app.voice import media

av = pytest.importorskip("av")
np = pytest.importorskip("numpy")
SECONDS = 2
RATE = 48000


def _encoded(container: str, codec: str, rate: int = RATE) -> bytes:
    out = io.BytesIO()
    tone = (np.sin(np.arange(SECONDS * rate) * 2 * np.pi * 440 / rate) * 12000).astype(np.int16)
    with av.open(out, "w", format=container) as file:
        stream = file.add_stream(codec, rate=rate, layout="mono")
        fifo = av.AudioFifo()
        frame = av.AudioFrame.from_ndarray(tone.reshape(1, -1), format="s16", layout="mono")
        frame.sample_rate = rate
        resampler = av.AudioResampler(stream.format, "mono", rate)
        for part in resampler.resample(frame):
            fifo.write(part)
        while (chunk := fifo.read(stream.frame_size or 1024, partial=True)) is not None:
            file.mux(stream.encode(chunk))
        file.mux(stream.encode(None))
    return out.getvalue()


def _amr(magic: bytes, frame_type: int, size: int) -> bytes:
    """FFmpeg only reads AMR: frames of 20 ms, each one byte with its type and then its bits."""
    frame = bytes([frame_type << 3 | 4]) + bytes(size)
    return magic + frame * (SECONDS * 50)


SAMPLES = {
    "ogg/opus (WhatsApp voice notes)": lambda: _encoded("ogg", "libopus"),
    "webm/opus (web chat)": lambda: _encoded("webm", "libopus"),
    "mp3": lambda: _encoded("mp3", "libmp3lame"),
    "m4a/aac (iPhone, Messenger)": lambda: _encoded("ipod", "aac"),
    "mp4/aac": lambda: _encoded("mp4", "aac"),
    "aac without a container": lambda: _encoded("adts", "aac"),
    "wav": lambda: _encoded("wav", "pcm_s16le"),
    "amr": lambda: _amr(b"#!AMR\n", 7, 31),
    "amr, wide": lambda: _amr(b"#!AMR-WB\n", 8, 60),
}


@pytest.mark.parametrize("name", SAMPLES)
def test_a_customers_sound_is_read(name: str) -> None:
    wave, seconds = media.decode_audio_16k_mono(SAMPLES[name](), 60)

    assert abs(seconds - SECONDS) < 0.15
    assert wave.dtype == np.float32
    if "amr" not in name:
        assert 0.1 < float(np.abs(wave).max()) <= 1.0


def test_faster_whisper_reads_them_too() -> None:
    audio = pytest.importorskip("faster_whisper.audio")

    assert abs(len(audio.decode_audio(io.BytesIO(SAMPLES["mp3"]()))) / 16000 - SECONDS) < 0.15


def test_damaged_sound_is_refused() -> None:
    from app.voice.engines import EngineError

    with pytest.raises(EngineError):
        media.decode_audio_16k_mono(b"RIFF" + struct.pack("<I", 99) + b"nothing", 60)
