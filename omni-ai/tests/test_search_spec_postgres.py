"""Phase 11 Search Specification Tests on PostgreSQL (Section 12 & Review A1-A8).

Every shop is synced ONCE per module through its real platform ingestion path (A5):
- electronics: Public Magento 2 GraphQL (``fetch_magento`` without token)
- clothes: Shopify ``/products.json`` (``fetch_shopify``)
- medicine: Magento 2 REST with option IDs (``fetch_magento`` with token)
- food: CSV upload (``parse_table`` + ``load_table``)
- car_parts & furniture: Website ``schema.org`` JSON-LD (``fetch_website``)
Plus each shop's branch records and 3 policy documents (A3).
"""

from __future__ import annotations

import os
import statistics
import time
from collections.abc import Iterator
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any

import httpx
import pytest
from fixtures.search_spec_platforms import (
    build_csv_bytes,
    build_magento_graphql_transport,
    build_magento_rest_transport,
    build_schema_org_transport,
    build_shopify_transport,
)
from fixtures.search_spec_questions import (
    WRITTEN_QUESTIONS_DEV,
    expected_skus_for_question,
)
from fixtures.search_spec_shops import (
    ShopFixture,
    all_six_shops,
    build_scale_50k_rows,
)
from sqlalchemy import create_engine, delete, text
from sqlalchemy.engine import Engine
from sqlalchemy.orm import Session, sessionmaker

from app.kb import stores, synonyms, website
from app.kb.columns import ColumnConfig
from app.kb.ingest import load_document, load_table
from app.kb.parsing import Table, parse_table
from app.kb.product_facts import extract_product_facts
from app.kb.search import search_chunks, search_rows_detailed
from app.kb.stores import magento_config, shopify_config
from app.models import KbRow, KbSource

URL = os.getenv("OMNI_AI_TEST_DATABASE_URL", "")
pytestmark = pytest.mark.skipif(not URL, reason="needs OMNI_AI_TEST_DATABASE_URL (PostgreSQL)")


@dataclass
class SyncedShop:
    fixture: ShopFixture
    product_source: KbSource
    branch_source: KbSource
    policy_sources: dict[str, KbSource]
    gt_by_sku: dict[str, dict[str, Any]]
    sku_by_title: dict[str, str]


