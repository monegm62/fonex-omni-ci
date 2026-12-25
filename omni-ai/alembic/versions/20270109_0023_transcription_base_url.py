"""Add cloud_base_url to transcription_settings (Phase 11 C2).

Revision ID: 20270109_0023
Revises: 20270108_0022
Create Date: 2026-12-24
"""

import sqlalchemy as sa

from alembic import op

revision = "20270109_0023"
down_revision = "20270108_0022"
branch_labels = None
depends_on = None

S = "omni_ai"


def upgrade() -> None:
    op.add_column(
        "transcription_settings",
        sa.Column("cloud_base_url", sa.String(500), nullable=True),
        schema=S,
    )


def downgrade() -> None:
    op.drop_column("transcription_settings", "cloud_base_url", schema=S)
