"""Custom tools (Phase 7 S5): rules shared by the API and the runtime.

A custom tool is an admin's Python function. Its parameters come from the entry function's
signature (``app.sandbox.parameters``, never by running it); a call runs in the sandbox
(``app.sandbox.runner``) with the decrypted secrets and two context values as environment
variables with the product-wide prefix ``OMNI``: ``OMNI_JWT`` (an Ed25519 token for the tool's
own backends, audience ``custom-tool:<tool_id>``, verified with ``/.well-known/jwks.json``;
never accepted by omni-core) and ``OMNI_MESSAGE`` (the customer's latest message). Secret
values and the token are replaced by ``***`` in what comes back.

Limits of that protection: redaction only stops accidental display. An admin can always read
a secret through the tool's own code (for example by encoding it before returning it); secrets
protect values from other people, not from the admins who write the tools. There is no seccomp
filter in the sandbox yet.
"""

import contextlib
import functools
import json
import logging
import re
import subprocess
import threading
import time
import uuid
from collections.abc import Iterator, Mapping
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any

import jwt

from app import error_codes
from app.config import Settings, get_settings
from app.context_keys import key_id, signing_key
from app.mcp.client import RESULT_CHARS, TRUNCATED
from app.models import CustomTool
from app.sandbox.parameters import ParameterDetection, ToolParameter, detect_parameters
from app.sandbox.runner import (
    DEFAULT_BWRAP,
    DEFAULT_SYSTEMD_RUN,
    SCRIPT_FAILED,
    RunResult,
    SandboxBackend,
    SandboxInputError,
    SandboxLimits,
    SandboxRefused,
    ToolRun,
    redact,
    run_tool,
    select_backend,
)
from app.secret_box import SecretBoxError, decrypt_string, resolve_key

LANGUAGES = {"python": "Python", "javascript": "JavaScript"}
RUNNABLE_LANGUAGES = frozenset({"python"})
JAVASCRIPT_MESSAGE = "JavaScript tools are not available yet. Write this tool in Python."
NETWORK_NOTICE = (
    "This tool has a network allow-list. Allow-lists need the egress proxy, which is not "
    "installed yet, so the tool does not run until the list is empty."
)
SECRETS_UNREADABLE_MESSAGE = "The saved secret values cannot be read; enter them again"
ARGUMENTS_MESSAGE = "Check the parameters. A value is empty or invalid."
UNSAVED_MESSAGE = "You have unsaved changes. Please save first before testing."
NO_PACKAGES_MESSAGE = "No packages available"
AUTO_INJECTED = "Auto injected"
CONTEXT_KEYS = ("JWT", "MESSAGE")
ALLOWED_PACKAGES: tuple[str, ...] = ("requests", "numpy", "pandas")
ENV_PREFIX = "OMNI"  # product-wide and read-only (owner decision, issue #11)
WALL_SECONDS = 15.0  # design §8
JWT_GRACE_SECONDS = 30  # the token outlives the call's wall time by this much
JWT_AUDIENCE_PREFIX = "custom-tool:"
MIN_SECRET_CHARS = 6  # shorter values could not be redacted (runner.REDACT_MIN_CHARS)
SECRET_TOO_SHORT_MESSAGE = "Use at least 6 characters"
MAX_TEST_ARGUMENT_BYTES = 256 * 1024
TEST_RUNNING_MESSAGE = "This tool is already being tested."
BUSY_MESSAGE = "Too many tools are running. Try again in a moment."
TEST_SLOTS_PER_PROCESS = 2
_JSON_TYPES = {
    "str": "string",
    "int": "integer",
    "float": "number",
    "bool": "boolean",
    "list": "array",
    "dict": "object",
}
_SAFE_NAME = re.compile(r"[^A-Za-z0-9_-]+")


class CustomToolError(Exception):
    """A call could not run or the tool failed; the message is safe to show."""


logger = logging.getLogger(__name__)

# ---------------------------------------------------------------- sandbox configuration


def sandbox_options(settings: Settings) -> tuple[SandboxBackend, bool]:
    """(backend, systemd scope). Raises ``SandboxRefused`` for a non-bubblewrap backend on a
    guarded server, where the scope is always on: without it nothing limits all processes of a
    tool together (``startup_check`` refuses turning it off in production)."""
    backend = select_backend(settings.omni_ai_sandbox, production=settings.guarded)
    scope = settings.omni_ai_sandbox_systemd_scope
    if scope is None or settings.guarded:
        scope = settings.guarded
    return backend, scope and backend is SandboxBackend.BUBBLEWRAP


