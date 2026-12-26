"""Every sentence that reaches the web app has a code, and a better sentence keeps its code."""

import ast
import asyncio
import importlib
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
from fastapi import HTTPException, Response
from fastapi.responses import StreamingResponse
from fastapi.testclient import TestClient

from app import error_codes
from app.main import app
from app.models import EvalRun, SimRun
from app.routers import evals, simulations, test_console
from app.runtime.engine import TurnOutcome

APP = Path(__file__).resolve().parents[1] / "app"
REFUSALS = {
    "HTTPException",
    "_invalid",
    "_unprocessable",
    "ParseError",
    "StoreError",
    "WebsiteRefusedError",
    "SandboxRefused",
    # What ends a run: Test Chat, evals and simulations show it.
    "ProviderError",
    "_Handover",
    "Stop",
}


def _texts(node: ast.AST, names: dict[str, Any]) -> list[str]:
    """What an argument says; nothing for one that is only known when it runs."""
    if isinstance(node, ast.Constant):
        return [node.value] if isinstance(node.value, str) else []
    if isinstance(node, ast.JoinedStr):
        if not isinstance(node.values[0], ast.Constant):  # it begins with a label: see below
            return []
        return ["".join(str(p.value) if isinstance(p, ast.Constant) else "7" for p in node.values)]
    if isinstance(node, ast.IfExp):
        return _texts(node.body, names) + _texts(node.orelse, names)
    if isinstance(node, ast.Name):
        value = names.get(node.id)
        return [value] if isinstance(value, str) else []
    if isinstance(node, ast.Attribute) and isinstance(node.value, ast.Name):
        value = getattr(names.get(node.value.id), node.attr, None)
        return [value] if isinstance(value, str) else []
    return []


def _sentences() -> Iterator[tuple[str, str]]:
    for path in sorted(APP.rglob("*.py")):
        module = ".".join(path.relative_to(APP.parent).with_suffix("").parts)
        names = vars(importlib.import_module(module.removesuffix(".__init__")))
        for node in ast.walk(ast.parse(path.read_text(encoding="utf-8"))):
            found: list[ast.expr] = []
            if isinstance(node, ast.Call):
                called = node.func.id if isinstance(node.func, ast.Name) else ""
                if called in REFUSALS or (called == "McpCallError" and path.parent.name == "mcp"):
                    # The second word of a handover is its reason code already.
                    words = node.args[:1] if called == "_Handover" else node.args
                    found = [*words, *(k.value for k in node.keywords if k.arg == "detail")]
            elif isinstance(node, ast.FunctionDef) and node.name.endswith(
                ("_message", "_describe")
            ):
                found = [r.value for r in ast.walk(node) if isinstance(r, ast.Return) and r.value]
            for text in (t for arg in found for t in _texts(arg, names)):
                yield f"{path.relative_to(APP)}:{node.lineno}", text


# The settings of the server, told to its operator at the start (``app.check_start``).
OPERATOR = ("OMNI_AI_SANDBOX_SYSTEMD_SCOPE", "bubblewrap does not run", "systemd-run does not run")


def test_every_sentence_has_a_code() -> None:
    found = [(at, t) for at, t in _sentences() if not t.startswith(OPERATOR)]
    assert len(found) > 150
    kinds = ("agent", "skill")  # "Unknown {kind} ids: ..."
    found += [("agents_service.py", f"Unknown {kind} ids: [7]") for kind in kinds]
    found = [(at, text) for at, text in found if text != "Unknown 7 ids: 7"]
    unknown = [(at, text) for at, text in found if error_codes.find(text)[0] is None]
    assert not unknown, "add these to app/error_codes.json"


def test_one_sentence_has_one_code() -> None:
    texts = [text for texts in error_codes.CATALOGUE.values() for text in texts]
    assert len(texts) == len(set(texts))


def _labels(call: str) -> set[str]:
    """Every label that a sentence of ``call`` can begin with."""
    trees = [ast.parse(path.read_text(encoding="utf-8")) for path in APP.rglob("*.py")]
    calls = [node for tree in trees for node in ast.walk(tree) if isinstance(node, ast.Call)]
    given = [k for c in calls if ast.unparse(c.func) == call for k in c.keywords]
    return {str(k.value.value) for k in given if k.arg == "label" and _texts(k.value, {})}


