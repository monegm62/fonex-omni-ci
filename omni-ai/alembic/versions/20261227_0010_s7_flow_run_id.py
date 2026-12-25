"""Phase 7 S7 review: a Trigger Agent run keeps the flow's run id and the answer it gave.

``ai_runs.flow_run_id`` is unique per workspace (NULLs are distinct), so a retried
``route-to-agent`` request finds the earlier run and its ``flow_answer``.

Revision ID: 20261227_0010
Revises: 20261226_0009
Create Date: 2026-12-27
"""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "20261227_0010"
down_revision = "20261226_0009"
branch_labels = None
depends_on = None

S = "omni_ai"


def upgrade() -> None:
    op.add_column("ai_runs", sa.Column("flow_run_id", sa.String(100)), schema=S)
    op.add_column(
        "ai_runs", sa.Column("flow_answer", postgresql.JSONB(astext_type=sa.Text())), schema=S
    )
    op.create_index(
        "ux_ai_runs_account_flow_run",
        "ai_runs",
        ["account_id", "flow_run_id"],
        unique=True,
        schema=S,
    )


def downgrade() -> None:
    op.drop_index("ux_ai_runs_account_flow_run", table_name="ai_runs", schema=S)
    op.drop_column("ai_runs", "flow_answer", schema=S)
    op.drop_column("ai_runs", "flow_run_id", schema=S)
