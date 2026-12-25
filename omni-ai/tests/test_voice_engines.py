"""The transcription engines behind one interface (Phase 7 voice add-on): local faster-whisper
and the OpenAI transcription API."""

import sys
import types
from typing import Any

import httpx
import pytest

from app.voice.engines import (
    EngineError,
    EngineRejected,
    LocalWhisperEngine,
    NoteTooLong,
    OpenAITranscriptionEngine,
    local_engine_available,
)

# --- OpenAI -------------------------------------------------------------------------------


def openai_engine(handler: Any, **kwargs: Any) -> OpenAITranscriptionEngine:
    return OpenAITranscriptionEngine(
        "sk-test-1234", client=httpx.Client(transport=httpx.MockTransport(handler)), **kwargs
    )


def test_openai_sends_the_audio_and_returns_its_text() -> None:
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(200, json={"text": " عايز أرجّع الأوردر "})

    result = openai_engine(handler).transcribe(
        b"OggS-audio", filename="note.ogg", content_type="audio/ogg", max_seconds=300
    )
    assert result.text == "عايز أرجّع الأوردر"
    request = seen[0]
    assert str(request.url) == "https://api.openai.com/v1/audio/transcriptions"
    assert request.headers["authorization"] == "Bearer sk-test-1234"
    body = request.content
    assert b'name="model"' in body and b"gpt-4o-transcribe" in body
    assert b'filename="note.ogg"' in body and b"OggS-audio" in body


def test_openai_uses_the_workspace_model() -> None:
    seen: list[bytes] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request.content)
        return httpx.Response(200, json={"text": "ok"})

    openai_engine(handler, model="whisper-1").transcribe(
        b"a", filename="n.ogg", content_type="audio/ogg", max_seconds=60
    )
    assert b"whisper-1" in seen[0]


@pytest.mark.parametrize("code", [429, 500, 503])
def test_openai_busy_or_down_is_a_transient_error(code: int) -> None:
    engine = openai_engine(lambda r: httpx.Response(code, json={"error": {}}))
    with pytest.raises(EngineError):
        engine.transcribe(b"a", filename="n.ogg", content_type="audio/ogg", max_seconds=60)


@pytest.mark.parametrize("code", [400, 401, 403, 413])
def test_openai_refusal_is_permanent(code: int) -> None:
    engine = openai_engine(lambda r: httpx.Response(code, json={"error": {}}))
    with pytest.raises(EngineRejected):
        engine.transcribe(b"a", filename="n.ogg", content_type="audio/ogg", max_seconds=60)


def test_openai_unreachable_is_transient() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("no route")

    with pytest.raises(EngineError):
        openai_engine(handler).transcribe(
            b"a", filename="n.ogg", content_type="audio/ogg", max_seconds=60
        )


def test_openai_unreadable_answer_is_transient() -> None:
    engine = openai_engine(lambda r: httpx.Response(200, text="<html>"))
    with pytest.raises(EngineError):
        engine.transcribe(b"a", filename="n.ogg", content_type="audio/ogg", max_seconds=60)


def test_openai_without_a_key_is_refused() -> None:
    with pytest.raises(EngineRejected):
        OpenAITranscriptionEngine("")


# --- local faster-whisper (a stand-in module; the real package is an optional extra) -------


class FakeWhisperModel:
    instances: list["FakeWhisperModel"] = []

    def __init__(self, name: str, **kwargs: Any) -> None:
        self.name = name
        self.kwargs = kwargs
        self.decoded = False
        FakeWhisperModel.instances.append(self)

    def transcribe(self, audio: Any, **kwargs: Any) -> tuple[Any, Any]:
        self.audio = audio.read()
        self.options = kwargs
        info = types.SimpleNamespace(duration=self.duration, language="ar")

        def segments() -> Any:
            self.decoded = True
            yield types.SimpleNamespace(text=" السلام عليكم ")
            yield types.SimpleNamespace(text=" عايز أسأل عن طلبي")

        return segments(), info

    duration = 14.0


@pytest.fixture()
def fake_whisper(monkeypatch: pytest.MonkeyPatch) -> type[FakeWhisperModel]:
    FakeWhisperModel.instances = []
    FakeWhisperModel.duration = 14.0
    module = types.SimpleNamespace(WhisperModel=FakeWhisperModel)
    monkeypatch.setitem(sys.modules, "faster_whisper", module)
    LocalWhisperEngine.clear_cache()
    return FakeWhisperModel


def local() -> LocalWhisperEngine:
    return LocalWhisperEngine(
        model_name="large-v3", compute_type="int8", device="cpu", cpu_threads=4
    )


