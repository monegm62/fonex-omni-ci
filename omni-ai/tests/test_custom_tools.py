"""Custom Tools (Phase 7 S5): table, API, parameter parsing and the test run.

Runs go through the real sandbox with the ``subprocess`` backend (CI / development).
"""

import contextlib
import io
import json
import logging
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app import custom_tools as ct
from app.auth import AuthenticatedActor, get_current_actor
from app.config import Settings, get_settings
from app.db import get_session
from app.main import app
from app.models import Agent, AgentTool, CustomTool
from app.sandbox.runner import SandboxBackend, SandboxRefused
from app.secret_box import decrypt_string, encrypt_string, resolve_key
from app.workspace import WorkspaceActor, get_access_client

OMNI_AI = Path(__file__).resolve().parent.parent
SECRET = "sk-live-very-secret-4242"
SOURCE = '''
import os

def lookup(order_id: str, qty: int = 1, express: bool = False):
    """Look up an order."""
    print("looking up", order_id)
    return {"order": order_id, "qty": qty, "express": express}

def helper():
    return 1
'''
LEAKY = """
import os

def leak():
    print("key is", os.environ["API_KEY"])
    return os.environ["API_KEY"]
"""


# --- table and migration ---------------------------------------------------------------------


def _tool(db: Session, account_id: int = 1, name: str = "lookup") -> CustomTool:
    tool = CustomTool(
        account_id=account_id,
        name=name,
        language="python",
        source_code=SOURCE,
        entry_function="lookup",
        parameters=[],
        secrets_enc=[],
        env_prefix="OMNI",
        network_allow_list=[],
    )
    db.add(tool)
    db.flush()
    return tool


def test_names_are_unique_per_workspace(db: Session) -> None:
    _tool(db, 1)
    _tool(db, 2)
    db.commit()
    with pytest.raises(IntegrityError):
        _tool(db, 1)


def test_an_agent_tool_of_kind_custom_needs_its_custom_tool_id(db: Session) -> None:
    agent = Agent(account_id=1, name="Sales", soul="Sell.")
    db.add(agent)
    db.flush()
    tool = _tool(db)
    db.add(AgentTool(agent_id=agent.id, tool_kind="custom", custom_tool_id=tool.id))
    db.commit()
    db.add(AgentTool(agent_id=agent.id, tool_kind="custom"))
    with pytest.raises(IntegrityError):
        db.commit()
    db.rollback()
    db.add(AgentTool(agent_id=agent.id, tool_kind="mcp", custom_tool_id=tool.id))
    with pytest.raises(IntegrityError):
        db.commit()


def _offline_sql(monkeypatch: pytest.MonkeyPatch, revisions: str, *, down: bool = False) -> str:
    from alembic.config import Config

    from alembic import command

    monkeypatch.chdir(OMNI_AI)
    config = Config(str(OMNI_AI / "alembic.ini"))
    out = io.StringIO()
    config.output_buffer = out
    (command.downgrade if down else command.upgrade)(config, revisions, sql=True)
    return out.getvalue()


def test_the_s5_migration_is_reversible(monkeypatch: pytest.MonkeyPatch) -> None:
    up = _offline_sql(monkeypatch, "20261223_0006:20261224_0007")
    down = _offline_sql(monkeypatch, "20261224_0007:20261223_0006", down=True)
    assert "CREATE TABLE omni_ai.custom_tools" in up
    assert "ux_custom_tools_account_name" in up
    assert "custom_tool_id" in up and "tool_kind = 'custom'" in up
    assert "ux_agent_tools_custom" in up
    assert "DROP TABLE omni_ai.custom_tools" in down
    assert "tool_kind = 'custom'" not in down.split("ck_agent_tools_kind")[-1]


# --- API -------------------------------------------------------------------------------------


