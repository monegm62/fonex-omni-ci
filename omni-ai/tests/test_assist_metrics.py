"""Agent Assist metrics: what agents did with a suggestion (shown, inserted, sent, feedback)."""

from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.assist.metrics import word_edit_distance
from app.models import AssistEvent, AssistSuggestion

HEADERS = {"Authorization": "Bearer browser", "X-Omni-Workspace-Id": "1"}


def _suggestion(
    db: Session,
    account_id: int = 1,
    text: str = "Yes, within 14 days.",
    requested_by: int | None = 42,  # the test actor
    message_id: int = 11,
) -> int:
    row = AssistSuggestion(
        account_id=account_id,
        requested_by=requested_by,
        conversation_id=77,
        mode="first_reply",
        last_customer_message_id=message_id,
        status="ready",
        text=text,
    )
    db.add(row)
    db.commit()
    return row.id


def _post(client: TestClient, suggestion_id: int, body: dict[str, Any]) -> int:
    return client.post(
        f"/v1/assist/suggestions/{suggestion_id}/events", headers=HEADERS, json=body
    ).status_code


def test_word_edit_distance_counts_word_insertions_deletions_and_changes() -> None:
    assert word_edit_distance("Yes, within 14 days.", "Yes, within 14 days.") == 0
    assert word_edit_distance("Yes, within 14 days.", "Yes,  within\n14 days.") == 0
    assert word_edit_distance("Yes, within 14 days.", "Yes, within 30 days.") == 1
    assert word_edit_distance("Yes, within 14 days.", "Hello! Yes, within 14 days.") == 1
    assert word_edit_distance("a b c", "") == 3
    assert word_edit_distance("kitten sitting on", "sitting on kitten") == 2


def test_shown_inserted_and_feedback_are_stored_per_agent(client: TestClient, db: Session) -> None:
    sid = _suggestion(db)

    assert _post(client, sid, {"type": "shown"}) == 204
    assert _post(client, sid, {"type": "inserted"}) == 204
    assert _post(client, sid, {"type": "feedback", "value": "down"}) == 204

    events = db.scalars(select(AssistEvent).order_by(AssistEvent.id)).all()
    assert [(e.kind, e.feedback, e.user_id, e.account_id) for e in events] == [
        ("shown", None, 42, 1),
        ("inserted", None, 42, 1),
        ("feedback", "down", 42, 1),
    ]


def test_two_tabs_record_each_event_once_and_the_latest_feedback_wins(
    client: TestClient, db: Session
) -> None:
    sid = _suggestion(db)

    for _tab in range(2):
        assert _post(client, sid, {"type": "shown"}) == 204
        assert _post(client, sid, {"type": "inserted"}) == 204
    assert _post(client, sid, {"type": "feedback", "value": "up"}) == 204
    assert _post(client, sid, {"type": "feedback", "value": "down"}) == 204

    db.expire_all()
    events = db.scalars(select(AssistEvent).order_by(AssistEvent.id)).all()
    assert [(e.kind, e.feedback) for e in events] == [
        ("shown", None),
        ("inserted", None),
        ("feedback", "down"),
    ]


def test_a_second_click_on_the_same_thumb_clears_the_feedback(
    client: TestClient, db: Session
) -> None:
    sid = _suggestion(db)

    assert _post(client, sid, {"type": "feedback", "value": "up"}) == 204
    assert _post(client, sid, {"type": "feedback", "value": None}) == 204

    db.expire_all()
    events = db.scalars(select(AssistEvent)).all()
    assert [(e.kind, e.feedback) for e in events] == [("feedback", None)]


def test_only_the_agent_the_suggestion_was_written_for_records_events(
    client: TestClient, db: Session
) -> None:
    someone_else = _suggestion(db, requested_by=43)
    nobody = _suggestion(db, requested_by=None, message_id=12)

    for sid in (someone_else, nobody):
        assert _post(client, sid, {"type": "shown"}) == 404
        assert _post(client, sid, {"type": "feedback", "value": "up"}) == 404
    assert db.scalars(select(AssistEvent)).all() == []


def test_sent_stores_the_edit_size_but_never_the_sent_text(client: TestClient, db: Session) -> None:
    sid = _suggestion(db)

    assert _post(client, sid, {"type": "sent", "text": "Hello! Yes, within 30 days."}) == 204

    event = db.scalar(select(AssistEvent))
    assert event is not None
    assert (event.edit_distance, event.suggestion_words, event.sent_words) == (2, 4, 5)
    assert "30 days" not in str({c.name: getattr(event, c.name) for c in event.__table__.c})


def test_invalid_events_are_refused(client: TestClient, db: Session) -> None:
    sid = _suggestion(db)

    assert _post(client, sid, {"type": "sent"}) == 422
    assert _post(client, sid, {"type": "feedback"}) == 422
    assert _post(client, sid, {"type": "feedback", "value": "meh"}) == 422
    assert _post(client, sid, {"type": "clicked"}) == 422


def test_a_suggestion_of_another_workspace_is_404(client: TestClient, db: Session) -> None:
    other = _suggestion(db, account_id=2)

    assert _post(client, other, {"type": "shown"}) == 404
    assert _post(client, 999, {"type": "shown"}) == 404


def test_the_agent_assist_migration_is_the_single_head_and_reversible(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    import subprocess
    import sys
    from pathlib import Path

    from test_channel_runtime import _offline_sql

    root = Path(__file__).resolve().parents[1]
    heads = (
        subprocess.run(
            [sys.executable, "-m", "alembic", "heads"],
            cwd=root,
            capture_output=True,
            text=True,
            check=True,
        )
        .stdout.strip()
        .splitlines()
    )
    # Agent Assist builds on the agent versions (20261229_0012); later ones build on it: one head.
    assert len(heads) == 1 and heads[0].endswith("(head)")
    up = _offline_sql(monkeypatch, "20261229_0012:20261230_0013")
    down = _offline_sql(monkeypatch, "20261230_0013:20261229_0012", down=True)
    assert "CREATE TABLE omni_ai.assist_suggestions" in up
    assert "CREATE UNIQUE INDEX ux_assist_suggestions_key" in up
    assert "REFERENCES omni_ai.assist_suggestions (id) ON DELETE CASCADE" in up
    assert (
        "CREATE UNIQUE INDEX ux_assist_events_once ON omni_ai.assist_events "
        "(suggestion_id, user_id, kind) WHERE kind <> 'sent'"
    ) in up
    assert "DROP TABLE omni_ai.assist_events" in down
    assert "DROP TABLE omni_ai.assist_suggestions" in down


def test_two_tabs_that_both_miss_the_stored_event_still_keep_one_row(
    client: TestClient, db: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Both look before either has written: the unique index refuses the second insert."""
    from app.assist import metrics

    sid = _suggestion(db)
    assert _post(client, sid, {"type": "feedback", "value": "up"}) == 204
    real = metrics._existing
    looked: list[int] = []

    def miss_once(*args: Any) -> AssistEvent | None:
        looked.append(1)
        return None if len(looked) == 1 else real(*args)

    monkeypatch.setattr(metrics, "_existing", miss_once)

    assert _post(client, sid, {"type": "feedback", "value": "down"}) == 204

    db.expire_all()
    events = db.scalars(select(AssistEvent)).all()
    assert [(e.kind, e.feedback) for e in events] == [("feedback", "down")]
    assert len(looked) == 2
