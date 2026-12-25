"""The channel runtime API (Phase 7 S6).

omni-core calls the first two with a service token (issuer omni-core, audience omni-ai); the
token's ``account_id`` is the only workspace the call may touch:

- ``GET /v1/runtime/inboxes/{inbox_id}/agent`` -> ``{agent_id, agent_name, routing_percentage,
  is_active}`` or 404 (``Omni::AiServiceClient#inbox_agent``, cached 60 s there).
- ``POST /v1/runtime/conversations/{id}/reply`` -> ``{status, run_id, reply, handover,
  approval}`` (``Omni::AiReplyRunner``).

``POST /v1/runtime/route-to-agent`` (S7) runs an AI Agent for the Phase 8 Trigger Agent node
and returns its answer without posting it; omni-flows (its own secret,
``OMNI_FLOWS_SERVICE_TOKEN_SECRET``) or omni-core may call it (``app.runtime.route_to_agent``).

``POST /v1/runtime/voice-notes`` (Phase 7 voice add-on): omni-core asks for a voice note's
transcription; it is queued (``omni_ai_voice``) and answered 202 at once, the text is sent back
to omni-core later (``app.voice``).

``POST /v1/runtime/forget``: omni-core deleted a contact; everything kept about its
conversations goes (``app.privacy.retention``).

``POST /v1/runtime/privacy/export`` and ``/privacy/purge``: omni-core exports or erases one
person's data, page by page (``app.privacy.person``).

``POST /v1/runtime/classify-intent`` (service token, omni-flows): which intent a message has.

``POST /v1/runtime/approvals/{id}`` is for people (Supervisor and above, Keycloak token +
``X-Omni-Workspace-Id``): it decides a tool call held on a conversation and resumes the turn.
A channel turn is delivered into the conversation through omni-core; a Trigger Agent's answer
goes to its flow.
"""

from datetime import UTC, datetime, timedelta
from functools import partial
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, Header, HTTPException, status
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app import service_token
from app.assist import sentiment
from app.config import Settings, get_settings
from app.core_client import OmniCoreClient, get_core_client
from app.db import get_session
from app.kb import help_center
from app.kb.retailer_ids import retailer_ids
from app.kb.sync import new_sync_task
from app.models import OwnerCostLimit
from app.privacy import person, retention
from app.routers import inbox_approvals
from app.routers.knowledge_base import SyncRunner
from app.runtime import approval_tasks, channel, intent, route_to_agent
from app.runtime.provider import safe_embedder_for
from app.voice import tasks as voice_tasks
from app.workspace import WorkspaceActor, require_workspace_role

router = APIRouter(prefix="/v1/runtime", tags=["runtime"])
DbSession = Annotated[Session, Depends(get_session)]
Core = Annotated[OmniCoreClient, Depends(get_core_client)]
AppSettings = Annotated[Settings, Depends(get_settings)]
Supervisor = Annotated[WorkspaceActor, Depends(require_workspace_role("supervisor"))]


def _secret_of(settings: Settings, issuer: str) -> str:
    """omni-flows has its own signing secret; omni-core signs with the shared one."""
    if issuer == "omni-flows":
        return settings.omni_flows_service_token_secret
    return settings.omni_service_token_secret


def _account_of(settings: Settings, authorization: str | None, issuers: tuple[str, ...]) -> int:
    token = (authorization or "").removeprefix("Bearer ").strip()
    for issuer in issuers:
        try:
            claims = service_token.verify(
                token, _secret_of(settings, issuer), audience="omni-ai", issuer=issuer
            )
        except service_token.ServiceTokenError:
            continue
        return int(claims["account_id"])
    raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Invalid service token")


def service_account(
    settings: AppSettings, authorization: Annotated[str | None, Header()] = None
) -> int:
    """The workspace of a valid omni-core service token; 401 otherwise."""
    return _account_of(settings, authorization, ("omni-core",))


def flow_account(
    settings: AppSettings, authorization: Annotated[str | None, Header()] = None
) -> int:
    """The workspace of a valid omni-flows (Phase 8, signed with
    ``OMNI_FLOWS_SERVICE_TOKEN_SECRET``) or omni-core service token."""
    return _account_of(settings, authorization, ("omni-flows", "omni-core"))


ServiceAccount = Annotated[int, Depends(service_account)]
FlowAccount = Annotated[int, Depends(flow_account)]


class VoiceNoteRequest(BaseModel):
    message_id: int
    attachment_id: int | None = None
    conversation_id: int | None = None


class ForgetRequest(BaseModel):
    conversation_ids: list[int] = Field(max_length=10_000)
    message_ids: list[int] = Field(default_factory=list, max_length=10_000)


class PersonRequest(BaseModel):
    conversation_ids: list[int] = Field(default_factory=list, max_length=1_000)
    user_id: int | None = None


class PersonExport(PersonRequest):
    after: str | None = Field(default=None, max_length=60)


class PersonPurge(PersonRequest):
    message_ids: list[int] = Field(default_factory=list, max_length=10_000)


class Decision(BaseModel):
    decision: Literal["approve", "reject"]


@router.post("/help-articles", status_code=status.HTTP_202_ACCEPTED)
def help_articles_changed(account_id: ServiceAccount, db: DbSession, run: SyncRunner) -> None:
    """omni-core: a help article changed. Nothing to do while the switch is Off."""
    source = help_center.find(db, account_id)
    if source is None:
        return
    task = new_sync_task(db, source, datetime.now(UTC))
    db.commit()
    run(task.id)


class CostLimit(BaseModel):
    monthly_cost_cap_cents: int = Field(ge=0, le=100_000_000)


