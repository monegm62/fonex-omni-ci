"""Versioned AI Agents (owner decision 2026-12-19, wayfinder #25).

An AI Agent has one published version, which serves customers, and at most one draft.

- The ``agents`` row and its links (skills, sub-agents, sources, tools) are always the
  published configuration. The draft is a hidden ``agents`` row (``draft_of_id``) with links
  of its own, so everything that runs an agent (the engine, the eval runner, the gate's
  configuration hash) works on either row unchanged. Hidden rows are never listed nor reachable
  by id (``agents_service.get_agent``).
- A change to the Soul, attachment awareness, skills, tools (HITL / Terminal included),
  knowledge sources or sub-agents writes to the draft; name and description save directly;
  turning the agent off is immediate.
- Saving a draft asks the eval gate (``app.evals.gate``) about the draft: the eval set is queued
  for its configuration, and when it passes the draft is published (``after_eval`` when the run
  finishes). A critical failure or a run that did not finish leaves the published version
  serving and stores an ``AgentNotice``; quality failures only need an acknowledgement
  (``publish`` with ``acknowledge``), kept on the version with who and when.
- Publishing freezes the configuration in the version's ``snapshot`` (Soul, attachment flag,
  skill, sub-agent and source ids, tools with their flags, the workspace model, each source's
  retrieval settings). Rollback applies an earlier snapshot and points the agent to it.
- ``config_revision`` on the agent row counts configuration writes: a writer that sends the
  revision it read gets 409 ``draft_conflict`` when another write came first.
"""

import hashlib
import logging
from datetime import UTC, datetime
from typing import Any

from fastapi import HTTPException, status
from sqlalchemy import delete, func, select, update
from sqlalchemy.orm import Session

from app import agents_service as svc
from app import audit, frozen
from app.evals import gate
from app.models import (
    Agent,
    AgentNotice,
    AgentSkill,
    AgentSource,
    AgentTeam,
    AgentTool,
    AgentVersion,
    CustomTool,
    EvalRun,
    KbSource,
    LlmSettings,
    McpTool,
    Skill,
)
from app.runtime.provider import endpoint_of, served, settings_row
from app.tools.builtins import BUILTINS

logger = logging.getLogger(__name__)
Config = dict[str, Any]
CONFIG_KEYS = (
    "soul",
    "is_attachment_aware",
    "skill_ids",
    "sub_agent_ids",
    "source_ids",
    "tools",
    "model",
)
TOOL_KEYS = ("kind", "mcp_tool_id", "builtin_key", "custom_tool_id", "hitl", "terminal")
# A draft that was not published after its eval run: the Admin is told why.
NOTIFY = frozenset(
    {
        "eval_critical_failed",
        "eval_incomplete",
        "eval_quality_ack_required",
        "simulations_not_passed",
    }
)
# The set that ran is not the one needed now (cases added, a shared skill or tool edited).
RUN_AGAIN = frozenset({"config_changed", "eval_running"})


def _conflict(current: int) -> HTTPException:
    detail = gate.Decision(False, "draft_conflict").detail()
    return HTTPException(status.HTTP_409_CONFLICT, {**detail, "revision": current})


def draft_version(db: Session, agent: Agent) -> AgentVersion | None:
    return db.scalar(
        select(AgentVersion).where(
            AgentVersion.agent_id == agent.id, AgentVersion.status == "draft"
        )
    )


def draft_of(db: Session, agent: Agent) -> Agent | None:
    return db.scalar(select(Agent).where(Agent.draft_of_id == agent.id))


def editable(db: Session, agent: Agent) -> Agent:
    """What the Admin edits and the Test Console runs: the draft when there is one."""
    return draft_of(db, agent) or agent


def drafts_by_agent(db: Session, agent_ids: list[int]) -> dict[int, Agent]:
    if not agent_ids:
        return {}
    rows = db.scalars(select(Agent).where(Agent.draft_of_id.in_(agent_ids)))
    return {row.draft_of_id: row for row in rows if row.draft_of_id is not None}


def _model(provider: str, model: str | None, base_url: str | None) -> Config:
    endpoint = endpoint_of(base_url)
    out: Config = {"provider": provider, "model": model}
    return {**out, "endpoint": endpoint} if endpoint else out


