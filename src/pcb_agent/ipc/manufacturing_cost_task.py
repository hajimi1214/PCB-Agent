"""Strict JSON adapter for deterministic PCB fabrication and SMT costing."""
from __future__ import annotations

from dataclasses import fields, is_dataclass
from datetime import datetime
from decimal import Decimal, InvalidOperation
from enum import Enum
import re
from typing import Any

from pcb_agent.core.manufacturing_cost import (
    BoardSpec,
    ManufacturingQuote,
    ManufacturingScenario,
    QuoteApplicability,
    QuoteStatus,
    QuoteTier,
    compare_manufacturing_scenarios,
)


_DECIMAL = re.compile(r"^(?:0|[1-9][0-9]{0,17})(?:\.[0-9]{1,9})?$")
_CURRENCY = re.compile(r"^[A-Z]{3}$")
_MAX_SCENARIOS = 32
_MAX_TIERS = 100


def _object(value: Any, required: set[str], optional: set[str] = frozenset()) -> dict[str, Any]:
    if (not isinstance(value, dict) or not required.issubset(value) or
            not set(value).issubset(required | optional)):
        raise ValueError("invalid_object_shape")
    return value


def _text(value: Any, code: str, *, maximum: int = 512, optional: bool = False) -> str | None:
    if optional and value is None:
        return None
    if not isinstance(value, str) or not value.strip() or len(value) > maximum:
        raise ValueError(code)
    return value.strip()


def _decimal(value: Any, code: str) -> Decimal:
    if not isinstance(value, str) or len(value) > 28 or not _DECIMAL.fullmatch(value):
        raise ValueError(code)
    try:
        result = Decimal(value)
    except InvalidOperation:
        raise ValueError(code) from None
    if not result.is_finite():
        raise ValueError(code)
    return result


def _timestamp(value: Any, code: str, *, optional: bool = False) -> str | None:
    if optional and value is None:
        return None
    text = _text(value, code, maximum=64)
    try:
        parsed = datetime.fromisoformat(text.replace("Z", "+00:00"))
    except ValueError:
        raise ValueError(code) from None
    if parsed.tzinfo is None or parsed.utcoffset() is None:
        raise ValueError(code)
    return text


def _integer(value: Any, code: str, *, minimum: int = 0, maximum: int = 2_000_000_000) -> int:
    if isinstance(value, bool) or not isinstance(value, int) or not minimum <= value <= maximum:
        raise ValueError(code)
    return value


def _optional_integer(value: Any, code: str, *, maximum: int = 2_000_000_000) -> int | None:
    if value is None:
        return None
    return _integer(value, code, maximum=maximum)


def _currency(value: Any, *, optional: bool = False) -> str | None:
    if optional and value is None:
        return None
    if not isinstance(value, str) or not _CURRENCY.fullmatch(value):
        raise ValueError("invalid_currency")
    return value


def _board(value: Any) -> BoardSpec:
    row = _object(
        value,
        {"width_mm", "height_mm", "area_mm2", "layer_count", "thickness_mm", "surface_finish"},
        {"component_count", "smt_sides"},
    )
    return BoardSpec(
        width_mm=_decimal(row["width_mm"], "invalid_board_width"),
        height_mm=_decimal(row["height_mm"], "invalid_board_height"),
        area_mm2=_decimal(row["area_mm2"], "invalid_board_area"),
        layer_count=_integer(row["layer_count"], "invalid_layer_count", minimum=1, maximum=64),
        thickness_mm=_decimal(row["thickness_mm"], "invalid_board_thickness"),
        surface_finish=_text(row["surface_finish"], "invalid_surface_finish", maximum=64),
        component_count=_optional_integer(row.get("component_count"), "invalid_component_count"),
        smt_sides=_optional_integer(row.get("smt_sides"), "invalid_smt_sides", maximum=2),
    )


def _applicability(value: Any) -> QuoteApplicability:
    row = _object(
        value,
        {"layer_count", "thickness_mm", "surface_finish"},
        {"max_width_mm", "max_height_mm", "max_area_mm2", "max_components", "max_smt_sides"},
    )

    def optional_decimal(name: str) -> Decimal | None:
        raw = row.get(name)
        return None if raw is None else _decimal(raw, f"invalid_{name}")

    return QuoteApplicability(
        layer_count=_integer(row["layer_count"], "invalid_quote_layer_count", minimum=1, maximum=64),
        thickness_mm=_decimal(row["thickness_mm"], "invalid_quote_thickness"),
        surface_finish=_text(row["surface_finish"], "invalid_quote_surface_finish", maximum=64),
        max_width_mm=optional_decimal("max_width_mm"),
        max_height_mm=optional_decimal("max_height_mm"),
        max_area_mm2=optional_decimal("max_area_mm2"),
        max_components=_optional_integer(row.get("max_components"), "invalid_quote_max_components"),
        max_smt_sides=_optional_integer(row.get("max_smt_sides"), "invalid_quote_max_smt_sides", maximum=2),
    )


