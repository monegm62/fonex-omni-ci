"""Admin API for a workspace's LLM and embedding provider settings (Phase 7 S1).

API keys are stored with the shared AES-GCM secret box and never returned: the browser
only learns whether a key is set and its last four characters.
"""

import logging
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app import agent_versions as versions
from app import audit
from app.config import Settings, get_settings
from app.db import get_session
from app.models import LlmSettings
from app.net import check_public_https
from app.providers import CHAT_PROVIDERS
from app.providers.base import ProviderError
from app.providers.models import list_models
from app.routers import evals as evals_router
from app.runtime.provider import settings_row
from app.sales_extraction import is_on as sales_is_on
from app.secret_box import SecretBoxError, decrypt_string, encrypt_string, mask, resolve_key
from app.workspace import WorkspaceActor, require_workspace_role

router = APIRouter(prefix="/v1/admin/llm-settings", tags=["llm-settings"])
AdminActor = Annotated[WorkspaceActor, Depends(require_workspace_role("admin"))]
DbSession = Annotated[Session, Depends(get_session)]
logger = logging.getLogger(__name__)


def enqueue_enrichment(account_id: int) -> None:
    from app.kb.tasks import enqueue_enrichment as enqueue  # the worker's module, loaded late

    enqueue(account_id)


# Filled in for a workspace that saves its first AI key; 0 (no limit) stays possible, and what
# a workspace has saved is never changed.
DEFAULT_MONTHLY_CAP_CENTS = 10_000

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
    # Left out: what is saved stays, and a first save gets ``DEFAULT_MONTHLY_CAP_CENTS``.
    monthly_cost_cap_cents: int | None = Field(default=None, ge=0, le=100_000_000)
    # Left out by a client that does not know the switch: the stored value stays.
    catalog_enrichment: bool | None = None
    sales_analysis: bool | None = None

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


def _serialize(
    row: LlmSettings | None, key: bytes, *, production: bool, sales_analysis: bool = False
) -> dict[str, Any]:
    if row is None:
        return {
            "chat_provider": None if production else "fake",
            "chat_model": "",
            "chat_api_key": mask(None),
            "embedding_provider": None,
            "embedding_api_key": mask(None),
            "embedding_dims": 1536,
            "per_conversation_cost_cap_cents": 50,
            "monthly_cost_cap_cents": DEFAULT_MONTHLY_CAP_CENTS,
            "catalog_enrichment": False,
            "sales_analysis": False,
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
        "catalog_enrichment": row.catalog_enrichment,
        "sales_analysis": sales_analysis,
    }


