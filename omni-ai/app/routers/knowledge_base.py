"""Knowledge Base API (Phase 7 S3). Supervisors read; admins change.

A source is created from an upload (a document with chunked text, or a Smart Search table
with column roles) or from a store (Shopify ``products.json``, Magento 2 REST). An upload is
checked here and staged on disk; a store is read by the worker. The UI follows the returned
task. "Sync now" waits 10 minutes after the last sync; store sources also sync on a schedule.
"""

import json
import logging
import os
import re
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Annotated, Any
from urllib.parse import urlsplit

from fastapi import (
    APIRouter,
    Depends,
    File,
    Form,
    HTTPException,
    Query,
    Response,
    UploadFile,
    status,
)
from pydantic import BaseModel, Field, ValidationError
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app import agent_versions as versions
from app import audit, error_codes
from app.agents_service import delete_source
from app.config import Settings, get_settings
from app.db import get_session
from app.kb import help_center
from app.kb.columns import ColumnConfig
from app.kb.ingest import OPEN_STATUSES, options_summary, staged_file
from app.kb.parsing import (
    COLUMNS_FIXED_MESSAGE,
    DOCUMENT_TYPES,
    MAX_FILE_BYTES,
    TABLE_TYPES,
    ParseError,
    extension,
)
from app.kb.search import search_chunks, search_rows
from app.kb.stores import (
    PRODUCTS_JSON_MESSAGE,
    STORE_KINDS,
    STORE_OPTION_KEYS,
    is_products_json_url,
    store_columns,
    store_config,
)
from app.kb.sync import RETRY_AFTER_FAILURE, new_sync_task, sync_running
from app.kb.upload_check import check_document, check_table
from app.models import AiTask, KbSource, LlmSettings
from app.net import check_public_https
from app.routers import evals as evals_router
from app.runtime.provider import safe_embedder_for
from app.secret_box import encrypt_string, resolve_key
from app.workspace import WorkspaceActor, require_workspace_role

router = APIRouter(prefix="/v1", tags=["knowledge-base"])
AnyMember = Annotated[WorkspaceActor, Depends(require_workspace_role("agent"))]
Reader = Annotated[WorkspaceActor, Depends(require_workspace_role("supervisor"))]
Admin = Annotated[WorkspaceActor, Depends(require_workspace_role("admin"))]
DbSession = Annotated[Session, Depends(get_session)]
SYNC_COOLDOWN = timedelta(minutes=10)
COOLDOWN_MESSAGE = "Wait 10 minutes after the last sync before you sync again."
QUEUE_FAILED_MESSAGE = "The sync could not be started; try again"
MAX_URL_CHARS = 2083
MAX_TOKEN_CHARS = 2000
STORE_VIEW_RE = re.compile(r"^[A-Za-z0-9_-]{0,64}$")
# The store settings each kind accepts in PUT (everything else in SourceUpdate is common).
STORE_SETTINGS = {
    "shopify": frozenset(
        {"url", "exclude_out_of_stock", "append_utm", "product_type_filter", "variant_price_filter"}
    ),
    "magento": frozenset(
        {"base_url", "store_view", "access_token", "sync_interval_minutes", "exclude_out_of_stock"}
    ),
    "website": frozenset({"url", "max_pages", "sync_interval_minutes"}),
}
ALL_STORE_SETTINGS = (
    STORE_SETTINGS["shopify"] | STORE_SETTINGS["magento"] | STORE_SETTINGS["website"]
)
logger = logging.getLogger(__name__)


def get_sync_runner() -> Callable[[int], None]:
    from app.kb.tasks import enqueue_kb_sync

    return enqueue_kb_sync


SyncRunner = Annotated[Callable[[int], None], Depends(get_sync_runner)]
AppSettings = Annotated[Settings, Depends(get_settings)]


class SourceUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=255)
    description: str | None = Field(default=None, max_length=1000)
    periodic_sync: bool | None = None
    agent_desktop: bool | None = None
    top_k: int | None = Field(default=None, ge=1, le=10)
    # Store settings; they apply from the next sync.
    url: str | None = Field(default=None, max_length=MAX_URL_CHARS)
    exclude_out_of_stock: bool | None = None
    append_utm: bool | None = None
    product_type_filter: bool | None = None
    variant_price_filter: bool | None = None
    base_url: str | None = Field(default=None, max_length=MAX_URL_CHARS)
    store_view: str | None = Field(default=None, max_length=64)
    # Blank keeps the stored token. Too long by one is still checked by hand (the message
    # never echoes it); far longer is refused here.
    access_token: str | None = Field(default=None, max_length=MAX_TOKEN_CHARS + 1)
    sync_interval_minutes: int | None = Field(default=None, ge=15, le=1440)
    max_pages: int | None = Field(default=None, ge=1, le=5000)
    # H5.3: live price check settings for file / Smart Search sources
    live_price_mcp_tool: str | None = Field(default=None, max_length=255)
    live_price_sku_column: str | None = Field(default=None, max_length=128)
    max_price_age_hours: int | None = Field(default=None, ge=1, le=720)


class ShopifySourceCreate(BaseModel):
    name: str = Field(min_length=1, max_length=255)
    description: str = Field(default="", max_length=1000)
    url: str = Field(min_length=1, max_length=MAX_URL_CHARS)
    exclude_out_of_stock: bool = True
    append_utm: bool = False
    product_type_filter: bool = True
    variant_price_filter: bool = True
    periodic_sync: bool = True
    agent_desktop: bool = False
    top_k: int = Field(default=5, ge=1, le=10)


class MagentoSourceCreate(BaseModel):
    name: str = Field(min_length=1, max_length=255)
    description: str = Field(default="", max_length=1000)
    base_url: str = Field(min_length=1, max_length=MAX_URL_CHARS)
    store_view: str | None = Field(default=None, max_length=64)
    access_token: str | None = Field(default=None)  # optional: blank uses public GraphQL
    sync_interval_minutes: int = Field(default=60, ge=15, le=1440)
    exclude_out_of_stock: bool = True
    periodic_sync: bool = True
    agent_desktop: bool = False
    top_k: int = Field(default=5, ge=1, le=10)


class WebsiteSourceCreate(BaseModel):
    name: str = Field(min_length=1, max_length=255)
    description: str = Field(default="", max_length=1000)
    url: str = Field(min_length=1, max_length=MAX_URL_CHARS)
    max_pages: int = Field(default=50, ge=1, le=200)
    sync_interval_minutes: int = Field(default=1440, ge=60, le=1440)
    periodic_sync: bool = True
    agent_desktop: bool = False


def _aware(value: datetime) -> datetime:
    return value if value.tzinfo else value.replace(tzinfo=UTC)


def _next_sync(source: KbSource) -> datetime | None:
    started = source.sync_started_at
    if started is None:
        return None
    return _aware(started) + SYNC_COOLDOWN


def _workspace_embedding_model(db: Session, account_id: int) -> str | None:
    row = db.scalar(select(LlmSettings).where(LlmSettings.account_id == account_id))
    return row.embedding_model if row and row.embedding_provider else None


def _needs_resync(source: KbSource, embedding_model: str | None) -> bool:
    """A store setting changed since the last sync, or the stored vectors (or their absence)
    no longer match the workspace's embedding model."""
    options = source.options or {}
    if options.get("needs_resync"):
        return True
    if source.synced_at is None:
        return False
    stored = options.get("embedding_model") if options.get("embedded") else None
    return bool(options.get("embedded")) != bool(embedding_model) or (
        embedding_model is not None and stored != embedding_model
    )


def _open_tasks(db: Session, account_id: int, source_ids: list[int]) -> dict[int, AiTask]:
    """The newest queued or running sync task of each source, in one query."""
    if not source_ids:
        return {}
    newest = (
        select(func.max(AiTask.id))
        .where(
            AiTask.account_id == account_id,
            AiTask.kind == "kb_sync",
            AiTask.target_id.in_(source_ids),
            AiTask.status.in_(OPEN_STATUSES),
        )
        .group_by(AiTask.target_id)
    )
    tasks = db.scalars(select(AiTask).where(AiTask.id.in_(newest))).all()
    return {int(t.target_id or 0): t for t in tasks}


def _outs(db: Session, account_id: int, sources: list[KbSource]) -> list[dict[str, Any]]:
    tasks = _open_tasks(db, account_id, [s.id for s in sources])
    model = _workspace_embedding_model(db, account_id)
    return [_out(s, tasks.get(s.id), model) for s in sources]


