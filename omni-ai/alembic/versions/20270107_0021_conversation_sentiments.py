"""Customer sentiment analysis rows (Q3).

Revision ID: 20270107_0021
Revises: 20270106_0020
Create Date: 2026-12-23
"""

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

revision = "20270107_0021"
down_revision = "20270106_0020"
branch_labels = None
depends_on = None

S = "omni_ai"
JSONB = postgresql.JSONB(astext_type=sa.Text())


def _now(name: str) -> sa.Column:  # type: ignore[type-arg]
    return sa.Column(name, sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now())


def upgrade() -> None:
    op.create_table(
        "conversation_sentiments",
        sa.Column("id", sa.BigInteger(), primary_key=True),
        sa.Column("account_id", sa.BigInteger(), nullable=False),
        sa.Column("conversation_id", sa.BigInteger(), nullable=False),
        sa.Column("last_customer_message_id", sa.BigInteger(), nullable=False),
        sa.Column("status", sa.String(20), nullable=False, server_default="pending"),
        sa.Column("sentiment", sa.String(20)),
        sa.Column("evidence_message_ids", JSONB, nullable=False, server_default="[]"),
        sa.Column("run_id", sa.BigInteger(), sa.ForeignKey(f"{S}.ai_runs.id", ondelete="SET NULL")),
        sa.Column("reason", sa.String(40)),
        sa.Column("cost_microcents", sa.BigInteger(), nullable=False, server_default="0"),
        sa.Column("failed_attempts", sa.Integer(), nullable=False, server_default="0"),
        _now("created_at"),
        _now("updated_at"),
        schema=S,
    )
    op.create_index(
        "ux_conversation_sentiments_key",
        "conversation_sentiments",
        ["account_id", "conversation_id", "last_customer_message_id"],
        unique=True,
        schema=S,
    )
    op.create_index(
        "ix_conversation_sentiments_account_created",
        "conversation_sentiments",
        ["account_id", "created_at"],
        schema=S,
    )


def downgrade() -> None:
    op.drop_index(
        "ix_conversation_sentiments_account_created", "conversation_sentiments", schema=S
    )
    op.drop_index("ux_conversation_sentiments_key", "conversation_sentiments", schema=S)
    op.drop_table("conversation_sentiments", schema=S)
