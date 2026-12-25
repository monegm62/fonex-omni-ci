"""Load parsed content into a source (rows or chunks) and run a sync task.

A sync replaces the source's rows or chunks in one transaction, so searches see either the
old content or the new one, never a mix. Embeddings are added when the workspace configured
an embedding provider; full-text search works without them. Vectors are made and inserted one
batch at a time, so a large table never holds all of its vectors in memory.
"""

import logging
from collections.abc import Callable, Sequence
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from celery.exceptions import SoftTimeLimitExceeded
from sqlalchemy import delete, func, insert, select, update
from sqlalchemy.orm import Session

from app.kb.catalog import forget
from app.kb.columns import ColumnConfig, match_values, prepare_row
from app.kb.parsing import (
    COLUMNS_FIXED_MESSAGE,
    ParseError,
    Table,
    parse_document,
    parse_table,
)
from app.kb.text import chunk_text, normalize
from app.models import EMBEDDING_DIMS, AiTask, KbChunk, KbRow, KbSource
from app.providers.base import ProviderError

PROGRAM_OWNED_SCHEMA_KINDS = frozenset({"shopify", "magento"})

logger = logging.getLogger(__name__)
INSERT_BATCH = 1000
EMBED_BATCH = 100
EMBED_TEXT_CHARS = 8000  # stays under the providers' per-input token limit
Embed = Callable[[list[str]], list[list[float]]]
OPEN_STATUSES = ("queued", "progress")
SOURCE_DELETED_MESSAGE = "The source was deleted"
GENERIC_FAILURE_MESSAGE = "The sync failed; try again"
TIME_LIMIT_MESSAGE = "The sync took too long and was stopped; try again later"


def _embeddings(texts: Sequence[str], embed: Embed | None) -> list[list[float] | None]:
    """One vector per non-empty text (None for empty ones, which providers refuse)."""
    vectors: list[list[float] | None] = [None] * len(texts)
    if embed is None:
        return vectors
    todo = [(i, t[:EMBED_TEXT_CHARS]) for i, t in enumerate(texts) if t.strip()]
    for start in range(0, len(todo), EMBED_BATCH):
        batch = todo[start : start + EMBED_BATCH]
        answer = embed([t for _i, t in batch])
        if len(answer) != len(batch):
            raise ProviderError(
                f"The embedding model returned {len(answer)} of {len(batch)} vectors"
            )
        for (i, _text), vector in zip(batch, answer, strict=True):
            if len(vector) != EMBEDDING_DIMS:
                raise ProviderError(
                    f"The embedding model returned {len(vector)} dimensions; "
                    f"Smart Search needs {EMBEDDING_DIMS}"
                )
            vectors[i] = vector
    return vectors


def _lock_source(db: Session, source: KbSource) -> None:
    """Serialises syncs of one source: a second replace waits for the first to commit. The
    settings in ``options`` are read again under the lock, so a change an admin saved while
    the worker was reading the store is kept (the settings API takes the same lock)."""
    db.refresh(source, attribute_names=["options"], with_for_update=True)


def _embedding_options(embed: Embed | None) -> dict[str, Any]:
    return {"embedded": embed is not None, "embedding_model": getattr(embed, "model", None)}


def load_table(
    db: Session,
    source: KbSource,
    table: Table,
    embed: Embed | None = None,
    config: ColumnConfig | None = None,
) -> int:
    """``config`` replaces the source's column roles in the same transaction (store sources:
    the roles follow the settings the catalogue was read with)."""
    config = config or ColumnConfig.model_validate(source.column_config or {})
    config.check_against(table.columns)
    if (
        source.kind not in PROGRAM_OWNED_SCHEMA_KINDS
        and source.columns
        and list(source.columns) != table.columns
    ):
        raise ParseError(COLUMNS_FIXED_MESSAGE)
    prepared = [prepare_row(config, row) for row in table.rows]
    _lock_source(db, source)
    source.column_config = config.model_dump()
    db.execute(delete(KbRow).where(KbRow.kb_source_id == source.id))
    for start in range(0, len(prepared), INSERT_BATCH):
        batch = prepared[start : start + INSERT_BATCH]
        vectors = _embeddings([search for _, search in batch], embed)
        db.execute(
            insert(KbRow),
            [
                {
                    "kb_source_id": source.id,
                    "account_id": source.account_id,
                    "row_key": str(start + i + 1),
                    "cols": cols,
                    "search_text": search,
                    "embedding": vectors[i],
                }
                for i, (cols, search) in enumerate(batch)
            ],
        )
        del vectors
    source.columns = table.columns
    source.options = {
        **(source.options or {}),
        "match_values": match_values(config, [cols for cols, _ in prepared]),
        **_embedding_options(embed),
    }
    source.item_count = len(prepared)
    forget(source.id)  # the matcher learns the new rows on the next question
    return len(prepared)


def load_document(db: Session, source: KbSource, text: str, embed: Embed | None = None) -> int:
    chunks = chunk_text(text)
    _lock_source(db, source)
    db.execute(delete(KbChunk).where(KbChunk.kb_source_id == source.id))
    for start in range(0, len(chunks), INSERT_BATCH):
        batch = chunks[start : start + INSERT_BATCH]
        vectors = _embeddings(batch, embed)
        db.execute(
            insert(KbChunk),
            [
                {
                    "kb_source_id": source.id,
                    "account_id": source.account_id,
                    "ordinal": start + i,
                    "text": chunk,
                    "search_text": normalize(chunk),
                    "embedding": vectors[i],
                }
                for i, chunk in enumerate(batch)
            ],
        )
        del vectors
    source.options = {**(source.options or {}), **_embedding_options(embed)}
    source.item_count = len(chunks)
    return len(chunks)


