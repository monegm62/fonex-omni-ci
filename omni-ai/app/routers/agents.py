"""Agents and Skills API (Phase 7 S2). Supervisors read; admins change.

Bodies follow the reference: an agent has a name (1–255), a description, a Soul (the
prompt, required), active and attachment-aware flags, skills, sub-agents (its team) and tools
(MCP, built-in or custom, each with its HITL and Terminal flags; S4, S5).

Turning an AI Agent on is gated by its eval set (S7 review, wayfinder #25, ``app.evals.gate``):
``PUT`` with ``is_active: true`` on an agent that is off keeps the other changes and answers
409 ``{detail: {reason_code, message, eval_run_id, failed_cases}}`` while the eval set has not
passed for the current configuration (it is queued automatically); ``acknowledge_quality_failures``
accepts quality-only failures. ``POST`` creates the agent off; ``activation`` says why.
"""

from datetime import UTC, datetime
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from pydantic import BaseModel, Field
from sqlalchemy import UnaryExpression, func, select
from sqlalchemy.orm import Session

from app import agents_service as svc
from app.db import get_session
from app.evals import gate
from app.models import Agent, Skill
from app.routers import evals as evals_router
from app.workspace import WorkspaceActor, require_workspace_role

router = APIRouter(prefix="/v1", tags=["agents"])
Reader = Annotated[WorkspaceActor, Depends(require_workspace_role("supervisor"))]
Admin = Annotated[WorkspaceActor, Depends(require_workspace_role("admin"))]
DbSession = Annotated[Session, Depends(get_session)]
SORTS: dict[str, UnaryExpression[Any]] = {
    "name": Agent.name.asc(),
    "-name": Agent.name.desc(),
    "updated_at": Agent.updated_at.asc(),
    "-updated_at": Agent.updated_at.desc(),
}


class AgentToolIn(BaseModel):
    kind: Literal["mcp", "builtin", "custom"]
    mcp_tool_id: int | None = None
    builtin_key: str | None = Field(default=None, max_length=40)
    custom_tool_id: int | None = None
    hitl: bool = False
    terminal: bool = False

    def choice(self) -> svc.ToolChoice:
        return svc.ToolChoice(
            self.kind,
            self.mcp_tool_id,
            self.builtin_key,
            self.hitl,
            self.terminal,
            self.custom_tool_id,
        )


class AgentBody(BaseModel):
    name: str = Field(min_length=1, max_length=255)
    description: str = Field(default="", max_length=1000)
    soul: str = Field(min_length=1, max_length=20_000)
    is_active: bool = True
    is_attachment_aware: bool = False
    skill_ids: list[int] = Field(default_factory=list, max_length=100)
    sub_agent_ids: list[int] = Field(default_factory=list, max_length=50)
    source_ids: list[int] = Field(default_factory=list, max_length=50)
    tools: list[AgentToolIn] = Field(default_factory=list, max_length=100)


class AgentPatch(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=255)
    description: str | None = Field(default=None, max_length=1000)
    soul: str | None = Field(default=None, min_length=1, max_length=20_000)
    is_active: bool | None = None
    is_attachment_aware: bool | None = None
    skill_ids: list[int] | None = Field(default=None, max_length=100)
    sub_agent_ids: list[int] | None = Field(default=None, max_length=50)
    source_ids: list[int] | None = Field(default=None, max_length=50)
    tools: list[AgentToolIn] | None = Field(default=None, max_length=100)
    # Turning the AI Agent on with only quality eval failures (wayfinder #25).
    acknowledge_quality_failures: bool = False


class SkillBody(BaseModel):
    name: str = Field(min_length=1, max_length=255)
    description: str = Field(default="", max_length=1000)
    instructions: str = Field(min_length=1, max_length=20_000)


