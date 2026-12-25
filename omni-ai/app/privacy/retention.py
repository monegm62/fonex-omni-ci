"""Real values omni-ai keeps outside the sealed vaults (wayfinder #28).

The answers kept for a repeated request (``sessions.state.reply_answer``,
``ai_runs.flow_answer``, ``approvals.outcome``) hold real values: they live as long as a
vault does. Deleting a contact in omni-core forgets everything kept about its conversations;
``ai_runs`` rows stay, without their text, because the monthly cost cap adds them up.
"""

from collections.abc import Sequence
from datetime import UTC, datetime, timedelta

from sqlalchemy import delete, null, or_, select, update
from sqlalchemy.orm import Session
from sqlalchemy.orm.attributes import flag_modified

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
from app.privacy.masking import VAULT_RETENTION, locked_state

# Tool results kept for the judge: it reads them the night after, or right after a simulation.
EVIDENCE_RETENTION = timedelta(days=7)
_REPLY_KEYS = ("reply_key", "reply_started", "reply_answer")


def purge_expired_answers(db: Session, *, now: datetime | None = None) -> int:
    """Clears the stored answers older than a vault; the number cleared. Run daily
    (``app.privacy.tasks``). A flow or approval repeated this late gets 409, never a second
    run of a tool; omni-core does not repeat a channel reply after this long."""
    cutoff = (now or datetime.now(UTC)) - VAULT_RETENTION
    removed = 0
    started = AiSession.state["reply_started"].as_float()
    for session in db.scalars(select(AiSession).where(started < cutoff.timestamp())).all():
        state = locked_state(session)
        if float(state.get("reply_started") or 0) < cutoff.timestamp():
            session.state = {k: v for k, v in state.items() if k not in _REPLY_KEYS}
            flag_modified(session, "state")
            removed += 1
        db.commit()  # one row locked at a time
    # ``null()``: a plain None would be stored as the JSON value ``null``.
    for model, column, age in (
        (AiRun, AiRun.flow_answer, AiRun.started_at),
        (Approval, Approval.outcome, Approval.decided_at),
    ):
        result = db.execute(
            update(model)
            .where(column.is_not(None), age < cutoff)
            .values({column.key: null()})
            .execution_options(synchronize_session=False)  # SQLite dates are naive
        )
        removed += int(getattr(result, "rowcount", 0))
    old = select(AiRun.id).where(AiRun.started_at < cutoff + VAULT_RETENTION - EVIDENCE_RETENTION)
    result = db.execute(
        update(AiRunStep)
        .where(AiRunStep.evidence.is_not(None), AiRunStep.run_id.in_(old))
        .values(evidence=None)
        .execution_options(synchronize_session=False)
    )
    removed += int(getattr(result, "rowcount", 0))
    db.commit()
    return removed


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
