"""What a run costs, and which models see images (Phase 7 S6 guardrails).

Prices are the providers' list prices in US cents per million tokens. Anthropic's come from
its published price table (2026-11); a model this table does not know is priced at the
``DEFAULT_PRICING`` rate (the dearest common rate), so an unknown model reaches a cost cap
early rather than late. The fake provider is free.
"""

import math
from dataclasses import dataclass
from datetime import UTC, date, datetime

from sqlalchemy import event, func, inspect, select, update
from sqlalchemy.dialects import postgresql, sqlite
from sqlalchemy.orm import Session

from app.models import AiRun, MonthCost

MICROCENTS_PER_CENT = 1_000_000


@dataclass(frozen=True)
class Pricing:
    """Cents per million tokens, which is exactly micro-cents per token."""

    input_cents_per_mtok: int
    output_cents_per_mtok: int

    def cost_microcents(self, input_tokens: int, output_tokens: int) -> int:
        """Exact: runs and caps are summed in micro-cents, never rounded per run."""
        return input_tokens * self.input_cents_per_mtok + output_tokens * self.output_cents_per_mtok


def to_cents(microcents: int) -> int:
    """Whole cents for display, rounded up once."""
    return math.ceil(microcents / MICROCENTS_PER_CENT) if microcents > 0 else 0


FREE = Pricing(0, 0)
DEFAULT_PRICING = Pricing(1000, 5000)
# Longest prefix first wins.
_PRICES: tuple[tuple[str, Pricing], ...] = (
    ("claude-fable-5-2", Pricing(800, 4000)),
    ("claude-mythos-5-2", Pricing(800, 4000)),
    ("claude-fable", Pricing(1000, 5000)),
    ("claude-mythos", Pricing(1000, 5000)),
    ("claude-opus-5-5", Pricing(400, 2000)),
    ("claude-opus-5-6", Pricing(400, 2000)),
    ("claude-opus", Pricing(500, 2500)),
    ("claude-sonnet-5", Pricing(200, 1000)),
    ("claude-sonnet", Pricing(300, 1500)),
    ("claude-haiku-5-5", Pricing(10, 50)),
    ("claude-haiku", Pricing(100, 500)),
    # The OpenAI models that cost more than the default.
    ("gpt-4o", DEFAULT_PRICING),
    ("gpt-4.", DEFAULT_PRICING),
    ("gpt-4", Pricing(3000, 6000)),
    ("o1", Pricing(1500, 6000)),
)
# Model names (OpenAI, or the deployment name on Azure) that accept image input.
_OPENAI_VISION = ("gpt-4o", "gpt-4.1", "gpt-4-turbo", "gpt-5", "o1", "o3", "o4")


def pricing_for(provider: str, model: str) -> Pricing:
    if provider == "fake":
        return FREE
    name = model.strip().lower()
    for prefix, pricing in _PRICES:
        if name.startswith(prefix):
            return pricing
    return DEFAULT_PRICING


def supports_vision(provider: str, model: str) -> bool:
    """Image input is sent only to models known to read it; an OpenAI-compatible local model
    is assumed not to."""
    name = model.strip().lower()
    if provider in ("fake", "anthropic"):
        return provider == "fake" or name.startswith("claude")
    if provider in ("openai", "azure_openai"):
        return name.startswith(_OPENAI_VISION)
    return False


# --- a workspace's month ------------------------------------------------------------------------


def utc_now() -> datetime:
    return datetime.now(UTC)


def month_of(moment: datetime) -> date:
    """The first day of ``moment``'s month in UTC."""
    if moment.tzinfo is not None:
        moment = moment.astimezone(UTC)
    return moment.date().replace(day=1)


@event.listens_for(Session, "after_flush")
def _add_to_month(session: Session, _context: object) -> None:
    """Every change of a run's cost is added to its month in the same transaction, so the total
    is the sum of the runs without ever reading them."""
    added: dict[tuple[int, date], int] = {}
    for run in (*session.new, *session.dirty):
        if not isinstance(run, AiRun):
            continue
        change = inspect(run).attrs.cost_microcents.history
        if not change.added:
            continue
        before = next(iter(change.deleted or ()), None) or 0
        month = month_of(run.started_at or utc_now())
        key = (run.account_id, month)
        added[key] = added.get(key, 0) + int(change.added[0] or 0) - before
    for (account_id, month), change_ in sorted(added.items()):  # one order: no deadlock
        if change_:
            _add(session, account_id, month, change_)


def _add(session: Session, account_id: int, month: date, microcents: int) -> None:
    connection = session.connection()
    insert = sqlite.insert if connection.dialect.name == "sqlite" else postgresql.insert
    row = insert(MonthCost).values(account_id=account_id, month=month, cost_microcents=microcents)
    connection.execute(
        row.on_conflict_do_update(
            index_elements=[MonthCost.account_id, MonthCost.month],
            set_={"cost_microcents": MonthCost.cost_microcents + row.excluded.cost_microcents},
        )
    )


def month_spent_microcents(db: Session, account_id: int) -> int:
    """What the workspace's runs cost since the first of this month."""
    spent = db.scalar(
        select(MonthCost.cost_microcents).where(
            MonthCost.account_id == account_id, MonthCost.month == month_of(utc_now())
        )
    )
    return int(spent or 0)


def recount(db: Session, account_id: int) -> None:
    """The month's total from the runs themselves, for what another version of the service spent
    (before or during an update, or after going back). Exact beside running replies: a run changes
    its cost and the total in one transaction, which waits for the lock taken here."""
    month = month_of(utc_now())
    _add(db, account_id, month, 0)  # the row, and its lock
    spent = db.scalar(
        select(func.coalesce(func.sum(AiRun.cost_microcents), 0)).where(
            AiRun.account_id == account_id,
            AiRun.started_at >= datetime(month.year, month.month, 1, tzinfo=UTC),
        )
    )
    db.execute(
        update(MonthCost)
        .where(MonthCost.account_id == account_id, MonthCost.month == month)
        .values(cost_microcents=int(spent or 0))
        .execution_options(synchronize_session=False)
    )
    db.commit()