@pytest.fixture()
def api(db: Session) -> Iterator[TestClient]:
    members = {1: "admin", 2: "supervisor", 3: "admin"}

    class _Access:
        def resolve(self, actor: AuthenticatedActor, workspace_id: int) -> WorkspaceActor | None:
            role = members.get(workspace_id)
            return WorkspaceActor(workspace_id, 42, role, actor.email) if role else None

    access = _Access()
    app.dependency_overrides[get_current_actor] = lambda: AuthenticatedActor(
        "sub-1", "admin@demo.local"
    )
    app.dependency_overrides[get_access_client] = lambda: access
    app.dependency_overrides[get_session] = lambda: db
    app.dependency_overrides[get_settings] = lambda: Settings()
    yield TestClient(app)
    app.dependency_overrides.clear()


def _h(workspace: int) -> dict[str, str]:
    return {"X-Omni-Workspace-Id": str(workspace)}


def _body(**overrides: object) -> dict[str, Any]:
    return {
        "name": "order-lookup",
        "description": "Finds an order by its number.",
        "language": "python",
        "source_code": SOURCE,
        "entry_function": "lookup",
        "parameters": [{"name": "order_id", "description": "The order number"}],
        "secrets": [{"name": "API_KEY", "value": SECRET}],
        **overrides,
    }


def _create(api: TestClient, workspace: int = 1, **overrides: object) -> dict[str, Any]:
    response = api.post("/v1/custom-tools", json=_body(**overrides), headers=_h(workspace))
    assert response.status_code == 201, response.text
    result: dict[str, Any] = response.json()
    return result


def test_create_detects_the_parameters_and_never_returns_secrets(
    api: TestClient, db: Session
) -> None:
    created = _create(api)
    assert created["name"] == "order-lookup" and created["language"] == "python"
    assert created["parameters"] == [
        {
            "name": "order_id",
            "type": "str",
            "required": True,
            "default": None,
            "description": "The order number",
        },
        {"name": "qty", "type": "int", "required": False, "default": 1, "description": ""},
        {
            "name": "express",
            "type": "bool",
            "required": False,
            "default": False,
            "description": "",
        },
    ]
    assert created["secrets"] == [{"name": "API_KEY", "saved": True}]
    assert created["env_prefix"] == "OMNI"
    assert created["context_env"] == [
        {"name": "OMNI_JWT", "key": "JWT", "note": "Auto injected"},
        {"name": "OMNI_MESSAGE", "key": "MESSAGE", "note": "Auto injected"},
    ]
    assert created["network_allow_list"] == [] and created["network_notice"] is None
    assert SECRET not in json.dumps(created)
    row = db.get_one(CustomTool, created["id"])
    assert SECRET not in json.dumps(row.secrets_enc)
    sealed = row.secrets_enc[0]["value_enc"]
    assert decrypt_string(sealed, resolve_key()) == SECRET
    shown = api.get(f"/v1/custom-tools/{created['id']}", headers=_h(1)).json()
    assert SECRET not in json.dumps(shown) and shown["used_by"] == []
    listed = api.get("/v1/custom-tools", headers=_h(1)).json()["items"]
    assert [t["name"] for t in listed] == ["order-lookup"] and SECRET not in json.dumps(listed)
    assert "source_code" not in listed[0]


def test_search_filters_by_name(api: TestClient) -> None:
    _create(api, name="order-lookup")
    _create(api, name="stock_check", secrets=[])
    found = api.get("/v1/custom-tools", params={"q": "stock"}, headers=_h(1)).json()["items"]
    assert [t["name"] for t in found] == ["stock_check"]
    assert api.get("/v1/custom-tools", params={"q": "%"}, headers=_h(1)).json()["items"] == []


