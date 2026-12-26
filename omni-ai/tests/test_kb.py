"""Knowledge Base: parsing, column roles, loading, the API and the agent wiring (S3).

Smart Search SQL itself needs PostgreSQL (full-text + pgvector); it is covered by
``tests/test_kb_postgres.py`` against the CI database.
"""

import io
import json
import subprocess
import sys
import zipfile
from collections.abc import Callable, Iterator
from pathlib import Path
from threading import BoundedSemaphore

import pytest
from fastapi.testclient import TestClient
from openpyxl import Workbook
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.auth import AuthenticatedActor, get_current_actor
from app.config import Settings, get_settings
from app.db import get_session
from app.kb import upload_check
from app.kb.columns import ColumnConfig, match_values, number, prepare_row
from app.kb.ingest import run_file_sync
from app.kb.parsing import ParseError, parse_document, parse_table, peek_table
from app.kb.search import run_tool, tool_name, tool_spec
from app.kb.text import chunk_text, normalize, query_terms, tsquery
from app.main import app
from app.models import AgentSource, AiTask, KbChunk, KbRow, KbSource
from app.routers.knowledge_base import get_sync_runner
from app.workspace import WorkspaceActor, get_access_client

CSV = (
    b"title,type,price,stock,notes\n"
    b'Laptop Pro 14,Laptops,"EGP 1,250.50",yes,internal\n'
    b"Phone X, Phones ,999,no,internal\n"
    b",,,,\n"
)
CONFIG = {
    "embedding_columns": ["title"],
    "enum_columns": [{"column": "type", "whitespace_mode": "trim"}],
    "range_columns": [{"column": "price"}],
    "skip_columns": ["notes"],
}


def test_normalize_matches_the_phase_6_rule() -> None:
    assert normalize("الفَاتُورَة") == normalize("فاتوره") == "فاتوره"
    # C0.3: short/non-article "ال" words like "إلى" and "ألترا" are NOT stripped.
    assert normalize("أحمد إلى آخر") == "احمد الي اخر"
    assert query_terms("ال فاتورة رقم 7 و") == ["فاتوره", "رقم", "7"]
    assert tsquery(["a1", "b", "item"]) == "a1 | b | item:*"  # prefix only from 3 chars


def test_chunks_overlap_and_cover_the_text() -> None:
    text = " ".join(f"word{i}" for i in range(2000))
    chunks = chunk_text(text, size=500, overlap=100)
    assert len(chunks) > 1 and all(len(c) <= 500 for c in chunks)
    assert chunks[0].split()[-1] in chunks[1]
    assert "word1999" in chunks[-1]
    assert chunk_text("") == []


def test_tables_and_documents_are_parsed_with_limits() -> None:
    table = parse_table("p.csv", CSV)
    assert table.columns == ["title", "type", "price", "stock", "notes"]
    assert len(table.rows) == 2  # the empty row is skipped
    assert table.rows[0]["price"] == "EGP 1,250.50"

    book = Workbook()
    sheet = book.active
    assert sheet is not None
    sheet.append(["sku", "name"])
    sheet.append([1.0, "Cable"])
    book.create_sheet("Second").append(["ignored"])
    data = io.BytesIO()
    book.save(data)
    assert parse_table("p.xlsx", data.getvalue()).rows == [{"sku": "1", "name": "Cable"}]

    for bad, message in (
        (b"", "empty"),
        (b"a,a\n1,2\n", "unique"),
        (b"a,,b\n1,2,3\n", "no name"),
        (b"a,b\n", "no data rows"),
    ):
        with pytest.raises(ParseError, match=message):
            parse_table("bad.csv", bad)
    with pytest.raises(ParseError, match="format is not supported"):
        parse_table("x.pdf", b"x")
    assert parse_document("notes.md", b"# Returns\nWithin 14 days").startswith("# Ret")
    with pytest.raises(ParseError, match="No text"):
        parse_document("blank.txt", b"   ")
    with pytest.raises(ParseError, match="cannot be read"):
        parse_document("broken.pdf", b"not a pdf")
    with pytest.raises(ParseError, match="Supported"):
        parse_document("x.exe", b"x")


def test_column_roles_validate_and_shape_rows() -> None:
    config = ColumnConfig.model_validate(CONFIG)
    config.check_against(["title", "type", "price", "stock", "notes"])
    with pytest.raises(ValueError, match="Unknown columns"):
        config.check_against(["title"])
    with pytest.raises(ValueError, match="At least one"):
        ColumnConfig.model_validate({"embedding_columns": []})
    with pytest.raises(ValueError, match="only one role"):
        ColumnConfig.model_validate({"embedding_columns": ["a"], "skip_columns": ["a"]})

    cols, search = prepare_row(
        config, {"title": "Laptop Pro", "type": " Laptops ", "price": "EGP 1,250.50", "notes": "x"}
    )
    assert cols == {"title": "Laptop Pro", "type": "Laptops", "price": 1250.5}
    assert search == "laptop pro"
    assert number("no price") is None
    assert match_values(config, [cols, {"type": "Phones"}, {"type": "Laptops"}]) == {
        "type": ["Laptops", "Phones"]
    }


def test_the_search_tool_schema_uses_safe_keys_and_real_values() -> None:
    source = KbSource(
        id=7,
        account_id=1,
        name="Products (EG)",
        description="Store catalogue",
        column_config=CONFIG,
        top_k=3,
        options={"match_values": {"type": ["Laptops", "Phones"]}},
    )
    spec = tool_spec(source)
    assert spec.name == tool_name(source) == "search_products_eg_7"
    props = spec.input_schema["properties"]
    assert set(props) == {"query", "m1", "r1"}
    assert props["m1"]["enum"] == ["Laptops", "Phones"] and "'type'" in props["m1"]["description"]
    assert "up to 3 rows" in spec.description


