"""Agents and Skills API (Phase 7 S2). Supervisors read; admins change.

Bodies follow the reference: an agent has a name (1–255), a description, a Soul (the
prompt, required), active and attachment-aware flags, skills, sub-agents (its team) and tools
(MCP, built-in or custom, each with its HITL and Terminal flags; S4, S5).

Turning an AI Agent on is gated by its eval set (S7 review, wayfinder #25, ``app.evals.gate``):
``PUT`` with ``is_active: true`` on an agent that is off keeps the other changes and answers
409 ``{detail: {reason_code, message, eval_run_id, failed_cases}}`` while the eval set has not
passed for the current configuration (it is queued automatically); ``acknowledge_quality_failures``
accepts quality-only failures. ``POST`` creates the agent off; ``activation`` says why.

Versioned AI Agents (owner decision 2026-12-19, ``app.agent_versions``): the configuration
fields of ``PUT`` (Soul, attachment awareness, skills, sub-agents, sources, tools) go to the
draft, whose eval set is queued at once (``publish`` in the answer says what the gate said);
name and description save directly; ``is_active: false`` is immediate. ``revision`` (optional)
is the ``revision`` the client read: a stale one -> 409 ``draft_conflict``. An agent's answer
shows the draft's configuration when there is one, with ``revision``, ``published_version``
and ``draft``. Versions: ``GET /agents/{id}/versions``, ``GET /agents/{id}/draft/diff``,
``POST /agents/{id}/draft/publish``, ``DELETE /agents/{id}/draft``, ``POST /agents/{id}/rollback``,
``GET /agents/{id}/notices``; every agent's: ``GET /agents/notices``. The list (``GET
/agents``) carries ``revision`` only, not ``published_version`` or ``draft``.
"""

import logging
from datetime import UTC, datetime
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from pydantic import BaseModel, Field
from sqlalchemy import UnaryExpression, func, select, update
from sqlalchemy.orm import Session

from app import agent_versions as versions
from app import agents_service as svc
from app import audit
from app.db import get_session
from app.evals import gate
from app.models import Agent, AgentNotice, AgentVersion, Skill
from app.routers import evals as evals_router
from app.runtime.provider import settings_row
from app.workspace import WorkspaceActor, require_workspace_role

