"""AI settings changes reach omni-core's audit log, and a failed call loses nothing."""

import json
import re
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from app import audit
from app.auth import AuthenticatedActor, get_current_actor
from app.core_client import CoreUnavailable
from app.db import get_session
from app.main import app
from app.workspace import WorkspaceActor, get_access_client

_deliver = audit.deliver  # the real one: conftest replaces it for every test
CONTROLLER = (
    Path(__file__).parents[2]
    / "chatwoot/engines/omni_core/app/controllers/omni/internal/v1/audit_logs_controller.rb"
)
WS = {"X-Omni-Workspace-Id": "1"}
SECRET = "sk-audit-must-not-travel-0123"


class _Core:
    def __init__(self, status: int | None) -> None:
        self.status, self.sent = status, []  # type: ignore[var-annotated]

    def post(self, path: str, **kwargs: Any) -> httpx.Response:
        assert path == "/audit-logs"
        self.sent.append(kwargs["body"])
        if self.status is None:
            raise CoreUnavailable("down")
        return httpx.Response(self.status, json={})


def _wire(monkeypatch: pytest.MonkeyPatch, status: int | None) -> tuple[_Core, list[Any]]:
    core, queued = _Core(status), []  # type: ignore[var-annotated]
    monkeypatch.setattr(audit, "get_core_client", lambda _settings: core)
    monkeypatch.setattr(audit.retry_send, "apply_async", lambda **kw: queued.append(kw["args"][0]))
    return core, queued


def _row() -> dict[str, Any]:
    return audit.entry(1, 42, "ai.agent.deleted", 7, name="Sales")


@pytest.mark.parametrize(("status", "retried"), [(201, 0), (422, 0), (500, 1), (None, 1)])
def test_a_row_that_cannot_be_written_now_is_queued(
    monkeypatch: pytest.MonkeyPatch, status: int | None, retried: int
) -> None:
    core, queued = _wire(monkeypatch, status)
    _deliver(_row())
    assert core.sent == [_row()] and queued == [_row()] * retried


def test_the_retry_task_tries_again_until_it_is_written(monkeypatch: pytest.MonkeyPatch) -> None:
    core, _ = _wire(monkeypatch, None)

    class _Again(Exception):
        pass

    monkeypatch.setattr(audit.retry_send, "retry", lambda **_kw: _Again())
    with pytest.raises(_Again):
        audit.retry_send.run(_row())
    core.status = 201
    audit.retry_send.run(_row())
    assert len(core.sent) == 2


def test_a_dead_queue_never_fails_the_change(monkeypatch: pytest.MonkeyPatch) -> None:
    _wire(monkeypatch, None)
    monkeypatch.setattr(
        audit.retry_send, "apply_async", lambda **_kw: (_ for _ in ()).throw(OSError("redis"))
    )
    _deliver(_row())


def test_omni_core_accepts_exactly_the_actions_omni_ai_writes() -> None:
    listed = set(re.findall(r"\bai\.[a-z_]+\.[a-z_]+\b", CONTROLLER.read_text(encoding="utf-8")))
    assert listed == set(audit.ACTIONS)


class _Access:
    def resolve(self, actor: AuthenticatedActor, workspace_id: int) -> WorkspaceActor:
        return WorkspaceActor(workspace_id, 42, "admin", actor.email)


@pytest.fixture()
def client(db: Session) -> Iterator[TestClient]:
    app.dependency_overrides[get_current_actor] = lambda: AuthenticatedActor(
        "sub-1", "admin@demo.local", "admin"
    )
    app.dependency_overrides[get_access_client] = lambda: _Access()
    app.dependency_overrides[get_session] = lambda: db
    yield TestClient(app)
    app.dependency_overrides.clear()


def _taken(rows: list[dict[str, Any]]) -> list[tuple[str, dict[str, Any]]]:
    out = [(r["action"], r["metadata"]) for r in rows]
    assert all(r["account_id"] == 1 and r["actor_user_id"] == 42 for r in rows)
    rows.clear()
    return out


def test_agent_and_skill_changes_are_recorded(
    client: TestClient, audit_rows: list[dict[str, Any]]
) -> None:
    skill = client.post(
        "/v1/skills", json={"name": "Tone", "instructions": "Be brief."}, headers=WS
    ).json()
    client.put(
        f"/v1/skills/{skill['id']}",
        json={"name": "Tone", "instructions": "Be very brief."},
        headers=WS,
    )
    assert _taken(audit_rows) == [
        ("ai.skill.created", {"name": "Tone"}),
        ("ai.skill.updated", {"name": "Tone", "fields": "instructions"}),
    ]

    agent = client.post(
        "/v1/agents", json={"name": "Sales", "soul": "Secret prompt."}, headers=WS
    ).json()
    url = f"/v1/agents/{agent['id']}"
    assert audit_rows[0]["target_id"] == str(agent["id"])
    assert _taken(audit_rows) == [("ai.agent.created", {"name": "Sales"})]

    client.put(url, json={"name": "Sales"}, headers=WS)  # nothing changes: nothing to tell
    assert _taken(audit_rows) == []
    client.put(url, json={"name": "Sales", "soul": "Another secret prompt."}, headers=WS)
    taken = _taken(audit_rows)
    assert ("ai.agent.updated", {"name": "Sales", "fields": "soul"}) in taken
    assert "secret" not in json.dumps(taken).lower()

    client.delete(url, headers=WS)
    client.delete(f"/v1/skills/{skill['id']}", headers=WS)
    assert _taken(audit_rows) == [
        ("ai.agent.deleted", {"name": "Sales"}),
        ("ai.skill.deleted", {"name": "Tone"}),
    ]