def _address(model: Config) -> tuple[str, str | None]:
    return (model["provider"], model.get("endpoint"))


def _kept(row: Agent) -> tuple[str, str | None] | None:
    if not row.keeps_connection or row.chat_provider is None:
        return None
    return (row.chat_provider, endpoint_of(row.chat_base_url))


def _release(row: Agent) -> None:
    """Erases the address and key kept for a published version."""
    row.keeps_connection, row.chat_base_url, row.chat_api_key_enc = False, None, None


def keep_connection(db: Session, old: LlmSettings, new: LlmSettings) -> None:
    """Called in the transaction that saves the workspace's LLM settings (``old`` is a copy of
    them as they were): when the provider or address changes, every published AI Agent keeps
    the old one and its key until its draft passes."""
    moved = (old.chat_provider, old.chat_base_url) != (new.chat_provider, new.chat_base_url)
    agents = db.scalars(
        select(Agent)
        .where(Agent.account_id == old.account_id, Agent.draft_of_id.is_(None))
        .order_by(Agent.id)
        .with_for_update(key_share=True)
    ).all()
    for agent in agents:
        if not agent.keeps_connection:
            if not moved:
                continue
            agent.chat_model = served(agent, old).model
            agent.chat_provider, agent.chat_base_url = old.chat_provider, old.chat_base_url
            agent.chat_api_key_enc, agent.keeps_connection = old.chat_api_key_enc, True
        elif (agent.chat_provider, agent.chat_base_url) == (
            new.chat_provider,
            new.chat_base_url,
        ) and new.chat_api_key_enc:
            _release(agent)  # back where it was: the workspace holds a key for it again


# Shared item kind -> (link model, its column). ``app.frozen`` says what is copied.
LINKS: dict[str, tuple[Any, Any, Any]] = {
    "skill": (AgentSkill, AgentSkill.skill_id, Skill),
    "source": (AgentSource, AgentSource.kb_source_id, KbSource),
    "mcp_tool": (AgentTool, AgentTool.mcp_tool_id, McpTool),
    "custom_tool": (AgentTool, AgentTool.custom_tool_id, CustomTool),
}


def _links(db: Session, row: Agent, kind: str) -> list[tuple[Any, Any]]:
    """(link, live item) of an agent row, in the order the items were created."""
    link, column, item = LINKS[kind]
    query = select(link, item).join(item, item.id == column).where(link.agent_id == row.id)
    return [(a, b) for a, b in db.execute(query.order_by(column))]


def _held(link: Any, item: Any) -> dict[str, Any]:
    """The version's copy of a linked item (the live one when the link has none)."""
    copy = link.definition if isinstance(link, AgentTool) else link.frozen
    return dict(copy) if copy is not None else frozen.copy_of(item)


def refresh_copies(db: Session, row: Agent) -> None:
    """``row`` (a draft) takes the shared items as they are now."""
    for kind in LINKS:
        for link, item in _links(db, row, kind):
            if isinstance(link, AgentTool):
                link.definition = frozen.copy_of(item)
            else:
                link.frozen = frozen.copy_of(item)
    db.flush()


def config_of(db: Session, row: Agent) -> Config:
    """The configuration of an agent row, in the shape a snapshot keeps (comparable)."""
    tools = db.scalars(
        select(AgentTool).where(AgentTool.agent_id == row.id).order_by(AgentTool.id)
    ).all()
    settings = settings_row(db, row.account_id)
    # The row's own model, even of a provider the workspace has left: a switch must show up
    # as a difference (``served`` is what serves).
    model = None
    if row.chat_provider is not None:
        here = settings is not None and settings.chat_provider == row.chat_provider
        url = row.chat_base_url if row.keeps_connection else None
        if not row.keeps_connection and here and settings is not None:
            url = settings.chat_base_url
        model = _model(row.chat_provider, row.chat_model, url)
    elif settings is not None:
        model = _model(settings.chat_provider, settings.chat_model, settings.chat_base_url)
    return {
        "model": model,
        "soul": row.soul,
        "is_attachment_aware": row.is_attachment_aware,
        "skill_ids": svc.skill_ids(db, row.id),
        "sub_agent_ids": svc.sub_agent_ids(db, row.id),
        "source_ids": svc.source_ids(db, row.id),
        "tools": [
            _with_extras(
                {k: getattr(t, k if k != "kind" else "tool_kind") for k in TOOL_KEYS},
                t.function_id,
                t.customer_params,
            )
            for t in tools
        ],
        "skills": [{"id": s.id, **_held(a, s)} for a, s in _links(db, row, "skill")],
        "retrieval": [
            {"source_id": s.id, "structured": s.structured, **_held(a, s)}
            for a, s in _links(db, row, "source")
        ],
        "definitions": [
            {"kind": kind, "id": t.id, **_held(a, t)}
            for kind in ("mcp_tool", "custom_tool")
            for a, t in _links(db, row, kind)
        ]
        + [
            {"kind": "function", "id": t.function_id, **(t.definition or {})}
            for t in sorted(tools, key=lambda t: t.function_id or 0)
            if t.function_id is not None
        ],
    }