def staged_file(data_dir: str, task: AiTask) -> Path:
    return Path(data_dir) / "kb-uploads" / f"{task.account_id}-{task.id}.upload"


def _source_of(db: Session, task: AiTask) -> KbSource | None:
    return db.scalar(
        select(KbSource).where(
            KbSource.id == task.target_id, KbSource.account_id == task.account_id
        )
    )


def is_newest_open_task(db: Session, task: AiTask) -> bool:
    """A sync runs only while it is the newest queued or running task of its target (of the
    same kind), so a task a newer sync replaced (or a duplicate delivery) never runs next to
    that sync."""
    newest = db.scalar(
        select(func.max(AiTask.id)).where(
            AiTask.kind == task.kind,
            AiTask.account_id == task.account_id,
            AiTask.target_id == task.target_id,
            AiTask.status.in_(OPEN_STATUSES),
        )
    )
    return newest == task.id


def stop_open_tasks(db: Session, source: KbSource) -> None:
    """A new sync replaces the source's queued or running ones (a sync stuck for 30 minutes is
    taken as dead)."""
    db.execute(
        update(AiTask)
        .where(
            AiTask.kind == "kb_sync",
            AiTask.account_id == source.account_id,
            AiTask.target_id == source.id,
            AiTask.status.in_(OPEN_STATUSES),
        )
        .values(status="failed", progress=100, error="Stopped: a newer sync started")
    )


def claim_task(db: Session, task_id: int) -> AiTask | None:
    """The task when the worker should run it now, else None."""
    task = db.scalar(select(AiTask).where(AiTask.id == task_id))
    if task is None or task.status not in OPEN_STATUSES or not is_newest_open_task(db, task):
        return None
    return task


def record_failure(db: Session, task: AiTask, message: str) -> KbSource | None:
    """After a rollback: the source is read again (it may have been deleted meanwhile)."""
    source = _source_of(db, task)
    _finish(source, task, "failed", message if source else SOURCE_DELETED_MESSAGE)
    return source


def commit_outcome(
    db: Session, task_id: int, deleted_message: str = SOURCE_DELETED_MESSAGE
) -> None:
    """The last commit of a sync never raises: when the target vanished just before it, the
    task still ends failed. (Takes the id: after a failed flush no attribute may be loaded.)"""
    try:
        db.commit()
    except Exception:
        db.rollback()
        logger.exception("Could not record the outcome of sync task %s", task_id)
        db.execute(
            update(AiTask)
            .where(AiTask.id == task_id)
            .values(status="failed", progress=100, error=deleted_message)
        )
        db.commit()


def run_file_sync(
    db: Session,
    task_id: int,
    data_dir: str,
    embed_for: Callable[[int], Embed | None] = lambda _account: None,
) -> None:
    """Worker side of a file sync: parse the staged upload, replace the content, record the
    outcome on the task and the source. Always removes the staged file."""
    task = claim_task(db, task_id)
    if task is None:
        return
    source = _source_of(db, task)
    path = staged_file(data_dir, task)
    try:
        if source is None:
            raise ParseError(SOURCE_DELETED_MESSAGE)
        task.status, task.progress = "progress", 10
        db.commit()
        data = path.read_bytes()
        name, structured = source.file_name or "", source.structured
        content: Table | str = parse_table(name, data) if structured else parse_document(name, data)
        embed = embed_for(task.account_id)
        db.commit()  # no transaction stays open while the content is embedded and loaded
        if isinstance(content, Table):
            load_table(db, source, content, embed)
        else:
            load_document(db, source, content, embed)
        _finish(source, task, "synced", None)
    except (ParseError, ProviderError) as exc:
        db.rollback()
        record_failure(db, task, str(exc))
    except SoftTimeLimitExceeded:
        db.rollback()
        record_failure(db, task, TIME_LIMIT_MESSAGE)
    except Exception:
        logger.exception("Knowledge Base sync %s failed", task_id)
        db.rollback()
        record_failure(db, task, GENERIC_FAILURE_MESSAGE)
    finally:
        path.unlink(missing_ok=True)
    commit_outcome(db, task_id)


def _finish(source: KbSource | None, task: AiTask, status: str, error: str | None) -> None:
    now = datetime.now(UTC)
    task.status = "completed" if status == "synced" else "failed"
    task.progress = 100
    task.error = error
    if source is not None:
        source.sync_status = status
        source.sync_error = error
        if status == "synced":
            source.synced_at = now
            from sqlalchemy.orm import object_session

            sess = object_session(source)
            if sess is not None:
                from app.assist.drafts import invalidate_no_source_suggestions

                invalidate_no_source_suggestions(sess, source.account_id)


def options_summary(source: KbSource) -> dict[str, Any]:
    """What the UI may see of ``options`` (no internal match lists)."""
    keep = (
        "url",
        "exclude_out_of_stock",
        "append_utm",
        "product_type_filter",
        "variant_price_filter",
        "base_url",
        "store_view",
        "sync_interval_minutes",
        "price_uncertain",
        "live_price_mcp_tool",
        "live_price_sku_column",
        "max_price_age_hours",
        "max_pages",
        "pages_read",
        "pages_skipped",
        "truncated",
    )
    return {k: v for k, v in (source.options or {}).items() if k in keep}
