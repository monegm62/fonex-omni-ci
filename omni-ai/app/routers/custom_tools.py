"""Custom Tools API (Phase 7 S5). Supervisors read; admins change, parse and test.

A tool is saved with the parameters detected from its entry function (the admin adds a
description to each). Secret values are stored encrypted and never returned: the form shows
each saved one as "Saved — leave blank to keep". ``POST /parse`` reads the signature from
unsaved code for the editor; ``POST /{id}/test`` runs the SAVED tool in the sandbox and
refuses when the editor's code differs from it. Test runs use their own slots (2 per process,
1 per workspace, one per user and tool), never the slots live replies need.
"""

import json
import re
from datetime import UTC, datetime
from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from pydantic import BaseModel, Field
from sqlalchemy import delete, func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session, aliased

from app import agent_versions as versions
from app import audit, error_codes
from app import custom_tools as ct
from app.config import Settings, get_settings
from app.db import get_session
from app.models import Agent, AgentTool, CustomTool
from app.routers import evals as evals_router
from app.sandbox.names import TOOL_NAME_RULE, is_valid_tool_name
from app.sandbox.parameters import MAX_SOURCE_BYTES, UNSUPPORTED_TYPE, detect_parameters
from app.sandbox.runner import SandboxInputError, SandboxRefused, ToolRun, build_environment
from app.secret_box import encrypt_string, resolve_key
from app.workspace import WorkspaceActor, require_workspace_role

router = APIRouter(prefix="/v1/custom-tools", tags=["custom-tools"])
Reader = Annotated[WorkspaceActor, Depends(require_workspace_role("supervisor"))]
Admin = Annotated[WorkspaceActor, Depends(require_workspace_role("admin"))]
DbSession = Annotated[Session, Depends(get_session)]
AppSettings = Annotated[Settings, Depends(get_settings)]
DUPLICATE_MESSAGE = "Duplicate name"
MAX_SECRETS = 20
MAX_HOSTS = 50
MAX_SOURCE_CHARS = MAX_SOURCE_BYTES + 1  # one more, so the sandbox's own message is shown
HOST = re.compile(
    r"^(?=.{1,253}$)[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$"
)
SYNTAX_MESSAGE = "Fix the errors in the code."
PICK_ENTRY_MESSAGE = "Select an entry function to see its parameters."
NO_PARAMETERS_MESSAGE = "This function takes no parameters."
LAST_GOOD_PARAMETERS = (
    "Your code has a syntax error, so these parameters are from the last version that didn't."
)
LAST_GOOD_FUNCTIONS = (
    "Your code has a syntax error, so this list is from the last version that didn't."
)


class ParameterIn(BaseModel):
    name: str = Field(max_length=255)
    description: str = Field(default="", max_length=1000)


class SecretIn(BaseModel):
    name: str = Field(max_length=255)
    # Blank keeps the saved value. Checked by hand: a validation error never echoes it.
    value: str | None = None


class ToolCreate(BaseModel):
    # Lengths are checked by hand so the reference messages are returned.
    name: str = Field(default="", max_length=1000)
    description: str = Field(default="", max_length=10_000)
    language: str = Field(default="python", max_length=40)
    source_code: str = Field(default="", max_length=MAX_SOURCE_CHARS)
    entry_function: str = Field(default="", max_length=255)
    parameters: list[ParameterIn] = Field(default_factory=list, max_length=100)
    secrets: list[SecretIn] = Field(default_factory=list, max_length=MAX_SECRETS)
    network_allow_list: list[str] = Field(default_factory=list, max_length=MAX_HOSTS)
    # No env_prefix: the prefix is product-wide (OMNI); a sent one is ignored.


class ToolUpdate(BaseModel):
    name: str | None = Field(default=None, max_length=1000)
    description: str | None = Field(default=None, max_length=10_000)
    language: str | None = Field(default=None, max_length=40)
    source_code: str | None = Field(default=None, max_length=MAX_SOURCE_CHARS)
    entry_function: str | None = Field(default=None, max_length=255)
    parameters: list[ParameterIn] | None = Field(default=None, max_length=100)
    secrets: list[SecretIn] | None = Field(default=None, max_length=MAX_SECRETS)
    network_allow_list: list[str] | None = Field(default=None, max_length=MAX_HOSTS)


