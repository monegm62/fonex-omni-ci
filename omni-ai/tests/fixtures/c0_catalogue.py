"""Synthetic 1,000+ product catalogue & 120 benchmark questions for Phase 11 C0.7.

Written BEFORE search tuning (test-first). All product names, brands, SKUs, and questions
are invented synthetic fixtures (no real store names, customer texts, or phone numbers).
Split strictly into:
- 80 development questions (`DEV_QUESTIONS`)
- 40 held-out questions (`HELD_OUT_QUESTIONS`), never inspected while tuning.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any


@dataclass(frozen=True)
class BenchmarkQuestion:
    qid: str
    query: str
    # Expected SKU prefix / set of acceptable top-1 SKUs; empty set means "must return nothing".
    expected_skus: frozenset[str]
    history: tuple[str, ...] = ()
    # True when multiple variants legitimately match (e.g. "S26 Ultra" with no storage/color).
    multi_variant: bool = False
    category: str = "exact"


def build_synthetic_catalogue() -> list[dict[str, Any]]:
    """Builds 1,050 diverse products across phones, covers, screen protectors, headphones,
    laptops, TVs, and appliances in Arabic, English, and mixed naming (some messy)."""
    items: list[dict[str, Any]] = []
    idx = 0

    def add(
        sku: str,
        name: str,
        price: float,
        *,
        brand: str = "",
        category: str = "",
        color: str = "",
        storage: str = "",
        ram: str = "",
        in_stock: bool = True,
        desc: str = "",
    ) -> None:
        nonlocal idx
        idx += 1
        items.append(
            {
                "sku": sku,
                "name": name,
                "price": price,
                "currency": "EGP",
                "brand": brand,
                "category": category,
                "color": color,
                "storage": storage,
                "ram": ram,
                "in_stock": in_stock,
                "description": desc,
                "url": f"https://demo-shop.example/p/{sku.lower()}.html",
                "image": f"https://demo-shop.example/img/{sku.lower()}.jpg",
            }
        )

    # 1. Flagship & mid-range smartphones (with storage/RAM/color variants)
    phone_specs = [
        ("SAM-S26U", "Samsung", "سامسونج جلاكسي S26 الترا", "Samsung Galaxy S26 Ultra", 62000),
        ("SAM-S25U", "Samsung", "سامسونج جلاكسي S25 الترا", "Samsung Galaxy S25 Ultra", 54000),
        ("SAM-ZF8", "Samsung", "سامسونج جلاكسي Z Fold8", "Samsung Galaxy Z Fold8", 79000),
        ("SAM-A55", "Samsung", "سامسونج جلاكسي A55 5G", "Samsung Galaxy A55 5G", 19500),
        ("SAM-A35", "Samsung", "سامسونج جلاكسي A35", "Samsung Galaxy A35", 15200),
        ("APL-IP16PM", "Apple", "ابل ايفون 16 برو ماكس", "Apple iPhone 16 Pro Max", 71000),
        ("APL-IP16", "Apple", "ابل ايفون 16", "Apple iPhone 16", 48000),
        ("APL-IP15", "Apple", "ابل ايفون 15", "Apple iPhone 15", 39000),
        ("XIA-14T", "Xiaomi", "شاومي 14T برو", "Xiaomi 14T Pro", 28500),
        ("XIA-RN13", "Xiaomi", "شاومي ريدمي نوت 13 برو", "Xiaomi Redmi Note 13 Pro", 13800),
        ("OPP-R12", "Oppo", "اوبو رينو 12 5G", "Oppo Reno 12 5G", 18900),
        ("RLM-12P", "Realme", "ريلمي 12 برو بلس", "Realme 12 Pro Plus", 17400),
        ("HNR-200", "Honor", "اونر 200 برو", "Honor 200 Pro", 26900),
    ]
    colors = [
        ("BLK", "أسود", "Black"),
        ("WHT", "أبيض", "White"),
        ("TIT", "تيتانيوم", "Titanium"),
        ("BLU", "أزرق", "Blue"),
    ]
    # Add Ultramarine iPhone 16 distractor (reproduces owner's exact bug!)
    add(
        "APL-IP16-128-ULT",
        "Apple iPhone 16 128GB Ultramarine",
        47500,
        brand="Apple",
        category="Smartphones",
        color="Blue",
        storage="128GB",
        ram="8GB",
    )

    for code, brand, ar_name, en_name, base_price in phone_specs:
        for st_idx, (st, rm, delta) in enumerate([("256GB", "12GB", 0), ("512GB", "12GB", 6000)]):
            for c_code, c_ar, c_en in colors:
                sku = f"{code}-{st[:3]}-{c_code}"
                # Mix Arabic, English, and bilingual names like real stores
                if st_idx == 0 and c_code in ("BLK", "TIT"):
                    title = f"موبايل {ar_name} {st} {rm} رام - {c_ar}"
                elif st_idx == 1 and c_code == "BLK":
                    title = f"{en_name} {st} {rm} RAM - {c_en}"
                else:
                    title = f"{ar_name} {st} - {c_ar} ({c_en})"
                add(
                    sku,
                    title,
                    base_price + delta,
                    brand=brand,
                    category="Smartphones",
                    color=c_en,
                    storage=st,
                    ram=rm,
                )

    # 2. Covers & screen protectors FOR those exact phones (must NOT beat the phone!)
    for code, _brand, ar_name, en_name, _ in phone_specs:
        for i, c_ar in enumerate(["شفاف", "أسود", "أزرق", "سيليكون"], start=1):
            add(
                f"COV-{code}-{i}",
                f"جراب حماية {c_ar} لهاتف {ar_name}",
                290 + i * 20,
                brand="Generic",
                category="Mobile Covers",
                color=c_ar,
            )
            add(
                f"SCR-{code}-{i}",
                f"اسكرينة زجاج 9D لهاتف {en_name} - شفاف",
                150 + i * 10,
                brand="Generic",
                category="Screen Protectors",
            )

    # 3. Headphones & earbuds (deliberately NO AirPods so "ايربودز" MUST return nothing!)
    headphones = [
        ("SAM-BUDS3P", "Samsung", "سماعة سامسونج جلاكسي بادز 3 برو لاسلكية - أبيض", 8900),
        ("SAM-BUDS3", "Samsung", "سماعة سامسونج جلاكسي بادز 3 - فضي", 6400),
        ("SAM-BUDSFE", "Samsung", "سماعة سامسونج جلاكسي بادز FE - أسود", 3900),
        ("SNY-XM5", "Sony", "سماعة سوني WH-1000XM5 عازلة للضوضاء - أسود", 17500),
        ("JBL-T520", "JBL", "سماعة JBL Tune 520BT بلوتوث - أزرق", 2450),
        ("ANK-R50I", "Anker", "سماعة انكر ساوندكور R50i لاسلكية - أسود", 1150),
        ("XIA-BUDS5", "Xiaomi", "سماعة شاومي ريدمي بادز 5 برو - أسود", 2950),
    ]
    for sku, brand, title, price in headphones:
        add(sku, title, price, brand=brand, category="Headphones")

    # 4. Distractor brands reproducing the owner's exact real bugs:
    # "في جي ار" hair clippers (triggered by "في"), "فيندا" water heaters (triggered by "فين"),
    # and "Ultra 5" desktop PC (triggered by "Ultra")!
    for i in range(1, 21):
        add(
            f"VGR-CLIP-{i:02d}",
            f"ماكينة حلاقة في جي ار VGR V-{100 + i} للشعر والذقن",
            650 + i * 25,
            brand="VGR",
            category="Personal Care",
        )
        add(
            f"VND-HEAT-{i:02d}",
            f"سخان مياه كهرباء فيندا {30 + (i % 5) * 10} لتر ديجيتال",
            4200 + i * 100,
            brand="Vinda",
            category="Water Heaters",
        )
    add(
        "DEL-PC-U5",
        "Dell OptiPlex Desktop PC Intel Core Ultra 5 16GB 512GB SSD",
        31000,
        brand="Dell",
        category="Desktops",
        ram="16GB",
        storage="512GB",
    )

    # 5. Laptops
    laptops = [
        (
            "LEN-IP3-I5",
            "Lenovo",
            "لابتوب لينوفو ايديا باد 3 كور i5 رام 16 هارد 512 SSD",
            24500,
            "16GB",
            "512GB",
        ),
        (
            "LEN-LOQ-I7",
            "Lenovo",
            "لابتوب لينوفو LOQ جيمنج كور i7 رام 16 RTX 4060",
            49500,
            "16GB",
            "512GB",
        ),
        (
            "HP-VIC-15",
            "HP",
            "لابتوب اتش بي فيكتوس 15 كور i5 رام 16 جيجا 512 SSD",
            38500,
            "16GB",
            "512GB",
        ),
        (
            "DEL-INS-15",
            "Dell",
            "لابتوب ديل انسبيرون 15 كور i7 رام 16 هارد 1TB",
            34000,
            "16GB",
            "1TB",
        ),
        (
            "APL-MBA-M3",
            "Apple",
            "ابل ماك بوك اير M3 شاشة 13 بوصة 256 جيجا - فضي",
            58000,
            "8GB",
            "256GB",
        ),
    ]
    for sku, brand, title, price, rm, st in laptops:
        add(sku, title, price, brand=brand, category="Laptops", ram=rm, storage=st)

    # 6. TVs & Home Appliances
    appliances = [
        (
            "SAM-TV-55",
            "Samsung",
            "شاشة سامسونج سمارت 55 بوصة 4K كريستال UHD",
            21500,
            "TVs",
            "55 inch",
        ),
        ("SAM-TV-65", "Samsung", "شاشة سامسونج سمارت 65 بوصة QLED 4K", 34500, "TVs", "65 inch"),
        ("LG-TV-55", "LG", "شاشة ال جي سمارت 55 بوصة 4K UHD ويب او اس", 22000, "TVs", "55 inch"),
        (
            "TSH-FRG-16",
            "Toshiba",
            "ثلاجة توشيبا نوفروست 16 قدم ديجيتال - فضي",
            27500,
            "Refrigerators",
            "16 ft",
        ),
        (
            "TSH-FRG-14",
            "Toshiba",
            "ثلاجة توشيبا نوفروست 14 قدم - أبيض",
            22800,
            "Refrigerators",
            "14 ft",
        ),
        (
            "SHP-FRG-18",
            "Sharp",
            "ثلاجة شارب انفرتر 18 قدم ديجيتال - أسود",
            36500,
            "Refrigerators",
            "18 ft",
        ),
        (
            "LG-WSH-8K",
            "LG",
            "غسالة ملابس ال جي اوتوماتيك 8 كيلو انفرتر - فضي",
            24900,
            "Washing Machines",
            "8 kg",
        ),
        (
            "FRS-AC-15",
            "Fresh",
            "تكييف فريش سمارت بلازما 1.5 حصان بارد ساخن",
            26800,
            "Air Conditioners",
            "1.5 hp",
        ),
        (
            "SHP-AC-225",
            "Sharp",
            "تكييف شارب انفرتر 2.25 حصان بارد فقط",
            39500,
            "Air Conditioners",
            "2.25 hp",
        ),
        (
            "TRN-MIC-25",
            "Tornado",
            "ميكروويف تورنيدو 25 لتر بالشواية - أسود",
            5900,
            "Microwaves",
            "25 L",
        ),
    ]
    for sku, brand, title, price, cat, sz in appliances:
        add(sku, title, price, brand=brand, category=cat, desc=f"Size {sz}")

    # 7. Chargers, cables, powerbanks, smartwatches, and filler catalogue rows to reach > 1,050 rows
    add(
        "ANK-PB-20K",
        "باور بانك انكر 20000 مللي امبير شحن سريع 30 وات - أسود",
        2150,
        brand="Anker",
        category="Power Banks",
    )
    add(
        "SAM-CHG-45W",
        "شاحن سامسونج اصلي 45 وات تايب سي شحن فائق السرعة",
        1450,
        brand="Samsung",
        category="Chargers",
    )
    add(
        "SAM-WCH-7",
        "ساعة سامسونج جلاكسي واتش 7 مقاس 44 مم - أخضر",
        13900,
        brand="Samsung",
        category="Smartwatches",
    )
    add(
        "APL-WCH-S10",
        "ساعة ابل واتش سيريس 10 مقاس 46 مم - أسود",
        23500,
        brand="Apple",
        category="Smartwatches",
    )

    filler_brands = [
        "Tornado",
        "Fresh",
        "Beko",
        "Midea",
        "Braun",
        "Philips",
        "Anker",
        "Baseus",
        "Ugreen",
        "TP-Link",
    ]
    filler_cats = [
        ("Kettles", "كاتل كهرباء ستانلس 1.7 لتر"),
        ("Blenders", "خلاط كهربائي 600 وات بالمطحنة"),
        ("Irons", "مكواة بخار 2200 وات قاعدة سيراميك"),
        ("Routers", "راوتر واي فاي ثنائي النطاق AC1200"),
        ("Cables", "كابل شحن تايب سي 100 وات طول 2 متر"),
        ("Speakers", "سبيكر بلوتوث محمول مقاوم للماء"),
        ("Fans", "مروحة استاند 18 بوصة بالريموت"),
        ("Toasters", "توستر تحميص شريحتين ستانلس"),
    ]
    while len(items) < 1050:
        n = len(items)
        br = filler_brands[n % len(filler_brands)]
        cat, ar_desc = filler_cats[n % len(filler_cats)]
        add(
            f"CAT-{n:04d}",
            f"{ar_desc} {br} موديل M-{n}",
            450 + (n % 30) * 120,
            brand=br,
            category=cat,
        )

    return items


# 80 Development questions (used during implementation & tuning)
DEV_QUESTIONS: list[BenchmarkQuestion] = [
    # --- Core owner failures (Arabic digits, spoken letters, 'ال' bug, filler words) ---
    BenchmarkQuestion(
        "D01",
        "سامسونج جلاكسي اس ٢٦ الترا بكام؟",
        frozenset(
            {f"SAM-S26U-{s}-{c}" for s in ("256", "512") for c in ("BLK", "WHT", "TIT", "BLU")}
        ),
        multi_variant=True,
    ),
    BenchmarkQuestion(
        "D02",
        "Samsung Galaxy S26 Ultra",
        frozenset(
            {f"SAM-S26U-{s}-{c}" for s in ("256", "512") for c in ("BLK", "WHT", "TIT", "BLU")}
        ),
        multi_variant=True,
    ),
    BenchmarkQuestion("D03", "عايز اس ٢٦ الترا ٥١٢ اسود بكام", frozenset({"SAM-S26U-512-BLK"})),
    BenchmarkQuestion("D04", "سامسونج اس 26 الترا 256 تيتانيوم", frozenset({"SAM-S26U-256-TIT"})),
    BenchmarkQuestion("D05", "s26 ultra 512 black price", frozenset({"SAM-S26U-512-BLK"})),
    BenchmarkQuestion(
        "D06", "في سماعات سامسونج؟", frozenset({"SAM-BUDS3P", "SAM-BUDS3", "SAM-BUDSFE"})
    ),
    BenchmarkQuestion(
        "D07", "سعر سامسونج جلاكسي اس 25 الترا 256 اسود", frozenset({"SAM-S25U-256-BLK"})
    ),
    BenchmarkQuestion("D08", "محتاج ايفون ١٦ برو ماكس ٥١٢ اسود", frozenset({"APL-IP16PM-512-BLK"})),
    BenchmarkQuestion("D09", "iphone 16 pro max 256 titanium", frozenset({"APL-IP16PM-256-TIT"})),
    BenchmarkQuestion("D10", "سعر ايفون 16 ازرق 256", frozenset({"APL-IP16-256-BLU"})),
    BenchmarkQuestion(
        "D11", "جراب لسامسونج اس ٢٦ الترا", frozenset({f"COV-SAM-S26U-{i}" for i in range(1, 5)})
    ),
    BenchmarkQuestion(
        "D12", "اسكرينة ايفون 16 برو ماكس", frozenset({f"SCR-APL-IP16PM-{i}" for i in range(1, 5)})
    ),
    BenchmarkQuestion(
        "D13", "عايز جراب ايفون 15", frozenset({f"COV-APL-IP15-{i}" for i in range(1, 5)})
    ),
    BenchmarkQuestion("D14", "سامسونج ايه ٥٥ ٢٥٦ ازرق", frozenset({"SAM-A55-256-BLU"})),
    BenchmarkQuestion("D15", "سامسونج a35 256 اسود", frozenset({"SAM-A35-256-BLK"})),
    BenchmarkQuestion("D16", "جلاكسي زد فولد ٨ ٥١٢ اسود", frozenset({"SAM-ZF8-512-BLK"})),
    BenchmarkQuestion("D17", "شاومي ريدمي نوت ١٣ برو ٢٥٦ اسود", frozenset({"XIA-RN13-256-BLK"})),
    BenchmarkQuestion("D18", "xiaomi 14t pro 512 black", frozenset({"XIA-14T-512-BLK"})),
    BenchmarkQuestion("D19", "اوبو رينو ١٢ ٢٥٦ ابيض", frozenset({"OPP-R12-256-WHT"})),
    BenchmarkQuestion("D20", "ريلمي 12 برو بلس 256 ازرق", frozenset({"RLM-12P-256-BLU"})),
    BenchmarkQuestion("D21", "اونر ٢٠٠ برو ٥١٢ اسود", frozenset({"HNR-200-512-BLK"})),
    BenchmarkQuestion("D22", "سماعة سوني XM5 بكام", frozenset({"SNY-XM5"})),
    BenchmarkQuestion("D23", "سماعة جي بي ال 520 بلوتوث", frozenset({"JBL-T520"})),
    BenchmarkQuestion("D24", "سماعة انكر r50i متوفرة؟", frozenset({"ANK-R50I"})),
    BenchmarkQuestion("D25", "سماعة سامسونج بادز 3 برو", frozenset({"SAM-BUDS3P"})),
    BenchmarkQuestion("D26", "سماعة شاومي بادز 5 برو", frozenset({"XIA-BUDS5"})),
    BenchmarkQuestion("D27", "لابتوب لينوفو ايديا باد 3 i5", frozenset({"LEN-IP3-I5"})),
    BenchmarkQuestion("D28", "لابتوب لينوفو LOQ RTX 4060", frozenset({"LEN-LOQ-I7"})),
    BenchmarkQuestion("D29", "لابتوب اتش بي فيكتوس ١٥ بكام", frozenset({"HP-VIC-15"})),
    BenchmarkQuestion("D30", "لابتوب ديل انسبيرون 15 i7", frozenset({"DEL-INS-15"})),
    BenchmarkQuestion("D31", "ماك بوك اير M3 سعره كام", frozenset({"APL-MBA-M3"})),
    BenchmarkQuestion("D32", "شاشة سامسونج ٥٥ بوصة سمارت", frozenset({"SAM-TV-55"})),
    BenchmarkQuestion("D33", "شاشة سامسونج 65 بوصة QLED", frozenset({"SAM-TV-65"})),
    BenchmarkQuestion("D34", "شاشة ال جي 55 بوصة 4K", frozenset({"LG-TV-55"})),
    BenchmarkQuestion("D35", "تلاجة توشيبا ١٦ قدم بكام", frozenset({"TSH-FRG-16"})),
    BenchmarkQuestion("D36", "ثلاجة توشيبا 14 قدم ابيض", frozenset({"TSH-FRG-14"})),
    BenchmarkQuestion("D37", "ثلاجة شارب ١٨ قدم اسود", frozenset({"SHP-FRG-18"})),
    BenchmarkQuestion("D38", "غسالة ال جي ٨ كيلو انفرتر", frozenset({"LG-WSH-8K"})),
    BenchmarkQuestion("D39", "تكييف فريش 1.5 حصان بارد ساخن", frozenset({"FRS-AC-15"})),
    BenchmarkQuestion("D40", "تكييف شارب 2.25 حصان انفرتر", frozenset({"SHP-AC-225"})),
    BenchmarkQuestion("D41", "ميكروويف تورنيدو ٢٥ لتر", frozenset({"TRN-MIC-25"})),
    BenchmarkQuestion("D42", "باور بانك انكر ٢٠٠٠٠", frozenset({"ANK-PB-20K"})),
    BenchmarkQuestion("D43", "شاحن سامسونج ٤٥ وات", frozenset({"SAM-CHG-45W"})),
    BenchmarkQuestion("D44", "ساعة سامسونج واتش 7", frozenset({"SAM-WCH-7"})),
    BenchmarkQuestion("D45", "ساعة ابل واتش سيريس ١٠", frozenset({"APL-WCH-S10"})),
    # --- Follow-up questions using conversation history ---
    BenchmarkQuestion(
        "D46",
        "طب والـ 512؟",
        frozenset({"SAM-S26U-512-BLK"}),
        history=("عايز سامسونج اس 26 الترا 256 اسود",),
    ),
    BenchmarkQuestion(
        "D47",
        "والأبيض منه بكام؟",
        frozenset({"APL-IP16PM-256-WHT"}),
        history=("سعر ايفون 16 برو ماكس 256 اسود",),
    ),
    BenchmarkQuestion(
        "D48",
        "طب ال ٦٥ بوصة بكام؟",
        frozenset({"SAM-TV-65"}),
        history=("عندكم شاشة سامسونج 55 بوصة؟",),
    ),
    # --- Franco & typo questions ---
    BenchmarkQuestion("D49", "b kam samsung s26 ultra 512 black", frozenset({"SAM-S26U-512-BLK"})),
    BenchmarkQuestion("D50", "3ayez iphone 15 256 black", frozenset({"APL-IP15-256-BLK"})),
    BenchmarkQuestion("D51", "talaga toshiba 16", frozenset({"TSH-FRG-16"})),
    BenchmarkQuestion("D52", "sama3a anker r50i", frozenset({"ANK-R50I"})),
    BenchmarkQuestion(
        "D53", "سامسونج جلاكسي اس 26 ألترا 256 أزرق", frozenset({"SAM-S26U-256-BLU"})
    ),
    BenchmarkQuestion("D54", "موبايل ايفون 15 512 تيتانيوم", frozenset({"APL-IP15-512-TIT"})),
    BenchmarkQuestion(
        "D55", "اسكرينة سامسونج اس 25 الترا", frozenset({f"SCR-SAM-S25U-{i}" for i in range(1, 5)})
    ),
    BenchmarkQuestion(
        "D56", "كفر اوبو رينو 12", frozenset({f"COV-OPP-R12-{i}" for i in range(1, 5)})
    ),
    BenchmarkQuestion("D57", "ماكينة حلاقة في جي ار 105", frozenset({"VGR-CLIP-05"})),
    BenchmarkQuestion(
        "D58",
        "سخان مياه فيندا 40 لتر",
        frozenset({f"VND-HEAT-{i:02d}" for i in range(1, 21) if (30 + (i % 5) * 10) == 40}),
    ),
    BenchmarkQuestion("D59", "ديسك توب ديل الترا 5", frozenset({"DEL-PC-U5"})),
    BenchmarkQuestion("D60", "ابل ايفون ١٦ ١٢٨ الترامارين", frozenset({"APL-IP16-128-ULT"})),
    # --- 20 No-answer questions in dev set (MUST return nothing!) ---
    BenchmarkQuestion("D61", "في سماعات ايربودز متوفرة؟", frozenset(), category="no_answer"),
    BenchmarkQuestion("D62", "فروعكم فين؟", frozenset(), category="no_answer"),
    BenchmarkQuestion("D63", "السلام عليكم", frozenset(), category="no_answer"),
    BenchmarkQuestion("D64", "شكرا لحضرتك", frozenset(), category="no_answer"),
    BenchmarkQuestion("D65", "مواعيد العمل امتى؟", frozenset(), category="no_answer"),
    BenchmarkQuestion("D66", "سياسة الاستبدال والاسترجاع ايه؟", frozenset(), category="no_answer"),
    BenchmarkQuestion("D67", "عندكم ايفون 17 برو ماكس؟", frozenset(), category="no_answer"),
    BenchmarkQuestion("D68", "سعر سامسونج اس 27 الترا", frozenset(), category="no_answer"),
    BenchmarkQuestion("D69", "عندكم بلايستيشن 5 برو؟", frozenset(), category="no_answer"),
    BenchmarkQuestion("D70", "عايز عربية تويوتا كورولا", frozenset(), category="no_answer"),
    BenchmarkQuestion("D71", "في تقسيط فاليو؟", frozenset(), category="no_answer"),
    BenchmarkQuestion("D72", "الشحن لمحافظة اسكندرية بكام؟", frozenset(), category="no_answer"),
    BenchmarkQuestion("D73", "عايز اقدم شكوى في الطلب رقم 5544", frozenset(), category="no_answer"),
    BenchmarkQuestion("D74", "عندكم نوكيا 3310؟", frozenset(), category="no_answer"),
    BenchmarkQuestion("D75", "سعر ايباد برو M4", frozenset(), category="no_answer"),
    BenchmarkQuestion("D76", "في هواوي ميت 60 برو؟", frozenset(), category="no_answer"),
    BenchmarkQuestion("D77", "مساء الخير لو سمحت", frozenset(), category="no_answer"),
    BenchmarkQuestion("D78", "عايز اعرف حالة الاوردر بتاعي", frozenset(), category="no_answer"),
    BenchmarkQuestion("D79", "موجود لابتوب اسوس روج؟", frozenset(), category="no_answer"),
    BenchmarkQuestion("D80", "عندكم مكنسة دايسون V15؟", frozenset(), category="no_answer"),
]


# 40 Held-out questions (NEVER inspect results while tuning; evaluated separately for C0.7)
HELD_OUT_QUESTIONS: list[BenchmarkQuestion] = [
    BenchmarkQuestion("H01", "عايز اس ٢٦ الترا ٢٥٦ ابيض", frozenset({"SAM-S26U-256-WHT"})),
    BenchmarkQuestion(
        "H02", "بكام سامسونج S25 Ultra 512 تيتانيوم", frozenset({"SAM-S25U-512-TIT"})
    ),
    BenchmarkQuestion(
        "H03", "موبايل ايفون ١٦ برو ماكس ٢٥٦ ازرق", frozenset({"APL-IP16PM-256-BLU"})
    ),
    BenchmarkQuestion("H04", "ايفون 16 512 ابيض بكام", frozenset({"APL-IP16-512-WHT"})),
    BenchmarkQuestion("H05", "سامسونج جلاكسي ايه ٥٥ ٥١٢ اسود", frozenset({"SAM-A55-512-BLK"})),
    BenchmarkQuestion("H06", "سامسونج A35 512 تيتانيوم", frozenset({"SAM-A35-512-TIT"})),
    BenchmarkQuestion("H07", "جلاكسي Z Fold8 256 ازرق", frozenset({"SAM-ZF8-256-BLU"})),
    BenchmarkQuestion("H08", "شاومي ١٤T برو ٢٥٦ تيتانيوم", frozenset({"XIA-14T-256-TIT"})),
    BenchmarkQuestion("H09", "ريدمي نوت 13 برو 512 ابيض", frozenset({"XIA-RN13-512-WHT"})),
    BenchmarkQuestion("H10", "اوبو رينو 12 512 اسود", frozenset({"OPP-R12-512-BLK"})),
    BenchmarkQuestion("H11", "ريلمي ١٢ برو بلس ٥١٢ تيتانيوم", frozenset({"RLM-12P-512-TIT"})),
    BenchmarkQuestion("H12", "اونر 200 برو 256 ابيض", frozenset({"HNR-200-256-WHT"})),
    BenchmarkQuestion("H13", "سماعة سامسونج بادز FE اسود", frozenset({"SAM-BUDSFE"})),
    BenchmarkQuestion("H14", "سماعة سامسونج جلاكسي بادز ٣ فضي", frozenset({"SAM-BUDS3"})),
    BenchmarkQuestion("H15", "sony wh-1000xm5 price", frozenset({"SNY-XM5"})),
    BenchmarkQuestion("H16", "jbl tune 520bt blue", frozenset({"JBL-T520"})),
    BenchmarkQuestion("H17", "lenovo ideapad 3 i5 16gb", frozenset({"LEN-IP3-I5"})),
    BenchmarkQuestion("H18", "hp victus 15 i5", frozenset({"HP-VIC-15"})),
    BenchmarkQuestion("H19", "macbook air m3 256", frozenset({"APL-MBA-M3"})),
    BenchmarkQuestion("H20", "شاشة ال جي ٥٥ سمارت", frozenset({"LG-TV-55"})),
    BenchmarkQuestion("H21", "ثلاجة شارب 18 قدم انفرتر", frozenset({"SHP-FRG-18"})),
    BenchmarkQuestion("H22", "غسالة LG 8 كيلو", frozenset({"LG-WSH-8K"})),
    BenchmarkQuestion("H23", "تكييف فريش ١.٥ حصان", frozenset({"FRS-AC-15"})),
    BenchmarkQuestion("H24", "باور بانك انكر 20000 30 وات", frozenset({"ANK-PB-20K"})),
    BenchmarkQuestion("H25", "شاحن سامسونج 45w", frozenset({"SAM-CHG-45W"})),
    BenchmarkQuestion("H26", "ساعة ابل واتش 10 اسود", frozenset({"APL-WCH-S10"})),
    BenchmarkQuestion(
        "H27", "جراب شاومي ريدمي نوت 13 برو", frozenset({f"COV-XIA-RN13-{i}" for i in range(1, 5)})
    ),
    BenchmarkQuestion(
        "H28", "اسكرينة سامسونج A55", frozenset({f"SCR-SAM-A55-{i}" for i in range(1, 5)})
    ),
    BenchmarkQuestion(
        "H29",
        "طب والـ 512 تيتانيوم؟",
        frozenset({"SAM-S26U-512-TIT"}),
        history=("سامسونج اس 26 الترا 256 اسود بكام",),
    ),
    BenchmarkQuestion("H30", "3ayz shasha samsung 65 qled", frozenset({"SAM-TV-65"})),
    # --- 10 Held-out no-answer questions (MUST return nothing!) ---
    BenchmarkQuestion("H31", "عندكم ايربودز برو 2؟", frozenset(), category="no_answer"),
    BenchmarkQuestion("H32", "فين اقرب فرع ليا في المعادي؟", frozenset(), category="no_answer"),
    BenchmarkQuestion("H33", "صباح الخير يا فندم", frozenset(), category="no_answer"),
    BenchmarkQuestion("H34", "الضمان كام سنة؟", frozenset(), category="no_answer"),
    BenchmarkQuestion("H35", "سعر جوجل بيكسل 9 برو", frozenset(), category="no_answer"),
    BenchmarkQuestion("H36", "في تلاجة كاريير 20 قدم؟", frozenset(), category="no_answer"),
    BenchmarkQuestion("H37", "موجود موبايل وان بلس 13؟", frozenset(), category="no_answer"),
    BenchmarkQuestion("H38", "ممكن اكلم خدمة العملاء؟", frozenset(), category="no_answer"),
    BenchmarkQuestion("H39", "ازاي ارجع منتج؟", frozenset(), category="no_answer"),
    BenchmarkQuestion("H40", "عندكم شاشة سوني 75 بوصة؟", frozenset(), category="no_answer"),
]
