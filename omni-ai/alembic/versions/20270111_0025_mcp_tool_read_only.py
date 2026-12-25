"""MCP tools keep the server's read-only hint: it decides whether approval starts On.

Tools synced before this have no hint recorded, so they count as "may change something"
until their server is synced again. Tools already attached to AI Agents are not touched.

Revision ID: 20270111_0025
Revises: 20270110_0024
Create Date: 2026-12-25
"""

import sqlalchemy as sa

from alembic import op

revision = "20270111_0025"
down_revision = "20270110_0024"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "mcp_tools",
        sa.Column("read_only", sa.Boolean(), nullable=False, server_default=sa.false()),
        schema="omni_ai",
    )


def downgrade() -> None:
    op.drop_column("mcp_tools", "read_only", schema="omni_ai")