snapshot = config_of  # a snapshot keeps the whole configuration


def _with_extras(
    tool: dict[str, Any], function_id: int | None, customer_params: dict[str, str] | None
) -> dict[str, Any]:
    """Named only where set: older snapshots of other tools stay equal."""
    if function_id is not None:
        tool = {**tool, "function_id": function_id}
    return {**tool, "customer_params": customer_params} if customer_params else tool


def _copies(config: Config, key: str, id_key: str, kind: str | None = None) -> dict[int, Any]:
    """Frozen copies of a snapshot by item id (none in an old snapshot: the link reads live)."""
    out = {}
    for entry in config.get(key) or []:
        if kind is None or entry["kind"] == kind:
            out[entry[id_key]] = {
                k: v for k, v in entry.items() if k not in (id_key, "kind", "structured")
            }
    return out


def tool_dict(choice: svc.ToolChoice) -> dict[str, Any]:
    tool = {
        "kind": choice.kind,
        "mcp_tool_id": choice.mcp_tool_id,
        "builtin_key": choice.builtin_key,
        "custom_tool_id": choice.custom_tool_id,
        "hitl": bool(choice.hitl),
        "terminal": choice.terminal or bool(choice.hitl),
    }
    return _with_extras(tool, choice.function_id, choice.customer_params)


def lock(db: Session, agent_id: int) -> Agent:
    """Takes the agent's row lock (Postgres) and forgets what this session had read, so a
    check and the write that follows see the same, current configuration. Every writer of a
    configuration takes it first."""
    db.flush()
    db.expire_all()
    agent = db.scalar(select(Agent).where(Agent.id == agent_id).with_for_update(key_share=True))
    if agent is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Agent not found")
    return agent


def check_revision(agent: Agent, expected: int | None) -> None:
    if expected is not None and expected != agent.config_revision:
        raise _conflict(agent.config_revision)


def bump(db: Session, agent: Agent, expected: int | None) -> None:
    """Counts a configuration write (the caller holds ``lock``); a stale ``expected`` -> 409."""
    check_revision(agent, expected)
    agent.config_revision += 1


def _existing(db: Session, model: Any, account_id: int, ids: list[int]) -> set[int]:
    if not ids:
        return set()
    return set(
        db.scalars(select(model.id).where(model.account_id == account_id, model.id.in_(ids)))
    )


