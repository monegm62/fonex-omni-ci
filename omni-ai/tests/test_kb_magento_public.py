"""Q1: Magento 2 public GraphQL catalogue sync (no integration token)."""

import json
from collections.abc import Callable, Iterator
from pathlib import Path
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.auth import AuthenticatedActor, get_current_actor
from app.config import Settings, get_settings
from app.db import get_session
from app.kb import stores
from app.kb.sync import run_kb_sync
from app.main import app
from app.models import KbRow, KbSource
from app.routers.knowledge_base import get_sync_runner
from app.workspace import WorkspaceActor, get_access_client

BASE = "https://store.test"
FIXTURE = Path(__file__).parent / "fixtures" / "magento_graphql_pages.json"
Handler = Callable[[httpx.Request], httpx.Response]


def _h(workspace: int) -> dict[str, str]:
    return {"X-Omni-Workspace-Id": str(workspace)}


def _fixture_pages() -> dict[str, Any]:
    return dict(json.loads(FIXTURE.read_text(encoding="utf-8")))


@pytest.fixture()
def client(db: Session, tmp_path: Path) -> Iterator[TestClient]:
    members = {1: "admin", 2: "supervisor", 3: "admin"}

    class _Access:
        def resolve(self, actor: AuthenticatedActor, workspace_id: int) -> WorkspaceActor | None:
            role = members.get(workspace_id)
            return WorkspaceActor(workspace_id, 42, role, actor.email) if role else None

    settings = Settings(omni_ai_data_dir=str(tmp_path), omni_ai_product_name="Acme Desk")
    app.dependency_overrides[get_current_actor] = lambda: AuthenticatedActor(
        "sub-1", "admin@demo.local", "admin"
    )
    app.dependency_overrides[get_access_client] = lambda: _Access()
    app.dependency_overrides[get_session] = lambda: db
    app.dependency_overrides[get_settings] = lambda: settings
    app.dependency_overrides[get_sync_runner] = lambda: (
        lambda task_id: run_kb_sync(
            db, task_id, str(tmp_path), product_name=settings.omni_ai_product_name
        )
    )
    yield TestClient(app)
    app.dependency_overrides.clear()


@pytest.fixture()
def store(monkeypatch: pytest.MonkeyPatch) -> Callable[[Handler], list[httpx.Request]]:
    def install(handler: Handler) -> list[httpx.Request]:
        seen: list[httpx.Request] = []

        def record(request: httpx.Request) -> httpx.Response:
            seen.append(request)
            return handler(request)

        monkeypatch.setattr(
            stores, "store_client", lambda: httpx.Client(transport=httpx.MockTransport(record))
        )
        return seen

    return install


def _rows(db: Session, source_id: int) -> list[dict[str, Any]]:
    query = select(KbRow).where(KbRow.kb_source_id == source_id).order_by(KbRow.id)
    return [row.cols for row in db.scalars(query)]


def _allow_sync(db: Session, source_id: int) -> None:
    source = db.get(KbSource, source_id)
    assert source is not None
    source.sync_started_at = None
    db.commit()


def _create_public(client: TestClient, workspace: int = 1, **extra: Any) -> dict[str, Any]:
    body = {"name": "Public Magento", "base_url": BASE, **extra}
    resp = client.post("/v1/knowledge-bases/magento", json=body, headers=_h(workspace))
    assert resp.status_code == 201, resp.text
    return dict(resp.json())


