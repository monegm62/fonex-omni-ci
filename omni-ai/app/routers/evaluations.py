"""REST API for Q4 AI conversation evaluations (Supervisor blind calibration, review, release,
employee view & dispute, and calibration summary).

Access & fairness rules:
- Collaborator: 403 on every endpoint.
- Own evaluation (even for a Supervisor, E6): treated as an employee — visible ONLY once
  released by another supervisor (404 before release), may dispute once, and NEVER allowed to
  review, release, or resolve disputes on their own row (403).
- "Filter by assigned workgroup": a supervisor gets only evaluations of conversations they may
  open (omni-core says which); the others are 404 and in no list or count. Admins see all.
- Employee view (E8): returns ONLY final answers, final score, confirmed critical flags,
  went_well, to_improve, quotes referenced by those, and dispute fields — NEVER ai_criteria,
  ai_score, agreement_pct, model, or dismissed/pending critical flags.
- Blind calibration (E1): until calibrated (20+ blind human reviews at >= 80% agreement), an
  unreviewed row hides all AI answers, reasons, AI-raised critical flags, lists, and score
  from the server response; saving requires all 7 criteria. Release alone never counts in
  calibration, and before calibration release requires a saved review.
"""

from __future__ import annotations

from collections.abc import Sequence
from datetime import UTC, date, datetime
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel, Field
from sqlalchemy import and_, bindparam, or_, select
from sqlalchemy.orm import Session

from app import analytics, audit
from app.assist import ai_scoring
from app.assist.evaluations import (
    AI_RUBRIC_VERSION,
    CRITERION_IDS,
    CRITERION_WEIGHTS,
    RUBRIC_VERSION,
    SCORE_LEVELS,
    VALID_RESULTS,
    compute_agreement_pct,
    compute_effective_score,
    critical_state,
    is_workspace_calibrated,
    rubric_of,
    summary_for_workspace,
)
from app.core_client import CoreUnavailable, OmniCoreClient, get_core_client
from app.db import get_session
from app.models import Agent, AiQualitySettings, ConversationEvaluation
from app.workspace import WorkspaceActor, require_workspace_role

router = APIRouter(prefix="/v1/evaluations", tags=["evaluations"])

AgentActor = Annotated[WorkspaceActor, Depends(require_workspace_role("agent"))]
SupervisorActor = Annotated[WorkspaceActor, Depends(require_workspace_role("supervisor"))]
AdminActor = Annotated[WorkspaceActor, Depends(require_workspace_role("admin"))]
DbSession = Annotated[Session, Depends(get_session)]
Core = Annotated[OmniCoreClient, Depends(get_core_client)]
VISIBILITY_BATCH = 1000  # omni-core's limit per request


class CriterionOverride(BaseModel):
    id: str
    result: Literal["met", "partly", "not_met", "na", "not_enough_information"]
    reason: str = Field(default="", max_length=300)


class CriticalDecision(BaseModel):
    rule: str
    status: Literal["pending_review", "confirmed", "dismissed"]


class ReviewRequest(BaseModel):
    criteria: list[CriterionOverride] = Field(default_factory=list)
    critical_decisions: list[CriticalDecision] = Field(default_factory=list)


class DisputeRequest(BaseModel):
    comment: str = Field(min_length=3, max_length=1000)


class DisputeResolveRequest(BaseModel):
    resolution_note: str = Field(min_length=1, max_length=1000)


class QualitySettingsBody(BaseModel):
    """Only what is sent changes."""

    scoring_enabled: bool | None = None
    sample_percent: int | None = Field(default=None, ge=1, le=100)
    # What one night's task can get through.
    daily_max: int | None = Field(default=None, ge=1, le=2000)
    simulation_gate: bool | None = None


Subject = Literal["agents", "ai"]


def _is_supervisor(actor: WorkspaceActor) -> bool:
    return actor.role in ("supervisor", "admin")


def _is_own(actor: WorkspaceActor, row: ConversationEvaluation) -> bool:
    return row.agent_user_id == actor.user_id


def _is_blind(row: ConversationEvaluation, calibrated: bool) -> bool:
    return not calibrated and row.human_reviewed_at is None


def _quotes_for_ids(quotes: dict[str, Any], ids: set[int]) -> dict[str, Any]:
    return {str(mid): quotes[str(mid)] for mid in ids if str(mid) in quotes}