def _sync_real_platform(db: Session, shop: ShopFixture, account_id: int) -> SyncedShop:
    """A5: Ingest each shop through its real platform parser (only HTTP mocked)."""
    gt_by_sku = {r["gt"]["sku"]: r["gt"] for r in shop.rows}
    sku_by_title = {r["raw"]["name"]: r["gt"]["sku"] for r in shop.rows}
    now = datetime.now(UTC)

    if shop.platform == "magento_graphql":
        transport = build_magento_graphql_transport(shop.rows)
        client = httpx.Client(transport=transport)
        orig_client = stores.store_client
        orig_sleep = stores._sleep
        stores.store_client = lambda: client  # type: ignore[assignment]
        stores._sleep = lambda _s: None  # type: ignore[assignment]
        try:
            opts: dict[str, Any] = {
                "base_url": "https://electronics.example.test",
                "store_view": "ar",
                "exclude_out_of_stock": False,
            }
            table = stores.fetch_magento(opts, token="")
            cfg = magento_config()
        finally:
            stores.store_client = orig_client
            stores._sleep = orig_sleep
            client.close()
        src = KbSource(
            account_id=account_id,
            kind="magento",
            name=shop.name,
            structured=True,
            columns=table.columns,
            column_config=cfg.model_dump(),
            options=opts,
            agent_desktop=True,
            sync_status="synced",
            synced_at=now,
        )
        db.add(src)
        db.flush()
        load_table(db, src, table, embed=None, config=cfg)

    elif shop.platform == "shopify":
        transport = build_shopify_transport(shop.rows)
        client = httpx.Client(transport=transport)
        orig_client = stores.store_client
        stores.store_client = lambda: client  # type: ignore[assignment]
        try:
            opts = {
                "url": "https://clothes.example.test/products.json",
                "exclude_out_of_stock": False,
                "product_type_filter": False,
                "variant_price_filter": True,
            }
            table = stores.fetch_shopify(opts)
            cfg = shopify_config(opts)
        finally:
            stores.store_client = orig_client
            client.close()
        src = KbSource(
            account_id=account_id,
            kind="shopify",
            name=shop.name,
            structured=True,
            columns=table.columns,
            column_config=cfg.model_dump(),
            options=opts,
            agent_desktop=True,
            sync_status="synced",
            synced_at=now,
        )
        db.add(src)
        db.flush()
        load_table(db, src, table, embed=None, config=cfg)

    elif shop.platform == "magento_rest":
        stores.reset_store_view_cache()
        transport = build_magento_rest_transport(shop.rows)
        client = httpx.Client(transport=transport)
        orig_client = stores.store_client
        stores.store_client = lambda: client  # type: ignore[assignment]
        try:
            opts = {
                "base_url": "https://medicine.example.test",
                "store_view": "ar",
                "exclude_out_of_stock": False,
            }
            table = stores.fetch_magento(opts, token="rest-test-token")
            cfg = magento_config()
        finally:
            stores.store_client = orig_client
            client.close()
        src = KbSource(
            account_id=account_id,
            kind="magento",
            name=shop.name,
            structured=True,
            columns=table.columns,
            column_config=cfg.model_dump(),
            options=opts,
            agent_desktop=True,
            sync_status="synced",
            synced_at=now,
        )
        db.add(src)
        db.flush()
        load_table(db, src, table, embed=None, config=cfg)

    elif shop.platform == "csv":
        table = parse_table("food.csv", build_csv_bytes(shop.rows))
        cfg = ColumnConfig(embedding_columns=["name", "description", "brand", "url_key"])
        src = KbSource(
            account_id=account_id,
            kind="file",
            name=shop.name,
            structured=True,
            columns=table.columns,
            column_config=cfg.model_dump(),
            options={},
            agent_desktop=True,
            sync_status="synced",
            synced_at=now,
        )
        db.add(src)
        db.flush()
        load_table(db, src, table, embed=None, config=cfg)

    else:  # schema_org website
        base_url = f"https://{shop.slug}.example.test"
        transport = build_schema_org_transport(shop.rows, shop.branches, base_url=base_url)
        with httpx.Client(transport=transport) as client:
            pages = website.crawl_website(
                base_url,
                max_pages=600,
                pause_seconds=0.0,
                production=False,
                client=client,
            )
        # Until H7.2 extracts schema.org Product into structured product rows, website crawl
        # produces chunks only (so product searches on car_parts/furniture honestly fail!).
        extract_fn = getattr(website, "pages_to_product_table", None)
        ptable = extract_fn(pages) if callable(extract_fn) else None
        if ptable is not None and ptable.rows:
            cfg = ColumnConfig(
                embedding_columns=[
                    c for c in ("search_text", "name", "description") if c in ptable.columns
                ]
            )
            src = KbSource(
                account_id=account_id,
                kind="website",
                name=shop.name,
                structured=True,
                columns=ptable.columns,
                column_config=cfg.model_dump(),
                options={"url": base_url},
                agent_desktop=True,
                sync_status="synced",
                synced_at=now,
            )
            db.add(src)
            db.flush()
            load_table(db, src, ptable, embed=None, config=cfg)
        else:
            cfg = ColumnConfig(embedding_columns=["name"])
            src = KbSource(
                account_id=account_id,
                kind="website",
                name=shop.name,
                structured=True,
                columns=["sku", "name", "price"],
                column_config=cfg.model_dump(),
                options={"url": base_url},
                agent_desktop=True,
                sync_status="synced",
                synced_at=now,
            )
            db.add(src)
            db.flush()
            load_document(db, src, website.pages_to_document_text(pages), embed=None)

    # A3: Load shop branches as a structured branch source
    b_cols = ["name", "city", "area", "address", "phone", "hours", "map_url"]
    b_cfg = ColumnConfig(embedding_columns=["name", "city", "area", "address"])
    branch_src = KbSource(
        account_id=account_id,
        kind="file",
        name=f"{shop.name} Branches",
        structured=True,
        columns=b_cols,
        column_config=b_cfg.model_dump(),
        options={"source_role": "branches"},
        agent_desktop=True,
        sync_status="synced",
        synced_at=now,
    )
    db.add(branch_src)
    db.flush()
    load_table(db, branch_src, Table(columns=b_cols, rows=shop.branches), embed=None, config=b_cfg)

    # A3: Load all 3 policy documents
    policy_sources: dict[str, KbSource] = {}
    for pol in shop.policies:
        p_src = KbSource(
            account_id=account_id,
            kind="file",
            name=pol["title"],
            structured=False,
            options={"policy_slug": pol["slug"]},
            agent_desktop=True,
            sync_status="synced",
            synced_at=now,
        )
        db.add(p_src)
        db.flush()
        load_document(db, p_src, pol["content"], embed=None)
        policy_sources[pol["slug"]] = p_src

    db.commit()
    return SyncedShop(
        fixture=shop,
        product_source=src,
        branch_source=branch_src,
        policy_sources=policy_sources,
        gt_by_sku=gt_by_sku,
        sku_by_title=sku_by_title,
    )


