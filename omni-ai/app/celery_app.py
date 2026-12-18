"""Celery worker configuration for omni-ai background sync and indexing jobs."""

from celery import Celery

from app.config import get_settings

settings = get_settings()

celery_app = Celery(
    "omni_ai",
    broker=settings.redis_url,
    backend=settings.redis_url,
)
celery_app.conf.update(
    task_serializer="json",
    result_serializer="json",
    accept_content=["json"],
    timezone="UTC",
    enable_utc=True,
)


@celery_app.task(name="omni_ai.ping")  # type: ignore[untyped-decorator]
def ping() -> dict[str, str]:
    return {"status": "pong"}
