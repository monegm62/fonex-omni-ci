"""Agent Assist: automatic suggestions per agent and conversation (a row is On).

Revision ID: 20270105_0019
Revises: 20270104_0018
Create Date: 2027-01-05
"""

import sqlalchemy as sa

from alembic import op

revision = "20270105_0019"
down_revision = "20270104_0018"
branch_labels = None
depends_on = None

S = "omni_ai"


def upgrade() -> None:
    op.create_table(
        "assist_auto",
        sa.Column("account_id", sa.BigInteger(), primary_key=True, autoincrement=False),
        sa.Column("user_id", sa.BigInteger(), primary_key=True, autoincrement=False),
        sa.Column("conversation_id", sa.BigInteger(), primary_key=True, autoincrement=False),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()
        ),
        schema=S,
    )


def downgrade() -> None:
    op.drop_table("assist_auto", schema=S)
