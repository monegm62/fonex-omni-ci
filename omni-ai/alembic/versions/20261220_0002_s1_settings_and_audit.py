"""Phase 7 S1: llm_settings, sessions, ai_runs, ai_run_steps.

Revision ID: 20261220_0002
Revises: 20261214_0001
Create Date: 2026-12-20
"""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "20261220_0002"
down_revision = "20261214_0001"
branch_labels = None
depends_on = None

S = "omni_ai"


def upgrade() -> None:
    op.create_table(
        "llm_settings",
        sa.Column("id", sa.BigInteger(), primary_key=True),
        sa.Column("account_id", sa.BigInteger(), nullable=False, unique=True),
        sa.Column("chat_provider", sa.String(40), nullable=False, server_default="fake"),
        sa.Column("chat_model", sa.String(120), nullable=False, server_default=""),
        sa.Column("chat_base_url", sa.String(500)),
        sa.Column("chat_api_key_enc", sa.Text()),
        sa.Column("embedding_provider", sa.String(40)),
        sa.Column("embedding_model", sa.String(120)),
        sa.Column("embedding_base_url", sa.String(500)),
        sa.Column("embedding_api_key_enc", sa.Text()),
        sa.Column("embedding_dims", sa.Integer(), nullable=False, server_default="1536"),
        sa.Column("per_conversation_cost_cap_cents", sa.Integer(), nullable=False, server_default="50"),
        sa.Column("monthly_cost_cap_cents", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        schema=S,
    )
    op.create_table(
        "sessions",
        sa.Column("id", sa.BigInteger(), primary_key=True),
        sa.Column("account_id", sa.BigInteger(), nullable=False),
        sa.Column("conversation_id", sa.BigInteger()),
        sa.Column("test_key", sa.String(80)),
        sa.Column("agent_id", sa.BigInteger()),
        sa.Column("state", postgresql.JSONB(), nullable=False, server_default="{}"),
        sa.Column("cost_cents_total", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        schema=S,
    )
    op.create_index("ix_sessions_account_conversation", "sessions", ["account_id", "conversation_id"], schema=S)
    op.create_table(
        "ai_runs",
        sa.Column("id", sa.BigInteger(), primary_key=True),
        sa.Column("account_id", sa.BigInteger(), nullable=False),
        sa.Column("session_id", sa.BigInteger(), sa.ForeignKey(f"{S}.sessions.id", ondelete="SET NULL")),
        sa.Column("agent_id", sa.BigInteger()),
        sa.Column("trigger", sa.String(20), nullable=False),
        sa.Column("status", sa.String(30), nullable=False, server_default="running"),
        sa.Column("input_tokens", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("output_tokens", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("cost_cents", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("error", sa.Text()),
        sa.Column("started_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("finished_at", sa.DateTime(timezone=True)),
        schema=S,
    )
    op.create_index("ix_ai_runs_account_started", "ai_runs", ["account_id", "started_at"], schema=S)
    op.create_index("ix_ai_runs_session", "ai_runs", ["session_id"], schema=S)
    op.create_table(
        "ai_run_steps",
        sa.Column("id", sa.BigInteger(), primary_key=True),
        sa.Column("run_id", sa.BigInteger(), sa.ForeignKey(f"{S}.ai_runs.id", ondelete="CASCADE"), nullable=False),
        sa.Column("ordinal", sa.Integer(), nullable=False),
        sa.Column("kind", sa.String(20), nullable=False),
        sa.Column("tool_name", sa.String(200)),
        sa.Column("arguments", postgresql.JSONB()),
        sa.Column("result_excerpt", sa.Text()),
        sa.Column("duration_ms", sa.Integer(), nullable=False, server_default="0"),
        schema=S,
    )
    op.create_index("ix_ai_run_steps_run", "ai_run_steps", ["run_id"], schema=S)


def downgrade() -> None:
    op.drop_table("ai_run_steps", schema=S)
    op.drop_table("ai_runs", schema=S)
    op.drop_table("sessions", schema=S)
    op.drop_table("llm_settings", schema=S)
