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
- ``flow_run_id`` is unique per workspace (``ai_runs.flow_run_id``): a repeated request gets
  the earlier run's stored answer (409 while that run is still going), never a second run.
"""

import json
import logging
import re
from typing import Any

import jsonschema
from fastapi import HTTPException, status
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core_client import OmniCoreClient
from app.models import Agent, AiRun, AiSession
from app.privacy import masking
from app.providers.base import ChatMessage, ProviderError
from app.runtime import approvals as decisions
from app.runtime import channel
from app.runtime import summary as summaries
from app.runtime.costs import to_cents
from app.runtime.engine import FAILURE_REASON, BuiltinRunner, TurnOutcome, dry_builtin, run_turn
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

    @field_validator("structured_output_schema")
    @classmethod
    def _schema(cls, value: dict[str, Any] | None) -> dict[str, Any] | None:
        if value is None:
            return None
        if len(json.dumps(value)) > MAX_SCHEMA_CHARS:
            raise ValueError("The schema is too large")
        try:
            jsonschema.Draft202012Validator.check_schema(value)
        except jsonschema.SchemaError as exc:
            raise ValueError(f"Invalid schema: {exc.message}") from exc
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
        jsonschema.validate(value, schema)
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
    """Mask personal data (#28): the conversation's vault, or one for this run only."""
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
            return _answer("awaiting_approval", run_id=waiting.run_id, approval_id=waiting.id)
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
            summary=lambda: summaries.build(db, session_id=session_id, customer_texts=texts),
        )
    schema = body.structured_output_schema
    keep = _keeper(session, agent, message, history, masker)
    answers: list[dict[str, Any]] = []

    def finish(outcome: TurnOutcome) -> None:
        """Inside the run's final commit: the session's part and, for a named flow run, the
        answer a retried request gets back."""
        keep(outcome)
        answers.append(_outcome(outcome, schema))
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
            )
        )
    except IntegrityError:  # a concurrent request with the same flow run id started first
        db.rollback()
        return _earlier(db, account_id, str(body.flow_run_id))
    return answers[-1] if answers else _outcome(outcome, schema)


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
