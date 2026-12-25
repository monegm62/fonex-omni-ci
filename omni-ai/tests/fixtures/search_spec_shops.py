"""Six invented messy shops for Search Spec Tests A-E (Section 12 & Review A5-A6).

Every shop has:
- >= 150 main products and >= 360 accessories (>= 8 distinct accessory kinds, >50% accessories).
- 100% invented brands and models (no Samsung, Apple, LG, Reno, Devia, Victus, Omen, etc.).
- ~15% English names, ~15% mixed names, ~70% Arabic names.
- Multiple Arabic spellings for the same brand (e.g. توبي/توبى, زورفان/زورفن, ميلارا/ميلارة).
- Half the rows have blank explicit ``brand`` (must be learned from names/url_key).
- Two shops (``clothes`` and ``food``) have NO categories.
- Details inside HTML ``<ul><li>`` including past character 2,000 on target rows.
- Truth (``gt``) agrees 100% with the row's text (no nonsense).
- Look-alike values in the same shop: 17 vs 17 cm, 16 vs 16F, 55 inch vs 55 litre,
  500 W vs 500 mg, brand vs horsepower (1.5 hp / 3 hp), "مع" extra vs main type.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any

_COLORS: tuple[tuple[str, str, str], ...] = (
    ("أسود", "Black", "black"),
    ("أبيض", "White", "white"),
    ("أزرق", "Blue", "blue"),
    ("رمادي", "Gray", "gray"),
)

_LONG_PREFIX = (
    "مواصفات تفصيلية وجودة تصنيع عالية معتمدة من المصنع للاستخدام اليومي. " * 38
).strip()
assert len(_LONG_PREFIX) > 2050


@dataclass(frozen=True)
class ShopFixture:
    slug: str
    name: str
    platform: str  # magento_graphql | shopify | magento_rest | csv | schema_org
    has_categories: bool
    rows: list[dict[str, Any]]
    branches: list[dict[str, str]]
    policies: list[dict[str, str]] = field(default_factory=list)


def _branches_for(shop_ar: str, code: str) -> list[dict[str, str]]:
    return [
        {
            "name": f"فرع {shop_ar} المعادي",
            "city": "القاهرة",
            "area": "المعادي",
            "address": "شارع 9 المعادي بجوار المحطة",
            "phone": f"022000{code}01",
            "hours": "10:00-22:00",
            "map_url": f"https://maps.example.test/{code}-maadi",
        },
        {
            "name": f"فرع {shop_ar} مدينة نصر",
            "city": "القاهرة",
            "area": "مدينة نصر",
            "address": "شارع عباس العقاد عمارة 14",
            "phone": f"022000{code}02",
            "hours": "10:00-23:00",
            "map_url": f"https://maps.example.test/{code}-nasr",
        },
        {
            "name": f"فرع {shop_ar} المهندسين",
            "city": "الجيزة",
            "area": "المهندسين",
            "address": "شارع جامعة الدول العربية رقم 22",
            "phone": f"023000{code}03",
            "hours": "11:00-22:00",
            "map_url": f"https://maps.example.test/{code}-mohandessin",
        },
        {
            "name": f"فرع {shop_ar} سموحة",
            "city": "الإسكندرية",
            "area": "سموحة",
            "address": "شارع فوزي معاذ برج النور",
            "phone": f"034000{code}04",
            "hours": "10:00-22:00",
            "map_url": f"https://maps.example.test/{code}-smouha",
        },
    ]


def _policies_for(shop_ar: str) -> list[dict[str, str]]:
    return [
        {
            "slug": "delivery",
            "title": f"سياسة الشحن والتوصيل - {shop_ar}",
            "content": (
                f"يوفر متجر {shop_ar} خدمة التوصيل داخل القاهرة والجيزة خلال 24 إلى 48 ساعة "
                "بتكلفة 65 جنيه، وللمحافظات خلال 3 إلى 5 أيام عمل. "
                "التوصيل مجاني للطلبات فوق 3000 جنيه."
            ),
        },
        {
            "slug": "returns",
            "title": f"سياسة الاستبدال والاسترجاع - {shop_ar}",
            "content": (
                f"يمكن الاستبدال أو الاسترجاع في {shop_ar} خلال 14 يومًا من تاريخ الاستلام "
                "بشرط وجود الفاتورة الأصلية والمنتج بحالته الأصلية غير مستخدم."
            ),
        },
        {
            "slug": "payment",
            "title": f"طرق الدفع والتقسيط - {shop_ar}",
            "content": (
                f"يقبل {shop_ar} الدفع عند الاستلام أو بالبطاقة البنكية أو المحفظة الإلكترونية، "
                "مع إمكانية التقسيط حتى 12 شهرًا بدون فوائد على الطلبات فوق 5000 جنيه."
            ),
        },
    ]


def _make_row(
    *,
    sku: str,
    name: str,
    url_key: str,
    category: str,
    brand_raw: str,
    brand_en: str,
    item_type: str,
    line: str,
    exact_model: str,
    price: float,
    color_ar: str = "",
    color_en: str = "",
    material_ar: str = "",
    material_en: str = "",
    dietary: str = "",
    size_label: str = "",
    unit_specs: list[tuple[float, str]] | None = None,
    details: dict[str, str] | None = None,
    is_accessory: bool = False,
    made_for: str = "",
    short_description: str = "",
    long_prefix: str = "",
    in_stock: str = "yes",
) -> dict[str, Any]:
    det = dict(details or {})
    if color_ar and "اللون" not in det:
        det["اللون"] = color_ar
    return {
        "raw": {
            "sku": sku,
            "name": name,
            "price": str(int(price) if float(price).is_integer() else price),
            "currency": "EGP",
            "category": category,
            "brand": brand_raw,
            "url_key": url_key,
            "short_description": short_description or name,
            "in_stock": in_stock,
        },
        "long_prefix": long_prefix,
        "gt": {
            "sku": sku,
            "type": item_type,
            "brand_en": brand_en,
            "line": line,
            "exact_model": exact_model,
            "color_ar": color_ar,
            "color_en": color_en,
            "material_ar": material_ar,
            "material_en": material_en,
            "dietary": dietary,
            "size_label": size_label,
            "unit_specs": list(unit_specs or []),
            "price": float(price),
            "is_accessory": is_accessory,
            "made_for": made_for,
            "details": det,
            "url_key": url_key,
        },
    }


def _name_variant(idx: int, ar_name: str, en_name: str, mixed_name: str) -> str:
    """~70% Arabic, ~15% English, ~15% Mixed."""
    rem = idx % 20
    if rem in (3, 10, 17):
        return en_name
    if rem in (6, 13, 19):
        return mixed_name
    return ar_name


def build_electronics_shop() -> ShopFixture:
    """Shop 1: Electronics (Magento GraphQL, categories, >=160 main + >=380 accessories)."""
    rows: list[dict[str, Any]] = []
    idx = 0

    def add(**kw: Any) -> None:
        nonlocal idx
        idx += 1
        raw_b = kw.pop("brand_raw_val", "")
        brand_raw = raw_b if idx % 2 == 0 else ""
        rows.append(_make_row(sku=f"EL-{idx:04d}", brand_raw=brand_raw, **kw))

    # 1. Phones: Nova 17, Nova 17 Pro, Nova 17 Pro Max (Zorvan / زورفان / زورفن),
    #    Pulse 16, Pulse 16F (Vexora / فيكسورا), Budget phone Keltrix Lite 8 (under 10,000)
    phone_specs = [
        ("زورفان", "زورفن", "Zorvan", "Nova", "Nova 17", 256, 8, 28500, "سنتان", "نعم"),
        ("زورفان", "زورفن", "Zorvan", "Nova", "Nova 17 Pro", 512, 12, 36500, "سنتان", "نعم"),
        ("زورفان", "زورفن", "Zorvan", "Nova", "Nova 17 Pro Max", 512, 12, 44500, "سنتان", "نعم"),
        ("فيكسورا", "فكسورا", "Vexora", "Pulse", "Pulse 16", 256, 8, 18500, "سنة", "نعم"),
        ("فيكسورا", "فكسورا", "Vexora", "Pulse", "Pulse 16F", 128, 6, 14200, "سنة", ""),
        ("كيلتريكس", "كلتريكس", "Keltrix", "Lite", "Lite 8", 128, 4, 8200, "سنة", ""),
        ("كيلتريكس", "كلتريكس", "Keltrix", "Lite", "Lite 9", 128, 6, 9400, "سنة", ""),
        ("مافريكس", "مافريكس", "Mavrix", "Apex", "Apex 12", 256, 8, 21000, "سنتان", "نعم"),
        ("نوفرا", "نوفرة", "Nuvra", "Core", "Core 10", 128, 6, 11800, "سنة", ""),
    ]
    for b_ar1, b_ar2, b_en, line, mod, stor, ram, price, warranty, five_g in phone_specs:
        for c_i, (c_ar, c_en, c_slug) in enumerate(_COLORS):
            b_ar = b_ar1 if c_i % 2 == 0 else b_ar2
            # Put colour & warranty AFTER char 2,000 on Nova 17 black (and not in name!)
            is_long_target = mod == "Nova 17" and c_slug == "black"
            ar_n = (
                f"موبايل {b_ar} {mod} {stor} جيجا {ram} رام"
                if is_long_target
                else f"موبايل {b_ar} {mod} {stor} جيجا {ram} رام {c_ar}"
            )
            en_n = f"{b_en} {mod} Smartphone {stor}GB {ram}GB RAM {c_en}"
            mx_n = f"موبايل {b_en} {mod} {stor}GB {c_ar}"
            name = ar_n if is_long_target else _name_variant(idx, ar_n, en_n, mx_n)
            det = {"اللون": c_ar, "الضمان": warranty, "التخزين": f"{stor} جيجا"}
            if five_g:
                det["دعم 5G"] = five_g
            add(
                name=name,
                url_key=f"{b_en.lower()}-{mod.lower().replace(' ', '-')}-{stor}gb-{c_slug}",
                category="هواتف ذكية",
                brand_raw_val=b_en,
                brand_en=b_en,
                item_type="phone",
                line=line,
                exact_model=mod,
                price=price + (c_i * 150),
                color_ar=c_ar,
                color_en=c_en,
                unit_specs=[(float(stor), "gb"), (float(ram), "gb_ram")],
                details=det,
                long_prefix=_LONG_PREFIX if is_long_target else "",
            )

    # 2. Chargers (Zorvan 60W, 25W, 15W — NO 45W! Plus Tobyx / توبي / توبى 65W, 30W)
    charger_specs = [
        ("زورفان", "Zorvan", 60, 1450),
        ("زورفان", "Zorvan", 25, 750),
        ("زورفان", "Zorvan", 15, 480),
        ("توبي", "Tobyx", 65, 1300),
        ("توبى", "Tobyx", 30, 690),
        ("نوفرا", "Nuvra", 20, 520),
    ]
    for b_ar, b_en, watt, price in charger_specs:
        for c_ar, c_en, c_slug in _COLORS[:2]:
            ar_n = f"شاحن سريع {b_ar} {watt} وات {c_ar}"
            en_n = f"{b_en} Fast Charger {watt}W {c_en}"
            mx_n = f"شاحن {b_en} {watt}W {c_ar}"
            add(
                name=_name_variant(idx, ar_n, en_n, mx_n),
                url_key=f"{b_en.lower()}-charger-{watt}w-{c_slug}",
                category="شواحن",
                brand_raw_val=b_en,
                brand_en=b_en,
                item_type="charger",
                line="Charge",
                exact_model=f"Charge {watt}W",
                price=price,
                color_ar=c_ar,
                color_en=c_en,
                unit_specs=[(float(watt), "w")],
                details={"القدرة": f"{watt} وات", "الضمان": "سنة", "اللون": c_ar},
            )

    # 3. TVs (Keltrix 50 inch only — NO 65! Zorvan 55 inch) + 55-litre mini-fridge
    tv_specs = [
        ("كيلتريكس", "Keltrix", 50, "View 50", 16500),
        ("زورفان", "Zorvan", 55, "Vision 55", 21500),
        ("فيكسورا", "Vexora", 43, "Screen 43", 12400),
        ("نوفرا", "Nuvra", 55, "UltraView 55", 19800),
    ]
    for b_ar, b_en, inch, mod, price in tv_specs:
        for c_ar, c_en, c_slug in _COLORS[:2]:
            ar_n = f"شاشة سمارت {b_ar} {inch} بوصة 4K {mod}"
            en_n = f"{b_en} {inch} inch 4K Smart TV {mod}"
            mx_n = f"شاشة {b_en} {inch} بوصة {mod}"
            add(
                name=_name_variant(idx, ar_n, en_n, mx_n),
                url_key=(
                    f"{b_en.lower()}-smart-tv-{inch}-inch-"
                    f"{mod.lower().replace(' ', '-')}-{c_slug}"
                ),
                category="شاشات وتلفزيونات",
                brand_raw_val=b_en,
                brand_en=b_en,
                item_type="tv",
                line=mod.split()[0],
                exact_model=mod,
                price=price,
                color_ar=c_ar,
                color_en=c_en,
                unit_specs=[(float(inch), "inch")],
                details={"المقاس": f"{inch} بوصة", "الضمان": "3 سنوات", "اللون": c_ar},
            )

    # 4. Blenders (500 W / 700 W) + 55-litre mini-fridge + ACs (1.5 hp, 3 hp)
    appliances = [
        (
            "خلاط كهربائي",
            "blender",
            "أجهزة مطبخ",
            "زورفان",
            "Zorvan",
            "Mix 500",
            [(500.0, "w")],
            1850,
            "سنة",
        ),
        (
            "خلاط كهربائي",
            "blender",
            "أجهزة مطبخ",
            "زورفان",
            "Zorvan",
            "Mix 700",
            [(700.0, "w")],
            2450,
            "سنتان",
        ),
        (
            "خلاط كهربائي",
            "blender",
            "أجهزة مطبخ",
            "توبي",
            "Tobyx",
            "Blend 500",
            [(500.0, "w")],
            1650,
            "سنة",
        ),
        (
            "ثلاجة ميني بار",
            "fridge",
            "ثلاجات",
            "نوفرا",
            "Nuvra",
            "Cool 55",
            [(55.0, "l")],
            7900,
            "5 سنوات",
        ),
        (
            "ثلاجة نوفروست",
            "fridge",
            "ثلاجات",
            "كيلتريكس",
            "Keltrix",
            "Frost 420",
            [(420.0, "l")],
            26500,
            "5 سنوات",
        ),
        (
            "مبرد مياه مع ثلاجة سفلية",
            "water_dispenser",
            "مبردات مياه",
            "كيلتريكس",
            "Keltrix",
            "Hydro 2",
            [],
            6800,
            "سنتان",
        ),
        (
            "تكييف سبليت",
            "ac",
            "تكييفات",
            "كيلتريكس",
            "Keltrix",
            "Breeze 1.5",
            [(1.5, "hp")],
            24500,
            "5 سنوات",
        ),
        (
            "تكييف سبليت",
            "ac",
            "تكييفات",
            "فيكسورا",
            "Vexora",
            "Arctic 3",
            [(3.0, "hp")],
            38500,
            "5 سنوات",
        ),
        (
            "مكنسة كهربائية",
            "vacuum",
            "مكانس",
            "نوفرا",
            "Nuvra",
            "Clean 2000",
            [(2000.0, "w")],
            4900,
            "سنتان",
        ),
        ("مروحة ستاند", "fan", "مراوح", "توبى", "Tobyx", "Air 18", [(18.0, "inch")], 1550, "سنة"),
    ]
    for title_ar, itype, cat, b_ar, b_en, mod, uspecs, price, war in appliances:
        for c_ar, c_en, c_slug in _COLORS[:3]:
            unit_lbl = (
                f"{int(uspecs[0][0]) if uspecs[0][0].is_integer() else uspecs[0][0]} "
                + {"w": "وات", "l": "لتر", "hp": "حصان", "inch": "بوصة"}.get(uspecs[0][1], "")
                if uspecs
                else ""
            )
            ar_n = f"{title_ar} {b_ar} {mod} {unit_lbl} {c_ar}".strip()
            en_n = f"{b_en} {mod} {itype.replace('_', ' ').title()} {c_en}"
            mx_n = f"{title_ar} {b_en} {mod} {unit_lbl}".strip()
            add(
                name=_name_variant(idx, ar_n, en_n, mx_n),
                url_key=f"{b_en.lower()}-{itype}-{mod.lower().replace(' ', '-')}-{c_slug}",
                category=cat,
                brand_raw_val=b_en,
                brand_en=b_en,
                item_type=itype,
                line=mod.split()[0],
                exact_model=mod,
                price=price,
                color_ar=c_ar,
                color_en=c_en,
                unit_specs=uspecs,
                details={"الضمان": war, "اللون": c_ar},
            )

    # 5. Gaming laptops, headphones, smartwatches, consoles, printers, flash drives, routers, mice
    #    Include brand "HPX" (looks like hp, distinct from horsepower!)
    extra_main = [
        (
            "لابتوب جيمنج",
            "gaming_laptop",
            "لابتوب جيمنج",
            "اتش بي اكس",
            "HPX",
            "Valkyrie 15",
            [(512.0, "gb"), (16.0, "gb_ram")],
            42000,
        ),
        (
            "لابتوب جيمنج",
            "gaming_laptop",
            "لابتوب جيمنج",
            "مافريكس",
            "Mavrix",
            "Titan 16",
            [(1024.0, "gb"), (16.0, "gb_ram")],
            49000,
        ),
        (
            "لابتوب عملي",
            "laptop",
            "لابتوب",
            "نوفرا",
            "Nuvra",
            "Work 14",
            [(512.0, "gb"), (8.0, "gb_ram")],
            24500,
        ),
        ("سماعة بلوتوث ايربادز", "headphones", "سماعات", "زورفان", "Zorvan", "Buds 3 FE", [], 3200),
        ("سماعة رأس لاسلكية", "headphones", "سماعات", "توبي", "Tobyx", "Sound 9", [], 2100),
        ("ساعة سمارت", "smartwatch", "ساعات ذكية", "فيكسورا", "Vexora", "Watch S9", [], 9500),
        ("ساعة سمارت", "smartwatch", "ساعات ذكية", "زورفان", "Zorvan", "Fit 4", [], 4800),
        (
            "جهاز ألعاب منزلي",
            "console",
            "أجهزة ألعاب",
            "مافريكس",
            "Mavrix",
            "PlayBox 5",
            [(1024.0, "gb")],
            29500,
        ),
        ("طابعة ليزر", "printer", "طابعات", "اتش بي اكس", "HPX", "Jet 1102", [], 7600),
        ("طابعة ألوان", "printer", "طابعات", "نوفرا", "Nuvra", "Print 400", [], 6200),
        (
            "فلاشة USB 3.0",
            "flash_drive",
            "وحدات تخزين",
            "نوفرا",
            "Nuvra",
            "Flash 64",
            [(64.0, "gb")],
            310,
        ),
        (
            "فلاشة USB 3.0",
            "flash_drive",
            "وحدات تخزين",
            "توبي",
            "Tobyx",
            "Drive 128",
            [(128.0, "gb")],
            490,
        ),
        ("راوتر واي فاي 6", "router", "شبكات", "كيلتريكس", "Keltrix", "Net AX3000", [], 2400),
        ("ماوس لاسلكي", "mouse", "اكسسوارات كمبيوتر", "مافريكس", "Mavrix", "Click M3", [], 680),
        (
            "كيبورد ميكانيكال",
            "keyboard",
            "اكسسوارات كمبيوتر",
            "مافريكس",
            "Mavrix",
            "Key K7",
            [],
            1450,
        ),
        ("كابل شحن 17 سم", "cable", "كابلات", "توبى", "Tobyx", "Short 17", [(17.0, "cm")], 190),
    ]
    for title_ar, itype, cat, b_ar, b_en, mod, uspecs, price in extra_main:
        for c_ar, c_en, c_slug in _COLORS:
            ar_n = f"{title_ar} {b_ar} {mod} {c_ar}"
            en_n = f"{b_en} {mod} {itype.replace('_', ' ').title()} {c_en}"
            mx_n = f"{title_ar} {b_en} {mod} {c_ar}"
            add(
                name=_name_variant(idx, ar_n, en_n, mx_n),
                url_key=f"{b_en.lower()}-{itype}-{mod.lower().replace(' ', '-')}-{c_slug}",
                category=cat,
                brand_raw_val=b_en,
                brand_en=b_en,
                item_type=itype,
                line=mod.split()[0],
                exact_model=mod,
                price=price,
                color_ar=c_ar,
                color_en=c_en,
                unit_specs=uspecs,
                details={"الضمان": "سنة", "اللون": c_ar},
            )

    # 6. Accessories (>= 8 distinct kinds, varied wording: لـ, لهاتف, for, no marker, متوافق مع)
    #    Also include cover for tablet "TabX" (shop has NO TabX tablet, only covers!)
    acc_specs = [
        ("جراب ظهر لهاتف", "cover-for", "جرابات", "cover", "توبى", "Tobyx", "Nova 17", 260),
        ("جراب شفاف لـ", "clear-case", "جرابات", "cover", "نوفرا", "Nuvra", "TabX", 320),
        (
            "اسكرينة زجاج متوافق مع",
            "screen-protector",
            "اسكرينات",
            "screen_protector",
            "توبي",
            "Tobyx",
            "Pulse 16",
            140,
        ),
        (
            "حامل حائط شاشة",
            "wall-mount",
            "حوامل شاشات",
            "wall_mount",
            "كيلتريكس",
            "Keltrix",
            "Vision 55",
            590,
        ),
        (
            "حامل حائط شاشة",
            "wall-mount-65",
            "حوامل شاشات",
            "wall_mount",
            "كيلتريكس",
            "Keltrix",
            "View 65",
            690,
        ),
        (
            "شنطة لاب توب",
            "laptop-bag",
            "شنط لابتوب",
            "bag",
            "مافريكس",
            "Mavrix",
            "Valkyrie 15",
            890,
        ),
        (
            "قفل أمان لابتوب",
            "laptop-lock",
            "اكسسوارات لابتوب",
            "lock",
            "نوفرا",
            "Nuvra",
            "Titan 16",
            450,
        ),
        (
            "سير ساعة سمارت",
            "watch-strap",
            "اكسسوارات ساعات",
            "strap",
            "توبى",
            "Tobyx",
            "Watch S9",
            230,
        ),
        (
            "حبارة طابعة",
            "toner-cartridge",
            "أحبار طابعات",
            "ink",
            "اتش بي اكس",
            "HPX",
            "Jet 1102",
            780,
        ),
        (
            "ذراع تحكم متوافق مع",
            "controller-for",
            "اكسسوارات ألعاب",
            "controller",
            "مافريكس",
            "Mavrix",
            "PlayBox 5",
            2400,
        ),
    ]
    for rep in range(10):
        for title_ar, slug, cat, itype, _b_ar, b_en, target_mod, price in acc_specs:
            for c_ar, c_en, c_slug in _COLORS:
                ar_n = f"{title_ar} {target_mod} اصدار {rep + 1}"
                en_n = f"{b_en} {slug.replace('-', ' ').title()} for {target_mod} V{rep + 1} {c_en}"
                mx_n = f"{title_ar} {target_mod} {b_en} V{rep + 1}"
                add(
                    name=_name_variant(idx, ar_n, en_n, mx_n),
                    url_key=(
                        f"{b_en.lower()}-{slug}-"
                        f"{target_mod.lower().replace(' ', '-')}-v{rep + 1}-{c_slug}"
                    ),
                    category=cat,
                    brand_raw_val=b_en,
                    brand_en=b_en,
                    item_type=itype,
                    line="Acc",
                    exact_model=f"V{rep + 1}",
                    price=price + rep * 15,
                    color_ar=c_ar,
                    color_en=c_en,
                    details={"متوافق مع": target_mod, "اللون": c_ar},
                    is_accessory=True,
                    made_for=target_mod,
                )

    return ShopFixture(
        slug="electronics",
        name="Zorvan Electronics",
        platform="magento_graphql",
        has_categories=True,
        rows=rows,
        branches=_branches_for("زورفان للإلكترونيات", "10"),
        policies=_policies_for("زورفان للإلكترونيات"),
    )


def build_clothes_shop() -> ShopFixture:
    """Shop 2: Clothes (Shopify JSON, NO categories, >=160 main + >=360 accessories)."""
    rows: list[dict[str, Any]] = []
    idx = 0

    def add(**kw: Any) -> None:
        nonlocal idx
        idx += 1
        raw_b = kw.pop("brand_raw_val", "")
        brand_raw = raw_b if idx % 2 == 0 else ""
        rows.append(_make_row(sku=f"CL-{idx:04d}", category="", brand_raw=brand_raw, **kw))

    materials = [("قطن", "Cotton"), ("كتان", "Linen"), ("صوف", "Wool"), ("حرير", "Silk")]
    sizes = ["M", "L", "XL"]

    # Main clothes: >= 160 rows
    garments = [
        ("فستان سهرة", "dress", "ميلارا", "ميلارة", "Melara", "Gala", 1850),
        ("قميص رجالي", "shirt", "سوفيرا", "سوفيرة", "Sovira", "Classic", 780),
        ("بنطلون جينز", "pants", "فيلورا", "فيلورة", "Velora", "Slim", 990),
        ("جاكيت شتوي", "jacket", "ميلارا", "ميلارة", "Melara", "Nord", 2400),
        ("تيشيرت كاجوال", "tshirt", "سوفيرا", "سوفيرة", "Sovira", "Daily", 420),
    ]
    for g_ar, itype, b_ar1, b_ar2, b_en, line, base_p in garments:
        for m_ar, m_en in materials:
            for c_ar, c_en, c_slug in _COLORS[:3]:
                for sz in sizes:
                    b_ar = b_ar1 if idx % 2 == 0 else b_ar2
                    ar_n = f"{g_ar} {b_ar} {m_ar} {c_ar} مقاس {sz}"
                    en_n = f"{b_en} {m_en} {itype.title()} {c_en} Size {sz}"
                    mx_n = f"{g_ar} {b_en} {m_ar} {c_ar} {sz}"
                    add(
                        name=_name_variant(idx, ar_n, en_n, mx_n),
                        url_key=f"{b_en.lower()}-{itype}-{m_en.lower()}-{c_slug}-{sz.lower()}",
                        brand_raw_val=b_en,
                        brand_en=b_en,
                        item_type=itype,
                        line=line,
                        exact_model=f"{line} {sz}",
                        price=base_p + (50 if m_en == "Linen" else 0),
                        color_ar=c_ar,
                        color_en=c_en,
                        material_ar=m_ar,
                        material_en=m_en,
                        size_label=sz,
                        details={"الخامة": m_ar, "المقاس": sz, "اللون": c_ar},
                    )

    # Accessories: 8 kinds x 45+ = 360+ rows
    acc_kinds = [
        ("حزام جلد لـ", "belt", "سوفيرا", "Sovira", "بنطلون", "Pants", 320),
        ("شال حرير لـ", "scarf", "ميلارا", "Melara", "فستان", "Dress", 290),
        ("ربطة عنق لـ", "tie", "سوفيرا", "Sovira", "قميص", "Shirt", 210),
        ("شماعة ملابس خشب", "hanger", "فيلورا", "Velora", "جاكيت", "Jacket", 140),
        ("كيس حفظ ملابس", "garment_bag", "فيلورا", "Velora", "فستان", "Dress", 190),
        ("أزرار أكمام متوافق مع", "cufflinks", "سوفيرا", "Sovira", "قميص", "Shirt", 260),
        ("جوارب قطن", "socks", "ميلارا", "Melara", "بنطلون", "Pants", 95),
        ("دبوس ياقة لـ", "brooch", "ميلارا", "Melara", "فستان", "Dress", 180),
    ]
    for rep in range(12):
        for t_ar, itype, b_ar, b_en, target, target_en, p in acc_kinds:
            for c_ar, c_en, c_slug in _COLORS:
                ar_n = f"{t_ar} {target} {b_ar} {c_ar} رقم {rep + 1}"
                en_n = f"{b_en} {itype.replace('_', ' ').title()} for {target_en} {c_en} #{rep + 1}"
                mx_n = f"{t_ar} {b_en} {c_ar} #{rep + 1}"
                add(
                    name=_name_variant(idx, ar_n, en_n, mx_n),
                    url_key=f"{b_en.lower()}-{itype}-{c_slug}-{rep + 1}",
                    brand_raw_val=b_en,
                    brand_en=b_en,
                    item_type=itype,
                    line="Acc",
                    exact_model=f"A-{rep + 1}",
                    price=p + rep * 5,
                    color_ar=c_ar,
                    color_en=c_en,
                    details={"متوافق مع": target, "اللون": c_ar},
                    is_accessory=True,
                    made_for=target,
                )

    return ShopFixture(
        slug="clothes",
        name="Melara Fashion",
        platform="shopify",
        has_categories=False,
        rows=rows,
        branches=_branches_for("ميلارا للأزياء", "20"),
        policies=_policies_for("ميلارا للأزياء"),
    )


def build_medicine_shop() -> ShopFixture:
    """Shop 3: Medicine (Magento REST with option IDs, NO nonsensical colours on medicines)."""
    rows: list[dict[str, Any]] = []
    idx = 0

    def add(**kw: Any) -> None:
        nonlocal idx
        idx += 1
        raw_b = kw.pop("brand_raw_val", "")
        brand_raw = raw_b if idx % 2 == 0 else ""
        rows.append(_make_row(sku=f"MD-{idx:04d}", brand_raw=brand_raw, **kw))

    # Main medicines (>= 156 rows): clean units (mg, ml), pack counts, NO colours!
    meds = [
        (
            "أقراص مسكن",
            "tablet",
            "مسكنات",
            "باناميد",
            "بناميد",
            "Panamed",
            "Panamed",
            [250, 500, 1000],
            "mg",
            "مجم",
            [12, 24],
            45,
        ),
        (
            "كبسولات فيتامين د",
            "capsule",
            "فيتامينات",
            "كيورافلكس",
            "كيورفلكس",
            "Curaflux",
            "VitaD",
            [500, 1000, 2000],
            "mg",
            "مجم",
            [30, 60],
            110,
        ),
        (
            "شراب للكحة",
            "syrup",
            "أدوية برد",
            "ميديفكس",
            "ميدفكس",
            "Medivex",
            "Tussil",
            [100, 120, 200],
            "ml",
            "مل",
            [1],
            68,
        ),
        (
            "كريم مرطب طبي",
            "cream",
            "عناية جلدية",
            "باناميد",
            "بناميد",
            "Panamed",
            "Derma",
            [50, 100],
            "ml",
            "مل",
            [1],
            95,
        ),
        (
            "قطرة عين مرطبة",
            "drops",
            "قطرات",
            "كيورافلكس",
            "كيورفلكس",
            "Curaflux",
            "Opti",
            [10, 15],
            "ml",
            "مل",
            [1],
            82,
        ),
        (
            "فوار فيتامين سي",
            "effervescent",
            "فيتامينات",
            "ميديفكس",
            "ميدفكس",
            "Medivex",
            "CeeMax",
            [500, 1000],
            "mg",
            "مجم",
            [10, 20],
            60,
        ),
    ]
    for rep in range(7):
        for t_ar, itype, cat, b_ar1, b_ar2, b_en, line, doses, u_en, u_ar, packs, base_p in meds:
            for dose in doses:
                for pack in packs:
                    b_ar = b_ar1 if idx % 2 == 0 else b_ar2
                    pack_txt = f"{pack} قرص" if pack > 1 else "عبوة واحدة"
                    ar_n = f"{t_ar} {b_ar} {dose} {u_ar} {pack_txt}"
                    en_n = f"{b_en} {line} {dose}{u_en} {itype.title()} Pack {pack}"
                    mx_n = f"{t_ar} {b_en} {dose}{u_en} عبوة {pack}"
                    add(
                        name=_name_variant(idx, ar_n, en_n, mx_n),
                        url_key=(
                            f"{b_en.lower()}-{line.lower()}-{dose}{u_en}-"
                            f"{itype}-p{pack}-b{rep + 1}"
                        ),
                        category=cat,
                        brand_raw_val=b_en,
                        brand_en=b_en,
                        item_type=itype,
                        line=line,
                        exact_model=f"{line} {dose}",
                        price=base_p + (dose // 50) + pack,
                        unit_specs=[(float(dose), u_en)],
                        details={
                            "التركيز": f"{dose} {u_ar}",
                            "حجم العبوة": pack_txt,
                            "بلد المنشأ": "مصر",
                        },
                    )

    # Medical accessories (8 kinds x 45 = 360 rows)
    med_acc = [
        ("قطارة قياس لـ", "dropper", "مستلزمات طبية", "ميديفكس", "Medivex", "Tussil", 25),
        (
            "كوب معايرة متوافق مع",
            "measuring_cup",
            "مستلزمات طبية",
            "باناميد",
            "Panamed",
            "Tussil",
            20,
        ),
        ("علبة تنظيم أقراص", "pill_box", "مستلزمات طبية", "كيورافلكس", "Curaflux", "Panamed", 55),
        ("قطاعة أقراص لـ", "pill_cutter", "مستلزمات طبية", "باناميد", "Panamed", "Panamed", 45),
        ("شرائط قياس سكر", "test_strips", "أجهزة قياس", "ميديفكس", "Medivex", "Gluco", 210),
        ("سنون قلم أنسولين", "pen_needles", "مستلزمات طبية", "كيورافلكس", "Curaflux", "Pen", 140),
        ("كمامة طبية", "mask", "مستلزمات وقاية", "ميديفكس", "Medivex", "Care", 35),
        ("حقيبة حفظ أدوية", "med_pouch", "مستلزمات طبية", "باناميد", "Panamed", "Travel", 120),
    ]
    for rep in range(46):
        for t_ar, itype, cat, b_ar, b_en, target, p in med_acc:
            ar_n = f"{t_ar} {target} {b_ar} اصدار {rep + 1}"
            en_n = f"{b_en} {itype.replace('_', ' ').title()} for {target} #{rep + 1}"
            mx_n = f"{t_ar} {b_en} #{rep + 1}"
            add(
                name=_name_variant(idx, ar_n, en_n, mx_n),
                url_key=f"{b_en.lower()}-{itype}-{rep + 1}",
                category=cat,
                brand_raw_val=b_en,
                brand_en=b_en,
                item_type=itype,
                line="Acc",
                exact_model=f"M-{rep + 1}",
                price=p + (rep % 10),
                details={"متوافق مع": target, "بلد المنشأ": "مصر"},
                is_accessory=True,
                made_for=target,
            )

    return ShopFixture(
        slug="medicine",
        name="Panamed Pharmacy",
        platform="magento_rest",
        has_categories=True,
        rows=rows,
        branches=_branches_for("صيدلية باناميد", "30"),
        policies=_policies_for("صيدلية باناميد"),
    )


def build_food_shop() -> ShopFixture:
    """Shop 4: Food (CSV file, NO categories, dietary tags accurate)."""
    rows: list[dict[str, Any]] = []
    idx = 0

    def add(**kw: Any) -> None:
        nonlocal idx
        idx += 1
        raw_b = kw.pop("brand_raw_val", "")
        brand_raw = raw_b if idx % 2 == 0 else ""
        rows.append(_make_row(sku=f"FD-{idx:04d}", category="", brand_raw=brand_raw, **kw))

    foods = [
        (
            "مكرونة",
            "pasta",
            "زيستورا",
            "زستورا",
            "Zestora",
            "Penne",
            [400, 500, 1000],
            "g",
            "جم",
            38,
        ),
        (
            "زيت زيتون بكر",
            "olive_oil",
            "باراكوفا",
            "بركوفا",
            "Barakova",
            "Gold",
            [250, 500, 1000],
            "ml",
            "مل",
            240,
        ),
        (
            "عسل نحل طبيعي",
            "honey",
            "نوريل",
            "نوريل",
            "Nouril",
            "Clover",
            [250, 500, 1000],
            "g",
            "جم",
            195,
        ),
        (
            "بن تركي محوج",
            "coffee",
            "زيستورا",
            "زستورا",
            "Zestora",
            "Roast",
            [100, 250, 500],
            "g",
            "جم",
            130,
        ),
        (
            "شوفان كامل",
            "oats",
            "باراكوفا",
            "بركوفا",
            "Barakova",
            "Whole",
            [400, 500, 1000],
            "g",
            "جم",
            75,
        ),
        ("دقيق قمح", "flour", "نوريل", "نوريل", "Nouril", "Bake", [500, 1000], "g", "جم", 42),
    ]
    diets = [
        ("", "", ""),
        ("خالي من الجلوتين", "Gluten Free", "gluten_free"),
        ("عضوي", "Organic", "organic"),
    ]
    for rep in range(3):
        for t_ar, itype, b_ar1, b_ar2, b_en, line, weights, u_en, u_ar, base_p in foods:
            for w in weights:
                for d_ar, d_en, d_code in diets:
                    b_ar = b_ar1 if idx % 2 == 0 else b_ar2
                    ar_n = f"{t_ar} {b_ar} {d_ar} {w} {u_ar}".replace("  ", " ").strip()
                    en_n = f"{b_en} {d_en} {itype.replace('_', ' ').title()} {w}{u_en}".replace(
                        "  ", " "
                    ).strip()
                    mx_n = f"{t_ar} {b_en} {d_ar} {w}{u_en}".replace("  ", " ").strip()
                    det = {"الوزن": f"{w} {u_ar}", "بلد المنشأ": "مصر"}
                    if d_ar:
                        det["النظام الغذائي"] = d_ar
                    add(
                        name=_name_variant(idx, ar_n, en_n, mx_n),
                        url_key=f"{b_en.lower()}-{itype}-{d_code or 'std'}-{w}{u_en}-{rep + 1}",
                        brand_raw_val=b_en,
                        brand_en=b_en,
                        item_type=itype,
                        line=line,
                        exact_model=f"{line} {w}{u_en}",
                        price=base_p + (25 if d_code else 0) + (w // 50),
                        dietary=d_code,
                        unit_specs=[(float(w), u_en)],
                        details=det,
                    )

    food_acc = [
        ("برطمان تخزين زجاج لـ", "jar", "نوريل", "Nouril", "عسل", "Honey", 65),
        ("ملعقة عسل خشب لـ", "honey_dipper", "نوريل", "Nouril", "عسل", "Honey", 30),
        ("مصفاة مكرونة", "strainer", "زيستورا", "Zestora", "مكرونة", "Pasta", 85),
        ("مطحنة قهوة يدوية", "grinder", "زيستورا", "Zestora", "قهوة", "Coffee", 290),
        ("كنكة قهوة نحاس", "coffee_pot", "باراكوفا", "Barakova", "قهوة", "Coffee", 175),
        ("بخاخ زيت زيتون", "oil_sprayer", "باراكوفا", "Barakova", "زيت", "Oil", 110),
        ("علبة حفظ حبوب", "container", "نوريل", "Nouril", "شوفان", "Oats", 95),
        ("مكيال مطبخ لـ", "measuring_scoop", "زيستورا", "Zestora", "دقيق", "Flour", 40),
    ]
    for rep in range(46):
        for t_ar, itype, b_ar, b_en, target, target_en, p in food_acc:
            ar_n = f"{t_ar} {target} {b_ar} اصدار {rep + 1}"
            en_n = f"{b_en} {itype.replace('_', ' ').title()} for {target_en} #{rep + 1}"
            mx_n = f"{t_ar} {b_en} #{rep + 1}"
            add(
                name=_name_variant(idx, ar_n, en_n, mx_n),
                url_key=f"{b_en.lower()}-{itype}-{rep + 1}",
                brand_raw_val=b_en,
                brand_en=b_en,
                item_type=itype,
                line="Acc",
                exact_model=f"F-{rep + 1}",
                price=p + (rep % 10),
                details={"متوافق مع": target},
                is_accessory=True,
                made_for=target,
            )

    return ShopFixture(
        slug="food",
        name="Zestora Foods",
        platform="csv",
        has_categories=False,
        rows=rows,
        branches=_branches_for("زيستورا للأغذية", "40"),
        policies=_policies_for("زيستورا للأغذية"),
    )


def build_car_parts_shop() -> ShopFixture:
    """Shop 5: Car parts (schema.org website, >=160 main + >=360 accessories)."""
    rows: list[dict[str, Any]] = []
    idx = 0

    def add(**kw: Any) -> None:
        nonlocal idx
        idx += 1
        raw_b = kw.pop("brand_raw_val", "")
        brand_raw = raw_b if idx % 2 == 0 else ""
        rows.append(_make_row(sku=f"CP-{idx:04d}", brand_raw=brand_raw, **kw))

    parts = [
        ("تيل فرامل أمامي", "brake_pads", "فرامل", "روفاك", "روفك", "Rovak", "StopPro", 1250),
        ("فلتر زيت موتور", "oil_filter", "فلاتر", "توركن", "توركين", "Torken", "PureFlow", 290),
        ("بوجيهات ليزر", "spark_plugs", "إشعال", "كاردكس", "كارديكس", "Kardex", "Ignite", 680),
        ("بطارية سيارة 70 أمبير", "battery", "بطاريات", "روفاك", "روفك", "Rovak", "Volt 70", 3900),
        ("مساعدين أمامي", "shock_absorber", "عفشة", "توركن", "توركين", "Torken", "RideMax", 2400),
        ("سير كاتينة", "timing_belt", "سيور", "كاردكس", "كارديكس", "Kardex", "BeltX", 950),
    ]
    cars = [
        ("سيدان X5", "Sedan X5"),
        ("كروس S7", "Cross S7"),
        ("هاتش M3", "Hatch M3"),
        ("دفع رباعي V9", "SUV V9"),
        ("كوبيه R2", "Coupe R2"),
    ]
    for t_ar, itype, cat, b_ar1, b_ar2, b_en, line, base_p in parts:
        for car, car_en in cars:
            for yr in (2022, 2023, 2024, 2025, 2026):
                b_ar = b_ar1 if idx % 2 == 0 else b_ar2
                ar_n = f"{t_ar} {b_ar} {line} {car} {yr}"
                en_n = f"{b_en} {line} {itype.replace('_', ' ').title()} {car_en} {yr}"
                mx_n = f"{t_ar} {b_en} {line} {car} {yr}"
                uspecs = [(70.0, "ah")] if itype == "battery" else []
                add(
                    name=_name_variant(idx, ar_n, en_n, mx_n),
                    url_key=f"{b_en.lower()}-{itype}-{yr}-{idx}",
                    category=cat,
                    brand_raw_val=b_en,
                    brand_en=b_en,
                    item_type=itype,
                    line=line,
                    exact_model=f"{line} {yr}",
                    price=base_p + (yr - 2022) * 80,
                    unit_specs=uspecs,
                    details={"متوافق مع": f"{car} {yr}", "الضمان": "6 شهور"},
                )

    car_acc = [
        (
            "غطاء سيارة مقاوم للماء لـ",
            "car_cover",
            "اكسسوارات سيارات",
            "روفاك",
            "Rovak",
            "سيدان X5",
            "Sedan X5",
            890,
        ),
        (
            "دواسات أرضية متوافق مع",
            "floor_mats",
            "اكسسوارات سيارات",
            "توركن",
            "Torken",
            "كروس S7",
            "Cross S7",
            650,
        ),
        (
            "حامل موبايل للتابلوه",
            "phone_mount",
            "اكسسوارات سيارات",
            "كاردكس",
            "Kardex",
            "سيدان X5",
            "Sedan X5",
            220,
        ),
        (
            "مساحات زجاج لـ",
            "wiper_blades",
            "اكسسوارات سيارات",
            "روفاك",
            "Rovak",
            "هاتش M3",
            "Hatch M3",
            310,
        ),
        ("مفتاح عجل صليبة", "lug_wrench", "عدد سيارات", "توركن", "Torken", "عجل", "Wheel", 280),
        (
            "كابل اشتراك بطارية لـ",
            "jumper_cable",
            "اكسسوارات بطارية",
            "روفاك",
            "Rovak",
            "بطارية",
            "Battery",
            410,
        ),
        (
            "معطر سيارة",
            "air_freshener",
            "عناية سيارات",
            "كاردكس",
            "Kardex",
            "تابلوه",
            "Dashboard",
            95,
        ),
        (
            "شماسة زجاج أمامي",
            "sunshade",
            "اكسسوارات سيارات",
            "توركن",
            "Torken",
            "زجاج",
            "Windshield",
            160,
        ),
    ]
    for rep in range(46):
        for t_ar, itype, cat, b_ar, b_en, target, target_en, p in car_acc:
            ar_n = f"{t_ar} {target} {b_ar} اصدار {rep + 1}"
            en_n = f"{b_en} {itype.replace('_', ' ').title()} for {target_en} #{rep + 1}"
            mx_n = f"{t_ar} {b_en} #{rep + 1}"
            add(
                name=_name_variant(idx, ar_n, en_n, mx_n),
                url_key=f"{b_en.lower()}-{itype}-{rep + 1}",
                category=cat,
                brand_raw_val=b_en,
                brand_en=b_en,
                item_type=itype,
                line="Acc",
                exact_model=f"C-{rep + 1}",
                price=p + (rep % 15) * 10,
                details={"متوافق مع": target},
                is_accessory=True,
                made_for=target,
            )

    return ShopFixture(
        slug="car_parts",
        name="Rovak Auto Parts",
        platform="schema_org",
        has_categories=True,
        rows=rows,
        branches=_branches_for("روفاك لقطع الغيار", "50"),
        policies=_policies_for("روفاك لقطع الغيار"),
    )


def build_furniture_shop() -> ShopFixture:
    """Shop 6: Furniture (schema.org website, materials and colours 100% consistent)."""
    rows: list[dict[str, Any]] = []
    idx = 0

    def add(**kw: Any) -> None:
        nonlocal idx
        idx += 1
        raw_b = kw.pop("brand_raw_val", "")
        brand_raw = raw_b if idx % 2 == 0 else ""
        rows.append(_make_row(sku=f"FN-{idx:04d}", brand_raw=brand_raw, **kw))

    furn_materials = [("خشب زان", "Beech"), ("خشب موسكي", "Pine"), ("معدن", "Metal")]
    furn_colors = [
        ("أحمر", "Red", "red"),
        ("بني", "Brown", "brown"),
        ("رمادي", "Gray", "gray"),
        ("أبيض", "White", "white"),
    ]
    pieces = [
        (
            "سرير نوم",
            "bed",
            "غرف نوم",
            "دوميرا",
            "دوميرة",
            "Domira",
            "Royal",
            [120, 160, 180],
            11500,
        ),
        (
            "كنبة ثلاثية",
            "sofa",
            "غرف معيشة",
            "ارتوف",
            "آرتوف",
            "Artov",
            "Lounge",
            [200, 220],
            14800,
        ),
        ("ترابيزة سفرة", "table", "سفرة", "بافارو", "بفارو", "Bavaro", "Dine", [160, 200], 9800),
        ("مكتب دراسة", "desk", "مكاتب", "دوميرا", "دوميرة", "Domira", "Study", [120, 140], 4600),
        (
            "دولاب ملابس",
            "wardrobe",
            "غرف نوم",
            "بافارو",
            "بفارو",
            "Bavaro",
            "Closet",
            [180, 220],
            17500,
        ),
        ("كرسي مكتب", "chair", "مكاتب", "ارتوف", "آرتوف", "Artov", "Ergo", [60, 70], 3400),
    ]
    for t_ar, itype, cat, b_ar1, b_ar2, b_en, line, widths, base_p in pieces:
        for m_ar, m_en in furn_materials:
            for c_ar, c_en, c_slug in furn_colors:
                for w in widths:
                    b_ar = b_ar1 if idx % 2 == 0 else b_ar2
                    ar_n = f"{t_ar} {b_ar} {m_ar} {c_ar} مقاس {w} سم"
                    en_n = f"{b_en} {line} {m_en} {itype.title()} {c_en} {w}cm"
                    mx_n = f"{t_ar} {b_en} {m_ar} {c_ar} {w}cm"
                    add(
                        name=_name_variant(idx, ar_n, en_n, mx_n),
                        url_key=f"{b_en.lower()}-{itype}-{m_en.lower()}-{c_slug}-{w}cm",
                        category=cat,
                        brand_raw_val=b_en,
                        brand_en=b_en,
                        item_type=itype,
                        line=line,
                        exact_model=f"{line} {w}",
                        price=base_p + (w * 10),
                        color_ar=c_ar,
                        color_en=c_en,
                        material_ar=m_ar,
                        material_en=m_en,
                        unit_specs=[(float(w), "cm")],
                        details={
                            "الخامة": m_ar,
                            "اللون": c_ar,
                            "العرض": f"{w} سم",
                            "الضمان": "سنتان",
                        },
                    )

    furn_acc = [
        ("غطاء كنبة لـ", "sofa_cover", "مفروشات", "ارتوف", "Artov", "كنبة", "Sofa", 750),
        ("كوشنز ديكور متوافق مع", "cushion", "مفروشات", "دوميرا", "Domira", "كنبة", "Sofa", 190),
        ("مفرش سرير لـ", "bedspread", "مفروشات", "دوميرا", "Domira", "سرير", "Bed", 1100),
        ("منظم أدراج لمكتب", "drawer_organizer", "تنظيم", "بافارو", "Bavaro", "مكتب", "Desk", 240),
        (
            "واقي أرجل كراسي",
            "floor_protector",
            "اكسسوارات أثاث",
            "ارتوف",
            "Artov",
            "كرسي",
            "Chair",
            110,
        ),
        ("مفرش سفرة لـ", "tablecloth", "مفروشات", "بافارو", "Bavaro", "ترابيزة", "Table", 420),
        ("مرتبة طبية لـ", "mattress_pad", "مفروشات", "دوميرا", "Domira", "سرير", "Bed", 2100),
        ("لمبة مكتب LED", "desk_lamp", "إضاءة", "ارتوف", "Artov", "مكتب", "Desk", 580),
    ]
    for rep in range(46):
        for t_ar, itype, cat, b_ar, b_en, target, target_en, p in furn_acc:
            ar_n = f"{t_ar} {target} {b_ar} اصدار {rep + 1}"
            en_n = f"{b_en} {itype.replace('_', ' ').title()} for {target_en} #{rep + 1}"
            mx_n = f"{t_ar} {b_en} #{rep + 1}"
            add(
                name=_name_variant(idx, ar_n, en_n, mx_n),
                url_key=f"{b_en.lower()}-{itype}-{rep + 1}",
                category=cat,
                brand_raw_val=b_en,
                brand_en=b_en,
                item_type=itype,
                line="Acc",
                exact_model=f"N-{rep + 1}",
                price=p + (rep % 10) * 15,
                details={"متوافق مع": target},
                is_accessory=True,
                made_for=target,
            )

    return ShopFixture(
        slug="furniture",
        name="Domira Home",
        platform="schema_org",
        has_categories=True,
        rows=rows,
        branches=_branches_for("دوميرا للأثاث", "60"),
        policies=_policies_for("دوميرا للأثاث"),
    )


def all_six_shops() -> list[ShopFixture]:
    return [
        build_electronics_shop(),
        build_clothes_shop(),
        build_medicine_shop(),
        build_food_shop(),
        build_car_parts_shop(),
        build_furniture_shop(),
    ]


def build_scale_50k_rows() -> list[dict[str, str]]:
    """50,000-row catalogue for the 300 ms latency benchmark (A8)."""
    brands = ("Zorvan", "Keltrix", "Vexora", "Nuvra", "Mavrix", "Tobyx", "Melara", "Sovira")
    types = ("phone", "charger", "tv", "laptop", "headphones", "blender", "shirt", "bed")
    colors = ("أسود", "أبيض", "أزرق", "رمادي")
    rows: list[dict[str, str]] = []
    for i in range(50_000):
        b = brands[i % len(brands)]
        t = types[(i // 8) % len(types)]
        c = colors[(i // 64) % len(colors)]
        mod = f"M{i % 200}"
        rows.append(
            {
                "sku": f"SC-{i:05d}",
                "name": f"{b} {t} {mod} {c}",
                "price": str(500 + (i % 50) * 100),
                "currency": "EGP",
                "description": f"اللون: {c}\nالضمان: سنة",
                "url": f"https://scale.example.test/{b.lower()}-{t}-{mod.lower()}-{i}",
                "image": "",
                "in_stock": "yes",
            }
        )
    return rows
