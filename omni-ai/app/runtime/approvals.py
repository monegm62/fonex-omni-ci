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
STUCK_MESSAGE = "The decision was recorded but its reply did not finish; send a new message"
APPROVAL_TTL = timedelta(hours=24)


def aware(value: datetime) -> datetime:
    return value if value.tzinfo else value.replace(tzinfo=UTC)


def is_waiting(db: Session, session_id: int) -> Approval | None:
    """The call still waiting in a session; one that waited past the 24 hours expires here."""
    approval = db.scalar(
        select(Approval).where(Approval.session_id == session_id, Approval.status == "pending")
    )
    if approval is None:
        return None
    if datetime.now(UTC) - aware(approval.created_at) <= APPROVAL_TTL:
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
        if approval.outcome is None:  # the turn dropped before it finished
            raise HTTPException(status.HTTP_409_CONFLICT, STUCK_MESSAGE)
        return approval.outcome
    if datetime.now(UTC) - aware(approval.created_at) > APPROVAL_TTL:
        approval.status = "expired"
        db.commit()
        raise HTTPException(status.HTTP_409_CONFLICT, EXPIRED_MESSAGE)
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
