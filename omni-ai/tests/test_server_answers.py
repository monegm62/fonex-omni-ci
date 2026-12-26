"""Answers of omni-ai, saved for omni-web: its tests compare each file with the type the web app
reads it as (``omni-web/tests/server-answers.test.ts``). A changed answer fails here until its file
is written again: ``SAVE_SERVER_ANSWERS=1 pytest tests/test_server_answers.py``."""

import json
import os
import re
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session
from test_agent_versions import NEW, published
from test_agents_api import _agent, _h

from app.models import AgentNotice, AgentVersion, CustomTool, KbSource, McpConnection, McpTool
from app.routers import evals as evals_router

DIR = Path(__file__).parents[2] / "omni-web/tests/server-answers"
_MOMENT = re.compile(r"\d{4}-\d\d-\d\dT[\d:.]+(Z|[+-]\d\d:\d\d)?")


def _steady(value: Any, key: str = "") -> Any:
    """Without what is another value in every run: ids and moments."""
    if isinstance(value, dict):
        return {k: _steady(v, k) for k, v in value.items()}
    if isinstance(value, list):
        return [_steady(v, key) for v in value]
    if isinstance(value, str) and _MOMENT.fullmatch(value):
        return "2026-01-15T10:00:00+00:00"
    if type(value) is int and re.search(r"(^|_)ids?$", key):
        return 1
    return value


def _expect_saved(name: str, answer: Any) -> None:
    file, steady = DIR / f"{name}.json", _steady(answer)
    if os.environ.get("SAVE_SERVER_ANSWERS") == "1":
        DIR.mkdir(exist_ok=True)
        text = json.dumps(steady, ensure_ascii=False, indent=2) + "\n"
        file.write_text(text, encoding="utf-8", newline="\n")
    assert steady == json.loads(file.read_text(encoding="utf-8"))


def _tools(db: Session) -> list[dict[str, Any]]:
    server = McpConnection(
        account_id=1, name="Orders", transport="streamable_http", url="https://mcp.example.test"
    )
    db.add(server)
    db.flush()
    schema = {"type": "object", "properties": {"phone": {"type": "string"}}}
    found = McpTool(connection_id=server.id, account_id=1, name="find_order", input_schema=schema)
    own = CustomTool(
        account_id=1, name="size_table", source_code="def f(): ...", entry_function="f"
    )
    db.add_all([found, own])
    db.commit()
    return [
        {"kind": "mcp", "mcp_tool_id": found.id, "customer_params": {"phone": "phone"}},
        {"kind": "custom", "custom_tool_id": own.id},
        {"kind": "builtin", "builtin_key": "handover"},
    ]


def test_the_list_of_ai_agents_and_one(
    client: TestClient, db: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(evals_router, "enqueue_eval_run", lambda _run: None)
    agent = published(db, name="Sales")
    source = KbSource(account_id=1, kind="file", name="Store FAQ")
    db.add(source)
    db.commit()
    skill = client.post(
        "/v1/skills", json={"name": "Sizes", "instructions": "Use the table."}, headers=_h(1)
    ).json()
    other = _agent(client, name="Returns", is_active=False)
    links = {"skill_ids": [skill["id"]], "sub_agent_ids": [other["id"]], "source_ids": [source.id]}
    changed = client.put(
        f"/v1/agents/{agent.id}",
        json={"soul": NEW, "tools": _tools(db), **links},
        headers=_h(1),
    )
    assert changed.status_code == 200, changed.text
    draft = db.scalars(select(AgentVersion).where(AgentVersion.status == "draft")).one()
    db.add(
        AgentNotice(
            account_id=1,
            agent_id=agent.id,
            version_id=draft.id,
            reason_code="eval_critical_failed",
            failed_cases=[{"name": "guard", "severity": "critical"}],
        )
    )
    db.commit()
    _expect_saved("ai-agents", client.get("/v1/agents", headers=_h(1)).json())
    _expect_saved("ai-agent", client.get(f"/v1/agents/{agent.id}", headers=_h(1)).json())
