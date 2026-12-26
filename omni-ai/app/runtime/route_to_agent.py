"""``route-to-agent`` for the Phase 8 Trigger Agent node (Phase 7 S7, design §2 item 18,
contract in docs/phase-8-design.md §8.5).

A flow asks an AI Agent to answer one message and gets the answer back; nothing is posted to
the customer (the flow sends it). Body ``{account_id, agent_id, conversation_id | null, message,
structured_output_schema | null, flow_run_id}`` -> ``{status: replied | handover |
awaiting_approval | failed, response, structured, payload, ai_run_id, approval_id, error}``.

- With a conversation: one session per conversation (shared with the channel runtime, so the
  cost caps are one), the earlier Trigger Agent turns of that conversation are the history
  (``state.flow_history``, last ``HISTORY_MESSAGES``), and only the ``handover`` built-in runs
  in omni-core (it hands the conversation over there, with the summary). Every other built-in
  runs dry: ``send_carousel`` comes back as ``payload`` for the flow to send.
- Without one: no session, every built-in runs dry, HITL tools are not offered.
- ``structured_output_schema``: the agent is told to answer with JSON only; the answer is
  parsed and checked with ``jsonschema`` (mismatch -> ``failed``).
- A held (HITL) tool: ``awaiting_approval``, and a private note asks the team. ``decide``
  resumes the run, keeps the final answer under the same ``flow_run_id`` and posts nothing;
  omni-flows is told (``approval_tasks``) and asks again. The call can be decided for five
  minutes. Asked again with ``customer_message``, a request for a person hands over at once.
  A later run of the conversation expires an earlier run's held call.
- ``flow_run_id`` is unique per workspace (``ai_runs.flow_run_id``): a repeated request gets
  the earlier run's stored answer (409 while that run is still going), never a second run.
"""

import json
import logging
import re
from collections.abc import Callable
from datetime import datetime
from typing import Any

import jsonschema
from fastapi import HTTPException, status
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app import json_schemas
from app.core_client import CoreUnavailable, OmniCoreClient
from app.models import Agent, AiRun, AiSession, Approval
from app.privacy import masking
from app.providers.base import ChatMessage, ProviderError
from app.runtime import approvals as decisions
from app.runtime import channel
from app.runtime import customer as customers
from app.runtime.costs import to_cents
from app.runtime.engine import (
    FAILURE_REASON,
    BuiltinRunner,
    TurnOutcome,
    dry_builtin,
    resume_turn,
    run_turn,
)
from app.runtime.human_request import ASKED_REASON, asks_for_person
from app.runtime.provider import safe_embedder_for
from app.tools.builtins import BuiltinOutcome
from app.tools.live import live_runner

logger = logging.getLogger(__name__)
HISTORY_MESSAGES = 20
MAX_SCHEMA_CHARS = 16_000
MAX_MESSAGE_CHARS = 20_000
NOT_FOUND = "AI Agent not found"
INACTIVE = "The AI Agent is not active"
SCHEMA_MISMATCH = "The reply does not match the structured output schema"
RUNNING = "A run with this flow_run_id is still running"
_FENCE = re.compile(r"^```(?:json)?\s*(.*?)\s*```$", re.DOTALL)


class RouteRequest(BaseModel):
    account_id: int | None = None
    agent_id: int
    conversation_id: int | None = None
    message: str = Field(min_length=1, max_length=MAX_MESSAGE_CHARS)
    structured_output_schema: dict[str, Any] | None = None
    flow_run_id: str | None = Field(default=None, max_length=100)
    # What the customer wrote while the flow waited for an approval.
    customer_message: str | None = Field(default=None, max_length=MAX_MESSAGE_CHARS)
    # The conversation's other flow runs that have not ended: their held calls stay.
    live_runs: list[str] = Field(default_factory=list, max_length=200)
    # The event that started the flow's run; a decision on its held call depends on it.
    system_event: str | None = Field(default=None, max_length=50)

    @field_validator("structured_output_schema")
    @classmethod
    def _schema(cls, value: dict[str, Any] | None) -> dict[str, Any] | None:
        if value is None:
            return None
        if len(json.dumps(value)) > MAX_SCHEMA_CHARS:
            raise ValueError("The schema is too large")
        json_schemas.check_schema(value)
        return value


