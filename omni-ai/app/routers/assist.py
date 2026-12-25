"""Agent Assist (Phase 7 add-on, wayfinder #26 and #18): suggested replies for human agents.

Browser calls (Keycloak token + ``X-Omni-Workspace-Id``, Agent and above):

- ``GET /v1/assist/status`` -> ``{enabled}``: the workspace's Agent Assist switch (Off when
  omni-core cannot answer).
- ``POST /v1/assist/suggest`` ``{conversation_id, mode}`` -> ``{status, reason?, suggestion?}``
  (``app.assist.drafts``).
- ``GET`` / ``PUT /v1/assist/conversations/{id}/auto`` ``{on}``: the caller's automatic
  suggestions for that conversation (``app.assist.auto``).
- ``POST /v1/assist/suggestions/{id}/events`` -> 204: shown / inserted / sent / feedback
  (``app.assist.metrics``).

Nothing here sends to a customer or calls a tool that acts.
"""

from typing import Annotated, Any

from fastapi import APIRouter, Depends, Path, Response, status
from pydantic import BaseModel
from sqlalchemy.orm import Session

from app.assist import auto, drafts, metrics, web_search
from app.config import Settings, get_settings
from app.core_client import OmniCoreClient, get_core_client
from app.db import get_session
from app.workspace import WorkspaceActor, require_workspace_role
from app.workspace_switches import fetch_or_safe_default

router = APIRouter(prefix="/v1/assist", tags=["agent-assist"])
Agent = Annotated[WorkspaceActor, Depends(require_workspace_role("agent"))]
Core = Annotated[OmniCoreClient, Depends(get_core_client)]
DbSession = Annotated[Session, Depends(get_session)]
AppSettings = Annotated[Settings, Depends(get_settings)]
ConversationId = Annotated[int, Path(gt=0)]


class AutoSuggest(BaseModel):
    on: bool


@router.get("/conversations/{conversation_id}/auto")
def auto_state(conversation_id: ConversationId, actor: Agent, db: DbSession) -> AutoSuggest:
    return AutoSuggest(on=auto.get(db, actor, conversation_id))


@router.put("/conversations/{conversation_id}/auto")
def set_auto_state(
    conversation_id: ConversationId, body: AutoSuggest, actor: Agent, db: DbSession, core: Core
) -> AutoSuggest:
    return AutoSuggest(on=auto.put(db, core, actor, conversation_id, on=body.on))


@router.get("/status")
def assist_status(actor: Agent, core: Core) -> dict[str, bool]:
    return {"enabled": fetch_or_safe_default(core, account_id=actor.account_id).agent_assist}


@router.post("/suggest")
def suggest(
    body: drafts.SuggestRequest, actor: Agent, db: DbSession, core: Core, settings: AppSettings
) -> dict[str, Any]:
    return drafts.suggest(db, core, actor, body, production=settings.is_production)


@router.post("/suggestions/{suggestion_id}/events", status_code=status.HTTP_204_NO_CONTENT)
def suggestion_event(
    suggestion_id: int, body: metrics.AssistEventIn, actor: Agent, db: DbSession
) -> Response:
    metrics.record(db, actor, suggestion_id, body)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get("/web-search/status")
def web_search_status(actor: Agent, db: DbSession, core: Core) -> dict[str, Any]:
    return web_search.status_for(db, core, actor)


@router.post("/web-search/prepare")
def web_search_prepare(
    body: web_search.PrepareWebSearchRequest, actor: Agent, db: DbSession, core: Core
) -> dict[str, Any]:
    return web_search.prepare(db, core, actor, body.conversation_id)


@router.post("/web-search")
def web_search_run(
    body: web_search.WebSearchRequest,
    actor: Agent,
    db: DbSession,
    core: Core,
    settings: AppSettings,
) -> dict[str, Any]:
    return web_search.search(db, core, actor, body, production=settings.is_production)
