"""Cohere Transcribe 2 Nano local speech-to-text engine (Phase 11 C1).

Runs ``cohere-transcribe-2.0-nano-Q4_K_M.gguf`` (Apache-2.0) via ``transcribe.cpp`` v0.6.0 (MIT)
using the C ABI (``libtranscribe.so``) on the CPU backend (including SSE4.2 CPUs without AVX).

- Model weights are downloaded once from the pinned Hugging Face revision of
  ``handy-computer/cohere-transcribe-2.0-nano-gguf``, verified by SHA-256 before loading, and
  cached in the worker's model volume (never downloaded in the web API process).
- One loaded model per worker process, serialised behind a lock (per transcribe.cpp 0.x contract).
- Forces ``TRANSCRIBE_BACKEND_CPU`` so missing/broken GPU drivers never crash the worker.
- Installs a ``transcribe_abort_callback`` with a monotonic deadline so a note that takes too long
  aborts inside the native decode loop (measured ~7-10 s past deadline on a busy CPU) instead of
  stalling Celery until SIGKILL; the default cap (1710 s) leaves a 90 s margin before Celery's
  1800 s soft limit and 150 s before its 1860 s hard limit, so the worker recovers cleanly and
  reports ``timed_out``.
"""

from __future__ import annotations

import ctypes
import logging
import os
import threading
import time
from pathlib import Path
from typing import Any

import httpx
from celery.exceptions import SoftTimeLimitExceeded

from app.voice.engines import (
    EngineError,
    EngineTimedOut,
    EngineUnavailable,
    Transcript,
)
from app.voice.media import (
    SR,
    decode_audio_16k_mono,
    default_cache_dir,
    ensure_hf_file,
)

log = logging.getLogger(__name__)

COHERE_NANO_REPO = "handy-computer/cohere-transcribe-2.0-nano-gguf"
COHERE_NANO_REVISION = "e964315c3683c5c767418452ccce0819f455ac11"
COHERE_NANO_FILE = "cohere-transcribe-2.0-nano-Q4_K_M.gguf"
COHERE_NANO_SHA256 = "96685bb54510d43e6cd7c729d02931a232466721cc4de3cec5d5d4f3438bcf81"
COHERE_NANO_DOWNLOAD_TIMEOUT = 300.0
DEFAULT_LIB_DIR = "/opt/transcribe-cpp"
VOICE_ENGINE_ERROR_KEY = "omni_ai:voice_engine_error:cohere_nano"
VOICE_ENGINE_ERROR_TTL = 3600

# transcribe.h v0.6.0 constants
TRANSCRIBE_OK = 0
TRANSCRIBE_ERR_BACKEND = 8
TRANSCRIBE_ERR_ABORTED = 13
TRANSCRIBE_ERR_OUTPUT_TRUNCATED = 15
TRANSCRIBE_BACKEND_CPU = 1
MIN_AUDIO_SAMPLES = int(SR * 0.02)  # 20 ms minimum required by cohere_v2

_ABORT_CB_TYPE = ctypes.CFUNCTYPE(ctypes.c_bool, ctypes.c_void_p)


class _ModelLoadParams(ctypes.Structure):
    _fields_ = [
        ("struct_size", ctypes.c_uint64),
        ("backend", ctypes.c_int),
        ("device", ctypes.c_void_p),
        ("no_mmap", ctypes.c_bool),
        ("metadata_only", ctypes.c_bool),
    ]


class _SessionParams(ctypes.Structure):
    _fields_ = [
        ("struct_size", ctypes.c_uint64),
        ("n_threads", ctypes.c_int),
        ("kv_type", ctypes.c_int),
        ("n_ctx", ctypes.c_int32),
    ]


class _RunParams(ctypes.Structure):
    _fields_ = [
        ("struct_size", ctypes.c_uint64),
        ("task", ctypes.c_int),
        ("timestamps", ctypes.c_int),
        ("pnc", ctypes.c_int),
        ("itn", ctypes.c_int),
        ("diarize", ctypes.c_int),
        ("language", ctypes.c_char_p),
        ("target_language", ctypes.c_char_p),
        ("keep_special_tags", ctypes.c_bool),
        ("family", ctypes.c_void_p),
        ("spec_k_drafts", ctypes.c_int32),
        ("vocabulary", ctypes.POINTER(ctypes.c_char_p)),
        ("n_vocabulary", ctypes.c_int32),
        ("prompt", ctypes.c_char_p),
        ("prefix", ctypes.c_char_p),
        ("transcript_style", ctypes.c_int),
    ]