@router.get("")
def show(
    actor: AdminActor, db: DbSession, settings: Annotated[Settings, Depends(get_settings)]
) -> dict[str, Any]:
    row = db.scalar(select(LlmSettings).where(LlmSettings.account_id == actor.account_id))
    production = settings.is_production
    return _serialize(
        row,
        resolve_key(production=production),
        production=production,
        sales_analysis=sales_is_on(db, actor.account_id),
    )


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
    previous = settings_row(db, actor.account_id)
    old = None  # a copy of what serves now: ``previous`` is the row edited below
    if previous is not None:
        old = LlmSettings(
            account_id=previous.account_id,
            chat_provider=previous.chat_provider,
            chat_model=previous.chat_model,
            chat_base_url=previous.chat_base_url,
            chat_api_key_enc=previous.chat_api_key_enc,
        )
    sales = sales_is_on(db, actor.account_id)
    before = _serialize(previous, key, production=production, sales_analysis=sales)
    row = _row_for_update(db, actor.account_id)
    # A stored key belongs to the provider and address it was saved for (another admin may have
    # changed them since this page was read): it never follows the workspace to a new one.
    if (row.chat_provider, row.chat_base_url or None) != (body.chat_provider, body.chat_base_url):
        row.chat_api_key_enc = None
    if (row.embedding_provider or None, row.embedding_base_url or None) != (
        body.embedding_provider,
        body.embedding_base_url,
    ):
        row.embedding_api_key_enc = None
    row.chat_provider = body.chat_provider
    row.chat_model = body.chat_model
    row.chat_base_url = body.chat_base_url
    row.embedding_provider = body.embedding_provider
    row.embedding_model = body.embedding_model
    row.embedding_base_url = body.embedding_base_url
    row.per_conversation_cost_cap_cents = body.per_conversation_cost_cap_cents
    if body.monthly_cost_cap_cents is not None:
        row.monthly_cost_cap_cents = body.monthly_cost_cap_cents
    elif previous is None:
        row.monthly_cost_cap_cents = DEFAULT_MONTHLY_CAP_CENTS
    turned_on = body.catalog_enrichment is True and not row.catalog_enrichment
    if body.catalog_enrichment is not None:
        row.catalog_enrichment = body.catalog_enrichment
    if body.sales_analysis is not None:
        row.sales_analysis = body.sales_analysis
    # A blank key keeps the stored one ("Saved — leave blank to keep").
    if body.chat_api_key:
        row.chat_api_key_enc = encrypt_string(body.chat_api_key, key)
    if body.embedding_api_key:
        row.embedding_api_key_enc = encrypt_string(body.embedding_api_key, key)
    if old is not None:
        versions.keep_connection(db, old, row)
    db.commit()
    sales = sales_is_on(db, actor.account_id)
    saved = _serialize(row, key, production=production, sales_analysis=sales)
    typed = {"chat_api_key": body.chat_api_key, "embedding_api_key": body.embedding_api_key}
    fields = {*audit.changed(before, saved), *(name for name, value in typed.items() if value)}
    fields -= {"catalog_enrichment"}  # its own action, below
    if fields:
        audit.record(actor, "ai.settings.updated", fields=sorted(fields))
    if before["catalog_enrichment"] != saved["catalog_enrichment"]:
        turned = "turned_on" if saved["catalog_enrichment"] else "turned_off"
        audit.record(actor, f"ai.catalog_enrichment.{turned}")
    new = (body.chat_provider, body.chat_model, body.chat_base_url)
    if old is not None and (old.chat_provider, old.chat_model, old.chat_base_url) != new:
        # The published AI Agents keep the old model until their eval sets pass on the new one.
        versions.model_changed(
            db,
            actor.account_id,
            (old.chat_provider, old.chat_model),
            actor.user_id,
            evals_router.enqueue_eval_run,
        )
    if turned_on:
        try:
            enqueue_enrichment(actor.account_id)
        except Exception:  # the queue is down: the switch is saved, the next sync reads
            logger.warning("catalog enrichment could not be queued", exc_info=True)
    return saved


class ModelsQuery(BaseModel):
    kind: Literal["chat", "embedding"] = "chat"
    provider: str
    base_url: str | None = Field(default=None, max_length=500)
    api_key: str | None = Field(default=None, max_length=500)

    @field_validator("base_url")
    @classmethod
    def _http(cls, value: str | None) -> str | None:
        return LlmSettingsUpdate._http_or_empty(value)


@router.post("/models")
def models(
    body: ModelsQuery,
    actor: AdminActor,
    db: DbSession,
    settings: Annotated[Settings, Depends(get_settings)],
) -> dict[str, Any]:
    """What the provider offers now. A POST, so a typed key never appears in an address."""
    production = settings.is_production
    check_public_https(body.base_url, production=production)
    key = body.api_key or _stored_key(settings_row(db, actor.account_id), body, production)
    db.commit()  # no transaction is held open during the provider's answer
    try:
        found, default = list_models(body.provider, body.kind, api_key=key, base_url=body.base_url)
    except ProviderError as exc:
        # Not 403: a key may be allowed to chat and not to list models.
        code = "invalid_key" if exc.status == 401 else "unavailable"
        return {"items": [], "default": None, "error": code}
    items = [{"id": m.id, "name": m.name} for m in found]
    return {"items": items, "default": default, "error": None}


def _stored_key(row: LlmSettings | None, body: ModelsQuery, production: bool) -> str:
    """The saved key, only for the provider and address it was saved for."""
    if row is None:
        return ""
    chat = body.kind == "chat"
    saved = (
        (row.chat_provider, row.chat_base_url or None)
        if chat
        else (row.embedding_provider, row.embedding_base_url or None)
    )
    encrypted = row.chat_api_key_enc if chat else row.embedding_api_key_enc
    if not encrypted or saved != (body.provider, body.base_url):
        return ""
    try:
        return decrypt_string(encrypted, resolve_key(production=production))
    except SecretBoxError:
        return ""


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
