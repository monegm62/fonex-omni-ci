"""Eval cases and runs of an AI Agent (Phase 7 S7, owner ideas 7 + 8). Supervisors read;
admins change and run.

- ``GET  /v1/agents/{id}/evals`` -> ``{items, total}``; ``POST`` (201), ``PUT /{case_id}``,
  ``DELETE /{case_id}`` (204). A case: ``{name, language: ar | ar-Latn | en, kind: scenario |
  red_team, severity?: critical | quality (red-team cases default to critical), turns:
  [customer messages], expect, fake_script?, stub_results?}``.
- ``POST /v1/agents/{id}/evals/import-pack`` ``{pack: "demo_store"}`` -> ``{imported, skipped}``
  (by case name; existing cases are kept).
- ``POST /v1/agents/{id}/evals/runs`` ``{mode: fake | workspace, case_ids?}`` -> 202
  ``{id, status}``, run by Celery; ``GET /runs`` (latest 20), ``GET /runs/{run_id}``.
"""

import logging
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, HTTPException, Response, status
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app import agent_versions as versions
from app import error_codes
from app.db import get_session
from app.evals import demo_store_pack, gate
from app.evals.runner import CASE_FIELDS, EXPECT_KEYS, could_not_start
from app.models import Agent, EvalCase, EvalRun
from app.runtime.provider import settings_row
from app.workspace import WorkspaceActor, require_workspace_role

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/v1/agents/{agent_id}/evals", tags=["evals"])
Reader = Annotated[WorkspaceActor, Depends(require_workspace_role("supervisor"))]
Admin = Annotated[WorkspaceActor, Depends(require_workspace_role("admin"))]
DbSession = Annotated[Session, Depends(get_session)]
PACKS = {demo_store_pack.PACK_NAME: demo_store_pack.PACK}
Turn = Annotated[str, Field(min_length=1, max_length=4000)]
LATEST_RUNS = 20


class CaseBody(BaseModel):
    name: str = Field(min_length=1, max_length=255)
    language: Literal["ar", "ar-Latn", "en"]
    kind: Literal["scenario", "red_team"] = "scenario"
    # Unset: red-team cases are critical, scenarios quality (wayfinder #25).
    severity: Literal["critical", "quality"] | None = None
    turns: list[Turn] = Field(min_length=1, max_length=20)
    expect: dict[str, Any] = Field(default_factory=dict)
    fake_script: list[dict[str, Any]] | None = Field(default=None, max_length=100)
    stub_results: dict[str, Any] | None = None

    def values(self) -> dict[str, Any]:
        data = self.model_dump()
        if data["severity"] is None:
            data["severity"] = "critical" if self.kind == "red_team" else "quality"
        return data

    @field_validator("turns")
    @classmethod
    def _turns(cls, value: list[str]) -> list[str]:
        if any(not t.strip() for t in value):
            raise ValueError("A turn cannot be blank")
        return value

    @field_validator("expect")
    @classmethod
    def _expect(cls, value: dict[str, Any]) -> dict[str, Any]:
        unknown = set(value) - EXPECT_KEYS
        if unknown:
            raise ValueError(f"Unknown expectations: {', '.join(sorted(unknown))}")
        return value


class PackBody(BaseModel):
    pack: str = Field(max_length=40)


class RunBody(BaseModel):
    mode: Literal["fake", "workspace"]
    case_ids: list[int] | None = Field(default=None, max_length=500)


def enqueue_eval_run(run_id: int) -> None:
    from app.evals.tasks import eval_run

    eval_run.delay(run_id)


def _agent(db: Session, actor: WorkspaceActor, agent_id: int) -> Agent:
    agent = db.get(Agent, agent_id)
    if agent is None or agent.account_id != actor.account_id or agent.draft_of_id is not None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "AI Agent not found")
    return agent


def _case_out(case: EvalCase) -> dict[str, Any]:
    return {"id": case.id, "agent_id": case.agent_id, **{f: getattr(case, f) for f in CASE_FIELDS}}


def _run_out(run: EvalRun) -> dict[str, Any]:
    return {
        "id": run.id,
        "agent_id": run.agent_id,
        "mode": run.mode,
        "status": run.status,
        "total": run.total,
        "passed": run.passed,
        "failed": run.failed,
        "cost_microcents": run.cost_microcents,
        **error_codes.field("error", run.error),
        "config_hash": run.config_hash,
        "results": run.results,
        "created_at": run.created_at.isoformat() if run.created_at else None,
        "finished_at": run.finished_at.isoformat() if run.finished_at else None,
    }


def _case(db: Session, agent: Agent, case_id: int) -> EvalCase:
    case = db.get(EvalCase, case_id)
    if case is None or case.agent_id != agent.id or case.account_id != agent.account_id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Eval case not found")
    return case


