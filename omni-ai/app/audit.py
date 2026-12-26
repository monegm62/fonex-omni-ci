"""Changes to AI settings go to omni-core's audit log (``omni.audit_logs``).

A row holds names, ids and which fields changed: never a value, a secret, a prompt or a
customer's text. omni-core refuses any other action or metadata key
(``Omni::Internal::V1::AuditLogsController``).
"""

import logging
from collections.abc import Iterable, Mapping
from typing import Any

from sqlalchemy import event
from sqlalchemy.orm import Session

from app.celery_app import celery_app
from app.config import get_settings
from app.core_client import CoreUnavailable, get_core_client
from app.workspace import WorkspaceActor

logger = logging.getLogger(__name__)

ACTIONS = frozenset(
    {
        *(
            f"ai.agent.{verb}"
            for verb in (
                "created",
                "updated",
                "published",
                "restored",
                "draft_discarded",
                "deleted",
            )
        ),
        *(
            f"ai.{kind}.{verb}"
            for kind in ("skill", "knowledge_source", "mcp_server", "custom_tool")
            for verb in ("created", "updated", "deleted")
        ),
        "ai.channel_link.updated",
        "ai.channel_link.deleted",
        "ai.settings.updated",
        "ai.transcription_settings.updated",
        "ai.catalog_enrichment.turned_on",
        "ai.catalog_enrichment.turned_off",
        # Notices (``app.cost_alerts``): nobody did them, so they name no user.
        "ai.cost_limit.warning",
        "ai.cost_limit.reached",
    }
)
MAX_TEXT = 200  # omni-core's limit for one metadata value
SEND_TIMEOUT_SECONDS = 2.0
Entry = dict[str, Any]
_PENDING = "audit_entries"


def changed(before: Mapping[str, Any], after: Mapping[str, Any]) -> list[str]:
    """The names (never the values) of what differs."""
    return sorted(k for k in {*before, *after} if before.get(k) != after.get(k))


def entry(
    account_id: int,
    user_id: int | None,
    action: str,
    target_id: int | None = None,
    *,
    name: str | None = None,
    fields: Iterable[str] = (),
    agent_id: int | None = None,
) -> Entry:
    assert action in ACTIONS, action
    metadata: dict[str, Any] = {}
    if name:
        metadata["name"] = name[:MAX_TEXT]
    if listed := ", ".join(fields):
        metadata["fields"] = listed[:MAX_TEXT]
    if agent_id is not None:
        metadata["agent_id"] = agent_id
    return {
        "account_id": account_id,
        "actor_user_id": user_id,
        "action": action,
        "target_type": action.rsplit(".", 1)[0],
        "target_id": None if target_id is None else str(target_id),
        "metadata": metadata,
    }


def record(
    actor: WorkspaceActor, action: str, target_id: int | None = None, **details: Any
) -> None:
    """Call it after the change is committed."""
    deliver(entry(actor.account_id, actor.user_id, action, target_id, **details))


def on_commit(db: Session, row: Entry) -> None:
    """For a change made below a router: delivered when ``db`` commits, dropped if it does not."""
    db.info.setdefault(_PENDING, []).append(row)


@event.listens_for(Session, "after_commit")
def _after_commit(session: Session) -> None:
    for row in session.info.pop(_PENDING, []):
        deliver(row)


@event.listens_for(Session, "after_rollback")
def _after_rollback(session: Session) -> None:
    session.info.pop(_PENDING, None)


def send(row: Entry) -> bool:
    """False: try again later. A row omni-core refuses as invalid is not tried again."""
    try:
        response = get_core_client(get_settings()).post(
            "/audit-logs",
            account_id=row["account_id"],
            body=row,
            timeout=SEND_TIMEOUT_SECONDS,
        )
    except CoreUnavailable:
        return False
    if response.status_code == 422:
        logger.error("omni-core refused an audit row: %s", _ids(row))
        return True
    return response.status_code == 201


def deliver(row: Entry) -> None:
    # The change is saved already: a row that cannot be written now is retried by Celery.
    try:
        if not send(row):
            retry_send.apply_async(args=[row], countdown=60, retry=False)
    except Exception:
        logger.exception("Audit row lost: %s", _ids(row))


@celery_app.task(name="omni_ai.audit_send", bind=True, max_retries=60)  # type: ignore[untyped-decorator]
def retry_send(self: Any, row: Entry) -> None:
    """Waits 1, 2, 4, 8, 16 minutes, then every 30: a bit more than a day in all."""
    if send(row):
        return
    if self.request.retries >= self.max_retries:
        logger.error("Audit row lost after %s tries: %s", self.request.retries, _ids(row))
        return
    raise self.retry(countdown=min(60 * 2**self.request.retries, 1800))


def _ids(row: Entry) -> str:
    keys = ("account_id", "actor_user_id", "action", "target_id")
    return " ".join(f"{k}={row.get(k)}" for k in keys)
