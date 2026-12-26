"""Real values do not outlive their conversation (wayfinder #28): the daily purge clears the
answers kept beside the sealed vaults, and deleting a contact forgets its conversations."""

from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session
from test_channel_runtime import svc as svc_headers

from app.models import (
    AiRun,
    AiRunStep,
    AiSession,
    Approval,
    AssistSuggestion,
    ConversationExtraction,
    VoiceTranscription,
)
from app.privacy import masking, retention
from app.privacy.retention import forget, purge_expired_answers
from app.secret_box import resolve_key

PHONE = "01255500011"  # fake
ANSWER = {"status": "reply", "reply": {"content": f"We will call {PHONE}"}}


def stored(db: Session, *, account: int = 1, conversation: int = 77, age: int = 0) -> list[Any]:
    """Everything omni-ai keeps about one conversation."""
    when = datetime.now(UTC) - timedelta(days=age)
    session = AiSession(
        account_id=account,
        conversation_id=conversation,
        state={
            "reply_key": f"{conversation}:1",
            "reply_started": when.timestamp(),
            "reply_answer": ANSWER,
            "inbox_id": 5,
        },
    )
    db.add(session)
    db.flush()
    run = AiRun(
        account_id=account,
        session_id=session.id,
        conversation_id=conversation,
        trigger="channel",
        status="replied",
        question=f"is {PHONE} right?",
        flow_answer=ANSWER,
        flow_run_id=f"f-{account}-{conversation}",
        cost_microcents=7,
        started_at=when,
    )
    db.add(run)
    db.flush()
    rows = [
        AiRunStep(run_id=run.id, ordinal=1, kind="llm", result_excerpt=PHONE),
        Approval(
            account_id=account,
            session_id=session.id,
            tool_name="t",
            call_id="c",
            status="approved",
            outcome=ANSWER,
            decided_at=when,
        ),
        AssistSuggestion(
            account_id=account,
            conversation_id=conversation,
            mode="on_demand",
            last_customer_message_id=1,
            status="ready",
            text=PHONE,
        ),
        ConversationExtraction(
            account_id=account, conversation_id=conversation, stamp="s", outcome="written"
        ),
        VoiceTranscription(
            account_id=account,
            message_id=conversation * 10,
            outcome="done",
            result_enc="sealed",
            seconds=9,
        ),
    ]
    db.add_all(rows)
    db.commit()
    return [session, run, *rows]


def test_the_daily_purge_clears_old_answers_and_keeps_recent_ones(db: Session) -> None:
    old_session, old_run, _, old_approval, *_ = stored(db, age=31)
    session, run, _, approval, *_ = stored(db, conversation=78, age=1)

    old_session.private_until = datetime.now(UTC) - timedelta(days=1)
    db.commit()
    assert masking.purge_expired_vaults(db, resolve_key()) == 1
    assert purge_expired_answers(db) == 2

    old_session, session = (db.get(AiSession, s.id) for s in (old_session, session))
    old_run, run = (db.get(AiRun, r.id) for r in (old_run, run))
    old_approval, approval = (db.get(Approval, a.id) for a in (old_approval, approval))
    assert old_session.state == {"inbox_id": 5}
    assert old_run.flow_answer is None and old_approval.outcome is None
    assert session.state["reply_answer"] == ANSWER
    assert run.flow_answer == ANSWER and approval.outcome == ANSWER
    assert purge_expired_answers(db) == 0


def test_the_answer_purge_is_on_the_daily_schedule() -> None:
    from app.celery_app import celery_app
    from app.privacy import tasks  # noqa: F401 - registers the task

    entry = celery_app.conf.beat_schedule["pii-answer-purge-daily"]
    assert entry["task"] == "omni_ai.pii_answer_purge"
    assert "omni_ai.pii_answer_purge" in celery_app.tasks


def test_forgetting_conversations_removes_their_text_and_keeps_the_costs(
    client: TestClient, db: Session
) -> None:
    stored(db)
    stored(db, conversation=78)
    stored(db, account=2)

    res = client.post(
        "/v1/runtime/forget",
        json={"conversation_ids": [77], "message_ids": [770]},
        headers=svc_headers(),
    )

    assert res.status_code == 204, res.text
    db.expire_all()
    left = {(s.account_id, s.conversation_id) for s in db.scalars(select(AiSession))}
    assert left == {(1, 78), (2, 77)}
    for model in (Approval, AssistSuggestion, ConversationExtraction, AiRunStep):
        assert len(db.scalars(select(model)).all()) == 2, model.__name__
    run = db.scalar(select(AiRun).where(AiRun.flow_run_id == "f-1-77"))
    assert run is not None and run.cost_microcents == 7
    assert run.question is None and run.flow_answer is None
    voice = {
        (v.account_id, v.message_id): (v.result_enc, v.seconds)
        for v in db.scalars(select(VoiceTranscription))
    }
    assert voice == {(1, 770): (None, 9), (1, 780): ("sealed", 9), (2, 770): ("sealed", 9)}
    assert client.post("/v1/runtime/forget", json={"conversation_ids": [78]}).status_code == 401


def test_steps_are_deleted_after_their_days_and_the_runs_stay(
    db: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(retention, "PURGE_BATCH", 2)
    for number, age in enumerate((120, 110, 101, 99, 1)):
        run = AiRun(
            account_id=1,
            trigger="channel",
            status="replied",
            cost_microcents=7,
            started_at=datetime.now(UTC) - timedelta(days=age),
        )
        db.add(run)
        db.flush()
        for ordinal in range(3):
            step = AiRunStep(run_id=run.id, ordinal=ordinal, kind="llm", evidence=f"e{number}")
            db.add(step)
    db.commit()

    assert purge_expired_answers(db) == 12  # the evidence of all but the youngest run
    assert retention.purge_steps(db, days=100) == 9

    left = db.scalars(
        select(AiRunStep).order_by(AiRunStep.id).execution_options(populate_existing=True)
    ).all()
    assert [s.evidence for s in left] == [None] * 3 + ["e4"] * 3
    assert len(db.scalars(select(AiRun)).all()) == 5


def test_forgetting_a_conversation_also_finds_a_run_that_only_names_it(db: Session) -> None:
    run = AiRun(account_id=1, trigger="assist", status="failed", conversation_id=77, question=PHONE)
    db.add(run)
    db.commit()

    forget(db, 1, [77], [])

    db.refresh(run)
    assert run.question is None