def apply_config(db: Session, row: Agent, config: Config, owner: Agent) -> list[str]:
    """Writes ``config`` onto ``row`` (the agent itself or its draft). Links to what no longer
    exists, and a sub-agent that now delegates back to ``owner``, are left out and named."""
    account = owner.account_id
    svc.lock_team_changes(db, account)
    dropped: list[str] = []
    row.soul, row.is_attachment_aware = config["soul"], bool(config["is_attachment_aware"])
    model = config.get("model") or {}
    if not model or _address(model) != _kept(row):
        _release(row)  # from here on it is served by the workspace's address and key
    row.chat_provider, row.chat_model = model.get("provider"), model.get("model")

    def keep(kind: str, ids: list[int], found: set[int]) -> list[int]:
        dropped.extend(f"{kind}:{i}" for i in ids if i not in found)
        return [i for i in ids if i in found]

    skills = keep("skill", config["skill_ids"], _existing(db, Skill, account, config["skill_ids"]))
    sources = keep(
        "source", config["source_ids"], _existing(db, KbSource, account, config["source_ids"])
    )
    agents = set(
        db.scalars(
            select(Agent.id).where(
                Agent.account_id == account,
                Agent.id.in_(config["sub_agent_ids"] or [0]),
                Agent.draft_of_id.is_(None),
            )
        )
    )
    team = keep(
        "sub_agent",
        config["sub_agent_ids"],
        {a for a in agents if a != owner.id and not svc.reaches(db, a, owner.id)},
    )
    mcp = _existing(
        db, McpTool, account, [t["mcp_tool_id"] for t in config["tools"] if t["mcp_tool_id"]]
    )
    custom = _existing(
        db,
        CustomTool,
        account,
        [t["custom_tool_id"] for t in config["tools"] if t["custom_tool_id"]],
    )
    held_functions = _copies(config, "definitions", "id", "function")
    tools = []
    for tool in config["tools"]:
        ok = (
            tool["function_id"] in held_functions
            if tool["kind"] == "function"
            else tool["mcp_tool_id"] in mcp
            if tool["kind"] == "mcp"
            else tool["custom_tool_id"] in custom
            if tool["kind"] == "custom"
            else tool["builtin_key"] in BUILTINS
        )
        if ok:
            tools.append(tool)
        else:
            ref = (
                tool["mcp_tool_id"]
                or tool["custom_tool_id"]
                or tool["builtin_key"]
                or tool.get("function_id")
            )
            dropped.append(f"tool:{tool['kind']}:{ref}")
    db.execute(delete(AgentSkill).where(AgentSkill.agent_id == row.id))
    db.execute(delete(AgentSource).where(AgentSource.agent_id == row.id))
    db.execute(delete(AgentTeam).where(AgentTeam.parent_agent_id == row.id))
    db.execute(delete(AgentTool).where(AgentTool.agent_id == row.id))
    db.flush()
    held_skills = _copies(config, "skills", "id")
    held_sources = _copies(config, "retrieval", "source_id")
    held_tools = {
        "mcp": _copies(config, "definitions", "id", "mcp_tool"),
        "custom": _copies(config, "definitions", "id", "custom_tool"),
        "function": held_functions,
    }
    db.add_all(AgentSkill(agent_id=row.id, skill_id=i, frozen=held_skills.get(i)) for i in skills)
    db.add_all(
        AgentSource(agent_id=row.id, kb_source_id=i, frozen=held_sources.get(i)) for i in sources
    )
    db.add_all(AgentTeam(parent_agent_id=row.id, child_agent_id=i) for i in team)
    db.add_all(
        AgentTool(
            agent_id=row.id,
            tool_kind=t["kind"],
            mcp_tool_id=t["mcp_tool_id"],
            builtin_key=t["builtin_key"],
            custom_tool_id=t["custom_tool_id"],
            function_id=t.get("function_id"),
            hitl=bool(t["hitl"]),
            terminal=bool(t["terminal"]),
            customer_params=t.get("customer_params"),
            definition=held_tools.get(t["kind"], {}).get(
                t["mcp_tool_id"] or t["custom_tool_id"] or t.get("function_id")
            ),
        )
        for t in tools
    )
    db.flush()
    return dropped


def _next_number(db: Session, agent: Agent) -> int:
    top = db.scalar(select(func.max(AgentVersion.number)).where(AgentVersion.agent_id == agent.id))
    return (top or 0) + 1


def create_first_version(db: Session, agent: Agent, user_id: int) -> AgentVersion:
    """v1 of a new agent: published at once (it is created off; enabling it is gated)."""
    now = datetime.now(UTC)
    version = AgentVersion(
        account_id=agent.account_id,
        agent_id=agent.id,
        number=1,
        status="published",
        snapshot=snapshot(db, agent),
        config_hash=gate.config_hash(db, agent),
        result="created",
        failed_cases=[],
        created_by=user_id,
        published_by=user_id,
        published_at=now,
    )
    db.add(version)
    db.flush()
    agent.published_version_id = version.id
    return version


