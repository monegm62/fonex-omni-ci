"""One notice when 80 percent of a monthly AI limit is spent and one when all of it is (B25)."""

from typing import Any

import pytest
from sqlalchemy.orm import Session

from app import company_state, cost_alerts
from app.celery_app import celery_app
from app.models import AiRun, LlmSettings, OwnerCostLimit

CENT = 1_000_000


@pytest.fixture(autouse=True)
def active(monkeypatch: pytest.MonkeyPatch) -> set[int]:
    """The suspended companies."""
    suspended: set[int] = set()
    monkeypatch.setattr(company_state, "company_active", lambda account: account not in suspended)
    return suspended


def spend(db: Session, account_id: int, cents: int) -> None:
    db.add(AiRun(account_id=account_id, trigger="channel", cost_microcents=cents * CENT))
    db.commit()


def told(rows: list[dict[str, Any]]) -> list[tuple[int, str]]:
    found = [(row["account_id"], row["action"].rsplit(".", 1)[1]) for row in rows]
    rows.clear()
    return found


def test_each_step_is_told_once_and_a_raised_limit_starts_again(
    db: Session, audit_rows: list[dict[str, Any]]
) -> None:
    row = LlmSettings(account_id=1, monthly_cost_cap_cents=100)
    db.add(row)
    spend(db, 1, 79)
    assert cost_alerts.tell(db) == 0
    spend(db, 1, 1)
    assert cost_alerts.tell(db) == 1 and cost_alerts.tell(db) == 0
    assert audit_rows[0]["actor_user_id"] is None
    assert told(audit_rows) == [(1, "warning")]
    spend(db, 1, 30)
    cost_alerts.tell(db)
    cost_alerts.tell(db)
    assert told(audit_rows) == [(1, "reached")]
    row.monthly_cost_cap_cents = 200
    db.commit()
    cost_alerts.tell(db)
    spend(db, 1, 60)
    cost_alerts.tell(db)
    assert told(audit_rows) == [(1, "warning")]


def test_the_smaller_limit_counts_and_no_limit_tells_nothing(
    db: Session, active: set[int], audit_rows: list[dict[str, Any]]
) -> None:
    db.add_all(
        [
            LlmSettings(account_id=1, monthly_cost_cap_cents=0),
            LlmSettings(account_id=2, monthly_cost_cap_cents=0),
            OwnerCostLimit(account_id=2, monthly_cost_cap_cents=50),
            LlmSettings(account_id=3, monthly_cost_cap_cents=1000),
            OwnerCostLimit(account_id=3, monthly_cost_cap_cents=50),
            LlmSettings(account_id=4, monthly_cost_cap_cents=50),
        ]
    )
    active.add(4)
    for account in (1, 2, 3, 4):
        spend(db, account, 60)
    cost_alerts.tell(db)
    assert sorted(told(audit_rows)) == [(2, "reached"), (3, "reached")]
    active.clear()  # company 4 is reactivated
    cost_alerts.tell(db)
    assert told(audit_rows) == [(4, "reached")]


def test_it_runs_every_five_minutes() -> None:
    entry = celery_app.conf.beat_schedule["cost-alerts"]
    assert entry["task"] == "omni_ai.cost_alerts" and entry["schedule"] == 300.0
    assert "app.cost_alerts" in celery_app.conf.include