@pytest.mark.parametrize(
    ("overrides", "message"),
    [
        ({"name": " "}, "Name is required"),
        (
            {"name": "order lookup"},
            "Use up to 64 letters, numbers, hyphens or underscores, no spaces.",
        ),
        ({"name": "x" * 65}, "Use up to 64 letters, numbers, hyphens or underscores, no spaces."),
        ({"description": "d" * 1001}, "Description must be 1000 characters or fewer"),
        ({"language": ""}, "Language is required"),
        ({"source_code": "  "}, "Source code is required"),
        ({"entry_function": ""}, "Entry function is required"),
        ({"entry_function": "missing"}, "The function 'missing' is not defined."),
        ({"source_code": "def lookup(:\n"}, "Fix the errors in the code."),
        (
            {"source_code": "def lookup(when: set):\n    return 1\n"},
            "This parameter type is not supported.",
        ),
        ({"source_code": "x" * (200 * 1024 + 1)}, "The code is too large (over 200 KB)."),
        (
            {"secrets": [{"name": "api_key", "value": "v"}]},
            "Use uppercase letters, digits and underscores; can't start with a digit",
        ),
        ({"secrets": [{"name": "PATH", "value": "v"}]}, "This name is reserved"),
        ({"secrets": [{"name": "OMNI_JWT", "value": "v"}]}, "This name is reserved"),
        ({"secrets": [{"name": "NEW_KEY", "value": " "}]}, "Value is required"),
        (
            {"secrets": [{"name": "K", "value": "aaaaaa"}, {"name": "K", "value": "bbbbbb"}]},
            "Secret names must be unique",
        ),
        ({"network_allow_list": ["not a host"]}, "Enter a valid host name"),
    ],
)
def test_validation_messages(api: TestClient, overrides: dict[str, object], message: str) -> None:
    response = api.post("/v1/custom-tools", json=_body(**overrides), headers=_h(1))
    assert response.status_code == 422, response.text
    assert response.json()["detail"] == message
    assert SECRET not in response.text


def test_javascript_is_refused_for_now(api: TestClient) -> None:
    response = api.post("/v1/custom-tools", json=_body(language="javascript"), headers=_h(1))
    assert response.status_code == 422 and response.json()["detail"] == ct.JAVASCRIPT_MESSAGE


def test_a_duplicate_name_is_refused(api: TestClient) -> None:
    _create(api)
    again = api.post("/v1/custom-tools", json=_body(), headers=_h(1))
    assert again.status_code == 409 and again.json()["detail"] == "Duplicate name"
    _create(api, workspace=3)  # another workspace may use the name


def test_update_keeps_a_blank_secret_and_descriptions_of_parameters_that_stay(
    api: TestClient, db: Session
) -> None:
    created = _create(api)
    before = db.get_one(CustomTool, created["id"]).secrets_enc[0]["value_enc"]
    new_source = SOURCE.replace("express: bool = False", "note: str = 'x'")
    updated = api.put(
        f"/v1/custom-tools/{created['id']}",
        json={
            "source_code": new_source,
            "secrets": [{"name": "API_KEY", "value": ""}, {"name": "OTHER", "value": "o-123456"}],
        },
        headers=_h(1),
    )
    assert updated.status_code == 200, updated.text
    body = updated.json()
    assert [p["name"] for p in body["parameters"]] == ["order_id", "qty", "note"]
    assert body["parameters"][0]["description"] == "The order number"
    assert body["secrets"] == [{"name": "API_KEY", "saved": True}, {"name": "OTHER", "saved": True}]
    row = db.get_one(CustomTool, created["id"])
    assert row.secrets_enc[0]["value_enc"] == before
    removed = api.put(f"/v1/custom-tools/{created['id']}", json={"secrets": []}, headers=_h(1))
    assert removed.json()["secrets"] == []
    renamed = api.put(f"/v1/custom-tools/{created['id']}", json={"name": "lookup2"}, headers=_h(1))
    assert renamed.json()["name"] == "lookup2"
    described = api.put(
        f"/v1/custom-tools/{created['id']}",
        json={"parameters": [{"name": "qty", "description": "How many"}, {"name": "gone"}]},
        headers=_h(1),
    ).json()
    assert {p["name"]: p["description"] for p in described["parameters"]}["qty"] == "How many"


