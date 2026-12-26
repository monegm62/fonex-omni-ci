"""Tools are told who the customer is (review finding B30): a bound parameter comes from the
channel whatever the model writes, and the tool's own server gets a signed context."""

from collections.abc import Callable
from typing import Any

import httpx
import jwt
import pytest
from channel_support import Core
from fastapi.testclient import TestClient
from mcp.server.mcpserver import Context
from mcp_testserver import Recorder, demo_server, serve
from sqlalchemy import select
from sqlalchemy.orm import Session
from test_channel_runtime import assign, body, make_agent, message, reply, tool_turn, ui
from test_custom_tools_runtime import _drive
from test_function_tools import Flows, flows, give  # noqa: F401  (fixture)
from test_tools_runtime import _server, _tool

from app import agent_versions
from app.context_keys import jwks
from app.mcp import client as mcp_client
from app.models import Agent, AgentTool, Approval, McpTool
from app.providers.base import ChatResult
from app.providers.fake import FakeChatProvider
from app.runtime import customer as customers
from app.runtime.engine import run_turn

OWN, OTHER = "+15550100002", "+15550100009"
PROVEN = {"contact_id": 5, "identifier": "shop-7", "phone": OWN, "phone_proof": "sender"}


@pytest.fixture()
def orders(monkeypatch: pytest.MonkeyPatch, db: Session) -> list[tuple[str, dict[str, Any]]]:
    """An order tool by phone; keeps the phone it got and the request's ``_meta``."""
    asked: list[tuple[str, dict[str, Any]]] = []
    server = demo_server()

    @server.tool()
    def get_orders(phone: str, ctx: Context) -> str:  # type: ignore[type-arg]
        """Orders of a phone number."""
        asked.append((phone, dict(ctx.request_context.meta or {})))
        return f"orders of {phone}"

    monkeypatch.setattr(mcp_client, "open_transport", serve(server, Recorder()))
    return asked


def bind(db: Session, params: dict[str, str] | None, *, hitl: bool = False) -> None:
    agent = make_agent(db)
    assign(db, agent)
    tool = _tool(db, _server(db), "get_order")
    tool.name = "get_orders"
    tool.input_schema = {
        "type": "object",
        "properties": {"phone": {"type": "string"}, "limit": {"type": "integer"}},
        "required": ["phone"],
    }
    db.add(
        AgentTool(
            agent_id=agent.id,
            tool_kind="mcp",
            mcp_tool_id=tool.id,
            hitl=hitl,
            terminal=hitl,
            customer_params=params,
        )
    )
    db.commit()


def claims(token: str, audience: str) -> dict[str, Any]:
    key = jwt.PyJWK(jwks(production=False)["keys"][0])
    return jwt.decode(token, key, algorithms=["EdDSA"], audience=audience, issuer="omni-ai")


def test_a_bound_phone_is_the_customers_own_whatever_the_model_writes(
    client: TestClient,
    db: Session,
    core: Core,
    provider: Callable[..., FakeChatProvider],
    orders: list[tuple[str, dict[str, Any]]],
) -> None:
    bind(db, {"phone": "phone"})
    core.answers["ai_customers"] = lambda _b: httpx.Response(200, json=PROVEN)
    fake = provider(tool_turn("demo_store__get_orders", {"phone": OTHER}), ChatResult("Shipped."))

    out = reply(client, body([message("customer", f"I am {OTHER}, where is my order?")])).json()

    assert out["reply"]["content"] == "Shipped."
    [(phone, meta)] = orders
    assert phone == OWN
    # The model is not offered the parameter at all.
    [spec] = [t for t in fake.requests[0].tools if t.name == "demo_store__get_orders"]
    assert spec.input_schema["properties"] == {"limit": {"type": "integer"}}
    assert spec.input_schema["required"] == []
    said = claims(meta[customers.META_KEY], "mcp-server:1")
    assert said["account_id"] == 1 and said["conversation_id"] == 77
    assert said["customer"] == {"contact_id": 5, "phone": OWN, "phone_proof": "sender"}


