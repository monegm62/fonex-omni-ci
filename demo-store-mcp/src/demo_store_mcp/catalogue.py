"""Seed data: an invented catalogue (40 products) and a handful of orders in different states.

All brands (Nova, Orion, Vexa, Lumio, Arcus), customers, mobiles (0100 000 0xxx) and emails
(example.com) are fake. Prices are in Egyptian pounds (EGP).
"""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime, timedelta
from typing import Literal

Category = Literal["laptops", "screens", "phones", "accessories"]
PaymentMethod = Literal["cash_on_delivery", "online"]
OrderState = Literal["pending", "pending_payment", "processing", "shipped", "delivered", "canceled"]


@dataclass
class Product:
    sku: str
    name_en: str
    name_ar: str
    brand: str
    category: Category
    price_egp: int
    stock_qty: int
    cpu: str = ""
    ram_gb: int = 0
    storage_gb: int = 0
    storage_type: str = ""
    gpu: str = ""
    screen_inches: float = 0.0
    refresh_hz: int = 0
    warranty_months: int = 12
    # What the nightly knowledge-base export last saw. Live price/stock (above) can differ,
    # which is exactly why the agent must call check_items before quoting.
    kb_price_egp: int | None = None
    kb_in_stock: bool | None = None

    @property
    def snapshot_price(self) -> int:
        return self.kb_price_egp if self.kb_price_egp is not None else self.price_egp

    @property
    def snapshot_in_stock(self) -> bool:
        return self.kb_in_stock if self.kb_in_stock is not None else self.stock_qty > 0


@dataclass
class OrderLine:
    sku: str
    name_en: str
    name_ar: str
    qty: int
    unit_price_egp: int

    @property
    def line_total_egp(self) -> int:
        return self.qty * self.unit_price_egp


@dataclass
class Order:
    number: str
    mobile: str
    email: str
    full_name: str
    city: str
    address: str
    payment_method: PaymentMethod
    state: OrderState
    lines: list[OrderLine]
    delivery_fee_egp: int
    created_at: datetime
    paid: bool = False
    tracking_number: str | None = None
    payment_links_issued: int = 0
    history: list[str] = field(default_factory=list)

    @property
    def subtotal_egp(self) -> int:
        return sum(line.line_total_egp for line in self.lines)

    @property
    def grand_total_egp(self) -> int:
        return self.subtotal_egp + self.delivery_fee_egp


def _laptop(
    sku: str,
    name_en: str,
    name_ar: str,
    brand: str,
    price: int,
    qty: int,
    cpu: str,
    ram: int,
    storage: int,
    storage_type: str,
    screen: float,
    gpu: str = "Integrated",
    refresh: int = 60,
) -> Product:
    return Product(
        sku=sku,
        name_en=name_en,
        name_ar=name_ar,
        brand=brand,
        category="laptops",
        price_egp=price,
        stock_qty=qty,
        cpu=cpu,
        ram_gb=ram,
        storage_gb=storage,
        storage_type=storage_type,
        gpu=gpu,
        screen_inches=screen,
        refresh_hz=refresh,
        warranty_months=24,
    )


def _screen(
    sku: str, name_en: str, name_ar: str, brand: str, price: int, qty: int, inches: float, hz: int
) -> Product:
    return Product(
        sku=sku,
        name_en=name_en,
        name_ar=name_ar,
        brand=brand,
        category="screens",
        price_egp=price,
        stock_qty=qty,
        screen_inches=inches,
        refresh_hz=hz,
        warranty_months=36,
    )


def _phone(
    sku: str,
    name_en: str,
    name_ar: str,
    brand: str,
    price: int,
    qty: int,
    ram: int,
    storage: int,
    inches: float,
) -> Product:
    return Product(
        sku=sku,
        name_en=name_en,
        name_ar=name_ar,
        brand=brand,
        category="phones",
        price_egp=price,
        stock_qty=qty,
        ram_gb=ram,
        storage_gb=storage,
        storage_type="Internal",
        screen_inches=inches,
        refresh_hz=120 if price >= 15000 else 90,
    )


