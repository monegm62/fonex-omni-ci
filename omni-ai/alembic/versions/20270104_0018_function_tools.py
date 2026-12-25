"""AI Agent tools of kind "function": a workspace Function of omni-flows.

``function_id`` points into omni-flows' schema, so it has no foreign key.

Revision ID: 20270104_0018
Revises: 20270103_0017
Create Date: 2027-01-04
"""

import sqlalchemy as sa

from alembic import op

revision = "20270104_0018"
down_revision = "20270103_0017"
branch_labels = None
depends_on = None

S = "omni_ai"

BEFORE = (
    "(tool_kind = 'mcp' AND mcp_tool_id IS NOT NULL AND builtin_key IS NULL"
    " AND custom_tool_id IS NULL)"
    " OR (tool_kind = 'builtin' AND builtin_key IS NOT NULL AND mcp_tool_id IS NULL"
    " AND custom_tool_id IS NULL)"
    " OR (tool_kind = 'custom' AND custom_tool_id IS NOT NULL AND mcp_tool_id IS NULL"
    " AND builtin_key IS NULL)"
)
AFTER = (
    "(tool_kind = 'mcp' AND mcp_tool_id IS NOT NULL AND builtin_key IS NULL"
    " AND custom_tool_id IS NULL AND function_id IS NULL)"
    " OR (tool_kind = 'builtin' AND builtin_key IS NOT NULL AND mcp_tool_id IS NULL"
    " AND custom_tool_id IS NULL AND function_id IS NULL)"
    " OR (tool_kind = 'custom' AND custom_tool_id IS NOT NULL AND mcp_tool_id IS NULL"
    " AND builtin_key IS NULL AND function_id IS NULL)"
    " OR (tool_kind = 'function' AND function_id IS NOT NULL AND mcp_tool_id IS NULL"
    " AND builtin_key IS NULL AND custom_tool_id IS NULL)"
)


def upgrade() -> None:
    for table in ("agent_tools", "approvals"):
        op.add_column(table, sa.Column("function_id", sa.BigInteger(), nullable=True), schema=S)
    op.drop_constraint("ck_agent_tools_kind", "agent_tools", schema=S, type_="check")
    op.create_check_constraint("ck_agent_tools_kind", "agent_tools", AFTER, schema=S)
    op.create_index(
        "ux_agent_tools_function",
        "agent_tools",
        ["agent_id", "function_id"],
        unique=True,
        schema=S,
        postgresql_where=sa.text("function_id IS NOT NULL"),
    )


def downgrade() -> None:
    op.drop_index("ux_agent_tools_function", table_name="agent_tools", schema=S)
    op.execute(f"DELETE FROM {S}.agent_tools WHERE tool_kind = 'function'")
    op.drop_constraint("ck_agent_tools_kind", "agent_tools", schema=S, type_="check")
    op.create_check_constraint("ck_agent_tools_kind", "agent_tools", BEFORE, schema=S)
    for table in ("agent_tools", "approvals"):
        op.drop_column(table, "function_id", schema=S)
