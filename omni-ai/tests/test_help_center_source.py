"""The help centre as a Knowledge Base source (feature 15)."""

from collections.abc import Iterator
from datetime import UTC, datetime

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

from app import service_token
from app.auth import AuthenticatedActor, get_current_actor
from app.config import Settings, get_settings
from app.core_client import OmniCoreClient
from app.db import get_session
from app.kb import help_center, sync
from app.main import app
from app.models import KbChunk, KbSource
from app.routers.knowledge_base import get_sync_runner
from app.workspace import WorkspaceActor, get_access_client

SECRET = "help-center-test-secret-0123456789abcdef"  # noqa: S105
ARTICLES = [{"id": 1, "title": "Returns", "url": "/help/acme/a/1", "text": "Send it back."}]


class _Answer:
    status_code = 200

    def __init__(self, articles: list[dict[str, object]], after: int | None = None) -> None:
        self._articles, self._after = articles, after

    def json(self) -> dict[str, object]:
        return {"articles": self._articles, "next": self._after}


@pytest.fixture()
def articles(monkeypatch: pytest.MonkeyPatch) -> list[dict[str, object]]:
    rows: list[dict[str, object]] = list(ARTICLES)
    monkeypatch.setattr(OmniCoreClient, "get", lambda *_a, **_k: _Answer(rows))
    return rows


@pytest.fixture()
def client(db: Session) -> Iterator[TestClient]:
    members = {1: "admin", 2: "supervisor"}

    class _Access:
        def resolve(self, actor: AuthenticatedActor, workspace_id: int) -> WorkspaceActor | None:
            role = members.get(workspace_id)
            return WorkspaceActor(workspace_id, 42, role, actor.email) if role else None

    app.dependency_overrides[get_current_actor] = lambda: AuthenticatedActor("s", "a@demo.local")
    app.dependency_overrides[get_access_client] = lambda: _Access()
    app.dependency_overrides[get_session] = lambda: db
    app.dependency_overrides[get_settings] = lambda: Settings(omni_service_token_secret=SECRET)
    app.dependency_overrides[get_sync_runner] = lambda: (
        lambda task_id: sync.run_help_center_sync(db, task_id)
    )
    yield TestClient(app)
    app.dependency_overrides.clear()


def _switch(client: TestClient, enabled: bool, workspace: int = 1) -> int:
    return client.put(
        "/v1/help-center-source",
        json={"enabled": enabled},
        headers={"X-Omni-Workspace-Id": str(workspace)},
    ).status_code


def _text(db: Session) -> str:
    return " ".join(db.scalars(select(KbChunk.text)).all())


def _changed(client: TestClient, account_id: int = 1) -> int:
    token = service_token.issue(
        SECRET, issuer="omni-core", audience="omni-ai", account_id=account_id
    )
    headers = {"Authorization": f"Bearer {token}"}
    return client.post("/v1/runtime/help-articles", headers=headers).status_code


def test_the_switch_adds_one_source_and_removes_it(
    client: TestClient, db: Session, articles: list[dict[str, object]]
) -> None:
    assert _switch(client, True, workspace=2) == 403
    assert _switch(client, True) == 200
    assert _switch(client, True) == 200
    source = db.scalars(select(KbSource)).one()
    assert (source.kind, source.agent_desktop, source.sync_status) == (
        "help_center",
        True,
        "synced",
    )
    assert "Send it back." in _text(db) and "/help/acme/a/1" in _text(db)

    assert _switch(client, False) == 200
    assert db.scalars(select(KbSource)).all() == []


def test_a_changed_article_is_read_again_only_while_the_switch_is_on(
    client: TestClient, db: Session, articles: list[dict[str, object]]
) -> None:
    assert _changed(client) == 202
    assert db.scalars(select(KbSource)).all() == []

    _switch(client, True)
    articles.clear()  # unpublished, or now for the team only
    assert _changed(client) == 202
    assert _text(db) == ""
    assert help_center.find(db, 1) is not None


def test_unchanged_articles_are_not_loaded_again(
    client: TestClient,
    db: Session,
    articles: list[dict[str, object]],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    loaded: list[str] = []
    load = sync.load_document

    def counting(*args: object) -> int:
        loaded.append(str(args[2]))
        return load(*args)  # type: ignore[arg-type]

    monkeypatch.setattr(sync, "load_document", counting)
    _switch(client, True)
    assert _changed(client) == 202
    assert len(loaded) == 1

    articles[0] = {**ARTICLES[0], "text": "Keep the receipt."}
    assert _changed(client) == 202
    assert len(loaded) == 2 and "Keep the receipt." in _text(db)


def test_an_older_sync_never_writes_an_unpublished_article_back(
    client: TestClient, db: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(OmniCoreClient, "get", lambda *_a, **_k: _Answer([]))
    _switch(client, True)
    source = help_center.find(db, 1)
    assert source is not None

    def new_task() -> int:
        task = sync.new_sync_task(db, source, datetime.now(UTC))
        db.commit()
        return task.id

    def answer_late(*_a: object, **_k: object) -> _Answer:
        # While this sync waits, the article is unpublished and a newer sync runs to its end.
        monkeypatch.setattr(OmniCoreClient, "get", lambda *_a, **_k: _Answer([]))
        sync.run_help_center_sync(db, new_task())
        return _Answer(ARTICLES)

    older = new_task()
    monkeypatch.setattr(OmniCoreClient, "get", answer_late)
    sync.run_help_center_sync(db, older)
    assert "Send it back." not in _text(db)


def test_every_batch_of_articles_is_read(
    client: TestClient, db: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    second = {"id": 2, "title": "Delivery", "url": None, "text": "Two days."}

    def get(*_a: object, **kwargs: object) -> _Answer:
        if kwargs.get("params") == {"after_id": 1}:
            return _Answer([second])
        return _Answer(ARTICLES, after=1)

    monkeypatch.setattr(OmniCoreClient, "get", get)
    _switch(client, True)
    assert "Send it back." in _text(db) and "Two days." in _text(db)
