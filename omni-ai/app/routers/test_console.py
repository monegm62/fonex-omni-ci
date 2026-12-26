"""Test Console (Phase 7 S2): talk to an agent in a throw-away session, streamed as SSE.

A session is keyed by the browser's ``session_key`` per agent and keeps the last turns, so
a conversation can be tried end to end; ``DELETE`` starts over. Runs are audited like
channel runs (trigger ``test``).

A HITL tool call pauses the run (SSE ``approval_required``); the Admin approves or rejects it
with ``POST /v1/test-console/sessions/{id}/approvals/{approval_id}``, which streams the rest
of the turn like a normal one. While a call waits, the session takes no new message.
"""

import json
from collections.abc import Callable, Generator, Iterator
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, HTTPException, Response, status
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field
from sqlalchemy import delete, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app import agent_versions as versions
from app import agents_service as svc
from app import error_codes
from app.config import Settings, get_settings
from app.db import get_session
from app.models import Agent, AiSession, Approval
from app.providers.base import ChatMessage, ProviderError
from app.runtime import approvals as decisions
from app.runtime.approvals import DECIDED_MESSAGE, EXPIRED_MESSAGE, STUCK_MESSAGE
from app.runtime.costs import pricing_for
from app.runtime.engine import Limits, RunEvent, TurnOutcome, resume_turn, run_turn
from app.runtime.provider import provider_for, safe_embedder_for, served, settings_row
from app.workspace import WorkspaceActor, require_workspace_role

router = APIRouter(prefix="/v1/agents", tags=["test-console"])
approvals = APIRouter(prefix="/v1/test-console", tags=["test-console"])
Admin = Annotated[WorkspaceActor, Depends(require_workspace_role("admin"))]
DbSession = Annotated[Session, Depends(get_session)]
SESSION_KEY = r"^[A-Za-z0-9_-]{8,80}$"
KEPT_MESSAGES = 20
PENDING_MESSAGE = "Approve or reject the pending tool call first"
__all__ = ["DECIDED_MESSAGE", "EXPIRED_MESSAGE", "STUCK_MESSAGE", "approvals", "router"]


class ConsoleMessage(BaseModel):
    session_key: str = Field(pattern=SESSION_KEY)
    message: str = Field(min_length=1, max_length=4000)


class ApprovalDecision(BaseModel):
    decision: Literal["approve", "reject"]


def _sse(event: RunEvent) -> str:
    return f"event: {event.type}\ndata: {json.dumps(event.data, ensure_ascii=False)}\n\n"


def _test_session(db: Session, account_id: int, agent_id: int, key: str) -> AiSession:
    """One row per (workspace, agent, key), enforced by a unique index: a double click on a
    new key reuses the row the first request created."""
    query = select(AiSession).where(
        AiSession.account_id == account_id,
        AiSession.agent_id == agent_id,
        AiSession.test_key == key,
    )
    session = db.scalar(query)
    if session is None:
        try:
            session = AiSession(account_id=account_id, agent_id=agent_id, test_key=key, state={})
            db.add(session)
            db.commit()
        except IntegrityError:
            db.rollback()
            session = db.scalar(query)
            if session is None:
                raise
    return session


def _history(state: dict[str, Any]) -> list[ChatMessage]:
    return [
        ChatMessage(m["role"], str(m["content"]))
        for m in state.get("history", [])
        if m.get("role") in ("user", "assistant")
    ]


def _keeper(session: AiSession) -> Callable[[TurnOutcome], None]:
    """Saves the turn's user and assistant messages on the session (inside the run's last
    commit)."""

    def keep(outcome: TurnOutcome) -> None:
        kept = [
            {"role": m.role, "content": m.content}
            for m in outcome.history
            if m.role in ("user", "assistant") and m.content
        ][-KEPT_MESSAGES:]
        session.state = {**(session.state or {}), "history": kept}

    return keep


