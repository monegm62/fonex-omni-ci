"""Agent and skill rules shared by the API and the runtime (Phase 7 S2).

Every lookup is scoped to one workspace. A sub-agent edge that would close a cycle is
refused, so delegation always ends (the runtime also caps the depth).
"""

from collections.abc import Iterable
from dataclasses import dataclass, replace
from typing import Any

from fastapi import HTTPException, status
from sqlalchemy import delete, func, select
from sqlalchemy.orm import Session

from app import flows_client
from app.frozen import copy_of
from app.models import (
    Agent,
    AgentNotice,
    AgentSkill,
    AgentSource,
    AgentTeam,
    AgentTool,
    AgentVersion,
    CustomTool,
    KbChunk,
    KbRow,
    KbSource,
    McpConnection,
    McpTool,
    Skill,
)
from app.runtime import customer as customers
from app.tools.builtins import BUILTINS


def get_agent(db: Session, account_id: int, agent_id: int) -> Agent:
    """A workspace's AI Agent by id; a draft's hidden row is never one (``app.agent_versions``)."""
    agent = db.scalar(
        select(Agent).where(
            Agent.account_id == account_id, Agent.id == agent_id, Agent.draft_of_id.is_(None)
        )
    )
    if agent is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Agent not found")
    return agent


def get_skill(db: Session, account_id: int, skill_id: int) -> Skill:
    skill = db.scalar(select(Skill).where(Skill.account_id == account_id, Skill.id == skill_id))
    if skill is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Skill not found")
    return skill


def _require_owned(
    db: Session, model: type[Agent] | type[Skill], account_id: int, ids: set[int]
) -> None:
    if not ids:
        return
    query = select(model.id).where(model.account_id == account_id, model.id.in_(ids))
    if model is Agent:
        query = query.where(Agent.draft_of_id.is_(None))  # a draft is never a sub-agent
    found = set(db.scalars(query))
    missing = sorted(ids - found)
    if missing:
        kind = "agent" if model is Agent else "skill"
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, f"Unknown {kind} ids: {missing}")


def links_by_agent(
    db: Session, agent_ids: list[int]
) -> tuple[dict[int, list[int]], dict[int, list[int]], dict[int, list[int]]]:
    """Skill, sub-agent and source ids of many agents in three queries."""
    skills: dict[int, list[int]] = {i: [] for i in agent_ids}
    team: dict[int, list[int]] = {i: [] for i in agent_ids}
    sources: dict[int, list[int]] = {i: [] for i in agent_ids}
    if agent_ids:
        for agent_id, skill_id in db.execute(
            select(AgentSkill.agent_id, AgentSkill.skill_id)
            .where(AgentSkill.agent_id.in_(agent_ids))
            .order_by(AgentSkill.skill_id)
        ):
            skills[agent_id].append(skill_id)
        for parent_id, child_id in db.execute(
            select(AgentTeam.parent_agent_id, AgentTeam.child_agent_id)
            .where(AgentTeam.parent_agent_id.in_(agent_ids))
            .order_by(AgentTeam.child_agent_id)
        ):
            team[parent_id].append(child_id)
        for agent_id, source_id in db.execute(
            select(AgentSource.agent_id, AgentSource.kb_source_id)
            .where(AgentSource.agent_id.in_(agent_ids))
            .order_by(AgentSource.kb_source_id)
        ):
            sources[agent_id].append(source_id)
    return skills, team, sources


def skill_ids(db: Session, agent_id: int) -> list[int]:
    return sorted(db.scalars(select(AgentSkill.skill_id).where(AgentSkill.agent_id == agent_id)))


def sub_agent_ids(db: Session, agent_id: int) -> list[int]:
    return sorted(
        db.scalars(select(AgentTeam.child_agent_id).where(AgentTeam.parent_agent_id == agent_id))
    )


def set_skills(db: Session, account_id: int, agent_id: int, ids: Iterable[int]) -> None:
    wanted = set(ids)
    _require_owned(db, Skill, account_id, wanted)
    skills = db.scalars(select(Skill).where(Skill.id.in_(wanted)).order_by(Skill.id)).all()
    db.execute(delete(AgentSkill).where(AgentSkill.agent_id == agent_id))
    db.add_all(AgentSkill(agent_id=agent_id, skill_id=s.id, frozen=copy_of(s)) for s in skills)


def lock_team_changes(db: Session, account_id: int) -> None:
    """Serialises team edits per workspace so two edits cannot close a cycle together."""
    if db.get_bind().dialect.name == "postgresql":
        db.execute(select(func.pg_advisory_xact_lock(7_000_000 + account_id)))