class LastGood(BaseModel):
    functions: list[str] = Field(default_factory=list, max_length=500)
    parameters: list[dict[str, Any]] = Field(default_factory=list, max_length=100)
    entry_found: bool = True


class ParseIn(BaseModel):
    language: str = Field(default="python", max_length=40)
    source_code: str = Field(default="", max_length=MAX_SOURCE_CHARS)
    entry_function: str = Field(default="", max_length=255)
    last_good: LastGood | None = None


class TestIn(BaseModel):
    # What the editor holds; it must match the saved tool.
    source_code: str | None = Field(default=None, max_length=MAX_SOURCE_CHARS)
    entry_function: str | None = Field(default=None, max_length=255)
    arguments: dict[str, Any] = Field(default_factory=dict)
    message: str = Field(default="", max_length=4000)  # stands in for <PREFIX>_MESSAGE


def _invalid(message: str) -> HTTPException:
    return HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, message)


def _iso(value: datetime | None) -> str | None:
    if value is None:
        return None
    return (value if value.tzinfo else value.replace(tzinfo=UTC)).isoformat()


def _out(tool: CustomTool, *, full: bool = True) -> dict[str, Any]:
    out: dict[str, Any] = {
        "id": tool.id,
        "name": tool.name,
        "description": tool.description,
        "language": tool.language,
        "entry_function": tool.entry_function,
        "parameters": tool.parameters or [],
        "secrets": [{"name": s["name"], "saved": True} for s in tool.secrets_enc or []],
        "env_prefix": ct.ENV_PREFIX,  # fixed; rows saved with another prefix run with it
        "context_env": [
            {"name": f"{ct.ENV_PREFIX}_{key}", "key": key, "note": ct.AUTO_INJECTED}
            for key in ct.CONTEXT_KEYS
        ],
        "network_allow_list": tool.network_allow_list or [],
        "network_notice": ct.NETWORK_NOTICE if tool.network_allow_list else None,
        "created_at": _iso(tool.created_at),
        "updated_at": _iso(tool.updated_at),
    }
    if full:
        out["source_code"] = tool.source_code
    return out


def _get(db: Session, account_id: int, tool_id: int, *, lock: bool = False) -> CustomTool:
    query = select(CustomTool).where(CustomTool.account_id == account_id, CustomTool.id == tool_id)
    tool = db.scalar(query.with_for_update() if lock else query)
    if tool is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Custom tool not found")
    return tool


def _name(db: Session, account_id: int, value: str, tool_id: int | None = None) -> str:
    name = value.strip()
    if not name:
        raise _invalid("Name is required")
    if not is_valid_tool_name(name):
        raise _invalid(TOOL_NAME_RULE)
    query = select(CustomTool.id).where(
        CustomTool.account_id == account_id, CustomTool.name == name
    )
    if tool_id is not None:
        query = query.where(CustomTool.id != tool_id)
    if db.scalar(query) is not None:
        raise HTTPException(status.HTTP_409_CONFLICT, DUPLICATE_MESSAGE)
    return name


def _description(value: str) -> str:
    text = value.strip()
    if len(text) > 1000:
        raise _invalid("Description must be 1000 characters or fewer")
    return text


def _language(value: str) -> str:
    language = value.strip().lower()
    if not language:
        raise _invalid("Language is required")
    if language not in ct.RUNNABLE_LANGUAGES:
        raise _invalid(ct.JAVASCRIPT_MESSAGE)
    return language


def _parameters(source: str, entry: str, described: dict[str, str]) -> list[dict[str, Any]]:
    """The entry function's parameters with their descriptions; refuses code that cannot be
    called by name with JSON arguments."""
    if not source.strip():
        raise _invalid("Source code is required")
    if not entry.strip():
        raise _invalid("Entry function is required")
    found = detect_parameters(source, entry.strip())
    if found.syntax_error is not None:
        if found.syntax_error.startswith("The code is too large"):
            raise _invalid(found.syntax_error)
        raise _invalid(SYNTAX_MESSAGE)
    if not found.entry_found:
        raise _invalid(f"The function {entry.strip()!r} is not defined.")
    params = [ct.parameter_dict(p) for p in found.parameters]
    if any(p.get("error") for p in params):
        raise _invalid(UNSUPPORTED_TYPE)
    return [{**p, "description": described.get(p["name"], "")} for p in params]


