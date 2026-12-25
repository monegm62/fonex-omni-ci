"""The installation owner's upper bound on each workspace's monthly AI cost (Phase 11 S2).

Revision ID: 20270112_0026
Revises: 20270111_0025
Create Date: 2026-12-25
"""

import sqlalchemy as sa

from alembic import op

revision = "20270112_0026"
down_revision = "20270111_0025"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "owner_cost_limits",
        sa.Column("account_id", sa.BigInteger(), primary_key=True, autoincrement=False),
        sa.Column("monthly_cost_cap_cents", sa.Integer(), nullable=False, server_default="0"),
        schema="omni_ai",
    )


def downgrade() -> None:
    op.drop_table("owner_cost_limits", schema="omni_ai")