def test_run_tool_maps_safe_keys_back_to_columns(monkeypatch: pytest.MonkeyPatch) -> None:
    from app.kb import search

    seen: dict[str, object] = {}

    def fake_search(db, source, query, match, ranges, embed):  # type: ignore[no-untyped-def]
        seen.update(query=query, match=match, ranges=ranges)
        return search.ProductSearchResult()

    monkeypatch.setattr(search, "search_rows_detailed", fake_search)
    source = KbSource(id=1, account_id=1, name="P", column_config=CONFIG, top_k=3, options={})
    arguments = {"query": "laptop", "m1": "Laptops", "r1": {"min": "100", "max": None}}
    run_tool(None, source, arguments)  # type: ignore[arg-type]
    assert seen == {
        "query": "laptop",
        "match": {"type": "Laptops"},
        "ranges": {"price": (100.0, None)},
    }


@pytest.fixture()
def data_dir(tmp_path: Path) -> Path:
    return tmp_path


@pytest.fixture()
def client(db: Session, data_dir: Path) -> Iterator[TestClient]:
    members = {1: "admin", 2: "supervisor", 3: "admin", 5: "agent"}

    class _Access:
        def resolve(self, actor: AuthenticatedActor, workspace_id: int) -> WorkspaceActor | None:
            role = members.get(workspace_id)
            return WorkspaceActor(workspace_id, 42, role, actor.email) if role else None

    access = _Access()
    settings = Settings(omni_ai_data_dir=str(data_dir))
    app.dependency_overrides[get_current_actor] = lambda: AuthenticatedActor(
        "sub-1", "admin@demo.local"
    )
    app.dependency_overrides[get_access_client] = lambda: access
    app.dependency_overrides[get_session] = lambda: db
    app.dependency_overrides[get_settings] = lambda: settings
    app.dependency_overrides[get_sync_runner] = lambda: (
        lambda task_id: run_file_sync(db, task_id, str(data_dir))
    )
    yield TestClient(app)
    app.dependency_overrides.clear()


def _h(workspace: int) -> dict[str, str]:
    return {"X-Omni-Workspace-Id": str(workspace)}


def _create_table(client: TestClient, workspace: int = 1) -> dict[str, object]:
    response = client.post(
        "/v1/knowledge-bases/structured",
        data={"name": "Products", "column_config": json.dumps(CONFIG), "top_k": "3"},
        files={"file": ("products.csv", CSV, "text/csv")},
        headers=_h(workspace),
    )
    assert response.status_code == 201, response.text
    result: dict[str, object] = response.json()
    return result


def test_preview_and_smart_search_source_load(
    client: TestClient, db: Session, data_dir: Path
) -> None:
    preview = client.post(
        "/v1/knowledge-bases/preview",
        files={"file": ("products.csv", CSV, "text/csv")},
        headers=_h(1),
    ).json()
    assert preview["columns"][0] == "title" and preview["row_count"] == 2

    created = _create_table(client)
    task = created["task"]
    assert isinstance(task, dict) and task["status"] == "completed"  # the test runs it inline
    source = db.scalar(select(KbSource).where(KbSource.id == created["id"]))
    assert source is not None and source.sync_status == "synced" and source.item_count == 2
    assert source.options["match_values"] == {"type": ["Laptops", "Phones"]}
    rows = db.scalars(select(KbRow).where(KbRow.kb_source_id == source.id)).all()
    assert [r.cols["price"] for r in rows] == [1250.5, 999.0]
    assert "notes" not in rows[0].cols
    assert client.get(f"/v1/tasks/{task['id']}", headers=_h(1)).json()["status"] == "completed"
    assert list((data_dir / "kb-uploads").glob("*")) == []  # the staged upload is removed

    listed = client.get("/v1/knowledge-bases?q=prod", headers=_h(1)).json()["items"]
    assert client.get("/v1/knowledge-bases", headers=_h(2)).json()["items"] == []
    assert [s["id"] for s in listed] == [created["id"]]
    assert "match_values" not in listed[0]["options"]


def test_bad_uploads_and_roles_are_refused(client: TestClient) -> None:
    for config, expected in (
        ({"embedding_columns": []}, "Search"),
        ({"embedding_columns": ["nope"]}, "nope"),
    ):
        response = client.post(
            "/v1/knowledge-bases/structured",
            data={"name": "P", "column_config": json.dumps(config)},
            files={"file": ("p.csv", CSV, "text/csv")},
            headers=_h(1),
        )
        assert response.status_code == 422 and expected in response.json()["detail"]
    wrong_type = client.post(
        "/v1/knowledge-bases",
        data={"name": "D"},
        files={"file": ("tool.exe", b"MZ", "application/octet-stream")},
        headers=_h(1),
    )
    assert wrong_type.status_code == 422
    supervisor = client.post(
        "/v1/knowledge-bases",
        data={"name": "D"},
        files={"file": ("a.txt", b"hello", "text/plain")},
        headers=_h(2),
    )
    assert supervisor.status_code == 403