def test_no_sentence_begins_with_a_value() -> None:
    """Such a sentence would also claim what somebody else's error ends with."""
    assert not [t for texts in error_codes.CATALOGUE.values() for t in texts if t[0] == "{"]
    said = "The MCP server returned an error: callback must use https"
    assert error_codes.find(said) == ("mcp_error", {"error": "callback must use https"})
    assert error_codes.find("Provider returned 400: image must use https")[0] is None


def test_every_label_of_an_address_or_a_provider_has_its_sentences() -> None:
    addresses = {"Base URL"} | _labels("check_public_https")
    providers = _labels("post_json") | _labels("get_json")
    assert len(addresses) == 6 and providers >= {"Anthropic", "Provider"}
    wanted = {
        **{f"{label} must use https": "address_not_https" for label in addresses},
        **{f"{label} must be a public https address": "address_not_public" for label in addresses},
        **{f"{p} returned a response that is not JSON": "provider_error" for p in providers},
        **{f"{p} returned an unexpected JSON shape": "provider_error" for p in providers},
    }
    assert {text: error_codes.find(text)[0] for text in wanted} == wanted


def test_the_values_of_a_sentence_come_with_the_code() -> None:
    said = "The store redirects to shop.example.com; use that address"
    assert error_codes.body(said) == {
        "detail": said,
        "code": "store_redirects",
        "values": {"host": "shop.example.com"},
    }
    assert error_codes.find("Azure said: quota") == (None, {})
    assert error_codes.field("error", None) == {
        "error": None,
        "error_code": None,
        "error_values": {},
    }


@pytest.fixture
def refusing() -> Iterator[TestClient]:
    def refuse(what: str) -> Response:
        details: dict[str, Any] = {
            "text": "Duplicate name",
            "other": "Azure said: quota",
            "own": {"reason_code": "draft_conflict"},
        }
        raise HTTPException(409, details[what], headers={"Retry-After": "7"})

    app.add_api_route("/refuse/{what}", refuse)
    route = app.router.routes[-1]
    with TestClient(app) as client:
        yield client
    app.router.routes.remove(route)


def test_an_answer_keeps_its_text_and_gets_the_code(refusing: TestClient) -> None:
    said = refusing.get("/refuse/text")
    assert (said.status_code, said.headers["retry-after"]) == (409, "7")
    assert said.json() == {"detail": "Duplicate name", "code": "duplicate_name", "values": {}}
    assert refusing.get("/refuse/other").json() == {
        "detail": "Azure said: quota",
        "code": None,
        "values": {},
    }
    # An answer that already carries a code of its own stays as it is.
    assert refusing.get("/refuse/own").json() == {"detail": {"reason_code": "draft_conflict"}}
    assert refusing.get("/no-such-page").json()["code"] == "not_found"


def test_a_run_says_why_it_ended_with_a_code() -> None:
    """Test Chat, eval runs and simulations."""
    why = "The stored API key cannot be read; save it again"
    code = {"error": why, "error_code": "provider_key_unreadable", "error_values": {}}
    ended = [
        TurnOutcome("failed", error=why).done_data(),
        evals._run_out(EvalRun(id=1, agent_id=1, mode="workspace", status="failed", error=why)),
        simulations._run_out(SimRun(id=1, scenario={}, version=None, status="failed", error=why)),
    ]
    for said in ended:
        assert {k: said[k] for k in code} == code


def test_a_test_chat_that_cannot_start_says_why_with_a_code() -> None:
    event = b"".join(
        chunk.encode() if isinstance(chunk, str) else bytes(chunk)
        for chunk in asyncio.run(_read(test_console._failed("No AI provider is configured")))
    )
    assert b'"error_code": "no_ai_provider"' in event


async def _read(response: StreamingResponse) -> list[str | bytes | memoryview]:
    return [chunk async for chunk in response.body_iterator]
