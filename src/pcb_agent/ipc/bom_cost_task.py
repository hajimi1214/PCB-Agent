"""Strict JSON decoder and result serializer for the BOM cost IPC task."""

from __future__ import annotations

from dataclasses import fields, is_dataclass
from decimal import Decimal, InvalidOperation
from enum import Enum
import re
from typing import Any

from pcb_agent.core.bom_cost import (
    BomLine,
    PartCandidate,
    PriceFact,
    PriceTier,
    PriceStatus,
    optimize_bom,
)


_CURRENCY = re.compile(r"^[A-Z]{3}$")
_DECIMAL = re.compile(r"^(?:0|[1-9][0-9]{0,17})(?:\.[0-9]{1,8})?$")
_HARD_FACTS = (
    "electrical_compatible",
    "package_compatible",
    "temperature_ok",
    "power_ok",
    "manufacturing_ok",
)


def _object(value: Any, required: set[str], optional: set[str] = frozenset()) -> dict[str, Any]:
    if not isinstance(value, dict) or not required.issubset(value) or not set(value).issubset(required | optional):
        raise ValueError("invalid_object_shape")
    return value


def _text(value: Any, *, maximum: int = 512, optional: bool = False) -> str | None:
    if optional and value is None:
        return None
    if not isinstance(value, str) or not value.strip() or len(value) > maximum:
        raise ValueError("invalid_text")
    return value


def _optional_trimmed_text(value: Any, *, maximum: int) -> str | None:
    if value is None:
        return None
    if not isinstance(value, str) or len(value) > maximum * 2:
        raise ValueError("invalid_text")
    value = value.strip()
    if not value or len(value) > maximum:
        raise ValueError("invalid_text")
    return value


def _optional_nonnegative_int(value: Any) -> int | None:
    if value is None:
        return None
    if isinstance(value, bool) or not isinstance(value, int) or value < 0 or value > 2_000_000_000:
        raise ValueError("invalid_nonnegative_integer")
    return value


def _positive_int(value: Any, *, maximum: int = 2_000_000_000) -> int:
    if isinstance(value, bool) or not isinstance(value, int) or not 1 <= value <= maximum:
        raise ValueError("invalid_positive_integer")
    return value


def _price(value: Any) -> PriceFact:
    row = _object(value, {"status"}, {"currency", "quantity", "unit_price", "source", "updated_at", "reason"})
    try:
        status = PriceStatus(_text(row["status"], maximum=16))
    except ValueError as exc:
        raise ValueError("invalid_price_status") from exc

    currency = row.get("currency")
    if currency is not None and (not isinstance(currency, str) or not _CURRENCY.fullmatch(currency)):
        raise ValueError("invalid_currency")
    tier_quantity = _optional_nonnegative_int(row.get("quantity"))
    unit_price = None
    if "unit_price" in row:
        raw_price = row["unit_price"]
        if not isinstance(raw_price, str) or len(raw_price) > 27 or not _DECIMAL.fullmatch(raw_price):
            raise ValueError("invalid_unit_price")
        try:
            unit_price = Decimal(raw_price)
        except InvalidOperation as exc:
            raise ValueError("invalid_unit_price") from exc

    return PriceFact(
        status=status,
        currency=currency,
        quantity=tier_quantity,
        unit_price=unit_price,
        source=_text(row.get("source"), maximum=512, optional=True),
        updated_at=_text(row.get("updated_at"), maximum=64, optional=True),
        reason=_text(row.get("reason"), maximum=128, optional=True),
    )


def _price_tier(value: Any) -> PriceTier:
    price = _price(value)
    return PriceTier(
        status=price.status,
        currency=price.currency,
        quantity=price.quantity,
        unit_price=price.unit_price,
        source=price.source,
        updated_at=price.updated_at,
        reason=price.reason,
    )


