"""Admin API for a workspace's voice-note transcription engine (Phase 7 voice add-on).

The cloud key is stored with the shared AES-GCM secret box and never returned: the browser
only learns whether a key is set and its last four characters. A blank key keeps the stored one,
unless the engine changes: then it is cleared.
"""

from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.config import Settings, get_settings
from app.db import get_session
from app.models import TranscriptionSettings
from app.secret_box import SecretBoxError, decrypt_string, encrypt_string, mask, resolve_key
from app.voice.engines import DEFAULT_CLOUD_MODEL, local_engine_available
from app.voice.midad import midad_engine_available
from app.voice.settings import cloud_minutes_this_month, settings_for
from app.workspace import WorkspaceActor, require_workspace_role

router = APIRouter(prefix="/v1/admin/transcription-settings", tags=["transcription-settings"])
AdminActor = Annotated[WorkspaceActor, Depends(require_workspace_role("admin"))]
DbSession = Annotated[Session, Depends(get_session)]
AppSettings = Annotated[Settings, Depends(get_settings)]


class TranscriptionSettingsUpdate(BaseModel):
    engine: Literal["local", "midad", "openai"]
    cloud_model: str = Field(default=DEFAULT_CLOUD_MODEL, min_length=1, max_length=80)
    cloud_api_key: str | None = Field(default=None, max_length=500)
    max_note_seconds: int = Field(default=300, ge=10, le=1800)
    monthly_cloud_minutes_cap: int = Field(default=300, ge=0, le=1_000_000)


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
        "cloud_api_key": _masked(row.cloud_api_key_enc, key),
        "max_note_seconds": row.max_note_seconds,
        "monthly_cloud_minutes_cap": row.monthly_cloud_minutes_cap,
        "cloud_minutes_this_month": cloud_minutes_this_month(db, row.account_id),
        "local_engine_installed": local_engine_available(),
        "midad_engine_installed": midad_engine_available(),
    }


@router.get("")
def show(actor: AdminActor, db: DbSession, settings: AppSettings) -> dict[str, Any]:
    key = resolve_key(production=settings.is_production)
    return _serialize(db, settings_for(db, actor.account_id), key)


@router.put("")
def update(
    body: TranscriptionSettingsUpdate, actor: AdminActor, db: DbSession, settings: AppSettings
) -> dict[str, Any]:
    key = resolve_key(production=settings.is_production)
    row = _row_for_update(db, actor.account_id)
    # A stored key belongs to the engine it was saved for: it never follows to another one.
    if row.engine != body.engine:
        row.cloud_api_key_enc = None
    row.engine = body.engine
    row.cloud_model = body.cloud_model
    row.max_note_seconds = body.max_note_seconds
    row.monthly_cloud_minutes_cap = body.monthly_cloud_minutes_cap
    if body.cloud_api_key:
        row.cloud_api_key_enc = encrypt_string(body.cloud_api_key, key)
    db.commit()
    return _serialize(db, row, key)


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
