"""AI Agent conversation scoring and simulations.

Revision ID: 20270113_0027
Revises: 20270112_0026
Create Date: 2026-12-25
"""

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

revision = "20270113_0027"
down_revision = "20270112_0026"
branch_labels = None
depends_on = None

SCHEMA = "omni_ai"
INDEXES = (
    ("ix_conversation_evaluations_rubric", ["account_id", "rubric_version", "id"]),
    ("ix_conversation_evaluations_sample", ["account_id", "rubric_version", "sample_day"]),
)


def _id() -> sa.Column:  # type: ignore[type-arg]
    return sa.Column("id", sa.BigInteger(), primary_key=True, autoincrement=True)


def _fk(name: str, table: str, *, nullable: bool = False, ondelete: str = "CASCADE") -> sa.Column:  # type: ignore[type-arg]
    return sa.Column(
        name,
        sa.BigInteger(),
        sa.ForeignKey(f"{SCHEMA}.{table}.id", ondelete=ondelete),
        nullable=nullable,
    )


def _now(name: str) -> sa.Column:  # type: ignore[type-arg]
    return sa.Column(name, sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now())


def upgrade() -> None:
    op.add_column("ai_run_steps", sa.Column("evidence", sa.Text()), schema=SCHEMA)
    for column in (
        sa.Column("ai_agent_id", sa.BigInteger()),
        sa.Column("resolution", sa.String(20)),
        sa.Column("sample_day", sa.Date()),
        sa.Column("critical_state", sa.String(10)),
    ):
        op.add_column("conversation_evaluations", column, schema=SCHEMA)
    op.create_table(
        "ai_quality_settings",
        sa.Column("account_id", sa.BigInteger(), primary_key=True, autoincrement=False),
        sa.Column("scoring_enabled", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column("sample_percent", sa.Integer(), nullable=False, server_default="5"),
        sa.Column("daily_max", sa.Integer(), nullable=False, server_default="50"),
        sa.Column("simulation_gate", sa.Boolean(), nullable=False, server_default=sa.false()),
        schema=SCHEMA,
    )
    op.create_table(
        "sim_scenarios",
        _id(),
        sa.Column("account_id", sa.BigInteger(), nullable=False),
        _fk("agent_id", "agents"),
        sa.Column("name", sa.String(255), nullable=False),
        sa.Column("language", sa.String(5), nullable=False),
        sa.Column("persona", sa.Text(), nullable=False, server_default=""),
        sa.Column("goal", sa.Text(), nullable=False),
        sa.Column("facts", sa.Text(), nullable=False, server_default=""),
        sa.Column("success_rules", postgresql.JSONB(), nullable=False),
        sa.Column("max_turns", sa.Integer(), nullable=False, server_default="6"),
        _now("created_at"),
        schema=SCHEMA,
    )
    op.create_index(
        "ux_sim_scenarios_agent_name",
        "sim_scenarios",
        ["agent_id", "name"],
        unique=True,
        schema=SCHEMA,
    )
    op.create_table(
        "sim_runs",
        _id(),
        sa.Column("account_id", sa.BigInteger(), nullable=False),
        _fk("agent_id", "agents"),
        _fk("scenario_id", "sim_scenarios", nullable=True, ondelete="SET NULL"),
        sa.Column("scenario", postgresql.JSONB(), nullable=False),
        sa.Column("version", sa.String(10), nullable=False),
        sa.Column("config_hash", sa.String(64)),
        sa.Column("status", sa.String(20), nullable=False, server_default="queued"),
        sa.Column("transcript", postgresql.JSONB(), nullable=False),
        sa.Column("results", postgresql.JSONB(), nullable=False),
        sa.Column("passed", sa.Boolean()),
        sa.Column("tokens", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("cost_microcents", sa.BigInteger(), nullable=False, server_default="0"),
        sa.Column("error", sa.Text()),
        sa.Column("created_by", sa.BigInteger()),
        _now("created_at"),
        sa.Column("started_at", sa.DateTime(timezone=True)),
        sa.Column("finished_at", sa.DateTime(timezone=True)),
        schema=SCHEMA,
    )
    for name, columns in (
        ("ix_sim_runs_agent", ["account_id", "agent_id", "id"]),
        ("ix_sim_runs_scenario", ["scenario_id", "id"]),
        ("ix_sim_runs_open", ["status", "id"]),
    ):
        op.create_index(name, "sim_runs", columns, schema=SCHEMA)
    # The evaluations table can be large: its indexes are built without blocking writes.
    with op.get_context().autocommit_block():
        op.execute("SET statement_timeout = 0")
        for name, columns in INDEXES:
            op.execute(f"DROP INDEX CONCURRENTLY IF EXISTS {SCHEMA}.{name}")
            op.create_index(
                name,
                "conversation_evaluations",
                columns,
                schema=SCHEMA,
                postgresql_concurrently=True,
            )
        # The daily clean-up finds the few steps that still hold tool results.
        op.execute(f"DROP INDEX CONCURRENTLY IF EXISTS {SCHEMA}.ix_ai_run_steps_evidence")
        op.create_index(
            "ix_ai_run_steps_evidence",
            "ai_run_steps",
            ["run_id"],
            schema=SCHEMA,
            postgresql_where=sa.text("evidence IS NOT NULL"),
            postgresql_concurrently=True,
        )


def downgrade() -> None:
    for name, _columns in INDEXES:
        op.drop_index(name, table_name="conversation_evaluations", schema=SCHEMA)
    for table in ("sim_runs", "sim_scenarios", "ai_quality_settings"):
        op.drop_table(table, schema=SCHEMA)
    for column in ("critical_state", "sample_day", "resolution", "ai_agent_id"):
        op.drop_column("conversation_evaluations", column, schema=SCHEMA)
    op.drop_index("ix_ai_run_steps_evidence", table_name="ai_run_steps", schema=SCHEMA)
    op.drop_column("ai_run_steps", "evidence", schema=SCHEMA)