def _answer(
    status_: str,
    *,
    response: str = "",
    structured: Any = None,
    run_id: int | None = None,
    approval_id: int | None = None,
    error: str | None = None,
    payload: dict[str, Any] | None = None,
) -> dict[str, Any]:
    return {
        "status": status_,
        "response": response,
        "structured": structured,
        "payload": payload,
        "ai_run_id": None if run_id is None else str(run_id),
        "approval_id": approval_id,
        "error": error,
    }


def schema_instructions(schema: dict[str, Any]) -> str:
    return (
        "## Output format\nAnswer with one JSON value only, no other text, that matches this "
        f"JSON Schema:\n{json.dumps(schema, sort_keys=True)}"
    )


def parse_structured(reply: str, schema: dict[str, Any]) -> Any:
    """The reply as JSON checked against ``schema``; raises ValueError when it does not fit."""
    text = reply.strip()
    fenced = _FENCE.match(text)
    if fenced:
        text = fenced.group(1)
    try:
        value = json.loads(text)
        json_schemas.validate(value, schema)
    except (ValueError, jsonschema.ValidationError) as exc:
        raise ValueError(SCHEMA_MISMATCH) from exc
    return value


def flow_builtin(live: BuiltinRunner | None) -> BuiltinRunner:
    """A Trigger Agent run never posts to the customer: only ``handover`` runs ``live`` (in
    omni-core); every other built-in runs dry and its result goes back to the flow."""

    def run(key: str, args: dict[str, Any], ai_run: AiRun, left: float | None) -> BuiltinOutcome:
        if key == "handover" and live is not None:
            return live(key, args, ai_run, left)
        return dry_builtin(key, args, ai_run, left)

    return run


def _masker(
    core: OmniCoreClient, session: AiSession | None, *, account_id: int, production: bool
) -> masking.Masker:
    """Mask personal data (#28): the conversation's vault, or one for this run only. The caller
    has no transaction open: omni-core is asked."""
    if session is None:
        return masking.Masker(masking.policy_for(core, account_id=account_id), masking.Vault())
    return masking.for_conversation(core, session, account_id=account_id, production=production)


def _history(session: AiSession | None) -> list[ChatMessage]:
    rows = (session.state or {}).get("flow_history") if session is not None else None
    if not isinstance(rows, list):
        return []
    return [
        ChatMessage(r["role"], channel.defang(str(r.get("content") or "")))
        for r in rows
        if isinstance(r, dict) and r.get("role") in ("user", "assistant")
    ]


def _keeper(
    session: AiSession | None,
    agent: Agent,
    message: str,
    history: list[ChatMessage],
    masker: masking.Masker,
) -> Any:
    """Keeps the run's cost and the defanged turns (``history`` is already defanged)."""

    def keep(outcome: TurnOutcome) -> None:
        if session is None:
            return
        session.cost_microcents_total += outcome.cost_microcents
        session.cost_cents_total = to_cents(session.cost_microcents_total)
        session.agent_id = agent.id
        turns = list(history)
        if outcome.status == "replied":
            turns += [ChatMessage("user", message), ChatMessage("assistant", outcome.reply)]
        rows = [{"role": m.role, "content": m.content} for m in masker.for_store(turns)]
        masker.keep()
        masking.write_state(session, {"flow_history": rows[-HISTORY_MESSAGES:]})

    return keep


