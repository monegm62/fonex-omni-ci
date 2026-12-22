"""Agent Assist (Phase 7 add-on, wayfinder #26): suggestions and what agents did with them.

Revision ID: 20261230_0013
Revises: 20261229_0012
Create Date: 2026-12-30

Builds on the agent versions (``20261229_0012``) so Alembic keeps a single head.
"""

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

revision = "20261230_0013"
down_revision = "20261229_0012"
branch_labels = None
depends_on = None

S = "omni_ai"
JSONB = postgresql.JSONB(astext_type=sa.Text())


def _now(name: str) -> sa.Column:  # type: ignore[type-arg]
    return sa.Column(name, sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now())


def upgrade() -> None:
    op.create_table(
        "assist_suggestions",
        sa.Column("id", sa.BigInteger(), primary_key=True),
        sa.Column("account_id", sa.BigInteger(), nullable=False),
        sa.Column("conversation_id", sa.BigInteger(), nullable=False),
        sa.Column("mode", sa.String(20), nullable=False),
        sa.Column("last_customer_message_id", sa.BigInteger(), nullable=False),
        sa.Column("status", sa.String(20), nullable=False, server_default="pending"),
        sa.Column("requested_by", sa.BigInteger()),
        sa.Column("run_id", sa.BigInteger(), sa.ForeignKey(f"{S}.ai_runs.id", ondelete="SET NULL")),
        sa.Column("text", sa.Text()),
        sa.Column("vault", sa.Text()),
        sa.Column("sources", JSONB, nullable=False, server_default="[]"),
        sa.Column("grounded", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column("coverage", sa.String(10)),
        sa.Column("language", sa.String(20)),
        sa.Column("reason", sa.String(40)),
        sa.Column("cost_microcents", sa.BigInteger(), nullable=False, server_default="0"),
        _now("created_at"),
        _now("updated_at"),
        schema=S,
    )
    op.create_index(
        "ux_assist_suggestions_key",
        "assist_suggestions",
        ["account_id", "conversation_id", "mode", "last_customer_message_id"],
        unique=True,
        schema=S,
    )
    op.create_index(
        "ix_assist_suggestions_account_created",
        "assist_suggestions",
        ["account_id", "created_at"],
        schema=S,
    )

    op.create_table(
        "assist_events",
        sa.Column("id", sa.BigInteger(), primary_key=True),
        sa.Column("account_id", sa.BigInteger(), nullable=False),
        sa.Column(
            "suggestion_id",
            sa.BigInteger(),
            sa.ForeignKey(f"{S}.assist_suggestions.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("user_id", sa.BigInteger(), nullable=False),
        sa.Column("kind", sa.String(20), nullable=False),
        sa.Column("feedback", sa.String(10)),
        sa.Column("edit_distance", sa.Integer()),
        sa.Column("suggestion_words", sa.Integer()),
        sa.Column("sent_words", sa.Integer()),
        _now("created_at"),
        schema=S,
    )
    op.create_index("ix_assist_events_suggestion", "assist_events", ["suggestion_id"], schema=S)
    op.create_index(
        "ux_assist_events_once",
        "assist_events",
        ["suggestion_id", "user_id", "kind"],
        unique=True,
        schema=S,
        postgresql_where=sa.text("kind <> 'sent'"),
    )
    op.create_index(
        "ix_assist_events_account_created", "assist_events", ["account_id", "created_at"], schema=S
    )


def downgrade() -> None:
    op.drop_index("ix_assist_events_account_created", table_name="assist_events", schema=S)
    op.drop_index("ux_assist_events_once", table_name="assist_events", schema=S)
    op.drop_index("ix_assist_events_suggestion", table_name="assist_events", schema=S)
    op.drop_table("assist_events", schema=S)
    op.drop_index(
        "ix_assist_suggestions_account_created", table_name="assist_suggestions", schema=S
    )
    op.drop_index("ux_assist_suggestions_key", table_name="assist_suggestions", schema=S)
    op.drop_table("assist_suggestions", schema=S)
