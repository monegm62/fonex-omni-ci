"""Midad local Egyptian Arabic speech-to-text engine (V2b).

Downloads ``midad.q4.onnx`` and ``tokenizer.model`` once from the pinned Hugging Face revision of
``ehabnegm/Midad`` (CC-BY-4.0) into the existing model cache volume, verifies SHA-256 of both
files before loading, and never touches the network when valid cached files are present.

Uses pure NumPy for log-mel features (no librosa) and PyAV for decoding. Audio over 30 seconds is
split at quiet points between 15 s and 30 s so words are not cut mid-syllable. Arabic only:
English voice notes are not supported by this engine (returns ``language="ar"``; empty output is
reported as ``no_speech`` by ``app.voice.service``).
"""

from __future__ import annotations

import hashlib
import importlib
import importlib.util
import io
import logging
import os
import sys
import threading
from pathlib import Path
from typing import Any

import httpx
from celery.exceptions import SoftTimeLimitExceeded

from app.voice.engines import (
    EngineError,
    EngineRejected,
    EngineUnavailable,
    NoteTooLong,
    Transcript,
)

log = logging.getLogger(__name__)

MIDAD_REPO = "ehabnegm/Midad"
MIDAD_REVISION = "fcb8c7eaa4fdc14e6f2d92accd30ad9738e52c3f"
MIDAD_ONNX_FILE = "midad.q4.onnx"
MIDAD_TOKENIZER_FILE = "tokenizer.model"
MIDAD_ONNX_SHA256 = "cf57debe29fe9b935a8acbd8ca70aa7a6c3ddbb9694f309381773f75ffee8a65"
MIDAD_TOKENIZER_SHA256 = "e92e03078371ae5b88133e9fc8b638d0fa9afc1da757996e0a325a32372fa50b"
MIDAD_DOWNLOAD_TIMEOUT = 120.0

SR = 16_000
N_FFT = 512
WIN = 400
HOP = 160
N_MELS = 80
PREEMPH = 0.97
LOG_GUARD = 2.0**-24
MAX_CHUNK_SECONDS = 30
MIN_CUT_SECONDS = 15

_MEL_CACHE: Any = None
_WIN_CACHE: Any = None


def midad_engine_available() -> bool:
    """Whether onnxruntime, numpy, sentencepiece, and av are installed (without importing)."""
    for pkg in ("onnxruntime", "numpy", "sentencepiece"):
        if pkg in sys.modules:
            if sys.modules[pkg] is None:
                return False
        elif importlib.util.find_spec(pkg) is None:
            return False
    return True


def _default_cache_dir() -> Path:
    return Path(os.environ.get("HF_HOME") or os.path.expanduser("~/.cache/huggingface"))


def _sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest().lower()


def _ensure_file(
    folder: Path,
    filename: str,
    expected_sha256: str,
    *,
    client: httpx.Client | None = None,
) -> Path:
    target = folder / filename
    if target.is_file():
        if _sha256_file(target) == expected_sha256.lower():
            return target
        log.warning(
            "Midad cached file %s failed SHA-256 verification; deleting and re-downloading once",
            filename,
        )
        target.unlink(missing_ok=True)

    folder.mkdir(parents=True, exist_ok=True)
    url = f"https://huggingface.co/{MIDAD_REPO}/resolve/{MIDAD_REVISION}/{filename}"
    tmp = folder / f".{filename}.tmp.{os.getpid()}"
    owns_client = client is None
    http = client or httpx.Client(
        timeout=httpx.Timeout(MIDAD_DOWNLOAD_TIMEOUT, connect=15.0), follow_redirects=True
    )
    try:
        digest = hashlib.sha256()
        with http.stream("GET", url) as resp:
            if resp.status_code != 200:
                raise EngineUnavailable(
                    f"Midad download failed for {filename} (HTTP {resp.status_code})"
                )
            with tmp.open("wb") as out:
                for chunk in resp.iter_bytes():
                    digest.update(chunk)
                    out.write(chunk)
        if digest.hexdigest().lower() != expected_sha256.lower():
            tmp.unlink(missing_ok=True)
            log.error("Midad downloaded file %s failed SHA-256 verification", filename)
            raise EngineUnavailable(f"Midad model checksum mismatch for {filename}")
        tmp.replace(target)
        return target
    except EngineUnavailable:
        tmp.unlink(missing_ok=True)
        raise
    except SoftTimeLimitExceeded:
        tmp.unlink(missing_ok=True)
        raise
    except Exception as exc:  # noqa: BLE001 - network / disk failure
        tmp.unlink(missing_ok=True)
        log.error("Midad download failed for %s (%s)", filename, type(exc).__name__)
        raise EngineUnavailable(
            f"Midad model could not be downloaded: {type(exc).__name__}"
        ) from exc
    finally:
        if owns_client:
            http.close()


