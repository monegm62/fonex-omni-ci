"""Catalog enrichment: the per-workspace switch and the facts kept per product.

Revision ID: 20270110_0024
Revises: 20270109_0023
Create Date: 2026-12-25
"""

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

revision = "20270110_0024"
down_revision = "20270109_0023"
branch_labels = None
depends_on = None

S = "omni_ai"


def upgrade() -> None:
    op.add_column(
        "llm_settings",
        sa.Column("catalog_enrichment", sa.Boolean(), nullable=False, server_default=sa.false()),
        schema=S,
    )
    op.create_table(
        "kb_item_facts",
        sa.Column("id", sa.BigInteger(), primary_key=True, autoincrement=True),
        sa.Column(
            "kb_source_id",
            sa.BigInteger(),
            sa.ForeignKey(f"{S}.kb_sources.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("account_id", sa.BigInteger(), nullable=False),
        sa.Column("item_hash", sa.String(64), nullable=False),
        sa.Column("facts", postgresql.JSONB(), nullable=False),
        sa.Column("model", sa.String(120), nullable=False, server_default=""),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()
        ),
        schema=S,
    )
    op.create_index(
        "ux_kb_item_facts_source_hash",
        "kb_item_facts",
        ["kb_source_id", "item_hash"],
        unique=True,
        schema=S,
    )


def downgrade() -> None:
    op.drop_index("ux_kb_item_facts_source_hash", table_name="kb_item_facts", schema=S)
    op.drop_table("kb_item_facts", schema=S)
    op.drop_column("llm_settings", "catalog_enrichment", schema=S)
