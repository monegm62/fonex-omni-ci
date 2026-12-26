"""The version migrations with data, on PostgreSQL (versions review 12): upgrade from 0011
with agents in place, then down and up again.

Runs only when ``OMNI_AI_TEST_DATABASE_URL`` is set (CI); it creates and drops a database of
its own, so the migrated one the other PostgreSQL tests use is never touched.
"""

import os
from collections.abc import Iterator
from pathlib import Path

import pytest
from alembic.config import Config
from sqlalchemy import create_engine, make_url, select, text
from sqlalchemy.engine import Engine
from sqlalchemy.orm import Session

from alembic import command
from app import agent_versions
from app.models import Agent, AgentSkill, AgentSource, AgentTool, AgentVersion

URL = os.getenv("OMNI_AI_TEST_DATABASE_URL", "")
pytestmark = pytest.mark.skipif(not URL, reason="needs OMNI_AI_TEST_DATABASE_URL (PostgreSQL)")
SCRATCH = "omni_ai_migration_data_test"
ROOT = Path(__file__).resolve().parents[1]
ADDRESS = "https://llm.example.com/v1"
SEED = f"""
INSERT INTO omni_ai.llm_settings (account_id, chat_provider, chat_model, chat_base_url)
    VALUES (1, 'openai_compatible', 'qwen', '{ADDRESS}');
INSERT INTO omni_ai.agents (id, account_id, name, soul, is_active)
    VALUES (1, 1, 'On', 'Sell shirts.', true), (2, 1, 'Off', 'Sell hats.', false);
INSERT INTO omni_ai.skills (id, account_id, name, instructions)
    VALUES (1, 1, 'Returns', 'Within 14 days.');
INSERT INTO omni_ai.custom_tools (id, account_id, name, source_code, entry_function, secrets_enc)
    VALUES (1, 1, 'stock', 'def run():\n    return 1\n', 'run',
            '[{{"name": "TOKEN", "value_enc": "sealed-secret-value"}}]');
INSERT INTO omni_ai.kb_sources (id, account_id, kind, name, structured, top_k)
    VALUES (1, 1, 'file', 'FAQ', false, 3);
INSERT INTO omni_ai.agent_skills (agent_id, skill_id) VALUES (1, 1);
INSERT INTO omni_ai.agent_tools (agent_id, tool_kind, custom_tool_id, hitl, terminal)
    VALUES (1, 'custom', 1, false, false);
INSERT INTO omni_ai.agent_sources (agent_id, kb_source_id) VALUES (1, 1);
"""


@pytest.fixture()
def scratch(monkeypatch: pytest.MonkeyPatch) -> Iterator[Engine]:
    admin = create_engine(URL, isolation_level="AUTOCOMMIT")
    url = make_url(URL).set(database=SCRATCH).render_as_string(hide_password=False)
    with admin.connect() as conn:
        conn.execute(text(f"DROP DATABASE IF EXISTS {SCRATCH}"))
        conn.execute(text(f"CREATE DATABASE {SCRATCH}"))
    monkeypatch.setenv("DATABASE_URL", url)
    engine = create_engine(url)
    yield engine
    engine.dispose()
    with admin.connect() as conn:
        conn.execute(text(f"DROP DATABASE {SCRATCH}"))
    admin.dispose()
    monkeypatch.undo()


def alembic_config() -> Config:
    config = Config(str(ROOT / "alembic.ini"))
    config.set_main_option("script_location", str(ROOT / "alembic"))
    return config


def check(engine: Engine) -> None:
    with Session(engine) as db:
        for agent in db.scalars(select(Agent).order_by(Agent.id)):
            version = db.get(AgentVersion, agent.published_version_id)
            assert version is not None
            assert version.result == ("migrated" if agent.is_active else "created")
            assert version.snapshot == agent_versions.snapshot(db, agent)
        skill = db.scalars(select(AgentSkill)).one()
        assert skill.frozen == {"name": "Returns", "instructions": "Within 14 days."}
        tool = db.scalars(select(AgentTool)).one()
        assert tool.definition is not None and "def run" in tool.definition["source_code"]
        assert db.scalars(select(AgentSource)).one().frozen["top_k"] == 3  # type: ignore[index]
        stored = str([v.snapshot for v in db.scalars(select(AgentVersion))])
        assert "sealed-secret-value" not in stored and ADDRESS not in stored
        indexed = set(
            db.scalars(text("SELECT indexname FROM pg_indexes WHERE schemaname = 'omni_ai'"))
        )
        assert {
            "ix_eval_runs_version",
            "ix_eval_runs_subject_agent",
            "ix_agent_notices_version",
            "ix_agent_notices_agent",
        } <= indexed


def test_the_version_migrations_keep_the_data(scratch: Engine) -> None:
    config = alembic_config()
    command.upgrade(config, "20261228_0011")
    with scratch.begin() as conn:
        for statement in filter(str.strip, SEED.split(";\n")):
            conn.exec_driver_sql(statement)
    command.upgrade(config, "head")
    check(scratch)
    command.downgrade(config, "20261231_0014")
    command.upgrade(config, "head")
    check(scratch)


