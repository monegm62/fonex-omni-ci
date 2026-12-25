"""AI Channels (Phase 7 S6, reference [20]): which AI Agent answers each channel, and for what
share of its conversations. Supervisors read; admins change.

omni-core has no internal call that lists a workspace's channels, so the screen reads the
channels from omni-core's own browser API (names, types, ``is_disconnected``) and this API
stores only the inbox id with its assignment. A disconnected channel is read-only in the
screen ("The channel is disconnected. Reconnect it to edit.").
"""

from datetime import datetime
from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException, Path, Response, status
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import select
from sqlalchemy.orm import Session

from app import agents_service as svc
from app import audit
from app.db import get_session
from app.models import Agent, ChannelAgent
from app.workspace import WorkspaceActor, require_workspace_role

router = APIRouter(prefix="/v1/ai-channels", tags=["ai-channels"])
Reader = Annotated[WorkspaceActor, Depends(require_workspace_role("supervisor"))]
Admin = Annotated[WorkspaceActor, Depends(require_workspace_role("admin"))]
DbSession = Annotated[Session, Depends(get_session)]
InboxId = Annotated[int, Path(ge=1, le=2**53)]
NO_AGENT_MESSAGE = "No agent connected"


class ChannelAssignment(BaseModel):
    """ "Connect an agent to channel": the agent and its "Routing percentage" (the percentage
    of messages that will be routed to the selected agent)."""

    agent_id: int = Field(ge=1)
    routing_percentage: int = Field(
        default=100,
        description="Routing percentage: the percentage of messages that will be routed to "
        "the selected agent (1-100)",
    )
    is_active: bool = True

    @field_validator("routing_percentage")
    @classmethod
    def _percentage(cls, value: int) -> int:
        if not 1 <= value <= 100:
            raise ValueError("Routing percentage must be between 1 and 100")
        return value


def _item(link: ChannelAgent, agent: Agent) -> dict[str, Any]:
    updated: datetime | None = link.updated_at
    return {
        "inbox_id": link.inbox_id,
        "agent_id": agent.id,
        "agent_name": agent.name,
        "agent_is_active": agent.is_active,
        "routing_percentage": link.routing_percentage,
        "is_active": link.is_active,
        "updated_at": updated.isoformat() if updated else None,
    }


@router.get("")
def list_channels(actor: Reader, db: DbSession) -> dict[str, list[dict[str, Any]]]:
    rows = db.execute(
        select(ChannelAgent, Agent)
        .join(Agent, Agent.id == ChannelAgent.agent_id)
        .where(ChannelAgent.account_id == actor.account_id, Agent.account_id == actor.account_id)
        .order_by(ChannelAgent.inbox_id)
    ).all()
    return {"items": [_item(link, agent) for link, agent in rows]}


@router.put("/{inbox_id}")
def assign(
    inbox_id: InboxId, body: ChannelAssignment, actor: Admin, db: DbSession
) -> dict[str, Any]:
    agent = svc.get_agent(db, actor.account_id, body.agent_id)  # 404 "Agent not found"
    link = db.scalar(
        select(ChannelAgent).where(
            ChannelAgent.account_id == actor.account_id, ChannelAgent.inbox_id == inbox_id
        )
    )
    if link is None:
        link = ChannelAgent(account_id=actor.account_id, inbox_id=inbox_id)
        db.add(link)
    values = {
        "agent_id": agent.id,
        "routing_percentage": body.routing_percentage,
        "is_active": body.is_active,
    }
    fields = audit.changed({k: getattr(link, k) for k in values}, values)
    for field, value in values.items():
        setattr(link, field, value)
    db.commit()
    db.refresh(link)
    if fields:
        audit.record(
            actor,
            "ai.channel_link.updated",
            inbox_id,
            name=agent.name,
            agent_id=agent.id,
            fields=fields,
        )
    return _item(link, agent)


@router.delete("/{inbox_id}", status_code=status.HTTP_204_NO_CONTENT)
def unassign(inbox_id: InboxId, actor: Admin, db: DbSession) -> Response:
    """ "Unassign Agent"."""
    link = db.scalar(
        select(ChannelAgent).where(
            ChannelAgent.account_id == actor.account_id, ChannelAgent.inbox_id == inbox_id
        )
    )
    if link is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, NO_AGENT_MESSAGE)
    agent_id = link.agent_id
    db.delete(link)
    db.commit()
    audit.record(actor, "ai.channel_link.deleted", inbox_id, agent_id=agent_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)
