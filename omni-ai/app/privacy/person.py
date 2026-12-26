"""Export and erase of what omni-ai keeps about one person (Egyptian law 151/2020).

omni-core decides whose conversations they are and calls both page by page. An erase empties the
texts and keeps the rows that the cost caps, AI Analytics and the evaluation averages count: ids,
dates, scores, labels, tokens and costs. Deleting a contact (``retention.forget``) removes more.
"""

from collections.abc import Callable, Sequence
from datetime import datetime
from typing import Any

from sqlalchemy import Select, case, delete, null, or_, select, update
from sqlalchemy.orm import Session

from app.assist.drafts import draft_text
from app.models import (
    AiRun,
    AiRunStep,
    AiSession,
    Approval,
    AssistAuto,
    AssistSuggestion,
    AssistWebSearch,
    ConversationEvaluation,
    ConversationExtraction,
    ConversationSentiment,
    VoiceTranscription,
)
from app.privacy.masking import UnknownPlaceholder

# Runs emptied by one call: omni-core calls again until nothing is left.
PURGE_RUNS = 200
PAGE = 100
# What AI Analytics counts as a failed tool call begins with this.
FAILED_STEP = '{"error"'


def _runs_of(account_id: int, conversation_ids: Sequence[int]) -> Any:
    """The condition for every AI run made in these conversations."""

    def ids(model: Any, column: Any) -> Select[Any]:
        return select(column).where(
            model.account_id == account_id, model.conversation_id.in_(conversation_ids)
        )

    by_run_id = (AssistSuggestion, AssistWebSearch, ConversationSentiment)
    more = (ConversationEvaluation, ConversationExtraction)
    return (
        AiRun.account_id == account_id,
        or_(
            AiRun.conversation_id.in_(conversation_ids),
            AiRun.session_id.in_(ids(AiSession, AiSession.id)),
            *(AiRun.id.in_(ids(model, model.run_id)) for model in (*by_run_id, *more)),
        ),
    )


def _without_words(items: list[dict[str, Any]] | None) -> list[dict[str, Any]]:
    """Criteria and flags without the model's sentences; the marks and message ids stay."""
    return [
        {k: "" if k in ("reason", "text", "suggestion", "note") else v for k, v in item.items()}
        for item in items or []
    ]


def _empty_evaluations(db: Session, *where: Any) -> None:
    for row in db.scalars(select(ConversationEvaluation).where(*where)):
        row.ai_criteria = _without_words(row.ai_criteria)
        if row.human_criteria is not None:
            row.human_criteria = _without_words(row.human_criteria)
        row.critical_flags = _without_words(row.critical_flags)
        row.went_well, row.to_improve, row.evidence_quotes = [], [], {}
        row.dispute_comment = row.dispute_resolution_note = None


def purge(
    db: Session,
    account_id: int,
    *,
    conversation_ids: Sequence[int] = (),
    message_ids: Sequence[int] = (),
    user_id: int | None = None,
) -> bool:
    """One part of the erase; True when nothing is left. Safe to repeat."""
    if message_ids:
        db.execute(
            update(VoiceTranscription)
            .where(
                VoiceTranscription.account_id == account_id,
                VoiceTranscription.message_id.in_(message_ids),
            )
            .values(result_enc=None)
        )
    if user_id is not None:
        _empty_evaluations(
            db,
            ConversationEvaluation.account_id == account_id,
            ConversationEvaluation.agent_user_id == user_id,
        )
        db.execute(
            delete(AssistAuto).where(
                AssistAuto.account_id == account_id, AssistAuto.user_id == user_id
            )
        )
    left = 0
    if conversation_ids:
        left = _purge_runs(db, account_id, conversation_ids)
        _purge_conversations(db, account_id, conversation_ids)
    db.commit()
    return left < PURGE_RUNS


def _purge_runs(db: Session, account_id: int, conversation_ids: Sequence[int]) -> int:
    words = or_(
        AiRunStep.arguments.is_not(None),
        AiRunStep.evidence.is_not(None),
        AiRunStep.result_excerpt.is_not(None) & (AiRunStep.result_excerpt != FAILED_STEP),
    )
    runs = list(
        db.scalars(
            select(AiRun.id)
            .where(
                *_runs_of(account_id, conversation_ids),
                or_(
                    AiRun.question.is_not(None),
                    AiRun.error.is_not(None),
                    AiRun.flow_answer.is_not(None),
                    select(AiRunStep.id).where(AiRunStep.run_id == AiRun.id, words).exists(),
                ),
            )
            .order_by(AiRun.id)
            .limit(PURGE_RUNS)
        )
    )
    if runs:
        db.execute(
            update(AiRun)
            .where(AiRun.id.in_(runs))
            .values(question=None, error=None, flow_answer=null())
        )
        failed = case((AiRunStep.result_excerpt.like(f"{FAILED_STEP}%"), FAILED_STEP), else_=None)
        db.execute(
            update(AiRunStep)
            .where(AiRunStep.run_id.in_(runs))
            .values(arguments=null(), evidence=None, result_excerpt=failed)
        )
    return len(runs)


