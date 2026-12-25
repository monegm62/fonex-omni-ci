"""Shared media helpers for local voice transcription engines (Midad, Cohere Nano).

Centralises pinned Hugging Face downloads with SHA-256 verification and PyAV 16 kHz mono float32
decoding so local engines never duplicate download/checksum or decoding logic.
"""

from __future__ import annotations

import hashlib
import importlib
import io
import logging
import os
from pathlib import Path
from typing import Any

import httpx
from celery.exceptions import SoftTimeLimitExceeded

from app.voice.engines import EngineError, EngineRejected, EngineUnavailable, NoteTooLong

log = logging.getLogger(__name__)

SR = 16_000
DEFAULT_DOWNLOAD_TIMEOUT = 120.0


def default_cache_dir() -> Path:
    return Path(os.environ.get("HF_HOME") or os.path.expanduser("~/.cache/huggingface"))


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest().lower()


def ensure_hf_file(
    folder: Path,
    *,
    repo: str,
    revision: str,
    filename: str,
    expected_sha256: str,
    label: str = "Model",
    timeout: float = DEFAULT_DOWNLOAD_TIMEOUT,
    client: httpx.Client | None = None,
) -> Path:
    """Return a verified local copy of ``filename`` from ``repo`` at ``revision``.

    If a cached file exists and matches ``expected_sha256``, no network call is made.
    If a cached file is corrupt, it is removed and re-downloaded once.
    """
    target = folder / filename
    if target.is_file():
        if sha256_file(target) == expected_sha256.lower():
            return target
        log.warning(
            "%s cached file %s failed SHA-256 verification; deleting and re-downloading once",
            label,
            filename,
        )
        target.unlink(missing_ok=True)

    folder.mkdir(parents=True, exist_ok=True)
    url = f"https://huggingface.co/{repo}/resolve/{revision}/{filename}"
    tmp = folder / f".{filename}.tmp.{os.getpid()}"
    owns_client = client is None
    http = client or httpx.Client(
        timeout=httpx.Timeout(timeout, connect=15.0), follow_redirects=True
    )
    try:
        digest = hashlib.sha256()
        with http.stream("GET", url) as resp:
            if resp.status_code != 200:
                raise EngineUnavailable(
                    f"{label} download failed for {filename} (HTTP {resp.status_code})"
                )
            with tmp.open("wb") as out:
                for chunk in resp.iter_bytes():
                    digest.update(chunk)
                    out.write(chunk)
        if digest.hexdigest().lower() != expected_sha256.lower():
            tmp.unlink(missing_ok=True)
            log.error("%s downloaded file %s failed SHA-256 verification", label, filename)
            raise EngineUnavailable(f"{label} model checksum mismatch for {filename}")
        tmp.replace(target)
        return target
    except (EngineUnavailable, SoftTimeLimitExceeded):
        tmp.unlink(missing_ok=True)
        raise
    except Exception as exc:  # noqa: BLE001 - network / disk failure
        tmp.unlink(missing_ok=True)
        log.error("%s download failed for %s (%s)", label, filename, type(exc).__name__)
        raise EngineUnavailable(
            f"{label} model could not be downloaded: {type(exc).__name__}"
        ) from exc
    finally:
        if owns_client:
            http.close()


def decode_audio_16k_mono(
    audio: bytes, max_seconds: int, *, label: str = "voice"
) -> tuple[Any, float]:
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
        raise EngineError(f"{label} decode failed: {type(exc).__name__}") from exc
    if not chunks:
        return np.zeros(0, dtype=np.float32), 0.0
    wav = np.concatenate(chunks)
    return wav, float(len(wav) / SR)
