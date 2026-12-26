"""Approvals held in Trigger Agent runs: where the flow's answer is kept.

Revision ID: 20270103_0017
Revises: 20270102_0016
Create Date: 2027-01-03
"""

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

revision = "20270103_0017"
down_revision = "20270102_0016"
branch_labels = None
depends_on = None

S = "omni_ai"


def upgrade() -> None:
    op.add_column(
        "approvals",
        sa.Column("flow", postgresql.JSONB(astext_type=sa.Text()), nullable=True),
        schema=S,
    )


def downgrade() -> None:
    op.drop_column("approvals", "flow", schema=S)