def _descriptions(sent: list[ParameterIn] | None, saved: list[dict[str, Any]]) -> dict[str, str]:
    if sent is None:
        return {str(p["name"]): str(p.get("description") or "") for p in saved}
    return {p.name: p.description.strip() for p in sent}


def _environment(names: list[str]) -> None:
    """Checks the secret names with the sandbox's own rules (the prefix is fixed)."""
    probe = ToolRun(
        source="",
        entry_function="probe",
        arguments={},
        env_prefix=ct.ENV_PREFIX,
        context=dict.fromkeys(ct.CONTEXT_KEYS, ""),
        secrets=dict.fromkeys(names, ""),
    )
    try:
        build_environment(probe, "/tmp")
    except SandboxInputError as exc:
        message = str(exc)
        raise _invalid(message.split(": ", 1)[1] if message.startswith("'") else message) from exc


def _secrets(
    sent: list[SecretIn], saved: list[dict[str, str]], settings: Settings
) -> list[dict[str, str]]:
    kept = {s["name"]: s for s in saved}
    seen: set[str] = set()
    result: list[dict[str, str]] = []
    key = resolve_key(production=settings.is_production)
    for secret in sent:
        name = secret.name.strip()
        if name in seen:
            raise _invalid("Secret names must be unique")
        seen.add(name)
        value = secret.value or ""
        if not value.strip():
            previous = kept.get(name)
            if previous is None:
                raise _invalid("Value is required")
            result.append({"name": name, "value_enc": previous["value_enc"]})
            continue
        if len(value.encode("utf-8", "replace")) > 32 * 1024 or "\0" in value:
            raise _invalid("Value is required")  # owner decision: the reference string
        if len(value) < ct.MIN_SECRET_CHARS:  # a shorter value could not be starred out
            raise _invalid(ct.SECRET_TOO_SHORT_MESSAGE)
        result.append({"name": name, "value_enc": encrypt_string(value, key)})
    return result


def _hosts(sent: list[str]) -> list[str]:
    hosts: list[str] = []
    for raw in sent:
        host = raw.strip().lower().rstrip(".")
        if not HOST.match(host):
            raise _invalid("Enter a valid host name")
        if host not in hosts:
            hosts.append(host)
    return hosts


def _commit_named(db: Session) -> None:
    """The unique index decides when two saves race for one name."""
    try:
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(status.HTTP_409_CONFLICT, DUPLICATE_MESSAGE) from exc


def _used_by(db: Session, account_id: int, tool_id: int) -> list[dict[str, Any]]:
    owner = aliased(Agent)  # a draft's tools are listed under its agent
    agents = db.execute(
        select(owner.id, owner.name)
        .join(Agent, func.coalesce(Agent.draft_of_id, Agent.id) == owner.id)
        .join(AgentTool, AgentTool.agent_id == Agent.id)
        .where(AgentTool.custom_tool_id == tool_id, Agent.account_id == account_id)
        .distinct()
        .order_by(owner.name, owner.id)
    )
    return [{"id": agent_id, "name": name} for agent_id, name in agents]


@router.get("")
def list_tools(
    actor: Reader, db: DbSession, q: Annotated[str, Query(max_length=100)] = ""
) -> dict[str, Any]:
    """Search custom tools by name."""
    query = select(CustomTool).where(CustomTool.account_id == actor.account_id)
    if q.strip():
        pattern = q.strip().replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
        query = query.where(CustomTool.name.ilike(f"%{pattern}%", escape="\\"))
    tools = db.scalars(query.order_by(CustomTool.name, CustomTool.id))
    return {"items": [_out(t, full=False) for t in tools]}


