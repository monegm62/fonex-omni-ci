"""REST API for Q4 AI conversation evaluations (Supervisor blind calibration, review, release,
employee view & dispute, and calibration summary).

Access & fairness rules:
- Collaborator: 403 on every endpoint.
- Own evaluation (even for a Supervisor, E6): treated as an employee — visible ONLY once
  released by another supervisor (404 before release), may dispute once, and NEVER allowed to
  review, release, or resolve disputes on their own row (403).
- Employee view (E8): returns ONLY final answers, final score, confirmed critical flags,
  went_well, to_improve, quotes referenced by those, and dispute fields — NEVER ai_criteria,
  ai_score, agreement_pct, model, or dismissed/pending critical flags.
- Blind calibration (E1): until calibrated (20+ blind human reviews at >= 80% agreement), an
  unreviewed row hides all AI answers, reasons, AI-raised critical flags, lists, and score
  from the server response; saving requires all 7 criteria. Release alone never counts in
  calibration, and before calibration release requires a saved review.
"""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel, Field
from sqlalchemy import and_, or_, select
from sqlalchemy.orm import Session

from app.assist.evaluations import (
    CRITERION_IDS,
    CRITERION_WEIGHTS,
    VALID_RESULTS,
    compute_agreement_pct,
    compute_effective_score,
    is_workspace_calibrated,
    summary_for_workspace,
)
from app.db import get_session
from app.models import ConversationEvaluation
from app.workspace import WorkspaceActor, require_workspace_role

router = APIRouter(prefix="/v1/evaluations", tags=["evaluations"])

AgentActor = Annotated[WorkspaceActor, Depends(require_workspace_role("agent"))]
SupervisorActor = Annotated[WorkspaceActor, Depends(require_workspace_role("supervisor"))]
DbSession = Annotated[Session, Depends(get_session)]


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
                for cid in CRITERION_IDS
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


def _get_for_actor(
    db: Session, actor: WorkspaceActor, evaluation_id: int
) -> ConversationEvaluation:
    row = db.scalar(
        select(ConversationEvaluation).where(
            ConversationEvaluation.id == evaluation_id,
            ConversationEvaluation.account_id == actor.account_id,
        )
    )
    if row is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Evaluation not found")
    # E6: Own evaluation (even for a supervisor) is visible only after release by someone else.
    if (not _is_supervisor(actor) or _is_own(actor, row)) and (
        row.agent_user_id != actor.user_id or row.status != "released"
    ):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Evaluation not found")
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
    status_filter: str | None = Query(default=None, alias="status"),
    disputed: bool | None = Query(default=None),
    agent_user_id: int | None = Query(default=None, gt=0),
    limit: int = Query(default=50, ge=1, le=200),
) -> dict[str, Any]:
    stmt = select(ConversationEvaluation).where(
        ConversationEvaluation.account_id == actor.account_id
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


@router.get("/summary")
def evaluation_summary(actor: SupervisorActor, db: DbSession) -> dict[str, Any]:
    return summary_for_workspace(db, actor.account_id)


@router.get("/{evaluation_id}")
def show_evaluation(evaluation_id: int, actor: AgentActor, db: DbSession) -> dict[str, Any]:
    row = _get_for_actor(db, actor, evaluation_id)
    if not _is_supervisor(actor) or _is_own(actor, row):
        return _serialize_for_employee(row, include_detail=True)
    calibrated = is_workspace_calibrated(db, actor.account_id)
    return _serialize_for_reviewer(row, calibrated=calibrated, include_detail=True)


@router.patch("/{evaluation_id}/review")
def review_evaluation(
    evaluation_id: int, body: ReviewRequest, actor: SupervisorActor, db: DbSession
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

    calibrated = is_workspace_calibrated(db, actor.account_id)
    blind = _is_blind(row, calibrated)

    if not body.criteria and not body.critical_decisions:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_ENTITY,
            "Provide at least one criterion rating or critical decision",
        )

    provided_by_id: dict[str, CriterionOverride] = {}
    for override in body.criteria:
        if override.id not in CRITERION_WEIGHTS or override.result not in VALID_RESULTS:
            raise HTTPException(
                status.HTTP_422_UNPROCESSABLE_ENTITY, f"Unknown criterion: {override.id}"
            )
        provided_by_id[override.id] = override

    # E1: Blind calibration review requires all 7 criteria to be scored by the supervisor.
    if blind and set(provided_by_id) != set(CRITERION_IDS):
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_ENTITY,
            "All 7 criteria must be scored before calibration is complete",
        )

    base_by_id = {
        str(c.get("id")): dict(c)
        for c in (row.human_criteria if row.human_criteria is not None else (row.ai_criteria or []))
        if c.get("id") in CRITERION_WEIGHTS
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
        for cid in CRITERION_IDS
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
        row.agreement_pct = compute_agreement_pct(row.ai_criteria or [], human_criteria)
    row.effective_score = compute_effective_score(human_criteria, updated_flags)
    db.commit()
    db.refresh(row)
    return _serialize_for_reviewer(
        row, calibrated=is_workspace_calibrated(db, actor.account_id), include_detail=True
    )


@router.post("/{evaluation_id}/release")
def release_evaluation(evaluation_id: int, actor: SupervisorActor, db: DbSession) -> dict[str, Any]:
    row = db.scalar(
        select(ConversationEvaluation).where(
            ConversationEvaluation.id == evaluation_id,
            ConversationEvaluation.account_id == actor.account_id,
        )
    )
    if row is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Evaluation not found")
    _require_reviewer(actor, row)

    calibrated = is_workspace_calibrated(db, actor.account_id)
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
    )
    db.commit()
    db.refresh(row)
    return _serialize_for_reviewer(row, calibrated=calibrated, include_detail=True)


@router.post("/{evaluation_id}/dispute")
def dispute_evaluation(
    evaluation_id: int, body: DisputeRequest, actor: AgentActor, db: DbSession
) -> dict[str, Any]:
    row = _get_for_actor(db, actor, evaluation_id)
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
    evaluation_id: int, body: DisputeResolveRequest, actor: SupervisorActor, db: DbSession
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
    if row.dispute_status != "open":
        raise HTTPException(status.HTTP_409_CONFLICT, "No open dispute on this evaluation")
    row.dispute_status = "resolved"
    row.dispute_resolution_note = body.resolution_note.strip()
    row.dispute_resolved_by_user_id = actor.user_id
    db.commit()
    db.refresh(row)
    return _serialize_for_reviewer(
        row, calibrated=is_workspace_calibrated(db, actor.account_id), include_detail=True
    )
