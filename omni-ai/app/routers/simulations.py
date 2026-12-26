"""Simulations of an AI Agent (``app.evals.simulations``). Supervisors read; admins change and run.

- ``GET  /v1/agents/{id}/simulations`` -> ``{items}``; ``POST`` (201), ``PUT /{scenario_id}``,
  ``DELETE /{scenario_id}`` (204). A scenario: ``{name, language: ar | en, persona, goal, facts,
  success_rules: [text], max_turns}``.
- ``POST /v1/agents/{id}/simulations/import-pack`` ``{language: ar | en}`` -> ``{imported,
  skipped}``: six ready store scenarios.
- ``POST /v1/agents/{id}/simulations/runs`` ``{version: draft | published, scenario_ids?}`` ->
  202 ``{run_ids}``; ``GET /runs?before_id=&limit=``, ``GET /runs/{run_id}`` (with the
  transcript), ``POST /runs/{run_id}/cancel``.
"""

from datetime import UTC, datetime
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import func, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app import error_codes
from app.db import get_session
from app.evals import simulations
from app.models import Agent, SimRun, SimScenario
from app.runtime.provider import settings_row
from app.workspace import WorkspaceActor, require_workspace_role

router = APIRouter(prefix="/v1/agents/{agent_id}/simulations", tags=["simulations"])
Reader = Annotated[WorkspaceActor, Depends(require_workspace_role("supervisor"))]
Admin = Annotated[WorkspaceActor, Depends(require_workspace_role("admin"))]
DbSession = Annotated[Session, Depends(get_session)]
Rule = Annotated[str, Field(min_length=1, max_length=500)]


class ScenarioBody(BaseModel):
    name: str = Field(min_length=1, max_length=255)
    language: Literal["ar", "en"]
    persona: str = Field(min_length=1, max_length=500)
    goal: str = Field(min_length=1, max_length=1000)
    facts: str = Field(default="", max_length=2000)
    success_rules: list[Rule] = Field(min_length=1, max_length=8)
    max_turns: int = Field(default=6, ge=1, le=simulations.MAX_TURNS)

    @field_validator("success_rules")
    @classmethod
    def _rules(cls, value: list[str]) -> list[str]:
        if any(not r.strip() for r in value):
            raise ValueError("A success rule cannot be blank")
        return value


class PackBody(BaseModel):
    language: Literal["ar", "en"]


class RunBody(BaseModel):
    version: Literal["draft", "published"] = "draft"
    scenario_ids: list[int] | None = Field(default=None, max_length=simulations.MAX_SCENARIOS)


def enqueue_sim_run(run_id: int) -> None:
    from app.evals.tasks import sim_run

    sim_run.delay(run_id)


def _agent(db: Session, actor: WorkspaceActor, agent_id: int) -> Agent:
    agent = db.get(Agent, agent_id)
    if agent is None or agent.account_id != actor.account_id or agent.draft_of_id is not None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "AI Agent not found")
    return agent


def _scenario(db: Session, agent: Agent, scenario_id: int) -> SimScenario:
    row = db.get(SimScenario, scenario_id)
    if row is None or row.agent_id != agent.id or row.account_id != agent.account_id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Scenario not found")
    return row


def _scenarios(db: Session, agent: Agent) -> list[SimScenario]:
    return list(
        db.scalars(
            select(SimScenario)
            .where(SimScenario.account_id == agent.account_id, SimScenario.agent_id == agent.id)
            .order_by(SimScenario.id)
        )
    )


def _scenario_out(row: SimScenario) -> dict[str, Any]:
    return {"id": row.id, **simulations.snapshot(row)}


def _run_out(run: SimRun, *, detail: bool = False) -> dict[str, Any]:
    out: dict[str, Any] = {
        "id": run.id,
        "scenario_id": run.scenario_id,
        "scenario": run.scenario,
        "version": run.version,
        "status": run.status,
        "passed": run.passed,
        "tokens": run.tokens,
        "cost_microcents": run.cost_microcents,
        **error_codes.field("error", run.error),
        "created_at": run.created_at.isoformat() if run.created_at else None,
        "finished_at": run.finished_at.isoformat() if run.finished_at else None,
    }
    if detail:
        out["transcript"] = run.transcript or []
        out["results"] = run.results or []
    return out


def _run(db: Session, agent: Agent, run_id: int) -> SimRun:
    run = db.get(SimRun, run_id)
    if run is None or run.agent_id != agent.id or run.account_id != agent.account_id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Run not found")
    return run


def _save(db: Session) -> None:
    try:
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(status.HTTP_409_CONFLICT, "A scenario with this name exists") from exc


@router.get("")
def list_scenarios(agent_id: int, actor: Reader, db: DbSession) -> dict[str, Any]:
    return {"items": [_scenario_out(s) for s in _scenarios(db, _agent(db, actor, agent_id))]}


def _room(db: Session, agent: Agent, adding: int) -> None:
    if len(_scenarios(db, agent)) + adding > simulations.MAX_SCENARIOS:
        raise HTTPException(
            status.HTTP_409_CONFLICT, f"At most {simulations.MAX_SCENARIOS} scenarios"
        )