def _agent_out(
    db: Session,
    agent: Agent,
    links: tuple[list[int], list[int], list[int]] | None = None,
    tools: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    skills, team, sources = links or (
        svc.skill_ids(db, agent.id),
        svc.sub_agent_ids(db, agent.id),
        svc.source_ids(db, agent.id),
    )
    if tools is None:
        tools = svc.tools_by_agent(db, [agent.id])[agent.id]
    return {
        "id": agent.id,
        "name": agent.name,
        "description": agent.description,
        "soul": agent.soul,
        "is_active": agent.is_active,
        "is_attachment_aware": agent.is_attachment_aware,
        "skill_ids": skills,
        "sub_agent_ids": team,
        "source_ids": sources,
        "tools": tools,
        "updated_at": agent.updated_at.isoformat() if agent.updated_at else None,
    }


def _skill_out(skill: Skill) -> dict[str, Any]:
    return {
        "id": skill.id,
        "name": skill.name,
        "description": skill.description,
        "instructions": skill.instructions,
        "updated_at": skill.updated_at.isoformat() if skill.updated_at else None,
    }


@router.get("/agents")
def list_agents(
    actor: Reader,
    db: DbSession,
    q: Annotated[str, Query(max_length=100)] = "",
    sort: Annotated[str, Query(pattern="^-?(name|updated_at)$")] = "name",
) -> dict[str, Any]:
    query = select(Agent).where(Agent.account_id == actor.account_id)
    if q.strip():
        query = query.where(func.lower(Agent.name).contains(q.strip().lower()))
    agents = db.scalars(query.order_by(SORTS[sort], Agent.id)).all()
    ids = [a.id for a in agents]
    skills, team, sources = svc.links_by_agent(db, ids)
    tools = svc.tools_by_agent(db, ids)
    return {
        "items": [
            _agent_out(db, a, (skills[a.id], team[a.id], sources[a.id]), tools[a.id])
            for a in agents
        ]
    }


@router.get("/agents/{agent_id}")
def show_agent(agent_id: int, actor: Reader, db: DbSession) -> dict[str, Any]:
    return _agent_out(db, svc.get_agent(db, actor.account_id, agent_id))


@router.get("/agents/{agent_id}/team")
def agent_team(agent_id: int, actor: Reader, db: DbSession) -> dict[str, Any]:
    return svc.team_graph(db, actor.account_id, svc.get_agent(db, actor.account_id, agent_id))


@router.post("/agents", status_code=status.HTTP_201_CREATED)
def create_agent(body: AgentBody, actor: Admin, db: DbSession) -> dict[str, Any]:
    agent = Agent(
        account_id=actor.account_id,
        name=body.name.strip(),
        description=body.description.strip(),
        soul=body.soul,
        # Turning on is gated by the eval set (wayfinder #25): a new AI Agent has none yet, so
        # it is created off and ``activation`` says why.
        is_active=False,
        is_attachment_aware=body.is_attachment_aware,
        created_by=actor.user_id,
    )
    db.add(agent)
    db.flush()
    svc.set_skills(db, actor.account_id, agent.id, body.skill_ids)
    svc.set_sub_agents(db, actor.account_id, agent.id, body.sub_agent_ids)
    svc.set_sources(db, actor.account_id, agent.id, body.source_ids)
    svc.set_tools(db, actor.account_id, agent.id, [t.choice() for t in body.tools])
    activation = None
    if body.is_active:
        decision = gate.check(db, agent, user_id=actor.user_id, acknowledge=False, enqueue=None)
        agent.is_active = decision.allowed
        activation = None if decision.allowed else decision.detail()
    db.commit()
    out = _agent_out(db, agent)
    return {**out, "activation": activation} if activation is not None else out


@router.put("/agents/{agent_id}")
def update_agent(agent_id: int, body: AgentPatch, actor: Admin, db: DbSession) -> dict[str, Any]:
    agent = svc.get_agent(db, actor.account_id, agent_id)
    enabling = body.is_active is True and not agent.is_active
    for name in ("name", "description", "soul", "is_active", "is_attachment_aware"):
        value = getattr(body, name)
        if value is not None and not (name == "is_active" and enabling):
            setattr(agent, name, value.strip() if name in ("name", "description") else value)
    if body.skill_ids is not None:
        svc.set_skills(db, actor.account_id, agent.id, body.skill_ids)
    if body.sub_agent_ids is not None:
        svc.set_sub_agents(db, actor.account_id, agent.id, body.sub_agent_ids)
    if body.source_ids is not None:
        svc.set_sources(db, actor.account_id, agent.id, body.source_ids)
    if body.tools is not None:
        svc.set_tools(db, actor.account_id, agent.id, [t.choice() for t in body.tools])
    links = (body.skill_ids, body.sub_agent_ids, body.source_ids, body.tools)
    if any(v is not None for v in links):
        agent.updated_at = datetime.now(UTC)
    if enabling:
        db.flush()
        decision = gate.check(
            db,
            agent,
            user_id=actor.user_id,
            acknowledge=body.acknowledge_quality_failures,
            enqueue=lambda run_id: evals_router.enqueue_eval_run(run_id),
        )
        if not decision.allowed:
            db.commit()  # the other changes are kept; the AI Agent stays off
            raise HTTPException(status.HTTP_409_CONFLICT, decision.detail())
        agent.is_active = True
    db.commit()
    return _agent_out(db, agent)


@router.delete("/agents/{agent_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_agent(agent_id: int, actor: Admin, db: DbSession) -> Response:
    svc.delete_agent(db, svc.get_agent(db, actor.account_id, agent_id))
    db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get("/skills")
def list_skills(
    actor: Reader, db: DbSession, q: Annotated[str, Query(max_length=100)] = ""
) -> dict[str, Any]:
    query = select(Skill).where(Skill.account_id == actor.account_id)
    if q.strip():
        query = query.where(func.lower(Skill.name).contains(q.strip().lower()))
    return {"items": [_skill_out(s) for s in db.scalars(query.order_by(Skill.name, Skill.id))]}


@router.get("/skills/{skill_id}")
def show_skill(skill_id: int, actor: Reader, db: DbSession) -> dict[str, Any]:
    return _skill_out(svc.get_skill(db, actor.account_id, skill_id))


@router.post("/skills", status_code=status.HTTP_201_CREATED)
def create_skill(body: SkillBody, actor: Admin, db: DbSession) -> dict[str, Any]:
    skill = Skill(
        account_id=actor.account_id,
        name=body.name.strip(),
        description=body.description.strip(),
        instructions=body.instructions,
    )
    db.add(skill)
    db.commit()
    return _skill_out(skill)


@router.put("/skills/{skill_id}")
def update_skill(skill_id: int, body: SkillBody, actor: Admin, db: DbSession) -> dict[str, Any]:
    skill = svc.get_skill(db, actor.account_id, skill_id)
    skill.name, skill.description = body.name.strip(), body.description.strip()
    skill.instructions = body.instructions
    db.commit()
    return _skill_out(skill)


@router.delete("/skills/{skill_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_skill(skill_id: int, actor: Admin, db: DbSession) -> Response:
    svc.delete_skill(db, svc.get_skill(db, actor.account_id, skill_id))
    db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)