def parse_bom_cost_input(value: Any) -> tuple[list[BomLine], int, str | None, dict[str, Any] | None, tuple[str, ...]]:
    """Decode an exact, bounded JSON shape to the deterministic cost model."""
    root = _object(value, {"order_quantity", "lines"}, {"currency", "budget", "preferred_brands"})
    order_quantity = _positive_int(root["order_quantity"], maximum=1_000_000)
    currency = root.get("currency")
    if currency is not None and (not isinstance(currency, str) or not _CURRENCY.fullmatch(currency)):
        raise ValueError("invalid_currency")
    budget = None
    if "budget" in root:
        budget_row = _object(root["budget"], {"currency", "amount"})
        budget_currency = budget_row["currency"]
        if not isinstance(budget_currency, str) or not _CURRENCY.fullmatch(budget_currency):
            raise ValueError("invalid_budget_currency")
        raw_amount = budget_row["amount"]
        if not isinstance(raw_amount, str) or len(raw_amount) > 27 or not _DECIMAL.fullmatch(raw_amount):
            raise ValueError("invalid_budget_amount")
        try:
            budget_amount = Decimal(raw_amount)
        except InvalidOperation as exc:
            raise ValueError("invalid_budget_amount") from exc
        budget = {"currency": budget_currency, "amount": budget_amount}
    preferred_brands = root.get("preferred_brands", [])
    if not isinstance(preferred_brands, list) or len(preferred_brands) > 32:
        raise ValueError("invalid_preferred_brands")
    normalized_brands = []
    seen_brands = set()
    for brand in preferred_brands:
        if not isinstance(brand, str) or len(brand) > 256 or not brand.strip():
            raise ValueError("invalid_preferred_brand")
        brand = brand.strip()
        if len(brand) > 128:
            raise ValueError("invalid_preferred_brand")
        normalized = brand.casefold()
        if normalized in seen_brands:
            raise ValueError("duplicate_preferred_brand")
        seen_brands.add(normalized)
        normalized_brands.append(brand)
    rows = root["lines"]
    if not isinstance(rows, list) or not 1 <= len(rows) <= 1_000:
        raise ValueError("invalid_bom_lines")

    lines: list[BomLine] = []
    for row in rows:
        data = _object(row, {"reference", "original_part_number", "quantity_per_board", "candidates"}, {"package"})
        reference = _text(data["reference"], maximum=128)
        original_part_number = _text(data["original_part_number"], maximum=256)
        quantity_per_board = _positive_int(data["quantity_per_board"])
        package = _text(data.get("package"), maximum=256, optional=True)
        candidate_rows = data["candidates"]
        if not isinstance(candidate_rows, list) or len(candidate_rows) > 100:
            raise ValueError("invalid_candidates")

        candidates: list[PartCandidate] = []
        for candidate_row in candidate_rows:
            candidate_data = _object(
                candidate_row,
                {"part_number", "electrical_compatible", "package_compatible", "temperature_ok",
                 "power_ok", "manufacturing_ok", "price"},
                {"package", "brand", "stock_quantity", "lead_time_days", "manufacturing_difficulty", "price_tiers"},
            )
            hard_facts: dict[str, bool | None] = {}
            for field in _HARD_FACTS:
                fact = candidate_data[field]
                if fact is not None and not isinstance(fact, bool):
                    raise ValueError("invalid_hard_constraint")
                hard_facts[field] = fact
            price_tier_rows = candidate_data.get("price_tiers", [])
            if not isinstance(price_tier_rows, list) or len(price_tier_rows) > 100:
                raise ValueError("invalid_price_tiers")
            candidates.append(PartCandidate(
                part_number=_text(candidate_data["part_number"], maximum=256),
                package=_text(candidate_data.get("package"), maximum=256, optional=True),
                brand=_optional_trimmed_text(candidate_data.get("brand"), maximum=128),
                **hard_facts,
                price=_price(candidate_data["price"]),
                price_tiers=tuple(_price_tier(tier) for tier in price_tier_rows),
                stock_quantity=_optional_nonnegative_int(candidate_data.get("stock_quantity")),
                lead_time_days=_optional_nonnegative_int(candidate_data.get("lead_time_days")),
                manufacturing_difficulty=_optional_nonnegative_int(candidate_data.get("manufacturing_difficulty")),
            ))
        lines.append(BomLine(reference, original_part_number, quantity_per_board, package, tuple(candidates)))
    return lines, order_quantity, currency, budget, tuple(normalized_brands)


def run_bom_cost_task(value: Any) -> dict[str, Any]:
    lines, order_quantity, currency, budget, preferred_brands = parse_bom_cost_input(value)
    return to_json_value(optimize_bom(lines, order_quantity, currency=currency, budget=budget,
                                      preferred_brands=preferred_brands))


def to_json_value(value: Any) -> Any:
    if isinstance(value, Decimal):
        return str(value)
    if isinstance(value, Enum):
        return value.value
    if is_dataclass(value) and not isinstance(value, type):
        return {item.name: to_json_value(getattr(value, item.name)) for item in fields(value)}
    if isinstance(value, (tuple, list)):
        return [to_json_value(item) for item in value]
    if isinstance(value, dict):
        return {key: to_json_value(item) for key, item in value.items()}
    return value
