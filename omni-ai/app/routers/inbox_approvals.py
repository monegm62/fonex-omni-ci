"""What the Unified Inbox needs of a held tool call, and who uses a flow function.

- ``GET /v1/runtime/conversations/{id}/approval`` (Agent and above, only for a conversation
  the reader sees in the inbox) -> ``{approval: null | {id, tool_name, agent_name, can_decide,
  arguments}}``. ``arguments`` is ``[{name, value}]`` for a Supervisor, null for anyone else.
- ``GET /v1/function-agents/{function_id}`` (Supervisor and above) -> ``{items: [{id, name}]}``.

``POST /v1/runtime/approvals/{id}`` (``app.routers.runtime``) asks ``check_still_open`` before
it lets a waiting call run.
A flow's call also needs its run to still wait for it (omni-flows): ``check_run_waits``,
asked by the decision itself, last before it claims the call.
"""

from typing import Annotated, Any

import httpx
from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import func, select, update
from sqlalchemy.orm import Session, aliased

from app import flows_client
from app.auth import ROLE_RANK
from app.core_client import CoreUnavailable, OmniCoreClient, get_core_client
from app.db import get_session
from app.models import Agent, AgentTool, AiSession, Approval
from app.privacy import masking, secrets_mask
from app.runtime import approvals as decisions
from app.workspace import WorkspaceActor, require_workspace_role

router = APIRouter(prefix="/v1", tags=["inbox-approvals"])
Staff = Annotated[WorkspaceActor, Depends(require_workspace_role("agent"))]
Supervisor = Annotated[WorkspaceActor, Depends(require_workspace_role("supervisor"))]
DbSession = Annotated[Session, Depends(get_session)]
Core = Annotated[OmniCoreClient, Depends(get_core_client)]

CLOSED_MESSAGE = "The conversation was closed or handed over to a person"
UNREACHABLE_MESSAGE = "The conversation cannot be checked right now"


def _still_open(
    core: OmniCoreClient,
    actor: WorkspaceActor,
    conversation_id: int,
    flow: dict[str, Any] | None,
) -> bool:
    """Whether a held call may still run; 404 for a conversation the reader does not see.
    A channel reply needs an open conversation the AI may still act in. A flow's call follows
    ``Omni::ConversationOwner.may_act?`` for the event that started its run, asked of omni-core."""
    params: dict[str, Any] = {"user_id": actor.user_id}
    if flow and flow.get("system_event"):
        params["system_event"] = flow["system_event"]
    try:
        response = core.get(
            f"/assist/conversations/{conversation_id}",
            account_id=actor.account_id,
            params=params,
        )
        if response.status_code == status.HTTP_404_NOT_FOUND:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "Conversation not found")
        response.raise_for_status()
        state = response.json()
        # A missing field is an omni-core that cannot say, not a closed conversation.
        if flow is not None:
            return bool(state["flow_may_act"])
        available, open_ = bool(state["ai_available"]), state["status"] == "open"
        return available and open_
    except (CoreUnavailable, httpx.HTTPError, ValueError, KeyError, TypeError) as exc:
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, UNREACHABLE_MESSAGE) from exc


def _run_waits(account_id: int, flow: dict[str, Any]) -> bool:
    """A resolve or a handover may have cancelled the flow's run, whatever the conversation
    looks like now: only omni-flows knows."""
    run_id, _, step = str(flow.get("flow_run_id") or "").rpartition(":")
    if not run_id or not step.isdigit():
        return False
    try:
        return flows_client.get_client().run_waiting(account_id, run_id, int(step))
    except flows_client.FlowsUnavailable as exc:
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, UNREACHABLE_MESSAGE) from exc