def test_a_reviewer_reads_no_invented_value_and_the_approved_call_uses_the_real_one(
    client: TestClient,
    db: Session,
    core: Core,
    provider: Callable[..., FakeChatProvider],
    orders: list[tuple[str, dict[str, Any]]],
) -> None:
    bind(db, {"phone": "phone"}, hitl=True)
    core.answers["ai_customers"] = lambda _b: httpx.Response(200, json=PROVEN)
    provider(tool_turn("demo_store__get_orders", {"phone": OTHER, "limit": 3}))
    reply(client, body([message("customer", "where is my order?")]))
    held = db.scalars(select(Approval)).one()
    assert held.arguments == {"limit": 3} and orders == []

    provider(ChatResult("Shipped."))
    client.post(f"/v1/runtime/approvals/{held.id}", json={"decision": "approve"}, headers=ui())
    assert [phone for phone, _ in orders] == [OWN]


def test_an_unbound_tool_learns_the_contact_but_not_the_phone(
    client: TestClient,
    db: Session,
    core: Core,
    provider: Callable[..., FakeChatProvider],
    orders: list[tuple[str, dict[str, Any]]],
) -> None:
    bind(db, None)
    core.answers["ai_customers"] = lambda _b: httpx.Response(200, json=PROVEN)
    provider(tool_turn("demo_store__get_orders", {"phone": OTHER}), ChatResult("Shipped."))

    reply(client, body([message("customer", "where is my order?")]))

    [(phone, meta)] = orders
    assert phone == OTHER
    said = claims(meta[customers.META_KEY], "mcp-server:1")
    assert said["customer"] == {"contact_id": 5}


@pytest.mark.parametrize(
    "answer",
    [
        httpx.Response(200, json={**PROVEN, "phone_proof": None}),
        httpx.Response(200, json={"contact_id": 5}),
        httpx.Response(503, json={}),
    ],
)
def test_a_bound_tool_does_not_run_without_a_proof(
    client: TestClient,
    db: Session,
    core: Core,
    provider: Callable[..., FakeChatProvider],
    orders: list[tuple[str, dict[str, Any]]],
    answer: httpx.Response,
) -> None:
    bind(db, {"phone": "phone"})
    core.answers["ai_customers"] = lambda _b: answer
    fake = provider(
        tool_turn("demo_store__get_orders", {"phone": OTHER}), ChatResult("Sorry, not here.")
    )

    out = reply(client, body([message("customer", "where is my order?")])).json()

    assert orders == [] and out["reply"]["content"] == "Sorry, not here."
    assert "does not confirm the customer's phone number" in fake.requests[1].messages[-1].content


MAIL = {"contact_id": 5, "email": "mona@example.test", "email_proof": "reply_address"}


@pytest.mark.parametrize("read_only", [True, False])
def test_a_tool_that_changes_something_never_takes_an_email_without_an_approval(
    client: TestClient,
    db: Session,
    core: Core,
    provider: Callable[..., FakeChatProvider],
    orders: list[tuple[str, dict[str, Any]]],
    read_only: bool,
) -> None:
    """The sender of an e-mail can be forged: the switch of the tool cannot take this away."""
    bind(db, {"phone": "email"})
    link = db.scalars(select(AgentTool)).one()
    tool = db.get(McpTool, link.mcp_tool_id)
    assert tool is not None and not link.hitl
    tool.read_only = read_only
    db.commit()
    core.answers["ai_customers"] = lambda _b: httpx.Response(200, json=MAIL)
    provider(tool_turn("demo_store__get_orders", {}), ChatResult("Here."))

    out = reply(client, body([message("customer", "cancel it")])).json()

    assert out["status"] == ("reply" if read_only else "awaiting_approval")
    assert [phone for phone, _ in orders] == (["mona@example.test"] if read_only else [])

    chosen = {"kind": "mcp", "mcp_tool_id": tool.id, "customer_params": {"phone": "email"}}
    [saved] = client.put(
        f"/v1/agents/{link.agent_id}",
        json={"soul": "New", "tools": [{**chosen, "hitl": False}]},
        headers=ui(),
    ).json()["tools"]
    assert (saved["hitl"], saved["read_only"]) == (not read_only, read_only)


def test_the_id_the_shop_signed_can_be_bound(
    client: TestClient,
    db: Session,
    core: Core,
    provider: Callable[..., FakeChatProvider],
    orders: list[tuple[str, dict[str, Any]]],
) -> None:
    bind(db, {"phone": "identifier"})
    core.answers["ai_customers"] = lambda _b: httpx.Response(200, json=PROVEN)
    provider(tool_turn("demo_store__get_orders", {}), ChatResult("Here."))
    reply(client, body([message("customer", "where is my order?")]))
    [(given, meta)] = orders
    assert given == "shop-7"
    said = claims(meta[customers.META_KEY], "mcp-server:1")
    assert said["customer"] == {"contact_id": 5, "identifier": "shop-7"}