def _quote(value: Any) -> ManufacturingQuote:
    row = _object(
        value,
        {"status"},
        {"currency", "source", "updated_at", "valid_until", "applicability", "tiers", "reason"},
    )
    try:
        status = QuoteStatus(_text(row["status"], "invalid_quote_status", maximum=16))
    except ValueError:
        raise ValueError("invalid_quote_status") from None

    currency = _currency(row.get("currency"), optional=True)
    source = _text(row.get("source"), "invalid_quote_source", maximum=512, optional=True)
    updated_at = _timestamp(row.get("updated_at"), "invalid_quote_updated_at", optional=True)
    valid_until = _timestamp(row.get("valid_until"), "invalid_quote_valid_until", optional=True)
    reason = _text(row.get("reason"), "invalid_quote_reason", maximum=128, optional=True)

    raw_tiers = row.get("tiers", [])
    if not isinstance(raw_tiers, list) or len(raw_tiers) > _MAX_TIERS:
        raise ValueError("invalid_quote_tiers")
    tiers = []
    for raw_tier in raw_tiers:
        tier = _object(raw_tier, {"quantity_break", "unit_price"})
        tiers.append(QuoteTier(
            quantity_break=_integer(tier["quantity_break"], "invalid_quantity_break", minimum=1),
            unit_price=_decimal(tier["unit_price"], "invalid_unit_price"),
        ))

    raw_applicability = row.get("applicability")
    applicability = None if raw_applicability is None else _applicability(raw_applicability)
    return ManufacturingQuote(
        status=status,
        currency=currency,
        source=source,
        updated_at=updated_at,
        valid_until=valid_until,
        applicability=applicability,
        tiers=tuple(tiers),
        reason=reason,
    )


def parse_manufacturing_cost_input(value: Any) -> tuple[tuple[ManufacturingScenario, ...], int, str, bool]:
    """Decode bounded caller-supplied quote facts for the manufacturing core."""
    root = _object(value, {"order_quantity", "as_of", "scenarios"}, {"smt_required"})
    order_quantity = _integer(root["order_quantity"], "invalid_order_quantity", minimum=1, maximum=1_000_000)
    as_of = _timestamp(root["as_of"], "invalid_as_of")
    smt_required = root.get("smt_required", False)
    if type(smt_required) is not bool:
        raise ValueError("invalid_smt_required")

    rows = root["scenarios"]
    if not isinstance(rows, list) or not 2 <= len(rows) <= _MAX_SCENARIOS:
        raise ValueError("invalid_scenarios")
    scenarios = []
    for raw in rows:
        row = _object(raw, {"name", "board", "fabrication_quote"}, {"smt_quote"})
        smt_quote = None if row.get("smt_quote") is None else _quote(row["smt_quote"])
        scenarios.append(ManufacturingScenario(
            name=_text(row["name"], "invalid_scenario_name", maximum=128),
            board=_board(row["board"]),
            fabrication_quote=_quote(row["fabrication_quote"]),
            smt_quote=smt_quote,
        ))
    return tuple(scenarios), order_quantity, as_of, smt_required


def _json_value(value: Any) -> Any:
    if isinstance(value, Decimal):
        return str(value)
    if isinstance(value, Enum):
        return value.value
    if is_dataclass(value) and not isinstance(value, type):
        return {field.name: _json_value(getattr(value, field.name)) for field in fields(value)}
    if isinstance(value, (tuple, list)):
        return [_json_value(item) for item in value]
    if isinstance(value, dict):
        return {key: _json_value(item) for key, item in value.items()}
    return value


def run_manufacturing_cost_task(value: Any) -> dict[str, Any]:
    scenarios, order_quantity, as_of, smt_required = parse_manufacturing_cost_input(value)
    result = compare_manufacturing_scenarios(
        scenarios, order_quantity, as_of=as_of, smt_required=smt_required,
    )
    return _json_value(result)