def _serialize_for_employee(row: ConversationEvaluation, *, include_detail: bool) -> dict[str, Any]:
    """E8: minimal employee payload — final answers, confirmed flags, and referenced quotes only."""
    confirmed_flags = [
        {
            "rule": f.get("rule"),
            "status": "confirmed",
            "evidence_message_ids": f.get("evidence_message_ids") or [],
        }
        for f in (row.critical_flags or [])
        if f.get("status") == "confirmed"
    ]
    base: dict[str, Any] = {
        "id": row.id,
        "conversation_id": row.conversation_id,
        "display_id": row.display_id,
        "agent_user_id": row.agent_user_id,
        "is_own": True,
        "rubric_version": row.rubric_version,
        "status": row.status,
        "effective_score": row.effective_score,
        "released_at": row.released_at.isoformat() if row.released_at else None,
        "dispute_status": row.dispute_status,
        "created_at": (row.created_at or datetime.now(UTC)).isoformat(),
    }
    if not include_detail:
        return base

    active = row.human_criteria if row.human_criteria is not None else (row.ai_criteria or [])
    used_ids: set[int] = set()
    for c in active:
        used_ids.update(c.get("evidence_message_ids") or [])
    for f in confirmed_flags:
        ev_ids = f.get("evidence_message_ids")
        if isinstance(ev_ids, list):
            used_ids.update(int(x) for x in ev_ids)
    for w in row.went_well or []:
        used_ids.update(w.get("evidence_message_ids") or [])
    for imp in row.to_improve or []:
        used_ids.update(imp.get("evidence_message_ids") or [])

    return {
        **base,
        "active_criteria": active,
        "critical_flags": confirmed_flags,
        "went_well": row.went_well or [],
        "to_improve": row.to_improve or [],
        "evidence_quotes": _quotes_for_ids(row.evidence_quotes or {}, used_ids),
        "dispute_comment": row.dispute_comment,
        "disputed_at": row.disputed_at.isoformat() if row.disputed_at else None,
        "dispute_resolution_note": row.dispute_resolution_note,
    }


def _serialize_for_reviewer(
    row: ConversationEvaluation, *, calibrated: bool, include_detail: bool
) -> dict[str, Any]:
    """Supervisor payload; before calibration, unreviewed rows hide all AI outputs (E1)."""
    blind = _is_blind(row, calibrated)
    flags = row.critical_flags or []
    visible_flags = [f for f in flags if not blind or f.get("source") == "code"]

    base: dict[str, Any] = {
        "id": row.id,
        "conversation_id": row.conversation_id,
        "display_id": row.display_id,
        "agent_user_id": row.agent_user_id,
        "is_own": False,
        "blind_review": blind,
        "rubric_version": row.rubric_version,
        "status": row.status,
        "ai_score": None if blind else row.ai_score,
        "effective_score": None if blind else row.effective_score,
        "has_pending_critical": any(f.get("status") == "pending_review" for f in visible_flags),
        "has_confirmed_critical": any(f.get("status") == "confirmed" for f in visible_flags),
        "human_reviewed": row.human_reviewed_at is not None,
        "agreement_pct": None if blind else row.agreement_pct,
        "released_at": row.released_at.isoformat() if row.released_at else None,
        "dispute_status": row.dispute_status,
        "created_at": (row.created_at or datetime.now(UTC)).isoformat(),
    }

    if row.ai_agent_id is not None:
        base["ai_agent_id"] = row.ai_agent_id
        base["resolution"] = None if blind else row.resolution
    if not include_detail:
        return base

    if blind:
        # Leave AI answers, reasons, AI-raised flags, and lists out of the response completely.
        code_ids: set[int] = set()
        for f in visible_flags:
            code_ids.update(f.get("evidence_message_ids") or [])
        return {
            **base,
            "model": None,
            "ai_criteria": [],
            "human_criteria": None,
            "active_criteria": [
                {"id": cid, "result": "", "reason": "", "evidence_message_ids": []}
                for cid in rubric_of(row.rubric_version).ids
            ],
            "critical_flags": visible_flags,
            "went_well": [],
            "to_improve": [],
            "evidence_quotes": _quotes_for_ids(row.evidence_quotes or {}, code_ids),
            "dispute_comment": row.dispute_comment,
            "disputed_at": row.disputed_at.isoformat() if row.disputed_at else None,
            "dispute_resolution_note": row.dispute_resolution_note,
        }

    active = row.human_criteria if row.human_criteria is not None else (row.ai_criteria or [])
    return {
        **base,
        "model": row.model,
        "ai_criteria": row.ai_criteria or [],
        "human_criteria": row.human_criteria,
        "active_criteria": active,
        "critical_flags": flags,
        "went_well": row.went_well or [],
        "to_improve": row.to_improve or [],
        "evidence_quotes": row.evidence_quotes or {},
        "dispute_comment": row.dispute_comment,
        "disputed_at": row.disputed_at.isoformat() if row.disputed_at else None,
        "dispute_resolution_note": row.dispute_resolution_note,
    }