def test_public_magento_uses_graphql_without_authorization_and_maps_fields(
    client: TestClient,
    db: Session,
    store: Callable[[Handler], list[httpx.Request]],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    pages = _fixture_pages()
    monkeypatch.setattr(stores, "MAGENTO_GRAPHQL_PAGE_SIZE", 2)
    monkeypatch.setattr(stores, "_sleep", lambda _s: None)

    def handler(req: httpx.Request) -> httpx.Response:
        assert req.method == "POST"
        assert str(req.url) == f"{BASE}/graphql"
        payload = json.loads(req.content)
        page = payload["variables"]["currentPage"]
        return httpx.Response(200, json=pages[f"page{page}"])

    seen = store(handler)
    created = _create_public(client, store_view="ar", exclude_out_of_stock=False)

    assert created["access_token_set"] is False
    assert created["options"]["store_view"] == "ar"
    assert created["sync_status"] == "synced"
    assert len(seen) == 2
    for req in seen:
        assert "authorization" not in {k.lower() for k in req.headers}
        assert req.headers["store"] == "ar"
        ua = req.headers["user-agent"]
        assert "catalogue-sync" in ua
        assert "Mozilla" not in ua and "Chrome" not in ua

    rows = _rows(db, created["id"])
    assert [r["sku"] for r in rows] == ["DRILL-100", "CABLE-0", "MAT-200"]
    assert rows[0]["price"] == 1499.5
    assert rows[0]["currency"] == "EGP"
    assert "script" not in rows[0]["description"].lower()
    assert rows[0]["url"] == f"{BASE}/cordless-drill-18v.html"
    assert rows[0]["image"] == "https://cdn.shop.test/media/drill-100.jpg"
    assert rows[0]["in_stock"] == "yes"
    # Zero and missing prices stay empty (None in RangeColumn), never 0 / "0".
    assert rows[1]["price"] is None
    assert rows[2]["price"] is None
    assert rows[2]["in_stock"] == "no"
    assert rows[1]["url"] == f"{BASE}/usb-cable.html"


def test_public_magento_defaults_store_header_and_uses_product_name_user_agent(
    client: TestClient,
    store: Callable[[Handler], list[httpx.Request]],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    pages = _fixture_pages()
    monkeypatch.setattr(stores, "_sleep", lambda _s: None)
    seen = store(lambda _r: httpx.Response(200, json=pages["page2"]))
    created = _create_public(client, exclude_out_of_stock=False)

    assert created["sync_status"] == "synced"
    assert seen[0].headers["store"] == "default"
    assert seen[0].headers["user-agent"] == "Acme Desk catalogue-sync"
    body = json.loads(seen[0].content)
    assert body["variables"]["pageSize"] == 100


def test_token_magento_keeps_rest_path_with_bearer_header(
    client: TestClient,
    store: Callable[[Handler], list[httpx.Request]],
) -> None:
    def handler(req: httpx.Request) -> httpx.Response:
        assert req.method == "GET"
        assert req.headers["authorization"] == "Bearer tok-demo-123"
        if req.url.path.endswith(("/V1/products-render-info", "/V1/store/storeConfigs")):
            return httpx.Response(404)
        assert req.url.path == "/rest/V1/products"
        return httpx.Response(
            200,
            json={
                "total_count": 1,
                "items": [
                    {
                        "id": 1,
                        "sku": "R-1",
                        "name": "REST Item",
                        "price": 50,
                        "status": 1,
                        "custom_attributes": [{"attribute_code": "url_key", "value": "rest-item"}],
                        "extension_attributes": {"stock_item": {"is_in_stock": True}},
                    }
                ],
            },
        )

    seen = store(handler)
    created = _create_public(client, access_token="tok-demo-123")
    assert created["access_token_set"] is True
    assert created["sync_status"] == "synced"
    assert len([r for r in seen if r.url.path == "/rest/V1/products"]) == 1


@pytest.mark.parametrize(
    "response",
    [
        httpx.Response(401, text="Unauthorized"),
        httpx.Response(403, text="Forbidden"),
        httpx.Response(429, text="Too Many Requests"),
        httpx.Response(200, text="<html><title>Just a moment...</title>cf-challenge</html>"),
    ],
)
def test_public_block_or_challenge_stops_and_keeps_old_rows(
    client: TestClient,
    db: Session,
    store: Callable[[Handler], list[httpx.Request]],
    monkeypatch: pytest.MonkeyPatch,
    response: httpx.Response,
) -> None:
    pages = _fixture_pages()
    monkeypatch.setattr(stores, "_sleep", lambda _s: None)
    store(lambda _r: httpx.Response(200, json=pages["page1"]))
    created = _create_public(client, exclude_out_of_stock=False)
    assert len(_rows(db, created["id"])) == 2

    _allow_sync(db, created["id"])
    store(lambda _r: response)
    failed = client.post(f"/v1/knowledge-bases/{created['id']}/sync", headers=_h(1)).json()
    assert failed["status"] == "failed"
    assert "administrator" in failed["error"].lower()
    assert "token" in failed["error"].lower()
    assert len(_rows(db, created["id"])) == 2


def test_public_second_page_failure_keeps_old_rows(
    client: TestClient,
    db: Session,
    store: Callable[[Handler], list[httpx.Request]],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    pages = _fixture_pages()
    monkeypatch.setattr(stores, "MAGENTO_GRAPHQL_PAGE_SIZE", 2)
    monkeypatch.setattr(stores, "_sleep", lambda _s: None)
    store(lambda _r: httpx.Response(200, json=pages["page2"]))
    created = _create_public(client, exclude_out_of_stock=False)
    assert len(_rows(db, created["id"])) == 1

    _allow_sync(db, created["id"])

    def flaky(req: httpx.Request) -> httpx.Response:
        page = json.loads(req.content)["variables"]["currentPage"]
        return httpx.Response(200, json=pages["page1"]) if page == 1 else httpx.Response(500)

    store(flaky)
    failed = client.post(f"/v1/knowledge-bases/{created['id']}/sync", headers=_h(1)).json()
    assert failed["status"] == "failed"
    assert len(_rows(db, created["id"])) == 1
    assert _rows(db, created["id"])[0]["sku"] == "MAT-200"


def test_public_repeating_last_page_forever_terminates(
    client: TestClient,
    db: Session,
    store: Callable[[Handler], list[httpx.Request]],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    pages = _fixture_pages()
    monkeypatch.setattr(stores, "MAGENTO_GRAPHQL_PAGE_SIZE", 2)
    monkeypatch.setattr(stores, "_sleep", lambda _s: None)
    always_page1 = {
        "data": {
            "products": {
                "total_count": 9999,
                "page_info": {"current_page": 1, "page_size": 2, "total_pages": 5000},
                "items": pages["page1"]["data"]["products"]["items"],
            }
        }
    }
    seen = store(lambda _r: httpx.Response(200, json=always_page1))
    created = _create_public(client, exclude_out_of_stock=False)
    assert created["sync_status"] == "synced"
    assert len(seen) == 2
    assert len(_rows(db, created["id"])) == 2


def test_public_rate_limits_to_one_request_per_second_without_real_sleep(
    client: TestClient,
    store: Callable[[Handler], list[httpx.Request]],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    pages = _fixture_pages()
    monkeypatch.setattr(stores, "MAGENTO_GRAPHQL_PAGE_SIZE", 2)
    now = 100.0
    slept: list[float] = []

    def fake_clock() -> float:
        return now

    def fake_sleep(seconds: float) -> None:
        nonlocal now
        slept.append(seconds)
        now += seconds

    monkeypatch.setattr(stores, "monotonic", fake_clock)
    monkeypatch.setattr(stores, "_sleep", fake_sleep)

    def handler(req: httpx.Request) -> httpx.Response:
        page = json.loads(req.content)["variables"]["currentPage"]
        return httpx.Response(200, json=pages[f"page{page}"])

    store(handler)
    _create_public(client, exclude_out_of_stock=False)
    assert slept == [1.0]


def test_public_never_follows_redirects_and_validates_store_view_and_permissions(
    client: TestClient,
    store: Callable[[Handler], list[httpx.Request]],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    pages = _fixture_pages()
    monkeypatch.setattr(stores, "_sleep", lambda _s: None)
    store(lambda _r: httpx.Response(302, headers={"Location": "https://other.test/graphql?k=sec"}))
    redir = _create_public(client)
    assert redir["sync_error"] == "The store redirects to other.test; use that address"
    assert "sec" not in redir["sync_error"]

    bad_view = client.post(
        "/v1/knowledge-bases/magento",
        json={"name": "Bad", "base_url": BASE, "store_view": "ar/../../x"},
        headers=_h(1),
    )
    assert bad_view.status_code == 422

    store(lambda _r: httpx.Response(200, json=pages["page2"]))
    created = _create_public(client, exclude_out_of_stock=False)
    # Changing URL without token succeeds for a public source (no stored token to leak).
    moved = client.put(
        f"/v1/knowledge-bases/{created['id']}",
        json={"base_url": "https://store2.test", "store_view": "en"},
        headers=_h(1),
    )
    assert moved.status_code == 200
    assert moved.json()["options"]["store_view"] == "en"
    assert moved.json()["needs_resync"] is True

    # Workspace isolation and non-Admin refusal.
    assert client.get(f"/v1/knowledge-bases/{created['id']}", headers=_h(3)).status_code == 404
    assert (
        client.put(
            f"/v1/knowledge-bases/{created['id']}", json={"name": "No"}, headers=_h(2)
        ).status_code
        == 403
    )


def test_public_magento_refuses_internal_addresses_in_production() -> None:
    from fastapi import HTTPException

    from app.net import check_public_https

    for internal in ("https://localhost", "https://10.0.0.5", "https://192.168.1.10"):
        with pytest.raises(HTTPException) as exc_info:
            check_public_https(internal, production=True, label="Store URL")
        assert exc_info.value.status_code == 422
