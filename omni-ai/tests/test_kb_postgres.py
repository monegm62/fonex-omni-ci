"""Smart Search on PostgreSQL (full-text + pgvector), including the 100k-row budget (design §5).

Runs only when ``OMNI_AI_TEST_DATABASE_URL`` points at a database migrated to head (CI does
``alembic upgrade head`` first); skipped elsewhere.
"""

import os
import statistics
import time
from collections.abc import Iterator
from typing import Any

import pytest
from sqlalchemy import create_engine, text
from sqlalchemy.engine import Engine
from sqlalchemy.orm import Session, sessionmaker

from app.kb.ingest import load_document, load_table
from app.kb.parsing import Table
from app.kb.search import search_chunks, search_rows, search_rows_detailed
from app.models import KbSource
from app.providers.fake import FakeEmbeddingProvider
from app.runtime.provider import Embedder

URL = os.getenv("OMNI_AI_TEST_DATABASE_URL", "")
pytestmark = pytest.mark.skipif(not URL, reason="needs OMNI_AI_TEST_DATABASE_URL (PostgreSQL)")
CONFIG = {
    "embedding_columns": ["title", "description"],
    "enum_columns": [{"column": "type", "whitespace_mode": "trim"}],
    "range_columns": [{"column": "price"}],
    "skip_columns": [],
}
BUDGET_MS = 300


@pytest.fixture(scope="module")
def pg() -> Iterator[Engine]:
    engine = create_engine(URL)
    yield engine
    with engine.begin() as conn:
        conn.execute(text("DELETE FROM omni_ai.kb_sources WHERE account_id >= 900000"))
        conn.execute(text("DELETE FROM omni_ai.tasks WHERE account_id >= 900000"))
    engine.dispose()


@pytest.fixture()
def db(pg: Engine) -> Iterator[Session]:
    session = sessionmaker(bind=pg, expire_on_commit=False)()
    yield session
    session.rollback()
    session.close()


def _source(db: Session, account_id: int, *, structured: bool = True, top_k: int = 3) -> KbSource:
    source = KbSource(
        account_id=account_id,
        kind="file",
        name="Catalogue",
        structured=structured,
        column_config=CONFIG if structured else None,
        top_k=top_k,
        options={},
        sync_status="synced",
    )
    db.add(source)
    db.flush()
    return source


ROWS = [
    {"title": "لابتوب ديل", "description": "Dell laptop 16GB", "type": "Laptops", "price": "25000"},
    {
        "title": "لاب توب لينوفو",
        "description": "Lenovo laptop",
        "type": "Laptops",
        "price": "18000",
    },
    {
        "title": "الشاشة سامسونج",
        "description": "Samsung monitor 27",
        "type": "Screens",
        "price": "9000",
    },
    {"title": "Phone X", "description": "smart phone", "type": " Phones ", "price": "12000"},
]


def test_full_text_match_and_range_filters(db: Session) -> None:
    source = _source(db, 900001)
    load_table(db, source, Table(list(ROWS[0]), ROWS))
    db.commit()

    titles = [r["title"] for r in search_rows(db, source, "لابتوب")]
    assert set(titles) == {"لابتوب ديل", "لاب توب لينوفو"}
    assert [r["title"] for r in search_rows(db, source, "شاشه")] == ["الشاشة سامسونج"]
    assert len(search_rows(db, source, "laptop")) == 2
    assert [r["title"] for r in search_rows(db, source, "", {"type": "phones"})] == ["Phone X"]
    assert len(search_rows(db, source, "laptop", {"type": "  LAPTOPS "})) == 2  # case + trim
    # Two letters match exactly, not as a prefix ("la" must not pull every laptop).
    assert search_rows(db, source, "la") == []
    # Only 1-letter words: the filters alone decide.
    assert [r["title"] for r in search_rows(db, source, "x", {"type": "Phones"})] == ["Phone X"]
    cheap = search_rows(db, source, "laptop", ranges={"price": (None, 20000)})
    assert [r["title"] for r in cheap] == ["لاب توب لينوفو"]
    # Unknown columns are ignored, not injected.
    assert len(search_rows(db, source, "laptop", {"price; DROP TABLE x": "1"})) == 2

    other = _source(db, 900002)
    load_table(db, other, Table(list(ROWS[0]), ROWS[:1]))
    db.commit()
    assert len(search_rows(db, source, "laptop")) == 2  # the other workspace's row never mixes in
    sibling = _source(db, 900001)
    load_table(db, sibling, Table(list(ROWS[0]), ROWS[:1]))
    db.commit()
    assert len(search_rows(db, source, "laptop")) == 2  # nor a second source of the same one
    assert len(search_rows(db, sibling, "laptop")) == 1