def _stream(turn: Generator[RunEvent, None, TurnOutcome]) -> StreamingResponse:
    def events() -> Iterator[str]:
        try:
            for event in turn:
                yield _sse(event)
        finally:
            turn.close()  # a disconnect marks the run instead of losing its audit

    return StreamingResponse(
        events(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


def _failed(message: str) -> StreamingResponse:
    done = RunEvent(
        "done", {"status": "failed", **error_codes.field("error", message), "reply": ""}
    )
    return StreamingResponse(iter([_sse(done)]), media_type="text/event-stream")


def _limits(db: Session, account_id: int, agent: Agent) -> Limits:
    """Test Chat runs are priced like channel runs, so the monthly cap counts them."""
    row = settings_row(db, account_id)
    if row is None:
        return Limits()
    use = served(agent, row)
    return Limits(pricing=pricing_for(use.provider, use.model))


@router.post("/{agent_id}/test")
def test_agent(
    agent_id: int,
    body: ConsoleMessage,
    actor: Admin,
    db: DbSession,
    settings: Annotated[Settings, Depends(get_settings)],
) -> StreamingResponse:
    agent = svc.get_agent(db, actor.account_id, agent_id)
    session = _test_session(db, actor.account_id, agent.id, body.session_key)
    if decisions.is_waiting(db, session.id) is not None:
        raise HTTPException(status.HTTP_409_CONFLICT, PENDING_MESSAGE)
    try:
        config = versions.editable(db, agent)  # the draft when there is one
        provider, model = provider_for(
            db, actor.account_id, production=settings.is_production, agent=config
        )
    except ProviderError as exc:
        return _failed(str(exc))
    turn = run_turn(
        db,
        agent=config,
        provider=provider,
        model=model,
        history=_history(session.state or {}),
        user_text=body.message,
        trigger="test",
        session_id=session.id,
        on_finish=_keeper(session),
        embed=safe_embedder_for(db, actor.account_id, production=settings.is_production),
        production=settings.is_production,
        limits=_limits(db, actor.account_id, config),
    )
    return _stream(turn)


@router.delete("/{agent_id}/test/{session_key}", status_code=status.HTTP_204_NO_CONTENT)
def reset_test(agent_id: int, session_key: str, actor: Admin, db: DbSession) -> Response:
    svc.get_agent(db, actor.account_id, agent_id)
    sessions = select(AiSession.id).where(
        AiSession.account_id == actor.account_id,
        AiSession.agent_id == agent_id,
        AiSession.test_key == session_key,
    )
    # A pending call goes with its session (also where the database has no cascade).
    db.execute(delete(Approval).where(Approval.session_id.in_(sessions)))
    db.execute(
        delete(AiSession).where(
            AiSession.account_id == actor.account_id,
            AiSession.agent_id == agent_id,
            AiSession.test_key == session_key,
        )
    )
    db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@approvals.post("/sessions/{session_id}/approvals/{approval_id}")
def decide_approval(
    session_id: int,
    approval_id: int,
    body: ApprovalDecision,
    actor: Admin,
    db: DbSession,
    settings: Annotated[Settings, Depends(get_settings)],
) -> StreamingResponse:
    """Approve or reject a paused tool call of a Test Chat session, then stream the rest of
    the turn. The decision is recorded once: a second one is refused."""
    session = db.scalar(
        select(AiSession).where(
            AiSession.id == session_id,
            AiSession.account_id == actor.account_id,
            AiSession.test_key.is_not(None),
        )
    )
    approval = db.scalar(
        select(Approval).where(
            Approval.id == approval_id,
            Approval.session_id == session_id,
            Approval.account_id == actor.account_id,
        )
    )
    if session is None or approval is None or session.agent_id is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Approval not found")
    decided = "approved" if body.decision == "approve" else "rejected"
    stored = decisions.stored_outcome(db, approval, decided)
    if stored is not None:
        # Asked again (e.g. after a dropped stream): the stored outcome; nothing runs again.
        return StreamingResponse(
            iter([_sse(RunEvent("done", stored))]), media_type="text/event-stream"
        )
    agent = svc.get_agent(db, actor.account_id, session.agent_id)
    try:
        config = versions.editable(db, agent)  # the draft when there is one
        provider, model = provider_for(
            db, actor.account_id, production=settings.is_production, agent=config
        )
    except ProviderError as exc:
        return _failed(str(exc))  # nothing decided: the call still waits
    approve = decided == "approved"
    decisions.claim(db, approval, decided, actor.user_id)  # 409 if a second click got here first
    keep = _keeper(session)

    def finish(outcome: TurnOutcome) -> None:
        """Inside the turn's last commit: the history and the outcome are stored together."""
        keep(outcome)
        approval.outcome = outcome.done_data()

    turn = resume_turn(
        db,
        approval=approval,
        approve=approve,
        agent=config,
        provider=provider,
        model=model,
        history=_history(session.state or {}),
        trigger="test",
        on_finish=finish,
        embed=safe_embedder_for(db, actor.account_id, production=settings.is_production),
        production=settings.is_production,
        limits=_limits(db, actor.account_id, config),
    )
    return _stream(turn)