def _visible(core: OmniCoreClient, actor: WorkspaceActor, ids: list[int]) -> set[int] | None:
    """The conversations among ``ids`` this person may open; None when nothing limits them.
    Fails closed: 503 when omni-core cannot say."""
    if actor.role == "admin":
        return None
    visible: set[int] = set()
    for start in range(0, len(ids), VISIBILITY_BATCH):
        body = {"user_id": actor.user_id, "conversation_ids": ids[start : start + VISIBILITY_BATCH]}
        try:
            response = core.post("/conversation_visibility", account_id=actor.account_id, body=body)
            if response.status_code != status.HTTP_200_OK:
                raise CoreUnavailable(f"omni-core answered {response.status_code}")
            answer = response.json()
            if answer["limited"] is False:
                return None
            visible.update(int(i) for i in answer["visible_ids"])
        except (CoreUnavailable, ValueError, KeyError, TypeError) as exc:
            raise HTTPException(
                status.HTTP_503_SERVICE_UNAVAILABLE, "Workspace service unavailable"
            ) from exc
    return visible


def _in(ids: set[int]) -> Any:
    # Rendered into the SQL: the list may be longer than a statement takes parameters.
    return ConversationEvaluation.conversation_id.in_(
        bindparam("visible", sorted(ids), expanding=True, literal_execute=True)
    )


def _require_visible(
    core: OmniCoreClient, actor: WorkspaceActor, row: ConversationEvaluation
) -> None:
    visible = _visible(core, actor, [row.conversation_id])
    if visible is not None and row.conversation_id not in visible:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Evaluation not found")


def _get_for_actor(
    db: Session, core: OmniCoreClient, actor: WorkspaceActor, evaluation_id: int
) -> ConversationEvaluation:
    row = db.scalar(
        select(ConversationEvaluation).where(
            ConversationEvaluation.id == evaluation_id,
            ConversationEvaluation.account_id == actor.account_id,
        )
    )
    if row is None or row.status == ai_scoring.CLAIM:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Evaluation not found")
    # E6: Own evaluation (even for a supervisor) is visible only after release by someone else.
    if (not _is_supervisor(actor) or _is_own(actor, row)) and (
        row.agent_user_id != actor.user_id or row.status != "released"
    ):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Evaluation not found")
    if _is_supervisor(actor) and not _is_own(actor, row):
        _require_visible(core, actor, row)
    return row


def _require_reviewer(actor: WorkspaceActor, row: ConversationEvaluation) -> None:
    if _is_own(actor, row):
        raise HTTPException(
            status.HTTP_403_FORBIDDEN,
            "You cannot review, release, or resolve disputes on your own evaluation",
        )


