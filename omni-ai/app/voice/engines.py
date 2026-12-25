"""Speech-to-text engines behind one interface (Phase 7 voice add-on, wayfinder #27).

- ``LocalWhisperEngine``: faster-whisper on this server (default). The package is the optional
  ``voice`` extra (``pip install .[voice]``); it decodes OGG/Opus, MP3, M4A and AMR with PyAV's
  bundled FFmpeg libraries, so no system ``ffmpeg`` is needed. One model per worker process,
  shared by every workspace.
- ``OpenAITranscriptionEngine``: OpenAI's ``/v1/audio/transcriptions`` with the workspace's own
  key. More cloud engines can be added by implementing ``TranscriptionEngine``.

``EngineError`` is transient (retry); ``EngineRejected`` and ``NoteTooLong`` are final.
"""

import importlib
import importlib.util
import io
import logging
import sys
import threading
from dataclasses import dataclass
from typing import Any, Protocol

import httpx
from celery.exceptions import SoftTimeLimitExceeded

log = logging.getLogger(__name__)

OPENAI_BASE = "https://api.openai.com/v1"
DEFAULT_CLOUD_MODEL = "gpt-4o-transcribe"
CLOUD_TIMEOUT_SECONDS = 120.0
TRANSIENT_STATUS = frozenset({408, 409, 429})


class EngineError(Exception):
    """The engine failed in a way that may pass on a later try."""


class EngineRejected(Exception):
    """The engine refused the note or cannot run here; trying again will not help."""


class NoteTooLong(Exception):
    """The note is longer than the workspace's limit."""


class EngineTimedOut(EngineRejected):
    """A native engine exceeded its per-note deadline and was aborted cleanly."""


class EngineUnavailable(EngineError):
    """The local model could not be loaded (missing, or its download failed)."""


@dataclass(frozen=True)
class Transcript:
    text: str
    seconds: float | None
    language: str | None = None


class TranscriptionEngine(Protocol):
    name: str

    def transcribe(
        self, audio: bytes, *, filename: str, content_type: str, max_seconds: int
    ) -> Transcript: ...


def local_engine_available() -> bool:
    """Whether the package is installed, without importing it (the settings request asks)."""
    if "faster_whisper" in sys.modules:
        return sys.modules["faster_whisper"] is not None
    return importlib.util.find_spec("faster_whisper") is not None


class LocalWhisperEngine:
    name = "local"
    _models: dict[tuple[str, str, str, int], Any] = {}
    _lock = threading.Lock()

    def __init__(
        self, *, model_name: str, compute_type: str, device: str, cpu_threads: int
    ) -> None:
        self._key = (model_name, compute_type, device, cpu_threads)

    @classmethod
    def clear_cache(cls) -> None:
        with cls._lock:
            cls._models.clear()

    def _model(self) -> Any:
        with self._lock:
            model = self._models.get(self._key)
            if model is None:
                try:
                    module = importlib.import_module("faster_whisper")
                except ImportError as exc:
                    raise EngineRejected("faster-whisper is not installed") from exc
                name, compute_type, device, threads = self._key
                try:
                    # Downloads the model on first use: only ever here, in the voice worker.
                    model = module.WhisperModel(
                        name, device=device, compute_type=compute_type, cpu_threads=threads
                    )
                except SoftTimeLimitExceeded:
                    raise
                except Exception as exc:  # noqa: BLE001 - missing file, network, disk, memory
                    log.error(
                        "the Whisper model %s could not be loaded or downloaded (%s); "
                        "check OMNI_AI_WHISPER_MODEL and the worker's model cache",
                        name,
                        type(exc).__name__,
                    )
                    raise EngineUnavailable("the local model could not be loaded") from exc
                self._models[self._key] = model
            return model

    def transcribe(
        self, audio: bytes, *, filename: str, content_type: str, max_seconds: int
    ) -> Transcript:
        model = self._model()
        # faster-whisper decodes the whole file into memory before it says how long it is.
        if _longer_than(audio, max_seconds):
            raise NoteTooLong(f"over the {max_seconds} s limit")
        try:
            # ``segments`` is lazy: ``info`` (with the decoded length) comes first, so a note
            # over the limit is refused before any speech is recognised.
            segments, info = model.transcribe(io.BytesIO(audio), vad_filter=True, beam_size=5)
            if info.duration > max_seconds:
                raise NoteTooLong(f"{info.duration:.0f} s is over the {max_seconds} s limit")
            text = " ".join(part for s in segments if (part := s.text.strip()))
        except (NoteTooLong, SoftTimeLimitExceeded):
            raise
        except Exception as exc:  # noqa: BLE001 - decoder / model errors are retried
            raise EngineError(f"local engine failed: {type(exc).__name__}") from exc
        return Transcript(text=text, seconds=float(info.duration), language=info.language)


