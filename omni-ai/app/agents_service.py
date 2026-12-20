"""Agent and skill rules shared by the API and the runtime (Phase 7 S2).

Every lookup is scoped to one workspace. A sub-agent edge that would close a cycle is
refused, so delegation always ends (the runtime also caps the depth).
"""

from collections.abc import Iterable
from dataclasses import dataclass
from typing import Any

from fastapi import HTTPException, status
from sqlalchemy import delete, func, select
from sqlalchemy.orm import Session

from app.models import (
    Agent,
    AgentSkill,
    AgentSource,
    AgentTeam,
    AgentTool,
    CustomTool,
    KbChunk,
    KbRow,
    KbSource,
    McpConnection,
    McpTool,
    Skill,
)
from app.tools.builtins import BUILTINS


def get_agent(db: Session, account_id: int, agent_id: int) -> Agent:
    agent = db.scalar(select(Agent).where(Agent.account_id == account_id, Agent.id == agent_id))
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
    found = set(
        db.scalars(select(model.id).where(model.account_id == account_id, model.id.in_(ids)))
    )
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
    db.execute(delete(AgentSkill).where(AgentSkill.agent_id == agent_id))
    db.add_all(AgentSkill(agent_id=agent_id, skill_id=i) for i in sorted(wanted))


def _lock_team_changes(db: Session, account_id: int) -> None:
    """Serialises team edits per workspace so two edits cannot close a cycle together."""
    if db.get_bind().dialect.name == "postgresql":
        db.execute(select(func.pg_advisory_xact_lock(7_000_000 + account_id)))


def set_sub_agents(db: Session, account_id: int, agent_id: int, ids: Iterable[int]) -> None:
    wanted = set(ids)
    _lock_team_changes(db, account_id)
    if agent_id in wanted:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_ENTITY, "An agent cannot be its own sub-agent"
        )
    _require_owned(db, Agent, account_id, wanted)
    for child in sorted(wanted):
        if _reaches(db, child, agent_id):
            raise HTTPException(
                status.HTTP_422_UNPROCESSABLE_ENTITY,
                f"Sub-agent {child} already delegates back to this agent",
            )
    db.execute(delete(AgentTeam).where(AgentTeam.parent_agent_id == agent_id))
    db.add_all(AgentTeam(parent_agent_id=agent_id, child_agent_id=c) for c in sorted(wanted))


def _reaches(db: Session, start: int, target: int) -> bool:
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
    """Edges and tool links go with the agent (also where the database does not enforce
    the cascade)."""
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
    if wanted:
        found = set(
            db.scalars(
                select(KbSource.id).where(
                    KbSource.account_id == account_id, KbSource.id.in_(wanted)
                )
            )
        )
        missing = sorted(wanted - found)
        if missing:
            raise HTTPException(
                status.HTTP_422_UNPROCESSABLE_ENTITY, f"Unknown source ids: {missing}"
            )
    db.execute(delete(AgentSource).where(AgentSource.agent_id == agent_id))
    db.add_all(AgentSource(agent_id=agent_id, kb_source_id=i) for i in sorted(wanted))


def delete_source(db: Session, source: KbSource) -> None:
    db.execute(delete(AgentSource).where(AgentSource.kb_source_id == source.id))
    db.execute(delete(KbRow).where(KbRow.kb_source_id == source.id))
    db.execute(delete(KbChunk).where(KbChunk.kb_source_id == source.id))
    db.delete(source)


@dataclass(frozen=True)
class ToolChoice:
    """One tool picked on the agent form."""

    kind: str  # mcp | builtin | custom
    mcp_tool_id: int | None = None
    builtin_key: str | None = None
    hitl: bool = False
    terminal: bool = False
    custom_tool_id: int | None = None


def _unprocessable(message: str) -> HTTPException:
    return HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, message)


def set_tools(db: Session, account_id: int, agent_id: int, choices: Iterable[ToolChoice]) -> None:
    """Replaces the agent's tools. MCP and custom tools must belong to the workspace;
    unavailable MCP tools are kept (the runtime skips them). HITL turns Terminal on."""
    rows: list[AgentTool] = []
    seen: set[tuple[str, object]] = set()
    for choice in choices:
        if choice.kind == "mcp":
            if (
                choice.mcp_tool_id is None
                or choice.builtin_key is not None
                or choice.custom_tool_id is not None
            ):
                raise _unprocessable("An MCP tool needs mcp_tool_id")
            identity: tuple[str, object] = ("mcp", choice.mcp_tool_id)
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
                hitl=choice.hitl,
                terminal=choice.terminal or choice.hitl,
            )
        )
    wanted = {r.mcp_tool_id for r in rows if r.mcp_tool_id is not None}
    if wanted:
        found = set(
            db.scalars(
                select(McpTool.id).where(McpTool.account_id == account_id, McpTool.id.in_(wanted))
            )
        )
        missing = sorted(wanted - found)
        if missing:
            raise _unprocessable(f"Unknown MCP tool ids: {missing}")
    custom = {r.custom_tool_id for r in rows if r.custom_tool_id is not None}
    if custom:
        owned = set(
            db.scalars(
                select(CustomTool.id).where(
                    CustomTool.account_id == account_id, CustomTool.id.in_(custom)
                )
            )
        )
        missing = sorted(custom - owned)
        if missing:
            raise _unprocessable(f"Unknown custom tool ids: {missing}")
    db.execute(delete(AgentTool).where(AgentTool.agent_id == agent_id))
    db.flush()
    db.add_all(rows)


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
        if link.tool_kind == "custom":
            name: str | None = custom.name if custom else None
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
                "name": name,
                "server_id": "built-in" if builtin else (server.id if server else None),
                "server_name": None if builtin else (server.name if server else None),
                "hitl": link.hitl,
                "terminal": link.terminal,
                "available": available,
            }
        )
    return tools