def test_document_source_sync_cooldown_update_and_delete(client: TestClient, db: Session) -> None:
    created = client.post(
        "/v1/knowledge-bases",
        data={"name": "Policies", "description": "Returns"},
        files={"file": ("policies.md", b"Returns within 14 days.", "text/markdown")},
        headers=_h(1),
    ).json()
    source_id = created["id"]
    chunks = db.scalars(select(KbChunk).where(KbChunk.kb_source_id == source_id)).all()
    assert [c.text for c in chunks] == ["Returns within 14 days."]

    new_file = {"file": ("policies.md", b"New text", "text/markdown")}
    again = client.post(f"/v1/knowledge-bases/{source_id}/sync", files=new_file, headers=_h(1))
    assert again.status_code == 429 and int(again.headers["retry-after"]) > 0
    assert "10 minutes" in again.json()["detail"]

    source = db.get(KbSource, source_id)
    assert source is not None
    source.sync_started_at = None
    db.commit()
    resynced = client.post(f"/v1/knowledge-bases/{source_id}/sync", files=new_file, headers=_h(1))
    assert resynced.status_code == 202
    texts = [c.text for c in db.scalars(select(KbChunk).where(KbChunk.kb_source_id == source_id))]
    assert texts == ["New text"]

    periodic = client.put(
        f"/v1/knowledge-bases/{source_id}", json={"periodic_sync": True}, headers=_h(1)
    )
    assert periodic.status_code == 422
    updated = client.put(
        f"/v1/knowledge-bases/{source_id}",
        json={"name": "Policies 2", "agent_desktop": True},
        headers=_h(1),
    ).json()
    assert updated["name"] == "Policies 2" and updated["agent_desktop"] is True

    assert client.get(f"/v1/knowledge-bases/{source_id}", headers=_h(3)).status_code == 404
    assert client.delete(f"/v1/knowledge-bases/{source_id}", headers=_h(1)).status_code == 204
    assert db.scalars(select(KbChunk).where(KbChunk.kb_source_id == source_id)).all() == []


def test_a_new_file_must_keep_the_columns(client: TestClient, db: Session) -> None:
    created = _create_table(client)
    source = db.get(KbSource, created["id"])
    assert source is not None
    source.sync_started_at = None
    db.commit()
    other = client.post(
        f"/v1/knowledge-bases/{created['id']}/sync",
        files={"file": ("p.csv", b"a,b\n1,2\n", "text/csv")},
        headers=_h(1),
    )
    assert other.status_code == 422 and "same columns" in other.json()["detail"]


def test_a_failed_worker_sync_is_recorded(db: Session, tmp_path: Path) -> None:
    source = KbSource(
        account_id=1,
        kind="file",
        name="S",
        structured=True,
        options={},
        column_config=CONFIG,
        file_name="p.csv",
    )
    db.add(source)
    db.flush()
    task = AiTask(account_id=1, kind="kb_sync", target_id=source.id, status="queued")
    db.add(task)
    db.commit()
    run_file_sync(db, task.id, str(tmp_path))  # the staged file is missing
    assert task.status == "failed" and source.sync_status == "failed"
    assert source.sync_error == "The sync failed; try again"


def test_agents_link_sources_of_their_workspace_only(client: TestClient, db: Session) -> None:
    created = _create_table(client)
    other = _create_table(client, workspace=3)
    agent = client.post(
        "/v1/agents",
        json={"name": "Sales", "soul": "Sell.", "source_ids": [created["id"]]},
        headers=_h(1),
    ).json()
    assert agent["source_ids"] == [created["id"]]
    foreign = client.put(
        f"/v1/agents/{agent['id']}", json={"source_ids": [other["id"]]}, headers=_h(1)
    )
    assert foreign.status_code == 422
    assert client.get("/v1/agents", headers=_h(1)).json()["items"][0]["source_ids"] == [
        created["id"]
    ]
    client.delete(f"/v1/knowledge-bases/{created['id']}", headers=_h(1))
    assert db.scalars(select(AgentSource)).all() == []