def _purge_conversations(db: Session, account_id: int, conversation_ids: Sequence[int]) -> None:
    def mine(model: Any) -> tuple[Any, Any]:
        return (model.account_id == account_id, model.conversation_id.in_(conversation_ids))

    sessions = select(AiSession.id).where(*mine(AiSession))
    db.execute(delete(Approval).where(Approval.session_id.in_(sessions)))
    db.execute(delete(AssistAuto).where(*mine(AssistAuto)))
    # The session stays: AI Analytics counts the conversations an AI Agent handled by it.
    db.execute(update(AiSession).where(*mine(AiSession)).values(state={}))
    db.execute(
        update(AssistSuggestion)
        .where(*mine(AssistSuggestion))
        .values(text=None, vault=None, sources=[])
    )
    for search in db.scalars(select(AssistWebSearch).where(*mine(AssistWebSearch))):
        # The hash of a short question can be guessed.
        search.query_hash = f"erased-{search.id}"
        search.query_text, search.answer, search.sources = "", None, []
    _empty_evaluations(db, *mine(ConversationEvaluation))


def _time(value: datetime | None) -> str | None:
    return value.isoformat() if value else None


def _run_items(db: Session, rows: Sequence[AiRun]) -> list[dict[str, Any]]:
    steps: dict[int, list[dict[str, Any]]] = {}
    of_rows = AiRunStep.run_id.in_([row.id for row in rows])
    for step in db.scalars(select(AiRunStep).where(of_rows).order_by(AiRunStep.id)):
        steps.setdefault(step.run_id, []).append(
            {
                "kind": step.kind,
                "tool": step.tool_name,
                "arguments": step.arguments,
                "result": step.evidence or step.result_excerpt,
            }
        )
    return [
        {
            "kind": "ai_run",
            "conversation_id": row.conversation_id,
            "at": _time(row.started_at),
            "data": {
                "trigger": row.trigger,
                "status": row.status,
                "question": row.question,
                "answer": row.flow_answer,
                "steps": steps.get(row.id, []),
            },
        }
        for row in rows
    ]


def _draft(row: AssistSuggestion) -> str:
    try:
        return draft_text(row)
    except UnknownPlaceholder:
        return row.text or ""


def _evaluation(row: ConversationEvaluation) -> dict[str, Any]:
    return {
        "score": row.effective_score,
        "status": row.status,
        "criteria": row.human_criteria if row.human_criteria is not None else row.ai_criteria,
        "critical_flags": row.critical_flags,
        "went_well": row.went_well,
        "to_improve": row.to_improve,
        "quotes": row.evidence_quotes,
        "dispute": row.dispute_comment,
        "dispute_answer": row.dispute_resolution_note,
    }


_ROWS: dict[str, tuple[Any, Callable[[Any], Any]]] = {
    "suggested_reply": (AssistSuggestion, lambda r: {"text": _draft(r), "status": r.status}),
    "web_search": (AssistWebSearch, lambda r: {"question": r.query_text, "answer": r.answer}),
    "sentiment": (ConversationSentiment, lambda r: {"sentiment": r.sentiment}),
    "evaluation": (ConversationEvaluation, _evaluation),
}
KINDS = ("ai_run", *_ROWS)


def export(
    db: Session,
    account_id: int,
    *,
    conversation_ids: Sequence[int] = (),
    user_id: int | None = None,
    after: str | None = None,
) -> dict[str, Any]:
    """One page: ``{items, next}``. ``after`` is the last page's ``next``: "<kind>:<id>".
    For a staff user: only the evaluations of their work."""
    kinds = ("evaluation",) if user_id is not None else KINDS
    kind, _, position = (after or f"{kinds[0]}:0").partition(":")
    if kind not in kinds or not position.isdecimal():
        raise ValueError("after")
    if kind == "ai_run":
        model: Any = AiRun
        where: tuple[Any, ...] = _runs_of(account_id, conversation_ids)
    else:
        model = _ROWS[kind][0]
        owner = (
            model.agent_user_id == user_id
            if user_id is not None
            else model.conversation_id.in_(conversation_ids)
        )
        where = (model.account_id == account_id, owner)
    rows = list(
        db.scalars(
            select(model).where(*where, model.id > int(position)).order_by(model.id).limit(PAGE)
        )
    )
    if kind == "ai_run":
        items = _run_items(db, rows)
    else:
        items = [
            {
                "kind": kind,
                "conversation_id": row.conversation_id,
                "at": _time(row.created_at),
                "data": _ROWS[kind][1](row),
            }
            for row in rows
        ]
    if len(rows) == PAGE:
        return {"items": items, "next": f"{kind}:{rows[-1].id}"}
    following = kinds[kinds.index(kind) + 1 :]
    return {"items": items, "next": f"{following[0]}:0" if following else None}