def binary_works(path: str) -> bool:
    """``<path> --version`` runs and exits 0."""
    try:
        done = subprocess.run(  # a fixed argv, no shell
            [path, "--version"], capture_output=True, timeout=5, check=False
        )
    except (OSError, subprocess.SubprocessError):
        return False
    return done.returncode == 0


def startup_check(settings: Settings) -> SandboxBackend:
    """Run before the service takes requests: in production custom tools run only inside
    bubblewrap wrapped in a systemd scope, and both programs must answer ``--version``."""
    if settings.is_production and settings.omni_ai_sandbox_systemd_scope is False:
        raise SandboxRefused(
            "OMNI_AI_SANDBOX_SYSTEMD_SCOPE=false is not allowed in production: the scope "
            "holds the process and memory limits."
        )
    backend, scope = sandbox_options(settings)
    if backend is SandboxBackend.BUBBLEWRAP:
        if not settings.is_production and not (
            binary_works(DEFAULT_BWRAP) and (not scope or binary_works(DEFAULT_SYSTEMD_RUN))
        ):
            # A guarded development server without the sandbox starts; ``run_tool`` refuses
            # every custom tool there.
            logger.warning("The sandbox is not complete: custom tools are off on this server")
            return backend
        if not binary_works(DEFAULT_BWRAP):
            raise SandboxRefused(f"bubblewrap does not run ({DEFAULT_BWRAP} --version failed).")
        if scope and not binary_works(DEFAULT_SYSTEMD_RUN):
            raise SandboxRefused(
                f"systemd-run does not run ({DEFAULT_SYSTEMD_RUN} --version failed)."
            )
    return backend


# ---------------------------------------------------------------- parameters


def parameter_dict(param: ToolParameter) -> dict[str, Any]:
    out: dict[str, Any] = {
        "name": param.name,
        "type": param.type,
        "required": param.required,
        "default": param.default,
    }
    if param.error is not None:
        out.update(error_codes.field("error", param.error))
    return out


def detect(source: str, entry: str) -> list[dict[str, Any]]:
    """The entry function's parameters as stored (without descriptions)."""
    return [parameter_dict(p) for p in detect_parameters(source, entry).parameters]


def detection_from(saved: Mapping[str, Any] | None) -> ParameterDetection | None:
    """The browser's last good detection, sent back with the next parse."""
    if not saved:
        return None
    params = tuple(
        ToolParameter(
            str(p.get("name", "")),
            p.get("type"),
            bool(p.get("required", True)),
            p.get("default"),
            p.get("error"),
        )
        for p in saved.get("parameters") or []
        if isinstance(p, Mapping)
    )
    functions = tuple(str(f) for f in saved.get("functions") or [])
    return ParameterDetection(params, functions, bool(saved.get("entry_found", True)))


def input_schema(tool: CustomTool) -> dict[str, Any]:
    """The JSON schema the model sees, built from the stored parameters."""
    properties: dict[str, Any] = {}
    required: list[str] = []
    for p in tool.parameters or []:
        prop: dict[str, Any] = {"type": _JSON_TYPES.get(str(p.get("type")), "string")}
        if p.get("description"):
            prop["description"] = p["description"]
        if p.get("required"):
            required.append(p["name"])
        else:
            prop["default"] = p.get("default")
        properties[p["name"]] = prop
    return {
        "type": "object",
        "properties": properties,
        "required": required,
        "additionalProperties": False,
    }


def _fits(kind: str | None, value: object) -> bool:
    if kind == "str":
        return isinstance(value, str)
    if kind == "int":
        return isinstance(value, int) and not isinstance(value, bool)
    if kind == "float":
        return isinstance(value, int | float) and not isinstance(value, bool)
    if kind == "bool":
        return isinstance(value, bool)
    if kind == "list":
        return isinstance(value, list)
    if kind == "dict":
        return isinstance(value, dict)
    return False


def check_arguments(
    parameters: list[dict[str, Any]], arguments: Mapping[str, Any]
) -> dict[str, Any]:
    """The arguments to pass. Raises ``CustomToolError(ARGUMENTS_MESSAGE)`` for a missing,
    empty, unknown or mistyped value. An optional parameter left out or sent as ``null``
    (models often do) takes the function's own default."""
    known = {str(p["name"]): p for p in parameters}
    if any(name not in known for name in arguments):
        raise CustomToolError(ARGUMENTS_MESSAGE)
    passed: dict[str, Any] = {}
    for name, param in known.items():
        value = arguments.get(name)
        if value is None:
            if param.get("required"):
                raise CustomToolError(ARGUMENTS_MESSAGE)
            continue
        if not _fits(param.get("type"), value):
            raise CustomToolError(ARGUMENTS_MESSAGE)
        if param.get("required") and isinstance(value, str) and not value.strip():
            raise CustomToolError(ARGUMENTS_MESSAGE)
        passed[name] = value
    return passed


