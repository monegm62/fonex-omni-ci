"""Phase 7 S6: AI Channels (channel_agents) and one session per channel conversation.

Revision ID: 20261223_0006
Revises: 20261222_0005
Create Date: 2026-12-23
"""

import sqlalchemy as sa
from alembic import op

revision = "20261223_0006"
down_revision = "20261222_0005"
branch_labels = None
depends_on = None

S = "omni_ai"


def upgrade() -> None:
    op.create_table(
        "channel_agents",
        sa.Column("id", sa.BigInteger(), primary_key=True),
        sa.Column("account_id", sa.BigInteger(), nullable=False),
        # omni-core's inbox id; the channel itself lives in omni-core.
        sa.Column("inbox_id", sa.BigInteger(), nullable=False),
        sa.Column(
            "agent_id",
            sa.BigInteger(),
            sa.ForeignKey(f"{S}.agents.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("routing_percentage", sa.Integer(), nullable=False, server_default="100"),
        sa.Column("is_active", sa.Boolean(), nullable=False, server_default=sa.true()),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()
        ),
        sa.Column(
            "updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()
        ),
        sa.CheckConstraint(
            "routing_percentage BETWEEN 1 AND 100", name="ck_channel_agents_routing_percentage"
        ),
        schema=S,
    )
    op.create_index(
        "ux_channel_agents_account_inbox",
        "channel_agents",
        ["account_id", "inbox_id"],
        unique=True,
        schema=S,
    )
    op.create_index("ix_channel_agents_agent", "channel_agents", ["agent_id"], schema=S)
    # No channel session existed before S6, so the unique index cannot meet duplicates.
    op.drop_index("ix_sessions_account_conversation", table_name="sessions", schema=S)
    op.create_index(
        "ux_sessions_account_conversation",
        "sessions",
        ["account_id", "conversation_id"],
        unique=True,
        schema=S,
        postgresql_where=sa.text("conversation_id IS NOT NULL"),
    )


def downgrade() -> None:
    op.drop_index("ux_sessions_account_conversation", table_name="sessions", schema=S)
    op.create_index(
        "ix_sessions_account_conversation", "sessions", ["account_id", "conversation_id"], schema=S
    )
    op.drop_table("channel_agents", schema=S)