def test_agents_search_only_sources_shared_with_the_agent_desktop(
    client: TestClient, db: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    from app.routers import knowledge_base

    monkeypatch.setattr(knowledge_base, "search_rows", lambda *a, **k: [{"title": "Laptop"}])
    source = KbSource(
        account_id=5,
        kind="file",
        name="Branches",
        structured=True,
        options={},
        column_config=CONFIG,
    )
    db.add(source)
    db.commit()
    url = f"/v1/knowledge-bases/{source.id}/search?q=laptop"
    assert client.get(url, headers=_h(5)).status_code == 403
    source.agent_desktop = True
    db.commit()
    assert client.get(url, headers=_h(5)).json() == {"rows": [{"title": "Laptop"}]}
    assert client.get(url, headers=_h(1)).status_code == 404


def test_other_workspaces_cannot_touch_a_source_or_its_task(client: TestClient) -> None:
    created = _create_table(client)
    task = created["task"]
    assert isinstance(task, dict)
    assert client.get(f"/v1/tasks/{task['id']}", headers=_h(3)).status_code == 404
    other_sync = client.post(
        f"/v1/knowledge-bases/{created['id']}/sync",
        files={"file": ("p.csv", CSV, "text/csv")},
        headers=_h(3),
    )
    assert other_sync.status_code == 404
    assert (
        client.put(
            f"/v1/knowledge-bases/{created['id']}", json={"name": "X"}, headers=_h(3)
        ).status_code
        == 404
    )
    assert client.delete(f"/v1/knowledge-bases/{created['id']}", headers=_h(3)).status_code == 404
    assert client.get(f"/v1/knowledge-bases/{created['id']}", headers=_h(1)).status_code == 200


def test_a_failed_resync_keeps_the_old_rows_and_removes_the_upload(
    client: TestClient, db: Session, data_dir: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from app.kb import ingest

    created = _create_table(client)
    source = db.get(KbSource, created["id"])
    assert source is not None
    source.sync_started_at = None
    db.commit()

    def broken(*_args, **_kwargs):  # type: ignore[no-untyped-def]
        raise RuntimeError("worker crashed")

    monkeypatch.setattr(ingest, "load_table", broken)
    response = client.post(
        f"/v1/knowledge-bases/{created['id']}/sync",
        files={"file": ("products.csv", CSV, "text/csv")},
        headers=_h(1),
    )
    assert response.status_code == 202
    db.refresh(source)
    assert source.sync_status == "failed" and source.synced_at is not None
    assert len(db.scalars(select(KbRow).where(KbRow.kb_source_id == source.id)).all()) == 2
    assert list((data_dir / "kb-uploads").glob("*")) == []


def test_a_second_sync_while_one_runs_is_refused_and_a_queue_failure_cleans_up(
    client: TestClient, db: Session, data_dir: Path
) -> None:
    created = _create_table(client)
    source = db.get(KbSource, created["id"])
    assert source is not None
    source.sync_status, source.sync_started_at = "syncing", None
    db.commit()
    busy = client.post(
        f"/v1/knowledge-bases/{created['id']}/sync",
        files={"file": ("products.csv", CSV, "text/csv")},
        headers=_h(1),
    )
    assert busy.status_code == 409

    def no_queue() -> object:
        def run(_task_id: int) -> None:
            raise ConnectionError("broker down")

        return run

    app.dependency_overrides[get_sync_runner] = no_queue
    down = client.post(
        "/v1/knowledge-bases",
        data={"name": "Policies"},
        files={"file": ("p.md", b"Returns within 14 days.", "text/markdown")},
        headers=_h(1),
    )
    assert down.status_code == 503
    assert db.scalar(select(KbSource).where(KbSource.name == "Policies")) is None
    assert list((data_dir / "kb-uploads").glob("*")) == []


def test_an_oversized_body_is_refused_before_it_is_read(client: TestClient) -> None:
    headers = {
        **_h(1),
        "content-length": str(30 * 1024 * 1024),
        "content-type": "multipart/form-data; boundary=x",
    }
    response = client.post("/v1/knowledge-bases/preview", content=b"x", headers=headers)
    assert response.status_code == 413


def test_parsing_edge_cases() -> None:
    assert parse_table("n.csv", b"a,b\n\x00x,1\n").rows == [{"a": "x", "b": "1"}]
    assert number("1" + "0" * 400) is None
    with pytest.raises(ParseError, match="CSV"):
        parse_table("big.csv", b'a\n"' + b"x" * 200_000 + b'"\n')
    config = ColumnConfig.model_validate(CONFIG)
    many = [{"type": f"T{i}"} for i in range(60)]
    assert match_values(config, many) == {}  # more than 50 values: no enum at all


COLUMNS_FIXED = (
    "Column setup is fixed when you create a source. To change it, replace the file with one "
    "that has the same columns, or delete this source and create a new one."
)
NO_DATA_ROWS = (
    "This spreadsheet has no data rows. Add a header row and at least one row of data, "
    "then re-upload."
)
FIXTURES = Path(__file__).parent / "fixtures"


class Vectors:
    """A fake embedder: fresh 1536-dim vectors (new float objects), records what it saw."""

    def __init__(self, dims: int = 1536, missing: int = 0) -> None:
        self.dims, self.missing = dims, missing
        self.seen: list[list[str]] = []

    def __call__(self, texts: list[str]) -> list[list[float]]:
        self.seen.append(list(texts))
        return [[float(i) / 7 for i in range(self.dims)] for _ in texts[self.missing :]]


def _file_source(db: Session, config: dict[str, object] | None = None) -> KbSource:
    source = KbSource(
        account_id=1,
        kind="file",
        name="S",
        structured=True,
        options={},
        column_config=config or CONFIG,
        file_name="p.csv",
    )
    db.add(source)
    db.commit()
    return source


def _staged_task(db: Session, source: KbSource, data_dir: Path, data: bytes = CSV) -> AiTask:
    from app.kb.ingest import staged_file

    task = AiTask(account_id=source.account_id, kind="kb_sync", target_id=source.id)
    db.add(task)
    db.commit()
    path = staged_file(str(data_dir), task)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(data)
    return task


def test_spreadsheet_messages_use_the_reference_sentences() -> None:
    with pytest.raises(ParseError) as no_rows:
        parse_table("p.csv", b"a,b\n")
    assert str(no_rows.value) == NO_DATA_ROWS
    for name, data in (("p.xlsx", b"not a workbook"), ("p.xls", b"not a workbook")):
        with pytest.raises(ParseError) as bad:
            parse_table(name, data)
        assert str(bad.value) == "The spreadsheet format is not supported."


def test_an_xls_file_is_read_from_its_first_sheet() -> None:
    from app.kb.parsing import TABLE_TYPES

    assert ".xls" in TABLE_TYPES
    table = parse_table("products.xls", (FIXTURES / "products.xls").read_bytes())
    assert table.columns == ["sku", "name", "price"]
    assert table.rows == [
        {"sku": "1", "name": "Cable", "price": "12.5"},
        {"sku": "2", "name": "Charger", "price": "30"},
    ]


def test_a_sync_now_with_other_columns_explains_that_columns_are_fixed(
    client: TestClient, db: Session
) -> None:
    created = _create_table(client)
    source = db.get(KbSource, created["id"])
    assert source is not None
    with pytest.raises(ParseError) as worker:
        from app.kb.ingest import load_table
        from app.kb.parsing import Table

        load_table(db, source, Table(["title", "type", "price", "notes", "x"], [{"title": "a"}]))
    assert str(worker.value) == COLUMNS_FIXED
    db.rollback()
    source.sync_started_at = None
    db.commit()
    other = client.post(
        f"/v1/knowledge-bases/{created['id']}/sync",
        files={"file": ("p.csv", b"a,b\n1,2\n", "text/csv")},
        headers=_h(1),
    )
    assert other.status_code == 422 and other.json()["detail"] == COLUMNS_FIXED


def test_vectors_are_made_and_inserted_one_batch_at_a_time(
    db: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    import tracemalloc

    from app.kb import ingest
    from app.kb.parsing import Table

    monkeypatch.setattr(ingest, "INSERT_BATCH", 50)
    monkeypatch.setattr(ingest, "EMBED_BATCH", 25)
    source = _file_source(db, {"embedding_columns": ["title"]})
    rows = [{"title": f"item {i}"} for i in range(1000)]
    embed = Vectors()
    one_vector = sum(len(str(v)) for v in embed(["x"])[0])  # rough size of one stored vector
    embed.seen.clear()
    tracemalloc.start()
    try:
        assert ingest.load_table(db, source, Table(["title"], rows), embed) == 1000
        db.commit()
        _current, peak = tracemalloc.get_traced_memory()
    finally:
        tracemalloc.stop()
    all_vectors = 1000 * 1536 * 32  # a list of 1000 vectors of Python floats
    assert peak < all_vectors / 4, (peak, all_vectors)
    assert one_vector > 0 and [len(batch) for batch in embed.seen] == [25] * 40
    assert db.query(KbRow).filter(KbRow.kb_source_id == source.id).count() == 1000


def test_embedding_limits_and_answers_that_do_not_fit(db: Session, data_dir: Path) -> None:
    from app.kb.ingest import load_table
    from app.kb.parsing import Table

    source = _file_source(db, {"embedding_columns": ["a", "b"]})
    embed = Vectors()
    rows = [{"a": "x" * 5000, "b": "y" * 5000}, {"a": "", "b": " "}, {"a": "short", "b": ""}]
    load_table(db, source, Table(["a", "b"], rows), embed)
    db.commit()
    sent = [text for batch in embed.seen for text in batch]
    assert [len(t) for t in sent] == [8000, 6]  # cut to 8000; the blank row is not sent
    stored = db.scalars(select(KbRow).where(KbRow.kb_source_id == source.id).order_by(KbRow.id))
    assert [row.embedding is None for row in stored] == [False, True, False]

    for embedder, message in (
        (Vectors(dims=3), "The embedding model returned 3 dimensions; Smart Search needs 1536"),
        (Vectors(missing=1), "The embedding model returned 1 of 2 vectors"),
    ):
        task = _staged_task(db, source, data_dir, b"a,b\nhello,world\nfoo,bar\n")
        run_file_sync(db, task.id, str(data_dir), lambda _account, e=embedder: e)
        assert task.status == "failed" and task.error == message, task.error
        assert source.sync_error == message


def test_long_query_words_are_dropped_and_the_query_vector_text_is_cut() -> None:
    from app.kb.search import _vector_ids

    assert query_terms("x" * 65 + " lamp") == ["lamp"]

    class _NoRows:
        def execute(self, *_args: object) -> None:
            return None

        def scalars(self, *_args: object) -> list[int]:
            return []

    embed = Vectors()
    source = KbSource(id=1, account_id=1, name="S", options={"embedded": True})
    assert _vector_ids(_NoRows(), source, "kb_rows", "r", "1=1", {}, "q" * 5000, embed) == []  # type: ignore[arg-type]
    assert [len(t) for t in embed.seen[0]] == [2000]


def test_the_vector_query_uses_the_same_alias_as_its_filters() -> None:
    from app.kb.search import search_chunks, search_rows

    class _Capture:
        def __init__(self) -> None:
            self.sql: list[str] = []

        def execute(self, *_args: object) -> None:
            return None

        def scalars(self, statement: object, *_args: object) -> list[int]:
            self.sql.append(str(statement))
            return []

    rows, chunks = _Capture(), _Capture()
    table = KbSource(id=1, account_id=1, name="S", column_config=CONFIG, top_k=3)
    table.options = {"embedded": True}
    document = KbSource(id=2, account_id=1, name="D", options={"embedded": True})
    search_rows(rows, table, "lamp", {"type": "Lamps"}, embed=Vectors())  # type: ignore[arg-type]
    search_chunks(chunks, document, "lamp", Vectors())  # type: ignore[arg-type]
    [row_vectors] = [s for s in rows.sql if "<=>" in s]
    [chunk_vectors] = [s for s in chunks.sql if "<=>" in s]
    assert "FROM omni_ai.kb_rows r WHERE r.kb_source_id" in row_vectors
    assert "r.embedding IS NOT NULL" in row_vectors and "r.cols" in row_vectors
    assert "FROM omni_ai.kb_chunks c WHERE c.kb_source_id" in chunk_vectors
    assert "c.embedding IS NOT NULL" in chunk_vectors


def test_a_failing_query_embedding_falls_back_to_full_text(
    caplog: pytest.LogCaptureFixture,
) -> None:
    from app.kb.search import _vector_ids
    from app.providers.base import ProviderError
    from app.runtime.provider import Embedder

    def down(_texts: list[str]) -> list[list[float]]:
        raise ProviderError("Provider request failed: timeout")

    source = KbSource(id=1, account_id=1, name="S", options={"embedded": True})
    with caplog.at_level("WARNING"):
        assert _vector_ids(None, source, "kb_rows", "r", "1=1", {}, "lamp", down) is None  # type: ignore[arg-type]
    assert "timeout" in caplog.text
    # Vectors of an unknown model are never compared with a named model's query vector.
    named = Embedder("model-a", Vectors())
    assert _vector_ids(None, source, "kb_rows", "r", "1=1", {}, "lamp", named) is None  # type: ignore[arg-type]


def test_safe_embedder_logs_why_search_has_no_vectors(
    db: Session, caplog: pytest.LogCaptureFixture, monkeypatch: pytest.MonkeyPatch
) -> None:
    from app.providers.base import ProviderError
    from app.runtime import provider

    def unreadable(*_args: object, **_kwargs: object) -> None:
        raise ProviderError("The stored embedding key cannot be read; save it again")

    monkeypatch.setattr(provider, "embedder_for", unreadable)
    with caplog.at_level("WARNING"):
        assert provider.safe_embedder_for(db, 1, production=False) is None
    assert "cannot be read" in caplog.text


def test_query_embeddings_use_a_short_timeout(monkeypatch: pytest.MonkeyPatch) -> None:
    import httpx

    from app.models import LlmSettings
    from app.runtime import provider

    seen: list[object] = []

    def answer(request: httpx.Request) -> httpx.Response:
        seen.append(request.extensions.get("timeout"))
        return httpx.Response(200, json={"data": [{"index": 0, "embedding": [0.1] * 1536}]})

    client = httpx.Client(transport=httpx.MockTransport(answer))
    monkeypatch.setattr("app.providers.openai_compat.shared_http_client", lambda: client)
    row = LlmSettings(
        account_id=1,
        chat_provider="openai",
        embedding_provider="openai",
        embedding_model="text-embedding-3-small",
    )

    class _Db:
        def scalar(self, *_args: object) -> LlmSettings:
            return row

    embed = provider.safe_embedder_for(_Db(), 1, production=False)  # type: ignore[arg-type]
    assert embed is not None and len(embed(["lamp"])[0]) == 1536
    assert isinstance(seen[0], dict) and seen[0]["read"] == provider.QUERY_EMBED_TIMEOUT == 10


def test_the_worker_holds_no_transaction_while_it_loads(
    db: Session, data_dir: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from app.kb import ingest

    source = _file_source(db)
    task = _staged_task(db, source, data_dir)
    real_load = ingest.load_table
    idle: list[bool] = []

    def embed_for(_account: int) -> None:
        db.scalar(select(KbSource.id))  # like reading the workspace's settings
        return None

    def spy(*args: object, **kwargs: object) -> int:
        idle.append(not db.in_transaction())
        return real_load(*args, **kwargs)  # type: ignore[arg-type]

    monkeypatch.setattr(ingest, "load_table", spy)
    run_file_sync(db, task.id, str(data_dir), embed_for)
    assert idle == [True] and task.status == "completed"


def test_a_source_deleted_during_its_sync_ends_the_task_failed(
    db: Session, data_dir: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from sqlalchemy import delete

    from app.kb import ingest

    def deleting(target: KbSource) -> Callable[[int], None]:
        def embed_for(_account: int) -> None:
            # A plain table delete, as another session would do: the worker's ORM object stays.
            db.execute(delete(KbSource.__table__).where(KbSource.id == target.id))
            db.commit()

        return embed_for

    source = _file_source(db)
    task = _staged_task(db, source, data_dir)
    run_file_sync(db, task.id, str(data_dir), deleting(source))
    assert task.status == "failed" and task.error == "The source was deleted"

    # Read again as still there, but gone at the last commit: that commit must not raise.
    again = _file_source(db)
    task = _staged_task(db, again, data_dir)
    monkeypatch.setattr(ingest, "_source_of", lambda _db, _task: again)
    run_file_sync(db, task.id, str(data_dir), deleting(again))
    db.refresh(task)
    assert task.status == "failed"


def test_one_letter_words_without_filters_find_nothing(db: Session) -> None:
    from app.kb.ingest import load_table
    from app.kb.parsing import Table
    from app.kb.search import search_rows

    source = _file_source(db, {"embedding_columns": ["title"]})
    load_table(db, source, Table(["title"], [{"title": "Phone X"}]))
    db.commit()
    assert search_rows(db, source, "x y") == []


def test_a_sync_stuck_for_30_minutes_is_taken_as_dead(
    client: TestClient, db: Session, data_dir: Path
) -> None:
    from datetime import UTC, datetime, timedelta

    created = _create_table(client)
    source = db.get(KbSource, created["id"])
    assert source is not None
    stuck = AiTask(account_id=1, kind="kb_sync", target_id=source.id, status="progress")
    db.add(stuck)
    source.sync_status = "syncing"
    source.sync_started_at = datetime.now(UTC) - timedelta(minutes=20)
    db.commit()
    url = f"/v1/knowledge-bases/{source.id}/sync"
    upload = {"file": ("products.csv", CSV, "text/csv")}
    assert client.post(url, files=upload, headers=_h(1)).status_code == 409

    source.sync_started_at = datetime.now(UTC) - timedelta(minutes=31)
    db.commit()
    restarted = client.post(url, files=upload, headers=_h(1))
    assert restarted.status_code == 202 and restarted.json()["status"] == "completed"
    db.refresh(stuck)
    assert stuck.status == "failed" and stuck.error == "Stopped: a newer sync started"


def test_only_the_newest_open_task_of_a_source_runs(db: Session, data_dir: Path) -> None:
    source = _file_source(db)
    older = _staged_task(db, source, data_dir)
    newer = _staged_task(db, source, data_dir)
    run_file_sync(db, older.id, str(data_dir))
    db.refresh(older)
    assert older.status == "queued" and source.item_count == 0  # skipped, not run
    run_file_sync(db, newer.id, str(data_dir))
    assert newer.status == "completed" and source.item_count == 2


def test_a_failed_enqueue_leaves_no_new_source_and_restores_the_old_file(
    client: TestClient, db: Session, data_dir: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from app.routers import knowledge_base

    modes: list[int] = []
    real_open = knowledge_base.os.open

    def spy(path: str, flags: int, mode: int = 0o777) -> int:
        modes.append(mode)
        return real_open(path, flags, mode)

    monkeypatch.setattr(knowledge_base.os, "open", spy)
    created = _create_table(client)
    assert modes == [0o600]
    source = db.get(KbSource, created["id"])
    assert source is not None
    source.sync_started_at = None
    db.commit()

    def broker_down() -> object:
        def run(_task_id: int) -> None:
            raise ConnectionError("broker down")

        return run

    app.dependency_overrides[get_sync_runner] = broker_down
    tasks_before = len(db.scalars(select(AiTask)).all())
    down = client.post(
        "/v1/knowledge-bases",
        data={"name": "Policies"},
        files={"file": ("p.md", b"Returns within 14 days.", "text/markdown")},
        headers=_h(1),
    )
    assert down.status_code == 503
    assert db.scalar(select(KbSource).where(KbSource.name == "Policies")) is None
    assert len(db.scalars(select(AiTask)).all()) == tasks_before

    resync = client.post(
        f"/v1/knowledge-bases/{source.id}/sync",
        files={"file": ("renamed.csv", CSV + b"Tablet,Tablets,5,yes,x\n", "text/csv")},
        headers=_h(1),
    )
    assert resync.status_code == 503
    db.refresh(source)
    assert (source.file_name, source.file_size) == ("products.csv", len(CSV))
    assert source.sync_status == "failed"
    assert list((data_dir / "kb-uploads").glob("*")) == []


def test_sources_show_their_open_task_with_one_query_for_the_list(
    client: TestClient, db: Session, engine: object
) -> None:
    from sqlalchemy import event

    first = _create_table(client)
    assert client.get(f"/v1/knowledge-bases/{first['id']}", headers=_h(1)).json()["task"] is None
    source = db.get(KbSource, first["id"])
    assert source is not None
    open_task = AiTask(account_id=1, kind="kb_sync", target_id=source.id, status="progress")
    db.add(open_task)
    db.commit()
    shown = client.get(f"/v1/knowledge-bases/{source.id}", headers=_h(1)).json()
    assert shown["task"] == {"id": open_task.id, "status": "progress", "progress": 0}

    statements: list[str] = []

    def count(*args: object) -> None:
        statements.append(str(args[2]))

    def list_count() -> int:
        statements.clear()
        event.listen(engine, "before_cursor_execute", count)
        try:
            items = client.get("/v1/knowledge-bases", headers=_h(1)).json()["items"]
        finally:
            event.remove(engine, "before_cursor_execute", count)
        assert {i["id"]: i["task"] for i in items}[source.id]["id"] == open_task.id
        return len(statements)

    one = list_count()
    _create_table(client)
    _create_table(client)
    assert list_count() == one


def test_a_new_embedding_model_asks_for_a_resync(client: TestClient, db: Session) -> None:
    from app.models import LlmSettings

    created = _create_table(client)
    assert created["needs_resync"] is False
    db.add(
        LlmSettings(
            account_id=1,
            chat_provider="fake",
            embedding_provider="openai",
            embedding_model="text-embedding-3-small",
        )
    )
    db.commit()
    shown = client.get(f"/v1/knowledge-bases/{created['id']}", headers=_h(1)).json()
    assert shown["needs_resync"] is True
    listed = client.get("/v1/knowledge-bases", headers=_h(1)).json()["items"]
    assert listed[0]["needs_resync"] is True


def test_a_chunked_body_over_the_limit_is_refused(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    from app import main

    monkeypatch.setattr(main, "MAX_BODY_BYTES", 1000)

    def chunks(total: int) -> Iterator[bytes]:
        for _ in range(total // 100):
            yield b"x" * 100

    headers = {**_h(1), "content-type": "multipart/form-data; boundary=x"}
    big = client.post("/v1/knowledge-bases/preview", content=chunks(5000), headers=headers)
    assert big.status_code == 413 and "larger than" in big.json()["detail"]
    small = client.post("/v1/knowledge-bases/preview", content=chunks(300), headers=headers)
    assert small.status_code != 413


def test_the_number_of_results_can_be_changed(client: TestClient) -> None:
    created = _create_table(client)
    url = f"/v1/knowledge-bases/{created['id']}"
    changed = client.put(url, json={"top_k": 7}, headers=_h(1))
    assert changed.status_code == 200 and changed.json()["top_k"] == 7
    assert client.put(url, json={"top_k": 11}, headers=_h(1)).status_code == 422


def _packed(name: str, size: int) -> bytes:
    """A small Word or Excel file with one part that opens to ``size`` bytes."""
    data = io.BytesIO()
    packed = zipfile.ZipFile(data, "w", zipfile.ZIP_DEFLATED)
    with packed as archive, archive.open(name, "w") as part:
        for _ in range(size // (1024 * 1024)):
            part.write(b" " * 1024 * 1024)
    return data.getvalue()


def test_a_packed_file_that_opens_to_hundreds_of_megabytes_is_refused_unopened(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    word, excel = _packed("word/document.xml", 201 << 20), _packed("xl/workbook.xml", 201 << 20)
    assert len(word) < 1024 * 1024
    for parse, name, data in ((parse_document, "a.docx", word), (parse_table, "a.xlsx", excel)):
        with pytest.raises(ParseError, match="larger than 200 MB when unpacked"):
            parse(name, data)

    def started(*_a: object, **_k: object) -> None:
        raise AssertionError("a process was started")

    monkeypatch.setattr(upload_check.subprocess, "run", started)
    refused = client.post(
        "/v1/knowledge-bases", data={"name": "W"}, files={"file": ("a.docx", word)}, headers=_h(1)
    )
    assert refused.status_code == 422 and "200 MB" in refused.json()["detail"]


def test_an_upload_is_opened_in_a_process_of_its_own_that_may_be_stopped(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    checked = upload_check.check_table("p.csv", CSV)
    assert checked.columns == parse_table("p.csv", CSV).columns and checked.row_count == 2
    with pytest.raises(ParseError, match="cannot be read"):
        upload_check.check_document("broken.pdf", b"not a pdf")
    monkeypatch.setattr(upload_check, "SECONDS", 0.001)
    with pytest.raises(ParseError, match="too large to read"):
        upload_check.check_table("p.csv", CSV)


def test_an_upload_waits_a_moment_for_its_turn_and_then_is_told_to_try_again(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(upload_check, "WAIT_SECONDS", 0.01)
    monkeypatch.setattr(upload_check, "_slots", BoundedSemaphore(1))
    preview = "/v1/knowledge-bases/preview"
    with upload_check._slots:
        busy = client.post(preview, files={"file": ("p.csv", CSV)}, headers=_h(1))
    assert busy.status_code == 503 and "try again" in busy.json()["detail"]
    again = client.post(preview, files={"file": ("p.csv", CSV)}, headers=_h(1))
    assert again.status_code == 200, again.text


def test_the_check_of_a_table_keeps_only_what_the_form_shows() -> None:
    many = b"sku,name\n" + b"".join(b"%d,Item %d\n,\n" % (n, n) for n in range(2000))
    table, count = peek_table("p.csv", many, 5)
    assert table.columns == ["sku", "name"] and count == 2000  # empty rows do not count
    assert table.rows == parse_table("p.csv", many).rows[:5]
    small, one = peek_table("p.csv", b"sku\n7\n", 5)
    assert (small.rows, one) == ([{"sku": "7"}], 1)
    with pytest.raises(ParseError, match="no data rows"):
        peek_table("p.csv", b"sku\n", 5)
    # nginx ends the request after 60 seconds; the wait for a turn is part of them.
    assert upload_check.WAIT_SECONDS + upload_check.SECONDS < 60


def test_every_kind_of_file_is_read_in_the_process_of_its_own() -> None:
    from docx import Document
    from pypdf import PdfWriter

    book, sheet_file = Workbook(), io.BytesIO()
    book.active.append(["sku", "name"])
    book.active.append(["1", "Cable"])
    book.save(sheet_file)
    checked = upload_check.check_table("p.xlsx", sheet_file.getvalue())
    assert (checked.columns, checked.row_count) == (["sku", "name"], 1)
    old = (FIXTURES / "products.xls").read_bytes()
    assert upload_check.check_table("p.xls", old).row_count == len(parse_table("p.xls", old).rows)

    letter, word = Document(), io.BytesIO()
    letter.add_paragraph("Returns within 14 days")
    letter.save(word)
    upload_check.check_document("a.docx", word.getvalue())
    upload_check.check_document("a.txt", b"Returns")
    writer, blank = PdfWriter(), io.BytesIO()
    writer.add_blank_page(200, 200)
    writer.write(blank)
    with pytest.raises(ParseError, match="No text was found"):  # it was read
        upload_check.check_document("a.pdf", blank.getvalue())


@pytest.mark.skipif(sys.platform == "win32", reason="Linux limits memory")
def test_a_file_that_needs_too_much_memory_is_refused(monkeypatch: pytest.MonkeyPatch) -> None:
    code = "import app.kb.upload_check as u; u.MEMORY_BYTES = 20 << 20; u.main('table', 'p.csv')"
    many = b"a\n" + b"x\n" * 9_000_000
    done = subprocess.run([sys.executable, "-c", code], input=many, capture_output=True, timeout=60)
    assert json.loads(done.stdout) == {"error": upload_check.TOO_HEAVY_MESSAGE}


def test_the_rows_of_an_excel_sheet_are_counted_without_the_empty_ones(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    book, saved = Workbook(), io.BytesIO()
    book.active.append(["sku", "name"])
    for sku in range(30):
        book.active.append([sku, f"Item {sku}"] if sku % 3 else [None, None])
    book.save(saved)
    table, count = peek_table("p.xlsx", saved.getvalue(), 5)
    whole = parse_table("p.xlsx", saved.getvalue()).rows
    assert (count, table.rows) == (len(whole), whole[:5]) and count == 20
    monkeypatch.setattr("app.kb.parsing.MAX_ROWS", 19)
    with pytest.raises(ParseError, match="at most"):
        peek_table("p.xlsx", saved.getvalue(), 5)