def _out(
    source: KbSource, task: AiTask | None = None, embedding_model: str | None = None
) -> dict[str, Any]:
    next_sync = _next_sync(source)
    scheduled = source.next_sync_at if source.periodic_sync else None
    return {
        "id": source.id,
        "kind": source.kind,
        "name": source.name,
        "description": source.description,
        "structured": source.structured,
        "column_config": source.column_config,
        "columns": source.columns,
        "top_k": source.top_k,
        "options": options_summary(source),
        "file_name": source.file_name,
        "file_size": source.file_size,
        "sync_status": source.sync_status,
        **error_codes.field("sync_error", source.sync_error),
        "synced_at": source.synced_at.isoformat() if source.synced_at else None,
        "next_sync_allowed_at": next_sync.isoformat() if next_sync else None,
        "periodic_sync": source.periodic_sync,
        "next_sync_at": _aware(scheduled).isoformat() if scheduled else None,
        "access_token_set": bool(source.credentials_enc),
        "agent_desktop": source.agent_desktop,
        "item_count": source.item_count,
        "needs_resync": _needs_resync(source, embedding_model),
        "task": (
            {"id": task.id, "status": task.status, "progress": task.progress} if task else None
        ),
        "updated_at": source.updated_at.isoformat() if source.updated_at else None,
    }


def _task_out(task: AiTask) -> dict[str, Any]:
    return {
        "id": task.id,
        "kind": task.kind,
        "status": task.status,
        "progress": task.progress,
        **error_codes.field("error", task.error),
    }


def _get(db: Session, account_id: int, source_id: int, *, lock: bool = False) -> KbSource:
    query = select(KbSource).where(KbSource.account_id == account_id, KbSource.id == source_id)
    source = db.scalar(query.with_for_update() if lock else query)
    if source is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Source not found")
    return source


def _read(file: UploadFile, allowed: frozenset[str]) -> tuple[str, bytes]:
    name = (file.filename or "").strip()[:255]
    if extension(name) not in allowed:
        kinds = ", ".join(sorted(e.lstrip(".").upper() for e in allowed))
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, f"Supported files: {kinds}")
    data = file.file.read(MAX_FILE_BYTES + 1)
    if len(data) > MAX_FILE_BYTES:
        raise HTTPException(status.HTTP_413_CONTENT_TOO_LARGE, "The file is larger than 20 MB")
    return name, data


def _stage(path: Path, data: bytes) -> None:
    """Only the service's user may read a staged upload (created 0600, never wider)."""
    path.parent.mkdir(parents=True, exist_ok=True)
    flags = os.O_WRONLY | os.O_CREAT | os.O_TRUNC | getattr(os, "O_BINARY", 0)
    with os.fdopen(os.open(path, flags, 0o600), "wb") as staged:
        staged.write(data)


def _queue(
    db: Session,
    source: KbSource,
    data: bytes | None,
    settings: Settings,
    run: Callable[[int], None],
    *,
    created: bool = False,
    previous_file: tuple[str | None, int | None] | None = None,
) -> AiTask:
    """Creates the task and hands it to the worker; ``data`` is the upload of a file source
    (store sources have none: the worker reads the store). When the worker cannot be reached,
    a source created by this request is removed again, and a Sync Now keeps the file it had."""
    task = new_sync_task(db, source, datetime.now(UTC))
    path = staged_file(settings.omni_ai_data_dir, task)
    if data is not None:
        _stage(path, data)
    db.commit()
    try:
        run(task.id)
    except Exception as exc:
        logger.exception("Could not queue knowledge base sync %s", task.id)
        path.unlink(missing_ok=True)
        if created:
            db.delete(task)
            delete_source(db, source)
        else:
            task.status, task.progress, task.error = "failed", 100, QUEUE_FAILED_MESSAGE
            source.sync_status, source.sync_error = "failed", QUEUE_FAILED_MESSAGE
            source.sync_started_at = None
            if previous_file is not None:
                source.file_name, source.file_size = previous_file
            if source.kind in STORE_KINDS:
                source.next_sync_at = datetime.now(UTC) + RETRY_AFTER_FAILURE
        db.commit()
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, QUEUE_FAILED_MESSAGE) from exc
    return task


