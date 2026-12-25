"""Knowledge Base store sources: Shopify ``products.json`` and Magento 2 REST (S3).

The stores are faked at the HTTP transport (``httpx.MockTransport``) and syncs run inline,
so these tests go through the API and the worker exactly as production does, minus Celery.
"""

from collections.abc import Callable, Iterator
from datetime import UTC, datetime, timedelta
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
from app.kb.sync import queue_due_syncs, run_kb_sync
from app.main import app
from app.models import AiTask, KbRow, KbSource
from app.routers.knowledge_base import get_sync_runner
from app.workspace import WorkspaceActor, get_access_client

FEED = "https://shop.example.com/products.json"
PRODUCTS_JSON = "URL must be a direct link to /products.json (e.g. https://store.com/products.json)"
PRODUCT_TYPES = (
    "Stores with more than 50 product types should turn off product type filtering "
    "to avoid sync failures."
)
Handler = Callable[[httpx.Request], httpx.Response]


@pytest.fixture()
def data_dir(tmp_path: Path) -> Path:
    return tmp_path


@pytest.fixture()
def client(db: Session, data_dir: Path) -> Iterator[TestClient]:
    members = {1: "admin", 2: "supervisor", 3: "admin"}

    class _Access:
        def resolve(self, actor: AuthenticatedActor, workspace_id: int) -> WorkspaceActor | None:
            role = members.get(workspace_id)
            return WorkspaceActor(workspace_id, 42, role, actor.email) if role else None

    access = _Access()
    settings = Settings(omni_ai_data_dir=str(data_dir))
    app.dependency_overrides[get_current_actor] = lambda: AuthenticatedActor(
        "sub-1", "admin@demo.local", "admin"
    )
    app.dependency_overrides[get_access_client] = lambda: access
    app.dependency_overrides[get_session] = lambda: db
    app.dependency_overrides[get_settings] = lambda: settings
    app.dependency_overrides[get_sync_runner] = lambda: (
        lambda task_id: run_kb_sync(db, task_id, str(data_dir))
    )
    yield TestClient(app)
    app.dependency_overrides.clear()


@pytest.fixture()
def store(monkeypatch: pytest.MonkeyPatch) -> Callable[[Handler], list[httpx.Request]]:
    """Serves every store call with ``handler``; returns the list of requests it received."""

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


def _h(workspace: int) -> dict[str, str]:
    return {"X-Omni-Workspace-Id": str(workspace)}


def product(
    i: int, *, kind: str = "Laptops", available: bool = True, prices: tuple[str, ...] = ("100.00",)
) -> dict[str, Any]:
    return {
        "id": i,
        "title": f"Laptop {i}",
        "handle": f"laptop-{i}",
        "body_html": "<p>Fast&nbsp;<b>laptop</b></p><script>track()</script>",
        "vendor": "Acme",
        "product_type": kind,
        "tags": ["sale", "new"],
        "variants": [{"price": p, "available": available} for p in prices],
        "images": [{"src": f"https://cdn.example.com/{i}.jpg"}],
    }


def shopify(products: list[dict[str, Any]]) -> Handler:
    def handler(request: httpx.Request) -> httpx.Response:
        assert request.url.path == "/products.json"
        limit, page = int(request.url.params["limit"]), int(request.url.params["page"])
        return httpx.Response(200, json={"products": products[(page - 1) * limit : page * limit]})

    return handler


def _create_shopify(client: TestClient, workspace: int = 1, **fields: Any) -> dict[str, Any]:
    body = {"name": "Store", "url": FEED, **fields}
    response = client.post("/v1/knowledge-bases/shopify", json=body, headers=_h(workspace))
    assert response.status_code == 201, response.text
    result: dict[str, Any] = response.json()
    return result


def _rows(db: Session, source_id: int) -> list[dict[str, Any]]:
    query = select(KbRow).where(KbRow.kb_source_id == source_id).order_by(KbRow.id)
    return [row.cols for row in db.scalars(query)]


def _source(db: Session, source_id: int) -> KbSource:
    source = db.get(KbSource, source_id)
    assert source is not None
    db.refresh(source)
    return source


def _allow_sync(db: Session, source_id: int) -> None:
    """Skips the 10-minute cool-down."""
    _source(db, source_id).sync_started_at = None
    db.commit()


def _utc(value: datetime | None) -> datetime:
    assert value is not None
    return value if value.tzinfo else value.replace(tzinfo=UTC)


def _close_to(value: datetime | None, expected: datetime) -> bool:
    return abs(_utc(value) - expected) < timedelta(minutes=1)


# --- Shopify ---------------------------------------------------------------------------------