def _lib_candidates() -> list[Path]:
    explicit = os.environ.get("OMNI_AI_TRANSCRIBE_LIB_PATH", "").strip()
    if explicit:
        return [Path(explicit)]
    lib_dir = Path(os.environ.get("OMNI_AI_TRANSCRIBE_LIB_DIR") or DEFAULT_LIB_DIR)
    return [
        lib_dir / "libtranscribe.so",
        lib_dir / "lib" / "libtranscribe.so",
        lib_dir / "libtranscribe.dylib",
        lib_dir / "lib" / "libtranscribe.dylib",
        lib_dir / "transcribe.dll",
    ]


def _find_library_path() -> Path | None:
    for candidate in _lib_candidates():
        if candidate.is_file():
            return candidate
    return None


def cohere_nano_engine_available() -> bool:
    """Whether the transcribe.cpp native runtime is present (without loading the model)."""
    return _find_library_path() is not None


def record_cohere_nano_health(*, ok: bool) -> None:
    """Records Cohere Nano runtime start failure in Redis so System Health reports it."""
    try:
        import redis

        from app.config import get_settings

        client = redis.Redis.from_url(
            get_settings().redis_url, socket_connect_timeout=0.5, socket_timeout=0.5
        )
        try:
            if ok:
                client.delete(VOICE_ENGINE_ERROR_KEY)
            else:
                client.setex(VOICE_ENGINE_ERROR_KEY, VOICE_ENGINE_ERROR_TTL, "startup_failed")
        finally:
            client.close()
    except Exception:
        pass


def _bind_library(lib_path: Path) -> Any:
    """Load libtranscribe, verify ABI struct sizes and symbols. Raises EngineUnavailable."""
    try:
        lib = ctypes.CDLL(str(lib_path))
    except OSError as exc:
        log.error("Cohere Nano runtime could not be loaded (%s)", type(exc).__name__)
        raise EngineUnavailable("Cohere Nano runtime could not be loaded") from exc

    try:
        lib.transcribe_abi_struct_size.argtypes = [ctypes.c_int]
        lib.transcribe_abi_struct_size.restype = ctypes.c_uint64

        lib.transcribe_init_backends.argtypes = [ctypes.c_char_p]
        lib.transcribe_init_backends.restype = ctypes.c_int

        lib.transcribe_model_load_params_init.argtypes = [ctypes.POINTER(_ModelLoadParams)]
        lib.transcribe_model_load_params_init.restype = None

        lib.transcribe_model_load_file.argtypes = [
            ctypes.c_char_p,
            ctypes.POINTER(_ModelLoadParams),
            ctypes.POINTER(ctypes.c_void_p),
        ]
        lib.transcribe_model_load_file.restype = ctypes.c_int

        lib.transcribe_session_params_init.argtypes = [ctypes.POINTER(_SessionParams)]
        lib.transcribe_session_params_init.restype = None

        lib.transcribe_session_init.argtypes = [
            ctypes.c_void_p,
            ctypes.POINTER(_SessionParams),
            ctypes.POINTER(ctypes.c_void_p),
        ]
        lib.transcribe_session_init.restype = ctypes.c_int

        lib.transcribe_session_free.argtypes = [ctypes.c_void_p]
        lib.transcribe_session_free.restype = None

        lib.transcribe_run_params_init.argtypes = [ctypes.POINTER(_RunParams)]
        lib.transcribe_run_params_init.restype = None

        lib.transcribe_set_abort_callback.argtypes = [
            ctypes.c_void_p,
            _ABORT_CB_TYPE,
            ctypes.c_void_p,
        ]
        lib.transcribe_set_abort_callback.restype = None

        lib.transcribe_run.argtypes = [
            ctypes.c_void_p,
            ctypes.POINTER(ctypes.c_float),
            ctypes.c_size_t,
            ctypes.POINTER(_RunParams),
        ]
        lib.transcribe_run.restype = ctypes.c_int

        lib.transcribe_full_text.argtypes = [ctypes.c_void_p]
        lib.transcribe_full_text.restype = ctypes.c_char_p

        lib.transcribe_detected_language.argtypes = [ctypes.c_void_p]
        lib.transcribe_detected_language.restype = ctypes.c_char_p
    except AttributeError as exc:
        log.error("Cohere Nano runtime ABI mismatch (%s)", type(exc).__name__)
        raise EngineUnavailable("Cohere Nano runtime ABI mismatch") from exc

    for idx, struct_cls in (
        (0, _ModelLoadParams),
        (1, _SessionParams),
        (2, _RunParams),
    ):
        expected = int(lib.transcribe_abi_struct_size(idx))
        actual = ctypes.sizeof(struct_cls)
        if expected != actual:
            log.error(
                "Cohere Nano ABI struct %d size mismatch (lib=%d, py=%d)", idx, expected, actual
            )
            raise EngineUnavailable("Cohere Nano runtime ABI struct size mismatch")
    return lib


