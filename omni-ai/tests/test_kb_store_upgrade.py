"""Phase 11 H2: Existing stores keep syncing when program-owned columns expand."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.kb.columns import ColumnConfig
from app.kb.ingest import load_table
from app.kb.parsing import COLUMNS_FIXED_MESSAGE, ParseError, Table
from app.kb.stores import MAGENTO_COLUMNS, PRODUCT_FACT_COLUMNS
from app.kb.sync import claim_due_sources, run_store_sync
from app.models import KbRow, KbSource

OLD_MAGENTO_COLUMNS = [
    "sku",
    "name",
    "price",
    "currency",
    "description",
    "url",
    "image",
    "in_stock",
]


def test_h2_existing_store_syncs_after_column_expansion_and_auto_schedules_once(
    db: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    """H2: a store saved with the old 8-column schema must be auto-claimed once by
    claim_due_sources, sync cleanly into the expanded columns while keeping user options,
    and not re-trigger an upgrade sync once updated."""
    now = datetime.now(UTC)
    old_config = ColumnConfig(embedding_columns=["name", "description"])
    source = KbSource(
        account_id=8801,
        kind="magento",
        name="Legacy Store",
        structured=True,
        periodic_sync=True,
        columns=OLD_MAGENTO_COLUMNS,
        column_config=old_config.model_dump(),
        options={
            "base_url": "https://shop.example.test",
            "store_view": "ar",
            "exclude_out_of_stock": True,
            "sync_interval_minutes": 60,
        },
        sync_status="synced",
        synced_at=now - timedelta(minutes=5),
        next_sync_at=now + timedelta(hours=5),  # NOT due on normal schedule yet
    )
    db.add(source)
    db.flush()
    load_table(
        db,
        source,
        Table(
            columns=OLD_MAGENTO_COLUMNS,
            rows=[
                {
                    "sku": "OLD-1",
                    "name": "موبايل زورفان نوفا 17",
                    "price": "25000",
                    "currency": "EGP",
                    "description": "شاشة اوليد",
                    "url": "https://shop.example.test/nova-17",
                    "image": "",
                    "in_stock": "true",
                }
            ],
        ),
        config=old_config,
    )
    db.commit()

    # 1. Even though next_sync_at is 5 hours away, claim_due_sources claims it for upgrade
    tasks = claim_due_sources(db, now)
    assert len(tasks) == 1
    assert tasks[0].target_id == source.id
    db.commit()

    # 2. Run the store sync with the expanded MAGENTO_COLUMNS
    new_row: dict[str, Any] = {
        "sku": "NEW-1",
        "name": "موبايل زورفان نوفا 17 256 جيجا اسود",
        "price": "25500",
        "currency": "EGP",
        "description": "شاشة اوليد 256 جيجا",
        "url": "https://shop.example.test/nova-17",
        "image": "",
        "in_stock": "true",
        "brand": "zorvan",
        "item_type": "phone",
        "model": "nova 17",
        "storage": "256gb",
        "ram": "",
        "color": "black",
        "size": "",
        "is_accessory": "false",
        "accessory_for_model": "",
        "search_text": "موبايل زورفان نوفا 17 256 جيجا اسود zorvan nova 17",
    }

    monkeypatch.setattr(
        "app.kb.sync._store_table",
        lambda _src, _opts, **_kw: Table(columns=list(MAGENTO_COLUMNS), rows=[new_row]),
    )
    run_store_sync(db, tasks[0].id, production=False)

    db.refresh(source)
    assert source.sync_status == "synced", f"Expected synced, got {source.sync_error}"
    assert source.sync_error is None
    assert set(PRODUCT_FACT_COLUMNS).issubset(set(source.columns or []))
    # User settings preserved
    assert source.options["store_view"] == "ar"
    assert source.options["exclude_out_of_stock"] is True

    rows = list(db.scalars(select(KbRow).where(KbRow.kb_source_id == source.id)).all())
    assert len(rows) == 1
    assert rows[0].cols["brand"] == "zorvan"
    assert rows[0].cols["storage"] == "256gb"

    # 3. Subsequent beat does NOT claim it again before next_sync_at
    assert claim_due_sources(db, now + timedelta(minutes=1)) == []


def test_h2_file_source_still_rejects_mismatched_columns(db: Session) -> None:
    """User-uploaded file sources keep fixed column validation."""
    cfg = ColumnConfig(embedding_columns=["title"])
    source = KbSource(
        account_id=8802,
        kind="file",
        name="Products CSV",
        structured=True,
        columns=["sku", "title"],
        column_config=cfg.model_dump(),
        options={},
        sync_status="synced",
    )
    db.add(source)
    db.flush()

    with pytest.raises(ParseError, match=COLUMNS_FIXED_MESSAGE[:20]):
        load_table(
            db,
            source,
            Table(
                columns=["sku", "title", "extra"],
                rows=[{"sku": "1", "title": "A", "extra": "x"}],
            ),
            config=cfg,
        )