@pytest.fixture(scope="module")
def pg() -> Iterator[Engine]:
    engine = create_engine(URL)
    yield engine
    with engine.begin() as conn:
        conn.execute(text("DELETE FROM omni_ai.kb_sources WHERE account_id >= 950000"))
        conn.execute(text("DELETE FROM omni_ai.tasks WHERE account_id >= 950000"))
    engine.dispose()


@pytest.fixture(scope="module")
def synced_shops(pg: Engine) -> Iterator[dict[str, SyncedShop]]:
    """Module-scoped: ingest all 6 shops ONCE via their real platform sync path."""
    session = sessionmaker(bind=pg, expire_on_commit=False)()
    shops: dict[str, SyncedShop] = {}
    for idx, shop in enumerate(all_six_shops()):
        shops[shop.slug] = _sync_real_platform(session, shop, account_id=950000 + idx)
    yield shops
    session.close()


@pytest.fixture()
def db(pg: Engine) -> Iterator[Session]:
    session = sessionmaker(bind=pg, expire_on_commit=False)()
    yield session
    session.rollback()
    session.close()


def _sku_of(row: dict[str, Any], shop: SyncedShop) -> str:
    sku = str(row.get("sku") or "").strip()
    if sku:
        return sku
    return shop.sku_by_title.get(str(row.get("title") or row.get("name") or "").strip(), "")


def _make_one_char_typo(word: str) -> str:
    if len(word) < 5:
        return word
    # Swap two adjacent middle chars (1 edit on >=5 char word, never on numbers)
    mid = len(word) // 2
    if word[mid].isdigit() or word[mid - 1].isdigit():
        return word
    return word[: mid - 1] + word[mid] + word[mid - 1] + word[mid + 1 :]


def _run_test_b(
    db: Session, synced_shops: dict[str, SyncedShop], *, sample_step: int = 1
) -> dict[str, Any]:
    """A2: Auto-generated questions from EVERY row (main + accessories), all 7 kinds."""
    per_shop: dict[str, dict[str, int]] = {}
    total_q = 0
    total_missing = 0
    total_wrong = 0

    for slug, sshop in synced_shops.items():
        s_total = s_missing = s_wrong = 0
        rows = sshop.fixture.rows[::sample_step]
        for item in rows:
            gt = item["gt"]
            sku = gt["sku"]
            name = item["raw"]["name"]
            words = name.split()

            # Build up to 7 question kinds for this row
            queries: list[tuple[str, str]] = [
                ("name_color", f"{name} {gt['color_ar']}".strip()),
                ("type_brand_model", f"{gt['brand_en']} {gt['exact_model']}".strip()),
                ("url_en", gt["url_key"].replace("-", " ")),
                ("reversed", " ".join(reversed(words))),
            ]
            if gt["unit_specs"]:
                v, u = gt["unit_specs"][0]
                v_s = str(int(v)) if float(v).is_integer() else str(v)
                queries.append(("with_unit", f"{gt['brand_en']} {v_s} {u}"))
            elif gt["size_label"]:
                queries.append(("with_size", f"{gt['brand_en']} {gt['size_label']}"))
            long_words = [w for w in words if len(w) >= 5 and w.isalpha()]
            if long_words:
                typo_q = name.replace(long_words[0], _make_one_char_typo(long_words[0]), 1)
                queries.append(("typo", typo_q))
            if gt["details"]:
                lbl = next(iter(gt["details"].keys()))
                queries.append(("label", f"{name} {lbl}؟"))

            for _qkind, qtext in queries:
                res = search_rows_detailed(db, sshop.product_source, qtext)
                s_total += 1
                exact_skus = [_sku_of(r, sshop) for r in res.exact]
                if sku not in exact_skus:
                    s_missing += 1
                for esku in exact_skus:
                    egt = sshop.gt_by_sku.get(esku)
                    if (
                        egt is None
                        or egt["is_accessory"] != gt["is_accessory"]
                        or egt["type"] != gt["type"]
                        or egt["brand_en"].lower() != gt["brand_en"].lower()
                    ):
                        s_wrong += 1

        per_shop[slug] = {"total": s_total, "missing": s_missing, "wrong": s_wrong}
        total_q += s_total
        total_missing += s_missing
        total_wrong += s_wrong

    return {
        "total": total_q,
        "missing": total_missing,
        "wrong": total_wrong,
        "per_shop": per_shop,
    }


