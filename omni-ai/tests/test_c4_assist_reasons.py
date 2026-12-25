"""Phase 11 C4: Self-explaining Agent Assist suggestions.

Tests:
- Distinguishes no_kb_sources vs no_agent_desktop_sources (with first_source_id) vs no_kb_source
- Adding/sharing/syncing a KB source invalidates cached no_source suggestions
- Exhaustive parity: every reason emitted by app/assist/drafts.py has its own distinct text
  in AgentAssistCard.tsx, en.json, and ar.json (none falls into a generic fallback)
"""

from __future__ import annotations

import json
import re
from datetime import UTC, datetime
from pathlib import Path

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.assist.drafts import (
    ALL_ASSIST_REASONS,
    NO_AGENT_DESKTOP_SOURCES,
    NO_KB_SOURCES,
    NO_SOURCE,
    _no_source_response,
    invalidate_no_source_suggestions,
)
from app.models import AssistSuggestion, KbSource


def test_no_source_response_distinguishes_kb_states(db: Session) -> None:
    account_id = 7101

    # 1. No synced sources at all
    assert _no_source_response(db, account_id) == {
        "status": "skipped",
        "reason": NO_KB_SOURCES,
    }

    # 2. Synced source exists, but agent_desktop=False
    src = KbSource(
        account_id=account_id,
        kind="magento",
        name="Store Catalogue",
        structured=True,
        options={},
        agent_desktop=False,
        sync_status="synced",
        synced_at=datetime.now(UTC),
    )
    db.add(src)
    db.commit()
    res = _no_source_response(db, account_id)
    assert res == {
        "status": "skipped",
        "reason": NO_AGENT_DESKTOP_SOURCES,
        "first_source_id": src.id,
    }

    # 3. Shared with Agent Desktop -> regular no_kb_source
    src.agent_desktop = True
    db.commit()
    assert _no_source_response(db, account_id) == {
        "status": "skipped",
        "reason": NO_SOURCE,
    }


def test_invalidate_no_source_suggestions_clears_only_no_source_rows(db: Session) -> None:
    account_id = 7102
    s_no = AssistSuggestion(
        account_id=account_id,
        conversation_id=1,
        mode="on_demand",
        last_customer_message_id=10,
        status="no_source",
        reason=NO_SOURCE,
    )
    s_ready = AssistSuggestion(
        account_id=account_id,
        conversation_id=1,
        mode="on_demand",
        last_customer_message_id=11,
        status="ready",
        text="Existing draft",
    )
    db.add_all([s_no, s_ready])
    db.commit()

    removed = invalidate_no_source_suggestions(db, account_id)
    db.commit()
    assert removed == 1
    remaining = list(
        db.scalars(select(AssistSuggestion).where(AssistSuggestion.account_id == account_id))
    )
    assert [r.id for r in remaining] == [s_ready.id]


def test_every_server_assist_reason_has_distinct_localized_ui_text() -> None:
    """C4 rule: fail if any reason drafts.py can emit falls into the generic fallback."""
    repo_root = Path(__file__).resolve().parents[2]
    drafts_src = (repo_root / "omni-ai" / "app" / "assist" / "drafts.py").read_text(
        encoding="utf-8"
    )
    card_src = (
        repo_root / "omni-web" / "src" / "modules" / "inbox" / "AgentAssistCard.tsx"
    ).read_text(encoding="utf-8")

    # Every literal _not("...", "reason") and _fail(db, row, "reason") must be in ALL_ASSIST_REASONS
    found_reasons = set(re.findall(r'_not\("[^"]+",\s*"([a-z_]+)"\)', drafts_src))
    found_reasons |= set(re.findall(r'_fail\(db,\s*row,\s*"([a-z_]+)"\)', drafts_src))
    missing_from_const = found_reasons - set(ALL_ASSIST_REASONS)
    assert not missing_from_const, f"Add to ALL_ASSIST_REASONS: {missing_from_const}"

    # Verify every reason in ALL_ASSIST_REASONS has a mapping in ASSIST_REASON_KEYS
    m_map = re.search(
        r"export const ASSIST_REASON_KEYS:\s*Record<string, string>\s*=\s*\{(.*?)\};",
        card_src,
        re.S,
    )
    assert m_map, "ASSIST_REASON_KEYS not found in AgentAssistCard.tsx"
    entries = dict(re.findall(r"([a-z_]+):\s*'([^']+)'", m_map.group(1)))

    for locale in ("en.json", "ar.json"):
        data = json.loads(
            (repo_root / "omni-web" / "src" / "locales" / locale).read_text(encoding="utf-8")
        )
        seen_texts: dict[str, str] = {}
        for reason in ALL_ASSIST_REASONS:
            assert reason in entries, f"Reason {reason!r} missing from ASSIST_REASON_KEYS"
            key_path = entries[reason]
            assert key_path != "inbox.assist.unavailable", (
                f"Reason {reason!r} falls into generic unavailable text"
            )
            node: object = data
            for part in key_path.split("."):
                assert isinstance(node, dict) and part in node, (
                    f"Missing key {key_path} in {locale}"
                )
                node = node[part]
            assert isinstance(node, str) and node.strip(), f"Empty text for {key_path} in {locale}"
            seen_texts[reason] = node
        # Every reason has its own distinct text
        assert len(set(seen_texts.values())) == len(ALL_ASSIST_REASONS), (
            f"Duplicate reason messages in {locale}"
        )
