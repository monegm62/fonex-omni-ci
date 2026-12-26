"""Celery worker configuration for omni-ai background sync and indexing jobs."""

import time
from typing import Any

from celery import Celery
from celery.schedules import crontab
from celery.signals import before_task_publish, worker_ready, worker_shutting_down

from app.config import settings_or_exit

settings = settings_or_exit()

celery_app = Celery(
    "omni_ai",
    broker=settings.redis_url,
    backend=settings.redis_url,
    include=[
        "app.kb.tasks",
        "app.mcp.tasks",
        "app.sales_extraction_tasks",
        "app.assist.evaluation_tasks",
        "app.evals.tasks",
        "app.privacy.tasks",
        "app.voice.tasks",
        "app.analytics_tasks",
        "app.cost_alerts",
        "app.audit",
        "app.runtime.approval_tasks",
    ],
)
celery_app.conf.update(
    task_serializer="json",
    result_serializer="json",
    accept_content=["json"],
    timezone="UTC",
    enable_utc=True,
    # Voice-note transcription runs on its own worker (``-Q omni_ai_voice --concurrency 1``).
    task_routes={"omni_ai.transcribe_voice_note": {"queue": "omni_ai_voice"}},
    # Store sources (Shopify, Magento) that are due for their scheduled sync.
    beat_schedule={
        # A run the worker has not started within 4 minutes is dropped: the next one is due.
        "kb-sync-due": {
            "task": "omni_ai.kb_sync_due",
            "schedule": 300.0,
            "options": {"expires": 240},
        },
        # MCP servers with "Sync automatically" whose daily tool sync is due.
        "mcp-sync-due": {
            "task": "omni_ai.mcp_sync_due",
            "schedule": 300.0,
            "options": {"expires": 240},
        },
        # Eval runs whose worker was lost are closed, so a draft never waits for them.
        "eval-close-stale": {
            "task": "omni_ai.eval_close_stale",
            "schedule": 300.0,
            "options": {"expires": 240},
        },
        # A monthly AI limit that is 80 or 100 percent spent: the Admins are told once.
        "cost-alerts": {
            "task": "omni_ai.cost_alerts",
            "schedule": 300.0,
            "options": {"expires": 240},
        },
        "month-costs-recount-daily": {
            "task": "omni_ai.month_costs_recount",
            "schedule": crontab(hour=2, minute=45),
            "options": {"expires": 4 * 3600},
        },
        # S7: the nightly Sales extraction for the Sales Insights dashboard, 01:00 UTC (the
        # reference: "updated every night at 01:00 GMT"); dropped if not started by 05:00.
        "sales-extraction-nightly": {
            "task": "omni_ai.sales_extraction_nightly",
            "schedule": crontab(hour=1, minute=0),
            "options": {"expires": 4 * 3600},
        },
        # Q4: nightly AI quality evaluation over the previous day's resolved text chats.
        "ai-evaluation-nightly": {
            "task": "omni_ai.ai_evaluation_nightly",
            "schedule": crontab(hour=2, minute=0),
            "options": {"expires": 4 * 3600},
        },
        # The previous day's sample of AI Agent conversations, where scoring is on.
        "ai-scoring-nightly": {
            "task": "omni_ai.ai_scoring_nightly",
            "schedule": crontab(hour=3, minute=0),
            "options": {"expires": 4 * 3600},
        },
        # Mask personal data (wayfinder #28): personal data vaults past their retention.
        "pii-vault-purge-daily": {
            "task": "omni_ai.pii_vault_purge",
            "schedule": crontab(hour=2, minute=30),
            "options": {"expires": 4 * 3600},
        },
        # The real values in stored answers age like the vaults (``app.privacy.retention``).
        "pii-answer-purge-daily": {
            "task": "omni_ai.pii_answer_purge",
            "schedule": crontab(hour=2, minute=30),
            "options": {"expires": 4 * 3600},
        },
        # S7 review: unanswered-question text older than OMNI_AI_QUESTION_RETENTION_DAYS is
        # cleared every day at 02:30 UTC; dropped if not started by 08:30 (the next one is due).
        "ai-question-purge": {
            "task": "omni_ai.ai_question_purge",
            "schedule": crontab(hour=2, minute=30),
            "options": {"expires": 6 * 3600},
        },
    },
)


@before_task_publish.connect  # type: ignore[untyped-decorator]
def _stamp_enqueued_at(headers: dict[str, Any] | None = None, **_kwargs: Any) -> None:
    """Stamp publish timestamp on every Celery task so queue age is measurable (G2)."""
    if isinstance(headers, dict) and "enqueued_at" not in headers:
        headers["enqueued_at"] = time.time()


@worker_ready.connect  # type: ignore[untyped-decorator]
def _on_worker_ready(sender: Any = None, **_kwargs: Any) -> None:
    from app.worker_health import start_heartbeat_loop

    start_heartbeat_loop(sender)


@worker_shutting_down.connect  # type: ignore[untyped-decorator]
def _on_worker_shutting_down(**_kwargs: Any) -> None:
    from app.worker_health import stop_heartbeat_loop

    stop_heartbeat_loop()


@celery_app.task(name="omni_ai.ping")  # type: ignore[untyped-decorator]
def ping() -> dict[str, str]:
    return {"status": "pong"}
