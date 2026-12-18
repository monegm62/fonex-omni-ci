"""FastAPI entry point for Fonex Omni Agentic AI service."""

from datetime import UTC, datetime
from typing import Annotated

from fastapi import Depends, FastAPI

from app import SERVICE_NAME, SERVICE_VERSION
from app.auth import AuthenticatedActor, get_current_actor, require_role

app = FastAPI(title="Fonex Omni AI Service", version=SERVICE_VERSION)
AdminActor = Annotated[AuthenticatedActor, Depends(require_role("admin"))]
CurrentActor = Annotated[AuthenticatedActor, Depends(get_current_actor)]


@app.get("/health")
def health() -> dict[str, str]:
    return {
        "status": "ok",
        "service": SERVICE_NAME,
        "version": SERVICE_VERSION,
        "timestamp": datetime.now(UTC).isoformat(),
    }


@app.get("/v1/info")
def info(actor: CurrentActor) -> dict[str, str]:
    return {
        "service": SERVICE_NAME,
        "version": SERVICE_VERSION,
        "actor_email": actor.email,
        "actor_role": actor.role,
    }


@app.get("/v1/admin/status")
def admin_status(actor: AdminActor) -> dict[str, str]:
    return {
        "service": SERVICE_NAME,
        "version": SERVICE_VERSION,
        "schema": "omni_ai",
        "actor_role": actor.role,
    }