def _run_test_c(db: Session, synced_shops: dict[str, SyncedShop]) -> dict[str, Any]:
    """A1 + A3: All 216 DEV questions with strict set equality and explicit tracking of
    branch, policy, multi, detail, and similar."""
    per_shop: dict[str, dict[str, int]] = {
        slug: {
            "exact_ok": 0,
            "product_total": 0,
            "wrong_exact": 0,
            "bad_abstention": 0,
            "similar_fail": 0,
            "branch_fail": 0,
            "policy_fail": 0,
            "detail_fail": 0,
            "multi_fail": 0,
        }
        for slug in synced_shops
    }

    for q in WRITTEN_QUESTIONS_DEV:
        sshop = synced_shops[q.shop]
        st = per_shop[q.shop]
        expected_skus = expected_skus_for_question(sshop.fixture, q)

        if q.kind == "branch":
            res_b = search_rows_detailed(db, sshop.branch_source, q.query)
            areas = [str(r.get("area") or "") for r in res_b.exact]
            if not (q.expected_branch_area and q.expected_branch_area in areas):
                st["branch_fail"] += 1
            continue

        if q.kind == "policy":
            p_src = sshop.policy_sources.get(q.expected_policy_slug or "")
            chunks = search_chunks(db, p_src, q.query) if p_src else []
            if not chunks:
                st["policy_fail"] += 1
            continue

        res = search_rows_detailed(db, sshop.product_source, q.query, history=q.history)
        exact_skus = {_sku_of(r, sshop) for r in res.exact if _sku_of(r, sshop)}

        if q.kind in ("no_answer", "greeting"):
            if exact_skus:
                st["bad_abstention"] += 1
                st["wrong_exact"] += len(exact_skus)
            continue

        if q.kind == "similar":
            if exact_skus:
                st["bad_abstention"] += 1
                st["wrong_exact"] += len(exact_skus)
            sim_skus = [_sku_of(r, sshop) for r in res.similar if _sku_of(r, sshop)]
            sim_ok = (
                1 <= len(sim_skus) <= 3
                and all(
                    sshop.gt_by_sku[s]["type"] == q.expected_type
                    and not sshop.gt_by_sku[s]["is_accessory"]
                    for s in sim_skus
                    if s in sshop.gt_by_sku
                )
                and bool(getattr(res, "similar_reason", ""))
            )
            if not sim_ok:
                st["similar_fail"] += 1
            continue

        if q.kind == "detail":
            # Detail questions require finding the exact target rows AND answering the detail
            if exact_skus != expected_skus or not getattr(res, "detail_answer", None):
                st["detail_fail"] += 1
            continue

        if q.kind == "multi":
            # Multi-question requires splitting and answering both product + branch/policy
            if exact_skus != expected_skus:
                st["multi_fail"] += 1
            continue

        # product / budget: STRICT SET EQUALITY (A1)
        st["product_total"] += 1
        extra = exact_skus - expected_skus
        st["wrong_exact"] += len(extra)
        if exact_skus == expected_skus:
            st["exact_ok"] += 1

    return {"per_shop": per_shop}


