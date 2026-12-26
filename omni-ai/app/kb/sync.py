"""Store syncs in the worker, and the periodic schedule for store sources.

A store sync reads the whole catalogue first (no lock held, nothing changed yet), then replaces
the rows in one transaction like a file sync, so a store that fails or answers badly leaves the
old rows in place. After a successful sync the next one is due a day later (Shopify) or after
the source's interval (Magento); after a failure, an hour later. A sync still marked as running
30 minutes after it started is taken as dead (the worker's hard time limit is shorter), so Sync
Now and the schedule may start a new one.
"""

import logging
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from hashlib import sha256

from celery.exceptions import SoftTimeLimitExceeded
from fastapi import HTTPException
from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from app import company_state
from app.config import get_settings
from app.kb import help_center
from app.kb.ingest import (
    GENERIC_FAILURE_MESSAGE,
    SOURCE_DELETED_MESSAGE,
    TIME_LIMIT_MESSAGE,
    Embed,
    _finish,
    _source_of,
    claim_task,
    commit_outcome,
    is_newest_open_task,
    load_document,
    load_table,
    lock_source,
    record_failure,
    run_file_sync,
    stop_open_tasks,
)
from app.kb.parsing import ParseError, Table
from app.kb.stores import (
    PRODUCT_FACT_COLUMNS,
    STORE_KINDS,
    STORE_OPTION_KEYS,
    StoreError,
    fetch_magento,
    fetch_shopify,
    store_config,
)
from app.models import AiTask, KbSource
from app.net import check_public_https
from app.providers.base import ProviderError
from app.secret_box import SecretBoxError, decrypt_string, resolve_key

logger = logging.getLogger(__name__)
SHOPIFY_INTERVAL = timedelta(days=1)
DEFAULT_MAGENTO_MINUTES = 60
RETRY_AFTER_FAILURE = timedelta(hours=1)
STALE_SYNC = timedelta(minutes=30)
DUE_BATCH = 100
QUEUE_FAILED_MESSAGE = "The sync could not be started; try again"
EmbedFor = Callable[[int], Embed | None]


def _no_embeddings(_account_id: int) -> Embed | None:
    return None


def _aware(value: datetime) -> datetime:
    return value if value.tzinfo else value.replace(tzinfo=UTC)


def sync_running(source: KbSource, now: datetime) -> bool:
    """Marked as syncing and started less than 30 minutes ago (no start time: running)."""
    if source.sync_status != "syncing":
        return False
    started = source.sync_started_at
    return started is None or now - _aware(started) < STALE_SYNC


def sync_interval(source: KbSource) -> timedelta:
    if source.kind == "magento":
        minutes = (source.options or {}).get("sync_interval_minutes") or DEFAULT_MAGENTO_MINUTES
        return timedelta(minutes=int(minutes))
    if source.kind == "website":
        minutes = (source.options or {}).get("sync_interval_minutes") or 1440
        return timedelta(minutes=int(minutes))
    if source.kind == help_center.KIND:
        return help_center.INTERVAL
    return SHOPIFY_INTERVAL


def new_sync_task(db: Session, source: KbSource, now: datetime) -> AiTask:
    """The task row the UI follows; the source shows as syncing until the worker finishes.
    Older queued or running tasks of the source (a dead sync) end failed."""
    stop_open_tasks(db, source)
    task = AiTask(
        account_id=source.account_id, kind="kb_sync", target_id=source.id, status="queued"
    )
    db.add(task)
    source.sync_status, source.sync_error = "syncing", None
    source.sync_started_at = now
    db.flush()
    return task


def _check_address(url: object, production: bool, label: str) -> None:
    """Again in the worker: a name that was public when saved may point inside later."""
    try:
        check_public_https(str(url or ""), production=production, label=label)
    except HTTPException as exc:
        raise StoreError(str(exc.detail)) from exc


def _store_table(
    source: KbSource,
    options: dict[str, object],
    *,
    production: bool,
    product_name: str | None = None,
) -> Table:
    if source.kind == "shopify":
        _check_address(options.get("url"), production, "Shopify store URL")
        return fetch_shopify(options)
    _check_address(options.get("base_url"), production, "Store URL")
    token = ""
    if source.credentials_enc:
        try:
            token = decrypt_string(source.credentials_enc, resolve_key(production=production))
        except SecretBoxError as exc:
            raise StoreError("The stored access token cannot be read; enter it again") from exc
    name = product_name if product_name is not None else get_settings().omni_ai_product_name
    return fetch_magento(options, token, product_name=name)


def _record_failure(db: Session, task: AiTask, message: str) -> None:
    source = record_failure(db, task, message)
    if source is not None:
        source.next_sync_at = datetime.now(UTC) + RETRY_AFTER_FAILURE