@router.get("")
def list_evaluations(
    actor: AgentActor,
    db: DbSession,
    core: Core,
    status_filter: str | None = Query(default=None, alias="status"),
    disputed: bool | None = Query(default=None),
    agent_user_id: int | None = Query(default=None, gt=0),
    limit: int = Query(default=50, ge=1, le=200),
    subject: Subject = "agents",
    before_id: int | None = Query(default=None, gt=0),
    ai_agent_id: int | None = Query(default=None, gt=0),
) -> dict[str, Any]:
    if subject == "ai":
        if not _is_supervisor(actor):
            raise HTTPException(status.HTTP_403_FORBIDDEN, "Supervisors only")
        return _ai_page(
            db,
            core,
            actor,
            status_filter=status_filter,
            ai_agent_id=ai_agent_id,
            before_id=before_id,
            limit=limit,
        )
    stmt = select(ConversationEvaluation).where(
        ConversationEvaluation.account_id == actor.account_id,
        ConversationEvaluation.rubric_version != AI_RUBRIC_VERSION,
    )
    is_sup = _is_supervisor(actor)
    if is_sup:
        # E6: Supervisors never see their own unreleased evaluations.
        stmt = stmt.where(
            or_(
                ConversationEvaluation.agent_user_id != actor.user_id,
                ConversationEvaluation.status == "released",
            )
        )
        if status_filter in ("pending_review", "released", "not_enough_information"):
            stmt = stmt.where(ConversationEvaluation.status == status_filter)
        if agent_user_id is not None:
            stmt = stmt.where(ConversationEvaluation.agent_user_id == agent_user_id)
    else:
        stmt = stmt.where(
            and_(
                ConversationEvaluation.agent_user_id == actor.user_id,
                ConversationEvaluation.status == "released",
            )
        )
    if disputed is True:
        stmt = stmt.where(ConversationEvaluation.dispute_status == "open")
    if is_sup:  # before the limit, so hidden rows never use up the page
        others = stmt.where(ConversationEvaluation.agent_user_id != actor.user_id)
        ids = db.scalars(others.with_only_columns(ConversationEvaluation.conversation_id))
        visible = _visible(core, actor, sorted(set(ids)))
        if visible is not None:
            own = ConversationEvaluation.agent_user_id == actor.user_id
            stmt = stmt.where(or_(own, _in(visible)))
    stmt = stmt.order_by(ConversationEvaluation.created_at.desc(), ConversationEvaluation.id.desc())
    rows = list(db.scalars(stmt.limit(limit)).all())
    calibrated = is_workspace_calibrated(db, actor.account_id) if is_sup else False
    items = [
        _serialize_for_employee(r, include_detail=False)
        if (not is_sup or _is_own(actor, r))
        else _serialize_for_reviewer(r, calibrated=calibrated, include_detail=False)
        for r in rows
    ]
    return {"items": items, "role": actor.role, "calibrated": calibrated}


def _agent_names(db: Session, account_id: int, rows: Sequence[Any]) -> dict[int, str]:
    ids = {r.ai_agent_id for r in rows if r.ai_agent_id is not None}
    found = db.execute(
        select(Agent.id, Agent.name).where(Agent.account_id == account_id, Agent.id.in_(ids))
    ).all()
    return {int(i): str(n) for i, n in found}


def _ai_page(
    db: Session,
    core: OmniCoreClient,
    actor: WorkspaceActor,
    *,
    status_filter: str | None,
    ai_agent_id: int | None,
    before_id: int | None,
    limit: int,
) -> dict[str, Any]:
    """AI Agent scores, newest first, a page at a time: only the page's conversations are
    asked about, however many there are."""
    stmt = select(ConversationEvaluation).where(
        ConversationEvaluation.account_id == actor.account_id,
        ConversationEvaluation.rubric_version == AI_RUBRIC_VERSION,
        ConversationEvaluation.status != ai_scoring.CLAIM,
    )
    if status_filter in ("pending_review", "released", "not_enough_information"):
        stmt = stmt.where(ConversationEvaluation.status == status_filter)
    if ai_agent_id is not None:
        stmt = stmt.where(ConversationEvaluation.ai_agent_id == ai_agent_id)
    found: list[ConversationEvaluation] = []
    cursor, more = before_id, True
    for _ in range(10):  # a supervisor who may open very few goes on from the cursor
        query = stmt if cursor is None else stmt.where(ConversationEvaluation.id < cursor)
        batch = list(db.scalars(query.order_by(ConversationEvaluation.id.desc()).limit(limit + 1)))
        if batch:
            visible = _visible(core, actor, [r.conversation_id for r in batch])
            found += [r for r in batch if visible is None or r.conversation_id in visible]
            cursor = batch[-1].id
        more = len(batch) > limit
        if not more or len(found) > limit:
            break
    page = found[:limit]
    following = page[-1].id if len(found) > limit else (cursor if more else None)
    calibrated = is_workspace_calibrated(db, actor.account_id, AI_RUBRIC_VERSION)
    names = _agent_names(db, actor.account_id, page)
    items = [
        {
            **_serialize_for_reviewer(r, calibrated=calibrated, include_detail=False),
            "ai_agent_name": names.get(r.ai_agent_id or 0),
        }
        for r in page
    ]
    return {
        "items": items,
        "role": actor.role,
        "calibrated": calibrated,
        "next_before_id": following,
    }