def set_sub_agents(
    db: Session, account_id: int, agent_id: int, ids: Iterable[int], owner_id: int | None = None
) -> None:
    """``owner_id``: the agent whose draft ``agent_id`` is (cycles are checked against it)."""
    wanted = set(ids)
    owner = owner_id or agent_id
    lock_team_changes(db, account_id)
    if owner in wanted:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_ENTITY, "An agent cannot be its own sub-agent"
        )
    _require_owned(db, Agent, account_id, wanted)
    for child in sorted(wanted):
        if reaches(db, child, owner):
            raise HTTPException(
                status.HTTP_422_UNPROCESSABLE_ENTITY,
                f"Sub-agent {child} already delegates back to this agent",
            )
    db.execute(delete(AgentTeam).where(AgentTeam.parent_agent_id == agent_id))
    db.add_all(AgentTeam(parent_agent_id=agent_id, child_agent_id=c) for c in sorted(wanted))


def reaches(db: Session, start: int, target: int) -> bool:
    """True when ``target`` is ``start`` or one of its sub-agents at any depth."""
    seen: set[int] = set()
    frontier = {start}
    while frontier:
        if target in frontier:
            return True
        seen |= frontier
        children = db.scalars(
            select(AgentTeam.child_agent_id).where(AgentTeam.parent_agent_id.in_(frontier))
        )
        frontier = set(children) - seen
    return False


def team_graph(db: Session, account_id: int, root: Agent) -> dict[str, list[dict[str, object]]]:
    """Agents reachable from ``root`` and the edges between them, for the team view."""
    nodes: dict[int, Agent] = {root.id: root}
    edges: list[dict[str, object]] = []
    frontier = {root.id}
    while frontier:
        rows = db.execute(
            select(AgentTeam.parent_agent_id, Agent)
            .join(Agent, Agent.id == AgentTeam.child_agent_id)
            .where(AgentTeam.parent_agent_id.in_(frontier), Agent.account_id == account_id)
        ).all()
        frontier = set()
        for parent_id, child in rows:
            edges.append({"from": parent_id, "to": child.id})
            if child.id not in nodes:
                nodes[child.id] = child
                frontier.add(child.id)
    return {
        "nodes": [
            {"id": a.id, "name": a.name, "is_active": a.is_active, "root": a.id == root.id}
            for a in nodes.values()
        ],
        "edges": edges,
    }


def delete_agent(db: Session, agent: Agent) -> None:
    """Edges and tool links go with the agent, and so does its draft (also where the database
    does not enforce the cascade)."""
    for draft in db.scalars(select(Agent).where(Agent.draft_of_id == agent.id)).all():
        delete_agent(db, draft)
    db.execute(delete(AgentNotice).where(AgentNotice.agent_id == agent.id))
    db.execute(delete(AgentVersion).where(AgentVersion.agent_id == agent.id))
    db.execute(
        delete(AgentTeam).where(
            (AgentTeam.parent_agent_id == agent.id) | (AgentTeam.child_agent_id == agent.id)
        )
    )
    db.execute(delete(AgentSkill).where(AgentSkill.agent_id == agent.id))
    db.execute(delete(AgentSource).where(AgentSource.agent_id == agent.id))
    db.execute(delete(AgentTool).where(AgentTool.agent_id == agent.id))
    db.delete(agent)


def delete_skill(db: Session, skill: Skill) -> None:
    db.execute(delete(AgentSkill).where(AgentSkill.skill_id == skill.id))
    db.delete(skill)


def source_ids(db: Session, agent_id: int) -> list[int]:
    return sorted(
        db.scalars(select(AgentSource.kb_source_id).where(AgentSource.agent_id == agent_id))
    )


def set_sources(db: Session, account_id: int, agent_id: int, ids: Iterable[int]) -> None:
    wanted = set(ids)
    found = {
        s.id: s
        for s in db.scalars(
            select(KbSource).where(KbSource.account_id == account_id, KbSource.id.in_(wanted))
        )
    }
    missing = sorted(wanted - set(found))
    if missing:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, f"Unknown source ids: {missing}")
    db.execute(delete(AgentSource).where(AgentSource.agent_id == agent_id))
    db.add_all(
        AgentSource(agent_id=agent_id, kb_source_id=i, frozen=copy_of(found[i]))
        for i in sorted(wanted)
    )


def delete_source(db: Session, source: KbSource) -> None:
    db.execute(delete(AgentSource).where(AgentSource.kb_source_id == source.id))
    db.execute(delete(KbRow).where(KbRow.kb_source_id == source.id))
    db.execute(delete(KbChunk).where(KbChunk.kb_source_id == source.id))
    db.delete(source)