@router.get("/languages")
def languages(actor: Reader, settings: AppSettings) -> dict[str, Any]:
    """Languages and the Available Packages the sandbox interpreter can import."""
    try:
        backend, scope = ct.sandbox_options(settings)
        packages = list(ct.available_packages(backend, scope))
    except (SandboxRefused, SandboxInputError):  # the start-up check stops such a service
        packages = []
    return {
        "items": [
            {
                "key": "python",
                "name": ct.LANGUAGES["python"],
                "available": True,
                "packages": packages,
                "empty_message": ct.NO_PACKAGES_MESSAGE,
                "notice": None,
            },
            {
                "key": "javascript",
                "name": ct.LANGUAGES["javascript"],
                "available": False,
                "packages": [],
                "empty_message": ct.NO_PACKAGES_MESSAGE,
                "notice": ct.JAVASCRIPT_MESSAGE,
            },
        ]
    }


@router.post("/parse")
def parse(body: ParseIn, actor: Admin) -> dict[str, Any]:
    """The editor's function picker and parameters for unsaved code (never run)."""
    _language(body.language)
    found = detect_parameters(
        body.source_code,
        body.entry_function.strip(),
        ct.detection_from(body.last_good.model_dump() if body.last_good else None),
    )
    params = [ct.parameter_dict(p) for p in found.parameters]
    if found.from_last_good:
        param_message: str | None = LAST_GOOD_PARAMETERS
    elif found.syntax_error is not None:
        param_message = SYNTAX_MESSAGE
    elif not body.entry_function.strip() or not found.entry_found:
        param_message = PICK_ENTRY_MESSAGE
    elif not params:
        param_message = NO_PARAMETERS_MESSAGE
    else:
        param_message = None
    return {
        "functions": list(found.functions),
        "entry_found": found.entry_found,
        "parameters": params,
        "syntax_error": found.syntax_error,
        "from_last_good": found.from_last_good,
        "messages": {
            **error_codes.field("functions", LAST_GOOD_FUNCTIONS if found.from_last_good else None),
            **error_codes.field("parameters", param_message),
        },
    }


@router.get("/{tool_id}")
def show_tool(tool_id: int, actor: Reader, db: DbSession) -> dict[str, Any]:
    tool = _get(db, actor.account_id, tool_id)
    return {**_out(tool), "used_by": _used_by(db, actor.account_id, tool.id)}


def _audited(tool: CustomTool) -> dict[str, Any]:
    fields = ("name", "description", "language", "source_code", "entry_function", "parameters")
    return {
        **{f: getattr(tool, f) for f in fields},
        "secrets": list(tool.secrets_enc or []),
        "network_allow_list": list(tool.network_allow_list or []),
    }


@router.post("", status_code=status.HTTP_201_CREATED)
def create_tool(
    body: ToolCreate, actor: Admin, db: DbSession, settings: AppSettings
) -> dict[str, Any]:
    name = _name(db, actor.account_id, body.name)
    description = _description(body.description)
    language = _language(body.language)
    params = _parameters(body.source_code, body.entry_function, _descriptions(body.parameters, []))
    _environment([s.name.strip() for s in body.secrets])
    tool = CustomTool(
        account_id=actor.account_id,
        name=name,
        description=description,
        language=language,
        source_code=body.source_code,
        entry_function=body.entry_function.strip(),
        parameters=params,
        secrets_enc=_secrets(body.secrets, [], settings),
        env_prefix=ct.ENV_PREFIX,
        network_allow_list=_hosts(body.network_allow_list),
        created_by=actor.user_id,
    )
    db.add(tool)
    _commit_named(db)
    audit.record(actor, "ai.custom_tool.created", tool.id, name=tool.name)
    return _out(tool)


