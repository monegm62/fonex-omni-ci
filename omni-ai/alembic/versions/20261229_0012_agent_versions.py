"""Versioned AI Agents (owner decision 2026-12-19, wayfinder #25): a published version that
serves customers and at most one draft. Every existing AI Agent becomes its published v1 with
its configuration frozen in the snapshot.

Revision ID: 20261229_0012
Revises: 20261228_0011
Create Date: 2026-12-29
"""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "20261229_0012"
down_revision = "20261228_0011"
branch_labels = None
depends_on = None

S = "omni_ai"
JSONB = postgresql.JSONB(astext_type=sa.Text())

# v1 of every existing agent: the same snapshot shape as ``app.agent_versions.snapshot``.
MIGRATE_V1 = f"""
INSERT INTO {S}.agent_versions
    (account_id, agent_id, number, status, snapshot, result, failed_cases, created_by,
     created_at, published_by, published_at)
SELECT a.account_id, a.id, 1, 'published',
    jsonb_build_object(
        'soul', a.soul,
        'is_attachment_aware', a.is_attachment_aware,
        'skill_ids', COALESCE((SELECT jsonb_agg(s.skill_id ORDER BY s.skill_id)
            FROM {S}.agent_skills s WHERE s.agent_id = a.id), '[]'::jsonb),
        'sub_agent_ids', COALESCE((SELECT jsonb_agg(t.child_agent_id ORDER BY t.child_agent_id)
            FROM {S}.agent_team t WHERE t.parent_agent_id = a.id), '[]'::jsonb),
        'source_ids', COALESCE((SELECT jsonb_agg(x.kb_source_id ORDER BY x.kb_source_id)
            FROM {S}.agent_sources x WHERE x.agent_id = a.id), '[]'::jsonb),
        'tools', COALESCE((SELECT jsonb_agg(jsonb_build_object(
                'kind', l.tool_kind, 'mcp_tool_id', l.mcp_tool_id,
                'builtin_key', l.builtin_key, 'custom_tool_id', l.custom_tool_id,
                'hitl', l.hitl, 'terminal', l.terminal) ORDER BY l.id)
            FROM {S}.agent_tools l WHERE l.agent_id = a.id), '[]'::jsonb),
        'model', (SELECT jsonb_build_object('provider', m.chat_provider, 'model', m.chat_model)
            FROM {S}.llm_settings m WHERE m.account_id = a.account_id),
        'retrieval', COALESCE((SELECT jsonb_agg(jsonb_build_object(
                'source_id', k.id, 'top_k', k.top_k, 'structured', k.structured,
                'column_config', k.column_config) ORDER BY k.id)
            FROM {S}.agent_sources x JOIN {S}.kb_sources k ON k.id = x.kb_source_id
            WHERE x.agent_id = a.id), '[]'::jsonb)
    ),
    -- An agent that is off was never proven fit to serve: a rollback cannot put it live.
    CASE WHEN a.is_active THEN 'migrated' ELSE 'created' END, '[]'::jsonb, a.created_by, a.created_at, a.created_by, now()
FROM {S}.agents a
"""


