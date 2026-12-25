"""AI conversation evaluation rows (Phase 11 Q4).

Revision ID: 20270108_0022
Revises: 20270107_0021
Create Date: 2026-12-23
"""

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

revision = "20270108_0022"
down_revision = "20270107_0021"
branch_labels = None
depends_on = None

S = "omni_ai"
JSONB = postgresql.JSONB(astext_type=sa.Text())


def _now(name: str) -> sa.Column:  # type: ignore[type-arg]
    return sa.Column(name, sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now())


def upgrade() -> None:
    op.create_table(
        "conversation_evaluations",
        sa.Column("id", sa.BigInteger(), primary_key=True),
        sa.Column("account_id", sa.BigInteger(), nullable=False),
        sa.Column("conversation_id", sa.BigInteger(), nullable=False),
        sa.Column("display_id", sa.BigInteger()),
        sa.Column("agent_user_id", sa.BigInteger(), nullable=False),
        sa.Column("rubric_version", sa.String(20), nullable=False, server_default="v1"),
        sa.Column("model", sa.String(120)),
        sa.Column("status", sa.String(30), nullable=False, server_default="pending_review"),
        sa.Column("ai_score", sa.Float()),
        sa.Column("effective_score", sa.Float()),
        sa.Column("ai_criteria", JSONB, nullable=False, server_default="[]"),
        sa.Column("human_criteria", JSONB),
        sa.Column("critical_flags", JSONB, nullable=False, server_default="[]"),
        sa.Column("went_well", JSONB, nullable=False, server_default="[]"),
        sa.Column("to_improve", JSONB, nullable=False, server_default="[]"),
        sa.Column("evidence_quotes", JSONB, nullable=False, server_default="{}"),
        sa.Column("human_reviewed_at", sa.DateTime(timezone=True)),
        sa.Column("human_reviewed_by_user_id", sa.BigInteger()),
        sa.Column(
            "blind_calibration_review",
            sa.Boolean(),
            nullable=False,
            server_default=sa.false(),
        ),
        sa.Column("agreement_pct", sa.Float()),
        sa.Column("released_at", sa.DateTime(timezone=True)),
        sa.Column("released_by_user_id", sa.BigInteger()),
        sa.Column("dispute_status", sa.String(20)),
        sa.Column("dispute_comment", sa.Text()),
        sa.Column("disputed_at", sa.DateTime(timezone=True)),
        sa.Column("dispute_resolution_note", sa.Text()),
        sa.Column("dispute_resolved_by_user_id", sa.BigInteger()),
        sa.Column("run_id", sa.BigInteger(), sa.ForeignKey(f"{S}.ai_runs.id", ondelete="SET NULL")),
        sa.Column("cost_microcents", sa.BigInteger(), nullable=False, server_default="0"),
        _now("created_at"),
        _now("updated_at"),
        schema=S,
    )
    op.create_index(
        "ux_conversation_evaluations_key",
        "conversation_evaluations",
        ["account_id", "conversation_id", "agent_user_id", "rubric_version"],
        unique=True,
        schema=S,
    )
    op.create_index(
        "ix_conversation_evaluations_account_agent_status",
        "conversation_evaluations",
        ["account_id", "agent_user_id", "status"],
        schema=S,
    )
    op.create_index(
        "ix_conversation_evaluations_account_created",
        "conversation_evaluations",
        ["account_id", "created_at"],
        schema=S,
    )


def downgrade() -> None:
    op.drop_index(
        "ix_conversation_evaluations_account_created", "conversation_evaluations", schema=S
    )
    op.drop_index(
        "ix_conversation_evaluations_account_agent_status", "conversation_evaluations", schema=S
    )
    op.drop_index("ux_conversation_evaluations_key", "conversation_evaluations", schema=S)
    op.drop_table("conversation_evaluations", schema=S)