def route(
    db: Session,
    *,
    account_id: int,
    body: RouteRequest,
    core: OmniCoreClient,
    production: bool,
) -> dict[str, Any]:
    if body.account_id is not None and body.account_id != account_id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, NOT_FOUND)
    agent = db.get(Agent, body.agent_id)
    if agent is None or agent.account_id != account_id or agent.draft_of_id is not None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, NOT_FOUND)
    if not agent.is_active:
        raise HTTPException(status.HTTP_409_CONFLICT, INACTIVE)
    # Sent only after a wait for an approval, whatever became of the call meanwhile.
    if asks_for_person(body.customer_message or ""):
        return _give_up(db, account_id, body.conversation_id, body.flow_run_id)
    if body.flow_run_id is not None and _used(db, account_id, body.flow_run_id):
        return _earlier(db, account_id, body.flow_run_id)
    session = (
        channel.conversation_session(db, account_id, body.conversation_id)
        if body.conversation_id is not None
        else None
    )
    if session is not None:
        waiting = decisions.is_waiting(db, session.id)
        if waiting is not None:
            if waiting.flow is None or _is_live(waiting.flow, body):
                return _answer("awaiting_approval", run_id=waiting.run_id, approval_id=waiting.id)
            # Its flow run is over: its call must neither hold this one nor run later.
            waiting.status = "expired"
            db.commit()
    db.commit()
    masker = _masker(core, session, account_id=account_id, production=production)
    history = masker.restore_messages(_history(session))
    # No message can open or close a colleague note itself (as in the channel runtime).
    message = channel.defang(body.message)
    texts = [m.content for m in history if m.role == "user"] + [message]
    limits = channel.limits_for(
        db, account_id, session or AiSession(cost_microcents_total=0), agent
    )
    if isinstance(limits, str):
        return _answer("handover", error=limits)
    try:
        provider, model = channel.provider_for(db, account_id, production=production, agent=agent)
    except ProviderError:
        logger.warning("Workspace %s has no usable AI provider for a Trigger Agent", account_id)
        return _answer("failed", error=FAILURE_REASON)
    live: BuiltinRunner | None = None
    if session is not None:
        session_id = session.id
        live = live_runner(
            core,
            account_id=account_id,
            conversation_id=int(body.conversation_id or 0),
            agent_id=agent.id,
            agent_name=agent.name,
            summary=lambda: channel.summary_to_send(db, session_id, texts),
        )
    schema = body.structured_output_schema
    keep = _keeper(session, agent, message, history, masker)
    answers: list[dict[str, Any]] = []

    def finish(outcome: TurnOutcome) -> None:
        """Inside the run's final commit: the session's part and, for a named flow run, the
        answer a retried request gets back."""
        keep(outcome)
        answers.append(_outcome(outcome, schema))
        _hold(db, outcome, body.flow_run_id, schema, body.system_event)
        run = db.get(AiRun, outcome.run_id) if outcome.run_id is not None else None
        if run is not None and body.flow_run_id is not None:
            run.flow_answer = answers[-1]

    try:
        outcome = channel.drain(
            run_turn(
                db,
                agent=agent,
                provider=provider,
                model=model,
                history=history,
                user_text=message,
                trigger="flow",
                session_id=session.id if session is not None else None,
                on_finish=finish,
                embed=safe_embedder_for(db, account_id, production=production),
                production=production,
                limits=limits,
                builtin=flow_builtin(live),
                instructions=schema_instructions(schema) if schema is not None else "",
                flow_run_id=body.flow_run_id,
                masker=masker,
                customer=customers.reader(
                    core, account_id=account_id, conversation_id=body.conversation_id
                ),
            )
        )
    except IntegrityError:  # a concurrent request with the same flow run id started first
        db.rollback()
        return _earlier(db, account_id, str(body.flow_run_id))
    _ask_team(db, core, agent, body.conversation_id, outcome)
    return answers[-1] if answers else _outcome(outcome, schema)


def _is_live(flow: dict[str, Any], body: RouteRequest) -> bool:
    """Whether the call's flow run has not ended (this one, or one omni-flows names)."""
    holder = str(flow.get("flow_run_id") or "")
    return holder == body.flow_run_id or holder.rsplit(":", 1)[0] in body.live_runs


def _hold(
    db: Session,
    outcome: TurnOutcome,
    flow_run_id: str | None,
    schema: dict[str, Any] | None,
    system_event: str | None,
    *,
    since: datetime | None = None,
) -> None:
    """Marks a held call as a flow's, with what its decision needs."""
    if outcome.approval_id is None:
        return
    approval = db.get(Approval, outcome.approval_id)
    if approval is not None:
        approval.flow = {"flow_run_id": flow_run_id, "schema": schema}
        if system_event:
            approval.flow["system_event"] = system_event
        if since is not None:  # the flow waits from the first call
            approval.created_at = since


