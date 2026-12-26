"""The month's total grows with the runs, so a monthly cap never reads them again (B33)."""

import os
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import event, func, select
from sqlalchemy.engine import Engine
from sqlalchemy.orm import Session, sessionmaker

from app.models import AiRun, MonthCost
from app.runtime.costs import month_of, month_spent_microcents, recount


def _run(account_id: int = 1, cost: int = 0, started_at: datetime | None = None) -> AiRun:
    run = AiRun(account_id=account_id, trigger="channel", status="replied", cost_microcents=cost)
    if started_at is not None:
        run.started_at = started_at
    return run


def test_the_total_is_the_sum_of_the_months_runs(db: Session) -> None:
    last_month = datetime.now(UTC).replace(day=1) - timedelta(days=2)
    run = _run(cost=5)
    db.add_all([run, _run(cost=7), _run(cost=1000, started_at=last_month), _run(2, 90)])
    db.commit()
    assert (month_spent_microcents(db, 1), month_spent_microcents(db, 2)) == (12, 90)

    run.cost_microcents = 20  # a second model call of the same run
    db.commit()
    run.cost_microcents = 500
    db.rollback()
    assert month_spent_microcents(db, 1) == 27
    run.cost_microcents = 21  # after a rollback the old value is read again first
    db.commit()
    assert month_spent_microcents(db, 1) == 28 and month_spent_microcents(db, 3) == 0
    kept = db.get(MonthCost, (1, month_of(last_month)))
    assert kept is not None and kept.cost_microcents == 1000


def test_a_recount_finds_what_another_version_spent(db: Session) -> None:
    db.add_all([_run(cost=5), _run(2, 90)])
    db.commit()
    # Written past this version's own counting, as the old one does during an update.
    values = {"account_id": 1, "trigger": "channel", "status": "replied"}
    now = datetime.now(UTC)
    old = [{**values, "cost_microcents": 7, "started_at": now}]
    old.append({**values, "cost_microcents": 900, "started_at": now - timedelta(days=40)})
    db.execute(AiRun.__table__.insert(), old)  # type: ignore[attr-defined]
    db.commit()
    assert month_spent_microcents(db, 1) == 5
    recount(db, 1)
    recount(db, 3)  # nothing spent: nothing breaks
    assert (month_spent_microcents(db, 1), month_spent_microcents(db, 2)) == (12, 90)


def test_the_cap_check_reads_no_run(db: Session, engine: Engine) -> None:
    asked: list[str] = []
    event.listen(engine, "before_cursor_execute", lambda *a: asked.append(a[2]))
    month_spent_microcents(db, 1)
    assert len(asked) == 1 and "ai_runs" not in asked[0]


@pytest.mark.skipif(not os.getenv("OMNI_AI_TEST_ENGINE_URL"), reason="needs PostgreSQL")
def test_runs_at_the_same_moment_all_count(db: Session, engine: Engine) -> None:
    new = sessionmaker(bind=engine, expire_on_commit=False)

    def one(number: int) -> None:
        with new() as own:
            run = _run(number % 2 + 1)
            own.add(run)
            own.commit()
            for cost in (3, 10):
                run.cost_microcents = cost
                own.commit()

    with ThreadPoolExecutor(8) as pool:
        list(pool.map(one, range(200)))
    summed = select(func.sum(AiRun.cost_microcents)).where(AiRun.account_id == 1)
    assert month_spent_microcents(db, 1) == db.scalar(summed) == 1000
