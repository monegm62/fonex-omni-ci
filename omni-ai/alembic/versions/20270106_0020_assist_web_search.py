"""Agent Assist web search cache and audit rows (Q2).

Revision ID: 20270106_0020
Revises: 20270105_0019
Create Date: 2026-12-23
"""

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

revision = "20270106_0020"
down_revision = "20270105_0019"
branch_labels = None
depends_on = None

S = "omni_ai"
JSONB = postgresql.JSONB(astext_type=sa.Text())


def _now(name: str) -> sa.Column:  # type: ignore[type-arg]
    return sa.Column(name, sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now())


def upgrade() -> None:
    op.create_table(
        "assist_web_searches",
        sa.Column("id", sa.BigInteger(), primary_key=True),
        sa.Column("account_id", sa.BigInteger(), nullable=False),
        sa.Column("conversation_id", sa.BigInteger(), nullable=False),
        sa.Column("last_customer_message_id", sa.BigInteger(), nullable=False),
        sa.Column("query_hash", sa.String(64), nullable=False),
        sa.Column("status", sa.String(20), nullable=False, server_default="pending"),
        sa.Column("requested_by", sa.BigInteger()),
        sa.Column("run_id", sa.BigInteger(), sa.ForeignKey(f"{S}.ai_runs.id", ondelete="SET NULL")),
        sa.Column("query_text", sa.Text(), nullable=False),
        sa.Column("answer", sa.Text()),
        sa.Column("sources", JSONB, nullable=False, server_default="[]"),
        sa.Column("contains_price", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column("reason", sa.String(40)),
        sa.Column("cost_microcents", sa.BigInteger(), nullable=False, server_default="0"),
        sa.Column("failed_attempts", sa.Integer(), nullable=False, server_default="0"),
        _now("created_at"),
        _now("updated_at"),
        schema=S,
    )
    op.create_index(
        "ux_assist_web_searches_key",
        "assist_web_searches",
        ["account_id", "conversation_id", "last_customer_message_id", "query_hash"],
        unique=True,
        schema=S,
    )
    op.create_index(
        "ix_assist_web_searches_account_created",
        "assist_web_searches",
        ["account_id", "created_at"],
        schema=S,
    )


def downgrade() -> None:
    op.drop_index("ix_assist_web_searches_account_created", "assist_web_searches", schema=S)
    op.drop_index("ux_assist_web_searches_key", "assist_web_searches", schema=S)
    op.drop_table("assist_web_searches", schema=S)