def _settings_out(row: AiQualitySettings | None) -> dict[str, Any]:
    row = row or AiQualitySettings(
        scoring_enabled=False, sample_percent=5, daily_max=50, simulation_gate=False
    )
    return {
        "scoring_enabled": row.scoring_enabled,
        "sample_percent": row.sample_percent,
        "daily_max": row.daily_max,
        "simulation_gate": row.simulation_gate,
    }


@router.get("/ai-settings")
def get_ai_settings(actor: SupervisorActor, db: DbSession) -> dict[str, Any]:
    return _settings_out(db.get(AiQualitySettings, actor.account_id))


@router.put("/ai-settings")
def put_ai_settings(body: QualitySettingsBody, actor: AdminActor, db: DbSession) -> dict[str, Any]:
    row = db.get(AiQualitySettings, actor.account_id)
    before = _settings_out(row)
    if row is None:
        row = AiQualitySettings(account_id=actor.account_id, **before)
        db.add(row)
    for key, value in body.model_dump(exclude_none=True).items():
        setattr(row, key, value)
    db.commit()
    after = _settings_out(row)
    fields = audit.changed(before, after)
    if fields:
        audit.record(actor, "ai.settings.updated", name="AI quality", fields=fields)
    return after


@router.get("/ai-stats")
def ai_stats(
    actor: SupervisorActor,
    db: DbSession,
    start: Annotated[date, Query(alias="from")],
    end: Annotated[date, Query(alias="to")],
    agent_id: int | None = None,
) -> dict[str, Any]:
    if end < start or (end - start).days + 1 > analytics.MAX_DAYS:
        raise HTTPException(422, f"Choose 1 to {analytics.MAX_DAYS} days")
    return ai_scoring.stats(db, actor.account_id, start, end, agent_id)


@router.get("/summary")
def evaluation_summary(
    actor: SupervisorActor, db: DbSession, core: Core, subject: Subject = "agents"
) -> dict[str, Any]:
    if subject == "ai":  # counts and averages only, over the whole workspace
        return ai_scoring.review_summary(db, actor.account_id)
    summary = summary_for_workspace(db, actor.account_id)
    scope = (
        ConversationEvaluation.account_id == actor.account_id,
        ConversationEvaluation.rubric_version == RUBRIC_VERSION,
    )
    ids = db.scalars(select(ConversationEvaluation.conversation_id).where(*scope).distinct())
    visible = _visible(core, actor, sorted(ids))
    if visible is None:
        return summary
    rows = db.execute(
        select(
            ConversationEvaluation.agent_user_id,
            ConversationEvaluation.status,
            ConversationEvaluation.dispute_status,
            ConversationEvaluation.effective_score,
            ConversationEvaluation.human_criteria,
            ConversationEvaluation.ai_criteria,
            ConversationEvaluation.critical_flags,
        ).where(*scope, _in(visible))
    ).all()
    # Calibration (and so what is hidden) stays the workspace's; the figures are what they see.
    return {**summary, **_scoped_figures(rows, calibrated=summary["calibrated"])}


def _average(values: list[float]) -> float | None:
    return round(sum(values) / len(values), 1) if values else None


def _scoped_figures(rows: Sequence[Any], *, calibrated: bool) -> dict[str, Any]:
    """``summary_for_workspace``'s counts and averages, over ``rows`` only."""
    figures: dict[str, Any] = {
        "pending_review_count": sum(r.status == "pending_review" for r in rows),
        "released_count": sum(r.status == "released" for r in rows),
        "open_disputes_count": sum(r.dispute_status == "open" for r in rows),
    }
    if not calibrated:
        return figures
    scores: list[float] = []
    by_criterion: dict[str, list[float]] = {cid: [] for cid in CRITERION_IDS}
    by_agent: dict[int, list[float]] = {}
    for r in rows:
        pending = any(f.get("status") == "pending_review" for f in (r.critical_flags or []))
        if r.effective_score is None or pending:
            continue
        scores.append(float(r.effective_score))
        by_agent.setdefault(int(r.agent_user_id), []).append(float(r.effective_score))
        for item in r.human_criteria if r.human_criteria is not None else (r.ai_criteria or []):
            cid, result = str(item.get("id")), str(item.get("result"))
            if cid in by_criterion and result in SCORE_LEVELS:
                by_criterion[cid].append((SCORE_LEVELS[result] / 2.0) * 100.0)
    return {
        **figures,
        "average_score": _average(scores),
        "by_criterion": [
            {
                "id": cid,
                "weight": CRITERION_WEIGHTS[cid],
                "average_pct": _average(values),
                "count": len(values),
            }
            for cid, values in by_criterion.items()
        ],
        "by_agent": [
            {"agent_user_id": uid, "average_score": _average(values), "count": len(values)}
            for uid, values in sorted(by_agent.items())
        ],
    }