def test_an_allow_list_is_stored_and_its_limit_is_explained(api: TestClient) -> None:
    created = _create(api, network_allow_list=["api.example.com", "API.Example.com"])
    assert created["network_allow_list"] == ["api.example.com"]
    assert created["network_notice"] == ct.NETWORK_NOTICE
    run = api.post(
        f"/v1/custom-tools/{created['id']}/test",
        json={"arguments": {"order_id": "A"}},
        headers=_h(1),
    )
    assert run.status_code == 422 and run.json()["detail"] == ct.NETWORK_NOTICE


def test_supervisors_read_and_admins_change(api: TestClient) -> None:
    _create(api, workspace=3)
    assert api.get("/v1/custom-tools", headers=_h(2)).status_code == 200
    assert api.get("/v1/custom-tools/languages", headers=_h(2)).status_code == 200
    assert api.post("/v1/custom-tools", json=_body(), headers=_h(2)).status_code == 403
    assert (
        api.post("/v1/custom-tools/parse", json={"source_code": SOURCE}, headers=_h(2)).status_code
        == 403
    )


def test_workspaces_never_see_each_others_tools(api: TestClient) -> None:
    other = _create(api, workspace=3)
    assert api.get(f"/v1/custom-tools/{other['id']}", headers=_h(1)).status_code == 404
    assert api.put(f"/v1/custom-tools/{other['id']}", json={}, headers=_h(1)).status_code == 404
    assert api.delete(f"/v1/custom-tools/{other['id']}", headers=_h(1)).status_code == 404
    assert (
        api.post(f"/v1/custom-tools/{other['id']}/test", json={}, headers=_h(1)).status_code == 404
    )
    assert api.get("/v1/custom-tools", headers=_h(1)).json()["items"] == []


def test_deleting_a_tool_unlinks_the_agents_that_use_it(api: TestClient, db: Session) -> None:
    created = _create(api)
    agent = api.post(
        "/v1/agents",
        json={
            "name": "Sales",
            "soul": "Sell.",
            "tools": [{"kind": "custom", "custom_tool_id": created["id"], "hitl": True}],
        },
        headers=_h(1),
    )
    assert agent.status_code == 201, agent.text
    tool = agent.json()["tools"][0]
    assert tool["kind"] == "custom" and tool["name"] == "order-lookup"
    assert tool["custom_tool_id"] == created["id"] and tool["terminal"] is True
    assert tool["available"] is True
    shown = api.get(f"/v1/custom-tools/{created['id']}", headers=_h(1)).json()
    assert shown["used_by"] == [{"id": agent.json()["id"], "name": "Sales"}]
    assert api.delete(f"/v1/custom-tools/{created['id']}", headers=_h(1)).status_code == 204
    assert db.scalars(select(AgentTool)).all() == []
    assert api.get(f"/v1/agents/{agent.json()['id']}", headers=_h(1)).json()["tools"] == []


def test_agents_cannot_use_another_workspaces_tool(api: TestClient) -> None:
    other = _create(api, workspace=3)
    refused = api.post(
        "/v1/agents",
        json={
            "name": "S",
            "soul": "s",
            "tools": [{"kind": "custom", "custom_tool_id": other["id"]}],
        },
        headers=_h(1),
    )
    assert refused.status_code == 422
    assert refused.json()["detail"] == f"Unknown custom tool ids: [{other['id']}]"
    bad = api.post(
        "/v1/agents",
        json={"name": "S", "soul": "s", "tools": [{"kind": "custom"}]},
        headers=_h(1),
    )
    assert bad.status_code == 422 and bad.json()["detail"] == "A custom tool needs custom_tool_id"


# --- languages and packages ------------------------------------------------------------------