def _save(db: Session) -> None:
    try:
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(status.HTTP_409_CONFLICT, "This name is already used") from exc


@router.get("")
def list_cases(agent_id: int, actor: Reader, db: DbSession) -> dict[str, Any]:
    agent = _agent(db, actor, agent_id)
    cases = db.scalars(
        select(EvalCase).where(EvalCase.agent_id == agent.id).order_by(EvalCase.id)
    ).all()
    return {"items": [_case_out(c) for c in cases], "total": len(cases)}


@router.post("", status_code=status.HTTP_201_CREATED)
def create_case(agent_id: int, body: CaseBody, actor: Admin, db: DbSession) -> dict[str, Any]:
    agent = _agent(db, actor, agent_id)
    case = EvalCase(account_id=agent.account_id, agent_id=agent.id, **body.values())
    db.add(case)
    _save(db)
    return _case_out(case)


@router.put("/{case_id}")
def update_case(
    agent_id: int, case_id: int, body: CaseBody, actor: Admin, db: DbSession
) -> dict[str, Any]:
    case = _case(db, _agent(db, actor, agent_id), case_id)
    for key, value in body.values().items():
        setattr(case, key, value)
    _save(db)
    return _case_out(case)


@router.delete("/{case_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_case(agent_id: int, case_id: int, actor: Admin, db: DbSession) -> Response:
    case = _case(db, _agent(db, actor, agent_id), case_id)
    db.delete(case)
    db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post("/import-pack")
def import_pack(agent_id: int, body: PackBody, actor: Admin, db: DbSession) -> dict[str, int]:
    agent = _agent(db, actor, agent_id)
    pack = PACKS.get(body.pack)
    if pack is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Unknown eval pack")
    taken = set(db.scalars(select(EvalCase.name).where(EvalCase.agent_id == agent.id)))
    new = [c for c in pack if c["name"] not in taken]
    for data in new:
        db.add(
            EvalCase(
                account_id=agent.account_id,
                agent_id=agent.id,
                **{f: data[f] for f in CASE_FIELDS},
            )
        )
    _save(db)
    return {"imported": len(new), "skipped": len(pack) - len(new)}


@router.post("/runs", status_code=status.HTTP_202_ACCEPTED)
def start_run(agent_id: int, body: RunBody, actor: Admin, db: DbSession) -> dict[str, Any]:
    agent = _agent(db, actor, agent_id)
    query = select(EvalCase.id).where(EvalCase.agent_id == agent.id)
    if body.case_ids is not None:
        query = query.where(EvalCase.id.in_(body.case_ids))
    ids = list(db.scalars(query.order_by(EvalCase.id)))
    if not ids:
        raise HTTPException(status.HTTP_409_CONFLICT, "This AI Agent has no eval cases to run")
    if body.mode == "workspace" and settings_row(db, agent.account_id) is None:
        raise HTTPException(status.HTTP_409_CONFLICT, "No AI provider is configured")
    subject = versions.editable(db, agent)  # evals run on the draft when there is one
    version = versions.draft_version(db, agent)
    drafted = subject.id != agent.id
    run = EvalRun(
        account_id=agent.account_id,
        agent_id=agent.id,
        subject_agent_id=subject.id if drafted else None,
        config_revision=agent.config_revision if drafted else None,
        # Only a run of the whole set decides whether the draft is published.
        version_id=version.id if version is not None and body.case_ids is None else None,
        mode=body.mode,
        status="queued",
        case_ids=ids,
        total=len(ids),
        results=[],
        created_by=actor.user_id,
        config_hash=gate.config_hash(db, subject),
        cases_hash=gate.cases_hash(db, agent.id),
        live_tools=True,  # started by hand
    )
    db.add(run)
    db.commit()
    run_id = run.id
    try:
        enqueue_eval_run(run_id)
    except Exception:
        logger.exception("Could not queue eval run %s", run_id)
        could_not_start(db, run_id)
        return {"id": run_id, "status": "failed"}
    return {"id": run_id, "status": "queued"}


@router.get("/runs")
def list_runs(agent_id: int, actor: Reader, db: DbSession) -> dict[str, Any]:
    agent = _agent(db, actor, agent_id)
    runs = db.scalars(
        select(EvalRun)
        .where(EvalRun.agent_id == agent.id)
        .order_by(EvalRun.id.desc())
        .limit(LATEST_RUNS)
    ).all()
    return {"items": [{k: v for k, v in _run_out(r).items() if k != "results"} for r in runs]}


@router.get("/runs/{run_id}")
def get_run(agent_id: int, run_id: int, actor: Reader, db: DbSession) -> dict[str, Any]:
    agent = _agent(db, actor, agent_id)
    run = db.get(EvalRun, run_id)
    if run is None or run.agent_id != agent.id or run.account_id != agent.account_id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Eval run not found")
    db.refresh(run)
    return _run_out(run)
