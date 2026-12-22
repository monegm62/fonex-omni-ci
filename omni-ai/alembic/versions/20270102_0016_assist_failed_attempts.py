"""Agent Assist: how often a suggestion was paid for and failed (a draft is tried twice at most).

Revision ID: 20270102_0016
Revises: 20270101_0015
Create Date: 2027-01-02
"""

import sqlalchemy as sa

from alembic import op

revision = "20270102_0016"
down_revision = "20270101_0015"
branch_labels = None
depends_on = None

S = "omni_ai"


def upgrade() -> None:
    op.add_column(
        "assist_suggestions",
        sa.Column("failed_attempts", sa.Integer(), nullable=False, server_default="0"),
        schema=S,
    )


def downgrade() -> None:
    op.drop_column("assist_suggestions", "failed_attempts", schema=S)