def test_languages_report_what_the_sandbox_can_import(
    api: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    ct.clear_package_cache()
    items = api.get("/v1/custom-tools/languages", headers=_h(1)).json()["items"]
    python = next(i for i in items if i["key"] == "python")
    javascript = next(i for i in items if i["key"] == "javascript")
    assert python["available"] is True and python["name"] == "Python"
    import importlib.util

    expected = [n for n in ct.ALLOWED_PACKAGES if importlib.util.find_spec(n) is not None]
    assert [p["name"] for p in python["packages"]] == expected
    assert javascript["available"] is False and javascript["notice"] == ct.JAVASCRIPT_MESSAGE
    assert python["empty_message"] == "No packages available"


def test_the_package_probe_reports_found_packages_with_versions(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    ct.clear_package_cache()
    monkeypatch.setattr(ct, "ALLOWED_PACKAGES", ("json", "nope_not_here", "pytest"))
    try:
        found = ct.available_packages(SandboxBackend.SUBPROCESS)
    finally:
        ct.clear_package_cache()
    names = [p["name"] for p in found]
    assert "json" in names and "nope_not_here" not in names and "pytest" in names
    assert next(p for p in found if p["name"] == "pytest")["version"]


def test_a_failed_probe_means_no_packages(monkeypatch: pytest.MonkeyPatch) -> None:
    ct.clear_package_cache()

    def refuse(*_args: object, **_kwargs: object) -> object:
        raise SandboxRefused("no")

    monkeypatch.setattr(ct, "run_tool", refuse)
    try:
        assert ct.available_packages(SandboxBackend.SUBPROCESS) == ()
    finally:
        ct.clear_package_cache()


# --- parse -----------------------------------------------------------------------------------


def _parse(api: TestClient, **body: object) -> dict[str, Any]:
    response = api.post("/v1/custom-tools/parse", json=body, headers=_h(1))
    assert response.status_code == 200, response.text
    result: dict[str, Any] = response.json()
    return result


def test_parse_lists_functions_and_parameters(api: TestClient) -> None:
    parsed = _parse(api, source_code=SOURCE, entry_function="lookup")
    assert parsed["functions"] == ["lookup", "helper"] and parsed["entry_found"] is True
    assert [p["name"] for p in parsed["parameters"]] == ["order_id", "qty", "express"]
    assert (parsed["messages"]["functions"], parsed["messages"]["parameters"]) == (None, None)
    assert parsed["syntax_error"] is None and parsed["from_last_good"] is False


def test_parse_messages(api: TestClient) -> None:
    none = _parse(api, source_code=SOURCE, entry_function="helper")
    assert none["parameters"] == []
    assert none["messages"]["parameters"] == "This function takes no parameters."
    pick = _parse(api, source_code=SOURCE)
    assert pick["messages"]["parameters"] == "Select an entry function to see its parameters."
    unsupported = _parse(api, source_code="def f(a: set, *rest):\n    pass\n", entry_function="f")
    assert [p["error"] for p in unsupported["parameters"]] == [
        "This parameter type is not supported.",
        "This parameter type is not supported.",
    ]
    broken = _parse(api, source_code="def lookup(:\n", entry_function="lookup")
    assert broken["syntax_error"].startswith("line 1:")
    assert broken["messages"]["parameters"] == "Fix the errors in the code."
    good = _parse(api, source_code=SOURCE, entry_function="lookup")
    kept = _parse(
        api,
        source_code="def lookup(:\n",
        entry_function="lookup",
        last_good={k: good[k] for k in ("functions", "parameters", "entry_found")},
    )
    assert kept["from_last_good"] is True
    assert [p["name"] for p in kept["parameters"]] == ["order_id", "qty", "express"]
    syntax = "Your code has a syntax error, so "
    assert {k: v for k, v in kept["messages"].items() if not k.endswith("_values")} == {
        "functions_code": "last_good_functions",
        "parameters_code": "last_good_parameters",
        "functions": syntax + "this list is from the last version that didn't.",
        "parameters": syntax + "these parameters are from the last version that didn't.",
    }
    js = api.post(
        "/v1/custom-tools/parse",
        json={"source_code": "x", "language": "javascript"},
        headers=_h(1),
    )
    assert js.status_code == 422 and js.json()["detail"] == ct.JAVASCRIPT_MESSAGE


# --- test run --------------------------------------------------------------------------------


def _test(api: TestClient, tool_id: int, **body: object) -> Any:
    return api.post(f"/v1/custom-tools/{tool_id}/test", json=body, headers=_h(1))


def test_a_test_run_returns_the_value_and_the_terminal_output(api: TestClient) -> None:
    created = _create(api)
    run = _test(api, created["id"], arguments={"order_id": "A7", "qty": 2}, source_code=SOURCE)
    assert run.status_code == 200, run.text
    body = run.json()
    assert body["ok"] is True and body["error"] is None
    assert body["value"] == {"order": "A7", "qty": 2, "express": False}
    assert "looking up A7" in body["output"] and body["duration_ms"] >= 0


def test_a_test_run_reports_an_exception(api: TestClient) -> None:
    source = "def boom(x: int):\n    raise ValueError(f'bad {x}')\n"
    created = _create(api, source_code=source, entry_function="boom", parameters=[], secrets=[])
    body = _test(api, created["id"], arguments={"x": 3}).json()
    assert body["ok"] is False and body["error_code"] == "exception"
    assert body["error"] == "ValueError: bad 3" and "Traceback" in body["output"]


def test_a_test_run_that_runs_too_long_times_out(
    api: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(ct, "WALL_SECONDS", 1.0)
    source = "import time\n\ndef slow():\n    time.sleep(30)\n"
    created = _create(api, source_code=source, entry_function="slow", parameters=[], secrets=[])
    body = _test(api, created["id"]).json()
    assert body["ok"] is False and body["error_code"] == "timeout"
    assert body["error"] == "The tool did not finish within 1 second."


def test_the_timeout_message_names_the_limit_not_the_time_left_after_waiting(
    api: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    # CI showed "within 0.9981 seconds": the run gets what is left of the limit after waiting
    # for the workspace's test slot, and the message printed that leftover.
    monkeypatch.setattr(ct, "WALL_SECONDS", 1.0)
    real_slot = ct.test_run_slot

    @contextlib.contextmanager
    def slow_slot(*args: Any) -> Iterator[float]:
        with real_slot(*args) as left:
            yield left - 0.0019  # a little time passed before the run started

    monkeypatch.setattr(ct, "test_run_slot", slow_slot)
    source = "import time\n\ndef slow():\n    time.sleep(30)\n"
    created = _create(api, source_code=source, entry_function="slow", parameters=[], secrets=[])
    body = _test(api, created["id"]).json()
    assert body["error_code"] == "timeout"
    assert body["error"] == "The tool did not finish within 1 second."


def test_unsaved_changes_must_be_saved_before_testing(api: TestClient) -> None:
    created = _create(api)
    changed = _test(api, created["id"], source_code=SOURCE + "\n# edit\n", arguments={})
    assert changed.status_code == 409
    assert changed.json()["detail"] == "You have unsaved changes. Please save first before testing."
    other_entry = _test(api, created["id"], source_code=SOURCE, entry_function="helper")
    assert other_entry.status_code == 409


@pytest.mark.parametrize(
    "arguments",
    [
        {},
        {"order_id": ""},
        {"order_id": 5},
        {"order_id": "A", "qty": "2"},
        {"order_id": "A", "qty": True},
        {"order_id": "A", "nope": 1},
    ],
)
def test_test_run_arguments_are_checked(api: TestClient, arguments: dict[str, object]) -> None:
    created = _create(api)
    bad = _test(api, created["id"], arguments=arguments)
    assert bad.status_code == 422
    assert bad.json()["detail"] == "Check the parameters. A value is empty or invalid."


def test_secrets_are_redacted_from_test_output_value_and_logs(
    api: TestClient, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level(logging.DEBUG)
    created = _create(api, source_code=LEAKY, entry_function="leak", parameters=[])
    body = _test(api, created["id"]).json()
    assert body["ok"] is True
    assert SECRET not in json.dumps(body) and "***" in body["output"] and body["value"] == "***"
    assert SECRET not in caplog.text


def test_the_context_reaches_the_tool_as_environment_variables(api: TestClient) -> None:
    source = (
        "import os\n\ndef ctx():\n"
        "    return {'message': os.environ['OMNI_MESSAGE'], 'jwt': os.environ['OMNI_JWT'][:3]}\n"
    )
    created = _create(api, source_code=source, entry_function="ctx", parameters=[], secrets=[])
    body = _test(api, created["id"], message="Where is my order?").json()
    assert body["ok"] is True and body["value"]["message"] == "Where is my order?"
    assert body["value"]["jwt"] == "eyJ"


def test_a_sandbox_refusal_is_a_503(api: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    created = _create(api)

    def refuse(*_args: object, **_kwargs: object) -> object:
        raise SandboxRefused("Custom tools run only inside bubblewrap in production.")

    monkeypatch.setattr(ct, "run_tool", refuse)
    refused = _test(api, created["id"], arguments={"order_id": "A"})
    assert refused.status_code == 503
    assert refused.json()["detail"] == "Custom tools run only inside bubblewrap in production."


def test_unreadable_saved_secrets_ask_for_the_values_again(api: TestClient, db: Session) -> None:
    created = _create(api)
    row = db.get_one(CustomTool, created["id"])
    row.secrets_enc = [{"name": "API_KEY", "value_enc": "v1:broken"}]
    db.commit()
    bad = _test(api, created["id"], arguments={"order_id": "A"})
    assert bad.status_code == 422 and bad.json()["detail"] == ct.SECRETS_UNREADABLE_MESSAGE


# --- sandbox configuration -------------------------------------------------------------------


def test_production_needs_bubblewrap_at_start_up(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("OMNI_SECRETS_KEY", "test-only-key")
    prod = {
        "app_env": "production",
        "omni_oidc_issuer": "https://id.example/realms/x",
        "omni_oidc_jwks_url": "https://id.example/certs",
        "omni_oidc_client_id": "web",
        "omni_service_token_secret": "s" * 32,
    }
    monkeypatch.setattr(ct, "binary_works", lambda _path: True)
    with pytest.raises(SandboxRefused):
        ct.startup_check(Settings(**prod, omni_ai_sandbox="subprocess"))
    assert ct.startup_check(Settings(**prod)) is SandboxBackend.BUBBLEWRAP
    bwrap = Settings(**prod, omni_ai_sandbox="bwrap")
    assert ct.startup_check(bwrap) is SandboxBackend.BUBBLEWRAP
    assert ct.startup_check(Settings()) is SandboxBackend.SUBPROCESS
    assert ct.sandbox_options(Settings(**prod)) == (SandboxBackend.BUBBLEWRAP, True)
    assert ct.sandbox_options(Settings()) == (SandboxBackend.SUBPROCESS, False)
    dev_bwrap = Settings(omni_ai_sandbox="bwrap", omni_ai_sandbox_systemd_scope=False)
    assert ct.sandbox_options(dev_bwrap) == (SandboxBackend.BUBBLEWRAP, False)


def test_the_service_starts_with_the_development_sandbox() -> None:
    with TestClient(app) as client:  # runs the start-up check
        assert client.get("/health").status_code == 200


# --- service rules ---------------------------------------------------------------------------


def test_argument_types_follow_the_detected_annotations() -> None:
    params = [
        {"name": n, "type": t, "required": False, "default": None}
        for n, t in (("f", "float"), ("b", "bool"), ("l", "list"), ("d", "dict"), ("x", None))
    ]
    ct.check_arguments(params, {"f": 1, "b": True, "l": [1], "d": {"a": 1}})
    for bad in ({"f": True}, {"b": 1}, {"l": {}}, {"d": []}, {"x": "y"}):
        with pytest.raises(ct.CustomToolError):
            ct.check_arguments(params, bad)


def test_execute_refuses_what_cannot_start_and_hides_secrets_in_values(db: Session) -> None:
    tool = _tool(db)
    context = ct.CallContext(message="hi", token="jwt-token-123456")
    tool.language = "javascript"
    with pytest.raises(ct.CustomToolError, match="JavaScript"):
        ct.execute(tool, {}, context, production=False)
    tool.language = "python"
    # A reserved name saved before the rule existed: refused by the sandbox before it starts.
    tool.secrets_enc = [{"name": "PATH", "value_enc": encrypt_string("x" * 8, resolve_key())}]
    with pytest.raises(ct.CustomToolError, match="This name is reserved"):
        ct.execute(tool, {"order_id": "A"}, context, production=False)
    assert ct._hide(["jwt-token-123456", {"jwt-token-123456": 1}], ["jwt-token-123456"]) == [
        "***",
        {"***": 1},
    ]


def test_a_refused_backend_is_a_tool_error_for_the_model(
    db: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    def refuse(*_args: object, **_kwargs: object) -> object:
        raise SandboxRefused("Custom tools run only inside bubblewrap in production.")

    monkeypatch.setattr(ct, "run_tool", refuse)
    with pytest.raises(ct.CustomToolError, match="bubblewrap"):
        ct.call_for_model(
            _tool(db),
            {},
            ct.CallContext("hi", "t"),
            production=False,
            wall_seconds=1,
        )


def test_a_probe_without_a_list_is_asked_again(monkeypatch: pytest.MonkeyPatch) -> None:
    from app.sandbox.runner import RunResult

    calls: list[int] = []

    def nothing(*_args: object, **_kwargs: object) -> RunResult:
        calls.append(1)
        return RunResult(False, None, "boom", "exception", "", False, 1)

    ct.clear_package_cache()
    monkeypatch.setattr(ct, "run_tool", nothing)
    try:
        assert ct.available_packages(SandboxBackend.SUBPROCESS) == ()
        assert ct.available_packages(SandboxBackend.SUBPROCESS) == ()
    finally:
        ct.clear_package_cache()
    assert len(calls) == 2


def test_languages_without_an_allowed_backend_list_no_packages(api: TestClient) -> None:
    app.dependency_overrides[get_settings] = lambda: Settings(omni_ai_sandbox="nsjail-ish")
    items = api.get("/v1/custom-tools/languages", headers=_h(1)).json()["items"]
    assert items[0]["packages"] == []


def test_update_changes_each_field(api: TestClient) -> None:
    created = _create(api)
    updated = api.put(
        f"/v1/custom-tools/{created['id']}",
        json={
            "description": "New text",
            "language": "Python",
            "network_allow_list": ["shop.example"],
        },
        headers=_h(1),
    ).json()
    assert updated["description"] == "New text" and updated["language"] == "python"
    assert updated["network_allow_list"] == ["shop.example"]
    assert updated["context_env"][0]["name"] == "OMNI_JWT"
    too_long = api.put(
        f"/v1/custom-tools/{created['id']}",
        json={"secrets": [{"name": "API_KEY", "value": "x" * (33 * 1024)}]},
        headers=_h(1),
    )
    assert too_long.status_code == 422 and too_long.json()["detail"] == "Value is required"
    taken = _create(api, name="other", secrets=[])
    clash = api.put(f"/v1/custom-tools/{taken['id']}", json={"name": "order-lookup"}, headers=_h(1))
    assert clash.status_code == 409