def test_documents_and_vectors(db: Session) -> None:
    fake = FakeEmbeddingProvider(dims=1536)
    document = _source(db, 900003, structured=False)
    load_document(
        db, document, "Returns are accepted within 14 days.\n\nShipping takes 3 days.", fake.embed
    )
    table = _source(db, 900003)
    load_table(db, table, Table(list(ROWS[0]), ROWS), fake.embed)
    db.commit()

    assert search_chunks(db, document, "returns policy", fake.embed)
    assert document.options["embedded"] is True
    # A query that shares no word with any row is found through the vectors only.
    assert search_rows(db, table, "lptp dlel") == []
    # Rows near in meaning are handed over as not confirmed, never as exact (search v2).
    near = search_rows_detailed(db, table, "lptp dlel", embed=fake.embed)
    assert near.exact == [] and near.unconfirmed and near.case == "not_found"

    # Vectors made by another model are never compared with this one's.
    named = _source(db, 900003)
    load_table(db, named, Table(list(ROWS[0]), ROWS), Embedder("model-a", fake.embed))
    db.commit()
    assert named.options["embedding_model"] == "model-a"
    same = search_rows_detailed(db, named, "lptp dlel", embed=Embedder("model-a", fake.embed))
    assert same.unconfirmed and same.exact == []
    other = search_rows_detailed(db, named, "lptp dlel", embed=Embedder("model-b", fake.embed))
    assert other.unconfirmed == [] and other.exact == []


def test_search_stays_within_budget_on_100k_rows(db: Session) -> None:
    source = _source(db, 900004, top_k=5)
    db.execute(
        text(
            """
            INSERT INTO omni_ai.kb_rows (kb_source_id, account_id, row_key, cols, search_text)
            SELECT :source, :account, g::text,
                   jsonb_build_object('title', 'item ' || g, 'type', 'type' || (g % 40),
                                      'price', (g % 5000)::numeric),
                   'item ' || g || ' ' || (ARRAY['laptop','phone','screen','cable','charger',
                       'لابتوب','شاشه','موبايل','سماعه','كابل'])[1 + g % 10]
                   || ' model' || (g % 997) || ' brand' || (g % 113)
            FROM generate_series(1, 100000) AS g
            """
        ),
        {"source": source.id, "account": source.account_id},
    )
    source.column_config = CONFIG
    db.commit()
    db.execute(text("ANALYZE omni_ai.kb_rows"))

    def timed(query: str, **kwargs: object) -> float:
        started = time.perf_counter()
        search_rows(db, source, query, **kwargs)  # type: ignore[arg-type]
        return (time.perf_counter() - started) * 1000

    cases = {
        "rare": ("model996 brand112", {}),
        "common": ("laptop", {}),
        "every_row": ("item", {}),  # matches all 100k rows: ranking must stay in budget
        "arabic": ("لابتوب", {}),
        "filtered": ("cable", {"match": {"type": "type7"}, "ranges": {"price": (100.0, 900.0)}}),
    }
    results: dict[str, float] = {}
    for name, (query, kwargs) in cases.items():
        timed(query, **kwargs)  # warm-up
        results[name] = statistics.median(timed(query, **kwargs) for _ in range(3))
    print("[OMNI_AI_KB_SEARCH_MS]", {k: round(v, 1) for k, v in results.items()})
    assert all(v <= BUDGET_MS for v in results.values()), results


