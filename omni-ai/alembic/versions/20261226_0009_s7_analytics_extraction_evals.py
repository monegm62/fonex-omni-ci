"""Phase 7 S7: run facts for AI analytics, nightly Sales extraction marks, eval cases and runs.

Revision ID: 20261226_0009
Revises: 20261225_0008
Create Date: 2026-12-26
"""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "20261226_0009"
down_revision = "20261225_0008"
branch_labels = None
depends_on = None

S = "omni_ai"
JSONB = postgresql.JSONB(astext_type=sa.Text())


def _now(name: str) -> sa.Column:  # type: ignore[type-arg]
    return sa.Column(name, sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now())


def upgrade() -> None:
    op.add_column("ai_runs", sa.Column("inbox_id", sa.BigInteger()), schema=S)
    op.add_column("ai_runs", sa.Column("question", sa.Text()), schema=S)
    op.add_column("ai_runs", sa.Column("reason_code", sa.String(40)), schema=S)
    op.add_column("ai_runs", sa.Column("unanswered", sa.String(20)), schema=S)

    op.create_table(
        "conversation_extractions",
        sa.Column("id", sa.BigInteger(), primary_key=True),
        sa.Column("account_id", sa.BigInteger(), nullable=False),
        sa.Column("conversation_id", sa.BigInteger(), nullable=False),
        sa.Column("stamp", sa.String(40), nullable=False),
        sa.Column("outcome", sa.String(20), nullable=False),
        sa.Column("run_id", sa.BigInteger()),
        _now("extracted_at"),
        schema=S,
    )
    op.create_index(
        "ux_conversation_extractions_account_conversation",
        "conversation_extractions",
        ["account_id", "conversation_id"],
        unique=True,
        schema=S,
    )

    op.create_table(
        "eval_cases",
        sa.Column("id", sa.BigInteger(), primary_key=True),
        sa.Column("account_id", sa.BigInteger(), nullable=False),
        sa.Column(
            "agent_id",
            sa.BigInteger(),
            sa.ForeignKey(f"{S}.agents.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("name", sa.String(255), nullable=False),
        sa.Column("language", sa.String(20), nullable=False),
        sa.Column("kind", sa.String(20), nullable=False, server_default="scenario"),
        sa.Column("turns", JSONB, nullable=False, server_default="[]"),
        sa.Column("expect", JSONB, nullable=False, server_default="{}"),
        sa.Column("fake_script", JSONB),
        sa.Column("stub_results", JSONB),
        _now("created_at"),
        _now("updated_at"),
        schema=S,
    )
    op.create_index(
        "ux_eval_cases_agent_name", "eval_cases", ["agent_id", "name"], unique=True, schema=S
    )
    op.create_index("ix_eval_cases_account", "eval_cases", ["account_id"], schema=S)

    op.create_table(
        "eval_runs",
        sa.Column("id", sa.BigInteger(), primary_key=True),
        sa.Column("account_id", sa.BigInteger(), nullable=False),
        sa.Column(
            "agent_id",
            sa.BigInteger(),
            sa.ForeignKey(f"{S}.agents.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("mode", sa.String(20), nullable=False),
        sa.Column("status", sa.String(20), nullable=False, server_default="queued"),
        sa.Column("case_ids", JSONB, nullable=False, server_default="[]"),
        sa.Column("total", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("passed", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("failed", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("results", JSONB, nullable=False, server_default="[]"),
        sa.Column("cost_microcents", sa.BigInteger(), nullable=False, server_default="0"),
        sa.Column("error", sa.Text()),
        sa.Column("created_by", sa.BigInteger()),
        _now("created_at"),
        sa.Column("finished_at", sa.DateTime(timezone=True)),
        schema=S,
    )
    op.create_index(
        "ix_eval_runs_agent_created", "eval_runs", ["agent_id", "created_at"], schema=S
    )


def downgrade() -> None:
    op.drop_table("eval_runs", schema=S)
    op.drop_table("eval_cases", schema=S)
    op.drop_table("conversation_extractions", schema=S)
    for column in ("unanswered", "reason_code", "question", "inbox_id"):
        op.drop_column("ai_runs", column, schema=S)
