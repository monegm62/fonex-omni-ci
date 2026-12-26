"""The indexes with which the daily clean-up of personal data finds its rows.

Apart from the columns, so a build that was cut off is simply started again. They are small: each
holds only the rows that still have something to clear.

Revision ID: 20270116_0030
Revises: 20270115_0029
Create Date: 2026-12-26
"""

import sqlalchemy as sa

from alembic import op

revision = "20270116_0030"
down_revision = "20270115_0029"
branch_labels = None
depends_on = None

SCHEMA = "omni_ai"
INDEXES = (
    ("ix_sessions_private_until", "sessions", "private_until", "private_until"),
    ("ix_ai_runs_flow_answer", "ai_runs", "started_at", "flow_answer"),
    ("ix_ai_runs_question", "ai_runs", "started_at", "question"),
    ("ix_approvals_outcome", "approvals", "decided_at", "outcome"),
    ("ix_assist_suggestions_vault", "assist_suggestions", "id", "vault"),
)


def upgrade() -> None:
    with op.get_context().autocommit_block():
        for name, table, column, holds in INDEXES:
            op.create_index(
                name,
                table,
                [column],
                schema=SCHEMA,
                postgresql_where=sa.text(f"{holds} IS NOT NULL"),
                postgresql_concurrently=True,
                if_not_exists=True,
            )


def downgrade() -> None:
    for name, table, _column, _holds in INDEXES:
        op.drop_index(name, table_name=table, schema=SCHEMA)
