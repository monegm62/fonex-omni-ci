"""AI analytics API (Phase 7 S7, owner idea 9): ``GET /v1/analytics/ai?from&to[&agent_id]``.

Supervisor and above; days are in the workspace's time zone (``YYYY-MM-DD``, ``from`` <= ``to``,
at most 92 days; the answer names the zone).
The figures and their definitions are in ``app.analytics``.
"""

from datetime import date
from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy.orm import Session

from app import analytics
from app.db import get_session
from app.workspace import WorkspaceActor, require_workspace_role

router = APIRouter(prefix="/v1/analytics", tags=["analytics"])
Reader = Annotated[WorkspaceActor, Depends(require_workspace_role("supervisor"))]
DbSession = Annotated[Session, Depends(get_session)]


@router.get("/ai")
def ai_analytics(
    actor: Reader,
    db: DbSession,
    start: Annotated[date, Query(alias="from")],
    end: Annotated[date, Query(alias="to")],
    agent_id: int | None = None,
) -> dict[str, Any]:
    if end < start:
        raise HTTPException(422, "'to' is before 'from'")
    if (end - start).days + 1 > analytics.MAX_DAYS:
        raise HTTPException(422, f"The range is longer than {analytics.MAX_DAYS} days")
    return analytics.report(db, actor.account_id, start, end, agent_id, zone=actor.timezone)