def _accessory(sku: str, name_en: str, name_ar: str, brand: str, price: int, qty: int) -> Product:
    return Product(
        sku=sku,
        name_en=name_en,
        name_ar=name_ar,
        brand=brand,
        category="accessories",
        price_egp=price,
        stock_qty=qty,
        warranty_months=6,
    )


def seed_products() -> list[Product]:
    """The 40-product catalogue, in a fixed order (the CSV export relies on it)."""
    products = [
        # Laptops (12)
        _laptop(
            "NV-LT-101",
            "Nova Book 14",
            "لابتوب نوفا بوك 14",
            "Nova",
            28999,
            9,
            "Intel Core i5",
            8,
            512,
            "SSD",
            14.0,
        ),
        _laptop(
            "NV-LT-102",
            "Nova Book 15 Plus",
            "لابتوب نوفا بوك 15 بلس",
            "Nova",
            41499,
            6,
            "Intel Core i7",
            16,
            512,
            "SSD",
            15.6,
        ),
        _laptop(
            "NV-LT-103",
            "Nova Book Air 13",
            "لابتوب نوفا بوك اير 13",
            "Nova",
            23999,
            11,
            "AMD Ryzen 5",
            8,
            256,
            "SSD",
            13.3,
        ),
        _laptop(
            "OR-LT-201",
            "Orion Gamer 15",
            "لابتوب أوريون جيمر 15",
            "Orion",
            59999,
            4,
            "Intel Core i7",
            16,
            1024,
            "SSD",
            15.6,
            "RTX 4060",
            144,
        ),
        _laptop(
            "OR-LT-202",
            "Orion Gamer 17 Max",
            "لابتوب أوريون جيمر 17 ماكس",
            "Orion",
            89999,
            2,
            "Intel Core i9",
            32,
            1024,
            "SSD",
            17.3,
            "RTX 4070",
            165,
        ),
        _laptop(
            "OR-LT-203",
            "Orion Pro 14",
            "لابتوب أوريون برو 14",
            "Orion",
            47999,
            5,
            "AMD Ryzen 7",
            16,
            1024,
            "SSD",
            14.0,
        ),
        _laptop(
            "VX-LT-301",
            "Vexa Student 15",
            "لابتوب فيكسا ستيودنت 15",
            "Vexa",
            11999,
            15,
            "Intel Celeron",
            4,
            128,
            "eMMC",
            15.6,
        ),
        _laptop(
            "VX-LT-302",
            "Vexa Slim 14",
            "لابتوب فيكسا سليم 14",
            "Vexa",
            17499,
            8,
            "Intel Core i3",
            8,
            256,
            "SSD",
            14.0,
        ),
        _laptop(
            "VX-LT-303",
            "Vexa Slim 15",
            "لابتوب فيكسا سليم 15",
            "Vexa",
            25999,
            0,
            "Intel Core i5",
            8,
            512,
            "SSD",
            15.6,
        ),
        _laptop(
            "LM-LT-401",
            "Lumio Flip 14 2-in-1",
            "لابتوب لوميو فليب 14 تو إن ون",
            "Lumio",
            36999,
            3,
            "Intel Core i5",
            16,
            512,
            "SSD",
            14.0,
        ),
        _laptop(
            "LM-LT-402",
            "Lumio Creator 16",
            "لابتوب لوميو كرييتور 16",
            "Lumio",
            74999,
            2,
            "Intel Core i7",
            32,
            1024,
            "SSD",
            16.0,
            "RTX 4060",
            120,
        ),
        _laptop(
            "AR-LT-501",
            "Arcus Work 15",
            "لابتوب أركوس وورك 15",
            "Arcus",
            15999,
            7,
            "AMD Ryzen 3",
            8,
            1024,
            "HDD",
            15.6,
        ),
        # Screens (8)
        _screen(
            "NV-SC-111",
            "Nova View 24 FHD",
            "شاشة نوفا فيو 24 فل اتش دي",
            "Nova",
            4999,
            20,
            24.0,
            75,
        ),
        _screen(
            "NV-SC-112",
            "Nova View 27 QHD",
            "شاشة نوفا فيو 27 كيو اتش دي",
            "Nova",
            11499,
            2,
            27.0,
            165,
        ),
        _screen(
            "OR-SC-211", "Orion Arena 27", "شاشة أوريون أرينا 27", "Orion", 17999, 6, 27.0, 240
        ),
        _screen(
            "OR-SC-212",
            "Orion Arena 32 Curved 4K",
            "شاشة أوريون أرينا 32 منحنية 4K",
            "Orion",
            27999,
            3,
            32.0,
            144,
        ),
        _screen("VX-SC-311", "Vexa Basic 22", "شاشة فيكسا بيسك 22", "Vexa", 3299, 25, 22.0, 60),
        _screen(
            "LM-SC-411",
            "Lumio Studio 27 4K",
            "شاشة لوميو ستوديو 27 4K",
            "Lumio",
            15499,
            4,
            27.0,
            60,
        ),
        _screen(
            "LM-SC-412",
            "Lumio Studio 32 4K",
            "شاشة لوميو ستوديو 32 4K",
            "Lumio",
            21999,
            0,
            32.0,
            60,
        ),
        _screen(
            "AR-SC-511", "Arcus Office 24", "شاشة أركوس أوفيس 24", "Arcus", 5799, 12, 24.0, 100
        ),
        # Phones (12)
        _phone("NV-PH-121", "Nova X1", "موبايل نوفا X1", "Nova", 8999, 18, 6, 128, 6.5),
        _phone("NV-PH-122", "Nova X1 Pro", "موبايل نوفا X1 برو", "Nova", 13499, 10, 8, 256, 6.6),
        _phone(
            "NV-PH-123", "Nova X2 Ultra", "موبايل نوفا X2 الترا", "Nova", 32999, 5, 12, 512, 6.8
        ),
        _phone("OR-PH-221", "Orion Neo 5G", "موبايل أوريون نيو 5G", "Orion", 16999, 7, 8, 256, 6.7),
        _phone(
            "OR-PH-222", "Orion Neo Lite", "موبايل أوريون نيو لايت", "Orion", 6499, 22, 4, 128, 6.5
        ),
        _phone("OR-PH-223", "Orion Fold", "موبايل أوريون فولد", "Orion", 64999, 0, 12, 512, 7.6),
        _phone("VX-PH-321", "Vexa A10", "موبايل فيكسا A10", "Vexa", 4799, 30, 4, 64, 6.5),
        _phone("VX-PH-322", "Vexa A20", "موبايل فيكسا A20", "Vexa", 6999, 14, 6, 128, 6.6),
        _phone("VX-PH-323", "Vexa A30", "موبايل فيكسا A30", "Vexa", 9999, 0, 8, 256, 6.7),
        _phone("LM-PH-421", "Lumio Snap", "موبايل لوميو سناب", "Lumio", 19999, 6, 8, 256, 6.6),
        _phone(
            "LM-PH-422", "Lumio Snap Max", "موبايل لوميو سناب ماكس", "Lumio", 27499, 3, 12, 512, 6.8
        ),
        _phone("AR-PH-521", "Arcus Rugged", "موبايل أركوس راجد", "Arcus", 11999, 8, 6, 128, 6.3),
        # Accessories (8)
        _accessory(
            "NV-AC-131", "Nova Buds wireless earbuds", "سماعة نوفا بادز لاسلكية", "Nova", 1499, 40
        ),
        _accessory(
            "NV-AC-132", "Nova 65W USB-C charger", "شاحن نوفا 65 وات USB-C", "Nova", 899, 35
        ),
        _accessory(
            "OR-AC-231", "Orion RGB gaming mouse", "ماوس أوريون جيمنج RGB", "Orion", 1199, 25
        ),
        _accessory(
            "OR-AC-232", "Orion mechanical keyboard", "كيبورد أوريون ميكانيكال", "Orion", 2799, 12
        ),
        _accessory(
            "VX-AC-331", "Vexa laptop backpack 15.6", "شنطة لابتوب فيكسا 15.6", "Vexa", 999, 30
        ),
        _accessory(
            "VX-AC-332",
            "Vexa 20000mAh power bank",
            "باور بانك فيكسا 20000 مللي أمبير",
            "Vexa",
            1299,
            18,
        ),
        _accessory("LM-AC-431", "Lumio 1080p webcam", "كاميرا ويب لوميو 1080p", "Lumio", 1899, 9),
        _accessory(
            "AR-AC-531",
            "Arcus USB-C hub 7-in-1",
            "موزع أركوس USB-C سبعة في واحد",
            "Arcus",
            1599,
            16,
        ),
    ]
    by_sku = {product.sku: product for product in products}
    # Live store drifted from the knowledge-base snapshot: a sale and a sell-out.
    by_sku["OR-LT-201"].kb_price_egp = 62999
    by_sku["VX-PH-323"].kb_in_stock = True
    return products