def _longer_than(audio: bytes, max_seconds: int) -> bool:
    """Decodes frame by frame, keeping nothing, and stops at the limit: a small crafted file
    can hold hours of audio and hide it from its headers."""
    try:
        av = importlib.import_module("av")
    except ImportError:  # faster-whisper decodes with PyAV: without it nothing is decoded
        return False
    try:
        # Opened as faster-whisper opens it: a file it can read must not fail here.
        container = av.open(io.BytesIO(audio), mode="r", metadata_errors="ignore")
        try:
            seconds = 0.0
            for frame in container.decode(audio=0):
                seconds += frame.samples / frame.sample_rate
                if seconds > max_seconds:
                    return True
        finally:
            container.close()
    except SoftTimeLimitExceeded:
        raise
    except Exception:  # noqa: BLE001 - an unreadable file: the engine reports it
        return False
    return False


class OpenAITranscriptionEngine:
    name = "openai"

    def __init__(
        self,
        api_key: str,
        *,
        model: str = DEFAULT_CLOUD_MODEL,
        base_url: str | None = None,
        production: bool = False,
        client: httpx.Client | None = None,
    ) -> None:
        clean_base = (base_url or "").strip().rstrip("/")
        if not clean_base and not api_key:
            raise EngineRejected("no OpenAI key is set for transcription")
        self._api_key = api_key
        self._model = model or DEFAULT_CLOUD_MODEL
        self._base_url = clean_base or OPENAI_BASE
        if client is not None:
            self._client = client
        else:
            from app.net import guarded_transport

            transport = guarded_transport(production=production) if clean_base else None
            self._client = httpx.Client(
                timeout=httpx.Timeout(CLOUD_TIMEOUT_SECONDS),
                follow_redirects=False,
                transport=transport,
            )

    def transcribe(
        self, audio: bytes, *, filename: str, content_type: str, max_seconds: int
    ) -> Transcript:
        headers: dict[str, str] = {}
        if self._api_key:
            headers["authorization"] = f"Bearer {self._api_key}"
        try:
            response = self._client.post(
                f"{self._base_url}/audio/transcriptions",
                headers=headers,
                data={"model": self._model, "response_format": "json"},
                files={"file": (filename, audio, content_type)},
                timeout=httpx.Timeout(CLOUD_TIMEOUT_SECONDS, connect=10.0),
                follow_redirects=False,
            )
        except httpx.HTTPError as exc:
            raise EngineError(f"Transcription server unreachable: {type(exc).__name__}") from exc
        if 300 <= response.status_code < 400:
            raise EngineRejected(f"Transcription server redirected ({response.status_code})")
        if response.status_code in TRANSIENT_STATUS or response.status_code >= 500:
            raise EngineError(f"Transcription server answered {response.status_code}")
        if response.status_code != 200:
            raise EngineRejected(f"Transcription server refused the note ({response.status_code})")
        try:
            text = response.json()["text"]
        except (ValueError, KeyError, TypeError) as exc:
            raise EngineError("Transcription server sent an unreadable answer") from exc
        return Transcript(text=str(text).strip(), seconds=None)