def _products_json_url(value: str, settings: Settings) -> str:
    url = value.strip()
    if not is_products_json_url(url):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, PRODUCTS_JSON_MESSAGE)
    check_public_https(url, production=settings.is_production, label="Shopify store URL")
    return url


def _store_base_url(value: str, settings: Settings) -> str:
    url = value.strip().rstrip("/")
    parts = urlsplit(url)
    if (
        parts.scheme not in ("http", "https")
        or not parts.hostname
        or parts.query
        or parts.fragment
        or parts.username is not None
        or parts.password is not None
    ):
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_ENTITY,
            "Store URL must be the store's address (e.g. https://store.com)",
        )
    check_public_https(url, production=settings.is_production, label="Store URL")
    return url


def _store_view(value: str | None) -> str:
    code = (value or "").strip()
    if not STORE_VIEW_RE.fullmatch(code):
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_ENTITY,
            "Store view code may contain only letters, numbers, hyphens, and underscores",
        )
    return code


def _encrypted_token(value: str, settings: Settings) -> str:
    token = value.strip()
    if not token or len(token) > MAX_TOKEN_CHARS:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_ENTITY, "Enter the integration access token"
        )
    return encrypt_string(token, resolve_key(production=settings.is_production))


def _create_store_source(
    db: Session,
    actor: WorkspaceActor,
    settings: Settings,
    run: Callable[[int], None],
    body: ShopifySourceCreate | MagentoSourceCreate,
    *,
    kind: str,
    options: dict[str, Any],
    credentials_enc: str | None = None,
) -> dict[str, Any]:
    source = KbSource(
        account_id=actor.account_id,
        kind=kind,
        name=body.name.strip(),
        description=body.description.strip(),
        structured=True,
        column_config=store_config(kind, options).model_dump(),
        columns=store_columns(kind),
        top_k=body.top_k,
        options=options,
        credentials_enc=credentials_enc,
        periodic_sync=body.periodic_sync,
        agent_desktop=body.agent_desktop,
        next_sync_at=datetime.now(UTC),  # due at once if the first sync never runs
    )
    db.add(source)
    db.flush()
    task = _queue(db, source, None, settings, run, created=True)
    audit.record(actor, "ai.knowledge_source.created", source.id, name=source.name)
    return {**_out(source), "task": _task_out(task)}


def _store_changes(
    source: KbSource, body: SourceUpdate, settings: Settings
) -> tuple[dict[str, Any], str | None]:
    """The new ``options`` and, when a new token was typed, its ciphertext. Raises before
    anything is changed. A change to what the next sync reads marks the source as needing a
    sync until one succeeds."""
    sent = {f for f in ALL_STORE_SETTINGS if getattr(body, f) is not None}
    refused = sorted(sent - STORE_SETTINGS.get(source.kind, frozenset()))
    if refused:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_ENTITY,
            f"This source has no setting {', '.join(refused)}",
        )
    options = dict(source.options or {})
    new_token = (body.access_token or "").strip()
    if body.url is not None:
        if source.kind == "website":
            clean_url = body.url.strip()
            if not clean_url.startswith(("http://", "https://")):
                raise HTTPException(
                    status.HTTP_422_UNPROCESSABLE_ENTITY,
                    "Website URL must start with http:// or https://",
                )
            check_public_https(clean_url, production=settings.is_production, label="Website URL")
            options["url"] = clean_url
        else:
            options["url"] = _products_json_url(body.url, settings)
    if body.base_url is not None:
        base_url = _store_base_url(body.base_url, settings)
        # A stored token is only ever sent to the address it was entered for.
        if source.credentials_enc and base_url != options.get("base_url") and not new_token:
            raise HTTPException(
                status.HTTP_422_UNPROCESSABLE_ENTITY,
                "Enter the access token again when you change the store URL",
            )
        options["base_url"] = base_url
    if body.store_view is not None:
        code = _store_view(body.store_view)
        if code:
            options["store_view"] = code
        else:
            options.pop("store_view", None)
    for name in (
        "exclude_out_of_stock",
        "append_utm",
        "product_type_filter",
        "variant_price_filter",
        "sync_interval_minutes",
        "max_pages",
    ):
        value = getattr(body, name)
        if value is not None:
            options[name] = value
    before = source.options or {}
    if new_token or any(options.get(k) != before.get(k) for k in STORE_OPTION_KEYS):
        options["needs_resync"] = True
    return options, _encrypted_token(new_token, settings) if new_token else None


