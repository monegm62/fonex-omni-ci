"""Phase 7 voice add-on: a workspace's transcription engine and the transcriptions done.

Revision ID: 20261231_0014
Revises: 20261230_0013
Create Date: 2026-12-31
"""

import sqlalchemy as sa
from alembic import op

revision = "20261231_0014"
down_revision = "20261230_0013"
branch_labels = None
depends_on = None

S = "omni_ai"


def _now(name: str) -> sa.Column:  # type: ignore[type-arg]
    return sa.Column(name, sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now())


def upgrade() -> None:
    op.create_table(
        "transcription_settings",
        sa.Column("id", sa.BigInteger(), primary_key=True),
        sa.Column("account_id", sa.BigInteger(), nullable=False, unique=True),
        sa.Column("engine", sa.String(20), nullable=False, server_default="local"),
        sa.Column("cloud_model", sa.String(80), nullable=False, server_default="gpt-4o-transcribe"),
        sa.Column("cloud_api_key_enc", sa.Text()),
        sa.Column("max_note_seconds", sa.Integer(), nullable=False, server_default="300"),
        sa.Column("monthly_cloud_minutes_cap", sa.Integer(), nullable=False, server_default="300"),
        _now("updated_at"),
        schema=S,
    )
    op.create_table(
        "voice_transcriptions",
        sa.Column("id", sa.BigInteger(), primary_key=True),
        sa.Column("account_id", sa.BigInteger(), nullable=False),
        sa.Column("message_id", sa.BigInteger(), nullable=False),
        sa.Column("engine", sa.String(20)),
        sa.Column("fallback", sa.String(40)),
        sa.Column("outcome", sa.String(20), nullable=False),
        sa.Column("reason", sa.String(40)),
        sa.Column("task_id", sa.String(64)),
        sa.Column("result_enc", sa.Text()),
        sa.Column("seconds", sa.Integer(), nullable=False, server_default="0"),
        _now("created_at"),
        sa.UniqueConstraint("account_id", "message_id", name="uq_voice_transcriptions_message"),
        schema=S,
    )
    op.create_index(
        "ix_voice_transcriptions_account_created",
        "voice_transcriptions",
        ["account_id", "created_at"],
        schema=S,
    )


def downgrade() -> None:
    op.drop_table("voice_transcriptions", schema=S)
    op.drop_table("transcription_settings", schema=S)