@dataclass(frozen=True)
class ToolChoice:
    """One tool picked on the agent form."""

    kind: str  # mcp | builtin | custom | function
    mcp_tool_id: int | None = None
    builtin_key: str | None = None
    hitl: bool | None = False  # None: not chosen (``with_approval``)
    terminal: bool = False
    custom_tool_id: int | None = None
    function_id: int | None = None
    customer_params: dict[str, str] | None = None  # None: not chosen (``with_approval``)


def _unprocessable(message: str) -> HTTPException:
    return HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, message)


def _function(account_id: int, function_id: int) -> dict[str, Any]:
    """What the workspace's function takes, asked of omni-flows: never taken from the browser."""
    try:
        found = flows_client.get_client().function(account_id, function_id)
    except flows_client.FlowsUnavailable as exc:
        raise HTTPException(
            status.HTTP_503_SERVICE_UNAVAILABLE, "The function service cannot be reached"
        ) from exc
    if found is None:
        raise _unprocessable(f"Unknown function id: {function_id}")
    return found


def _ref(tool: ToolChoice | AgentTool) -> tuple[object, ...]:
    return (tool.mcp_tool_id, tool.builtin_key, tool.custom_tool_id, tool.function_id)


def with_approval(
    db: Session, account_id: int, agent_id: int, choices: Iterable[ToolChoice]
) -> list[ToolChoice]:
    """Fills in ``hitl`` and ``customer_params`` where the caller made no choice: a tool already
    on ``agent_id`` keeps its setting; a new one needs a person's approval unless it is known to
    change nothing."""
    choices = list(choices)
    links = db.scalars(select(AgentTool).where(AgentTool.agent_id == agent_id)).all()
    kept = {_ref(t): t.hitl for t in links}
    bound = {_ref(t): t.customer_params for t in links}
    read_only = set(
        db.scalars(
            select(McpTool.id).where(McpTool.account_id == account_id, McpTool.read_only.is_(True))
        )
    )

    def needed(choice: ToolChoice) -> bool:
        if choice.kind == "mcp":
            return choice.mcp_tool_id not in read_only
        builtin = BUILTINS.get(choice.builtin_key or "") if choice.kind == "builtin" else None
        return builtin is None or builtin.needs_approval

    def chosen(c: ToolChoice) -> ToolChoice:
        given = c.customer_params
        params = bound.get(_ref(c)) or {} if given is None else given
        hitl = c.hitl if c.hitl is not None else kept.get(_ref(c), needed(c))
        read_only_tool = c.kind == "mcp" and c.mcp_tool_id in read_only
        must = customers.changes_by_email(params, read_only=read_only_tool)
        return replace(c, hitl=hitl or must, customer_params=params)

    return [chosen(c) for c in choices]


