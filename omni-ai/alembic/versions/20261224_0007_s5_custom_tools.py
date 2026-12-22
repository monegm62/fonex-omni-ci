"""Phase 7 S5: custom tools; agent tools and approvals can point at one.

Revision ID: 20261224_0007
Revises: 20261223_0006
Create Date: 2026-12-24
"""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "20261224_0007"
down_revision = "20261223_0006"
branch_labels = None
depends_on = None

S = "omni_ai"
KIND_S4 = (
    "(tool_kind = 'mcp' AND mcp_tool_id IS NOT NULL AND builtin_key IS NULL)"
    " OR (tool_kind = 'builtin' AND builtin_key IS NOT NULL AND mcp_tool_id IS NULL)"
)
KIND_S5 = (
    "(tool_kind = 'mcp' AND mcp_tool_id IS NOT NULL AND builtin_key IS NULL"
    " AND custom_tool_id IS NULL)"
    " OR (tool_kind = 'builtin' AND builtin_key IS NOT NULL AND mcp_tool_id IS NULL"
    " AND custom_tool_id IS NULL)"
    " OR (tool_kind = 'custom' AND custom_tool_id IS NOT NULL AND mcp_tool_id IS NULL"
    " AND builtin_key IS NULL)"
)


def upgrade() -> None:
    op.create_table(
        "custom_tools",
        sa.Column("id", sa.BigInteger(), primary_key=True),
        sa.Column("account_id", sa.BigInteger(), nullable=False),
        sa.Column("name", sa.String(64), nullable=False),
        sa.Column("description", sa.String(1000), nullable=False, server_default=""),
        sa.Column("language", sa.String(20), nullable=False, server_default="python"),
        sa.Column("source_code", sa.Text(), nullable=False),
        sa.Column("entry_function", sa.String(255), nullable=False),
        # [{"name", "type", "required", "default", "description"}] detected from the source.
        sa.Column("parameters", postgresql.JSONB(), nullable=False, server_default="[]"),
        # [{"name", "value_enc"}]: each value in its own AES-GCM envelope.
        sa.Column("secrets_enc", postgresql.JSONB(), nullable=False, server_default="[]"),
        sa.Column("env_prefix", sa.String(64), nullable=False, server_default="OMNI"),
        sa.Column("network_allow_list", postgresql.JSONB(), nullable=False, server_default="[]"),
        sa.Column("created_by", sa.BigInteger()),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.CheckConstraint("language IN ('python', 'javascript')", name="ck_custom_tools_language"),
        schema=S,
    )
    op.create_index(
        "ux_custom_tools_account_name", "custom_tools", ["account_id", "name"], unique=True, schema=S
    )
    op.add_column(
        "agent_tools",
        sa.Column(
            "custom_tool_id",
            sa.BigInteger(),
            sa.ForeignKey(f"{S}.custom_tools.id", ondelete="CASCADE"),
        ),
        schema=S,
    )
    op.drop_constraint("ck_agent_tools_kind", "agent_tools", type_="check", schema=S)
    op.create_check_constraint("ck_agent_tools_kind", "agent_tools", KIND_S5, schema=S)
    op.create_index(
        "ux_agent_tools_custom",
        "agent_tools",
        ["agent_id", "custom_tool_id"],
        unique=True,
        postgresql_where=sa.text("custom_tool_id IS NOT NULL"),
        schema=S,
    )
    op.create_index("ix_agent_tools_custom_tool", "agent_tools", ["custom_tool_id"], schema=S)
    op.add_column("approvals", sa.Column("custom_tool_id", sa.BigInteger()), schema=S)


def downgrade() -> None:
    op.drop_column("approvals", "custom_tool_id", schema=S)
    # Links to custom tools cannot satisfy the S4 rule: they go with the table.
    op.execute(f"DELETE FROM {S}.agent_tools WHERE tool_kind = 'custom'")
    op.drop_index("ix_agent_tools_custom_tool", table_name="agent_tools", schema=S)
    op.drop_index("ux_agent_tools_custom", table_name="agent_tools", schema=S)
    op.drop_constraint("ck_agent_tools_kind", "agent_tools", type_="check", schema=S)
    op.create_check_constraint("ck_agent_tools_kind", "agent_tools", KIND_S4, schema=S)
    op.drop_column("agent_tools", "custom_tool_id", schema=S)
    op.drop_table("custom_tools", schema=S)