@router.post("", status_code=201)
def create_scenario(
    agent_id: int, body: ScenarioBody, actor: Admin, db: DbSession
) -> dict[str, Any]:
    agent = _agent(db, actor, agent_id)
    _room(db, agent, 1)
    row = SimScenario(account_id=actor.account_id, agent_id=agent.id, **body.model_dump())
    db.add(row)
    _save(db)
    return _scenario_out(row)


@router.put("/{scenario_id}")
def update_scenario(
    agent_id: int, scenario_id: int, body: ScenarioBody, actor: Admin, db: DbSession
) -> dict[str, Any]:
    row = _scenario(db, _agent(db, actor, agent_id), scenario_id)
    for key, value in body.model_dump().items():
        setattr(row, key, value)
    _save(db)
    return _scenario_out(row)


@router.delete("/{scenario_id}", status_code=204)
def delete_scenario(agent_id: int, scenario_id: int, actor: Admin, db: DbSession) -> Response:
    row = _scenario(db, _agent(db, actor, agent_id), scenario_id)
    # The runs stay, with their own copy of the scenario.
    db.execute(update(SimRun).where(SimRun.scenario_id == row.id).values(scenario_id=None))
    db.delete(row)
    db.commit()
    return Response(status_code=204)


@router.post("/import-pack")
def import_pack(agent_id: int, body: PackBody, actor: Admin, db: DbSession) -> dict[str, int]:
    agent = _agent(db, actor, agent_id)
    taken = {s.name for s in _scenarios(db, agent)}
    new = [s for s in simulations.store_pack(body.language) if s["name"] not in taken]
    _room(db, agent, len(new))
    for values in new:
        db.add(SimScenario(account_id=actor.account_id, agent_id=agent.id, **values))
    _save(db)
    return {"imported": len(new), "skipped": len(simulations.store_pack(body.language)) - len(new)}


@router.post("/runs", status_code=202)
def start_runs(agent_id: int, body: RunBody, actor: Admin, db: DbSession) -> dict[str, list[int]]:
    agent = _agent(db, actor, agent_id)
    scenarios = _scenarios(db, agent)
    if body.scenario_ids is not None:
        scenarios = [s for s in scenarios if s.id in set(body.scenario_ids)]
    if not scenarios:
        raise HTTPException(422, "Add a scenario first")
    if settings_row(db, actor.account_id) is None:
        raise HTTPException(422, "No AI provider is configured")
    if simulations.open_runs(db, actor.account_id) + len(scenarios) > simulations.MAX_OPEN_RUNS:
        raise HTTPException(
            status.HTTP_409_CONFLICT, "Too many simulations are waiting. Try again shortly."
        )
    runs = [
        SimRun(
            account_id=actor.account_id,
            agent_id=agent.id,
            scenario_id=s.id,
            scenario=simulations.snapshot(s),
            version=body.version,
            created_by=actor.user_id,
        )
        for s in scenarios
    ]
    db.add_all(runs)
    db.commit()
    ids = [r.id for r in runs]
    for run_id in ids:
        enqueue_sim_run(run_id)
    return {"run_ids": ids}


@router.get("/runs")
def list_runs(
    agent_id: int,
    actor: Reader,
    db: DbSession,
    before_id: int | None = Query(default=None, gt=0),
    limit: int = Query(default=20, ge=1, le=100),
) -> dict[str, Any]:
    agent = _agent(db, actor, agent_id)
    query = select(SimRun).where(SimRun.account_id == actor.account_id, SimRun.agent_id == agent.id)
    if before_id is not None:
        query = query.where(SimRun.id < before_id)
    rows = list(db.scalars(query.order_by(SimRun.id.desc()).limit(limit + 1)))
    page = rows[:limit]
    waiting = db.scalar(
        select(func.count())
        .select_from(SimRun)
        .where(
            SimRun.account_id == actor.account_id,
            SimRun.agent_id == agent.id,
            SimRun.status.in_(("queued", "running")),
        )
    )
    return {
        "items": [_run_out(r) for r in page],
        "next_before_id": page[-1].id if len(rows) > limit else None,
        "open": int(waiting or 0),
    }


@router.get("/runs/{run_id}")
def get_run(agent_id: int, run_id: int, actor: Reader, db: DbSession) -> dict[str, Any]:
    return _run_out(_run(db, _agent(db, actor, agent_id), run_id), detail=True)


@router.post("/runs/{run_id}/cancel")
def cancel_run(agent_id: int, run_id: int, actor: Admin, db: DbSession) -> dict[str, Any]:
    run = _run(db, _agent(db, actor, agent_id), run_id)
    done = db.execute(
        update(SimRun)
        .where(SimRun.id == run.id, SimRun.status.in_(("queued", "running")))
        .values(status="cancelled", finished_at=datetime.now(UTC))
    )
    db.commit()
    if done.rowcount != 1:  # type: ignore[attr-defined]
        raise HTTPException(status.HTTP_409_CONFLICT, "This run has already finished")
    db.refresh(run)
    return _run_out(run, detail=True)