def _message(exc: Exception) -> str:
    if isinstance(exc, ValidationError):
        return "; ".join(str(e.get("msg", "")).removeprefix("Value error, ") for e in exc.errors())
    return str(exc)


class HelpCenterSwitch(BaseModel):
    enabled: bool


@router.get("/help-center-source")
def show_help_center_source(actor: Admin, db: DbSession) -> dict[str, Any]:
    return {"enabled": help_center.find(db, actor.account_id) is not None}


@router.put("/help-center-source")
def switch_help_center_source(
    body: HelpCenterSwitch, actor: Admin, db: DbSession, settings: AppSettings, run: SyncRunner
) -> dict[str, Any]:
    """The help centre's switch "use the articles in AI answers": On adds the source (AI Agents
    still choose it like any other), Off removes it."""
    source = help_center.find(db, actor.account_id)
    if body.enabled and source is None:
        source = help_center.new_source(actor.account_id)
        db.add(source)
        db.flush()
        _queue(db, source, None, settings, run, created=True)
        audit.record(actor, "ai.knowledge_source.created", source.id, name=source.name)
    elif not body.enabled and source is not None:
        source_id, name = source.id, source.name
        delete_source(db, source)
        db.commit()
        audit.record(actor, "ai.knowledge_source.deleted", source_id, name=name)
    return {"enabled": body.enabled}


@router.get("/knowledge-bases")
def list_sources(
    actor: Reader, db: DbSession, q: Annotated[str, Query(max_length=100)] = ""
) -> dict[str, Any]:
    query = select(KbSource).where(KbSource.account_id == actor.account_id)
    if q.strip():
        pattern = q.strip().replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
        query = query.where(KbSource.name.ilike(f"%{pattern}%", escape="\\"))
    sources = list(db.scalars(query.order_by(KbSource.name, KbSource.id)).all())
    return {"items": _outs(db, actor.account_id, sources)}


@router.get("/knowledge-bases/{source_id}")
def show_source(source_id: int, actor: Reader, db: DbSession) -> dict[str, Any]:
    return _outs(db, actor.account_id, [_get(db, actor.account_id, source_id)])[0]


@router.post("/knowledge-bases/preview")
def preview_table(actor: Admin, file: Annotated[UploadFile, File()]) -> dict[str, Any]:
    """Columns and the first rows of a table, for the Smart Search column step."""
    name, data = _read(file, TABLE_TYPES)
    try:
        table = check_table(name, data)
    except ParseError as exc:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, str(exc)) from exc
    return {
        "columns": table.columns,
        "rows": table.rows,
        "row_count": table.row_count,
    }


@router.post("/knowledge-bases", status_code=status.HTTP_201_CREATED)
def create_document_source(
    actor: Admin,
    db: DbSession,
    settings: AppSettings,
    run: SyncRunner,
    file: Annotated[UploadFile, File()],
    name: Annotated[str, Form(min_length=1, max_length=255)],
    description: Annotated[str, Form(max_length=1000)] = "",
    agent_desktop: Annotated[bool, Form()] = False,
) -> dict[str, Any]:
    file_name, data = _read(file, DOCUMENT_TYPES)
    try:
        check_document(file_name, data)
    except ParseError as exc:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, str(exc)) from exc
    source = KbSource(
        account_id=actor.account_id,
        kind="file",
        name=name.strip(),
        description=description.strip(),
        structured=False,
        options={},
        agent_desktop=agent_desktop,
        file_name=file_name,
        file_size=len(data),
    )
    db.add(source)
    db.flush()
    task = _queue(db, source, data, settings, run, created=True)
    audit.record(actor, "ai.knowledge_source.created", source.id, name=source.name)
    return {**_out(source), "task": _task_out(task)}