def _store_settings(options: dict[str, object]) -> dict[str, object]:
    return {k: options.get(k) for k in STORE_OPTION_KEYS}


def run_store_sync(
    db: Session,
    task_id: int,
    embed_for: EmbedFor = _no_embeddings,
    *,
    production: bool = False,
    product_name: str | None = None,
) -> None:
    """Worker side of a Shopify or Magento sync; the outcome lands on the task and source."""
    task = claim_task(db, task_id)
    if task is None:
        return
    source = _source_of(db, task)
    try:
        if source is None:
            raise StoreError(SOURCE_DELETED_MESSAGE)
        task.status, task.progress = "progress", 10
        db.commit()
        options = dict(source.options or {})  # the settings the catalogue is read with
        config = store_config(source.kind, options)
        table = _store_table(source, options, production=production, product_name=product_name)
        task.progress = 60
        db.commit()
        embed = embed_for(task.account_id)
        db.commit()  # no transaction stays open while the rows are embedded and loaded
        load_table(db, source, table, embed, config)  # reads ``options`` again under the lock
        saved = dict(source.options)
        # Settings saved while the store was read apply from the next sync.
        changed = _store_settings(saved) != _store_settings(options)
        saved["needs_resync"] = changed
        source.options = saved
        _finish(source, task, "synced", None)
        source.next_sync_at = datetime.now(UTC) + sync_interval(source)
    except (StoreError, ParseError, ProviderError) as exc:
        db.rollback()
        _record_failure(db, task, str(exc))
    except SoftTimeLimitExceeded:
        db.rollback()
        _record_failure(db, task, TIME_LIMIT_MESSAGE)
    except Exception:
        logger.exception("Knowledge Base store sync %s failed", task_id)
        db.rollback()
        _record_failure(db, task, GENERIC_FAILURE_MESSAGE)
    commit_outcome(db, task_id)


def run_website_sync(
    db: Session,
    task_id: int,
    embed_for: EmbedFor = _no_embeddings,
    *,
    production: bool = False,
    product_name: str | None = None,
) -> None:
    """Worker side of a Website Knowledge Base sync (Phase 11 C6)."""
    from app.kb.website import DEFAULT_MAX_PAGES, crawl_website, pages_to_document_text

    task = claim_task(db, task_id)
    if task is None:
        return
    source = _source_of(db, task)
    try:
        if source is None:
            raise StoreError(SOURCE_DELETED_MESSAGE)
        task.status, task.progress = "progress", 10
        db.commit()
        options = dict(source.options or {})
        url = str(options.get("url") or "")
        _check_address(url, production, "Website URL")
        max_pages = int(options.get("max_pages") or DEFAULT_MAX_PAGES)
        name = product_name if product_name is not None else get_settings().omni_ai_product_name
        pages = crawl_website(url, max_pages=max_pages, production=production, product_name=name)
        doc_text = pages_to_document_text(pages)
        task.progress = 60
        db.commit()
        embed = embed_for(task.account_id)
        db.commit()
        load_document(db, source, doc_text, embed)
        saved = dict(source.options or {})
        saved["page_count"] = len(pages)
        saved["needs_resync"] = False
        source.options = saved
        _finish(source, task, "synced", None)
        source.next_sync_at = datetime.now(UTC) + sync_interval(source)
    except (StoreError, ParseError, ProviderError) as exc:
        db.rollback()
        _record_failure(db, task, str(exc))
    except SoftTimeLimitExceeded:
        db.rollback()
        _record_failure(db, task, TIME_LIMIT_MESSAGE)
    except Exception:
        logger.exception("Knowledge Base website sync %s failed", task_id)
        db.rollback()
        _record_failure(db, task, GENERIC_FAILURE_MESSAGE)
    commit_outcome(db, task_id)


def run_help_center_sync(db: Session, task_id: int, embed_for: EmbedFor = _no_embeddings) -> None:
    """Worker side of the help centre source: the articles are read from omni-core."""
    task = claim_task(db, task_id)
    if task is None:
        return
    source = _source_of(db, task)
    try:
        if source is None:
            raise StoreError(SOURCE_DELETED_MESSAGE)
        task.status, task.progress = "progress", 10
        db.commit()
        text = help_center.document(task.account_id)
        embed = embed_for(task.account_id)
        db.commit()
        lock_source(db, source)
        # A newer sync may have finished while this one was reading: its text must stay.
        if not is_newest_open_task(db, task):
            db.rollback()
            return
        model = getattr(embed, "model", None)
        digest = sha256(f"{embed is not None}\0{model}\0{text}".encode()).hexdigest()
        if (source.options or {}).get("digest") != digest:
            load_document(db, source, text, embed)
            source.options = {**(source.options or {}), "digest": digest}
        _finish(source, task, "synced", None)
        source.next_sync_at = datetime.now(UTC) + sync_interval(source)
    except (StoreError, ParseError, ProviderError) as exc:
        db.rollback()
        _record_failure(db, task, str(exc))
    except SoftTimeLimitExceeded:
        db.rollback()
        _record_failure(db, task, TIME_LIMIT_MESSAGE)
    except Exception:
        logger.exception("Help center sync %s failed", task_id)
        db.rollback()
        _record_failure(db, task, GENERIC_FAILURE_MESSAGE)
    commit_outcome(db, task_id)


