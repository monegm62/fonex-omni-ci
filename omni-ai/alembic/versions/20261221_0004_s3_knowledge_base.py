"""Phase 7 S3: Knowledge Base sources, rows, chunks, agent_sources, tasks.

Full-text search uses generated ``tsvector`` columns over the normalised ``search_text``;
vectors use pgvector (HNSW, cosine) and stay empty until embeddings are configured.

Revision ID: 20261221_0004
Revises: 20261221_0003
Create Date: 2026-12-21
"""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "20261221_0004"
down_revision = "20261221_0003"
branch_labels = None
depends_on = None

S = "omni_ai"
DIMS = 1536


def _ts() -> list[sa.Column]:
    return [
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
    ]


def upgrade() -> None:
    op.execute("CREATE EXTENSION IF NOT EXISTS vector")
    # (source, tsvector) in one GIN: a search reads only its own source's postings, so its
    # cost does not grow with other workspaces' data.
    op.execute("CREATE EXTENSION IF NOT EXISTS btree_gin")
    op.create_table(
        "kb_sources",
        sa.Column("id", sa.BigInteger(), primary_key=True),
        sa.Column("account_id", sa.BigInteger(), nullable=False),
        sa.Column("kind", sa.String(20), nullable=False),
        sa.Column("name", sa.String(255), nullable=False),
        sa.Column("description", sa.String(1000), nullable=False, server_default=""),
        sa.Column("structured", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column("column_config", postgresql.JSONB()),
        sa.Column("columns", postgresql.JSONB()),
        sa.Column("top_k", sa.Integer(), nullable=False, server_default="5"),
        sa.Column("options", postgresql.JSONB(), nullable=False, server_default="{}"),
        sa.Column("credentials_enc", sa.Text()),
        sa.Column("file_name", sa.String(255)),
        sa.Column("file_size", sa.Integer()),
        sa.Column("sync_status", sa.String(20), nullable=False, server_default="pending"),
        sa.Column("sync_error", sa.Text()),
        sa.Column("synced_at", sa.DateTime(timezone=True)),
        sa.Column("sync_started_at", sa.DateTime(timezone=True)),
        sa.Column("next_sync_at", sa.DateTime(timezone=True)),
        sa.Column("periodic_sync", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column("agent_desktop", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column("item_count", sa.Integer(), nullable=False, server_default="0"),
        *_ts(),
        sa.CheckConstraint("kind IN ('file', 'shopify', 'magento')", name="ck_kb_sources_kind"),
        sa.CheckConstraint("top_k BETWEEN 1 AND 10", name="ck_kb_sources_top_k"),
        schema=S,
    )
    op.create_index("ix_kb_sources_account_name", "kb_sources", ["account_id", "name"], schema=S)
    op.execute(
        f"CREATE INDEX ix_kb_sources_due ON {S}.kb_sources (next_sync_at) WHERE periodic_sync"
    )
    for table, source_index, extra in (
        ("kb_rows", "ix_kb_rows_source", [sa.Column("row_key", sa.String(255), nullable=False), sa.Column("cols", postgresql.JSONB(), nullable=False)]),
        ("kb_chunks", "ix_kb_chunks_source", [sa.Column("ordinal", sa.Integer(), nullable=False), sa.Column("text", sa.Text(), nullable=False)]),
    ):
        op.create_table(
            table,
            sa.Column("id", sa.BigInteger(), primary_key=True),
            sa.Column(
                "kb_source_id", sa.BigInteger(), sa.ForeignKey(f"{S}.kb_sources.id", ondelete="CASCADE"), nullable=False
            ),
            sa.Column("account_id", sa.BigInteger(), nullable=False),
            *extra,
            sa.Column("search_text", sa.Text(), nullable=False),
            schema=S,
        )
        op.execute(
            f"ALTER TABLE {S}.{table} ADD COLUMN search_tsv tsvector "
            "GENERATED ALWAYS AS (to_tsvector('simple', search_text)) STORED"
        )
        op.execute(f"ALTER TABLE {S}.{table} ADD COLUMN embedding vector({DIMS})")
        short = "rows" if table == "kb_rows" else "chunks"
        op.create_index(source_index, table, ["kb_source_id"], schema=S)
        op.execute(
            f"CREATE INDEX ix_kb_{short}_tsv ON {S}.{table} USING gin (kb_source_id, search_tsv)"
        )
        op.execute(
            f"CREATE INDEX ix_kb_{short}_embedding ON {S}.{table} "
            "USING hnsw (embedding vector_cosine_ops) WHERE embedding IS NOT NULL"
        )
    op.create_table(
        "agent_sources",
        sa.Column("agent_id", sa.BigInteger(), sa.ForeignKey(f"{S}.agents.id", ondelete="CASCADE"), primary_key=True),
        sa.Column(
            "kb_source_id", sa.BigInteger(), sa.ForeignKey(f"{S}.kb_sources.id", ondelete="CASCADE"), primary_key=True
        ),
        schema=S,
    )
    op.create_index("ix_agent_sources_source", "agent_sources", ["kb_source_id"], schema=S)
    op.create_table(
        "tasks",
        sa.Column("id", sa.BigInteger(), primary_key=True),
        sa.Column("account_id", sa.BigInteger(), nullable=False),
        sa.Column("kind", sa.String(20), nullable=False),
        sa.Column("target_id", sa.BigInteger()),
        sa.Column("status", sa.String(20), nullable=False, server_default="queued"),
        sa.Column("progress", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("error", sa.Text()),
        *_ts(),
        schema=S,
    )
    op.create_index("ix_tasks_account_created", "tasks", ["account_id", "created_at"], schema=S)


def downgrade() -> None:
    op.drop_table("tasks", schema=S)
    op.drop_table("agent_sources", schema=S)
    op.drop_table("kb_chunks", schema=S)
    op.drop_table("kb_rows", schema=S)
    op.drop_table("kb_sources", schema=S)