def _ask_team(
    db: Session,
    core: OmniCoreClient,
    agent: Agent,
    conversation_id: int | None,
    outcome: TurnOutcome,
) -> None:
    """A private note, as omni-core leaves for a channel conversation."""
    approval = db.get(Approval, outcome.approval_id) if outcome.approval_id else None
    if approval is None or approval.status != "pending" or conversation_id is None:
        return
    note = {
        "conversation_id": conversation_id,
        "agent_id": agent.id,
        "agent_name": agent.name,
        "run_id": outcome.run_id,
        "content": f"{agent.name} is waiting for approval to run {approval.tool_name}.",
    }
    db.commit()  # no connection is held while omni-core is asked
    try:
        # A path of its own: an omni-core without it answers 404, and no customer is written to.
        response = core.post("/ai_notes", account_id=agent.account_id, body=note)
        problem = None if response.is_success else f"omni-core answered {response.status_code}"
    except CoreUnavailable:
        problem = "omni-core cannot be reached"
    if problem:
        logger.warning(
            "Conversation %s: the approval note was not posted: %s", conversation_id, problem
        )


def decide(
    db: Session,
    *,
    account_id: int,
    approval: Approval,
    session: AiSession,
    approve: bool,
    user_id: int,
    core: OmniCoreClient,
    production: bool,
    before_claim: Callable[[], None],
) -> dict[str, Any]:
    """A supervisor's decision on a call held in a Trigger Agent run: the run goes on, and the
    answer the flow gets for its ``flow_run_id`` is replaced. Nothing is posted."""
    decided = "approved" if approve else "rejected"
    stored = decisions.stored_outcome(db, approval, decided)
    if stored is not None:
        return stored
    agent = db.get(Agent, approval.agent_id) if approval.agent_id is not None else None
    if agent is None or agent.account_id != account_id or not agent.is_active:
        raise HTTPException(status.HTTP_409_CONFLICT, INACTIVE)
    held = dict(approval.flow or {})
    flow_run_id, schema = held.get("flow_run_id"), held.get("schema")
    limits = channel.limits_for(db, account_id, session, agent)
    try:
        provider, model = channel.provider_for(db, account_id, production=production, agent=agent)
    except ProviderError:
        logger.warning("Workspace %s has no usable AI provider for a Trigger Agent", account_id)
        raise HTTPException(status.HTTP_409_CONFLICT, FAILURE_REASON) from None
    db.commit()  # no connection is held while omni-core is asked
    masker = masking.for_conversation(core, session, account_id=account_id, production=production)
    history = masker.restore_messages(_history(session))
    asked = [m for m in approval.messages or [] if m.get("role") == "user"]
    question = str(asked[-1].get("content") or "") if asked else ""
    [restored] = masker.restore_messages([ChatMessage("user", question)])
    texts = [m.content for m in history if m.role == "user"] + [restored.content]
    before_claim()  # nothing slow may come between this and the claim
    decisions.claim(db, approval, decided, user_id)
    answers: list[dict[str, Any]] = []
    keep = _keeper(session, agent, restored.content, history, masker)

    def finish(outcome: TurnOutcome) -> None:
        keep(outcome)
        answers.append(_outcome(outcome, schema))
        _hold(db, outcome, flow_run_id, schema, held.get("system_event"), since=approval.created_at)

    if isinstance(limits, str):
        answers.append(_answer("handover", error=limits))
        outcome = TurnOutcome("handover", error=limits)
    else:
        live = live_runner(
            core,
            account_id=account_id,
            conversation_id=int(session.conversation_id or 0),
            agent_id=agent.id,
            agent_name=agent.name,
            summary=lambda: channel.summary_to_send(db, session.id, texts),
        )
        outcome = channel.drain(
            resume_turn(
                db,
                approval=approval,
                approve=approve,
                agent=agent,
                provider=provider,
                model=model,
                history=history,
                trigger="flow",
                on_finish=finish,
                embed=safe_embedder_for(db, account_id, production=production),
                production=production,
                limits=limits,
                builtin=flow_builtin(live),
                masker=masker,
                instructions=schema_instructions(schema) if schema is not None else "",
                customer=customers.reader(
                    core, account_id=account_id, conversation_id=session.conversation_id
                ),
            )
        )
    answer = answers[-1] if answers else _outcome(outcome, schema)
    again = db.get(Approval, outcome.approval_id) if outcome.approval_id else None
    handed = _told_to_hand_over(db, account_id, flow_run_id)
    if handed is None and again is not None and decisions.overdue(again):
        # It kept the first call's deadline, which has passed: nobody could decide it.
        handed = _answer("handover", run_id=outcome.run_id, error=channel.APPROVAL_TIMEOUT_REASON)
    if handed is not None:
        # The flow goes on without it: the call must never run, and nobody is asked.
        if again is not None:
            again.status = "expired"
        answer = handed
    approval.outcome = answer
    if flow_run_id is not None:
        run = db.scalar(
            select(AiRun).where(AiRun.account_id == account_id, AiRun.flow_run_id == flow_run_id)
        )
        if run is not None:
            run.flow_answer = answer
    db.commit()
    _ask_team(db, core, agent, session.conversation_id, outcome)
    return answer


