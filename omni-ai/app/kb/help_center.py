"""The help centre as a Knowledge Base source. omni-core hands out only the published articles
marked for customers, so an article for the team never reaches an answer."""

from datetime import UTC, datetime, timedelta

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.config import get_settings
from app.core_client import CoreUnavailable, OmniCoreClient
from app.kb.parsing import ParseError
from app.models import KbSource

KIND = "help_center"
NAME = "Help center"
# The safety net; omni-core also asks for a sync when an article changes.
INTERVAL = timedelta(minutes=15)


def find(db: Session, account_id: int) -> KbSource | None:
    return db.scalar(
        select(KbSource).where(KbSource.account_id == account_id, KbSource.kind == KIND)
    )


def new_source(account_id: int) -> KbSource:
    return KbSource(
        account_id=account_id,
        kind=KIND,
        name=NAME,
        structured=False,
        options={},
        periodic_sync=True,
        agent_desktop=True,
        next_sync_at=datetime.now(UTC),
    )


def document(account_id: int, core: OmniCoreClient | None = None) -> str:
    """Every article as one document: its title, its public address when it has one, its words.
    omni-core hands them out in batches."""
    client = core or OmniCoreClient(get_settings())
    parts: list[str] = []
    after: int | None = None
    while True:
        try:
            answer = client.get(
                "/help_articles",
                account_id=account_id,
                params={"after_id": after} if after else None,
                timeout=30.0,
            )
        except CoreUnavailable as exc:
            raise ParseError("The help center could not be read; try again") from exc
        if answer.status_code != 200:
            raise ParseError("The help center could not be read; try again")
        data = answer.json()
        parts.extend(
            "\n".join(part for part in (a["title"], a.get("url"), a["text"]) if part)
            for a in data["articles"]
        )
        after = data.get("next")
        if not after:
            return "\n\n".join(parts)