def _slaney_mel_filterbank(np: Any) -> Any:
    """Pure-NumPy Slaney mel filterbank (matches librosa norm='slaney', htk=False)."""
    global _MEL_CACHE, _WIN_CACHE
    if _MEL_CACHE is not None:
        return _MEL_CACHE, _WIN_CACHE

    def hz_to_mel(f: Any) -> Any:
        f_sp = 200.0 / 3.0
        min_log_hz = 1000.0
        min_log_mel = min_log_hz / f_sp
        logstep = np.log(6.4) / 27.0
        return np.where(
            f >= min_log_hz,
            min_log_mel + np.log(np.maximum(f, 1e-10) / min_log_hz) / logstep,
            f / f_sp,
        )

    def mel_to_hz(m: Any) -> Any:
        f_sp = 200.0 / 3.0
        min_log_hz = 1000.0
        min_log_mel = min_log_hz / f_sp
        logstep = np.log(6.4) / 27.0
        return np.where(
            m >= min_log_mel, min_log_hz * np.exp(logstep * (m - min_log_mel)), f_sp * m
        )

    m_min = float(hz_to_mel(np.array([0.0]))[0])
    m_max = float(hz_to_mel(np.array([SR / 2.0]))[0])
    mel_f = mel_to_hz(np.linspace(m_min, m_max, N_MELS + 2))
    fftfreqs = np.linspace(0.0, SR / 2.0, N_FFT // 2 + 1)
    fdiff = np.diff(mel_f)
    ramps = mel_f[:, None] - fftfreqs[None, :]
    weights = np.zeros((N_MELS, N_FFT // 2 + 1), dtype=np.float32)
    for i in range(N_MELS):
        lower = -ramps[i] / fdiff[i]
        upper = ramps[i + 2] / fdiff[i + 1]
        weights[i] = np.maximum(0.0, np.minimum(lower, upper))
    enorm = 2.0 / (mel_f[2 : N_MELS + 2] - mel_f[:N_MELS])
    weights *= enorm[:, None].astype(np.float32)
    _MEL_CACHE = weights
    _WIN_CACHE = np.hanning(WIN).astype(np.float32)
    return _MEL_CACHE, _WIN_CACHE


def _log_mel_features(wav: Any, np: Any) -> tuple[Any, int]:
    mel_fb, hann = _slaney_mel_filterbank(np)
    n_frames = len(wav) // HOP + 1
    x = np.concatenate([wav[:1], wav[1:] - PREEMPH * wav[:-1]]).astype(np.float32)
    x = np.pad(x, (N_FFT // 2, N_FFT // 2), mode="constant")
    win = np.zeros(N_FFT, dtype=np.float32)
    off = (N_FFT - WIN) // 2
    win[off : off + WIN] = hann
    idx = np.arange(N_FFT)[None, :] + HOP * np.arange(n_frames)[:, None]
    spec = np.abs(np.fft.rfft(x[idx] * win, n=N_FFT)) ** 2
    mel = np.log(spec @ mel_fb.T + LOG_GUARD).T
    mean = mel.mean(axis=1, keepdims=True)
    std = mel.std(axis=1, ddof=1, keepdims=True) + 1e-5
    return ((mel - mean) / std).astype(np.float32), n_frames


def _decode_audio(audio: bytes, max_seconds: int) -> tuple[Any, float]:
    """Decode audio bytes to 16 kHz mono float32 via PyAV, stopping immediately past max_seconds."""
    np = importlib.import_module("numpy")
    try:
        av = importlib.import_module("av")
    except ImportError as exc:
        raise EngineRejected("av is not installed") from exc
    try:
        container = av.open(io.BytesIO(audio), mode="r", metadata_errors="ignore")
        resampler = av.audio.resampler.AudioResampler(format="flt", layout="mono", rate=SR)
        chunks: list[Any] = []
        total_samples = 0
        max_samples = max_seconds * SR
        try:
            for frame in container.decode(audio=0):
                for out in resampler.resample(frame):
                    arr = out.to_ndarray().reshape(-1).astype(np.float32, copy=False)
                    total_samples += len(arr)
                    if total_samples > max_samples:
                        raise NoteTooLong(f"over the {max_seconds} s limit")
                    chunks.append(arr)
            for out in resampler.resample(None):
                arr = out.to_ndarray().reshape(-1).astype(np.float32, copy=False)
                total_samples += len(arr)
                if total_samples > max_samples:
                    raise NoteTooLong(f"over the {max_seconds} s limit")
                chunks.append(arr)
        finally:
            container.close()
    except (NoteTooLong, SoftTimeLimitExceeded):
        raise
    except Exception as exc:  # noqa: BLE001 - unreadable audio
        raise EngineError(f"midad decode failed: {type(exc).__name__}") from exc
    if not chunks:
        return np.zeros(0, dtype=np.float32), 0.0
    wav = np.concatenate(chunks)
    return wav, float(len(wav) / SR)


def _split_chunks(wav: Any, np: Any) -> list[Any]:
    """Split waveforms longer than 30 s at the quietest 100 ms window between 15 s and 30 s."""
    parts: list[Any] = []
    remaining = wav
    while len(remaining) > MAX_CHUNK_SECONDS * SR:
        lo = MIN_CUT_SECONDS * SR
        hi = MAX_CHUNK_SECONDS * SR
        step = SR // 10  # 100 ms
        energies = [float(np.sum(remaining[i : i + step] ** 2)) for i in range(lo, hi - step, step)]
        cut = lo + int(np.argmin(energies)) * step + step // 2
        parts.append(remaining[:cut])
        remaining = remaining[cut:]
    parts.append(remaining)
    return [p for p in parts if len(p) > HOP * 2]


class MidadEngine:
    """Local Egyptian Arabic CTC ONNX engine (``ehabnegm/Midad``, CC-BY-4.0)."""

    name = "midad"
    _models: dict[tuple[str, int], tuple[Any, Any, int]] = {}
    _lock = threading.Lock()

    def __init__(
        self,
        *,
        cpu_threads: int = 0,
        cache_dir: Path | None = None,
        client: httpx.Client | None = None,
    ) -> None:
        self._cache_dir = cache_dir or _default_cache_dir()
        self._threads = cpu_threads if cpu_threads > 0 else min(4, os.cpu_count() or 2)
        self._client = client
        self._key = (str(self._cache_dir / "midad" / MIDAD_REVISION), self._threads)

    @classmethod
    def clear_cache(cls) -> None:
        with cls._lock:
            cls._models.clear()

    def _load(self) -> tuple[Any, Any, int]:
        with self._lock:
            loaded = self._models.get(self._key)
            if loaded is not None:
                return loaded
            try:
                ort = importlib.import_module("onnxruntime")
                spm = importlib.import_module("sentencepiece")
                importlib.import_module("numpy")
            except ImportError as exc:
                raise EngineRejected("Midad dependencies are not installed") from exc

            folder = self._cache_dir / "midad" / MIDAD_REVISION
            onnx_path = _ensure_file(
                folder, MIDAD_ONNX_FILE, MIDAD_ONNX_SHA256, client=self._client
            )
            tok_path = _ensure_file(
                folder, MIDAD_TOKENIZER_FILE, MIDAD_TOKENIZER_SHA256, client=self._client
            )
            try:
                so = ort.SessionOptions()
                so.intra_op_num_threads = self._threads
                so.inter_op_num_threads = 1
                if hasattr(ort, "ExecutionMode"):
                    so.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
                sess = ort.InferenceSession(str(onnx_path), so, providers=["CPUExecutionProvider"])
                sp = spm.SentencePieceProcessor(model_file=str(tok_path))
                blank = int(sp.get_piece_size())
            except SoftTimeLimitExceeded:
                raise
            except Exception as exc:  # noqa: BLE001 - corrupt model or runtime issue
                log.error("Midad model could not be loaded (%s)", type(exc).__name__)
                raise EngineUnavailable("Midad model could not be loaded") from exc
            loaded = (sess, sp, blank)
            self._models[self._key] = loaded
            return loaded

    def transcribe(
        self, audio: bytes, *, filename: str, content_type: str, max_seconds: int
    ) -> Transcript:
        sess, sp, blank = self._load()
        wav, seconds = _decode_audio(audio, max_seconds)
        if len(wav) <= HOP * 2:
            return Transcript(text="", seconds=seconds, language="ar")
        np = importlib.import_module("numpy")
        try:
            texts: list[str] = []
            for part in _split_chunks(wav, np):
                feats, n_frames = _log_mel_features(part, np)
                logp = sess.run(
                    None,
                    {
                        "audio_signal": feats[None],
                        "length": np.array([n_frames], dtype=np.int64),
                    },
                )[0][0]
                ids: list[int] = []
                prev = -1
                for tok in logp.argmax(axis=-1):
                    t = int(tok)
                    if t != prev and t != blank:
                        ids.append(t)
                    prev = t
                decoded = str(sp.decode(ids)).strip()
                if decoded:
                    texts.append(decoded)
        except SoftTimeLimitExceeded:
            raise
        except Exception as exc:  # noqa: BLE001 - inference failure
            raise EngineError(f"midad engine failed: {type(exc).__name__}") from exc
        return Transcript(text=" ".join(texts), seconds=seconds, language="ar")
