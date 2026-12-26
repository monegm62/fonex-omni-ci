"""WhatsApp catalogue: omni-core asks which SKUs the workspace's own product search finds."""

from typing import Any

from fastapi.testclient import TestClient
from sqlalchemy.orm import Session
from test_channel_runtime import svc

from app.models import KbRow, KbSource

URL = "/v1/runtime/product-search"


def add_source(
    db: Session,
    account_id: int = 1,
    *,
    columns: tuple[str, ...] = ("sku", "name", "price"),
    agent_desktop: bool = True,
    rows: tuple[dict[str, Any], ...] = (
        {"sku": "KET-1", "name": "Blue kettle", "price": "450"},
        {"sku": "PAN-1", "name": "Frying pan", "price": "300"},
    ),
) -> KbSource:
    source = KbSource(
        account_id=account_id,
        kind="file",
        name=f"Products {account_id}",
        structured=True,
        columns=list(columns),
        agent_desktop=agent_desktop,
        column_config={"embedding_columns": [columns[1]]},
        sync_status="ready",
    )
    db.add(source)
    db.flush()
    for i, cols in enumerate(rows):
        db.add(
            KbRow(
                account_id=account_id,
                kb_source_id=source.id,
                row_key=str(i + 1),
                cols=cols,
                search_text=" ".join(str(v) for v in cols.values()),
            )
        )
    db.commit()
    return source


def ask(client: TestClient, query: str, account_id: int = 1, agent: bool = False) -> Any:
    body = {"query": query, "agent_desktop_only": agent}
    return client.post(URL, json=body, headers=svc(account_id))


def test_needs_the_service_token(client: TestClient) -> None:
    assert client.post(URL, json={"query": "kettle"}).status_code == 401


def test_finds_skus_of_this_workspace_only(client: TestClient, db: Session) -> None:
    add_source(db)
    add_source(db, 2, rows=({"sku": "OTHER-1", "name": "Green kettle", "price": "1"},))

    answer = ask(client, "kettle").json()

    assert answer == {"has_source": True, "retailer_ids": ["KET-1"]}


def test_no_product_source_or_no_sku_column(client: TestClient, db: Session) -> None:
    assert ask(client, "kettle").json() == {"has_source": False, "retailer_ids": []}
    add_source(db, columns=("title", "price"), rows=({"title": "Blue kettle", "price": "1"},))
    assert ask(client, "kettle").json() == {"has_source": False, "retailer_ids": []}


def test_an_agent_searches_only_sources_shared_with_agents(client: TestClient, db: Session) -> None:
    add_source(db, agent_desktop=False)

    assert ask(client, "kettle", agent=True).json()["has_source"] is False
    assert ask(client, "kettle").json()["retailer_ids"] == ["KET-1"]