def model_tool_name(name: str, tool_id: int, taken: set[str], limit: int = 64) -> str:
    """The tool's own name for the model; the id is appended when it is already taken."""
    clean = _SAFE_NAME.sub("_", name).strip("_") or "tool"
    if len(clean) > limit or clean in taken:
        suffix = f"_{tool_id}"
        clean = clean[: limit - len(suffix)] + suffix
    return clean


# ---------------------------------------------------------------- context and secrets


def context_jwt(
    *,
    account_id: int,
    agent_id: int | None,
    run_id: int | None,
    conversation_id: int | None,
    tool_id: int,
    tool: str,
    wall_seconds: float,
    production: bool,
    audience_prefix: str = JWT_AUDIENCE_PREFIX,
    customer: dict[str, Any] | None = None,
) -> str:
    """An Ed25519 (EdDSA) token for this one tool's backends: audience
    ``custom-tool:<tool_id>`` (``mcp-server:<server_id>`` for an MCP server). ``customer`` is what
    the channel knows of the contact (``app.runtime.customer``). It is valid for the call's
    wall time plus 30 s, with a ``jti`` and the ``kid`` of the key published at
    ``/.well-known/jwks.json``."""
    now = datetime.now(UTC)
    lifetime = int(wall_seconds + 0.999) + JWT_GRACE_SECONDS
    claims = {
        "iss": "omni-ai",
        "aud": f"{audience_prefix}{tool_id}",
        "iat": int(now.timestamp()),
        "exp": int((now + timedelta(seconds=lifetime)).timestamp()),
        "jti": uuid.uuid4().hex,
        "account_id": account_id,
        "agent_id": agent_id,
        "run_id": run_id,
        "conversation_id": conversation_id,
        "tool": tool,
        "customer": customer,
    }
    return jwt.encode(
        claims,
        signing_key(production=production),
        algorithm="EdDSA",
        headers={"kid": key_id(production=production)},
    )


def decrypt_secrets(tool: CustomTool, *, production: bool) -> dict[str, str]:
    saved = tool.secrets_enc or []
    if not saved:
        return {}
    try:
        key = resolve_key(production=production)
        return {str(s["name"]): decrypt_string(str(s["value_enc"]), key) for s in saved}
    except (SecretBoxError, KeyError) as exc:
        raise CustomToolError(SECRETS_UNREADABLE_MESSAGE) from exc


def _hide(value: object, hidden: list[str]) -> object:
    if isinstance(value, str):
        return redact(value, hidden)
    if isinstance(value, list):
        return [_hide(v, hidden) for v in value]
    if isinstance(value, dict):
        return {redact(str(k), hidden): _hide(v, hidden) for k, v in value.items()}
    return value


# ---------------------------------------------------------------- running


@dataclass(frozen=True)
class CallContext:
    message: str
    token: str


def execute(
    tool: CustomTool,
    arguments: Mapping[str, Any],
    context: CallContext,
    *,
    production: bool,
    wall_seconds: float = WALL_SECONDS,
    settings: Settings | None = None,
    slots: threading.BoundedSemaphore | None = None,
    stated_wall_seconds: float | None = None,
) -> RunResult:
    """One sandboxed call. Raises ``CustomToolError`` when it cannot start (language,
    allow-list, unreadable secrets, refused input) and ``SandboxRefused`` when the backend is
    not allowed here. The returned value is redacted like the terminal output. ``slots`` is
    the pool to wait in (test runs use ``TEST_SLOTS``; live runs the runner's own pool).
    ``stated_wall_seconds`` is the limit a timeout message names when ``wall_seconds`` is what
    was left of it."""
    if tool.language not in RUNNABLE_LANGUAGES:
        raise CustomToolError(JAVASCRIPT_MESSAGE)
    if tool.network_allow_list:
        raise CustomToolError(NETWORK_NOTICE)
    secrets = decrypt_secrets(tool, production=production)
    backend, scope = sandbox_options(settings or get_settings())
    run = ToolRun(
        source=tool.source_code,
        entry_function=tool.entry_function,
        arguments=dict(arguments),
        env_prefix=ENV_PREFIX,  # rows saved with another prefix run with the fixed one
        context={"JWT": context.token, "MESSAGE": context.message},
        secrets=secrets,
        shown_context=("MESSAGE",),  # the customer's own words are not a secret
    )
    try:
        result = run_tool(
            run,
            backend=backend,
            limits=SandboxLimits(
                wall_seconds=max(wall_seconds, 0.1), stated_wall_seconds=stated_wall_seconds
            ),
            use_systemd_scope=scope,
            slots=slots,
        )
    except SandboxInputError as exc:
        raise CustomToolError(redact(str(exc), [*secrets.values(), context.token])) from exc
    hidden = [*secrets.values(), context.token]
    return RunResult(
        result.ok,
        _hide(result.value, hidden),
        result.error,
        result.error_code,
        result.output,
        result.output_truncated,
        result.duration_ms,
    )