def upgrade() -> None:
    op.add_column(
        "agents",
        sa.Column(
            "draft_of_id",
            sa.BigInteger(),
            sa.ForeignKey(f"{S}.agents.id", ondelete="CASCADE"),
        ),
        schema=S,
    )
    op.create_index("ix_omni_ai_agents_draft_of_id", "agents", ["draft_of_id"], schema=S)
    op.add_column("agents", sa.Column("published_version_id", sa.BigInteger()), schema=S)
    op.add_column(
        "agents",
        sa.Column("config_revision", sa.Integer(), nullable=False, server_default="0"),
        schema=S,
    )
    op.add_column("agents", sa.Column("chat_provider", sa.String(40)), schema=S)
    op.add_column("agents", sa.Column("chat_model", sa.String(120)), schema=S)
    op.execute(
        f"UPDATE {S}.agents a SET chat_provider = m.chat_provider, chat_model = m.chat_model "
        f"FROM {S}.llm_settings m WHERE m.account_id = a.account_id"
    )
    op.create_table(
        "agent_versions",
        sa.Column("id", sa.BigInteger(), primary_key=True),
        sa.Column("account_id", sa.BigInteger(), nullable=False),
        sa.Column(
            "agent_id",
            sa.BigInteger(),
            sa.ForeignKey(f"{S}.agents.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("number", sa.Integer(), nullable=False),
        sa.Column("status", sa.String(20), nullable=False),
        sa.Column("base_version_id", sa.BigInteger()),
        sa.Column("snapshot", JSONB),
        sa.Column("config_hash", sa.String(64)),
        sa.Column("eval_run_id", sa.BigInteger()),
        sa.Column("result", sa.String(30)),
        sa.Column("failed_cases", JSONB, nullable=False, server_default="[]"),
        sa.Column("acknowledged_by", sa.BigInteger()),
        sa.Column("acknowledged_at", sa.DateTime(timezone=True)),
        sa.Column("created_by", sa.BigInteger()),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()
        ),
        sa.Column("published_by", sa.BigInteger()),
        sa.Column("published_at", sa.DateTime(timezone=True)),
        sa.Column("restored_by", sa.BigInteger()),
        sa.Column("restored_at", sa.DateTime(timezone=True)),
        schema=S,
    )
    op.create_index(
        "ux_agent_versions_agent_number",
        "agent_versions",
        ["agent_id", "number"],
        unique=True,
        schema=S,
    )
    op.create_index(
        "ux_agent_versions_one_draft",
        "agent_versions",
        ["agent_id"],
        unique=True,
        schema=S,
        postgresql_where=sa.text("status = 'draft'"),
    )
    op.create_table(
        "agent_notices",
        sa.Column("id", sa.BigInteger(), primary_key=True),
        sa.Column("account_id", sa.BigInteger(), nullable=False),
        sa.Column(
            "agent_id",
            sa.BigInteger(),
            sa.ForeignKey(f"{S}.agents.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column(
            "version_id",
            sa.BigInteger(),
            sa.ForeignKey(f"{S}.agent_versions.id", ondelete="SET NULL"),
        ),
        sa.Column(
            "eval_run_id",
            sa.BigInteger(),
            sa.ForeignKey(f"{S}.eval_runs.id", ondelete="SET NULL"),
        ),
        sa.Column("reason_code", sa.String(40), nullable=False),
        sa.Column("failed_cases", JSONB, nullable=False, server_default="[]"),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()
        ),
        schema=S,
    )
    op.create_index(
        "ix_agent_notices_account_created",
        "agent_notices",
        ["account_id", "created_at"],
        schema=S,
    )
    op.add_column(
        "eval_runs",
        sa.Column(
            "subject_agent_id",
            sa.BigInteger(),
            sa.ForeignKey(f"{S}.agents.id", ondelete="SET NULL"),
        ),
        schema=S,
    )
    op.add_column(
        "eval_runs",
        sa.Column(
            "version_id",
            sa.BigInteger(),
            sa.ForeignKey(f"{S}.agent_versions.id", ondelete="SET NULL"),
        ),
        schema=S,
    )
    # Set on the runs of a draft only: the agent's ``config_revision`` they were queued at.
    op.add_column("eval_runs", sa.Column("config_revision", sa.Integer()), schema=S)
    op.add_column(
        "agent_activations",
        sa.Column(
            "version_id",
            sa.BigInteger(),
            sa.ForeignKey(f"{S}.agent_versions.id", ondelete="SET NULL"),
        ),
        schema=S,
    )
    op.execute(MIGRATE_V1)
    op.execute(
        f"UPDATE {S}.agents a SET published_version_id = v.id FROM {S}.agent_versions v "
        "WHERE v.agent_id = a.id AND v.number = 1"
    )


def downgrade() -> None:
    # Drafts are hidden agent rows: they go first (their links cascade).
    op.execute(f"DELETE FROM {S}.agents WHERE draft_of_id IS NOT NULL")
    op.drop_column("agent_activations", "version_id", schema=S)
    op.drop_column("eval_runs", "config_revision", schema=S)
    op.drop_column("eval_runs", "version_id", schema=S)
    op.drop_column("eval_runs", "subject_agent_id", schema=S)
    op.drop_table("agent_notices", schema=S)
    op.drop_table("agent_versions", schema=S)
    op.drop_column("agents", "chat_model", schema=S)
    op.drop_column("agents", "chat_provider", schema=S)
    op.drop_column("agents", "config_revision", schema=S)
    op.drop_column("agents", "published_version_id", schema=S)
    op.drop_index("ix_omni_ai_agents_draft_of_id", "agents", schema=S)
    op.drop_column("agents", "draft_of_id", schema=S)