@router.post("/knowledge-bases/structured", status_code=status.HTTP_201_CREATED)
def create_table_source(
    actor: Admin,
    db: DbSession,
    settings: AppSettings,
    run: SyncRunner,
    file: Annotated[UploadFile, File()],
    name: Annotated[str, Form(min_length=1, max_length=255)],
    column_config: Annotated[str, Form(max_length=20_000)],
    top_k: Annotated[int, Form(ge=1, le=10)] = 5,
    description: Annotated[str, Form(max_length=1000)] = "",
    agent_desktop: Annotated[bool, Form()] = False,
) -> dict[str, Any]:
    file_name, data = _read(file, TABLE_TYPES)
    try:
        config = ColumnConfig.model_validate(json.loads(column_config))
        table = check_table(file_name, data)
        config.check_against(table.columns)
    except (ValidationError, ValueError) as exc:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, _message(exc)) from exc
    source = KbSource(
        account_id=actor.account_id,
        kind="file",
        name=name.strip(),
        description=description.strip(),
        structured=True,
        column_config=config.model_dump(),
        columns=table.columns,
        top_k=top_k,
        options={},
        agent_desktop=agent_desktop,
        file_name=file_name,
        file_size=len(data),
    )
    db.add(source)
    db.flush()
    task = _queue(db, source, data, settings, run, created=True)
    audit.record(actor, "ai.knowledge_source.created", source.id, name=source.name)
    return {**_out(source), "task": _task_out(task)}


@router.post("/knowledge-bases/shopify", status_code=status.HTTP_201_CREATED)
def create_shopify_source(
    body: ShopifySourceCreate,
    actor: Admin,
    db: DbSession,
    settings: AppSettings,
    run: SyncRunner,
) -> dict[str, Any]:
    """A Smart Search source from a store's ``products.json``; the worker reads the store."""
    options = {
        "url": _products_json_url(body.url, settings),
        "exclude_out_of_stock": body.exclude_out_of_stock,
        "append_utm": body.append_utm,
        "product_type_filter": body.product_type_filter,
        "variant_price_filter": body.variant_price_filter,
    }
    return _create_store_source(db, actor, settings, run, body, kind="shopify", options=options)


@router.post("/knowledge-bases/magento", status_code=status.HTTP_201_CREATED)
def create_magento_source(
    body: MagentoSourceCreate,
    actor: Admin,
    db: DbSession,
    settings: AppSettings,
    run: SyncRunner,
) -> dict[str, Any]:
    """A Smart Search source from a Magento 2 store: REST API with a token (stored encrypted
    and never returned), or public storefront GraphQL without a token."""
    options: dict[str, Any] = {
        "base_url": _store_base_url(body.base_url, settings),
        "sync_interval_minutes": body.sync_interval_minutes,
        "exclude_out_of_stock": body.exclude_out_of_stock,
    }
    store_view = _store_view(body.store_view)
    if store_view:
        options["store_view"] = store_view
    raw_token = (body.access_token or "").strip()
    credentials = _encrypted_token(raw_token, settings) if raw_token else None
    return _create_store_source(
        db, actor, settings, run, body, kind="magento", options=options, credentials_enc=credentials
    )


@router.post("/knowledge-bases/website", status_code=status.HTTP_201_CREATED)
def create_website_source(
    body: WebsiteSourceCreate,
    actor: Admin,
    db: DbSession,
    settings: AppSettings,
    run: SyncRunner,
) -> dict[str, Any]:
    """C6: crawl any public website as a Knowledge Base source."""
    clean_url = body.url.strip()
    if not clean_url.startswith(("http://", "https://")):
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_ENTITY,
            "Website URL must start with http:// or https://",
        )
    check_public_https(clean_url, production=settings.is_production, label="Website URL")
    source = KbSource(
        account_id=actor.account_id,
        kind="website",
        name=body.name.strip(),
        description=body.description.strip(),
        structured=False,
        options={
            "url": clean_url,
            "max_pages": body.max_pages,
            "sync_interval_minutes": body.sync_interval_minutes,
        },
        periodic_sync=body.periodic_sync,
        agent_desktop=body.agent_desktop,
        next_sync_at=datetime.now(UTC),
    )
    db.add(source)
    db.flush()
    task = _queue(db, source, None, settings, run, created=True)
    audit.record(actor, "ai.knowledge_source.created", source.id, name=source.name)
    return {**_out(source), "task": _task_out(task)}