def test_a_login_without_database_rights_can_read_the_migration_state() -> None:
    """A service login owns only its schema; the deploy health check runs ``alembic current``."""
    admin = create_engine(URL, isolation_level="AUTOCOMMIT")
    database = "omni_ai_schema_rights_test"
    login, password = "omni_ai_rights_test", "omni_ai_rights_test_pw"
    url = make_url(URL).set(database=database)
    with admin.connect() as conn:
        conn.execute(text(f"DROP DATABASE IF EXISTS {database} WITH (FORCE)"))
        conn.execute(text(f"DROP ROLE IF EXISTS {login}"))
        conn.execute(text(f"CREATE ROLE {login} LOGIN PASSWORD '{password}'"))
        conn.execute(text(f"CREATE DATABASE {database}"))
    try:
        owner = create_engine(url, isolation_level="AUTOCOMMIT")
        with owner.connect() as conn:
            conn.execute(text(f"CREATE SCHEMA omni_ai AUTHORIZATION {login}"))
        owner.dispose()
        as_service = url.set(username=login, password=password).render_as_string(False)
        with pytest.MonkeyPatch.context() as env:
            env.setenv("DATABASE_URL", as_service)
            command.current(alembic_config())
    finally:
        with admin.connect() as conn:
            conn.execute(text(f"DROP DATABASE IF EXISTS {database} WITH (FORCE)"))
            conn.execute(text(f"DROP ROLE IF EXISTS {login}"))
        admin.dispose()


def test_a_run_learns_its_conversation_and_a_lost_one_loses_its_words(
    scratch: Engine,
) -> None:
    """0028: more rows than one batch; costs stay."""
    config = alembic_config()
    command.upgrade(config, "20270113_0027")
    with scratch.begin() as conn:
        for statement in (
            "INSERT INTO omni_ai.sessions (id, account_id, conversation_id) VALUES (1, 1, 71)",
            "INSERT INTO omni_ai.ai_runs"
            " (id, account_id, session_id, trigger, status, question, cost_microcents)"
            " VALUES (1, 1, 1, 'channel', 'replied', 'Mona', 5),"
            " (2, 1, NULL, 'assist', 'replied', 'Mona', 5),"
            " (3, 1, NULL, 'assist', 'failed', 'Mona', 5),"
            " (4, 1, NULL, 'extraction', 'replied', 'Mona', 5),"
            " (5, 1, NULL, 'test', 'replied', 'Mona', 5),"
            " (6001, 1, NULL, 'extraction', 'failed', 'Mona', 5)",
            "INSERT INTO omni_ai.ai_run_steps (run_id, ordinal, kind, arguments, result_excerpt)"
            " SELECT id, 1, 'llm', '{\"query\": \"Mona\"}', 'Mona' FROM omni_ai.ai_runs",
            "INSERT INTO omni_ai.assist_suggestions"
            " (account_id, conversation_id, mode, last_customer_message_id, status, run_id)"
            " VALUES (1, 72, 'on_demand', 1, 'ready', 2)",
            "INSERT INTO omni_ai.conversation_extractions"
            " (account_id, conversation_id, stamp, outcome, run_id)"
            " VALUES (1, 74, 's', 'written', 4)",
        ):
            conn.exec_driver_sql(statement)

    command.upgrade(config, "head")

    with scratch.connect() as conn:
        rows = conn.execute(
            text(
                "SELECT r.id, r.conversation_id, r.question, r.cost_microcents, s.arguments,"
                " s.result_excerpt FROM omni_ai.ai_runs r"
                " JOIN omni_ai.ai_run_steps s ON s.run_id = r.id ORDER BY r.id"
            )
        ).all()
        valid = conn.scalar(
            text(
                "SELECT indisvalid FROM pg_index"
                " WHERE indexrelid = 'omni_ai.ix_ai_runs_conversation'::regclass"
            )
        )
    assert [(r[0], r[1]) for r in rows] == [
        (1, 71),
        (2, 72),
        (3, None),
        (4, 74),
        (5, None),
        (6001, None),
    ]
    kept = {r[0]: (r[2], r[5]) for r in rows}
    assert kept[1] == kept[2] == kept[4] == kept[5] == ("Mona", "Mona")
    assert kept[3] == kept[6001] == (None, None)
    assert {r[3] for r in rows} == {5} and valid
    command.downgrade(config, "20270113_0027")


def test_the_old_version_goes_on_after_0030_and_a_cut_off_build_is_started_again(
    scratch: Engine,
) -> None:
    config = alembic_config()
    command.upgrade(config, "20270114_0028")
    with scratch.begin() as conn:
        conn.exec_driver_sql(
            "INSERT INTO omni_ai.sessions (account_id, conversation_id) VALUES (1, 71)"
        )
    command.upgrade(config, "20270116_0030")
    with scratch.begin() as conn:  # as if it had stopped after its first indexes
        conn.exec_driver_sql("DROP INDEX omni_ai.ix_approvals_outcome")
        conn.exec_driver_sql("UPDATE omni_ai.alembic_version SET version_num = '20270115_0029'")
        # What the version before writes: it does not know the new columns.
        conn.exec_driver_sql(
            "INSERT INTO omni_ai.sessions (account_id, conversation_id) VALUES (1, 72)"
        )
    command.upgrade(config, "20270116_0030")

    with scratch.connect() as conn:
        due = "SELECT count(*) FROM omni_ai.sessions WHERE private_until <= now()"
        assert conn.scalar(text(due)) == 2  # tonight's clean-up reads both
        built = "SELECT to_regclass('omni_ai.ix_approvals_outcome') IS NOT NULL"
        assert conn.scalar(text(built))
    command.downgrade(config, "20270114_0028")