def test_overlapping_due_runs_claim_a_source_once(pg: Engine) -> None:
    from datetime import UTC, datetime, timedelta

    from app.kb.sync import claim_due_sources

    make = sessionmaker(bind=pg, expire_on_commit=False)
    first, second = make(), make()
    try:
        now = datetime.now(UTC)
        source = KbSource(
            account_id=900_005,
            kind="shopify",
            name="Due",
            structured=True,
            options={},
            periodic_sync=True,
            sync_status="synced",
            next_sync_at=now - timedelta(minutes=1),
        )
        first.add(source)
        first.commit()

        def mine(tasks: list[Any]) -> list[int]:
            return [t.target_id for t in tasks if t.target_id == source.id]

        assert mine(claim_due_sources(first, now)) == [source.id]  # holds the row lock
        assert mine(claim_due_sources(second, now)) == []  # skipped, not waited for
        second.rollback()
        first.commit()
        assert mine(claim_due_sources(second, now)) == []  # it is syncing now
        second.rollback()
    finally:
        first.close()
        second.close()
        with pg.begin() as conn:
            conn.execute(text("DELETE FROM omni_ai.tasks WHERE account_id >= 900000"))


def test_one_letter_words_without_a_filter_find_nothing(db: Session) -> None:
    source = _source(db, 900007)
    load_table(db, source, Table(list(ROWS[0]), ROWS))
    db.commit()
    assert search_rows(db, source, "x") == []
    assert [r["title"] for r in search_rows(db, source, "x", {"type": "Phones"})] == ["Phone X"]


def test_two_sync_now_clicks_at_once_load_the_file_once(pg: Engine, tmp_path: Any) -> None:
    import io
    import threading

    from fastapi import HTTPException, UploadFile

    from app.config import Settings
    from app.kb.ingest import run_file_sync
    from app.routers.knowledge_base import sync_source
    from app.workspace import WorkspaceActor

    csv = b"title,description,type,price\n" + b"".join(
        f"Item {i},thing {i},T{i % 3},{i}\n".encode() for i in range(200)
    )
    make = sessionmaker(bind=pg, expire_on_commit=False)
    with make() as setup:
        source = _source(setup, 900_008)
        source.columns = ["title", "description", "type", "price"]
        setup.commit()
    settings = Settings(omni_ai_data_dir=str(tmp_path))
    actor = WorkspaceActor(900_008, 42, "admin", "admin@demo.local")
    start = threading.Barrier(2)
    outcomes: list[int] = []

    def click() -> None:
        with make() as session:
            upload = UploadFile(io.BytesIO(csv), filename="items.csv")
            start.wait()
            try:
                sync_source(
                    source.id,
                    actor,
                    session,
                    settings,
                    lambda task_id: run_file_sync(session, task_id, str(tmp_path)),
                    upload,
                )
                outcomes.append(202)
            except HTTPException as exc:
                outcomes.append(exc.status_code)

    threads = [threading.Thread(target=click) for _ in range(2)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(timeout=60)
    assert sorted(outcomes) in ([202, 409], [202, 429]), outcomes
    with pg.connect() as conn:
        count = conn.execute(
            text("SELECT count(*) FROM omni_ai.kb_rows WHERE kb_source_id = :s"), {"s": source.id}
        ).scalar_one()
    assert count == 200


def test_a_sync_keeps_settings_saved_while_it_read_the_store(pg: Engine, db: Session) -> None:
    source = _source(db, 900006)
    source.options = {"append_utm": False}
    db.commit()
    with sessionmaker(bind=pg)() as admin:  # the settings API, while the worker fetches
        saved = admin.get(KbSource, source.id)
        assert saved is not None
        saved.options = {"append_utm": True}
        admin.commit()
    load_table(db, source, Table(list(ROWS[0]), ROWS))
    db.commit()
    assert source.options["append_utm"] is True
    assert source.options["match_values"] == {"type": ["Laptops", "Screens", "Phones"]}