def ensure_draft(db: Session, agent: Agent, user_id: int) -> tuple[Agent, AgentVersion]:
    version = draft_version(db, agent)
    row = draft_of(db, agent)
    if version is not None and row is not None:
        return row, version
    row = Agent(
        account_id=agent.account_id,
        name=agent.name,
        description=agent.description,
        soul=agent.soul,
        is_active=False,
        is_attachment_aware=agent.is_attachment_aware,
        draft_of_id=agent.id,
        created_by=user_id,
    )
    db.add(row)
    db.flush()
    apply_config(db, row, config_of(db, agent), agent)
    refresh_copies(db, row)  # a new draft is tested and published with the items of today
    settings = settings_row(db, agent.account_id)
    if settings is not None:  # a new draft is tested and published on the workspace model
        row.chat_provider, row.chat_model = settings.chat_provider, settings.chat_model
    version = AgentVersion(
        account_id=agent.account_id,
        agent_id=agent.id,
        number=_next_number(db, agent),
        status="draft",
        base_version_id=agent.published_version_id,
        failed_cases=[],
        created_by=user_id,
    )
    db.add(version)
    db.flush()
    return row, version


def model_changed(
    db: Session, account_id: int, old: tuple[str, str], user_id: int, enqueue: gate.Enqueue
) -> None:
    """The workspace chat model changed: each published version keeps the ``old`` one and a
    draft with the new one runs the eval set. Commits per agent."""
    ids = db.scalars(
        select(Agent.id)
        .where(Agent.account_id == account_id, Agent.draft_of_id.is_(None))
        .order_by(Agent.id)
    ).all()
    for agent_id in ids:
        agent = lock(db, agent_id)
        settings = settings_row(db, account_id)
        assert settings is not None
        if agent.chat_model is None:
            agent.chat_provider, agent.chat_model = old
        bump(db, agent, None)
        row, _version = ensure_draft(db, agent, user_id)
        row.chat_provider, row.chat_model = settings.chat_provider, settings.chat_model
        _test_or_drop(db, agent, row, user_id, enqueue)


def _test_or_drop(
    db: Session, agent: Agent, row: Agent, user_id: int, enqueue: gate.Enqueue
) -> None:
    """A draft opened by a change outside the agent form: dropped when it changes nothing,
    otherwise tested, but only for an agent that is on (the eval set costs money). Commits."""
    db.flush()
    if config_of(db, row) == config_of(db, agent):
        discard(db, agent)
    elif agent.is_active:
        try:
            decision, _ = publish(db, agent, user_id=user_id, acknowledge=False, enqueue=enqueue)
            if decision.reason_code == "eval_set_empty":
                _notify_once(db, agent.id, "eval_set_empty")
        except Exception:  # the other agents still get their drafts
            logger.exception("Could not test the draft of AI Agent %s", agent.id)
            db.rollback()
            return
    db.commit()


def shared_changed(
    db: Session,
    account_id: int,
    kind: str,
    item_ids: list[int],
    user_id: int,
    enqueue: gate.Enqueue,
) -> None:
    """A shared skill, source or tool was saved: published versions keep their copy, and each
    agent that uses it gets the change in its draft. Commits per agent."""
    link, column, _item = LINKS[kind]
    owners = db.scalars(
        select(func.coalesce(Agent.draft_of_id, Agent.id))
        .join(link, link.agent_id == Agent.id)
        .where(Agent.account_id == account_id, column.in_(item_ids))
        .distinct()
    ).all()
    for agent_id in sorted(owners):
        agent = lock(db, agent_id)
        row = draft_of(db, agent) or agent
        if all(
            _held(a, b) == frozen.copy_of(b) for a, b in _links(db, row, kind) if b.id in item_ids
        ):
            db.rollback()  # it already holds what was saved
            continue
        bump(db, agent, None)
        row, _version = ensure_draft(db, agent, user_id)
        refresh_copies(db, row)
        _test_or_drop(db, agent, row, user_id, enqueue)


