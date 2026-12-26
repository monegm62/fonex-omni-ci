"""The Admins hear when a workspace's monthly AI limit is nearly spent, and when it is (review
finding B25): one notice at 80 percent and one at 100, in omni-core's alert bell."""

import contextlib
from typing import Any

from celery.signals import worker_ready
from sqlalchemy import case, func, select
from sqlalchemy.orm import Session

from app import audit, company_state
from app.celery_app import celery_app
from app.db import _session_factory
from app.models import LlmSettings, MonthCost, OwnerCostLimit
from app.runtime.costs import MICROCENTS_PER_CENT, month_of, recount, utc_now

LEVELS = ((100, "ai.cost_limit.reached"), (80, "ai.cost_limit.warning"))


def tell(db: Session) -> int:
    """Sends the notices that are due; how many. Every notice goes out once a month; a raised
    limit starts again."""
    own, owner = LlmSettings.monthly_cost_cap_cents, OwnerCostLimit.monthly_cost_cap_cents
    # The smaller of the two that are set, as ``provider.monthly_cap_cents``.
    cap = case(
        (func.coalesce(owner, 0) <= 0, own),
        (func.coalesce(own, 0) <= 0, owner),
        (own < owner, own),
        else_=owner,
    )
    query = (
        select(MonthCost, cap)
        .outerjoin(LlmSettings, LlmSettings.account_id == MonthCost.account_id)
        .outerjoin(OwnerCostLimit, OwnerCostLimit.account_id == MonthCost.account_id)
        .where(MonthCost.month == month_of(utc_now()), cap > 0)
    )
    told = 0
    for month, cents in db.execute(query).all():
        spent = month.cost_microcents * 100 // (int(cents) * MICROCENTS_PER_CENT)
        level, action = next((found for found in LEVELS if spent >= found[0]), (0, ""))
        if level == month.told_percent:
            continue
        if level > month.told_percent:
            if not company_state.company_active(month.account_id):
                continue  # told when the company is active again
            audit.on_commit(db, audit.entry(month.account_id, None, action))
            told += 1
        month.told_percent = level
        db.commit()
    return told


@celery_app.task(name="omni_ai.cost_alerts")  # type: ignore[untyped-decorator]
def cost_alerts() -> int:
    db = _session_factory()()
    try:
        return tell(db)
    finally:
        db.close()


@celery_app.task(name="omni_ai.month_costs_recount")  # type: ignore[untyped-decorator]
def month_costs_recount() -> int:
    """Once a day and when a worker starts, one company after the other."""
    db = _session_factory()()
    try:
        accounts = db.scalars(select(LlmSettings.account_id).order_by(LlmSettings.account_id)).all()
        for account_id in accounts:
            recount(db, account_id)
        return len(accounts)
    finally:
        db.close()


@worker_ready.connect  # type: ignore[untyped-decorator]
def _count_at_start(**_kwargs: Any) -> None:
    # After an update the total starts empty. Queued again by a second worker, it does no harm.
    with contextlib.suppress(Exception):  # the daily one follows
        month_costs_recount.apply_async(expires=600, retry=False)