def test_a_shopify_source_reads_pages_until_a_short_one(
    client: TestClient, db: Session, store: Callable[[Handler], list[httpx.Request]]
) -> None:
    requests = store(shopify([product(i) for i in range(1, 301)]))
    created = _create_shopify(client, description="Our catalogue")

    assert [r.url.params["page"] for r in requests] == ["1", "2"]  # 250 + 50: the end
    assert {r.url.params["limit"] for r in requests} == {"250"}
    assert created["kind"] == "shopify" and created["structured"] is True
    assert created["task"]["status"] == "completed" and created["sync_status"] == "synced"
    assert created["item_count"] == 300 and created["periodic_sync"] is True
    assert created["options"] == {
        "url": FEED,
        "exclude_out_of_stock": True,
        "append_utm": False,
        "product_type_filter": True,
        "variant_price_filter": True,
    }
    assert created["column_config"] == {
        "embedding_columns": ["search_text", "title", "description", "tags", "vendor"],
        "enum_columns": [{"column": "product_type", "whitespace_mode": "trim"}],
        "range_columns": [{"column": "price"}],
        "skip_columns": [],
    }
    first_shopify = _rows(db, created["id"])[0]
    for k, v in {
        "title": "Laptop 1",
        "description": "Fast laptop",
        "vendor": "Acme",
        "tags": "sale, new",
        "product_type": "Laptops",
        "price": 100.0,
        "available": "yes",
        "url": "https://shop.example.com/products/laptop-1",
        "image": "https://cdn.example.com/1.jpg",
    }.items():
        assert first_shopify[k] == v
    source = _source(db, created["id"])
    assert source.options["match_values"] == {"product_type": ["Laptops"]}
    assert _close_to(source.next_sync_at, datetime.now(UTC) + timedelta(days=1))
    assert _close_to(datetime.fromisoformat(created["next_sync_at"]), _utc(source.next_sync_at))


def test_out_of_stock_products_are_left_out_unless_the_admin_keeps_them(
    client: TestClient, db: Session, store: Callable[[Handler], list[httpx.Request]]
) -> None:
    store(shopify([product(1), product(2, available=False)]))
    excluded = _create_shopify(client)
    assert [r["title"] for r in _rows(db, excluded["id"])] == ["Laptop 1"]
    kept = _create_shopify(client, exclude_out_of_stock=False)
    assert [(r["title"], r["available"]) for r in _rows(db, kept["id"])] == [
        ("Laptop 1", "yes"),
        ("Laptop 2", "no"),
    ]


def test_utm_tags_and_the_lowest_variant_price(
    client: TestClient, db: Session, store: Callable[[Handler], list[httpx.Request]]
) -> None:
    store(shopify([product(1, prices=("30.00", "12.50", "n/a"))]))
    plain = _rows(db, _create_shopify(client)["id"])[0]
    tagged = _rows(db, _create_shopify(client, append_utm=True)["id"])[0]
    assert plain["url"] == "https://shop.example.com/products/laptop-1"
    assert tagged["url"] == (
        "https://shop.example.com/products/laptop-1?utm_source=fonex&utm_medium=chat"
    )
    assert tagged["price"] == 12.5


def test_turning_the_filters_off_makes_type_and_price_readonly(
    client: TestClient, db: Session, store: Callable[[Handler], list[httpx.Request]]
) -> None:
    store(shopify([product(1)]))
    created = _create_shopify(client, product_type_filter=False, variant_price_filter=False)
    assert created["column_config"]["enum_columns"] == []
    assert created["column_config"]["range_columns"] == []
    row = _rows(db, created["id"])[0]
    assert row["price"] == "100.00" and row["product_type"] == "Laptops"


def test_more_than_50_product_types_fail_unless_type_filtering_is_off(
    client: TestClient, db: Session, store: Callable[[Handler], list[httpx.Request]]
) -> None:
    store(shopify([product(i, kind=f"Type {i}") for i in range(51)]))
    failed = _create_shopify(client)
    assert failed["sync_status"] == "failed" and failed["sync_error"] == PRODUCT_TYPES
    assert failed["task"]["error"] == PRODUCT_TYPES and failed["item_count"] == 0
    assert _close_to(_source(db, failed["id"]).next_sync_at, datetime.now(UTC) + timedelta(hours=1))
    assert _create_shopify(client, product_type_filter=False)["item_count"] == 51


@pytest.mark.parametrize(
    "url",
    [
        "https://shop.example.com/collections/all",
        "https://shop.example.com/products.json?limit=5",
        "ftp://shop.example.com/products.json",
        "shop.example.com/products.json",
    ],
)
def test_the_store_url_must_be_a_direct_products_json_link(client: TestClient, url: str) -> None:
    response = client.post(
        "/v1/knowledge-bases/shopify", json={"name": "S", "url": url}, headers=_h(1)
    )
    assert response.status_code == 422 and response.json()["detail"] == PRODUCTS_JSON


def _prod_settings(monkeypatch: pytest.MonkeyPatch) -> None:
    import socket

    def resolve(host, *args, **kwargs):  # type: ignore[no-untyped-def]
        ip = "10.0.0.9" if host == "intranet.example.com" else "93.184.216.34"
        return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", (ip, 443))]

    monkeypatch.setattr(socket, "getaddrinfo", resolve)
    monkeypatch.setenv("OMNI_SECRETS_KEY", "prod-key")
    prod = Settings(
        app_env="production",
        omni_oidc_issuer="https://auth.example.test/realms/x",
        omni_oidc_jwks_url="https://auth.example.test/certs",
        omni_oidc_client_id="omni-web",
        omni_service_token_secret="s" * 32,
    )
    app.dependency_overrides[get_settings] = lambda: prod


