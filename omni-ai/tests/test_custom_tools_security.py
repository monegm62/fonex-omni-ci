"""S5 security review fixes and owner decisions (context token, fixed prefix, slots, start-up).

Every test here was run against the code before its fix and seen failing.
"""

import hashlib
import hmac
import json
import threading
import time
from collections.abc import Iterator
from typing import Any

import jwt
import pytest
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session
from test_custom_tools import SECRET, SOURCE, _create, _h, _test, api  # noqa: F401

from app import custom_tools as ct
from app.config import Settings
from app.main import app
from app.models import Agent, AgentTool, CustomTool
from app.providers.base import ChatResult, ToolCall, Usage
from app.providers.fake import FakeChatProvider
from app.runtime import engine
from app.runtime.engine import run_turn
from app.sandbox import runner
from app.sandbox.runner import (
    RunResult,
    SandboxBackend,
    SandboxInputError,
    SandboxLimits,
    SandboxRefused,
    ToolRun,
    run_tool,
    set_max_concurrent_runs,
)
from app.secret_box import SecretBoxError, encrypt_string, resolve_key
from app.service_token import ServiceTokenError, verify

SERVICE_SECRET = "s" * 40
PROD: dict[str, Any] = {
    "app_env": "production",
    "omni_oidc_issuer": "https://id.example/realms/x",
    "omni_oidc_jwks_url": "https://id.example/certs",
    "omni_oidc_client_id": "web",
    "omni_service_token_secret": SERVICE_SECRET,
}


def _token(**overrides: Any) -> str:
    values: dict[str, Any] = {
        "account_id": 1,
        "agent_id": 2,
        "run_id": 3,
        "conversation_id": 4,
        "tool_id": 7,
        "tool": "lookup",
        "wall_seconds": 15.0,
        "production": False,
        **overrides,
    }
    return ct.context_jwt(**values)


# --- A. the context token --------------------------------------------------------------------


def test_the_context_token_is_ed25519_per_tool_and_verifies_with_the_published_key(
    api: TestClient,  # noqa: F811
) -> None:
    token = _token()
    header = jwt.get_unverified_header(token)
    assert header["alg"] == "EdDSA" and header["kid"]
    published = api.get("/.well-known/jwks.json")  # no auth, no workspace header
    assert published.status_code == 200
    keys = published.json()["keys"]
    assert len(keys) == 1 and keys[0]["kty"] == "OKP" and keys[0]["crv"] == "Ed25519"
    assert "d" not in keys[0] and keys[0]["kid"] == header["kid"]
    public = jwt.PyJWK(keys[0]).key
    claims = jwt.decode(token, public, algorithms=["EdDSA"], audience="custom-tool:7")
    assert claims["iss"] == "omni-ai" and claims["account_id"] == 1
    assert claims["conversation_id"] == 4 and claims["jti"]
    assert claims["exp"] - claims["iat"] == 45  # wall time + 30 s
    with pytest.raises(jwt.InvalidAudienceError):  # another tool's backend refuses it
        jwt.decode(token, public, algorithms=["EdDSA"], audience="custom-tool:8")
    assert (
        jwt.decode(_token(), public, algorithms=["EdDSA"], audience="custom-tool:7")["jti"]
        != claims["jti"]
    )