def discard(db: Session, agent: Agent) -> bool:
    """Drops the draft; the published version is untouched. False when there was none."""
    version = draft_version(db, agent)
    row = draft_of(db, agent)
    if version is None and row is None:
        return False
    if version is not None:
        _close_queued(db, version.id, "The draft was discarded")
        db.delete(version)
    if row is not None:
        db.execute(
            update(EvalRun)
            .where(EvalRun.subject_agent_id == row.id)
            .values(subject_agent_id=None)
            .execution_options(synchronize_session=False)
        )
        svc.delete_agent(db, row)
    db.flush()
    return True


def _close_queued(db: Session, version_id: int, reason: str) -> None:
    db.execute(
        update(EvalRun)
        .where(EvalRun.version_id == version_id, EvalRun.status == "queued")
        .values(status="failed", error=reason, config_hash=None, finished_at=datetime.now(UTC))
    )


def _publish(
    db: Session, agent: Agent, decision: gate.Decision, user_id: int | None
) -> AgentVersion:
    """The caller holds ``lock`` and ``decision`` allows the draft it just read."""
    version = draft_version(db, agent)
    row = draft_of(db, agent)
    assert version is not None and row is not None
    now = datetime.now(UTC)
    version.snapshot = snapshot(db, row)
    apply_config(db, agent, config_of(db, row), agent)
    if gate.config_hash(db, agent) != decision.config_hash:
        # A link could not be applied (e.g. a sub-agent that now delegates back): what would
        # serve is not what was tested.
        db.rollback()
        raise _conflict(agent.config_revision)
    agent.config_revision += 1
    version.status = "published"
    version.config_hash = decision.config_hash
    version.eval_run_id = decision.eval_run_id
    version.result = decision.result
    version.failed_cases = decision.failed_cases
    if decision.failed_cases:
        version.acknowledged_by, version.acknowledged_at = user_id, now
    version.published_by, version.published_at = user_id, now
    version.base_version_id = agent.published_version_id  # what a rollback returns to
    agent.published_version_id = version.id
    agent.updated_at = now
    _close_queued(db, version.id, "The draft was already published")
    db.execute(
        update(EvalRun)
        .where(EvalRun.subject_agent_id == row.id)
        .values(subject_agent_id=None)
        .execution_options(synchronize_session=False)
    )
    svc.delete_agent(db, row)
    db.flush()
    if user_id:  # here, not in the routes: an eval run publishes from the worker too
        audit.on_commit(
            db,
            audit.entry(agent.account_id, user_id, "ai.agent.published", agent.id, name=agent.name),
        )
    return version


def _draft_decision(
    db: Session,
    agent: Agent,
    row: Agent,
    version: AgentVersion,
    *,
    user_id: int,
    acknowledge: bool = False,
    enqueue: gate.Enqueue | None = None,
) -> gate.Decision:
    return gate.check(
        db,
        agent,
        user_id=user_id,
        acknowledge=acknowledge,
        enqueue=enqueue,
        subject=row,
        version_id=version.id,
        record=False,
    )


def publish(
    db: Session,
    agent: Agent,
    *,
    user_id: int,
    acknowledge: bool,
    enqueue: gate.Enqueue,
    revision: int | None = None,
    enabling: bool = False,
) -> tuple[gate.Decision, AgentVersion | None]:
    """Publishes the draft when its eval set allows it (queues the set when it has not run for
    the draft's configuration). ``enabling``: the agent is turned on with it. Not committed."""
    agent = lock(db, agent.id)
    check_revision(agent, revision)
    version = draft_version(db, agent)
    row = draft_of(db, agent)
    if version is None or row is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "This AI Agent has no draft")
    refresh_copies(db, row)  # a draft is tested and published with the items of today
    decision = _draft_decision(
        db, agent, row, version, user_id=user_id, acknowledge=acknowledge, enqueue=enqueue
    )
    if not decision.allowed:
        return decision, None
    published = _publish(db, agent, decision, user_id)
    if enabling:
        gate.record_activation(db, agent, user_id, decision)
    return decision, published