@router.put("/cost-limit", status_code=status.HTTP_204_NO_CONTENT)
def cost_limit(body: CostLimit, account_id: ServiceAccount, db: DbSession) -> None:
    """The installation owner's limit for this workspace; 0 takes it away."""
    db.merge(
        OwnerCostLimit(account_id=account_id, monthly_cost_cap_cents=body.monthly_cost_cap_cents)
    )
    db.commit()


class ProductSearchRequest(BaseModel):
    query: str = Field(min_length=1, max_length=200)
    agent_desktop_only: bool = True


@router.post("/product-search")
def product_search_skus(
    body: ProductSearchRequest, account_id: ServiceAccount, db: DbSession, settings: AppSettings
) -> dict[str, Any]:
    """omni-core (WhatsApp catalogue): the SKUs the workspace's own product search finds."""
    embed = safe_embedder_for(db, account_id, production=settings.is_production)
    return retailer_ids(db, account_id, body.query, body.agent_desktop_only, embed=embed)


@router.get("/inboxes/{inbox_id}/agent")
def inbox_agent(inbox_id: int, account_id: ServiceAccount, db: DbSession) -> dict[str, Any]:
    found = channel.inbox_agent(db, account_id, inbox_id)
    if found is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No agent connected")
    return found


@router.post("/conversations/{conversation_id}/reply")
def conversation_reply(
    conversation_id: int,
    body: channel.ReplyRequest,
    account_id: ServiceAccount,
    db: DbSession,
    core: Core,
    settings: AppSettings,
) -> dict[str, Any]:
    if body.account_id is not None and body.account_id != account_id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Conversation not found")
    if body.conversation_id != conversation_id:
        raise HTTPException(422, "conversation_id does not match the path")
    return channel.reply(
        db,
        account_id=account_id,
        body=body,
        core=core,
        production=settings.is_production,
        approval_ttl=timedelta(minutes=settings.omni_ai_channel_approval_minutes),
        image_ok=channel.image_filter(
            production=settings.is_production, hosts=settings.omni_ai_image_hosts
        ),
    )


@router.post("/route-to-agent")
def route_to_agent_(
    body: route_to_agent.RouteRequest,
    account_id: FlowAccount,
    db: DbSession,
    core: Core,
    settings: AppSettings,
) -> dict[str, Any]:
    return route_to_agent.route(
        db, account_id=account_id, body=body, core=core, production=settings.is_production
    )


@router.post("/classify-intent")
def classify_intent(
    body: intent.ClassifyRequest,
    account_id: FlowAccount,
    db: DbSession,
    core: Core,
    settings: AppSettings,
) -> dict[str, Any]:
    if body.account_id != account_id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Workspace not found")
    return intent.classify(db, body, core=core, production=settings.is_production)


@router.post("/approvals/{approval_id}")
def decide_approval(
    approval_id: int,
    body: Decision,
    actor: Supervisor,
    db: DbSession,
    core: Core,
    settings: AppSettings,
) -> dict[str, Any]:
    found = channel.channel_approval(db, actor.account_id, approval_id)
    if found is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Approval not found")
    approval, session = found
    inbox_approvals.check_still_open(core, actor, approval, session)
    held_by_flow = approval.flow is not None
    decision: dict[str, Any] = {
        "account_id": actor.account_id,
        "approval": approval,
        "session": session,
        "approve": body.decision == "approve",
        "user_id": actor.user_id,
        "core": core,
        "production": settings.is_production,
    }
    if held_by_flow:
        check = partial(inbox_approvals.check_run_waits, db, actor.account_id, approval)
        result = route_to_agent.decide(db, **decision, before_claim=check)
    else:
        result = channel.decide(db, **decision)
    # A flow may wait on either kind (design 8.5).
    approval_tasks.enqueue(actor.account_id, int(session.conversation_id or 0), held_by_flow)
    return result


@router.post("/forget", status_code=status.HTTP_204_NO_CONTENT)
def forget(body: ForgetRequest, account_id: ServiceAccount, db: DbSession) -> None:
    retention.forget(db, account_id, body.conversation_ids, body.message_ids)


@router.post("/privacy/export")
def privacy_export(body: PersonExport, account_id: ServiceAccount, db: DbSession) -> dict[str, Any]:
    try:
        return person.export(
            db,
            account_id,
            conversation_ids=body.conversation_ids,
            user_id=body.user_id,
            after=body.after,
        )
    except ValueError as exc:
        raise HTTPException(422, "after is not a page of this export") from exc


@router.post("/privacy/purge")
def privacy_purge(body: PersonPurge, account_id: ServiceAccount, db: DbSession) -> dict[str, bool]:
    done = person.purge(
        db,
        account_id,
        conversation_ids=body.conversation_ids,
        message_ids=body.message_ids,
        user_id=body.user_id,
    )
    return {"done": done}


@router.post("/voice-notes", status_code=status.HTTP_202_ACCEPTED)
def voice_note(body: VoiceNoteRequest, account_id: ServiceAccount) -> dict[str, str]:
    """Queues the transcription of an incoming voice note; never waits for it."""
    voice_tasks.enqueue(account_id, body.message_id, body.attachment_id)
    return {"status": "pending"}


@router.post("/sentiment")
def analyze_sentiment(
    body: sentiment.SentimentRequest,
    account_id: ServiceAccount,
    db: DbSession,
    core: Core,
    settings: AppSettings,
) -> dict[str, Any]:
    """Classifies customer sentiment from the last 6 customer messages (Q3)."""
    return sentiment.analyze(
        db, core, account_id=account_id, body=body, production=settings.is_production
    )
