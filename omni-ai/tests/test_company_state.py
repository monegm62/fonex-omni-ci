"""Nothing that costs money starts for a company that is not active."""

from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy.orm import Session

from app import company_state
from app.kb.sync import claim_due_sources
from app.mcp.sync import queue_due_syncs
from app.models import KbSource, McpConnection, TranscriptionSettings
from app.voice.service import choose_engine


@pytest.fixture()
def suspended(monkeypatch: pytest.MonkeyPatch) -> None:
    """Company 7 is suspended, the others are not."""
    monkeypatch.setattr(company_state, "company_active", lambda account_id: account_id != 7)


def test_periodic_knowledge_and_mcp_syncs_skip_it(db: Session, suspended: None) -> None:
    now = datetime.now(UTC)
    due = now - timedelta(minutes=1)
    for account_id in (7, 8):
        db.add(
            KbSource(
                account_id=account_id,
                name="Site",
                kind="website",
                periodic_sync=True,
                next_sync_at=due,
            )
        )
        db.add(
            McpConnection(
                account_id=account_id,
                name="Tools",
                transport="streamable_http",
                url="https://mcp.example.test",
                auto_sync=True,
                next_sync_at=due,
            )
        )
    db.commit()

    assert [task.account_id for task in claim_due_sources(db, now)] == [8]
    assert len(queue_due_syncs(db, lambda _task_id: None, now)) == 1
    waiting = db.query(McpConnection).filter(McpConnection.account_id == 7).one()
    assert waiting.sync_status != "syncing"


def test_the_owners_cost_limit_stops_cloud_transcription() -> None:
    row = TranscriptionSettings(account_id=8, engine="openai", cloud_api_key_enc="x")
    row.monthly_cloud_minutes_cap = 0
    choice = choose_engine(
        row,
        mask_on=False,
        mask_cards=False,
        seconds=5,
        cloud_seconds_used=0,
        local_available=True,
        owner_cap_reached=True,
    )
    assert (choice.engine, choice.fallback) == ("local", "cloud_cap")


def test_the_state_is_asked_once_and_an_unreachable_core_keeps_the_last_answer() -> None:
    asked: list[int] = []
    answers: list[bool | None] = [False, None]

    def fetch(account_id: int) -> bool | None:
        asked.append(account_id)
        return answers.pop(0)

    clock = [0.0]
    state = company_state.CompanyState(fetch, now=lambda: clock[0])
    assert state.active(7) is False
    assert state.active(7) is False
    assert asked == [7]
    clock[0] = 60.0
    assert state.active(7) is False
    assert asked == [7, 7]