def test_local_joins_the_segments(fake_whisper: type[FakeWhisperModel]) -> None:
    result = local().transcribe(b"ogg", filename="n.ogg", content_type="audio/ogg", max_seconds=300)
    assert result.text == "السلام عليكم عايز أسأل عن طلبي"
    assert result.seconds == 14.0
    assert result.language == "ar"
    model = fake_whisper.instances[0]
    assert model.name == "large-v3"
    assert model.kwargs == {"device": "cpu", "compute_type": "int8", "cpu_threads": 4}
    assert model.audio == b"ogg"
    assert model.options["vad_filter"] is True


def test_local_loads_the_model_once(fake_whisper: type[FakeWhisperModel]) -> None:
    for _ in range(3):
        local().transcribe(b"x", filename="n.ogg", content_type="audio/ogg", max_seconds=300)
    assert len(fake_whisper.instances) == 1


def test_local_stops_before_decoding_a_note_over_the_limit(
    fake_whisper: type[FakeWhisperModel],
) -> None:
    fake_whisper.duration = 400.0
    with pytest.raises(NoteTooLong):
        local().transcribe(b"x", filename="n.ogg", content_type="audio/ogg", max_seconds=300)
    assert fake_whisper.instances[0].decoded is False


def test_local_crash_is_transient(
    fake_whisper: type[FakeWhisperModel], monkeypatch: pytest.MonkeyPatch
) -> None:
    def boom(self: Any, audio: Any, **kwargs: Any) -> Any:
        raise RuntimeError("Invalid data found when processing input")

    monkeypatch.setattr(FakeWhisperModel, "transcribe", boom)
    with pytest.raises(EngineError):
        local().transcribe(b"x", filename="n.ogg", content_type="audio/ogg", max_seconds=300)


def test_local_is_available_only_with_the_package(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setitem(sys.modules, "faster_whisper", None)
    assert local_engine_available() is False
    monkeypatch.setitem(sys.modules, "faster_whisper", types.SimpleNamespace(WhisperModel=object))
    assert local_engine_available() is True


def test_local_without_the_package_is_rejected(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setitem(sys.modules, "faster_whisper", None)
    LocalWhisperEngine.clear_cache()
    with pytest.raises(EngineRejected):
        local().transcribe(b"x", filename="n.ogg", content_type="audio/ogg", max_seconds=300)


def fake_av(seconds: int, pulled: list[int], opened: list[Any] | None = None) -> Any:
    """A stand-in for PyAV that streams one-second frames and counts the ones decoded."""

    class Container:
        def decode(self, **_kw: Any) -> Any:
            for i in range(seconds):
                pulled.append(i)
                yield types.SimpleNamespace(samples=48_000, sample_rate=48_000)

        def close(self) -> None:
            pass

    def open_(_file: Any, **kwargs: Any) -> Container:
        if opened is not None:
            opened.append(kwargs)
        return Container()

    return types.SimpleNamespace(open=open_)


def test_local_stops_decoding_at_the_limit_before_whisper_sees_the_file(
    fake_whisper: type[FakeWhisperModel], monkeypatch: pytest.MonkeyPatch
) -> None:
    pulled: list[int] = []
    monkeypatch.setitem(sys.modules, "av", fake_av(36_000, pulled))  # a ten hour "MP3"

    with pytest.raises(NoteTooLong):
        local().transcribe(b"x", filename="n.mp3", content_type="audio/mpeg", max_seconds=300)

    assert len(pulled) == 301
    assert not hasattr(fake_whisper.instances[0], "audio")


def test_local_transcribes_a_note_within_the_limit(
    fake_whisper: type[FakeWhisperModel], monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setitem(sys.modules, "av", fake_av(14, []))

    result = local().transcribe(b"x", filename="n.mp3", content_type="audio/mpeg", max_seconds=300)

    assert result.seconds == 14.0


def test_the_length_check_opens_a_file_as_faster_whisper_does(
    fake_whisper: type[FakeWhisperModel], monkeypatch: pytest.MonkeyPatch
) -> None:
    opened: list[Any] = []
    monkeypatch.setitem(sys.modules, "av", fake_av(1, [], opened))

    local().transcribe(b"x", filename="n.mp3", content_type="audio/mpeg", max_seconds=300)

    # A tag that is not UTF-8 must not make the check give up on a file Whisper will decode.
    assert opened == [{"mode": "r", "metadata_errors": "ignore"}]


def test_the_default_model_fits_a_small_server() -> None:
    from app.config import Settings

    assert Settings().omni_ai_whisper_model == "small"