GREATER_CAIRO = frozenset({"cairo", "giza", "القاهرة", "الجيزة", "القاهره", "الجيزه"})
FREE_DELIVERY_FROM_EGP = 20000


def delivery_fee(city: str, subtotal_egp: int) -> int:
    """60 EGP inside Cairo/Giza, 90 EGP elsewhere, free from 20,000 EGP."""
    if subtotal_egp >= FREE_DELIVERY_FROM_EGP:
        return 0
    return 60 if city.strip().lower() in GREATER_CAIRO else 90


def _line(products: dict[str, Product], sku: str, qty: int) -> OrderLine:
    product = products[sku]
    return OrderLine(sku, product.name_en, product.name_ar, qty, product.price_egp)


def seed_orders(products: dict[str, Product], now: datetime) -> list[Order]:
    """Seven orders, one per interesting state. Mobile = 01000000 + last 3 digits of the number."""

    def order(
        suffix: str,
        state: OrderState,
        method: PaymentMethod,
        lines: list[OrderLine],
        days_ago: int,
        *,
        paid: bool = False,
        tracking: str | None = None,
        links: int = 0,
    ) -> Order:
        subtotal = sum(line.line_total_egp for line in lines)
        return Order(
            number=f"100000{suffix}",
            mobile=f"01000000{suffix}",
            email=f"customer{suffix}@example.com",
            full_name=f"Demo Customer {suffix}",
            city="Cairo",
            address=f"{suffix} Demo Street",
            payment_method=method,
            state=state,
            lines=lines,
            delivery_fee_egp=delivery_fee("Cairo", subtotal),
            created_at=now - timedelta(days=days_ago),
            paid=paid,
            tracking_number=tracking,
            payment_links_issued=links,
        )

    p = products
    return [
        order("101", "pending", "cash_on_delivery", [_line(p, "NV-AC-131", 2)], 1),
        order("102", "pending_payment", "online", [_line(p, "NV-PH-121", 1)], 1),
        order("103", "processing", "online", [_line(p, "OR-SC-211", 1)], 2, paid=True),
        order(
            "104",
            "shipped",
            "cash_on_delivery",
            [_line(p, "VX-LT-302", 1), _line(p, "OR-AC-231", 1)],
            3,
            tracking="TRK-DEMO-0104",
        ),
        order(
            "105",
            "delivered",
            "cash_on_delivery",
            [_line(p, "VX-PH-321", 1)],
            9,
            tracking="TRK-DEMO-0105",
        ),
        order("106", "canceled", "cash_on_delivery", [_line(p, "AR-AC-531", 1)], 5),
        order("107", "pending_payment", "online", [_line(p, "LM-PH-421", 1)], 1, links=3),
    ]
