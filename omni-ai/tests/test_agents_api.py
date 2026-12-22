"""Agents, Skills and Test Console API (Phase 7 S2), with the fake provider."""

import json
from collections.abc import Iterator

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.auth import AuthenticatedActor, get_current_actor
from app.db import get_session
from app.main import app
from app.models import Agent, AgentSkill, AiRun, AiRunStep, AiSession
from app.workspace import WorkspaceActor, get_access_client


class _Access:
    def __init__(self, members: dict[int, str]) -> None:
        self.members = members

    def resolve(self, actor: AuthenticatedActor, workspace_id: int) -> WorkspaceActor | None:
        role = self.members.get(workspace_id)
        return WorkspaceActor(workspace_id, 42, role, actor.email) if role else None


@pytest.fixture()
def client(db: Session) -> Iterator[TestClient]:
    access = _Access({1: "admin", 2: "supervisor", 3: "admin"})
    app.dependency_overrides[get_current_actor] = lambda: AuthenticatedActor(
        "sub-1", "admin@demo.local", "admin"
    )
    app.dependency_overrides[get_access_client] = lambda: access
    app.dependency_overrides[get_session] = lambda: db
    yield TestClient(app)
    app.dependency_overrides.clear()


def _h(workspace: int) -> dict[str, str]:
    return {"X-Omni-Workspace-Id": str(workspace)}


def _agent(client: TestClient, workspace: int = 1, **body: object) -> dict[str, object]:
    payload = {"name": "Sales", "soul": "Help customers buy.", **body}
    response = client.post("/v1/agents", json=payload, headers=_h(workspace))
    assert response.status_code == 201, response.text
    result: dict[str, object] = response.json()
    return result


def _events(text: str) -> list[tuple[str, dict[str, object]]]:
    events = []
    for block in text.strip().split("\n\n"):
        lines = dict(line.split(": ", 1) for line in block.splitlines())
        events.append((lines["event"], json.loads(lines["data"])))
    return events


def test_agent_and_skill_crud_with_validation(client: TestClient, db: Session) -> None:
    skill = client.post(
        "/v1/skills",
        json={"name": "Tone", "description": "Polite", "instructions": "Be brief."},
        headers=_h(1),
    ).json()
    agent = _agent(client, skill_ids=[skill["id"]], description="Sells")
    assert agent["skill_ids"] == [skill["id"]]
    # Turning on is gated by the eval set (S7 review, wayfinder #25): a new agent starts off.
    assert agent["is_active"] is False
    assert agent["activation"]["reason_code"] == "eval_set_empty"  # type: ignore[index]

    for bad in (
        {"name": "", "soul": "x"},
        {"name": "A"},
        {"name": "B", "soul": "x", "skill_ids": [999]},
    ):
        assert client.post("/v1/agents", json=bad, headers=_h(1)).status_code == 422, bad
    assert client.post("/v1/skills", json={"name": "S"}, headers=_h(1)).status_code == 422

    updated = client.put(
        f"/v1/agents/{agent['id']}", json={"is_active": False, "skill_ids": []}, headers=_h(1)
    ).json()
    assert updated["is_active"] is False and updated["skill_ids"] == []
    assert updated["soul"] == "Help customers buy."

    listed = client.get("/v1/agents?q=sal&sort=-name", headers=_h(1)).json()["items"]
    assert [a["id"] for a in listed] == [agent["id"]]

    client.put(f"/v1/agents/{agent['id']}", json={"skill_ids": [skill["id"]]}, headers=_h(1))
    assert client.delete(f"/v1/skills/{skill['id']}", headers=_h(1)).status_code == 204
    assert db.scalars(select(AgentSkill)).all() == []
    assert client.delete(f"/v1/agents/{agent['id']}", headers=_h(1)).status_code == 204
    assert client.get(f"/v1/agents/{agent['id']}", headers=_h(1)).status_code == 404


def test_roles_and_workspaces(client: TestClient) -> None:
    agent = _agent(client, 1)
    # A supervisor reads but cannot change.
    assert client.get("/v1/agents", headers=_h(2)).status_code == 200
    blocked = (
        ("/v1/agents", {"name": "X", "soul": "y"}),
        ("/v1/skills", {"name": "X", "instructions": "y"}),
    )
    for path, payload in blocked:
        assert client.post(path, json=payload, headers=_h(2)).status_code == 403
    # Another workspace never sees or uses this agent.
    assert client.get(f"/v1/agents/{agent['id']}", headers=_h(3)).status_code == 404
    assert client.get("/v1/agents", headers=_h(3)).json()["items"] == []
    other = client.post(
        "/v1/agents", json={"name": "Y", "soul": "y", "sub_agent_ids": [agent["id"]]}, headers=_h(3)
    )
    assert other.status_code == 422
    assert client.get("/v1/agents", headers=_h(4)).status_code == 403


def test_team_refuses_self_and_cycles_and_draws_the_graph(client: TestClient) -> None:
    leaf = _agent(client, name="Orders")
    middle = _agent(client, name="Support", sub_agent_ids=[leaf["id"]])
    root = _agent(client, name="Front desk", sub_agent_ids=[middle["id"]])

    own = client.put(
        f"/v1/agents/{root['id']}", json={"sub_agent_ids": [root["id"]]}, headers=_h(1)
    )
    assert own.status_code == 422
    cycle = client.put(
        f"/v1/agents/{leaf['id']}", json={"sub_agent_ids": [root["id"]]}, headers=_h(1)
    )
    assert cycle.status_code == 422 and "delegates back" in cycle.json()["detail"]

    graph = client.get(f"/v1/agents/{root['id']}/team", headers=_h(1)).json()
    assert {n["name"] for n in graph["nodes"]} == {"Front desk", "Support", "Orders"}
    assert {(e["from"], e["to"]) for e in graph["edges"]} == {
        (root["id"], middle["id"]),
        (middle["id"], leaf["id"]),
    }


