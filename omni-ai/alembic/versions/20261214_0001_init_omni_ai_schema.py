"""Initialize omni_ai schema baseline.

Revision ID: 20261214_0001
Revises:
Create Date: 2026-12-14
"""

from alembic import op

revision = "20261214_0001"
down_revision = None
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("CREATE SCHEMA IF NOT EXISTS omni_ai")


def downgrade() -> None:
    op.execute("DROP SCHEMA IF EXISTS omni_ai CASCADE")