def _give_up(
    db: Session, account_id: int, conversation_id: int | None, flow_run_id: str | None
) -> dict[str, Any]:
    """The customer asked for a person while the flow waited: no held call runs any more."""
    if conversation_id is not None:
        session = channel.conversation_session(db, account_id, conversation_id)
        waiting = decisions.is_waiting(db, session.id)
        if waiting is not None:
            waiting.status = "expired"
    answer = _answer("handover", error=ASKED_REASON)
    run = db.scalar(
        select(AiRun).where(AiRun.account_id == account_id, AiRun.flow_run_id == flow_run_id)
    )
    if run is not None and flow_run_id is not None:
        run.flow_answer = answer
    db.commit()
    return answer


def _told_to_hand_over(db: Session, account_id: int, flow_run_id: str | None) -> Any:
    """The stored ``handover`` answer of a flow run, read afresh: another request may have
    written it while this one was running a tool."""
    if flow_run_id is None:
        return None
    stored = db.scalar(
        select(AiRun.flow_answer).where(
            AiRun.account_id == account_id, AiRun.flow_run_id == flow_run_id
        )
    )
    return stored if isinstance(stored, dict) and stored.get("status") == "handover" else None


def _earlier(db: Session, account_id: int, flow_run_id: str) -> dict[str, Any]:
    """The answer of the workspace's earlier run with this flow run id; 409 while it runs."""
    run = db.scalar(
        select(AiRun).where(AiRun.account_id == account_id, AiRun.flow_run_id == flow_run_id)
    )
    if run is not None and isinstance(run.flow_answer, dict):
        return run.flow_answer
    raise HTTPException(status.HTTP_409_CONFLICT, RUNNING)


def _used(db: Session, account_id: int, flow_run_id: str) -> bool:
    found = db.scalar(
        select(AiRun.id).where(AiRun.account_id == account_id, AiRun.flow_run_id == flow_run_id)
    )
    return found is not None


def _outcome(outcome: TurnOutcome, schema: dict[str, Any] | None) -> dict[str, Any]:
    if outcome.status == "replied":
        if schema is None:
            return _answer(
                "replied", response=outcome.reply, payload=outcome.payload, run_id=outcome.run_id
            )
        try:
            structured = parse_structured(outcome.reply, schema)
        except ValueError as exc:
            return _answer("failed", response=outcome.reply, run_id=outcome.run_id, error=str(exc))
        return _answer(
            "replied",
            response=outcome.reply,
            structured=structured,
            payload=outcome.payload,
            run_id=outcome.run_id,
        )
    if outcome.status == "handover":
        return _answer("handover", run_id=outcome.run_id, error=outcome.error)
    if outcome.status == "awaiting_approval":
        return _answer("awaiting_approval", run_id=outcome.run_id, approval_id=outcome.approval_id)
    return _answer("failed", run_id=outcome.run_id, error=FAILURE_REASON)