@router.get("/{evaluation_id}")
def show_evaluation(
    evaluation_id: int, actor: AgentActor, db: DbSession, core: Core
) -> dict[str, Any]:
    row = _get_for_actor(db, core, actor, evaluation_id)
    if not _is_supervisor(actor) or _is_own(actor, row):
        return _serialize_for_employee(row, include_detail=True)
    calibrated = is_workspace_calibrated(db, actor.account_id, row.rubric_version)
    return _with_name(db, row, calibrated)


def _with_name(db: Session, row: ConversationEvaluation, calibrated: bool) -> dict[str, Any]:
    out = _serialize_for_reviewer(row, calibrated=calibrated, include_detail=True)
    if row.ai_agent_id is not None:
        out["ai_agent_name"] = _agent_names(db, row.account_id, [row]).get(row.ai_agent_id)
    return out


@router.patch("/{evaluation_id}/review")
def review_evaluation(
    evaluation_id: int, body: ReviewRequest, actor: SupervisorActor, db: DbSession, core: Core
) -> dict[str, Any]:
    row = db.scalar(
        select(ConversationEvaluation).where(
            ConversationEvaluation.id == evaluation_id,
            ConversationEvaluation.account_id == actor.account_id,
        )
    )
    if row is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Evaluation not found")
    _require_reviewer(actor, row)
    _require_visible(core, actor, row)

    rubric = rubric_of(row.rubric_version)
    calibrated = is_workspace_calibrated(db, actor.account_id, rubric.version)
    blind = _is_blind(row, calibrated)

    if not body.criteria and not body.critical_decisions:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_ENTITY,
            "Provide at least one criterion rating or critical decision",
        )

    provided_by_id: dict[str, CriterionOverride] = {}
    for override in body.criteria:
        if override.id not in rubric.weights or override.result not in VALID_RESULTS:
            raise HTTPException(
                status.HTTP_422_UNPROCESSABLE_ENTITY, f"Unknown criterion: {override.id}"
            )
        provided_by_id[override.id] = override

    # E1: Blind calibration review requires all 7 criteria to be scored by the supervisor.
    if blind and set(provided_by_id) != set(rubric.ids):
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_ENTITY,
            f"All {len(rubric.ids)} criteria must be scored before calibration is complete",
        )

    base_by_id = {
        str(c.get("id")): dict(c)
        for c in (row.human_criteria if row.human_criteria is not None else (row.ai_criteria or []))
        if c.get("id") in rubric.weights
    }
    for cid, override in provided_by_id.items():
        prev = base_by_id.get(
            cid,
            {"id": cid, "result": "", "reason": "", "evidence_message_ids": []},
        )
        changed = prev.get("result") != override.result
        entry = dict(prev)
        entry["result"] = override.result
        # E8: Never leave the AI's old reason under a changed rating.
        if override.reason.strip():
            entry["reason"] = override.reason.strip()
        elif changed or blind:
            entry["reason"] = ""
        base_by_id[cid] = entry

    human_criteria = [
        base_by_id.get(
            cid,
            {
                "id": cid,
                "result": "not_enough_information",
                "reason": "",
                "evidence_message_ids": [],
            },
        )
        for cid in rubric.ids
    ]

    decisions = {d.rule: d.status for d in body.critical_decisions}
    updated_flags: list[dict[str, Any]] = []
    for flag in row.critical_flags or []:
        item = dict(flag)
        rule = str(item.get("rule") or "")
        if rule in decisions:
            item["status"] = decisions[rule]
            item["confirmed_by_user_id"] = actor.user_id
        updated_flags.append(item)

    row.human_criteria = human_criteria
    row.critical_flags = updated_flags
    row.human_reviewed_at = datetime.now(UTC)
    row.human_reviewed_by_user_id = actor.user_id
    # B0: only rows actually evaluated by a model count toward the 20 calibration reviews.
    if blind and bool(row.model and row.model.strip()):
        row.blind_calibration_review = True
        row.agreement_pct = compute_agreement_pct(row.ai_criteria or [], human_criteria, rubric.ids)
    row.effective_score = compute_effective_score(human_criteria, updated_flags, rubric.weights)
    row.critical_state = critical_state(updated_flags)
    if row.ai_agent_id is not None:  # the correction also decides "got the answer"
        row.resolution = ai_scoring.resolution(
            human_criteria, updated_flags, handed_over=row.resolution == "handed_over"
        )
    db.commit()
    db.refresh(row)
    return _with_name(db, row, is_workspace_calibrated(db, actor.account_id, rubric.version))