def after_eval(db: Session, run_id: int, enqueue: gate.Enqueue) -> None:
    """When an eval run of a draft finishes: publish it, or tell the Admin why not. A run of a
    draft that was edited since decides nothing (the edit queued its own). Commits."""
    run = db.get(EvalRun, run_id)
    if run is None or run.version_id is None or run.mode != "workspace":
        return
    agent = lock(db, run.agent_id)
    version = db.get(AgentVersion, run.version_id) if run.version_id else None
    row = draft_of(db, agent)
    if (
        version is None
        or version.status != "draft"
        or row is None
        or run.config_revision != agent.config_revision
    ):
        db.rollback()
        return
    user_id = run.created_by or 0
    refresh_copies(db, row)  # an item changed by any other writer means: not tested
    decision = _draft_decision(db, agent, row, version, user_id=user_id)
    if decision.allowed:
        try:
            _publish(db, agent, decision, run.created_by)
        except HTTPException:
            _notify(db, agent.id, version.id, run_id, "draft_conflict", [])
    elif decision.reason_code in NOTIFY:
        _notify(
            db,
            agent.id,
            version.id,
            decision.eval_run_id or run_id,
            decision.reason_code or "",
            decision.failed_cases,
        )
    elif decision.reason_code in RUN_AGAIN:
        _draft_decision(db, agent, row, version, user_id=user_id, enqueue=enqueue)
    db.commit()


def _notify_once(db: Session, agent_id: int, reason: str) -> None:
    """One notice per draft for a reason no eval run will repeat."""
    agent = db.get(Agent, agent_id)
    assert agent is not None
    version = draft_version(db, agent)
    if version is None:
        return
    told = db.scalar(
        select(AgentNotice.id)
        .where(AgentNotice.version_id == version.id, AgentNotice.reason_code == reason)
        .limit(1)
    )
    if told is None:
        _notify(db, agent_id, version.id, None, reason, [])


def _notify(
    db: Session,
    agent_id: int,
    version_id: int,
    run_id: int | None,
    reason: str,
    failed: list[dict[str, str]],
) -> None:
    agent = db.get(Agent, agent_id)
    assert agent is not None
    db.add(
        AgentNotice(
            account_id=agent.account_id,
            agent_id=agent_id,
            version_id=version_id,
            eval_run_id=run_id,
            reason_code=reason,
            failed_cases=failed,
        )
    )


def rollback(
    db: Session, agent: Agent, version_id: int | None, user_id: int
) -> tuple[AgentVersion, list[str]]:
    """Points the agent to an earlier published version (default: the one before the current
    one) and applies its frozen configuration. Not committed."""
    current = (
        db.get(AgentVersion, agent.published_version_id) if agent.published_version_id else None
    )
    query = select(AgentVersion).where(
        AgentVersion.agent_id == agent.id, AgentVersion.status == "published"
    )
    if version_id is None and current is not None:
        version_id = current.base_version_id  # what served before the current one
    target = db.scalar(query.where(AgentVersion.id == version_id))
    if target is None or target.snapshot is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No earlier published version to go back to")
    if current is not None and target.id == current.id:
        raise HTTPException(status.HTTP_409_CONFLICT, "This version is already the published one")
    if agent.is_active and target.result == "created":
        # A new agent's first version was never tested: it cannot go live this way.
        raise HTTPException(
            status.HTTP_409_CONFLICT, gate.Decision(False, "version_not_tested").detail()
        )
    model = target.snapshot.get("model")
    settings = settings_row(db, agent.account_id)
    if model and settings is not None:
        here = (settings.chat_provider, endpoint_of(settings.chat_base_url))
        if _address(model) not in (here, _kept(agent)):  # its address and key are gone
            raise HTTPException(
                status.HTTP_409_CONFLICT,
                gate.Decision(False, "version_provider_gone").detail(),
            )
    dropped = apply_config(db, agent, target.snapshot, agent)
    now = datetime.now(UTC)
    agent.published_version_id = target.id
    agent.updated_at = now
    target.restored_by, target.restored_at = user_id, now
    db.flush()
    gate.record_action(db, agent, user_id, "rollback")
    return target, dropped


DIFF_KEYS = (*CONFIG_KEYS, "skills", "retrieval", "definitions")


def _without_code(definition: dict[str, Any]) -> dict[str, Any]:
    if definition["kind"] != "custom_tool":
        return definition
    out = {k: v for k, v in definition.items() if k != "source_code"}
    out["source_sha256"] = hashlib.sha256(definition["source_code"].encode()).hexdigest()
    return out


