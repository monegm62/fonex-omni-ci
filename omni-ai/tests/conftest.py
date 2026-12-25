"""Shared fixtures: an in-memory SQLite database with an attached ``omni_ai`` schema.

With ``OMNI_AI_TEST_ENGINE_URL`` set, every test runs on that PostgreSQL database instead (its
``omni_ai`` schema is dropped first). CI runs the suite both ways: SQLite accepts queries that
PostgreSQL, the only database in production, rejects.
"""

import base64
import os
from collections.abc import Iterator

import pytest
from channel_support import access, client, core, flow_runs, provider  # noqa: F401  (shared)
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from sqlalchemy import create_engine, event, text
from sqlalchemy.engine import Engine
from sqlalchemy.orm import Session, sessionmaker
from sqlalchemy.pool import StaticPool

from app import audit, models  # noqa: F401  (registers the tables on Base.metadata)
from app.db import Base
from app.runtime import approval_tasks

# Production settings need omni-flows' own service secret (S7 review): a random one per run.
os.environ.setdefault("OMNI_FLOWS_SERVICE_TOKEN_SECRET", base64.b64encode(os.urandom(33)).decode())

# The suite uses local addresses and plain child processes for custom tools.
os.environ.setdefault("OMNI_AI_DEV_UNSAFE", "true")

# Production settings need omni-flows' address.
os.environ.setdefault("OMNI_FLOWS_URL", "http://omni-flows:8002")

# Production settings need a context-token key (S5 owner decision A). A fresh one per test
# session, never a fixed key in the repository.
os.environ.setdefault(
    "OMNI_AI_CONTEXT_KEY",
    base64.b64encode(
        Ed25519PrivateKey.generate().private_bytes(
            serialization.Encoding.Raw,
            serialization.PrivateFormat.Raw,
            serialization.NoEncryption(),
        )
    ).decode(),
)


POSTGRES_URL = os.environ.get("OMNI_AI_TEST_ENGINE_URL")


@pytest.fixture(autouse=True)
def _no_approval_push(monkeypatch: pytest.MonkeyPatch) -> None:
    """A decided approval queues a task for omni-flows; no test has a Redis to queue it on."""
    monkeypatch.setattr(approval_tasks, "enqueue", lambda *_a: None)


@pytest.fixture(autouse=True)
def audit_rows(monkeypatch: pytest.MonkeyPatch) -> list[dict[str, object]]:
    """The audit rows a test's changes would send to omni-core."""
    rows: list[dict[str, object]] = []
    monkeypatch.setattr(audit, "deliver", rows.append)
    return rows


@pytest.fixture(autouse=True)
def _flow_runs_answer(request: pytest.FixtureRequest) -> None:
    """A held call of a flow is decided only after omni-flows says its run waits."""
    request.getfixturevalue("flow_runs")


@pytest.fixture(scope="session")
def postgres() -> Iterator[Engine]:
    eng = create_engine(POSTGRES_URL or "")
    with eng.begin() as conn:
        conn.execute(text("DROP SCHEMA IF EXISTS omni_ai CASCADE"))
        conn.execute(text("CREATE SCHEMA omni_ai"))
        conn.execute(text("CREATE EXTENSION IF NOT EXISTS vector"))
    Base.metadata.create_all(eng)
    yield eng
    eng.dispose()


@pytest.fixture()
def engine(request: pytest.FixtureRequest) -> Iterator[Engine]:
    if POSTGRES_URL:
        eng = request.getfixturevalue("postgres")
        tables = ", ".join(str(table) for table in Base.metadata.sorted_tables)
        with eng.begin() as conn:
            conn.execute(text(f"TRUNCATE {tables} RESTART IDENTITY CASCADE"))
        yield eng
        return
    eng = create_engine(
        "sqlite://", poolclass=StaticPool, connect_args={"check_same_thread": False}
    )

    @event.listens_for(eng, "connect")
    def _attach(dbapi_conn, _record):  # type: ignore[no-untyped-def]
        dbapi_conn.execute("ATTACH DATABASE ':memory:' AS omni_ai")

    Base.metadata.create_all(eng)
    yield eng
    eng.dispose()


@pytest.fixture()
def db(engine: Engine) -> Iterator[Session]:
    session = sessionmaker(bind=engine, expire_on_commit=False)()
    yield session
    session.close()


@pytest.fixture(autouse=True)
def _forget_learned_catalogs() -> Iterator[None]:
    """Every test gets a fresh database, so nothing learned from an earlier one may stay."""
    from app.kb.catalog import forget

    forget()
    yield
    forget()
