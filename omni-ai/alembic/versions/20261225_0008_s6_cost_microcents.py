"""Phase 7 S6 review: run cost in micro-cents (1 cent = 1,000,000), summed exactly.

Whole cents per run rounded every sub-cent run up to a full cent, so a conversation of many
small runs reached its cap early. The cents already recorded carry over.

Revision ID: 20261225_0008
Revises: 20261224_0007
Create Date: 2026-12-25
"""

import sqlalchemy as sa
from alembic import op

revision = "20261225_0008"
down_revision = "20261224_0007"
branch_labels = None
depends_on = None

S = "omni_ai"


def upgrade() -> None:
    op.add_column(
        "ai_runs",
        sa.Column("cost_microcents", sa.BigInteger(), nullable=False, server_default="0"),
        schema=S,
    )
    op.add_column(
        "sessions",
        sa.Column("cost_microcents_total", sa.BigInteger(), nullable=False, server_default="0"),
        schema=S,
    )
    op.execute(f"UPDATE {S}.ai_runs SET cost_microcents = cost_cents * 1000000")
    op.execute(f"UPDATE {S}.sessions SET cost_microcents_total = cost_cents_total * 1000000")


def downgrade() -> None:
    op.drop_column("sessions", "cost_microcents_total", schema=S)
    op.drop_column("ai_runs", "cost_microcents", schema=S)
