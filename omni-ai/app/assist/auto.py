"""Automatic suggestions, per agent and conversation (owner decision 2026-12-23).

Kept in omni-ai because no store of per-user, per-conversation settings exists: one small row
while On, so it follows the agent across refreshes and devices.
"""

from fastapi import HTTPException, status
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.assist import context
from app.core_client import OmniCoreClient
from app.models import AssistAuto
from app.workspace import WorkspaceActor

NOT_ASSIGNEE = "Only the assignee can turn this on"


def _key(actor: WorkspaceActor, conversation_id: int) -> tuple[int, int, int]:
    return actor.account_id, actor.user_id, conversation_id


def get(db: Session, actor: WorkspaceActor, conversation_id: int) -> bool:
    return db.get(AssistAuto, _key(actor, conversation_id)) is not None


def put(
    db: Session, core: OmniCoreClient, actor: WorkspaceActor, conversation_id: int, *, on: bool
) -> bool:
    """On only for a conversation the agent sees and holds; Off needs no check."""
    row = db.get(AssistAuto, _key(actor, conversation_id))
    if not on:
        if row is not None:
            db.delete(row)
            db.commit()
        return False
    db.commit()  # no connection is held while omni-core is asked
    conv = context.fetch(
        core,
        account_id=actor.account_id,
        conversation_id=conversation_id,
        user_id=actor.user_id,
    )
    if not conv.is_assignee:
        raise HTTPException(status.HTTP_409_CONFLICT, NOT_ASSIGNEE)
    if row is None:
        db.add(
            AssistAuto(
                account_id=actor.account_id,
                user_id=actor.user_id,
                conversation_id=conversation_id,
            )
        )
        try:
            db.commit()
        except IntegrityError:  # a second tab turned it on at the same moment
            db.rollback()
    return True