def test_console_streams_a_run_keeps_history_and_resets(client: TestClient, db: Session) -> None:
    agent = _agent(client)
    body = {"session_key": "console-test-1", "message": "Hello there"}
    first = client.post(f"/v1/agents/{agent['id']}/test", json=body, headers=_h(1))
    assert first.status_code == 200
    assert first.headers["content-type"].startswith("text/event-stream")
    events = _events(first.text)
    assert [e[0] for e in events] == ["run_started", "done"]
    done = events[-1][1]
    assert done["status"] == "replied" and done["reply"] == "echo: Hello there"

    client.post(f"/v1/agents/{agent['id']}/test", json={**body, "message": "Again"}, headers=_h(1))
    session = db.scalar(select(AiSession).where(AiSession.test_key == "console-test-1"))
    assert session is not None
    assert [m["content"] for m in session.state["history"]] == [
        "Hello there",
        "echo: Hello there",
        "Again",
        "echo: Again",
    ]
    runs = db.scalars(select(AiRun).where(AiRun.session_id == session.id)).all()
    assert [r.trigger for r in runs] == ["test", "test"] and all(r.finished_at for r in runs)
    assert db.scalars(select(AiRunStep).where(AiRunStep.run_id == runs[0].id)).first() is not None

    reset = client.delete(f"/v1/agents/{agent['id']}/test/console-test-1", headers=_h(1))
    assert reset.status_code == 204
    assert db.scalar(select(AiSession).where(AiSession.test_key == "console-test-1")) is None

    bad_key = client.post(
        f"/v1/agents/{agent['id']}/test", json={"session_key": "x", "message": "hi"}, headers=_h(1)
    )
    assert bad_key.status_code == 422
    supervisor = client.post(f"/v1/agents/{agent['id']}/test", json=body, headers=_h(2))
    assert supervisor.status_code == 403


def test_console_streams_tool_events_and_checks_workspace(
    client: TestClient, db: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    from app.providers.base import ChatRequest, ChatResult, ToolCall
    from app.providers.fake import FakeChatProvider
    from app.routers import test_console

    child = _agent(client, name="Orders")
    root = _agent(client, name="Front", sub_agent_ids=[child["id"]])
    # A new agent starts off (eval gate, wayfinder #25); only an active sub-agent is delegated to.
    found = db.get(Agent, child["id"])
    assert found is not None
    found.is_active = True
    db.commit()

    def delegate(request: ChatRequest) -> ChatResult:
        return ChatResult("", tool_calls=(ToolCall("c1", request.tools[0].name, {"task": "A7?"}),))

    provider = FakeChatProvider([delegate, ChatResult("A7 shipped"), ChatResult("It shipped.")])
    monkeypatch.setattr(test_console, "provider_for", lambda *a, **k: (provider, "m"))
    body = {"session_key": "console-tools-1", "message": "Where is A7?"}
    events = _events(client.post(f"/v1/agents/{root['id']}/test", json=body, headers=_h(1)).text)
    assert [e[0] for e in events] == ["run_started", "tool_call", "tool_result", "done"]
    assert events[1][1]["arguments"] == {"task": "A7?"}
    assert events[2][1]["ok"] is True and events[2][1]["excerpt"] == "A7 shipped"
    assert events[3][1]["reply"] == "It shipped."

    # Another workspace can neither run, reset nor read this agent.
    assert client.post(f"/v1/agents/{root['id']}/test", json=body, headers=_h(3)).status_code == 404
    reset = client.delete(f"/v1/agents/{root['id']}/test/console-tools-1", headers=_h(3))
    assert reset.status_code == 404


def test_supervisor_cannot_change_and_foreign_skills_are_refused(client: TestClient) -> None:
    agent = _agent(client)
    skill = client.post("/v1/skills", json={"name": "S", "instructions": "x"}, headers=_h(1)).json()
    for method, path in (
        ("put", f"/v1/agents/{agent['id']}"),
        ("delete", f"/v1/agents/{agent['id']}"),
        ("put", f"/v1/skills/{skill['id']}"),
        ("delete", f"/v1/skills/{skill['id']}"),
    ):
        kwargs = {"json": {"name": "N", "instructions": "y"}} if method == "put" else {}
        assert getattr(client, method)(path, headers=_h(2), **kwargs).status_code == 403
    foreign = client.post(
        "/v1/agents", json={"name": "F", "soul": "x", "skill_ids": [skill["id"]]}, headers=_h(3)
    )
    assert foreign.status_code == 422


def test_a_second_request_with_a_new_key_reuses_the_session(
    client: TestClient, db: Session
) -> None:
    agent = _agent(client)
    body = {"session_key": "console-twice-1", "message": "hi"}
    client.post(f"/v1/agents/{agent['id']}/test", json=body, headers=_h(1))
    client.post(f"/v1/agents/{agent['id']}/test", json=body, headers=_h(1))
    sessions = db.scalars(select(AiSession).where(AiSession.test_key == "console-twice-1")).all()
    assert len(sessions) == 1
