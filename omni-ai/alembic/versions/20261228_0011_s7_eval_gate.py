"""Phase 7 S7 review (wayfinder #25): eval case severity, the configuration an eval run tested,
and the audit of AI Agents being enabled.

Revision ID: 20261228_0011
Revises: 20261227_0010
Create Date: 2026-12-28
"""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "20261228_0011"
down_revision = "20261227_0010"
branch_labels = None
depends_on = None

S = "omni_ai"


def upgrade() -> None:
    op.add_column(
        "eval_cases",
        sa.Column("severity", sa.String(20), nullable=False, server_default="quality"),
        schema=S,
    )
    # Existing red-team cases are critical (red-team, leaks, actions outside permissions).
    op.execute(f"UPDATE {S}.eval_cases SET severity = 'critical' WHERE kind = 'red_team'")
    op.add_column("eval_runs", sa.Column("config_hash", sa.String(64)), schema=S)
    op.create_table(
        "agent_activations",
        sa.Column("id", sa.BigInteger(), primary_key=True),
        sa.Column("account_id", sa.BigInteger(), nullable=False),
        sa.Column(
            "agent_id",
            sa.BigInteger(),
            sa.ForeignKey(f"{S}.agents.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("user_id", sa.BigInteger(), nullable=False),
        sa.Column(
            "eval_run_id",
            sa.BigInteger(),
            sa.ForeignKey(f"{S}.eval_runs.id", ondelete="SET NULL"),
        ),
        sa.Column("config_hash", sa.String(64), nullable=False),
        sa.Column("result", sa.String(30), nullable=False),
        sa.Column(
            "failed_cases",
            postgresql.JSONB(astext_type=sa.Text()),
            nullable=False,
            server_default="[]",
        ),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()
        ),
        schema=S,
    )
    op.create_index(
        "ix_agent_activations_agent_created",
        "agent_activations",
        ["agent_id", "created_at"],
        schema=S,
    )


def downgrade() -> None:
    op.drop_table("agent_activations", schema=S)
    op.drop_column("eval_runs", "config_hash", schema=S)
    op.drop_column("eval_cases", "severity", schema=S)