def run_kb_sync(
    db: Session,
    task_id: int,
    data_dir: str,
    embed_for: EmbedFor = _no_embeddings,
    *,
    production: bool = False,
    product_name: str | None = None,
) -> None:
    """The worker entry for every Knowledge Base sync: files read their staged upload, stores
    and websites are read over HTTP."""
    kind = db.scalar(
        select(KbSource.kind)
        .join(
            AiTask,
            (AiTask.target_id == KbSource.id) & (AiTask.account_id == KbSource.account_id),
        )
        .where(AiTask.id == task_id)
    )
    if kind in STORE_KINDS:
        run_store_sync(db, task_id, embed_for, production=production, product_name=product_name)
    elif kind == help_center.KIND:
        run_help_center_sync(db, task_id, embed_for)
    elif kind == "website":
        run_website_sync(db, task_id, embed_for, production=production, product_name=product_name)
    else:
        run_file_sync(db, task_id, data_dir, embed_for)


def _needs_schema_upgrade_sync(source: KbSource) -> bool:
    """True when an existing synced store source lacks the current product fact columns."""
    if source.kind not in STORE_KINDS or source.sync_status != "synced":
        return False
    cols = set(source.columns or [])
    return not set(PRODUCT_FACT_COLUMNS).issubset(cols)


def claim_due_sources(db: Session, now: datetime, limit: int = DUE_BATCH) -> list[AiTask]:
    """Marks due periodic store/website sources (and pre-update store sources needing a one-time
    schema upgrade sync) of every workspace as syncing, with a task each; the caller commits. On
    PostgreSQL the rows are locked with SKIP LOCKED, so two overlapping runs never claim the same
    source. A sync running for 30 minutes is taken as dead."""
    not_running = or_(
        KbSource.sync_status != "syncing",
        KbSource.sync_started_at < now - STALE_SYNC,
    )
    due_query = (
        select(KbSource)
        .where(
            KbSource.periodic_sync,
            KbSource.kind.in_(sorted(STORE_KINDS | {"website", help_center.KIND})),
            KbSource.next_sync_at <= now,
            not_running,
        )
        .order_by(KbSource.next_sync_at, KbSource.id)
        .limit(limit)
    )
    if db.get_bind().dialect.name == "postgresql":
        due_query = due_query.with_for_update(skip_locked=True)
    claimed_sources = []
    for source in db.scalars(due_query).all():
        if company_state.company_active(source.account_id):
            claimed_sources.append(source)
        else:  # later, so that it does not stay at the head of the due queue
            source.next_sync_at = now + timedelta(hours=1)
    claimed_ids = {s.id for s in claimed_sources}

    remaining = max(0, limit - len(claimed_sources))
    if remaining > 0:
        upgrade_query = (
            select(KbSource)
            .where(
                KbSource.kind.in_(sorted(STORE_KINDS)),
                KbSource.sync_status == "synced",
            )
            .order_by(KbSource.id)
        )
        if db.get_bind().dialect.name == "postgresql":
            upgrade_query = upgrade_query.with_for_update(skip_locked=True)
        for src in db.scalars(upgrade_query).all():
            if len(claimed_sources) >= limit:
                break
            if (
                src.id not in claimed_ids
                and _needs_schema_upgrade_sync(src)
                and company_state.company_active(src.account_id)
            ):
                claimed_sources.append(src)
                claimed_ids.add(src.id)

    return [new_sync_task(db, source, now) for source in claimed_sources]


def queue_due_syncs(
    db: Session, run: Callable[[int], None], now: datetime | None = None
) -> list[int]:
    """The periodic beat: queue a sync for every due source. Returns the task ids."""
    tasks = claim_due_sources(db, now or datetime.now(UTC))
    db.commit()
    for task in tasks:
        try:
            run(task.id)
        except Exception:
            logger.exception("Could not queue knowledge base sync %s", task.id)
            _record_failure(db, task, QUEUE_FAILED_MESSAGE)
            source = _source_of(db, task)
            if source is not None:
                source.sync_started_at = None  # an admin may retry at once
            db.commit()
    return [task.id for task in tasks]