@router.post("/knowledge-bases/{source_id}/sync", status_code=status.HTTP_202_ACCEPTED)
def sync_source(
    source_id: int,
    actor: Admin,
    db: DbSession,
    settings: AppSettings,
    run: SyncRunner,
    file: Annotated[UploadFile | None, File()] = None,
) -> dict[str, Any]:
    """Sync now: a file source gets the new upload (same columns for Smart Search); a store
    source is read again from the store. The upload is read and checked before the source's
    row is locked, so a slow upload never holds the lock."""
    source = _get(db, actor.account_id, source_id)
    data: bytes | None = None
    if source.kind in STORE_KINDS or source.kind in ("website", help_center.KIND):
        if file is not None:
            raise HTTPException(
                status.HTTP_422_UNPROCESSABLE_ENTITY, "This source syncs from its store"
            )
    else:
        if file is None:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Upload the new file to sync")
        file_name, data = _read(file, TABLE_TYPES if source.structured else DOCUMENT_TYPES)
        try:
            if source.structured:
                if list(source.columns or []) != check_table(file_name, data).columns:
                    raise ParseError(COLUMNS_FIXED_MESSAGE)
            else:
                check_document(file_name, data)
        except ParseError as exc:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, str(exc)) from exc
    db.commit()  # nothing is held while the upload was read
    # Two clicks at once must not both pass the checks below.
    source = _get(db, actor.account_id, source_id, lock=True)
    db.refresh(source)
    now = datetime.now(UTC)
    if sync_running(source, now):
        raise HTTPException(status.HTTP_409_CONFLICT, "This source is already syncing")
    allowed_at = _next_sync(source)
    if allowed_at and allowed_at > now:
        raise HTTPException(
            status.HTTP_429_TOO_MANY_REQUESTS,
            COOLDOWN_MESSAGE,
            headers={"Retry-After": str(int((allowed_at - now).total_seconds()) + 1)},
        )
    if data is None:
        return _task_out(_queue(db, source, None, settings, run))
    previous = (source.file_name, source.file_size)
    source.file_name, source.file_size = file_name, len(data)
    task = _queue(db, source, data, settings, run, previous_file=previous)
    audit.record(actor, "ai.knowledge_source.updated", source.id, name=source.name, fields=["file"])
    return _task_out(task)


def _audited(source: KbSource) -> dict[str, Any]:
    fields = ("name", "description", "top_k", "periodic_sync", "agent_desktop")
    return {
        **(source.options or {}),
        **{f: getattr(source, f) for f in fields},
        "access_token": source.credentials_enc,
    }


@router.put("/knowledge-bases/{source_id}")
def update_source(
    source_id: int, body: SourceUpdate, actor: Admin, db: DbSession, settings: AppSettings
) -> dict[str, Any]:
    # Locked like a sync's replace, so neither overwrites the other's ``options``.
    source = _get(db, actor.account_id, source_id, lock=True)
    before = _audited(source)
    options, credentials_enc = _store_changes(source, body, settings)
    if body.periodic_sync and source.kind == "file":
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_ENTITY, "Only store sources sync automatically"
        )
    if body.live_price_mcp_tool is not None:
        val = body.live_price_mcp_tool.strip()
        if val:
            options["live_price_mcp_tool"] = val
        else:
            options.pop("live_price_mcp_tool", None)
    if body.live_price_sku_column is not None:
        val = body.live_price_sku_column.strip()
        if val:
            options["live_price_sku_column"] = val
        else:
            options.pop("live_price_sku_column", None)
    if body.max_price_age_hours is not None:
        options["max_price_age_hours"] = body.max_price_age_hours
    source.options = options
    if credentials_enc:
        source.credentials_enc = credentials_enc
    if body.sync_interval_minutes and source.synced_at and source.sync_status == "synced":
        interval = timedelta(minutes=body.sync_interval_minutes)
        source.next_sync_at = _aware(source.synced_at) + interval
    if body.name is not None:
        source.name = body.name.strip()
    if body.description is not None:
        source.description = body.description.strip()
    if body.top_k is not None:
        source.top_k = body.top_k
    if body.periodic_sync is not None:
        source.periodic_sync = body.periodic_sync
    if body.agent_desktop is not None:
        source.agent_desktop = body.agent_desktop
        if body.agent_desktop:
            from app.assist.drafts import invalidate_no_source_suggestions

            invalidate_no_source_suggestions(db, actor.account_id)
    db.commit()
    if fields := audit.changed(before, _audited(source)):
        audit.record(
            actor, "ai.knowledge_source.updated", source.id, name=source.name, fields=fields
        )
    out = _out(source)
    versions.shared_changed(
        db,
        actor.account_id,
        "source",
        [source_id],
        actor.user_id,
        evals_router.enqueue_eval_run,
    )
    return out