def _public(config: Config | None) -> Config | None:
    """A snapshot as the API shows it: custom tool code (which may hold a pasted key) only as
    a fingerprint."""
    if not config or "definitions" not in config:
        return config
    return {**config, "definitions": [_without_code(d) for d in config["definitions"]]}


def diff(db: Session, agent: Agent) -> dict[str, Any]:
    """What publishing the draft would change, field by field."""
    row = draft_of(db, agent)
    current = (
        db.get(AgentVersion, agent.published_version_id) if agent.published_version_id else None
    )
    published = (current.snapshot if current is not None else None) or snapshot(db, agent)
    if row is None:
        return {"draft": False, "changes": []}
    draft = snapshot(db, row)
    shown, drafted = _public(published) or {}, _public(draft) or {}
    return {
        "draft": True,
        "published_version_id": agent.published_version_id,
        "changes": [
            {
                "field": key,
                "published": shown.get(key),
                "draft": drafted.get(key),
            }
            for key in DIFF_KEYS
            if published.get(key) != draft.get(key)
        ],
    }


def version_out(version: AgentVersion, current_id: int | None) -> dict[str, Any]:
    def at(value: datetime | None) -> str | None:
        return value.isoformat() if value else None

    return {
        "id": version.id,
        "number": version.number,
        "status": version.status,
        "is_current": version.id == current_id,
        "base_version_id": version.base_version_id,
        "config_hash": version.config_hash,
        "eval_run_id": version.eval_run_id,
        "result": version.result,
        "failed_cases": version.failed_cases,
        "acknowledged_by": version.acknowledged_by,
        "acknowledged_at": at(version.acknowledged_at),
        "created_by": version.created_by,
        "created_at": at(version.created_at),
        "published_by": version.published_by,
        "published_at": at(version.published_at),
        "restored_by": version.restored_by,
        "restored_at": at(version.restored_at),
        "snapshot": _public(version.snapshot),
    }


def draft_state(db: Session, agent: Agent, version: AgentVersion) -> dict[str, Any]:
    """The draft with where its tests stand and what was last told about it."""
    row = draft_of(db, agent)
    run = db.scalar(
        select(EvalRun)
        .where(EvalRun.version_id == version.id, EvalRun.mode == "workspace")
        .order_by(EvalRun.id.desc())
        .limit(1)
    )
    decision = (
        _draft_decision(db, agent, row, version, user_id=0)  # reads only
        if row is not None
        else None
    )
    notice = db.scalar(
        select(AgentNotice)
        .where(AgentNotice.version_id == version.id)
        .order_by(AgentNotice.id.desc())
        .limit(1)
    )
    return {
        "id": version.id,
        "number": version.number,
        "base_version_id": version.base_version_id,
        "created_at": version.created_at.isoformat() if version.created_at else None,
        "eval": {
            "run_id": run.id if run is not None else None,
            "status": run.status if run is not None else "not_run",
            "reason_code": decision.reason_code if decision is not None else None,
            "failed_cases": decision.failed_cases if decision is not None else [],
        },
        "notice": notice_out(notice) if notice is not None else None,
    }


def state(db: Session, agent: Agent) -> dict[str, Any]:
    """The version fields of an agent in the API."""
    current = (
        db.get(AgentVersion, agent.published_version_id) if agent.published_version_id else None
    )
    version = draft_version(db, agent)
    return {
        "revision": agent.config_revision,
        "published_version": (
            {
                "id": current.id,
                "number": current.number,
                "published_at": current.published_at.isoformat() if current.published_at else None,
            }
            if current is not None
            else None
        ),
        "draft": draft_state(db, agent, version) if version is not None else None,
    }


def notice_out(notice: AgentNotice) -> dict[str, Any]:
    messages = gate.MESSAGES.get(notice.reason_code)
    return {
        "id": notice.id,
        "agent_id": notice.agent_id,
        "version_id": notice.version_id,
        "eval_run_id": notice.eval_run_id,
        "reason_code": notice.reason_code,
        "message": messages["en"] if messages else "",
        "messages": messages,
        "failed_cases": notice.failed_cases,
        "created_at": notice.created_at.isoformat() if notice.created_at else None,
    }