@router.post("/{evaluation_id}/release")
def release_evaluation(
    evaluation_id: int, actor: SupervisorActor, db: DbSession, core: Core
) -> dict[str, Any]:
    row = db.scalar(
        select(ConversationEvaluation).where(
            ConversationEvaluation.id == evaluation_id,
            ConversationEvaluation.account_id == actor.account_id,
        )
    )
    if row is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Evaluation not found")
    _require_reviewer(actor, row)
    _require_visible(core, actor, row)

    rubric = rubric_of(row.rubric_version)
    calibrated = is_workspace_calibrated(db, actor.account_id, rubric.version)
    # E1: Before calibration, release requires a saved blind review; release alone never counts.
    if not calibrated and row.human_reviewed_at is None:
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            "Save a human review of all 7 criteria before releasing during calibration",
        )
    if any(f.get("status") == "pending_review" for f in (row.critical_flags or [])):
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            "Confirm or dismiss pending critical flags before releasing this evaluation",
        )

    row.status = "released"
    row.released_at = datetime.now(UTC)
    row.released_by_user_id = actor.user_id
    row.effective_score = compute_effective_score(
        row.human_criteria if row.human_criteria is not None else (row.ai_criteria or []),
        row.critical_flags or [],
        rubric.weights,
    )
    db.commit()
    db.refresh(row)
    return _with_name(db, row, calibrated)


@router.post("/{evaluation_id}/dispute")
def dispute_evaluation(
    evaluation_id: int, body: DisputeRequest, actor: AgentActor, db: DbSession, core: Core
) -> dict[str, Any]:
    row = _get_for_actor(db, core, actor, evaluation_id)
    if not _is_own(actor, row) or row.status != "released":
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Evaluation not found")
    # E15: One dispute per evaluation only.
    if row.dispute_status is not None:
        raise HTTPException(status.HTTP_409_CONFLICT, "This evaluation has already been disputed")
    row.dispute_status = "open"
    row.dispute_comment = body.comment.strip()
    row.disputed_at = datetime.now(UTC)
    row.dispute_resolution_note = None
    row.dispute_resolved_by_user_id = None
    db.commit()
    db.refresh(row)
    return _serialize_for_employee(row, include_detail=True)


@router.post("/{evaluation_id}/dispute/resolve")
def resolve_dispute(
    evaluation_id: int,
    body: DisputeResolveRequest,
    actor: SupervisorActor,
    db: DbSession,
    core: Core,
) -> dict[str, Any]:
    row = db.scalar(
        select(ConversationEvaluation).where(
            ConversationEvaluation.id == evaluation_id,
            ConversationEvaluation.account_id == actor.account_id,
        )
    )
    if row is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Evaluation not found")
    _require_reviewer(actor, row)
    _require_visible(core, actor, row)
    if row.dispute_status != "open":
        raise HTTPException(status.HTTP_409_CONFLICT, "No open dispute on this evaluation")
    row.dispute_status = "resolved"
    row.dispute_resolution_note = body.resolution_note.strip()
    row.dispute_resolved_by_user_id = actor.user_id
    db.commit()
    db.refresh(row)
    calibrated = is_workspace_calibrated(db, actor.account_id, row.rubric_version)
    return _with_name(db, row, calibrated)