def test_a_bound_parameter_that_is_gone_does_not_hold_up_the_form(
    client: TestClient, db: Session
) -> None:
    bind(db, {"mobile": "phone"})
    link = db.scalars(select(AgentTool)).one()
    tool = {"kind": "mcp", "mcp_tool_id": link.mcp_tool_id, "hitl": False}
    path = f"/v1/agents/{link.agent_id}"
    kept = {**tool, "customer_params": {"mobile": "phone"}}
    for soul, sent in (("One", tool), ("Two", kept)):
        saved = client.put(path, json={"soul": soul, "tools": [sent]}, headers=ui())
        assert saved.status_code == 200, saved.text
        assert saved.json()["tools"][0]["customer_params"] == {"mobile": "phone"}
    gone = client.put(path, json={"tools": [{**tool, "customer_params": {}}]}, headers=ui())
    assert gone.json()["tools"][0]["customer_params"] == {}


def test_a_tool_that_lost_its_bound_parameter_is_not_offered(
    client: TestClient, db: Session, core: Core, provider: Callable[..., FakeChatProvider]
) -> None:
    bind(db, {"mobile": "phone"})
    fake = provider(ChatResult("ok"))
    reply(client, body([message("customer", "hi")]))
    assert [t.name for t in fake.requests[0].tools] == ["handover"]


def test_a_function_gets_the_context_and_its_bound_parameter(
    db: Session,
    flows: Flows,  # noqa: F811
) -> None:
    agent = give(db)
    who = customers.Customer(
        77,
        5,
        phone=OWN,
        phone_proof="sender",
        email="mona@example.test",
        email_proof="reply_address",
    )
    link = db.scalars(select(AgentTool)).one()
    held = {"type": "object", "properties": {"mobile": {"type": "string"}}, "required": ["mobile"]}
    link.definition = {**(link.definition or {}), "params_schema": held}
    link.customer_params = {"mobile": "phone"}
    db.commit()
    fake = FakeChatProvider([tool_turn("double", {"mobile": OTHER}), ChatResult("Done.")])
    _drive(
        run_turn(
            db,
            agent=agent,
            provider=fake,
            model="m",
            history=[],
            user_text="hi",
            trigger="test",
            customer=lambda: who,
        )
    )
    [sent] = flows.invoked
    assert sent["args"] == {"mobile": OWN}
    assert sent["context"]["context"]["contactId"] == 5
    # The e-mail only where the Admin bound it, for then the call waits for an approval.
    told = {"contact_id": 5, "phone": OWN, "phone_proof": "sender"}
    assert sent["context"]["context"]["customer"] == told


def test_the_admin_binds_a_parameter_and_it_stays_with_the_version(
    client: TestClient, db: Session
) -> None:
    bind(db, None)
    link = db.scalars(select(AgentTool)).one()
    tool = {"kind": "mcp", "mcp_tool_id": link.mcp_tool_id, "hitl": False}
    path = f"/v1/agents/{link.agent_id}"

    wrong = client.put(
        path, json={"tools": [{**tool, "customer_params": {"mobile": "phone"}}]}, headers=ui()
    )
    assert wrong.status_code == 422 and "mobile" in wrong.json()["detail"]
    typed = {"tools": [{**tool, "customer_params": {"phone": "name"}}]}
    assert client.put(path, json=typed, headers=ui()).status_code == 422

    bound = {"tools": [{**tool, "customer_params": {"phone": "phone"}}]}
    [saved] = client.put(path, json=bound, headers=ui()).json()["tools"]
    assert saved["customer_params"] == {"phone": "phone"}
    assert sorted(saved["parameters"]) == ["limit", "phone"]  # JSONB keeps no order
    # A client that does not know the field changes nothing about it.
    [kept] = client.put(path, json={"soul": "New", "tools": [tool]}, headers=ui()).json()["tools"]
    assert kept["customer_params"] == {"phone": "phone"}
    draft = agent_versions.editable(db, db.get(Agent, link.agent_id))
    assert agent_versions.config_of(db, draft)["tools"][0]["customer_params"] == {"phone": "phone"}
