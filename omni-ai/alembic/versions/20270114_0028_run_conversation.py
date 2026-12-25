"""Each AI run names its conversation, so that an erase finds what the customer said in it.

A run from before whose link is already lost can never be found again: its question and quoted
words are removed here, its costs stay. That part cannot be undone.

Revision ID: 20270114_0028
Revises: 20270113_0027
Create Date: 2026-12-25
"""

from sqlalchemy import text

from alembic import op

revision = "20270114_0028"
down_revision = "20270113_0027"
branch_labels = None
depends_on = None

BATCH = 5_000
LINKS = (
    ("sessions", "r.session_id = l.id"),
    ("assist_suggestions", "r.id = l.run_id"),
    ("assist_web_searches", "r.id = l.run_id"),
    ("conversation_sentiments", "r.id = l.run_id"),
    ("conversation_evaluations", "r.id = l.run_id"),
    ("conversation_extractions", "r.id = l.run_id"),
)
FILL = """
UPDATE omni_ai.ai_runs r SET conversation_id = l.conversation_id FROM omni_ai.{table} l
WHERE l.id > :low AND l.id <= :high AND {link} AND r.account_id = l.account_id
  AND r.conversation_id IS NULL AND l.conversation_id IS NOT NULL
"""
# The runs made for a conversation that can hold words and have no session.
LOST = """
r.id > :low AND r.id <= :high AND r.conversation_id IS NULL AND r.session_id IS NULL
AND r.trigger IN ('assist', 'assist_web_search', 'sentiment', 'extraction')
"""
FORGET = (
    f"""UPDATE omni_ai.ai_run_steps s SET arguments = NULL, result_excerpt = NULL, evidence = NULL
        FROM omni_ai.ai_runs r WHERE s.run_id = r.id AND {LOST}""",
    f"UPDATE omni_ai.ai_runs r SET question = NULL, error = NULL WHERE {LOST}",
)


def _in_batches(table: str, *statements: str) -> None:
    """Each batch commits by itself, so no row is locked for long."""
    bind = op.get_bind()
    top = bind.execute(text(f"SELECT coalesce(max(id), 0) FROM omni_ai.{table}")).scalar_one()
    for low in range(0, top, BATCH):
        for statement in statements:
            bind.execute(text(statement), {"low": low, "high": low + BATCH})


def upgrade() -> None:
    # A run that stopped half way can be started again.
    op.execute("ALTER TABLE omni_ai.ai_runs ADD COLUMN IF NOT EXISTS conversation_id bigint")
    with op.get_context().autocommit_block():
        op.execute("SET statement_timeout = 0")
        for table, link in LINKS:
            _in_batches(table, FILL.format(table=table, link=link))
        _in_batches("ai_runs", *FORGET)
        op.execute("DROP INDEX CONCURRENTLY IF EXISTS omni_ai.ix_ai_runs_conversation")
        op.create_index(
            "ix_ai_runs_conversation",
            "ai_runs",
            ["account_id", "conversation_id"],
            schema="omni_ai",
            postgresql_concurrently=True,
            postgresql_where=text("conversation_id IS NOT NULL"),
        )


def downgrade() -> None:
    op.drop_index("ix_ai_runs_conversation", table_name="ai_runs", schema="omni_ai")
    op.drop_column("ai_runs", "conversation_id", schema="omni_ai")