@router.delete("/knowledge-bases/{source_id}", status_code=status.HTTP_204_NO_CONTENT)
def remove_source(source_id: int, actor: Admin, db: DbSession) -> Response:
    source = _get(db, actor.account_id, source_id)
    name = source.name
    delete_source(db, source)
    db.commit()
    audit.record(actor, "ai.knowledge_source.deleted", source_id, name=name)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get("/tasks/{task_id}")
def show_task(task_id: int, actor: Reader, db: DbSession) -> dict[str, Any]:
    task = db.scalar(
        select(AiTask).where(AiTask.account_id == actor.account_id, AiTask.id == task_id)
    )
    if task is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Task not found")
    return _task_out(task)


@router.get("/knowledge-bases/{source_id}/search")
def search_source(
    source_id: int,
    actor: AnyMember,
    db: DbSession,
    settings: AppSettings,
    q: Annotated[str, Query(min_length=1, max_length=500)],
) -> dict[str, Any]:
    """Agent-desktop lookup (field feedback B7): agents may search sources shared with the
    agent desktop; supervisors and admins may search any source of the workspace."""
    source = _get(db, actor.account_id, source_id)
    if actor.role == "agent" and not source.agent_desktop:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "This source is not shared with agents")
    embed = safe_embedder_for(db, actor.account_id, production=settings.is_production)
    if source.structured:
        return {"rows": search_rows(db, source, q, embed=embed)}
    return {"chunks": search_chunks(db, source, q, embed)}


class TestSearchRequest(BaseModel):
    query: str = Field(min_length=1, max_length=500)
    history: list[str] = Field(default_factory=list, max_length=10)


@router.post("/knowledge-bases/{source_id}/test-search")
def test_search_source(
    source_id: int,
    body: TestSearchRequest,
    actor: Admin,
    db: DbSession,
    settings: AppSettings,
) -> dict[str, Any]:
    """C0.7 Admin test-search: shows matched products and live checked prices."""
    from dataclasses import asdict

    from app.kb.live_price import build_mcp_price_caller, check_live_prices
    from app.kb.search import search_rows_detailed
    from app.secret_box import SecretBoxError, decrypt_string, resolve_key

    source = _get(db, actor.account_id, source_id)
    embed = safe_embedder_for(db, actor.account_id, production=settings.is_production)
    if not source.structured:
        chunks = search_chunks(db, source, body.query, embed)
        return {
            "parsed": None,
            "products": [],
            "similar": [],
            "chunks": chunks,
            "live_checked": False,
        }

    res = search_rows_detailed(db, source, body.query, embed=embed, history=body.history)
    token = ""
    if source.credentials_enc:
        try:
            token = decrypt_string(
                source.credentials_enc, resolve_key(production=settings.is_production)
            )
        except SecretBoxError:
            token = ""
    mcp_caller = build_mcp_price_caller(db, actor.account_id, production=settings.is_production)
    price_report = check_live_prices(
        source,
        res.exact,
        token=token,
        product_name=settings.omni_ai_product_name,
        mcp_caller=mcp_caller,
    )
    return {
        "parsed": None,  # the browser's contract; the matcher returns no parsed intent
        "multiple_variants": res.multiple_variants,
        "live_checked": price_report.live_checked,
        "store_refused": price_report.store_refused,
        "checked_at": price_report.checked_at,
        "products": [asdict(p) for p in price_report.products],
        "similar": [
            {
                "sku": str(r.get("sku") or ""),
                "name": str(r.get("name") or r.get("title") or ""),
                "differs": str(r.get("differs") or ""),
            }
            for r in res.similar
        ],
        "case": res.case,
        "unknown_words": res.unknown_words,
        "not_confirmed": [
            {"sku": str(r.get("sku") or ""), "name": str(r.get("name") or r.get("title") or "")}
            for r in res.unconfirmed
        ],
    }
