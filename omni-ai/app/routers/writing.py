"""Writing Assistant: the browser API ``/v1/writing/*`` (``app.assist.writing``).

Any member of the workspace may call it; omni-core decides per conversation who may open it
(translate, summary) and who may write there (draft).
"""

from typing import Annotated, Any

from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from app.assist import writing
from app.config import Settings, get_settings
from app.core_client import OmniCoreClient, get_core_client
from app.db import get_session
from app.workspace import WorkspaceActor, get_workspace_actor

router = APIRouter(prefix="/v1/writing", tags=["writing-assistant"])
Member = Annotated[WorkspaceActor, Depends(get_workspace_actor)]
Core = Annotated[OmniCoreClient, Depends(get_core_client)]
DbSession = Annotated[Session, Depends(get_session)]
AppSettings = Annotated[Settings, Depends(get_settings)]


@router.get("/status")
def writing_status(actor: Member, core: Core) -> dict[str, bool]:
    return {"enabled": writing.enabled(core, account_id=actor.account_id)}


@router.post("/draft")
def draft(
    body: writing.DraftRequest, actor: Member, db: DbSession, core: Core, settings: AppSettings
) -> dict[str, Any]:
    return writing.draft(db, core, actor, body, production=settings.is_production)


@router.post("/translate")
def translate(
    body: writing.TranslateRequest, actor: Member, db: DbSession, core: Core, settings: AppSettings
) -> dict[str, Any]:
    return writing.translate(db, core, actor, body, production=settings.is_production)


@router.post("/summary")
def summary(
    body: writing.SummaryRequest, actor: Member, db: DbSession, core: Core, settings: AppSettings
) -> dict[str, Any]:
    return writing.summary(db, core, actor, body, production=settings.is_production)
