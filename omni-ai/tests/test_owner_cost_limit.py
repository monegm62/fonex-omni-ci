"""The installation owner's monthly AI cost limit is an upper bound on the workspace's own."""

from sqlalchemy.orm import Session

from app.models import LlmSettings, OwnerCostLimit
from app.runtime.provider import monthly_cap_cents


def test_the_lower_of_the_two_caps_counts(db: Session) -> None:
    row = LlmSettings(account_id=7, monthly_cost_cap_cents=0)
    db.add(row)
    db.commit()
    assert monthly_cap_cents(db, row) == 0

    db.add(OwnerCostLimit(account_id=7, monthly_cost_cap_cents=500))
    db.commit()
    assert monthly_cap_cents(db, row) == 500

    row.monthly_cost_cap_cents = 200
    assert monthly_cap_cents(db, row) == 200
    row.monthly_cost_cap_cents = 900
    assert monthly_cap_cents(db, row) == 500
