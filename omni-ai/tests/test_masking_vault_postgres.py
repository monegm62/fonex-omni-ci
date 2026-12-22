"""Two runs of one conversation number their new values under the session row lock; SQLite
has no such lock.

Runs only when ``OMNI_AI_TEST_DATABASE_URL`` points at a database migrated to head (CI does
``alembic upgrade head`` first); skipped elsewhere.
"""

import os
import threading

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from app.models import AiSession
from app.privacy import masking

URL = os.getenv("OMNI_AI_TEST_DATABASE_URL", "")
pytestmark = pytest.mark.skipif(not URL, reason="needs OMNI_AI_TEST_DATABASE_URL (PostgreSQL)")


def test_parallel_runs_never_give_one_number_to_two_values() -> None:
    engine = create_engine(URL)
    make = sessionmaker(bind=engine, expire_on_commit=False)
    key = b"k" * 32
    with make() as db:
        row = AiSession(account_id=900_001, conversation_id=1, state={})
        db.add(row)
        db.commit()
        row_id = row.id
    start = threading.Barrier(4)
    out: dict[str, str] = {}

    def run(number: str) -> None:
        with make() as db:
            session = db.get(AiSession, row_id)
            assert session is not None
            policy = masking.Policy(True, True)
            masker = masking.Masker(policy, masking.Vault(), session=session, key=key)
            start.wait(timeout=10)
            out[number] = masker.mask(number)
            db.commit()

    numbers = [f"0105550001{i}" for i in range(4)]  # fake
    try:
        threads = [threading.Thread(target=run, args=(n,)) for n in numbers]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join(timeout=30)
        assert sorted(out.values()) == [f"<PHONE_{i}>" for i in range(1, 5)]
        with make() as db:
            stored = db.get(AiSession, row_id)
            assert stored is not None
            vault = masking.unseal(stored.state[masking.VAULT_STATE_KEY], key)
        assert {vault.values[p]: n for n, p in out.items()} == {n: n for n in numbers}
    finally:
        with make() as db:
            db.delete(db.get(AiSession, row_id))
            db.commit()
        engine.dispose()
