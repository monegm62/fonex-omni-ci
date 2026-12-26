"""Export and erase of one person's data (law 151/2020), as omni-core asks for them. An erase
empties the words and keeps what the cost caps, AI Analytics and the evaluation averages count."""

from datetime import UTC, datetime
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session
from test_ai_analytics import get as analytics
from test_channel_runtime import svc
from test_retention import stored

from app.db import Base
from app.models import (
    AiRun,
    AiRunStep,
    AiSession,
    Approval,
    AssistAuto,
    AssistWebSearch,
    ConversationEvaluation,
    ConversationSentiment,
    VoiceTranscription,
)
from app.privacy import person

WHEN = datetime(2026, 12, 17, 12, tzinfo=UTC)
WORDS = "Mona wants a refund"


def everything(db: Session, conversation: int = 77, account: int = 1, agent: int = 5) -> AiRun:
    """What omni-ai keeps about one conversation, with the customer's words in every place."""
    _, run, step, *_ = stored(db, account=account, conversation=conversation)
    run.started_at, run.error, run.unanswered = WHEN, WORDS, "no_kb_hit"
    step.kind, step.tool_name = "tool_result", "find_order"
    step.arguments, step.result_excerpt, step.evidence = {"name": WORDS}, WORDS, WORDS
    failed = AiRunStep(
        run_id=run.id,
        ordinal=2,
        kind="tool_result",
        tool_name="find_order",
        result_excerpt='{"error": "no order of Mona"}',
    )
    evaluation = ConversationEvaluation(
        account_id=account,
        conversation_id=conversation,
        agent_user_id=agent,
        effective_score=82.5,
        status="released",
        ai_criteria=[
            {"id": "tone", "result": "good", "reason": WORDS, "evidence_message_ids": [3]}
        ],
        critical_flags=[{"rule": "abuse", "status": "confirmed", "evidence_message_ids": [3]}],
        went_well=[{"text": WORDS, "evidence_message_ids": [3]}],
        evidence_quotes={"3": WORDS},
        dispute_comment=WORDS,
    )
    keys = {"account_id": account, "conversation_id": conversation}
    db.add_all(
        [
            failed,
            evaluation,
            AssistWebSearch(
                **keys, last_customer_message_id=1, query_hash="h", query_text=WORDS, answer=WORDS
            ),
            ConversationSentiment(**keys, last_customer_message_id=1, sentiment="negative"),
            AssistAuto(**keys, user_id=agent),
        ]
    )
    db.commit()
    return run


def words_left(db: Session) -> list[str]:
    """Every table that still holds a word of a customer."""
    db.expire_all()
    rows = {
        str(name): str(db.execute(select(table)).all())
        for name, table in Base.metadata.tables.items()
    }
    return [name for name, text in rows.items() if "Mona" in text or "01255500011" in text]


def purge(client: TestClient, account: int = 1, **body: Any) -> dict[str, Any]:
    res = client.post("/v1/runtime/privacy/purge", json=body, headers=svc(account))
    assert res.status_code == 200, res.text
    return dict(res.json())


def test_an_erase_leaves_no_word_of_the_person(client: TestClient, db: Session) -> None:
    everything(db)
    assert len(words_left(db)) >= 5

    assert purge(client, conversation_ids=[77], message_ids=[770]) == {"done": True}

    assert words_left(db) == []
    voice = db.scalar(select(VoiceTranscription))
    assert voice is not None and voice.result_enc is None and voice.seconds == 9
    assert db.scalars(select(Approval)).all() == [] == db.scalars(select(AssistAuto)).all()


def test_the_reports_say_the_same_before_and_after(client: TestClient, db: Session) -> None:
    everything(db)
    before = analytics(client).json()
    assert before["conversations"]["handled"] == 1
    assert before["cost"]["by_tool"] == [{"tool": "find_order", "calls": 2, "failures": 1}]

    purge(client, conversation_ids=[77])

    after = analytics(client).json()
    assert [item.pop("question") for item in before["unanswered"]["items"]] == [
        "is 01255500011 right?"
    ]
    assert [item.pop("question") for item in after["unanswered"]["items"]] == [None]
    assert after == before
    row = db.scalar(select(ConversationEvaluation))
    assert row is not None and row.effective_score == 82.5
    assert row.ai_criteria == [
        {"id": "tone", "result": "good", "reason": "", "evidence_message_ids": [3]}
    ]
    assert row.critical_flags[0]["status"] == "confirmed" and row.evidence_quotes == {}


