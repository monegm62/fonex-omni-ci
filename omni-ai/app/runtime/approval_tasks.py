"""Tells omni-flows that an approval is decided, so the run waiting for it goes on
(docs/phase-8-design.md §8.5, docs/phase-8-wire-contract.md)."""

import logging
from typing import Any

import httpx

from app.celery_app import celery_app
from app.config import Settings, get_settings
from app.flows_client import FlowsClient, FlowsUnavailable

PATH = "/internal/v1/agent-approvals/decided"
TIMEOUT_SECONDS = 10.0
# The flow may still be saving that it waits, or omni-flows may be restarting.
RETRY_COUNTDOWNS = (2, 10, 60, 300, 1800)

log = logging.getLogger(__name__)


def tell_flows(
    settings: Settings,
    account_id: int,
    conversation_id: int,
    *,
    expect_waiting: bool,
    client: httpx.Client | None = None,
) -> bool:
    """False when it has to be said again: not taken, or a flow's run does not wait yet."""
    try:
        response = FlowsClient(settings, client).request(
            "POST",
            PATH,
            account_id=account_id,
            timeout=TIMEOUT_SECONDS,
            json={"account_id": account_id, "conversation_id": conversation_id},
        )
        response.raise_for_status()
        resumed = int(response.json()["resumed"])
    except (FlowsUnavailable, httpx.HTTPError, ValueError, KeyError, TypeError) as exc:
        log.warning("omni-flows was not told of a decision: %s", type(exc).__name__)
        return False
    return resumed > 0 or not expect_waiting


@celery_app.task(  # type: ignore[untyped-decorator]
    bind=True,
    name="omni_ai.approval_decided",
    max_retries=len(RETRY_COUNTDOWNS),
    acks_late=True,
    ignore_result=True,
)
def approval_decided_task(
    self: Any, account_id: int, conversation_id: int, expect_waiting: bool
) -> None:
    done = tell_flows(get_settings(), account_id, conversation_id, expect_waiting=expect_waiting)
    retries = int(self.request.retries or 0)
    if not done and retries < len(RETRY_COUNTDOWNS):
        raise self.retry(countdown=RETRY_COUNTDOWNS[retries])


def enqueue(account_id: int, conversation_id: int, expect_waiting: bool) -> None:
    """Never fails the decision: a run that is not told ends at its own deadline."""
    try:
        approval_decided_task.apply_async(
            args=[account_id, conversation_id, expect_waiting], retry=False
        )
    except Exception as exc:  # noqa: BLE001 - whatever the broker raises
        log.error("The decision could not be queued for omni-flows: %s", type(exc).__name__)