def check_still_open(
    core: OmniCoreClient,
    actor: WorkspaceActor,
    approval: Approval,
    session: AiSession,
) -> None:
    """Before a decision: a decided call only answers with what was stored."""
    allowed = _still_open(core, actor, int(session.conversation_id or 0), approval.flow)
    # The runtime expires a call without a decision: not "already approved or rejected".
    if approval.status == "expired":
        raise HTTPException(status.HTTP_409_CONFLICT, decisions.expired_message(approval))
    if not allowed and approval.status == "pending":
        raise HTTPException(status.HTTP_409_CONFLICT, CLOSED_MESSAGE)


def check_run_waits(db: Session, account_id: int, approval: Approval) -> None:
    """Right before the claim of a flow's call: one whose run no longer waits expires."""
    if _run_waits(account_id, approval.flow or {}):
        return
    db.execute(
        update(Approval)
        .where(Approval.id == approval.id, Approval.status == "pending")
        .values(status="expired")
    )
    db.commit()
    db.refresh(approval)  # another click may have decided it first: the claim says so
    if approval.status == "expired":
        raise HTTPException(status.HTTP_409_CONFLICT, decisions.expired_message(approval))


def _listed(name: str, value: Any, restore: Any) -> list[dict[str, str]]:
    """A nested argument as dotted names (``items.1.id``), never as JSON. ``value`` is already
    masked by name; a restored placeholder is scrubbed again."""
    if isinstance(value, dict | list) and value:
        pairs = value.items() if isinstance(value, dict) else enumerate(value, 1)
        return [row for key, item in pairs for row in _listed(f"{name}.{key}", item, restore)]
    text = "—" if value is None or value in ({}, [], "") else str(value)
    return [{"name": name, "value": secrets_mask.scrub(str(restore(text)))}]


@router.get("/runtime/conversations/{conversation_id}/approval")
def conversation_approval(
    conversation_id: int, actor: Staff, db: DbSession, core: Core
) -> dict[str, Any]:
    found = db.execute(
        select(Approval, AiSession)
        .join(AiSession, AiSession.id == Approval.session_id)
        .where(
            Approval.account_id == actor.account_id,
            Approval.status == "pending",
            AiSession.account_id == actor.account_id,
            AiSession.conversation_id == conversation_id,
        )
    ).first()
    # Nothing waits: omni-core is not asked, and the answer says nothing of the conversation.
    if found is None:
        return {"approval": None}
    approval, session = found
    db.commit()  # no connection is held while omni-core is asked
    allowed = _still_open(core, actor, conversation_id, approval.flow)
    if decisions.overdue(approval) or not allowed:
        return {"approval": None}
    if approval.flow is not None and not _run_waits(actor.account_id, approval.flow):
        return {"approval": None}  # its run is over; only a decision writes that down
    can_decide = ROLE_RANK.get(actor.role, 0) >= ROLE_RANK["supervisor"]
    agent = db.get(Agent, approval.agent_id) if approval.agent_id is not None else None
    arguments = None
    if can_decide:
        restore = masking.stored_restorer(db, session.id)  # staff read real values (#28)
        arguments = [
            row
            for name, value in secrets_mask.mask_secrets(approval.arguments).items()
            for row in _listed(name, value, restore)
        ]
    return {
        "approval": {
            "id": approval.id,
            "tool_name": approval.tool_name,
            "agent_name": agent.name if agent else None,
            "can_decide": can_decide,
            "arguments": arguments,
        }
    }


@router.get("/function-agents/{function_id}")
def function_agents(function_id: int, actor: Supervisor, db: DbSession) -> dict[str, Any]:
    owner = aliased(Agent)  # a draft's tools are listed under its agent
    agents = db.execute(
        select(owner.id, owner.name)
        .join(Agent, func.coalesce(Agent.draft_of_id, Agent.id) == owner.id)
        .join(AgentTool, AgentTool.agent_id == Agent.id)
        .where(AgentTool.function_id == function_id, Agent.account_id == actor.account_id)
        .distinct()
        .order_by(owner.name, owner.id)
    )
    return {"items": [{"id": agent_id, "name": name} for agent_id, name in agents]}