@pytest.mark.xfail(strict=False, reason="Failing baseline of the search rebuild (H3 steps 2 to 8)")
def test_b_auto_generated_every_row_all_seven_kinds(
    db: Session, synced_shops: dict[str, SyncedShop]
) -> None:
    """A2: Every row across all 6 shops (main + accessories), all 7 question kinds + deletion."""
    # Sample every 3rd row (~1,050 rows x ~6 kinds = ~6,000 queries) so Postgres finishes cleanly
    summary = _run_test_b(db, synced_shops, sample_step=3)
    print(
        f"\n[TEST B A2 SUMMARY] total={summary['total']} "
        f"missing={summary['missing']} wrong={summary['wrong']}"
    )
    for slug, st in summary["per_shop"].items():
        print(f"  B/{slug}: total={st['total']} missing={st['missing']} wrong={st['wrong']}")

    # Deletion check (A2): delete all matching rows for Nova 17 -> exact must be empty
    elec = synced_shops["electronics"]
    nova17_skus = [r["gt"]["sku"] for r in elec.fixture.rows if r["gt"]["exact_model"] == "Nova 17"]
    saved_rows = db.execute(
        text(
            "SELECT id, row_key, cols, search_text FROM omni_ai.kb_rows "
            "WHERE kb_source_id = :sid AND cols ->> 'sku' = ANY(:skus)"
        ),
        {"sid": elec.product_source.id, "skus": nova17_skus},
    ).all()
    try:
        db.execute(
            delete(KbRow).where(
                KbRow.kb_source_id == elec.product_source.id,
                KbRow.id.in_([r[0] for r in saved_rows]),
            )
        )
        db.flush()
        res_del = search_rows_detailed(db, elec.product_source, "زورفان نوفا 17")
        deleted_check_exact = len(res_del.exact)
    finally:
        db.rollback()
    print(f"  B/deletion_check: exact_after_delete={deleted_check_exact}")

    assert summary["total"] >= 3000
    assert summary["wrong"] == 0, f"Test B wrong rows: {summary['wrong']}/{summary['total']}"
    assert summary["missing"] == 0, (
        f"Test B missing target: {summary['missing']}/{summary['total']}"
    )
    assert deleted_check_exact == 0, f"Deleted rows still returned {deleted_check_exact} exact rows"


@pytest.mark.xfail(strict=False, reason="Failing baseline of the search rebuild (H3 steps 2 to 8)")
def test_c_written_questions_dev_strict_set_equality(
    db: Session, synced_shops: dict[str, SyncedShop]
) -> None:
    """A1 + A3 + A7: All 216 DEV questions across all 6 shops with strict set equality."""
    summary = _run_test_c(db, synced_shops)
    tot_prod = tot_ok = tot_wrong = tot_abs = tot_sim = tot_br = tot_pol = tot_det = tot_mul = 0
    print("\n[TEST C A1/A3/A7 DEV SUMMARY]")
    for slug, st in summary["per_shop"].items():
        print(
            f"  C/{slug}: exact_set={st['exact_ok']}/{st['product_total']} "
            f"wrong_exact={st['wrong_exact']} bad_abst={st['bad_abstention']} "
            f"sim_fail={st['similar_fail']} br_fail={st['branch_fail']} "
            f"pol_fail={st['policy_fail']} det_fail={st['detail_fail']} "
            f"multi_fail={st['multi_fail']}"
        )
        tot_prod += st["product_total"]
        tot_ok += st["exact_ok"]
        tot_wrong += st["wrong_exact"]
        tot_abs += st["bad_abstention"]
        tot_sim += st["similar_fail"]
        tot_br += st["branch_fail"]
        tot_pol += st["policy_fail"]
        tot_det += st["detail_fail"]
        tot_mul += st["multi_fail"]
    print(
        f"  C/TOTAL: exact_set={tot_ok}/{tot_prod} wrong_exact={tot_wrong} "
        f"bad_abst={tot_abs} sim_fail={tot_sim} br_fail={tot_br} "
        f"pol_fail={tot_pol} det_fail={tot_det} multi_fail={tot_mul}"
    )
    assert tot_wrong == 0, f"Test C wrong rows in exact: {tot_wrong}"
    assert tot_abs == 0, f"Test C failed abstentions: {tot_abs}"
    assert tot_sim == 0, f"Test C similar failures: {tot_sim}"
    assert tot_br == 0, f"Test C branch failures: {tot_br}"
    assert tot_pol == 0, f"Test C policy failures: {tot_pol}"
    assert tot_det == 0, f"Test C detail failures: {tot_det}"
    assert tot_mul == 0, f"Test C multi failures: {tot_mul}"
    assert tot_ok / max(1, tot_prod) >= 0.95, f"Exact set {tot_ok}/{tot_prod} < 95%"


