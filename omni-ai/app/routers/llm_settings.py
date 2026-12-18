"""Admin API for a workspace's LLM and embedding provider settings (Phase 7 S1).

API keys are stored with the shared AES-GCM secret box and never returned: the browser
only learns whether a key is set and its last four characters.
"""

from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.config import Settings, get_settings
from app.db import get_session
from app.models import LlmSettings
from app.net import check_public_https
from app.providers import CHAT_PROVIDERS
from app.secret_box import SecretBoxError, decrypt_string, encrypt_string, mask, resolve_key
from app.workspace import WorkspaceActor, require_workspace_role

router = APIRouter(prefix="/v1/admin/llm-settings", tags=["llm-settings"])
AdminActor = Annotated[WorkspaceActor, Depends(require_workspace_role("admin"))]
DbSession = Annotated[Session, Depends(get_session)]
EMBEDDING_PROVIDERS = ("openai", "azure_openai", "openai_compatible")


class LlmSettingsUpdate(BaseModel):
    chat_provider: str
    chat_model: str = Field(default="", max_length=120)
    chat_base_url: str | None = Field(default=None, max_length=500)
    chat_api_key: str | None = Field(default=None, max_length=500)
    embedding_provider: str | None = None
    embedding_model: str | None = Field(default=None, max_length=120)
    embedding_base_url: str | None = Field(default=None, max_length=500)
    embedding_api_key: str | None = Field(default=None, max_length=500)
    per_conversation_cost_cap_cents: int = Field(default=50, ge=0, le=100_000)
    monthly_cost_cap_cents: int = Field(default=0, ge=0, le=100_000_000)

    @field_validator("chat_provider")
    @classmethod
    def _known_chat(cls, value: str) -> str:
        if value not in CHAT_PROVIDERS:
            raise ValueError(f"chat_provider must be one of {', '.join(CHAT_PROVIDERS)}")
        return value

    @field_validator("embedding_provider")
    @classmethod
    def _known_embedding(cls, value: str | None) -> str | None:
        if value and value not in EMBEDDING_PROVIDERS:
            raise ValueError(f"embedding_provider must be one of {', '.join(EMBEDDING_PROVIDERS)}")
        return value or None

    @field_validator("chat_base_url", "embedding_base_url")
    @classmethod
    def _http_or_empty(cls, value: str | None) -> str | None:
        if value and not value.startswith(("https://", "http://")):
            raise ValueError("base URL must start with http:// or https://")
        return value or None


def _masked(encrypted: str | None, key: bytes) -> dict[str, Any]:
    if not encrypted:
        return mask(None)
    try:
        return mask(decrypt_string(encrypted, key))
    except SecretBoxError:
        # Stored with another key: report it as set so the admin can overwrite it.
        return {"configured": True, "last4": None}


def _serialize(row: LlmSettings | None, key: bytes, *, production: bool) -> dict[str, Any]:
    if row is None:
        return {
            "chat_provider": None if production else "fake",
            "chat_model": "",
            "chat_api_key": mask(None),
            "embedding_provider": None,
            "embedding_api_key": mask(None),
            "embedding_dims": 1536,
            "per_conversation_cost_cap_cents": 50,
            "monthly_cost_cap_cents": 0,
        }
    return {
        "chat_provider": row.chat_provider,
        "chat_model": row.chat_model,
        "chat_base_url": row.chat_base_url,
        "chat_api_key": _masked(row.chat_api_key_enc, key),
        "embedding_provider": row.embedding_provider,
        "embedding_model": row.embedding_model,
        "embedding_base_url": row.embedding_base_url,
        "embedding_api_key": _masked(row.embedding_api_key_enc, key),
        "embedding_dims": row.embedding_dims,
        "per_conversation_cost_cap_cents": row.per_conversation_cost_cap_cents,
        "monthly_cost_cap_cents": row.monthly_cost_cap_cents,
    }


@router.get("")
def show(
    actor: AdminActor, db: DbSession, settings: Annotated[Settings, Depends(get_settings)]
) -> dict[str, Any]:
    row = db.scalar(select(LlmSettings).where(LlmSettings.account_id == actor.account_id))
    production = settings.is_production
    return _serialize(row, resolve_key(production=production), production=production)


@router.put("")
def update(
    body: LlmSettingsUpdate,
    actor: AdminActor,
    db: DbSession,
    settings: Annotated[Settings, Depends(get_settings)],
) -> dict[str, Any]:
    if settings.is_production and body.chat_provider == "fake":
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_ENTITY, "The test provider cannot be used in production"
        )
    production = settings.is_production
    check_public_https(body.chat_base_url, production=production)
    check_public_https(body.embedding_base_url, production=production)
    key = resolve_key(production=production)
    row = _row_for_update(db, actor.account_id)
    row.chat_provider = body.chat_provider
    row.chat_model = body.chat_model
    row.chat_base_url = body.chat_base_url
    row.embedding_provider = body.embedding_provider
    row.embedding_model = body.embedding_model
    row.embedding_base_url = body.embedding_base_url
    row.per_conversation_cost_cap_cents = body.per_conversation_cost_cap_cents
    row.monthly_cost_cap_cents = body.monthly_cost_cap_cents
    # A blank key keeps the stored one ("Saved — leave blank to keep").
    if body.chat_api_key:
        row.chat_api_key_enc = encrypt_string(body.chat_api_key, key)
    if body.embedding_api_key:
        row.embedding_api_key_enc = encrypt_string(body.embedding_api_key, key)
    db.commit()
    return _serialize(row, key, production=production)


def _row_for_update(db: Session, account_id: int) -> LlmSettings:
    """The workspace row, created on first save; two first saves at once both succeed."""
    query = select(LlmSettings).where(LlmSettings.account_id == account_id)
    row = db.scalar(query)
    if row is not None:
        return row
    try:
        with db.begin_nested():
            row = LlmSettings(account_id=account_id)
            db.add(row)
    except IntegrityError:
        row = db.scalar(query)
        if row is None:
            raise
    return row
