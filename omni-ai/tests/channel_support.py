"""The channel runtime's test fixtures (Phase 7 S6), shared by the S7 tests: a fake omni-core
internal API, workspace access, a TestClient with service and browser auth, and a scripted model.
``tests/conftest.py`` registers the fixtures for every test module."""

import json
from collections.abc import Callable, Iterator
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from app import flows_client, service_token
from app.auth import AuthenticatedActor, get_current_actor
from app.config import Settings, get_settings
from app.core_client import OmniCoreClient, get_core_client
from app.db import get_session
from app.main import app
from app.providers.fake import FakeChatProvider
from app.runtime import channel
from app.workspace import WorkspaceActor, get_access_client

SECRET = "s6-service-secret-for-tests-0123456789"
FLOWS_SECRET = "s7-omni-flows-secret-for-tests-0123456789"
CORE = "http://core.test"


class Core:
    """omni-core's internal API as an httpx MockTransport: records every call."""

    def __init__(self) -> None:
        self.calls: list[tuple[str, dict[str, Any], dict[str, Any]]] = []
        self.answers: dict[str, Callable[[dict[str, Any]], httpx.Response]] = {}
        # Reads of the workspace switches (Mask personal data, wayfinder #28) are counted here,
        # apart from ``calls``: tests assert the tool calls and posts a run makes.
        self.switch_reads = 0
        self.customer_reads = 0
        self.conversation_reads: list[dict[str, str]] = []
        # Set by ``client``: a call to omni-core while the database session has a transaction
        # open keeps one of the few connections for as long as omni-core takes.
        self.db: Session | None = None
        self.held: list[str] = []

    def handler(self, request: httpx.Request) -> httpx.Response:
        token = request.headers.get("authorization", "").removeprefix("Bearer ")
        claims = service_token.verify(token, SECRET, audience="omni-core", issuer="omni-ai")
        body = json.loads(request.content or b"{}")
        key = request.url.path.rsplit("/", 1)[-1]
        if self.db is not None and self.db.in_transaction():
            self.held.append(request.url.path)
        if key == "workspace-switches" and request.method == "GET":
            self.switch_reads += 1
            if key in self.answers:
                return self.answers[key](body)
            return httpx.Response(200, json={})
        # Who the customer is, for the tools: counted apart from ``calls`` too.
        if "/ai_customers/" in request.url.path:
            self.customer_reads += 1
            if "ai_customers" in self.answers:
                return self.answers["ai_customers"](body)
            return httpx.Response(200, json={"contact_id": 5})
        # The inbox's access check (approvals): unless a test answers it, an open conversation
        # nobody holds, counted apart from ``calls`` too.
        if "/assist/conversations/" in request.url.path:
            self.conversation_reads.append(dict(request.url.params))
            if key not in self.answers:
                state = {"status": "open", "ai_available": True, "flow_may_act": True}
                return httpx.Response(200, json=state)
        self.calls.append((request.url.path, body, claims))
        if key in self.answers:
            return self.answers[key](body)
        if key == "ai_messages":
            return httpx.Response(201, json={"ok": True, "message": {"id": 1}})
        if key == "handover":
            return httpx.Response(
                200,
                json={
                    "ok": True,
                    "status": "handover",
                    "routed": True,
                    "workgroup": {"id": 3, "name": "Billing"},
                },
            )
        if key == "send_carousel":
            return httpx.Response(200, json={"ok": True, "delivered_as": "cards", "message_id": 5})
        return httpx.Response(200, json={"ok": True, "label": "VIP", "added": True})

    def paths(self) -> list[str]:
        return [p for p, _, _ in self.calls]


class Access:
    def __init__(self, members: dict[int, str]) -> None:
        self.members = members
        self.timezones: dict[int, str] = {}  # the workspace time zone omni-core answers (UTC)

    def resolve(self, actor: AuthenticatedActor, workspace_id: int) -> WorkspaceActor | None:
        role = self.members.get(workspace_id)
        if not role:
            return None
        zone = self.timezones.get(workspace_id, "UTC")
        return WorkspaceActor(workspace_id, 42, role, actor.email, timezone=zone)


@pytest.fixture()
def core() -> Core:
    return Core()


@pytest.fixture()
def access() -> Access:
    return Access({1: "admin", 2: "admin"})


@pytest.fixture()
def client(db: Session, core: Core, access: Access) -> Iterator[TestClient]:
    settings = Settings(
        omni_service_token_secret=SECRET,
        omni_flows_service_token_secret=FLOWS_SECRET,
        omni_core_url=CORE,
    )
    app.dependency_overrides[get_settings] = lambda: settings

    def session() -> Iterator[Session]:
        db.commit()  # what the test itself had open is not the request's
        yield db

    core.db = db
    app.dependency_overrides[get_session] = session
    app.dependency_overrides[get_core_client] = lambda: OmniCoreClient(
        settings, httpx.Client(transport=httpx.MockTransport(core.handler))
    )
    app.dependency_overrides[get_current_actor] = lambda: AuthenticatedActor(
        "sub-1", "admin@demo.test"
    )
    app.dependency_overrides[get_access_client] = lambda: access
    with TestClient(app) as c:
        yield c
    app.dependency_overrides.clear()
    assert core.held == []


@pytest.fixture()
def provider(monkeypatch: pytest.MonkeyPatch) -> Callable[..., FakeChatProvider]:
    """Scripts the workspace's model for the channel runs."""

    def use(*steps: Any) -> FakeChatProvider:
        fake = FakeChatProvider(list(steps))
        monkeypatch.setattr(channel, "provider_for", lambda *_a, **_k: (fake, "fake"))
        return fake

    return use


class FlowRuns:
    """omni-flows' answer to "does this run still wait on its agent step?": yes, unless a test
    says otherwise. ``asked`` keeps (workspace of the token, run id, step number)."""

    def __init__(self) -> None:
        self.asked: list[tuple[int, str, int]] = []
        self.answer = httpx.Response(200, json={"waiting": True})
        self.down = False

    def handler(self, request: httpx.Request) -> httpx.Response:
        if self.down:
            raise httpx.ConnectError("refused")
        token = request.headers["authorization"].removeprefix("Bearer ")
        claims = service_token.verify(token, FLOWS_SECRET, audience="omni-flows", issuer="omni-ai")
        assert request.url.params["account_id"] == str(claims["account_id"])
        run_id = request.url.path.removeprefix("/internal/v1/runs/").removesuffix("/agent-wait")
        step = int(request.url.params["step"])
        self.asked.append((claims["account_id"], run_id, step))
        return self.answer


@pytest.fixture()
def flow_runs(monkeypatch: pytest.MonkeyPatch) -> FlowRuns:
    fake = FlowRuns()
    settings = Settings(
        omni_flows_url="http://flows.test", omni_flows_service_token_secret=FLOWS_SECRET
    )
    client = httpx.Client(transport=httpx.MockTransport(fake.handler))
    monkeypatch.setattr(
        flows_client, "get_client", lambda: flows_client.FlowsClient(settings, client)
    )
    return fake