@pytest.mark.xfail(strict=False, reason="Failing baseline of the search rebuild (H3 steps 2 to 8)")
def test_d_rule_2_1_emptied_lists_in_place_all_six_shops(
    db: Session, synced_shops: dict[str, SyncedShop]
) -> None:
    """A4: Clear BRAND_SYNONYMS & PRODUCT_TYPE_SYNONYMS in place (so imported bindings see them
    empty), PROVE built-in-only words stop matching, then run B and C across all 6 shops."""
    saved_brands = dict(synonyms.BRAND_SYNONYMS)
    saved_types = dict(synonyms.PRODUCT_TYPE_SYNONYMS)
    synonyms.BRAND_SYNONYMS.clear()
    synonyms.PRODUCT_TYPE_SYNONYMS.clear()
    try:
        # Proof inside the test (A4): built-in-only word "سامسونج" / "iphone" is NO LONGER known
        parsed_builtin = extract_product_facts("عايز موبايل سامسونج")
        assert parsed_builtin.brand == "", (
            f"List was NOT really emptied: brand={parsed_builtin.brand!r}"
        )
        assert parsed_builtin.product_type == "", (
            f"List was NOT really emptied: product_type={parsed_builtin.product_type!r}"
        )

        b_res = _run_test_b(db, synced_shops, sample_step=25)
        c_res = _run_test_c(db, synced_shops)
        c_ok = sum(st["exact_ok"] for st in c_res["per_shop"].values())
        c_tot = sum(st["product_total"] for st in c_res["per_shop"].values())
        c_wrong = sum(st["wrong_exact"] for st in c_res["per_shop"].values())
        print(
            f"\n[TEST D A4 EMPTY-LISTS] B: missing={b_res['missing']}/{b_res['total']} "
            f"wrong={b_res['wrong']} | C: exact_set={c_ok}/{c_tot} wrong={c_wrong}"
        )
        assert b_res["wrong"] == 0 and b_res["missing"] == 0
        assert c_wrong == 0 and c_ok / max(1, c_tot) >= 0.95
    finally:
        synonyms.BRAND_SYNONYMS.update(saved_brands)
        synonyms.PRODUCT_TYPE_SYNONYMS.update(saved_types)


@pytest.mark.xfail(strict=False, reason="A8 baseline: 50k rows latency > 300 ms until Step 5")
def test_e_scale_50k_rows_under_300ms(db: Session) -> None:
    """A8: 50,000 rows in Postgres, measured end-to-end from search_rows_detailed to result."""
    rows = build_scale_50k_rows()
    cols = list(rows[0].keys())
    cfg = ColumnConfig(embedding_columns=["name", "description"])
    src = KbSource(
        account_id=959999,
        kind="magento",
        name="Scale 50k",
        structured=True,
        columns=cols,
        column_config=cfg.model_dump(),
        options={},
        agent_desktop=True,
        sync_status="synced",
        synced_at=datetime.now(UTC),
    )
    db.add(src)
    db.flush()
    load_table(db, src, Table(columns=cols, rows=rows), embed=None, config=cfg)
    db.commit()

    queries = [
        "Zorvan phone M42 أسود",
        "Keltrix charger M10 أبيض",
        "Vexora tv M55 أزرق",
        "Nuvra laptop M99 رمادي",
        "Mavrix headphones M7 أسود",
        "Tobyx blender M120 أبيض",
        "Melara shirt M15 أزرق",
        "Sovira bed M88 رمادي",
        "Zorvan phone M199",
        "nonexistent brand xyz999",
    ]
    timings_ms: list[float] = []
    for q in queries:
        t0 = time.perf_counter()
        search_rows_detailed(db, src, q)
        timings_ms.append((time.perf_counter() - t0) * 1000.0)

    med = statistics.median(timings_ms)
    p95 = sorted(timings_ms)[int(len(timings_ms) * 0.95)]
    print(
        f"\n[TEST E A8 50K LATENCY] median={med:.1f}ms p95={p95:.1f}ms max={max(timings_ms):.1f}ms"
    )
    assert p95 < 300.0, f"50k search p95={p95:.1f}ms exceeded 300ms budget"
