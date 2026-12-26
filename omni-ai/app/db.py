"""SQLAlchemy engine and session for the omni_ai schema."""

import os
from collections.abc import Iterator
from functools import lru_cache
from threading import Lock
from typing import Any

from sqlalchemy import create_engine
from sqlalchemy.engine import Engine
from sqlalchemy.orm import DeclarativeBase, Session, sessionmaker

from app.config import get_settings

SCHEMA = "omni_ai"


class Base(DeclarativeBase):
    pass


# Database connections of all web processes together: nobody holds one while a model answers.
WEB_CONNECTIONS = 30


def pool_options(web_processes: int) -> dict[str, Any]:
    """One process keeps SQLAlchemy's own limit (15). Several share ``WEB_CONNECTIONS``, so more
    processes never take the connections of the other services."""
    if web_processes <= 1:
        return {}
    return {"pool_size": max(2, WEB_CONNECTIONS // web_processes), "max_overflow": 0}


@lru_cache(maxsize=1)
def get_engine() -> Engine:
    # uvicorn's own setting; the Celery workers have none.
    processes = os.environ.get("WEB_CONCURRENCY", "")
    options = pool_options(int(processes) if processes.isdigit() else 1)
    return create_engine(get_settings().database_url, pool_pre_ping=True, **options)


@lru_cache(maxsize=1)
def _made_once() -> sessionmaker[Session]:
    return sessionmaker(bind=get_engine(), expire_on_commit=False)


_making = Lock()


def _session_factory() -> sessionmaker[Session]:
    # ``lru_cache`` does not wait for a call that is still running: at the first requests of a busy
    # process every thread would make an engine, each with connections of its own.
    with _making:
        return _made_once()


def get_session() -> Iterator[Session]:
    session = _session_factory()()
    try:
        yield session
    finally:
        session.close()
