"""Phase 7 S2: agents, skills, agent_skills, agent_team.

Revision ID: 20261221_0003
Revises: 20261220_0002
Create Date: 2026-12-21
"""

import sqlalchemy as sa
from alembic import op

revision = "20261221_0003"
down_revision = "20261220_0002"
branch_labels = None
depends_on = None

S = "omni_ai"


def _timestamps() -> list[sa.Column]:
    return [
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
    ]


def upgrade() -> None:
    op.create_table(
        "agents",
        sa.Column("id", sa.BigInteger(), primary_key=True),
        sa.Column("account_id", sa.BigInteger(), nullable=False),
        sa.Column("name", sa.String(255), nullable=False),
        sa.Column("description", sa.String(1000), nullable=False, server_default=""),
        sa.Column("soul", sa.Text(), nullable=False),
        sa.Column("is_active", sa.Boolean(), nullable=False, server_default=sa.true()),
        sa.Column("is_attachment_aware", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column("created_by", sa.BigInteger()),
        *_timestamps(),
        schema=S,
    )
    op.create_index("ix_agents_account_name", "agents", ["account_id", "name"], schema=S)
    op.create_table(
        "skills",
        sa.Column("id", sa.BigInteger(), primary_key=True),
        sa.Column("account_id", sa.BigInteger(), nullable=False),
        sa.Column("name", sa.String(255), nullable=False),
        sa.Column("description", sa.String(1000), nullable=False, server_default=""),
        sa.Column("instructions", sa.Text(), nullable=False),
        *_timestamps(),
        schema=S,
    )
    op.create_index("ix_skills_account_name", "skills", ["account_id", "name"], schema=S)
    op.create_table(
        "agent_skills",
        sa.Column("agent_id", sa.BigInteger(), sa.ForeignKey(f"{S}.agents.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("skill_id", sa.BigInteger(), sa.ForeignKey(f"{S}.skills.id", ondelete="CASCADE"), primary_key=True),
        schema=S,
    )
    op.create_index("ix_agent_skills_skill", "agent_skills", ["skill_id"], schema=S)
    op.create_table(
        "agent_team",
        sa.Column(
            "parent_agent_id", sa.BigInteger(), sa.ForeignKey(f"{S}.agents.id", ondelete="CASCADE"), primary_key=True
        ),
        sa.Column(
            "child_agent_id", sa.BigInteger(), sa.ForeignKey(f"{S}.agents.id", ondelete="CASCADE"), primary_key=True
        ),
        sa.CheckConstraint("parent_agent_id <> child_agent_id", name="ck_agent_team_no_self"),
        schema=S,
    )
    op.create_index("ix_agent_team_child", "agent_team", ["child_agent_id"], schema=S)
    # One Test Console session per (workspace, agent, key).
    op.create_index(
        "ux_sessions_test_key",
        "sessions",
        ["account_id", "agent_id", "test_key"],
        unique=True,
        schema=S,
        postgresql_where=sa.text("test_key IS NOT NULL"),
    )


def downgrade() -> None:
    op.drop_index("ux_sessions_test_key", table_name="sessions", schema=S)
    op.drop_table("agent_team", schema=S)
    op.drop_table("agent_skills", schema=S)
    op.drop_table("skills", schema=S)
    op.drop_table("agents", schema=S)
