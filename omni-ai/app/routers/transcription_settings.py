"""Admin API for a workspace's voice-note transcription engine (Phase 7 voice add-on).

The cloud key is stored with the shared AES-GCM secret box and never returned: the browser
only learns whether a key is set and its last four characters. A blank key keeps the stored one,
unless the engine changes: then it is cleared.
"""

import io
import math
import struct
import wave
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field, field_validator
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app import audit
from app.config import Settings, get_settings
from app.db import get_session
from app.models import TranscriptionSettings
from app.net import check_public_https
from app.secret_box import SecretBoxError, decrypt_string, encrypt_string, mask, resolve_key
from app.voice.cohere_nano import cohere_nano_engine_available
from app.voice.engines import (
    DEFAULT_CLOUD_MODEL,
    EngineError,
    EngineRejected,
    OpenAITranscriptionEngine,
    local_engine_available,
)
from app.voice.midad import midad_engine_available
from app.voice.settings import cloud_minutes_this_month, settings_for
from app.workspace import WorkspaceActor, require_workspace_role

router = APIRouter(prefix="/v1/admin/transcription-settings", tags=["transcription-settings"])
AdminActor = Annotated[WorkspaceActor, Depends(require_workspace_role("admin"))]
DbSession = Annotated[Session, Depends(get_session)]
AppSettings = Annotated[Settings, Depends(get_settings)]


def _normalize_base_url(value: str | None) -> str | None:
    if value is None:
        return None
    cleaned = value.strip()
    if not cleaned:
        return None
    if not cleaned.startswith(("https://", "http://")):
        raise ValueError("base URL must start with http:// or https://")
    return cleaned


class TranscriptionSettingsUpdate(BaseModel):
    engine: Literal["cohere_nano", "local", "midad", "openai"]
    cloud_model: str = Field(default=DEFAULT_CLOUD_MODEL, min_length=1, max_length=80)
    cloud_base_url: str | None = Field(default=None, max_length=500)
    cloud_api_key: str | None = Field(default=None, max_length=500)
    max_note_seconds: int = Field(default=300, ge=10, le=1800)
    monthly_cloud_minutes_cap: int = Field(default=300, ge=0, le=1_000_000)

    @field_validator("cloud_base_url")
    @classmethod
    def _validate_base_url(cls, value: str | None) -> str | None:
        return _normalize_base_url(value)


class TranscriptionTestRequest(BaseModel):
    cloud_model: str = Field(default=DEFAULT_CLOUD_MODEL, min_length=1, max_length=80)
    cloud_base_url: str | None = Field(default=None, max_length=500)
    cloud_api_key: str | None = Field(default=None, max_length=500)

    @field_validator("cloud_base_url")
    @classmethod
    def _validate_base_url(cls, value: str | None) -> str | None:
        return _normalize_base_url(value)


def _sample_wav_bytes() -> bytes:
    """Short 0.4 s 16 kHz mono WAV clip bundled in-memory for testing a transcription server."""
    buf = io.BytesIO()
    rate = 16_000
    n_frames = int(rate * 0.4)
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(rate)
        frames = bytearray()
        for i in range(n_frames):
            sample = int(8000 * math.sin(2.0 * math.pi * 440.0 * i / rate))
            frames.extend(struct.pack("<h", sample))
        wf.writeframes(bytes(frames))
    return buf.getvalue()


def _masked(encrypted: str | None, key: bytes) -> dict[str, Any]:
    if not encrypted:
        return mask(None)
    try:
        return mask(decrypt_string(encrypted, key))
    except SecretBoxError:
        return {"configured": True, "last4": None}


def _serialize(db: Session, row: TranscriptionSettings, key: bytes) -> dict[str, Any]:
    return {
        "engine": row.engine,
        "cloud_model": row.cloud_model,
        "cloud_base_url": row.cloud_base_url,
        "cloud_api_key": _masked(row.cloud_api_key_enc, key),
        "max_note_seconds": row.max_note_seconds,
        "monthly_cloud_minutes_cap": row.monthly_cloud_minutes_cap,
        "cloud_minutes_this_month": cloud_minutes_this_month(db, row.account_id),
        "local_engine_installed": local_engine_available(),
        "midad_engine_installed": midad_engine_available(),
        "cohere_nano_engine_installed": cohere_nano_engine_available(),
    }


@router.get("")
def show(actor: AdminActor, db: DbSession, settings: AppSettings) -> dict[str, Any]:
    key = resolve_key(production=settings.is_production)
    return _serialize(db, settings_for(db, actor.account_id), key)


@router.put("")
def update(
    body: TranscriptionSettingsUpdate, actor: AdminActor, db: DbSession, settings: AppSettings
) -> dict[str, Any]:
    check_public_https(
        body.cloud_base_url, production=settings.is_production, label="Transcription server URL"
    )
    key = resolve_key(production=settings.is_production)
    row = _row_for_update(db, actor.account_id)
    before = _serialize(db, row, key)
    # A stored key belongs to the engine and address it was saved for: never follow to another host.
    if (row.engine, row.cloud_base_url or None) != (body.engine, body.cloud_base_url or None):
        row.cloud_api_key_enc = None
    row.engine = body.engine
    row.cloud_model = body.cloud_model
    row.cloud_base_url = body.cloud_base_url
    row.max_note_seconds = body.max_note_seconds
    row.monthly_cloud_minutes_cap = body.monthly_cloud_minutes_cap
    if body.cloud_api_key:
        row.cloud_api_key_enc = encrypt_string(body.cloud_api_key, key)
    db.commit()
    saved = _serialize(db, row, key)
    fields = set(audit.changed(before, saved))
    if body.cloud_api_key:
        fields.add("cloud_api_key")
    if fields:
        audit.record(actor, "ai.transcription_settings.updated", fields=sorted(fields))
    return saved


@router.post("/test")
def test_connection(
    body: TranscriptionTestRequest, actor: AdminActor, db: DbSession, settings: AppSettings
) -> dict[str, Any]:
    """Send a short bundled WAV clip to verify an OpenAI-compatible transcription server."""
    check_public_https(
        body.cloud_base_url, production=settings.is_production, label="Transcription server URL"
    )
    key = resolve_key(production=settings.is_production)
    api_key = (body.cloud_api_key or "").strip()
    if not api_key:
        saved = settings_for(db, actor.account_id)
        if (
            saved.id is not None
            and saved.engine == "openai"
            and (saved.cloud_base_url or None) == (body.cloud_base_url or None)
            and saved.cloud_api_key_enc
        ):
            try:
                api_key = decrypt_string(saved.cloud_api_key_enc, key)
            except SecretBoxError:
                api_key = ""
    db.commit()  # release DB transaction before outbound HTTP
    try:
        engine = OpenAITranscriptionEngine(
            api_key,
            model=body.cloud_model,
            base_url=body.cloud_base_url,
            production=settings.is_production,
        )
        result = engine.transcribe(
            _sample_wav_bytes(),
            filename="test-clip.wav",
            content_type="audio/wav",
            max_seconds=10,
        )
        return {"ok": True, "text": result.text, "error": None}
    except (EngineRejected, EngineError) as exc:
        return {"ok": False, "text": None, "error": str(exc)}


def _row_for_update(db: Session, account_id: int) -> TranscriptionSettings:
    """The workspace row, created on first save; two first saves at once both succeed."""
    row = settings_for(db, account_id)
    if row.id is not None:
        return row
    try:
        with db.begin_nested():
            db.add(row)
    except IntegrityError:
        row = settings_for(db, account_id)
        if row.id is None:
            raise
    return row