class _NativeRunner:
    """Wraps a loaded libtranscribe model + session, serialised behind a lock."""

    def __init__(self, lib: Any, model_ptr: Any, session_ptr: Any) -> None:
        self._lib = lib
        self._model = model_ptr
        self._session = session_ptr
        self._run_lock = threading.Lock()

    def run(
        self,
        samples: Any,
        *,
        language: str | None,
        timeout_seconds: float,
    ) -> tuple[str, str | None]:
        with self._run_lock:
            deadline = time.monotonic() + timeout_seconds
            timed_out = False

            def _should_abort(_userdata: Any) -> bool:
                nonlocal timed_out
                if time.monotonic() >= deadline:
                    timed_out = True
                    return True
                return False

            abort_cb = _ABORT_CB_TYPE(_should_abort)
            self._lib.transcribe_set_abort_callback(self._session, abort_cb, None)
            try:
                params = _RunParams()
                self._lib.transcribe_run_params_init(ctypes.byref(params))
                lang_bytes = language.encode("utf-8") if language else None
                params.language = lang_bytes

                n_samples = len(samples)
                buf = samples.ctypes.data_as(ctypes.POINTER(ctypes.c_float))
                status = int(
                    self._lib.transcribe_run(
                        self._session, buf, ctypes.c_size_t(n_samples), ctypes.byref(params)
                    )
                )
                if status == TRANSCRIBE_ERR_ABORTED or timed_out:
                    raise EngineTimedOut("Cohere Nano transcription exceeded time limit")
                if status not in (TRANSCRIBE_OK, TRANSCRIBE_ERR_OUTPUT_TRUNCATED):
                    if status == TRANSCRIBE_ERR_BACKEND:
                        raise EngineUnavailable("Cohere Nano CPU backend error")
                    raise EngineError(f"cohere_nano failed (status {status})")
                raw_text = self._lib.transcribe_full_text(self._session)
                text = raw_text.decode("utf-8", errors="replace").strip() if raw_text else ""
                det = self._lib.transcribe_detected_language(self._session)
                detected_lang = (
                    det.decode("utf-8", errors="replace").strip() if det else None
                ) or language
                return text, detected_lang
            finally:
                # Clear callback so the C session never holds a dangling Python closure pointer.
                self._lib.transcribe_set_abort_callback(self._session, _ABORT_CB_TYPE(0), None)


