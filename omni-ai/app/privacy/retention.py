"""Real values omni-ai keeps outside the sealed vaults (wayfinder #28).

The answers kept for a repeated request (``sessions.state.reply_answer``,
``ai_runs.flow_answer``, ``approvals.outcome``) hold real values: they live as long as a
vault does. Deleting a contact in omni-core forgets everything kept about its conversations;
``ai_runs`` rows stay, without their text, because the monthly cost cap adds them up.
"""

from collections.abc import Sequence
from datetime import UTC, datetime, timedelta
from typing import Any

from sqlalchemy import delete, null, or_, select, update
from sqlalchemy.orm import Session

from app.models import (
    AiRun,
    AiRunStep,
    AiSession,
    Approval,
    AssistEvent,
    AssistSuggestion,
    ConversationEvaluation,
    ConversationExtraction,
    VoiceTranscription,
)
from app.privacy.masking import VAULT_RETENTION

# Tool results kept for the judge: it reads them the night after, or right after a simulation.
EVIDENCE_RETENTION = timedelta(days=7)
PURGE_BATCH = 5000


def purge_expired_answers(db: Session, *, now: datetime | None = None) -> int:
    """Clears the stored answers older than a vault and the judge's texts after a week; the
    number cleared. Run daily (``app.privacy.tasks``); the sessions' own are cleared with their
    vaults (``masking.purge_expired_vaults``). A flow or approval repeated this late gets 409,
    never a second run of a tool; omni-core does not repeat a channel reply after this long."""
    now = now or datetime.now(UTC)
    removed = clear_old(db, AiRun.flow_answer, AiRun.started_at, now - VAULT_RETENTION)
    removed += clear_old(db, Approval.outcome, Approval.decided_at, now - VAULT_RETENTION)
    return removed + _oldest_steps(db, now - EVIDENCE_RETENTION, evidence_only=True)


def clear_old(db: Session, column: Any, age: Any, cutoff: datetime) -> int:
    """Empties ``column`` where ``age`` is before ``cutoff``, a batch at a time."""
    model = column.class_
    old = select(model.id).where(column.is_not(None), age < cutoff).limit(PURGE_BATCH)
    removed = 0
    while True:
        result = db.execute(
            # ``null()``: a plain None would be stored as the JSON value ``null``.
            update(model)
            .where(model.id.in_(old))
            .values({column.key: null()})
            .execution_options(synchronize_session=False)  # SQLite dates are naive
        )
        db.commit()
        cleared = int(getattr(result, "rowcount", 0))
        removed += cleared
        if cleared < PURGE_BATCH:
            return removed


def purge_steps(db: Session, *, days: int, now: datetime | None = None) -> int:
    """Deletes the steps of runs that started more than ``days`` ago (arguments and results of
    tools); the runs, their costs and outcomes stay."""
    return _oldest_steps(db, (now or datetime.now(UTC)) - timedelta(days=days))


def _oldest_steps(db: Session, cutoff: datetime, *, evidence_only: bool = False) -> int:
    """Deletes the steps before ``cutoff``, or empties only their ``evidence``. Runs are numbered
    in time, so it walks from the oldest step and ends at the first batch with a younger one."""
    removed = last = 0
    while True:
        walk = select(AiRunStep.id, AiRunStep.run_id).where(AiRunStep.run_id >= last)
        if evidence_only:
            walk = walk.where(AiRunStep.evidence.is_not(None))
        first = walk.order_by(AiRunStep.run_id).limit(PURGE_BATCH).subquery()
        rows = db.execute(
            select(first.c.id, first.c.run_id, AiRun.started_at).join(
                AiRun, AiRun.id == first.c.run_id
            )
        ).all()
        old = [row for row in rows if _aware(row.started_at) < cutoff]
        if old:
            ids = [row.id for row in old]
            chosen = AiRunStep.id.in_(ids)
            db.execute(
                update(AiRunStep).where(chosen).values(evidence=None)
                if evidence_only
                else delete(AiRunStep).where(chosen),
                execution_options={"synchronize_session": False},
            )
            last = max(row.run_id for row in old)
        db.commit()
        removed += len(old)
        if len(old) < PURGE_BATCH:
            return removed


def _aware(moment: datetime) -> datetime:
    return moment if moment.tzinfo is not None else moment.replace(tzinfo=UTC)


def forget(
    db: Session, account_id: int, conversation_ids: Sequence[int], message_ids: Sequence[int]
) -> None:
    """Everything kept about these conversations (a deleted contact's)."""
    sessions = select(AiSession.id).where(
        AiSession.account_id == account_id, AiSession.conversation_id.in_(conversation_ids)
    )
    suggestions = (
        AssistSuggestion.account_id == account_id,
        AssistSuggestion.conversation_id.in_(conversation_ids),
    )
    extractions = (
        ConversationExtraction.account_id == account_id,
        ConversationExtraction.conversation_id.in_(conversation_ids),
    )
    runs = list(
        db.scalars(
            select(AiRun.id).where(
                AiRun.account_id == account_id,
                or_(
                    AiRun.conversation_id.in_(conversation_ids),
                    AiRun.session_id.in_(sessions),
                    AiRun.id.in_(select(AssistSuggestion.run_id).where(*suggestions)),
                    AiRun.id.in_(select(ConversationExtraction.run_id).where(*extractions)),
                ),
            )
        )
    )
    db.execute(
        update(AiRun)
        .where(AiRun.id.in_(runs))
        .values(question=None, error=None, flow_answer=null())
    )
    db.execute(delete(AiRunStep).where(AiRunStep.run_id.in_(runs)))
    db.execute(delete(Approval).where(Approval.session_id.in_(sessions)))
    db.execute(
        delete(AssistEvent).where(
            AssistEvent.suggestion_id.in_(select(AssistSuggestion.id).where(*suggestions))
        )
    )
    db.execute(delete(AssistSuggestion).where(*suggestions))
    db.execute(delete(ConversationExtraction).where(*extractions))
    # An AI Agent score quotes the conversation.
    db.execute(
        delete(ConversationEvaluation).where(
            ConversationEvaluation.account_id == account_id,
            ConversationEvaluation.conversation_id.in_(conversation_ids),
            ConversationEvaluation.ai_agent_id.is_not(None),
        )
    )
    db.execute(delete(AiSession).where(AiSession.id.in_(sessions)))
    db.execute(
        update(VoiceTranscription)
        .where(
            VoiceTranscription.account_id == account_id,
            VoiceTranscription.message_id.in_(message_ids),
        )
        .values(result_enc=None)
    )
    db.commit()