def call_for_model(
    tool: CustomTool,
    arguments: Mapping[str, Any],
    context: CallContext,
    *,
    production: bool,
    wall_seconds: float,
) -> str:
    """The text the model reads (capped like an MCP result). Raises ``CustomToolError``."""
    passed = check_arguments(list(tool.parameters or []), arguments)
    try:
        result = execute(tool, passed, context, production=production, wall_seconds=wall_seconds)
    except SandboxRefused as exc:
        raise CustomToolError(str(exc)) from exc
    if not result.ok:
        raise CustomToolError(result.error or SCRIPT_FAILED)
    value = result.value
    text = value if isinstance(value, str) else json.dumps(value, ensure_ascii=False)
    if len(text) > RESULT_CHARS:
        text = text[:RESULT_CHARS] + TRUNCATED
    return text


# ---------------------------------------------------------------- test runs

# Test runs have their own pool, so admins testing tools never take the slots live replies
# need: at most 2 per process, 1 per workspace, and one per user and tool.
TEST_SLOTS = threading.BoundedSemaphore(TEST_SLOTS_PER_PROCESS)
_GATE = threading.Lock()
_WORKSPACE_SLOTS: dict[int, threading.BoundedSemaphore] = {}
_RUNNING: set[tuple[int, int, int]] = set()


class TestRunBusy(Exception):
    def __init__(self, message: str, status_code: int) -> None:
        super().__init__(message)
        self.status_code = status_code


@contextlib.contextmanager
def test_run_slot(account_id: int, user_id: int, tool_id: int, wall: float) -> Iterator[float]:
    """Holds the workspace's test slot; yields the seconds left of ``wall`` after waiting.
    The same user testing the same tool again is refused at once (409); waiting longer than
    ``wall`` for the workspace's slot is busy (429)."""
    started = time.monotonic()
    key = (account_id, user_id, tool_id)
    with _GATE:
        if key in _RUNNING:
            raise TestRunBusy(TEST_RUNNING_MESSAGE, 409)
        _RUNNING.add(key)
        workspace = _WORKSPACE_SLOTS.setdefault(account_id, threading.BoundedSemaphore(1))
    try:
        if not workspace.acquire(timeout=wall):
            raise TestRunBusy(BUSY_MESSAGE, 429)
        try:
            yield wall - (time.monotonic() - started)
        finally:
            workspace.release()
    finally:
        with _GATE:
            _RUNNING.discard(key)


# ---------------------------------------------------------------- packages

_PROBE = """
import importlib.metadata
import importlib.util


def probe(names: list):
    found = []
    for name in names:
        if importlib.util.find_spec(name) is None:
            continue
        try:
            version = importlib.metadata.version(name)
        except Exception:
            version = None
        found.append({"name": name, "version": version})
    return found
"""


class _ProbeFailed(Exception):
    pass


@functools.lru_cache(maxsize=4)
def _probe(backend: SandboxBackend, scope: bool, names: tuple[str, ...]) -> tuple[Any, ...]:
    try:
        result = run_tool(
            ToolRun(_PROBE, "probe", {"names": list(names)}),
            backend=backend,
            limits=SandboxLimits(wall_seconds=WALL_SECONDS),
            use_systemd_scope=scope,
        )
    except (SandboxRefused, SandboxInputError) as exc:
        raise _ProbeFailed from exc
    if not result.ok or not isinstance(result.value, list):
        raise _ProbeFailed  # not cached: the next request asks again
    return tuple(
        {"name": str(p["name"]), "version": p.get("version")}
        for p in result.value
        if isinstance(p, dict) and p.get("name") in names
    )


def available_packages(backend: SandboxBackend, scope: bool = False) -> tuple[Any, ...]:
    """The allowed packages the sandbox interpreter can import, asked from inside the
    sandbox once per process (a failed probe is asked again next time)."""
    try:
        return _probe(backend, scope, ALLOWED_PACKAGES)
    except _ProbeFailed:
        return ()


def clear_package_cache() -> None:
    _probe.cache_clear()