def _load_native_runner(model_path: Path, threads: int) -> _NativeRunner:
    lib_path = _find_library_path()
    if lib_path is None:
        raise EngineUnavailable("Cohere Nano runtime (transcribe.cpp) is not installed")
    lib = _bind_library(lib_path)

    init_status = int(lib.transcribe_init_backends(str(lib_path.parent).encode("utf-8")))
    if init_status != TRANSCRIBE_OK:
        raise EngineUnavailable(f"Cohere Nano backend init failed (status {init_status})")

    load_params = _ModelLoadParams()
    lib.transcribe_model_load_params_init(ctypes.byref(load_params))
    load_params.backend = TRANSCRIBE_BACKEND_CPU

    model_ptr = ctypes.c_void_p()
    status = int(
        lib.transcribe_model_load_file(
            str(model_path).encode("utf-8"),
            ctypes.byref(load_params),
            ctypes.byref(model_ptr),
        )
    )
    if status != TRANSCRIBE_OK or not model_ptr.value:
        raise EngineUnavailable(f"Cohere Nano model load failed (status {status})")

    sess_params = _SessionParams()
    lib.transcribe_session_params_init(ctypes.byref(sess_params))
    sess_params.n_threads = threads

    session_ptr = ctypes.c_void_p()
    s_status = int(
        lib.transcribe_session_init(
            model_ptr,
            ctypes.byref(sess_params),
            ctypes.byref(session_ptr),
        )
    )
    if s_status != TRANSCRIBE_OK or not session_ptr.value:
        raise EngineUnavailable(f"Cohere Nano session creation failed (status {s_status})")

    record_cohere_nano_health(ok=True)
    return _NativeRunner(lib, model_ptr, session_ptr)


class CohereNanoEngine:
    """Local Cohere Transcribe 2 Nano GGUF engine via transcribe.cpp v0.6.0 (CPU backend)."""

    name = "cohere_nano"
    _runners: dict[tuple[str, int], Any] = {}
    _lock = threading.Lock()

    def __init__(
        self,
        *,
        cpu_threads: int = 0,
        language: str | None = "ar",
        run_timeout_seconds: float | None = None,
        cache_dir: Path | None = None,
        client: httpx.Client | None = None,
    ) -> None:
        self._cache_dir = cache_dir or default_cache_dir()
        self._threads = cpu_threads if cpu_threads > 0 else min(4, os.cpu_count() or 2)
        self._language = language
        self._run_timeout_seconds = run_timeout_seconds
        self._client = client
        self._key = (str(self._cache_dir / "cohere_nano" / COHERE_NANO_REVISION), self._threads)

    @classmethod
    def clear_cache(cls) -> None:
        with cls._lock:
            cls._runners.clear()

    def _load(self) -> Any:
        with self._lock:
            runner = self._runners.get(self._key)
            if runner is not None:
                return runner
            folder = self._cache_dir / "cohere_nano" / COHERE_NANO_REVISION
            model_path = ensure_hf_file(
                folder,
                repo=COHERE_NANO_REPO,
                revision=COHERE_NANO_REVISION,
                filename=COHERE_NANO_FILE,
                expected_sha256=COHERE_NANO_SHA256,
                label="Cohere Nano",
                timeout=COHERE_NANO_DOWNLOAD_TIMEOUT,
                client=self._client,
            )
            try:
                runner = _load_native_runner(model_path, self._threads)
            except EngineUnavailable:
                record_cohere_nano_health(ok=False)
                raise
            except SoftTimeLimitExceeded:
                raise
            except Exception as exc:  # noqa: BLE001 - corrupt binary / unsupported CPU
                log.error("Cohere Nano runtime failed to load (%s)", type(exc).__name__)
                record_cohere_nano_health(ok=False)
                raise EngineUnavailable("Cohere Nano runtime failed to load") from exc
            self._runners[self._key] = runner
            return runner

    def transcribe(
        self, audio: bytes, *, filename: str, content_type: str, max_seconds: int
    ) -> Transcript:
        runner = self._load()
        wav, seconds = decode_audio_16k_mono(audio, max_seconds, label="cohere_nano")
        if len(wav) < MIN_AUDIO_SAMPLES:
            return Transcript(text="", seconds=seconds, language=self._language)
        timeout = (
            self._run_timeout_seconds
            if self._run_timeout_seconds is not None
            else float(max(120, min(1710, max_seconds * 6)))
        )
        try:
            text, lang = runner.run(wav, language=self._language, timeout_seconds=timeout)
        except (EngineTimedOut, EngineUnavailable, SoftTimeLimitExceeded):
            raise
        except EngineError:
            raise
        except Exception as exc:  # noqa: BLE001 - unexpected native/ctypes error
            raise EngineError(f"cohere_nano engine failed: {type(exc).__name__}") from exc
        return Transcript(text=text, seconds=seconds, language=lang)
