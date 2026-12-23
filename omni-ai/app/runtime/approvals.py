"""Recording a reviewer's decision on a held tool call (S4 Test Chat, S6 channels).

Both entry points follow the same rules: a call is decided once; the same decision asked
again answers with the stored outcome and runs nothing; a call that waited more than 24 hours
expires; two clicks at once cannot both run the tool.
"""

from datetime import UTC, datetime, timedelta
from typing import Any

from fastapi import HTTPException, status
from sqlalchemy import select, update
from sqlalchemy.orm import Session

from app.models import Approval

DECIDED_MESSAGE = "This call was already approved or rejected"
EXPIRED_MESSAGE = "This call waited more than 24 hours and expired; send a new message"
FLOW_EXPIRED_MESSAGE = "This call was not decided in time and expired"
STUCK_MESSAGE = "The decision was recorded but its reply did not finish; send a new message"
RUNNING_MESSAGE = "This call is still running"
# How long a decided turn may run before it counts as dropped (as ``channel.STALE_SECONDS``).
RUNNING_FOR = timedelta(seconds=80)
APPROVAL_TTL = timedelta(hours=24)
# A call held in a flow: the customer is waiting, as on a channel. omni-flows waits six minutes.
FLOW_APPROVAL_TTL = timedelta(minutes=5)


def aware(value: datetime) -> datetime:
    return value if value.tzinfo else value.replace(tzinfo=UTC)


def overdue(approval: Approval) -> bool:
    ttl = APPROVAL_TTL if approval.flow is None else FLOW_APPROVAL_TTL
    return datetime.now(UTC) - aware(approval.created_at) > ttl


def expired_message(approval: Approval) -> str:
    return EXPIRED_MESSAGE if approval.flow is None else FLOW_EXPIRED_MESSAGE


def is_waiting(db: Session, session_id: int) -> Approval | None:
    """The call still waiting in a session; one that waited past its time expires here."""
    approval = db.scalar(
        select(Approval).where(Approval.session_id == session_id, Approval.status == "pending")
    )
    if approval is None:
        return None
    if not overdue(approval):
        return approval
    approval.status = "expired"
    db.commit()
    return None


def stored_outcome(db: Session, approval: Approval, decided: str) -> dict[str, Any] | None:
    """The stored outcome of an identical earlier decision, None when the call still waits.
    Raises 409 for an opposite decision, a decision whose turn never finished, or an expired
    call."""
    if approval.status != "pending":
        if approval.status != decided:
            raise HTTPException(status.HTTP_409_CONFLICT, DECIDED_MESSAGE)
        if approval.outcome is None:  # the turn runs, or dropped before it finished
            decided_at = approval.decided_at
            if decided_at and datetime.now(UTC) - aware(decided_at) < RUNNING_FOR:
                raise HTTPException(status.HTTP_409_CONFLICT, RUNNING_MESSAGE)
            raise HTTPException(status.HTTP_409_CONFLICT, STUCK_MESSAGE)
        return approval.outcome
    if overdue(approval):
        approval.status = "expired"
        db.commit()
        raise HTTPException(status.HTTP_409_CONFLICT, expired_message(approval))
    return None


def claim(db: Session, approval: Approval, decided: str, user_id: int) -> None:
    """Records the decision; 409 when another request recorded one first."""
    claimed = db.execute(
        update(Approval)
        .where(Approval.id == approval.id, Approval.status == "pending")
        .values(status=decided, decided_by=user_id, decided_at=datetime.now(UTC))
    )
    db.commit()
    if getattr(claimed, "rowcount", 0) != 1:
        raise HTTPException(status.HTTP_409_CONFLICT, DECIDED_MESSAGE)
    db.refresh(approval)