def test_production_needs_a_public_https_store(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    _prod_settings(monkeypatch)
    for url in (
        "http://shop.example.com/products.json",
        "https://10.0.0.5/products.json",
        "https://intranet.example.com/products.json",
    ):
        response = client.post(
            "/v1/knowledge-bases/shopify", json={"name": "S", "url": url}, headers=_h(1)
        )
        assert response.status_code == 422, url
        assert response.json()["detail"].startswith("Shopify store URL must")
    magento = client.post(
        "/v1/knowledge-bases/magento",
        json={"name": "M", "base_url": "https://10.0.0.5", "access_token": "t-1"},
        headers=_h(1),
    )
    assert magento.status_code == 422


def _raise_connect_error(request: httpx.Request) -> httpx.Response:
    raise httpx.ConnectError("refused", request=request)


@pytest.mark.parametrize(
    ("answer", "message"),
    [
        (
            lambda r: httpx.Response(301, headers={"Location": "https://shop.example.com/p"}),
            "The store redirects to shop.example.com; use that address",
        ),
        (lambda r: httpx.Response(404), PRODUCTS_JSON),
        (lambda r: httpx.Response(200, text="<html>store</html>"), PRODUCTS_JSON),
        (lambda r: httpx.Response(200, json={"items": []}), PRODUCTS_JSON),
        (
            lambda r: httpx.Response(503),
            "The store answered with an error (HTTP 503); try again later",
        ),
        (_raise_connect_error, "The store could not be reached; try again later"),
        (lambda r: httpx.Response(200, json={"products": []}), "The store returned no products"),
    ],
)
def test_a_failed_store_fetch_keeps_the_old_rows(
    client: TestClient,
    db: Session,
    data_dir: Path,
    store: Callable[[Handler], list[httpx.Request]],
    answer: Handler,
    message: str,
) -> None:
    store(shopify([product(1), product(2)]))
    created = _create_shopify(client)
    _allow_sync(db, created["id"])
    store(answer)
    response = client.post(f"/v1/knowledge-bases/{created['id']}/sync", headers=_h(1))
    assert response.status_code == 202 and response.json()["status"] == "failed"
    source = _source(db, created["id"])
    assert source.sync_status == "failed" and source.sync_error == message
    assert len(_rows(db, created["id"])) == 2 and source.item_count == 2
    assert source.options["match_values"] == {"product_type": ["Laptops"]}
    assert not list(data_dir.glob("**/*.upload"))  # store syncs never stage a file


def test_paging_stops_on_a_short_or_repeated_page_and_has_a_ceiling(
    client: TestClient,
    store: Callable[[Handler], list[httpx.Request]],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # A short page is the last one.
    requests = store(lambda r: httpx.Response(200, json={"products": [product(1), product(2)]}))
    assert _create_shopify(client)["item_count"] == 2 and len(requests) == 1

    # A server that ignores ?page= answers the same full page every time: stop, load once.
    monkeypatch.setattr(stores, "SHOPIFY_PAGE_SIZE", 2)
    requests = store(lambda r: httpx.Response(200, json={"products": [product(1), product(2)]}))
    assert _create_shopify(client)["item_count"] == 2 and len(requests) == 2

    # Exactly MAX_PAGES full pages and nothing after them: every product is loaded.
    monkeypatch.setattr(stores, "MAX_PAGES", 2)
    monkeypatch.setattr(stores, "SHOPIFY_PAGE_SIZE", 1)
    store(shopify([product(1), product(2)]))
    assert _create_shopify(client)["item_count"] == 2

    # Products after the ceiling: the sync fails rather than load a cut catalogue.
    store(lambda r: httpx.Response(200, json={"products": [product(int(r.url.params["page"]))]}))
    failed = _create_shopify(client)
    assert failed["sync_status"] == "failed" and "more than 2 pages" in failed["sync_error"]


def test_an_oversized_store_answer_fails_the_sync(
    client: TestClient,
    store: Callable[[Handler], list[httpx.Request]],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(stores, "MAX_RESPONSE_BYTES", 1000)
    store(lambda r: httpx.Response(200, json={"products": [product(i) for i in range(20)]}))
    failed = _create_shopify(client)
    assert failed["sync_error"] == "The store's answer is larger than 20 MB"


# --- Magento ---------------------------------------------------------------------------------

BASE = "https://magento.example.com"
TOKEN = "mg-integration-token-5f2a9c"


def magento_item(i: int, *, status: int = 1, in_stock: bool | None = True) -> dict[str, Any]:
    item: dict[str, Any] = {
        "id": i,
        "sku": f"SKU-{i}",
        "name": f"Phone {i}",
        "price": 10.0,
        "status": status,
        "custom_attributes": [
            {"attribute_code": "description", "value": "<p>Big <i>screen</i></p>"},
            {"attribute_code": "url_key", "value": f"phone-{i}"},
            {"attribute_code": "image", "value": f"/p/h/phone-{i}.jpg"},
        ],
    }
    if in_stock is not None:
        item["extension_attributes"] = {"stock_item": {"is_in_stock": in_stock}}
    return item


def magento(items: list[dict[str, Any]], *, token: str = TOKEN, total: bool = True) -> Handler:
    def handler(request: httpx.Request) -> httpx.Response:
        if request.headers.get("authorization") != f"Bearer {token}":
            return httpx.Response(401, json={"message": "The consumer isn't authorized."})
        if request.url.path.endswith(("/V1/products-render-info", "/V1/store/storeConfigs")):
            return httpx.Response(404)
        assert request.url.path == "/rest/V1/products"
        size = int(request.url.params["searchCriteria[pageSize]"])
        page = int(request.url.params["searchCriteria[currentPage]"])
        page = min(page, max(1, -(-len(items) // size)))  # Magento repeats its last page
        body: dict[str, Any] = {"items": items[(page - 1) * size : page * size]}
        if total:
            body["total_count"] = len(items)
        return httpx.Response(200, json=body)

    return handler


def _create_magento(client: TestClient, workspace: int = 1, **fields: Any) -> dict[str, Any]:
    body = {"name": "Phones", "base_url": BASE + "/", "access_token": TOKEN, **fields}
    response = client.post("/v1/knowledge-bases/magento", json=body, headers=_h(workspace))
    assert response.status_code == 201, response.text
    assert TOKEN not in response.text
    result: dict[str, Any] = response.json()
    return result


def test_a_magento_source_pages_by_total_count_and_loads_enabled_products(
    client: TestClient, db: Session, store: Callable[[Handler], list[httpx.Request]]
) -> None:
    items = [magento_item(i) for i in range(1, 401)]
    items[0]["status"] = 2  # disabled
    items[1]["extension_attributes"]["stock_item"]["is_in_stock"] = False
    requests = store(magento(items))
    created = _create_magento(client)

    # 400 products in pages of 200: page 3 would repeat page 2, so total_count stops it.
    product_reqs = [r for r in requests if r.url.path == "/rest/V1/products"]
    assert [r.url.params["searchCriteria[currentPage]"] for r in product_reqs] == ["1", "2"]
    assert {r.url.params["searchCriteria[pageSize]"] for r in product_reqs} == {"200"}
    assert created["kind"] == "magento" and created["item_count"] == 398
    assert created["access_token_set"] is True
    assert created["options"] == {
        "base_url": BASE,
        "sync_interval_minutes": 60,
        "exclude_out_of_stock": True,
    }
    assert created["column_config"] == {
        "embedding_columns": ["search_text", "name", "description"],
        "enum_columns": [
            {"column": "sku", "whitespace_mode": "trim"},
            {"column": "brand", "whitespace_mode": "trim"},
            {"column": "item_type", "whitespace_mode": "trim"},
            {"column": "in_stock", "whitespace_mode": "trim"},
        ],
        "range_columns": [{"column": "price"}],
        "skip_columns": [],
    }
    first_row = _rows(db, created["id"])[0]
    for k, v in {
        "sku": "SKU-3",
        "name": "Phone 3",
        "price": 10.0,
        "description": "Big screen",
        "url": f"{BASE}/phone-3.html",
        "image": f"{BASE}/media/catalog/product/p/h/phone-3.jpg",
        "in_stock": "yes",
    }.items():
        assert first_row[k] == v
    source = _source(db, created["id"])
    assert source.credentials_enc and TOKEN not in source.credentials_enc
    assert _close_to(source.next_sync_at, datetime.now(UTC) + timedelta(minutes=60))


def test_magento_stops_on_a_short_page_and_keeps_products_of_unknown_stock(
    client: TestClient, db: Session, store: Callable[[Handler], list[httpx.Request]]
) -> None:
    items = [magento_item(i, in_stock=None) for i in range(1, 206)]
    items[0]["custom_attributes"] = [{"attribute_code": "image", "value": "no_selection"}]
    requests = store(magento(items, total=False))
    created = _create_magento(client, sync_interval_minutes=15)
    product_reqs = [r for r in requests if r.url.path == "/rest/V1/products"]
    assert len(product_reqs) == 2 and created["item_count"] == 205
    first = _rows(db, created["id"])[0]
    assert first["in_stock"] == "" and first["image"] == "" and first["url"] == ""
    assert first["description"] == ""


@pytest.mark.parametrize("status", [401, 403])
def test_a_refused_token_fails_keeps_the_rows_and_is_never_shown(
    client: TestClient,
    db: Session,
    store: Callable[[Handler], list[httpx.Request]],
    caplog: pytest.LogCaptureFixture,
    status: int,
) -> None:
    caplog.set_level("DEBUG")
    store(magento([magento_item(1), magento_item(2)]))
    created = _create_magento(client)
    _allow_sync(db, created["id"])
    store(lambda r: httpx.Response(status, text=f"denied {r.headers['authorization']}"))
    synced = client.post(f"/v1/knowledge-bases/{created['id']}/sync", headers=_h(1))
    assert synced.status_code == 202 and synced.json()["status"] == "failed"

    shown = client.get(f"/v1/knowledge-bases/{created['id']}", headers=_h(1))
    message = "The store refused the access token; enter a valid integration token"
    assert shown.json()["sync_error"] == message and synced.json()["error"] == message
    assert len(_rows(db, created["id"])) == 2
    listed = client.get("/v1/knowledge-bases", headers=_h(1))
    for text in (shown.text, synced.text, listed.text, caplog.text):
        assert TOKEN not in text


def test_magento_answers_that_are_not_a_product_list(
    client: TestClient, store: Callable[[Handler], list[httpx.Request]]
) -> None:
    for answer, message in (
        (httpx.Response(404), "The Magento REST API was not found at this address"),
        (httpx.Response(200, text="<html/>"), "The Magento REST API was not found at this address"),
        (httpx.Response(302, headers={"Location": BASE}), "The store redirects to magento"),
        (httpx.Response(200, json={"message": "x"}), "not a Magento product list"),
        (httpx.Response(500), "HTTP 500"),
        (httpx.Response(200, json={"items": [], "total_count": 0}), "returned no products"),
    ):
        store(lambda r, answer=answer: answer)  # type: ignore[misc]
        failed = _create_magento(client)
        assert failed["sync_status"] == "failed" and message in failed["sync_error"], message


def test_magento_settings_change_and_a_blank_token_keeps_the_old_one(
    client: TestClient, db: Session, store: Callable[[Handler], list[httpx.Request]]
) -> None:
    requests = store(magento([magento_item(1)]))
    created = _create_magento(client)
    url = f"/v1/knowledge-bases/{created['id']}"
    changed = client.put(
        url,
        json={"sync_interval_minutes": 30, "exclude_out_of_stock": False, "access_token": " "},
        headers=_h(1),
    )
    assert changed.status_code == 200, changed.text
    assert changed.json()["options"]["sync_interval_minutes"] == 30
    assert changed.json()["access_token_set"] is True and TOKEN not in changed.text
    source = _source(db, created["id"])
    assert _close_to(source.next_sync_at, _utc(source.synced_at) + timedelta(minutes=30))

    _allow_sync(db, created["id"])
    requests.clear()
    assert client.post(f"{url}/sync", headers=_h(1)).json()["status"] == "completed"
    assert requests[0].headers["authorization"] == f"Bearer {TOKEN}"

    # The stored token is only sent to the address it was entered for.
    moved = client.put(url, json={"base_url": "https://other.example.com"}, headers=_h(1))
    assert moved.status_code == 422 and "access token again" in moved.json()["detail"]
    same = client.put(url, json={"base_url": BASE + "/"}, headers=_h(1))
    assert same.status_code == 200
    replaced = client.put(
        url,
        json={"base_url": "https://other.example.com", "access_token": "new-token-7890"},
        headers=_h(1),
    )
    assert replaced.status_code == 200 and "new-token-7890" not in replaced.text
    requests = store(magento([magento_item(1)], token="new-token-7890"))
    _allow_sync(db, created["id"])
    assert client.post(f"{url}/sync", headers=_h(1)).json()["status"] == "completed"
    assert requests[0].url.host == "other.example.com"

    for bad in (
        {"sync_interval_minutes": 10},
        {"sync_interval_minutes": 1441},
        {"url": FEED},
        {"append_utm": True},
        {"base_url": "magento.example.com"},
        {"access_token": "x" * 2001},
    ):
        assert client.put(url, json=bad, headers=_h(1)).status_code == 422, bad
    assert client.put(url, json={"top_k": 3}, headers=_h(3)).status_code == 404
    assert client.put(url, json={"top_k": 3}, headers=_h(2)).status_code == 403


def test_shopify_settings_change_and_apply_on_the_next_sync(
    client: TestClient, db: Session, store: Callable[[Handler], list[httpx.Request]]
) -> None:
    store(shopify([product(1), product(2, available=False)]))
    created = _create_shopify(client)
    url = f"/v1/knowledge-bases/{created['id']}"
    bad = client.put(url, json={"url": "https://shop.example.com/collections"}, headers=_h(1))
    assert bad.status_code == 422 and bad.json()["detail"] == PRODUCTS_JSON
    assert client.put(url, json={"access_token": "t"}, headers=_h(1)).status_code == 422

    changed = client.put(
        url,
        json={
            "exclude_out_of_stock": False,
            "append_utm": True,
            "variant_price_filter": False,
            "periodic_sync": False,
        },
        headers=_h(1),
    ).json()
    assert changed["options"]["append_utm"] is True and changed["periodic_sync"] is False
    assert changed["next_sync_at"] is None
    assert changed["column_config"]["range_columns"] == [{"column": "price"}]  # until it syncs

    _allow_sync(db, created["id"])
    synced = client.post(f"{url}/sync", headers=_h(1))
    assert synced.status_code == 202 and synced.json()["status"] == "completed"
    after = client.get(url, headers=_h(1)).json()
    assert after["column_config"]["range_columns"] == [] and after["item_count"] == 2
    assert _rows(db, created["id"])[1]["url"].endswith("?utm_source=fonex&utm_medium=chat")
    assert after["options"]["append_utm"] is True  # the sync kept the saved settings


def test_sync_now_reads_the_store_again_under_the_same_rules(
    client: TestClient, db: Session, store: Callable[[Handler], list[httpx.Request]]
) -> None:
    store(shopify([product(1)]))
    created = _create_shopify(client)
    url = f"/v1/knowledge-bases/{created['id']}/sync"
    cooling = client.post(url, headers=_h(1))
    assert cooling.status_code == 429 and "10 minutes" in cooling.json()["detail"]

    _allow_sync(db, created["id"])
    requests = store(shopify([product(1), product(2)]))
    with_file = client.post(url, files={"file": ("p.csv", b"a\n1\n", "text/csv")}, headers=_h(1))
    assert with_file.status_code == 422 and "from its store" in with_file.json()["detail"]
    assert client.post(url, headers=_h(3)).status_code == 404
    assert client.get(f"/v1/knowledge-bases/{created['id']}", headers=_h(3)).status_code == 404
    synced = client.post(url, headers=_h(1))
    assert synced.status_code == 202 and synced.json()["status"] == "completed"
    assert len(requests) == 1 and _source(db, created["id"]).item_count == 2

    source = _source(db, created["id"])
    source.sync_status, source.sync_started_at = "syncing", None
    db.commit()
    assert client.post(url, headers=_h(1)).status_code == 409

    # A file source still needs the new file.
    document = client.post(
        "/v1/knowledge-bases",
        data={"name": "Policies"},
        files={"file": ("p.md", b"Returns within 14 days.", "text/markdown")},
        headers=_h(1),
    ).json()
    _allow_sync(db, document["id"])
    missing = client.post(f"/v1/knowledge-bases/{document['id']}/sync", headers=_h(1))
    assert missing.status_code == 422 and "Upload" in missing.json()["detail"]
    assert (
        client.put(
            f"/v1/knowledge-bases/{document['id']}", json={"url": FEED}, headers=_h(1)
        ).status_code
        == 422
    )


# --- Scheduled syncs -------------------------------------------------------------------------


def _stores_by_host() -> Handler:
    shop, mage = shopify([product(1)]), magento([magento_item(1)])

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.host == "shop.example.com":
            return shop(request)
        if request.url.host == "magento.example.com":
            return mage(request)
        return httpx.Response(500)

    return handler


def test_due_syncs_run_for_every_workspace_and_schedule_the_next_one(
    client: TestClient,
    db: Session,
    data_dir: Path,
    store: Callable[[Handler], list[httpx.Request]],
) -> None:
    store(_stores_by_host())
    shop = _create_shopify(client)["id"]
    mage = _create_magento(client, workspace=3, sync_interval_minutes=90)["id"]
    broken = _create_shopify(client, url="https://broken.example.com/products.json")["id"]
    manual = _create_shopify(client, periodic_sync=False)["id"]
    later = _create_shopify(client)["id"]
    busy = _create_shopify(client)["id"]
    document = client.post(
        "/v1/knowledge-bases",
        data={"name": "Policies"},
        files={"file": ("p.md", b"Returns within 14 days.", "text/markdown")},
        headers=_h(1),
    ).json()["id"]
    now = datetime.now(UTC)
    for source_id in (shop, mage, broken, manual, busy, document):
        _source(db, source_id).next_sync_at = now - timedelta(minutes=1)
    _source(db, later).next_sync_at = now + timedelta(hours=1)
    _source(db, busy).sync_status = "syncing"
    _source(db, document).periodic_sync = True  # files never sync on a schedule
    db.commit()

    queued = queue_due_syncs(db, lambda task_id: run_kb_sync(db, task_id, str(data_dir)))
    tasks = [db.get(AiTask, task_id) for task_id in queued]
    assert {t.target_id for t in tasks if t} == {shop, mage, broken}
    assert {t.account_id for t in tasks if t} == {1, 3}
    assert _source(db, shop).sync_status == "synced"
    assert _close_to(_source(db, shop).next_sync_at, now + timedelta(days=1))
    assert _close_to(_source(db, mage).next_sync_at, now + timedelta(minutes=90))
    assert _source(db, broken).sync_status == "failed"
    assert _close_to(_source(db, broken).next_sync_at, now + timedelta(hours=1))
    assert queue_due_syncs(db, lambda task_id: None) == []  # nothing is due any more


def test_a_due_sync_that_cannot_be_queued_is_retried_later(
    client: TestClient, db: Session, store: Callable[[Handler], list[httpx.Request]]
) -> None:
    store(shopify([product(1)]))
    source_id = _create_shopify(client)["id"]
    _source(db, source_id).next_sync_at = datetime.now(UTC) - timedelta(minutes=1)
    db.commit()

    def broker_down(_task_id: int) -> None:
        raise ConnectionError("broker down")

    [task_id] = queue_due_syncs(db, broker_down)
    task = db.get(AiTask, task_id)
    assert task is not None and task.status == "failed"
    assert task.error == "The sync could not be started; try again"
    source = _source(db, source_id)
    assert source.sync_status == "failed" and source.sync_started_at is None
    assert _close_to(source.next_sync_at, datetime.now(UTC) + timedelta(hours=1))


def test_the_celery_tasks_run_the_beat_and_the_sync(
    db: Session, store: Callable[[Handler], list[httpx.Request]], monkeypatch: pytest.MonkeyPatch
) -> None:
    from app.celery_app import celery_app
    from app.kb import tasks

    assert celery_app.conf.beat_schedule["kb-sync-due"] == {
        "task": "omni_ai.kb_sync_due",
        "schedule": 300.0,
        "options": {"expires": 240},
    }
    store(shopify([product(1)]))
    source = KbSource(
        account_id=1,
        kind="shopify",
        name="Store",
        structured=True,
        options={"url": FEED, "exclude_out_of_stock": True},
        periodic_sync=True,
        sync_status="synced",
        next_sync_at=datetime.now(UTC) - timedelta(minutes=1),
    )
    db.add(source)
    db.commit()
    monkeypatch.setattr(tasks, "_session_factory", lambda: lambda: db)
    queued: list[int] = []
    monkeypatch.setattr(tasks, "enqueue_kb_sync", queued.append)

    assert tasks.kb_sync_due() == 1 and len(queued) == 1
    tasks.kb_sync(queued[0])
    synced = _source(db, source.id)
    assert synced.sync_status == "synced" and synced.item_count == 1


def test_a_source_deleted_before_its_sync_runs_fails_the_task(
    client: TestClient, db: Session, store: Callable[[Handler], list[httpx.Request]]
) -> None:
    from app.kb.sync import new_sync_task, run_store_sync

    store(shopify([product(1)]))
    source = _source(db, _create_shopify(client)["id"])
    task = new_sync_task(db, source, datetime.now(UTC))
    db.commit()
    client.delete(f"/v1/knowledge-bases/{source.id}", headers=_h(1))
    run_store_sync(db, task.id)
    db.refresh(task)
    assert task.status == "failed" and task.error == "The source was deleted"
    run_store_sync(db, task.id)  # a finished task is not run again
    assert task.status == "failed"


def test_the_beat_restarts_a_sync_stuck_for_30_minutes(
    client: TestClient, db: Session, store: Callable[[Handler], list[httpx.Request]]
) -> None:
    from app.kb.sync import claim_due_sources

    store(shopify([product(1)]))
    source_id = _create_shopify(client)["id"]
    now = datetime.now(UTC)
    stuck = AiTask(account_id=1, kind="kb_sync", target_id=source_id, status="queued")
    db.add(stuck)
    source = _source(db, source_id)
    source.next_sync_at = now - timedelta(minutes=1)
    source.sync_status, source.sync_started_at = "syncing", now - timedelta(minutes=10)
    db.commit()
    assert claim_due_sources(db, now) == []
    source.sync_started_at = now - timedelta(minutes=31)
    db.commit()
    [task] = claim_due_sources(db, now)
    db.commit()
    db.refresh(stuck)
    assert task.target_id == source_id and task.id != stuck.id
    assert stuck.status == "failed" and stuck.error == "Stopped: a newer sync started"


def test_the_store_worker_skips_a_replaced_task_and_holds_no_transaction(
    client: TestClient,
    db: Session,
    store: Callable[[Handler], list[httpx.Request]],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from app.kb import sync

    store(shopify([product(1)]))
    source = _source(db, _create_shopify(client)["id"])
    older = AiTask(account_id=1, kind="kb_sync", target_id=source.id, status="queued")
    newer = AiTask(account_id=1, kind="kb_sync", target_id=source.id, status="queued")
    db.add_all([older, newer])
    db.commit()
    requests = store(shopify([product(1), product(2)]))
    sync.run_store_sync(db, older.id)
    assert requests == [] and older.status == "queued"

    idle: list[bool] = []
    real_load = sync.load_table

    def embed_for(_account: int) -> None:
        db.scalar(select(KbSource.id))  # like reading the workspace's settings

    def spy(*args: Any, **kwargs: Any) -> int:
        idle.append(not db.in_transaction())
        return real_load(*args, **kwargs)

    monkeypatch.setattr(sync, "load_table", spy)
    sync.run_store_sync(db, newer.id, embed_for)
    assert idle == [True] and newer.status == "completed"


def test_a_store_source_deleted_during_its_sync_ends_the_task_failed(
    client: TestClient, db: Session, store: Callable[[Handler], list[httpx.Request]]
) -> None:
    from sqlalchemy import delete

    from app.kb.sync import new_sync_task, run_store_sync

    store(shopify([product(1)]))
    source = _source(db, _create_shopify(client)["id"])
    task = new_sync_task(db, source, datetime.now(UTC))
    db.commit()

    def embed_for(_account: int) -> None:
        db.execute(delete(KbSource.__table__).where(KbSource.id == source.id))
        db.commit()

    run_store_sync(db, task.id, embed_for)
    db.refresh(task)
    assert task.status == "failed" and task.error == "The source was deleted"


def test_a_sync_over_the_celery_time_limit_is_a_failed_sync(
    client: TestClient,
    db: Session,
    store: Callable[[Handler], list[httpx.Request]],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from celery.exceptions import SoftTimeLimitExceeded

    from app.kb import sync, tasks

    assert (tasks.kb_sync.soft_time_limit, tasks.kb_sync.time_limit) == (1200, 1260)
    store(shopify([product(1)]))
    source = _source(db, _create_shopify(client)["id"])
    task = sync.new_sync_task(db, source, datetime.now(UTC))
    db.commit()

    def too_slow(*_args: Any, **_kwargs: Any) -> int:
        raise SoftTimeLimitExceeded()

    monkeypatch.setattr(sync, "load_table", too_slow)
    sync.run_store_sync(db, task.id)
    assert task.status == "failed" and "took too long" in (task.error or "")
    assert len(_rows(db, source.id)) == 1


def test_a_store_read_has_a_total_deadline_and_byte_budget(
    client: TestClient,
    store: Callable[[Handler], list[httpx.Request]],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(stores, "SHOPIFY_PAGE_SIZE", 1)
    requests = store(
        lambda r: httpx.Response(200, json={"products": [product(int(r.url.params["page"]))]})
    )
    monkeypatch.setattr(stores, "MAX_TOTAL_BYTES", 2500)
    over_budget = _create_shopify(client)
    assert over_budget["sync_status"] == "failed"
    assert over_budget["sync_error"] == "The store's catalogue is larger than Smart Search reads"
    assert len(requests) > 1  # a budget for the whole read, not per answer

    monkeypatch.setattr(stores, "MAX_TOTAL_BYTES", 10**9)
    clock = iter(range(0, 10**6, 200))  # every look at the clock is 200 s later
    monkeypatch.setattr(stores, "monotonic", lambda: float(next(clock)))
    requests.clear()
    late = _create_shopify(client)
    assert late["sync_error"] == "Reading the store took longer than 10 minutes; try again later"
    assert len(requests) <= 3
    assert all(
        r.extensions["timeout"] == {"connect": 5.0, "read": 30.0, "write": 30.0, "pool": 30.0}
        for r in requests
    )


@pytest.mark.parametrize(
    ("kind", "answer"),
    [
        ("shopify", shopify([product(1, available=False), product(2, available=False)])),
        ("magento", magento([magento_item(1, status=2), magento_item(2, in_stock=False)])),
    ],
)
def test_filters_that_leave_no_product_fail_and_keep_the_old_rows(
    client: TestClient,
    db: Session,
    store: Callable[[Handler], list[httpx.Request]],
    kind: str,
    answer: Handler,
) -> None:
    if kind == "shopify":
        store(shopify([product(1)]))
        created = _create_shopify(client)
    else:
        store(magento([magento_item(1)]))
        created = _create_magento(client)
    _allow_sync(db, created["id"])
    store(answer)
    failed = client.post(f"/v1/knowledge-bases/{created['id']}/sync", headers=_h(1)).json()
    assert failed["status"] == "failed"
    assert failed["error"] == (
        "Every product was left out by the source's filters (out of stock or disabled); "
        "the previous products are kept"
    )
    assert len(_rows(db, created["id"])) == 1


@pytest.mark.parametrize("status", [301, 302, 307, 308])
def test_a_redirect_names_the_host_to_use_and_nothing_else(
    client: TestClient, store: Callable[[Handler], list[httpx.Request]], status: int
) -> None:
    location = "https://www.shop.example.com/products.json?key=secret-123#x"
    store(lambda r: httpx.Response(status, headers={"Location": location}))
    shop = _create_shopify(client)
    expected = "The store redirects to www.shop.example.com; use that address"
    assert shop["sync_error"] == expected
    store(lambda r: httpx.Response(status, headers={"Location": "/elsewhere"}))
    mage = _create_magento(client)
    assert mage["sync_error"] == "The store redirects to magento.example.com; use that address"
    assert "secret" not in shop["sync_error"] + mage["sync_error"]


def test_store_schedule_and_a_failed_sync_now_enqueue(
    client: TestClient, db: Session, store: Callable[[Handler], list[httpx.Request]]
) -> None:
    worker = app.dependency_overrides[get_sync_runner]
    app.dependency_overrides[get_sync_runner] = lambda: lambda _task_id: None
    created = _create_shopify(client)
    assert _close_to(_source(db, created["id"]).next_sync_at, datetime.now(UTC))

    app.dependency_overrides[get_sync_runner] = worker
    store(shopify([product(1)]))
    synced = _create_shopify(client)
    _allow_sync(db, synced["id"])

    def broker_down() -> object:
        def run(_task_id: int) -> None:
            raise ConnectionError("broker down")

        return run

    app.dependency_overrides[get_sync_runner] = broker_down
    down = client.post(f"/v1/knowledge-bases/{synced['id']}/sync", headers=_h(1))
    assert down.status_code == 503
    source = _source(db, synced["id"])
    assert _close_to(source.next_sync_at, datetime.now(UTC) + timedelta(hours=1))


def test_a_changed_store_setting_asks_for_a_resync_until_it_syncs(
    client: TestClient, db: Session, store: Callable[[Handler], list[httpx.Request]]
) -> None:
    from sqlalchemy import update

    store(shopify([product(1)]))
    created = _create_shopify(client)
    assert created["needs_resync"] is False
    url = f"/v1/knowledge-bases/{created['id']}"
    assert client.put(url, json={"name": "Renamed"}, headers=_h(1)).json()["needs_resync"] is False
    changed = client.put(url, json={"append_utm": True}, headers=_h(1)).json()
    assert changed["needs_resync"] is True
    _allow_sync(db, created["id"])
    assert client.post(f"{url}/sync", headers=_h(1)).json()["status"] == "completed"
    assert client.get(url, headers=_h(1)).json()["needs_resync"] is False

    # An admin saves another setting while the worker reads the store.
    def answer_and_change(request: httpx.Request) -> httpx.Response:
        saved = {**_source(db, created["id"]).options, "exclude_out_of_stock": False}
        db.execute(update(KbSource).where(KbSource.id == created["id"]).values(options=saved))
        return shopify([product(1)])(request)

    store(answer_and_change)
    _allow_sync(db, created["id"])
    assert client.post(f"{url}/sync", headers=_h(1)).json()["status"] == "completed"
    assert client.get(url, headers=_h(1)).json()["needs_resync"] is True


def test_magento_addresses_with_a_fragment_or_credentials_are_refused(
    client: TestClient, store: Callable[[Handler], list[httpx.Request]]
) -> None:
    store(magento([magento_item(1)]))
    for base_url in (f"{BASE}#admin", "https://user:pw@magento.example.com"):
        response = client.post(
            "/v1/knowledge-bases/magento",
            json={"name": "M", "base_url": base_url, "access_token": TOKEN},
            headers=_h(1),
        )
        assert response.status_code == 422 and "pw" not in response.text, base_url
    created = _create_magento(client)
    huge = client.put(
        f"/v1/knowledge-bases/{created['id']}", json={"access_token": "x" * 2002}, headers=_h(1)
    )
    assert huge.status_code == 422 and isinstance(huge.json()["detail"], list)


def test_the_worker_refuses_what_it_cannot_safely_read(
    client: TestClient,
    db: Session,
    store: Callable[[Handler], list[httpx.Request]],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from app.kb import sync

    store(_stores_by_host())
    shop = _create_shopify(client)["id"]
    mage = _create_magento(client)["id"]

    def run(source_id: int, **kwargs: Any) -> KbSource:
        task = sync.new_sync_task(db, _source(db, source_id), datetime.now(UTC))
        db.commit()
        sync.run_store_sync(db, task.id, **kwargs)
        return _source(db, source_id)

    # A store name that later points inside the network is refused at sync time too.
    _prod_settings(monkeypatch)
    _source(db, shop).options = {
        **_source(db, shop).options,
        "url": "https://intranet.example.com/products.json",
    }
    db.commit()
    moved = run(shop, production=True)
    assert moved.sync_error == "Shopify store URL must be a public https address"
    assert len(_rows(db, shop)) == 1

    _source(db, mage).credentials_enc = "v1:not-a-secret"
    db.commit()
    assert run(mage).sync_error == "The stored access token cannot be read; enter it again"

    def crash(*_args: Any, **_kwargs: Any) -> int:
        raise RuntimeError("disk full")

    monkeypatch.setattr(sync, "load_table", crash)
    _source(db, shop).options = {**_source(db, shop).options, "url": FEED}
    db.commit()
    crashed = run(shop)
    assert crashed.sync_status == "failed" and crashed.sync_error == "The sync failed; try again"
    assert len(_rows(db, shop)) == 1