@router.put("/{tool_id}")
def update_tool(
    tool_id: int, body: ToolUpdate, actor: Admin, db: DbSession, settings: AppSettings
) -> dict[str, Any]:
    tool = _get(db, actor.account_id, tool_id, lock=True)
    before = _audited(tool)
    if body.name is not None:
        tool.name = _name(db, actor.account_id, body.name, tool.id)
    if body.description is not None:
        tool.description = _description(body.description)
    if body.language is not None:
        tool.language = _language(body.language)
    source = body.source_code if body.source_code is not None else tool.source_code
    entry = body.entry_function if body.entry_function is not None else tool.entry_function
    tool.parameters = _parameters(
        source, entry, _descriptions(body.parameters, list(tool.parameters or []))
    )
    tool.source_code, tool.entry_function = source, entry.strip()
    secrets = body.secrets
    names = (
        [s.name.strip() for s in secrets]
        if secrets is not None
        else [str(s["name"]) for s in tool.secrets_enc or []]
    )
    _environment(names)
    tool.env_prefix = ct.ENV_PREFIX
    if secrets is not None:
        tool.secrets_enc = _secrets(secrets, list(tool.secrets_enc or []), settings)
    if body.network_allow_list is not None:
        tool.network_allow_list = _hosts(body.network_allow_list)
    tool.updated_at = datetime.now(UTC)
    _commit_named(db)
    if fields := audit.changed(before, _audited(tool)):
        audit.record(actor, "ai.custom_tool.updated", tool.id, name=tool.name, fields=fields)
    out = _out(tool)
    versions.shared_changed(
        db,
        actor.account_id,
        "custom_tool",
        [tool_id],
        actor.user_id,
        evals_router.enqueue_eval_run,
    )
    return out


@router.delete("/{tool_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_tool(tool_id: int, actor: Admin, db: DbSession) -> Response:
    """The agents' links go with the tool (also where the database does not enforce the
    cascade); the confirm dialog names them from ``used_by``."""
    tool = _get(db, actor.account_id, tool_id)
    db.execute(delete(AgentTool).where(AgentTool.custom_tool_id == tool.id))
    name = tool.name
    db.delete(tool)
    db.commit()
    audit.record(actor, "ai.custom_tool.deleted", tool_id, name=name)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post("/{tool_id}/test")
def test_tool(
    tool_id: int, body: TestIn, actor: Admin, db: DbSession, settings: AppSettings
) -> dict[str, Any]:
    """Runs the saved tool once with ``arguments``: the value, the "Terminal output" and the
    error, if any. A timeout or an exception is a normal answer (``ok`` false)."""
    tool = _get(db, actor.account_id, tool_id)
    changed_source = body.source_code is not None and body.source_code != tool.source_code
    changed_entry = (
        body.entry_function is not None and body.entry_function.strip() != tool.entry_function
    )
    if changed_source or changed_entry:
        raise HTTPException(status.HTTP_409_CONFLICT, ct.UNSAVED_MESSAGE)
    db.commit()  # no transaction stays open while the tool runs
    try:
        size = len(json.dumps(body.arguments, ensure_ascii=False).encode("utf-8"))
        if size > ct.MAX_TEST_ARGUMENT_BYTES:
            raise ct.CustomToolError(ct.ARGUMENTS_MESSAGE)
        arguments = ct.check_arguments(list(tool.parameters or []), body.arguments)
        with ct.test_run_slot(actor.account_id, actor.user_id, tool.id, ct.WALL_SECONDS) as left:
            context = ct.CallContext(
                message=body.message,
                token=ct.context_jwt(
                    account_id=actor.account_id,
                    agent_id=None,
                    run_id=None,
                    conversation_id=None,
                    tool_id=tool.id,
                    tool=tool.name,
                    wall_seconds=left,
                    production=settings.is_production,
                ),
            )
            result = ct.execute(
                tool,
                arguments,
                context,
                production=settings.is_production,
                wall_seconds=left,
                settings=settings,
                slots=ct.TEST_SLOTS,
                stated_wall_seconds=ct.WALL_SECONDS,
            )
    except ct.CustomToolError as exc:
        raise _invalid(str(exc)) from exc
    except ct.TestRunBusy as exc:
        raise HTTPException(exc.status_code, str(exc)) from exc
    except SandboxRefused as exc:
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, str(exc)) from exc
    return {
        "ok": result.ok,
        "value": result.value,
        "error": result.error,
        "error_code": result.error_code,
        "output": result.output,
        "output_truncated": result.output_truncated,
        "duration_ms": result.duration_ms,
    }