def test_publishing_is_recorded(
    client: TestClient, db: Session, audit_rows: list[dict[str, Any]]
) -> None:
    from app import agent_versions as versions
    from app.evals import gate
    from app.models import Agent

    agent = client.post("/v1/agents", json={"name": "Sales", "soul": "s"}, headers=WS).json()
    audit_rows.clear()
    row = db.get(Agent, agent["id"])
    assert row is not None
    draft, _version = versions.ensure_draft(db, row, 42)
    decision = gate.Decision(True, "passed", config_hash=gate.config_hash(db, draft))
    versions._publish(db, row, decision, 42)
    assert audit_rows == []  # not before the change is committed
    db.commit()
    assert _taken(audit_rows) == [("ai.agent.published", {"name": "Sales"})]


def test_provider_settings_record_field_names_never_the_key(
    client: TestClient, audit_rows: list[dict[str, Any]]
) -> None:
    body = {"chat_provider": "anthropic", "chat_model": "claude-sonnet-5", "chat_api_key": SECRET}
    assert client.put("/v1/admin/llm-settings", json=body, headers=WS).status_code == 200
    ((action, metadata),) = _taken(audit_rows)
    assert action == "ai.settings.updated" and "chat_api_key" in metadata["fields"]
    assert SECRET not in json.dumps(metadata)

    on = {"chat_provider": "anthropic", "chat_model": "claude-sonnet-5", "catalog_enrichment": True}
    client.put("/v1/admin/llm-settings", json=on, headers=WS)
    assert _taken(audit_rows) == [("ai.catalog_enrichment.turned_on", {})]
    client.put("/v1/admin/llm-settings", json={**on, "catalog_enrichment": False}, headers=WS)
    assert _taken(audit_rows) == [("ai.catalog_enrichment.turned_off", {})]

    voice = {"engine": "openai", "cloud_api_key": SECRET}
    assert client.put("/v1/admin/transcription-settings", json=voice, headers=WS).status_code == 200
    ((action, metadata),) = _taken(audit_rows)
    assert action == "ai.transcription_settings.updated"
    assert "cloud_api_key" in metadata["fields"] and SECRET not in json.dumps(metadata)


def test_connections_tools_and_channel_links_are_recorded(
    client: TestClient, audit_rows: list[dict[str, Any]]
) -> None:
    server = client.post(
        "/v1/mcps",
        json={"name": "Shop", "transport": "streamable_http", "url": "http://localhost:9/mcp"},
        headers=WS,
    ).json()
    client.put(f"/v1/mcps/{server['id']}", json={"description": "Orders"}, headers=WS)
    client.delete(f"/v1/mcps/{server['id']}", headers=WS)
    assert _taken(audit_rows) == [
        ("ai.mcp_server.created", {"name": "Shop"}),
        ("ai.mcp_server.updated", {"name": "Shop", "fields": "description"}),
        ("ai.mcp_server.deleted", {"name": "Shop"}),
    ]

    source = "def stock(sku: str) -> str:\n    return sku\n"
    tool = client.post(
        "/v1/custom-tools",
        json={
            "name": "stock",
            "description": "Stock",
            "language": "python",
            "source_code": source,
            "entry_function": "stock",
        },
        headers=WS,
    )
    assert tool.status_code == 201, tool.text
    url = f"/v1/custom-tools/{tool.json()['id']}"
    client.put(url, json={"source_code": source + "# v2\n"}, headers=WS)
    client.delete(url, headers=WS)
    assert _taken(audit_rows) == [
        ("ai.custom_tool.created", {"name": "stock"}),
        ("ai.custom_tool.updated", {"name": "stock", "fields": "source_code"}),
        ("ai.custom_tool.deleted", {"name": "stock"}),
    ]

    agent = client.post("/v1/agents", json={"name": "Sales", "soul": "s"}, headers=WS).json()
    audit_rows.clear()
    client.put("/v1/ai-channels/5", json={"agent_id": agent["id"]}, headers=WS)
    client.delete("/v1/ai-channels/5", headers=WS)
    assert audit_rows[0]["target_id"] == "5"
    assert [a for a, _ in _taken(audit_rows)] == [
        "ai.channel_link.updated",
        "ai.channel_link.deleted",
    ]