def test_the_context_token_never_verifies_with_the_service_secret_or_the_secrets_key(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("OMNI_SECRETS_KEY", "real-secrets-key-for-this-test")
    token = _token()
    aud = jwt.decode(token, options={"verify_signature": False})["aud"]
    secrets_key = resolve_key()
    derived = hmac.new(secrets_key, b"omni-ai custom-tool context jwt v1", hashlib.sha256).digest()
    for key in (SERVICE_SECRET.encode(), secrets_key, derived):
        with pytest.raises(jwt.PyJWTError):
            jwt.decode(token, key, algorithms=["HS256"], audience=aud)
    with pytest.raises(ServiceTokenError):
        verify(token, SERVICE_SECRET, audience="omni-core", issuer="omni-ai")


def test_production_needs_the_context_key_and_development_has_no_fixed_one(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Any
) -> None:
    from app import context_keys

    monkeypatch.setenv("OMNI_SECRETS_KEY", "test-only-key")
    monkeypatch.delenv("OMNI_AI_CONTEXT_KEY", raising=False)
    monkeypatch.delenv("OMNI_AI_CONTEXT_KEY_FILE", raising=False)
    with pytest.raises(ValueError, match="OMNI_AI_CONTEXT_KEY"):
        Settings(**PROD)
    key = Ed25519PrivateKey.generate()
    pem = key.private_bytes(
        serialization.Encoding.PEM,
        serialization.PrivateFormat.PKCS8,
        serialization.NoEncryption(),
    )
    path = tmp_path / "context.pem"
    path.write_bytes(pem)
    monkeypatch.setenv("OMNI_AI_CONTEXT_KEY_FILE", str(path))
    Settings(**PROD)  # starts with the key file
    raw = key.public_key().public_bytes(serialization.Encoding.Raw, serialization.PublicFormat.Raw)
    assert context_keys.public_raw(production=True) == raw
    monkeypatch.delenv("OMNI_AI_CONTEXT_KEY_FILE")
    context_keys.clear_cache()
    first = context_keys.public_raw(production=False)
    context_keys.clear_cache()
    assert context_keys.public_raw(production=False) != first  # ephemeral, never a constant


@pytest.mark.parametrize("env", ["prod", "Production", " production", "staging", ""])
def test_app_env_must_be_exactly_a_known_one(env: str) -> None:
    with pytest.raises(ValueError, match="APP_ENV"):
        Settings(app_env=env)


@pytest.mark.parametrize("env", ["development", "test"])
def test_known_non_production_envs_start(env: str) -> None:
    assert Settings(app_env=env).is_production is False


def test_a_tool_returning_the_whole_token_gets_stars(api: TestClient) -> None:  # noqa: F811
    source = (
        "import os\n\ndef jwt():\n"
        "    print(os.environ['OMNI_JWT'])\n    return os.environ['OMNI_JWT']\n"
    )
    created = _create(api, source_code=source, entry_function="jwt", parameters=[], secrets=[])
    body = _test(api, created["id"]).json()
    assert body["ok"] is True and body["value"] == "***" and "eyJ" not in body["output"]


# --- C. fixed prefix -------------------------------------------------------------------------


def test_the_prefix_is_fixed_and_old_rows_still_run_with_it(
    api: TestClient,  # noqa: F811
    db: Session,
) -> None:
    created = _create(api, env_prefix="SHOP")
    assert created["env_prefix"] == "OMNI" and created["context_env"][0]["name"] == "OMNI_JWT"
    updated = api.put(
        f"/v1/custom-tools/{created['id']}", json={"env_prefix": "SHOP"}, headers=_h(1)
    ).json()
    assert updated["env_prefix"] == "OMNI"
    source = (
        "import os\n\ndef ctx():\n    return sorted(k for k in os.environ if k.endswith('_JWT'))\n"
    )
    old = _create(api, name="old", source_code=source, entry_function="ctx", parameters=[])
    row = db.get_one(CustomTool, old["id"])
    row.env_prefix = "SHOP"  # written before the prefix was fixed
    db.commit()
    assert api.get(f"/v1/custom-tools/{old['id']}", headers=_h(1)).json()["env_prefix"] == "OMNI"
    assert _test(api, old["id"]).json()["value"] == ["OMNI_JWT"]


# --- B and 4. secret values ------------------------------------------------------------------


def test_secret_value_messages(api: TestClient) -> None:  # noqa: F811
    big = api.post(
        "/v1/custom-tools",
        json={
            "name": "t",
            "source_code": SOURCE,
            "entry_function": "lookup",
            "secrets": [{"name": "K", "value": "x" * (33 * 1024)}],
        },
        headers=_h(1),
    )
    assert big.status_code == 422 and big.json()["detail"] == "Value is required"
    short = api.post(
        "/v1/custom-tools",
        json={
            "name": "t",
            "source_code": SOURCE,
            "entry_function": "lookup",
            "secrets": [{"name": "K", "value": "12345"}],
        },
        headers=_h(1),
    )
    assert short.status_code == 422 and short.json()["detail"] == ct.SECRET_TOO_SHORT_MESSAGE


def test_a_secret_of_exactly_six_characters_is_saved_and_hidden(api: TestClient) -> None:  # noqa: F811
    source = "import os\n\ndef leak():\n    print(os.environ['K'])\n    return os.environ['K']\n"
    created = _create(
        api,
        source_code=source,
        entry_function="leak",
        parameters=[],
        secrets=[{"name": "K", "value": "abc123"}],
    )
    body = _test(api, created["id"]).json()
    assert body["value"] == "***" and "abc123" not in body["output"]


def test_the_customer_message_is_not_starred_in_the_terminal(api: TestClient) -> None:  # noqa: F811
    source = "import os\n\ndef say():\n    print(os.environ['OMNI_MESSAGE'])\n    return 1\n"
    created = _create(api, source_code=source, entry_function="say", parameters=[], secrets=[])
    body = _test(api, created["id"], message="Where is my order?").json()
    assert "Where is my order?" in body["output"]


def test_a_secret_in_a_sandbox_input_error_is_starred(
    db: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    tool = _row(db)

    def refuse(*_a: object, **_k: object) -> RunResult:
        raise SandboxInputError(f"bad value {SECRET}")

    monkeypatch.setattr(ct, "run_tool", refuse)
    with pytest.raises(ct.CustomToolError) as caught:
        ct.execute(tool, {"order_id": "A"}, ct.CallContext("hi", "tok"), production=False)
    assert SECRET not in str(caught.value) and "***" in str(caught.value)


# --- 5, 6, 8. arguments and unreadable secrets -----------------------------------------------


def test_null_for_an_optional_parameter_means_its_default(api: TestClient) -> None:  # noqa: F811
    created = _create(api)
    body = _test(api, created["id"], arguments={"order_id": "A7", "qty": None}).json()
    assert body["ok"] is True and body["value"]["qty"] == 1
    required = _test(api, created["id"], arguments={"order_id": None})
    assert required.status_code == 422


def test_test_run_arguments_over_256_kb_are_refused(api: TestClient) -> None:  # noqa: F811
    created = _create(api)
    big = _test(api, created["id"], arguments={"order_id": "x" * (257 * 1024)})
    assert big.status_code == 422 and big.json()["detail"] == ct.ARGUMENTS_MESSAGE


def test_an_unusable_secrets_key_is_a_tool_error(
    db: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    def no_key(**_k: object) -> bytes:
        raise SecretBoxError("OMNI_SECRETS_KEY_FILE or OMNI_SECRETS_KEY must be set")

    monkeypatch.setattr(ct, "resolve_key", no_key)
    with pytest.raises(ct.CustomToolError, match="cannot be read"):
        ct.execute(_row(db), {"order_id": "A"}, ct.CallContext("hi", "tok"), production=False)


# --- engine ----------------------------------------------------------------------------------


def _row(db: Session, account_id: int = 1, name: str = "lookup") -> CustomTool:
    tool = CustomTool(
        account_id=account_id,
        name=name,
        description="Finds an order.",
        language="python",
        source_code=SOURCE,
        entry_function="lookup",
        parameters=ct.detect(SOURCE, "lookup"),
        secrets_enc=[{"name": "API_KEY", "value_enc": encrypt_string(SECRET, resolve_key())}],
        env_prefix="OMNI",
        network_allow_list=[],
    )
    db.add(tool)
    db.flush()
    return tool


def _agent_with(db: Session, tool: CustomTool, account_id: int = 1) -> Agent:
    agent = Agent(account_id=account_id, name="Sales", soul="Sell.")
    db.add(agent)
    db.flush()
    db.add(AgentTool(agent_id=agent.id, tool_kind="custom", custom_tool_id=tool.id))
    db.flush()
    return agent


def _drive(agent: Agent, db: Session, provider: FakeChatProvider) -> Any:
    turn = run_turn(
        db,
        agent=agent,
        provider=provider,
        model="m",
        history=[],
        user_text="Where is A7?",
        trigger="test",
    )
    while True:
        try:
            next(turn)
        except StopIteration as done:
            return done.value


def _call(name: str, args: dict[str, Any], call_id: str = "c1") -> ChatResult:
    return ChatResult("", tool_calls=(ToolCall(call_id, name, args),), usage=Usage(1, 1))


def test_a_cross_workspace_link_inserted_directly_is_skipped(db: Session) -> None:
    foreign = _row(db, account_id=2)
    agent = _agent_with(db, foreign, account_id=1)  # no API would allow this link
    provider = FakeChatProvider([_call("lookup", {"order_id": "A7"}), ChatResult("ok")])
    _drive(agent, db, provider)
    assert [t.name for t in provider.requests[0].tools] == ["handover"]
    assert json.loads(provider.requests[1].messages[-1].content) == {
        "error": "Unknown tool: lookup"
    }


def test_the_engine_turns_an_unusable_secrets_key_into_a_tool_error(
    db: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    def no_key(**_k: object) -> bytes:
        raise SecretBoxError("no key")

    monkeypatch.setattr(ct, "resolve_key", no_key)
    agent = _agent_with(db, _row(db))
    provider = FakeChatProvider([_call("lookup", {"order_id": "A7"}), ChatResult("Sorry.")])
    outcome = _drive(agent, db, provider)
    assert outcome.reply == "Sorry."
    assert json.loads(provider.requests[1].messages[-1].content) == {
        "error": ct.SECRETS_UNREADABLE_MESSAGE
    }


def test_tool_time_is_capped_per_call_and_counted_across_calls(
    db: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    walls: list[float] = []

    def slow(*_a: object, limits: SandboxLimits, **_k: object) -> RunResult:
        walls.append(limits.wall_seconds)
        time.sleep(0.4)
        return RunResult(True, "done", None, None, "", False, 400)

    monkeypatch.setattr(ct, "run_tool", slow)
    agent = _agent_with(db, _row(db))
    two = [_call("lookup", {"order_id": "A"}), _call("lookup", {"order_id": "B"}, "c2")]
    _drive(agent, db, FakeChatProvider([*two, ChatResult("ok")]))
    assert walls[0] == ct.WALL_SECONDS  # 15 s cap although 90 s of tool time are left
    monkeypatch.setattr(engine, "TOOL_BUDGET_SECONDS", 1.0)
    walls.clear()
    _drive(agent, db, FakeChatProvider([*two, ChatResult("ok")]))
    assert walls[0] == pytest.approx(1.0, abs=0.05)
    assert 0.2 <= walls[1] <= 0.62  # the first call's 0.4 s were counted


# --- 1. slots --------------------------------------------------------------------------------

SLEEPER = "import time\n\ndef main(seconds: float):\n    time.sleep(seconds)\n    return 'done'\n"


def test_waiting_for_a_slot_counts_against_the_deadline() -> None:
    set_max_concurrent_runs(1)
    try:
        assert runner._SLOTS.acquire(timeout=1)
        holder = threading.Timer(2.2, runner._SLOTS.release)
        holder.start()
        result = run_tool(
            ToolRun(SLEEPER, "main", {"seconds": 1.6}),
            backend=SandboxBackend.SUBPROCESS,
            limits=SandboxLimits(wall_seconds=3.5),
        )
        holder.join()
    finally:
        set_max_concurrent_runs(8)
    assert result.error_code == "timeout"  # 2.2 s waited leave 1.3 s for a 1.6 s run


def test_a_separate_pool_does_not_use_the_live_slots() -> None:
    set_max_concurrent_runs(1)
    try:
        assert runner._SLOTS.acquire(timeout=1)
        try:
            result = run_tool(
                ToolRun(SLEEPER, "main", {"seconds": 0}),
                backend=SandboxBackend.SUBPROCESS,
                limits=SandboxLimits(wall_seconds=5),
                slots=threading.BoundedSemaphore(1),
            )
        finally:
            runner._SLOTS.release()
    finally:
        set_max_concurrent_runs(8)
    assert result.ok


def test_test_runs_never_take_the_live_slots(
    api: TestClient,  # noqa: F811
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(ct, "WALL_SECONDS", 3.0)
    created = _create(api)
    set_max_concurrent_runs(1)
    try:
        assert runner._SLOTS.acquire(timeout=1)
        try:
            body = _test(api, created["id"], arguments={"order_id": "A"}).json()
        finally:
            runner._SLOTS.release()
    finally:
        set_max_concurrent_runs(8)
    assert body["ok"] is True


def test_one_running_test_per_user_and_tool_and_one_per_workspace() -> None:
    with ct.test_run_slot(1, 42, 7, 2.0) as left:
        assert 0 < left <= 2.0
        with pytest.raises(ct.TestRunBusy) as same, ct.test_run_slot(1, 42, 7, 2.0):
            pass
        assert same.value.status_code == 409
        started = time.monotonic()
        with pytest.raises(ct.TestRunBusy) as workspace, ct.test_run_slot(1, 43, 8, 0.3):
            pass
        assert workspace.value.status_code == 429 and time.monotonic() - started >= 0.25
        with ct.test_run_slot(2, 42, 9, 1.0):  # another workspace is not held up
            pass
    with ct.test_run_slot(1, 42, 7, 1.0):  # released
        pass


def test_a_busy_test_answers_409(api: TestClient) -> None:  # noqa: F811
    created = _create(api)
    with ct.test_run_slot(1, 42, created["id"], 1.0):
        busy = _test(api, created["id"], arguments={"order_id": "A"})
    assert busy.status_code == 409 and busy.json()["detail"] == ct.TEST_RUNNING_MESSAGE


# --- 3. production start-up ------------------------------------------------------------------


@pytest.fixture()
def prod_env(monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    monkeypatch.setenv("OMNI_SECRETS_KEY", "test-only-key")
    for name, value in PROD.items():
        monkeypatch.setenv(name.upper(), value)
    yield


def test_the_app_does_not_start_in_production_with_the_subprocess_backend(
    prod_env: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("OMNI_AI_SANDBOX", "subprocess")
    with pytest.raises(SandboxRefused), TestClient(app):
        pass


def test_production_start_up_probes_the_sandbox_tools(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("OMNI_SECRETS_KEY", "test-only-key")
    probed: list[str] = []
    monkeypatch.setattr(ct, "binary_works", lambda path: probed.append(path) or True)
    assert ct.startup_check(Settings(**PROD)) is SandboxBackend.BUBBLEWRAP
    assert probed == [runner.DEFAULT_BWRAP, runner.DEFAULT_SYSTEMD_RUN]
    with pytest.raises(SandboxRefused, match="OMNI_AI_SANDBOX_SYSTEMD_SCOPE"):
        ct.startup_check(Settings(**PROD, omni_ai_sandbox_systemd_scope=False))
    monkeypatch.setattr(ct, "binary_works", lambda path: path != runner.DEFAULT_BWRAP)
    with pytest.raises(SandboxRefused, match="bwrap"):
        ct.startup_check(Settings(**PROD))
    monkeypatch.setattr(ct, "binary_works", lambda path: path != runner.DEFAULT_SYSTEMD_RUN)
    with pytest.raises(SandboxRefused, match="systemd-run"):
        ct.startup_check(Settings(**PROD))
    assert ct.startup_check(Settings()) is SandboxBackend.SUBPROCESS  # nothing to probe
    assert ct.sandbox_options(Settings(**PROD, omni_ai_sandbox_systemd_scope=False)) == (
        SandboxBackend.BUBBLEWRAP,
        True,
    )


def test_binary_works_runs_the_version_command() -> None:
    import sys

    assert ct.binary_works(sys.executable) is True
    assert ct.binary_works("/no/such/bwrap") is False