def test_other_conversations_and_other_companies_are_not_touched(
    client: TestClient, db: Session
) -> None:
    everything(db)
    everything(db, conversation=78)
    everything(db, account=2)

    def rows() -> dict[str, list[Any]]:
        db.expire_all()
        return {str(n): list(db.execute(select(t))) for n, t in Base.metadata.tables.items()}

    before = rows()
    purge(client, conversation_ids=[77], message_ids=[770])
    # The same numbers belong to nobody in the other company.
    purge(client, account=2, conversation_ids=[78], message_ids=[780])

    after = rows()
    for name, old in before.items():
        gone = [row for row in old if row not in after[name]]
        assert len(gone) <= len(old) / 3 + 1, name
    kept = db.scalars(select(AiRun.question).order_by(AiRun.id)).all()
    assert [bool(question) for question in kept] == [False, True, True]
    voices = db.scalars(select(VoiceTranscription).order_by(VoiceTranscription.id)).all()
    assert [voice.result_enc for voice in voices] == [None, "sealed", "sealed"]


def test_a_large_erase_is_done_in_parts(
    client: TestClient, db: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(person, "PURGE_RUNS", 2)
    run = everything(db)
    for _ in range(4):
        db.add(AiRun(account_id=1, session_id=run.session_id, trigger="channel", question=WORDS))
    db.commit()

    answers = [purge(client, conversation_ids=[77])["done"] for _ in range(3)]

    assert answers == [False, False, True]
    assert db.scalars(select(AiRun.question)).all() == [None] * 5
    assert purge(client, conversation_ids=[77]) == {"done": True}


def test_a_staff_users_evaluations_lose_their_words_and_keep_the_score(
    client: TestClient, db: Session
) -> None:
    everything(db, agent=5)
    everything(db, conversation=78, agent=6)

    assert purge(client, user_id=5) == {"done": True}

    db.expire_all()
    rows = {r.agent_user_id: r for r in db.scalars(select(ConversationEvaluation))}
    assert (rows[5].dispute_comment, rows[5].went_well) == (None, [])
    assert rows[5].effective_score == 82.5
    assert rows[6].dispute_comment == WORDS
    assert [row.user_id for row in db.scalars(select(AssistAuto))] == [6]
    # The customer's own data is not the staff user's.
    assert db.scalars(select(AiRun.question)).all() == ["is 01255500011 right?"] * 2


def export_all(client: TestClient, account: int = 1, **body: Any) -> list[dict[str, Any]]:
    items: list[dict[str, Any]] = []
    after = None
    while True:
        res = client.post(
            "/v1/runtime/privacy/export", json={**body, "after": after}, headers=svc(account)
        )
        assert res.status_code == 200, res.text
        items += res.json()["items"]
        after = res.json()["next"]
        if after is None:
            return items


def test_the_export_holds_everything_of_the_person_and_nothing_of_others(
    client: TestClient, db: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(person, "PAGE", 1)
    everything(db)
    everything(db, conversation=78)
    everything(db, account=2)

    items = export_all(client, conversation_ids=[77])

    kinds = ["ai_run", "suggested_reply", "web_search", "sentiment", "evaluation"]
    assert [item["kind"] for item in items] == kinds
    assert {item["conversation_id"] for item in items} == {77}
    data = {item["kind"]: item["data"] for item in items}
    assert data["ai_run"]["question"] == "is 01255500011 right?"
    assert data["ai_run"]["steps"][0]["arguments"] == {"name": WORDS}
    assert data["suggested_reply"]["text"] == "01255500011"
    assert data["evaluation"]["quotes"] == {"3": WORDS}
    assert export_all(client, account=2, conversation_ids=[78]) == []


def test_the_export_says_which_conversation_a_run_without_a_session_belongs_to(
    client: TestClient, db: Session
) -> None:
    db.add(AiRun(account_id=1, trigger="assist", status="replied", conversation_id=77))
    db.commit()

    items = export_all(client, conversation_ids=[77])

    assert [(item["kind"], item["conversation_id"]) for item in items] == [("ai_run", 77)]


def test_a_staff_export_holds_only_the_evaluations_of_their_work(
    client: TestClient, db: Session
) -> None:
    everything(db, agent=5)
    everything(db, conversation=78, agent=6)

    items = export_all(client, user_id=5)

    assert [(item["kind"], item["conversation_id"]) for item in items] == [("evaluation", 77)]


def test_only_omni_core_may_ask(client: TestClient, db: Session) -> None:
    everything(db)
    for path in ("export", "purge"):
        url = f"/v1/runtime/privacy/{path}"
        assert client.post(url, json={"conversation_ids": [77]}).status_code == 401
        foreign = svc(issuer="omni-flows")
        assert client.post(url, json={"conversation_ids": [77]}, headers=foreign).status_code == 401
    bad = {"conversation_ids": [77], "after": "secrets:1"}
    assert client.post("/v1/runtime/privacy/export", json=bad, headers=svc()).status_code == 422
    session = db.scalar(select(AiSession))
    assert session is not None and session.state
