"""Phase 7 S7: what every run records for AI analytics (owner idea 9).

A run keeps the customer's question (first 500 characters), the channel it ran for, why it
handed over (a fixed code) and whether the question went unanswered (no Knowledge Base hit,
or the model said it does not know). The reply follows the customer's script (idea 8).
"""

from collections.abc import Generator
from typing import Any

import pytest
from sqlalchemy.orm import Session

from app.models import Agent, AgentTool, AiRun
from app.providers.base import ChatResult, ToolCall, Usage
from app.providers.fake import FakeChatProvider
from app.runtime.engine import RunEvent, TurnOutcome, run_turn


def _agent(db: Session) -> Agent:
    agent = Agent(account_id=1, name="Sales", soul="Sell shirts.")
    db.add(agent)
    db.commit()
    return agent


def _drain(turn: Generator[RunEvent, None, TurnOutcome]) -> TurnOutcome:
    while True:
        try:
            next(turn)
        except StopIteration as done:
            outcome: TurnOutcome = done.value
            return outcome


def _run(db: Session, agent: Agent, provider: FakeChatProvider, text: str, **kw: Any) -> AiRun:
    outcome = _drain(
        run_turn(
            db,
            agent=agent,
            provider=provider,
            model="m",
            history=[],
            user_text=text,
            trigger="channel",
            **kw,
        )
    )
    run = db.get(AiRun, outcome.run_id)
    assert run is not None
    return run


def test_a_run_keeps_the_channel_but_an_answered_question_is_not_stored(db: Session) -> None:
    provider = FakeChatProvider([ChatResult("It costs 500.")])
    run = _run(db, _agent(db), provider, "x" * 900, inbox_id=5)
    assert run.inbox_id == 5
    assert run.reason_code is None and run.unanswered is None
    assert run.question is None  # S7 review: only an unanswered question is kept


def test_an_unanswered_question_is_stored_cut_to_500_characters(db: Session) -> None:
    provider = FakeChatProvider([ChatResult("Sorry, I don't know.")])
    run = _run(db, _agent(db), provider, "y" * 900)
    assert run.unanswered == "model_unsure" and run.question == "y" * 500


def test_question_text_older_than_the_retention_is_purged(db: Session) -> None:
    from datetime import UTC, datetime, timedelta

    from app import analytics

    now = datetime(2026, 12, 18, 3, tzinfo=UTC)
    old = AiRun(
        account_id=1,
        trigger="channel",
        status="replied",
        unanswered="no_kb_hit",
        question="Do you sell fridges?",
        started_at=now - timedelta(days=91),
    )
    recent = AiRun(
        account_id=2,
        trigger="channel",
        status="replied",
        unanswered="model_unsure",
        question="Who is the CEO?",
        started_at=now - timedelta(days=89),
    )
    db.add_all([old, recent])
    db.commit()

    assert analytics.purge_questions(db, days=90, now=now) == 1

    db.refresh(old)
    db.refresh(recent)
    assert old.question is None and old.unanswered == "no_kb_hit"  # the count stays
    assert recent.question == "Who is the CEO?"


def test_the_beat_purges_old_questions_daily_with_the_configured_retention(
    db: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    from app import analytics_tasks
    from app.celery_app import celery_app
    from app.config import Settings

    entry = celery_app.conf.beat_schedule["ai-question-purge"]
    assert entry["task"] == "omni_ai.ai_question_purge"
    assert Settings().omni_ai_question_retention_days == 90
    seen: dict[str, Any] = {}

    def purge(_db: Session, *, days: int, now: Any = None) -> int:
        seen["days"] = days
        return 3

    monkeypatch.setenv("OMNI_AI_QUESTION_RETENTION_DAYS", "30")
    monkeypatch.setattr(analytics_tasks, "purge_questions", purge)
    monkeypatch.setattr(analytics_tasks, "_session_factory", lambda: lambda: db)
    assert analytics_tasks.ai_question_purge() == 3 and seen == {"days": 30}


def test_the_handover_tool_records_agent_handover(db: Session) -> None:
    agent = _agent(db)
    db.add(AgentTool(agent_id=agent.id, tool_kind="builtin", builtin_key="handover"))
    db.commit()
    call = ToolCall("c1", "handover", {"reason": "Refund needs a person"})
    run = _run(db, agent, FakeChatProvider([ChatResult("", (call,), Usage(1, 1))]), "refund")
    assert run.status == "handover" and run.reason_code == "agent_handover"


def test_two_failed_tools_record_tool_failures(db: Session) -> None:
    calls = [ChatResult("", (ToolCall(f"c{i}", "nope", {}),), Usage(1, 1)) for i in range(2)]
    run = _run(db, _agent(db), FakeChatProvider(calls), "hi")
    assert run.status == "handover" and run.reason_code == "tool_failures"


def test_an_empty_answer_records_empty_answer(db: Session) -> None:
    run = _run(db, _agent(db), FakeChatProvider([ChatResult("  ")]), "hi")
    assert run.reason_code == "empty_answer"


def test_a_reply_saying_it_does_not_know_is_unanswered(db: Session) -> None:
    for text in ("Sorry, I don't know the answer to that.", "معرفش للأسف", "msh 3aref walahy"):
        run = _run(db, _agent(db), FakeChatProvider([ChatResult(text)]), "what is the CEO's name?")
        assert run.unanswered == "model_unsure", text


def test_a_clarifying_question_is_not_unanswered(db: Session) -> None:
    for text in (
        "I'm not sure which size you mean. Could you tell me your usual size?",
        "I don't know which model you have; can you tell me its name?",
        "Which size do you need?",
        "مش عارف تقصد أنهي موديل، ممكن تقولي اسمه؟",
        "msh 3aref anhy size, momken t2oly?",
    ):
        run = _run(db, _agent(db), FakeChatProvider([ChatResult(text)]), "I want the shirt")
        assert run.unanswered is None, text


def test_a_plain_reply_is_answered(db: Session) -> None:
    run = _run(db, _agent(db), FakeChatProvider([ChatResult("It costs 500.")]), "price?")
    assert run.unanswered is None


def test_the_system_prompt_asks_for_the_customers_script(db: Session) -> None:
    provider = FakeChatProvider()
    _run(db, _agent(db), provider, "3ayez shasha 27 inch")
    system = provider.requests[0].system
    assert "Latin letters" in system
    assert "shasha" not in system


def test_the_s7_migration_adds_run_facts_marks_and_eval_tables(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from test_channel_runtime import _offline_sql

    up = _offline_sql(monkeypatch, "20261225_0008:20261226_0009")
    down = _offline_sql(monkeypatch, "20261226_0009:20261225_0008", down=True)
    for column in ("inbox_id BIGINT", "question TEXT", "reason_code VARCHAR(40)"):
        assert f"ALTER TABLE omni_ai.ai_runs ADD COLUMN {column}" in up
    assert "CREATE TABLE omni_ai.conversation_extractions" in up
    assert "ux_conversation_extractions_account_conversation" in up
    assert "CREATE TABLE omni_ai.eval_cases" in up and "CREATE TABLE omni_ai.eval_runs" in up
    assert "REFERENCES omni_ai.agents (id) ON DELETE CASCADE" in up
    assert "DROP TABLE omni_ai.eval_runs" in down
    assert "ALTER TABLE omni_ai.ai_runs DROP COLUMN unanswered" in down