def set_tools(db: Session, account_id: int, agent_id: int, choices: Iterable[ToolChoice]) -> None:
    """Replaces the agent's tools. MCP and custom tools must belong to the workspace;
    unavailable MCP tools are kept (the runtime skips them). HITL turns Terminal on."""
    rows: list[AgentTool] = []
    seen: set[tuple[str, object]] = set()
    held = {
        _ref(t): set(t.customer_params or {})
        for t in db.scalars(select(AgentTool).where(AgentTool.agent_id == agent_id))
    }
    for choice in with_approval(db, account_id, agent_id, choices):
        if choice.kind == "function":
            others = (choice.mcp_tool_id, choice.builtin_key, choice.custom_tool_id)
            if choice.function_id is None or any(o is not None for o in others):
                raise _unprocessable("A function tool needs function_id")
        elif choice.function_id is not None:
            raise _unprocessable("Only a function tool takes function_id")
        if choice.kind == "function":
            identity: tuple[str, object] = ("function", choice.function_id)
        elif choice.kind == "mcp":
            if (
                choice.mcp_tool_id is None
                or choice.builtin_key is not None
                or choice.custom_tool_id is not None
            ):
                raise _unprocessable("An MCP tool needs mcp_tool_id")
            identity = ("mcp", choice.mcp_tool_id)
        elif choice.kind == "custom":
            if (
                choice.custom_tool_id is None
                or choice.builtin_key is not None
                or choice.mcp_tool_id is not None
            ):
                raise _unprocessable("A custom tool needs custom_tool_id")
            identity = ("custom", choice.custom_tool_id)
        else:
            if (
                not choice.builtin_key
                or choice.mcp_tool_id is not None
                or choice.custom_tool_id is not None
            ):
                raise _unprocessable("A built-in tool needs builtin_key")
            if choice.builtin_key not in BUILTINS:
                raise _unprocessable(f"Unknown built-in tool: {choice.builtin_key}")
            identity = ("builtin", choice.builtin_key)
        if identity in seen:
            raise _unprocessable("Each tool can be added once")
        seen.add(identity)
        rows.append(
            AgentTool(
                agent_id=agent_id,
                tool_kind=choice.kind,
                mcp_tool_id=choice.mcp_tool_id,
                builtin_key=choice.builtin_key,
                custom_tool_id=choice.custom_tool_id,
                function_id=choice.function_id,
                hitl=bool(choice.hitl),
                terminal=choice.terminal or bool(choice.hitl),
                customer_params=choice.customer_params or None,
            )
        )
    wanted = {r.mcp_tool_id for r in rows if r.mcp_tool_id is not None}
    definitions: dict[tuple[str, int], dict[str, Any]] = {}
    if wanted:
        tools = db.scalars(
            select(McpTool).where(McpTool.account_id == account_id, McpTool.id.in_(wanted))
        ).all()
        definitions.update({("mcp", t.id): copy_of(t) for t in tools})
        missing = sorted(wanted - {t.id for t in tools})
        if missing:
            raise _unprocessable(f"Unknown MCP tool ids: {missing}")
    custom = {r.custom_tool_id for r in rows if r.custom_tool_id is not None}
    if custom:
        owned = db.scalars(
            select(CustomTool).where(CustomTool.account_id == account_id, CustomTool.id.in_(custom))
        ).all()
        definitions.update({("custom", t.id): copy_of(t) for t in owned})
        missing = sorted(custom - {t.id for t in owned})
        if missing:
            raise _unprocessable(f"Unknown custom tool ids: {missing}")
    for function_id in sorted({r.function_id for r in rows if r.function_id is not None}):
        definitions[("function", function_id)] = _function(account_id, function_id)
    for row in rows:
        ref = row.mcp_tool_id or row.custom_tool_id or row.function_id
        row.definition = definitions.get((row.tool_kind, ref)) if ref else None
        # One that was bound before and is gone from the tool stays until the Admin takes it away:
        # the tool is not offered meanwhile (``engine._bind``), and nothing else is held up.
        known = {*parameters(row), *held.get(_ref(row), ())}
        unknown = sorted(set(row.customer_params or {}) - known)
        if unknown:
            raise _unprocessable(f"The tool has no such parameter: {', '.join(unknown)}")
    db.execute(delete(AgentTool).where(AgentTool.agent_id == agent_id))
    db.flush()
    db.add_all(rows)


def parameters(link: AgentTool, tool: McpTool | None = None) -> list[str]:
    """The names of a tool's own parameters: what can be bound to the customer."""
    held = link.definition or {}
    if link.tool_kind == "custom":
        return [str(p["name"]) for p in held.get("parameters") or []]
    schema = held.get("params_schema") or held.get("input_schema")
    if schema is None and tool is not None:
        schema = tool.input_schema
    return list((schema or {}).get("properties") or {})


def tools_by_agent(db: Session, agent_ids: list[int]) -> dict[int, list[dict[str, Any]]]:
    """The tools of many agents in one query, in the order they were added."""
    tools: dict[int, list[dict[str, Any]]] = {i: [] for i in agent_ids}
    if not agent_ids:
        return tools
    rows = db.execute(
        select(AgentTool, McpTool, McpConnection, CustomTool)
        .outerjoin(McpTool, McpTool.id == AgentTool.mcp_tool_id)
        .outerjoin(McpConnection, McpConnection.id == McpTool.connection_id)
        .outerjoin(CustomTool, CustomTool.id == AgentTool.custom_tool_id)
        .where(AgentTool.agent_id.in_(agent_ids))
        .order_by(AgentTool.id)
    )
    for link, tool, server, custom in rows:
        builtin = link.tool_kind == "builtin"
        if link.tool_kind == "function":
            name: str | None = (link.definition or {}).get("name")
            available = True
        elif link.tool_kind == "custom":
            name = custom.name if custom else None
            available = custom is not None
        else:
            name = link.builtin_key if builtin else (tool.name if tool else None)
            available = builtin or bool(tool and tool.available)
        tools[link.agent_id].append(
            {
                "kind": link.tool_kind,
                "mcp_tool_id": link.mcp_tool_id,
                "builtin_key": link.builtin_key,
                "custom_tool_id": link.custom_tool_id,
                "function_id": link.function_id,
                "name": name,
                "server_id": "built-in" if builtin else (server.id if server else None),
                "server_name": None if builtin else (server.name if server else None),
                "hitl": link.hitl,
                "terminal": link.terminal,
                "available": available,
                "customer_params": link.customer_params or {},
                "parameters": parameters(link, tool),
                "read_only": tool is not None and tool.read_only,
            }
        )
    return tools
