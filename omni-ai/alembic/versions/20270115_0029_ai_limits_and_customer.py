"""Tool parameters bound to the customer, one total of the AI cost for each month, a switch for the
nightly sales analysis, and the day on which the clean-up of personal data looks at a session.

It only adds, so the running version goes on working. Nothing is filled in here: a session that is
there already, or that an older version makes, falls due at once and the nightly clean-up gives it
its real day; the worker counts the month when it starts (``app.cost_alerts``); an empty switch is
On only where the analysis has read conversations before (``app.sales_extraction``).

Revision ID: 20270115_0029
Revises: 20270114_0028
Create Date: 2026-12-26
"""

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

revision = "20270115_0029"
down_revision = "20270114_0028"
branch_labels = None
depends_on = None

SCHEMA = "omni_ai"


def upgrade() -> None:
    op.create_table(
        "month_costs",
        sa.Column("account_id", sa.BigInteger(), primary_key=True, autoincrement=False),
        sa.Column("month", sa.Date(), primary_key=True),
        sa.Column("cost_microcents", sa.BigInteger(), nullable=False, server_default="0"),
        sa.Column("told_percent", sa.Integer(), nullable=False, server_default="0"),
        schema=SCHEMA,
    )
    op.add_column("agent_tools", sa.Column("customer_params", postgresql.JSONB()), schema=SCHEMA)
    op.add_column("llm_settings", sa.Column("sales_analysis", sa.Boolean()), schema=SCHEMA)
    op.add_column(
        "sessions",
        sa.Column(
            "private_until",
            sa.DateTime(timezone=True),
            server_default=sa.text("'2000-01-01 00:00:00+00'::timestamptz"),
        ),
        schema=SCHEMA,
    )


def downgrade() -> None:
    op.drop_column("sessions", "private_until", schema=SCHEMA)
    op.drop_column("llm_settings", "sales_analysis", schema=SCHEMA)
    op.drop_column("agent_tools", "customer_params", schema=SCHEMA)
    op.drop_table("month_costs", schema=SCHEMA)
