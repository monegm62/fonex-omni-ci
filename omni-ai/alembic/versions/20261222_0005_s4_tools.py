"""Phase 7 S4: MCP servers and their tools, agent tools (HITL / Terminal), approvals.

Revision ID: 20261222_0005
Revises: 20261221_0004
Create Date: 2026-12-22
"""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "20261222_0005"
down_revision = "20261221_0004"
branch_labels = None
depends_on = None

S = "omni_ai"


def upgrade() -> None:
    op.create_table(
        "mcp_connections",
        sa.Column("id", sa.BigInteger(), primary_key=True),
        sa.Column("account_id", sa.BigInteger(), nullable=False),
        sa.Column("name", sa.String(255), nullable=False),
        sa.Column("description", sa.String(1000), nullable=False, server_default=""),
        sa.Column("transport", sa.String(20), nullable=False),
        sa.Column("url", sa.String(2083)),
        sa.Column("command", sa.Text()),
        # [{"name", "value_enc"}]: names in order, each value in its own AES-GCM envelope.
        sa.Column("headers_enc", postgresql.JSONB(), nullable=False, server_default="[]"),
        sa.Column("sync_status", sa.String(20), nullable=False, server_default="requires_sync"),
        sa.Column("sync_error", sa.Text()),
        sa.Column("synced_at", sa.DateTime(timezone=True)),
        sa.Column("sync_started_at", sa.DateTime(timezone=True)),
        sa.Column("auto_sync", sa.Boolean(), nullable=False, server_default=sa.true()),
        sa.Column("next_sync_at", sa.DateTime(timezone=True)),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.CheckConstraint(
            "transport IN ('streamable_http', 'sse', 'stdio')", name="ck_mcp_connections_transport"
        ),
        sa.CheckConstraint(
            "sync_status IN ('requires_sync', 'syncing', 'synced', 'failed')",
            name="ck_mcp_connections_sync_status",
        ),
        schema=S,
    )
    op.create_index(
        "ux_mcp_connections_account_name", "mcp_connections", ["account_id", "name"], unique=True, schema=S
    )
    op.execute(
        f"CREATE INDEX ix_mcp_connections_due ON {S}.mcp_connections (next_sync_at) WHERE auto_sync"
    )
    op.create_table(
        "mcp_tools",
        sa.Column("id", sa.BigInteger(), primary_key=True),
        sa.Column(
            "connection_id", sa.BigInteger(), sa.ForeignKey(f"{S}.mcp_connections.id", ondelete="CASCADE"), nullable=False
        ),
        sa.Column("account_id", sa.BigInteger(), nullable=False),
        sa.Column("name", sa.String(255), nullable=False),
        sa.Column("description", sa.Text(), nullable=False, server_default=""),
        sa.Column("input_schema", postgresql.JSONB(), nullable=False, server_default="{}"),
        sa.Column("available", sa.Boolean(), nullable=False, server_default=sa.true()),
        schema=S,
    )
    op.create_index("ux_mcp_tools_connection_name", "mcp_tools", ["connection_id", "name"], unique=True, schema=S)
    op.create_table(
        "agent_tools",
        sa.Column("id", sa.BigInteger(), primary_key=True),
        sa.Column("agent_id", sa.BigInteger(), sa.ForeignKey(f"{S}.agents.id", ondelete="CASCADE"), nullable=False),
        sa.Column("tool_kind", sa.String(20), nullable=False),
        sa.Column("mcp_tool_id", sa.BigInteger(), sa.ForeignKey(f"{S}.mcp_tools.id", ondelete="CASCADE")),
        sa.Column("builtin_key", sa.String(40)),
        sa.Column("hitl", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column("terminal", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.CheckConstraint(
            "(tool_kind = 'mcp' AND mcp_tool_id IS NOT NULL AND builtin_key IS NULL)"
            " OR (tool_kind = 'builtin' AND builtin_key IS NOT NULL AND mcp_tool_id IS NULL)",
            name="ck_agent_tools_kind",
        ),
        sa.CheckConstraint("terminal OR NOT hitl", name="ck_agent_tools_hitl_terminal"),
        schema=S,
    )
    op.create_index(
        "ux_agent_tools_mcp",
        "agent_tools",
        ["agent_id", "mcp_tool_id"],
        unique=True,
        postgresql_where=sa.text("mcp_tool_id IS NOT NULL"),
        schema=S,
    )
    op.create_index(
        "ux_agent_tools_builtin",
        "agent_tools",
        ["agent_id", "builtin_key"],
        unique=True,
        postgresql_where=sa.text("builtin_key IS NOT NULL"),
        schema=S,
    )
    op.create_index("ix_agent_tools_mcp_tool", "agent_tools", ["mcp_tool_id"], schema=S)
    op.create_table(
        "approvals",
        sa.Column("id", sa.BigInteger(), primary_key=True),
        sa.Column("account_id", sa.BigInteger(), nullable=False),
        sa.Column("session_id", sa.BigInteger(), sa.ForeignKey(f"{S}.sessions.id", ondelete="CASCADE"), nullable=False),
        sa.Column("run_id", sa.BigInteger(), sa.ForeignKey(f"{S}.ai_runs.id", ondelete="SET NULL")),
        sa.Column("agent_id", sa.BigInteger()),
        sa.Column("tool_name", sa.String(200), nullable=False),
        sa.Column("mcp_tool_id", sa.BigInteger()),
        sa.Column("builtin_key", sa.String(40)),
        sa.Column("call_id", sa.String(200), nullable=False),
        sa.Column("arguments", postgresql.JSONB(), nullable=False, server_default="{}"),
        sa.Column("messages", postgresql.JSONB(), nullable=False, server_default="[]"),
        sa.Column("status", sa.String(20), nullable=False, server_default="pending"),
        sa.Column("outcome", postgresql.JSONB()),
        sa.Column("decided_by", sa.BigInteger()),
        sa.Column("decided_at", sa.DateTime(timezone=True)),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.CheckConstraint("status IN ('pending', 'approved', 'rejected', 'expired')", name="ck_approvals_status"),
        schema=S,
    )
    # One open approval per session: a second HITL pause cannot start while one waits.
    op.create_index(
        "ux_approvals_pending_session",
        "approvals",
        ["session_id"],
        unique=True,
        postgresql_where=sa.text("status = 'pending'"),
        schema=S,
    )
    op.create_index("ix_approvals_run", "approvals", ["run_id"], schema=S)


def downgrade() -> None:
    op.drop_table("approvals", schema=S)
    op.drop_table("agent_tools", schema=S)
    op.drop_table("mcp_tools", schema=S)
    op.drop_table("mcp_connections", schema=S)