logger = logging.getLogger(__name__)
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
    kind: Literal["mcp", "builtin", "custom", "function"]
    mcp_tool_id: int | None = None
    builtin_key: str | None = Field(default=None, max_length=40)
    custom_tool_id: int | None = None
    function_id: int | None = None
    hitl: bool | None = None  # not sent: see ``agents_service.with_approval``
    terminal: bool = False
    # Parameter -> whose value fills it; not sent: as it is.
    customer_params: dict[str, Literal["phone", "email", "identifier"]] | None = Field(
        default=None, max_length=20
    )

    def choice(self) -> svc.ToolChoice:
        return svc.ToolChoice(
            self.kind,
            self.mcp_tool_id,
            self.builtin_key,
            self.hitl,
            self.terminal,
            self.custom_tool_id,
            self.function_id,
            dict(self.customer_params) if self.customer_params is not None else None,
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
    # The ``revision`` the client read; a configuration change on a stale one -> 409.
    revision: int | None = Field(default=None, ge=0)


class PublishBody(BaseModel):
    acknowledge_quality_failures: bool = False
    revision: int | None = Field(default=None, ge=0)


class RollbackBody(BaseModel):
    version_id: int | None = None  # default: the published version before the current one
    revision: int | None = Field(default=None, ge=0)


class SkillBody(BaseModel):
    name: str = Field(min_length=1, max_length=255)
    description: str = Field(default="", max_length=1000)
    instructions: str = Field(min_length=1, max_length=20_000)


def _agent_out(
    db: Session,
    agent: Agent,
    links: tuple[list[int], list[int], list[int]] | None = None,
    tools: list[dict[str, Any]] | None = None,
    draft: Agent | None = None,
    *,
    with_state: bool = True,  # off for the list: the draft's state takes a dozen queries
) -> dict[str, Any]:
    """An agent as the Admin edits it: with a draft, the configuration is the draft's."""
    if links is None:
        draft = versions.draft_of(db, agent)
    config = draft or agent
    skills, team, sources = links or (
        svc.skill_ids(db, config.id),
        svc.sub_agent_ids(db, config.id),
        svc.source_ids(db, config.id),
    )
    if tools is None:
        tools = svc.tools_by_agent(db, [config.id])[config.id]
    return {
        "id": agent.id,
        "name": agent.name,
        "description": agent.description,
        "soul": config.soul,
        "is_active": agent.is_active,
        "is_attachment_aware": config.is_attachment_aware,
        "skill_ids": skills,
        "sub_agent_ids": team,
        "source_ids": sources,
        "tools": tools,
        "updated_at": agent.updated_at.isoformat() if agent.updated_at else None,
        **(versions.state(db, agent) if with_state else {"revision": agent.config_revision}),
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
    query = select(Agent).where(Agent.account_id == actor.account_id, Agent.draft_of_id.is_(None))
    if q.strip():
        query = query.where(func.lower(Agent.name).contains(q.strip().lower()))
    agents = db.scalars(query.order_by(SORTS[sort], Agent.id)).all()
    drafts = versions.drafts_by_agent(db, [a.id for a in agents])
    shown = {a.id: drafts.get(a.id, a).id for a in agents}  # the configuration row
    skills, team, sources = svc.links_by_agent(db, list(shown.values()))
    tools = svc.tools_by_agent(db, list(shown.values()))
    return {
        "items": [
            _agent_out(
                db,
                a,
                (skills[shown[a.id]], team[shown[a.id]], sources[shown[a.id]]),
                tools[shown[a.id]],
                drafts.get(a.id),
                with_state=False,
            )
            for a in agents
        ]
    }


@router.get("/agents/notices")  # before "/agents/{agent_id}"
def workspace_notices(actor: Reader, db: DbSession) -> dict[str, Any]:
    rows = db.scalars(
        select(AgentNotice)
        .where(AgentNotice.account_id == actor.account_id)
        .order_by(AgentNotice.created_at.desc(), AgentNotice.id.desc())
        .limit(50)
    ).all()
    return {"items": [versions.notice_out(n) for n in rows]}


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
    model = settings_row(db, actor.account_id)
    if model is not None:
        agent.chat_provider, agent.chat_model = model.chat_provider, model.chat_model
    db.flush()
    versions.create_first_version(db, agent, actor.user_id)
    activation = None
    if body.is_active:
        decision = gate.check(db, agent, user_id=actor.user_id, acknowledge=False, enqueue=None)
        agent.is_active = decision.allowed
        activation = None if decision.allowed else decision.detail()
    db.commit()
    audit.record(actor, "ai.agent.created", agent.id, name=agent.name)
    out = _agent_out(db, agent)
    return {**out, "activation": activation} if activation is not None else out


# The model is set in the LLM settings, not on the agent.
CONFIG_FIELDS = tuple(k for k in versions.CONFIG_KEYS if k != "model")


def _proposed(db: Session, row: Agent, body: AgentPatch) -> versions.Config:
    config = versions.config_of(db, row)
    for name in CONFIG_FIELDS:
        value = getattr(body, name)
        if value is None:
            continue
        if name == "tools":
            choices = [t.choice() for t in value]
            chosen = svc.with_approval(db, row.account_id, row.id, choices)
            value = [versions.tool_dict(c) for c in chosen]
        elif name.endswith("_ids"):
            value = sorted(set(value))
        config[name] = value
    return config


def _write_draft(db: Session, agent: Agent, body: AgentPatch, user_id: int) -> bool:
    """Writes the configuration fields of ``body`` to the draft. False when they change
    nothing; a draft that ends up equal to the published version is dropped."""
    if all(getattr(body, name) is None for name in CONFIG_FIELDS):
        return False
    agent = versions.lock(db, agent.id)
    versions.check_revision(agent, body.revision)  # also when nothing changes: it is a gate
    if _proposed(db, versions.editable(db, agent), body) == versions.config_of(
        db, versions.editable(db, agent)
    ):
        return False
    versions.bump(db, agent, body.revision)
    row, _version = versions.ensure_draft(db, agent, user_id)
    if body.soul is not None:
        row.soul = body.soul
    if body.is_attachment_aware is not None:
        row.is_attachment_aware = body.is_attachment_aware
    if body.skill_ids is not None:
        svc.set_skills(db, agent.account_id, row.id, body.skill_ids)
    if body.sub_agent_ids is not None:
        svc.set_sub_agents(db, agent.account_id, row.id, body.sub_agent_ids, owner_id=agent.id)
    if body.source_ids is not None:
        svc.set_sources(db, agent.account_id, row.id, body.source_ids)
    if body.tools is not None:
        svc.set_tools(db, agent.account_id, row.id, [t.choice() for t in body.tools])
    db.flush()
    if versions.config_of(db, row) == versions.config_of(db, agent):
        versions.discard(db, agent)  # edited back to what is published: no draft
        return False
    return True


def _audited(db: Session, agent: Agent) -> dict[str, Any]:
    """What the audit log compares to name the changed fields."""
    config = versions.config_of(db, versions.editable(db, agent))
    return {
        "name": agent.name,
        "description": agent.description,
        "is_active": agent.is_active,
        **{k: config[k] for k in CONFIG_FIELDS},
    }


def _record_update(db: Session, actor: WorkspaceActor, agent: Agent, before: Any) -> None:
    if fields := audit.changed(before, _audited(db, agent)):
        audit.record(actor, "ai.agent.updated", agent.id, name=agent.name, fields=fields)


def _record_off(db: Session, agent: Agent, user_id: int) -> None:
    """The stop is committed already: a record that cannot be written never undoes or
    fails it."""
    try:
        gate.record_action(db, agent, user_id, "off")
        db.commit()
    except Exception:
        logger.exception("Could not record that AI Agent %s was turned off", agent.id)
        db.rollback()
        db.refresh(agent)


@router.put("/agents/{agent_id}")
def update_agent(agent_id: int, body: AgentPatch, actor: Admin, db: DbSession) -> dict[str, Any]:
    agent = svc.get_agent(db, actor.account_id, agent_id)
    was_active = agent.is_active
    if body.is_active is False:
        # An emergency stop: written and committed first, whatever else the request holds.
        stopped = db.scalar(
            update(Agent)
            .where(Agent.id == agent.id, Agent.is_active.is_(True))
            .values(is_active=False)
            .returning(Agent.id)
        )
        db.commit()
        db.refresh(agent)
        if stopped is not None:
            _record_off(db, agent, actor.user_id)
    # Read only now: nothing runs ahead of an emergency stop.
    before = {**_audited(db, agent), "is_active": was_active}
    if body.is_active:
        agent = versions.lock(db, agent.id)  # nothing may change between the gate and "on"
    enabling = body.is_active is True and not agent.is_active
    draft_changed = _write_draft(db, agent, body, actor.user_id)
    draft = versions.draft_of(db, agent)
    for name in ("name", "description"):  # cosmetic: saved directly, on the draft too
        value = getattr(body, name)
        if value is not None:
            for row in (agent, draft):
                if row is not None:
                    setattr(row, name, value.strip())
    if draft_changed:
        agent.updated_at = datetime.now(UTC)
    publish = None
    if enabling:
        # A request with the configuration gates what it shows (the draft); ``is_active``
        # alone gates the published version, so a bad draft never blocks turning it back on.
        sent = any(getattr(body, name) is not None for name in CONFIG_FIELDS)
        if sent and draft is not None:
            decision, _published = versions.publish(
                db,
                agent,
                user_id=actor.user_id,
                acknowledge=body.acknowledge_quality_failures,
                enqueue=evals_router.enqueue_eval_run,
                enabling=True,
            )
        else:
            db.flush()
            decision = gate.check(
                db,
                agent,
                user_id=actor.user_id,
                acknowledge=body.acknowledge_quality_failures,
                enqueue=evals_router.enqueue_eval_run,
            )
        if not decision.allowed:
            db.commit()  # the other changes are kept; the AI Agent stays off
            _record_update(db, actor, agent, before)
            raise HTTPException(status.HTTP_409_CONFLICT, decision.detail())
        agent.is_active = True
    db.commit()
    # A draft left untested while the agent was off is tested once it is turned on.
    untested = draft_changed and not enabling or enabling and not draft_changed
    if untested and versions.draft_of(db, agent) is not None:
        # The draft's eval set runs now; a configuration that already passed is published.
        decision, _published = versions.publish(
            db,
            agent,
            user_id=actor.user_id,
            acknowledge=False,
            enqueue=evals_router.enqueue_eval_run,
        )
        db.commit()
        publish = None if decision.allowed else decision.detail()
    _record_update(db, actor, agent, before)
    return {**_agent_out(db, agent), "publish": publish}


@router.get("/agents/{agent_id}/versions")
def list_versions(agent_id: int, actor: Reader, db: DbSession) -> dict[str, Any]:
    agent = svc.get_agent(db, actor.account_id, agent_id)
    rows = db.scalars(
        select(AgentVersion)
        .where(AgentVersion.agent_id == agent.id)
        .order_by(AgentVersion.number.desc())
    ).all()
    return {
        **versions.state(db, agent),
        "items": [versions.version_out(v, agent.published_version_id) for v in rows],
    }


@router.get("/agents/{agent_id}/draft/diff")
def draft_diff(agent_id: int, actor: Reader, db: DbSession) -> dict[str, Any]:
    return versions.diff(db, svc.get_agent(db, actor.account_id, agent_id))


@router.post("/agents/{agent_id}/draft/publish")
def publish_draft(agent_id: int, body: PublishBody, actor: Admin, db: DbSession) -> dict[str, Any]:
    agent = svc.get_agent(db, actor.account_id, agent_id)
    decision, published = versions.publish(
        db,
        agent,
        user_id=actor.user_id,
        acknowledge=body.acknowledge_quality_failures,
        enqueue=evals_router.enqueue_eval_run,
        revision=body.revision,
    )
    db.commit()
    if published is None:
        raise HTTPException(status.HTTP_409_CONFLICT, decision.detail())
    return {
        **_agent_out(db, agent),
        "version": versions.version_out(published, agent.published_version_id),
    }


@router.delete("/agents/{agent_id}/draft", status_code=status.HTTP_204_NO_CONTENT)
def discard_draft(
    agent_id: int,
    actor: Admin,
    db: DbSession,
    revision: Annotated[int | None, Query(ge=0)] = None,
) -> Response:
    agent = svc.get_agent(db, actor.account_id, agent_id)
    agent = versions.lock(db, agent.id)
    if versions.draft_version(db, agent) is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "This AI Agent has no draft")
    versions.bump(db, agent, revision)
    versions.discard(db, agent)
    gate.record_action(db, agent, actor.user_id, "discarded")
    db.commit()
    audit.record(actor, "ai.agent.draft_discarded", agent.id, name=agent.name)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post("/agents/{agent_id}/rollback")
def rollback_agent(
    agent_id: int, body: RollbackBody, actor: Admin, db: DbSession
) -> dict[str, Any]:
    agent = versions.lock(db, svc.get_agent(db, actor.account_id, agent_id).id)
    versions.bump(db, agent, body.revision)
    target, dropped = versions.rollback(db, agent, body.version_id, actor.user_id)
    db.commit()
    audit.record(actor, "ai.agent.restored", agent.id, name=agent.name)
    return {
        **_agent_out(db, agent),
        "version": versions.version_out(target, agent.published_version_id),
        "dropped": dropped,
    }


@router.get("/agents/{agent_id}/notices")
def agent_notices(agent_id: int, actor: Reader, db: DbSession) -> dict[str, Any]:
    agent = svc.get_agent(db, actor.account_id, agent_id)
    rows = db.scalars(
        select(AgentNotice)
        .where(AgentNotice.agent_id == agent.id)
        .order_by(AgentNotice.id.desc())
        .limit(50)
    ).all()
    return {"items": [versions.notice_out(n) for n in rows]}


@router.delete("/agents/{agent_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_agent(agent_id: int, actor: Admin, db: DbSession) -> Response:
    agent = svc.get_agent(db, actor.account_id, agent_id)
    name = agent.name
    svc.delete_agent(db, versions.lock(db, agent.id))  # the same lock order as a publish
    db.commit()
    audit.record(actor, "ai.agent.deleted", agent_id, name=name)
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
    audit.record(actor, "ai.skill.created", skill.id, name=skill.name)
    return _skill_out(skill)


@router.put("/skills/{skill_id}")
def update_skill(skill_id: int, body: SkillBody, actor: Admin, db: DbSession) -> dict[str, Any]:
    skill = svc.get_skill(db, actor.account_id, skill_id)
    before = _skill_out(skill)
    skill.name, skill.description = body.name.strip(), body.description.strip()
    skill.instructions = body.instructions
    db.commit()
    out = _skill_out(skill)
    fields = [f for f in audit.changed(before, out) if f != "updated_at"]
    if fields:
        audit.record(actor, "ai.skill.updated", skill.id, name=skill.name, fields=fields)
    versions.shared_changed(
        db,
        actor.account_id,
        "skill",
        [skill_id],
        actor.user_id,
        evals_router.enqueue_eval_run,
    )
    return out


@router.delete("/skills/{skill_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_skill(skill_id: int, actor: Admin, db: DbSession) -> Response:
    skill = svc.get_skill(db, actor.account_id, skill_id)
    name = skill.name
    svc.delete_skill(db, skill)
    db.commit()
    audit.record(actor, "ai.skill.deleted", skill_id, name=name)
    return Response(status_code=status.HTTP_204_NO_CONTENT)
