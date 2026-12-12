"""Reader for the native panel's editable BOM cost draft CSV."""

from __future__ import annotations

import csv
import io
import json
import re
from typing import Any


_COLUMNS = (
    "schema_id", "row_type", "order_quantity", "currency", "budget_status", "budget_currency",
    "budget_amount", "preferred_brands_json", "line_index", "reference", "original_part_number",
    "quantity_per_board", "line_package", "candidate_index", "part_number", "brand", "candidate_package",
    "electrical_compatible", "package_compatible", "temperature_ok", "power_ok", "manufacturing_ok",
    "price_status", "price_currency", "price_quantity", "price_unit_price", "price_source",
    "price_updated_at", "price_reason", "price_tiers_json", "stock_quantity", "lead_time_days",
    "manufacturing_difficulty",
)
_UNKNOWN = re.compile(r"^UNKNOWN:")
_FORMULA = re.compile(r"^[\t\r ]*[=+@-]")
_CURRENCY = re.compile(r"^[A-Z]{3}$")


def _text(value: str) -> str | None:
    if not value or _UNKNOWN.match(value):
        return None
    if value.startswith("''"):
        return value[1:]
    if value.startswith("'") and _FORMULA.match(value[1:]):
        return value[1:]
    return value


def _integer(value: str, *, required: bool = False, minimum: int = 0) -> int | None:
    if not value or _UNKNOWN.match(value):
        if required:
            raise ValueError("required_integer_unknown")
        return None
    if not re.fullmatch(r"(?:0|[1-9][0-9]*)", value):
        raise ValueError("invalid_integer")
    result = int(value)
    if result > 2_000_000_000 or result < minimum:
        raise ValueError("integer_out_of_range")
    return result


def _boolean(value: str) -> bool | None:
    value = _text(value)
    if value is None:
        return None
    if value == "true":
        return True
    if value == "false":
        return False
    raise ValueError("invalid_boolean")


def _price(fields: list[str]) -> dict[str, Any]:
    names = ("status", "currency", "quantity", "unit_price", "source", "updated_at", "reason")
    values = dict(zip(names, fields, strict=True))
    status = _text(values["status"]) or "unknown"
    if status not in {"observed", "estimated", "unknown"}:
        raise ValueError("invalid_price_status")
    price: dict[str, Any] = {"status": status}
    for key in ("currency", "unit_price", "source", "updated_at", "reason"):
        value = _text(values[key])
        if value is not None:
            price["unit_price" if key == "unit_price" else key] = value
    if price.get("currency") is not None and not _CURRENCY.fullmatch(price["currency"]):
        raise ValueError("invalid_currency")
    quantity = _integer(values["quantity"])
    if quantity is not None:
        price["quantity"] = quantity
    return price


def _price_tiers(value: str) -> list[dict[str, Any]]:
    if not value or _UNKNOWN.match(value):
        return []
    tiers = json.loads(value)
    if not isinstance(tiers, list) or len(tiers) > 100:
        raise ValueError("invalid_price_tiers")
    result = []
    allowed = {"status", "currency", "quantity", "unit_price", "source", "updated_at", "reason"}
    for tier in tiers:
        if not isinstance(tier, dict) or set(tier) - allowed or tier.get("status") not in {"observed", "estimated", "unknown"}:
            raise ValueError("invalid_price_tier")
        row = {"status": tier["status"]}
        for key, field in tier.items():
            if key == "status" or field is None:
                continue
            if key == "quantity":
                if isinstance(field, bool) or not isinstance(field, int) or not 0 <= field <= 2_000_000_000:
                    raise ValueError("invalid_price_tier_quantity")
            elif not isinstance(field, str):
                raise ValueError("invalid_price_tier_field")
            row[key] = field
        if row.get("currency") is not None and not _CURRENCY.fullmatch(row["currency"]):
            raise ValueError("invalid_price_tier_currency")
        result.append(row)
    return result


def parse_bom_cost_input_csv(text: str) -> dict[str, Any]:
    """Decode schema /1 into the deterministic BOM cost task input shape."""
    if not isinstance(text, str) or len(text) > 4 * 1024 * 1024:
        raise ValueError("invalid_csv_size")
    try:
        rows = list(csv.reader(io.StringIO(text.removeprefix("\ufeff"), newline=""), strict=True))
    except csv.Error as error:
        raise ValueError("invalid_csv_syntax") from error
    if not 2 <= len(rows) <= 100_001 or tuple(rows[0]) != _COLUMNS or any(len(row) != len(_COLUMNS) for row in rows):
        raise ValueError("invalid_csv_header_or_rows")
    data = rows[1:]
    common = data[0][2:8]
    if any(row[0] != "pcb-agent-bom-cost-input/1" or row[2:8] != common for row in data):
        raise ValueError("inconsistent_common_fields")

    order_quantity = _integer(common[0], required=True, minimum=1)
    if order_quantity > 1_000_000:
        raise ValueError("order_quantity_out_of_range")
    currency = _text(common[1])
    if currency is not None and not _CURRENCY.fullmatch(currency):
        raise ValueError("invalid_currency")
    budget_status = common[2]
    budget_currency, budget_amount = _text(common[3]), _text(common[4])
    if budget_status not in {"provided", "not_provided"}:
        raise ValueError("invalid_budget_status")
    budget = None
    if budget_status == "provided":
        if not budget_currency or not _CURRENCY.fullmatch(budget_currency) or not budget_amount:
            raise ValueError("invalid_budget")
        budget = {"currency": budget_currency, "amount": budget_amount}
    elif budget_currency is not None or budget_amount is not None:
        raise ValueError("inconsistent_budget")
    brands_value = _text(common[5])
    brands = json.loads(brands_value) if brands_value is not None else None
    if brands is not None and (not isinstance(brands, list) or len(brands) > 32 or
                               any(not isinstance(item, str) or not item.strip() or len(item) > 128 for item in brands)):
        raise ValueError("invalid_preferred_brands")

    lines: dict[int, dict[str, Any]] = {}
    for row in data:
        line_index = _integer(row[8], required=True)
        identity = row[9:13]
        line = lines.get(line_index)
        if line is None:
            if len(lines) >= 1_000:
                raise ValueError("too_many_bom_lines")
            line = {"identity": identity, "candidates": {}, "empty": False}
            lines[line_index] = line
        elif line["identity"] != identity:
            raise ValueError("inconsistent_bom_line")
        if row[1] == "line":
            if row[13] or line["empty"] or line["candidates"] or any(
                value != "UNKNOWN:candidate_not_provided" for value in row[14:]
            ):
                raise ValueError("invalid_empty_bom_line")
            line["empty"] = True
            continue
        if row[1] != "candidate" or line["empty"]:
            raise ValueError("invalid_row_type")
        candidate_index = _integer(row[13], required=True)
        if candidate_index in line["candidates"] or len(line["candidates"]) >= 100:
            raise ValueError("invalid_candidate_index")
        candidate: dict[str, Any] = {
            "part_number": _text(row[14]),
            "brand": _text(row[15]),
            "package": _text(row[16]),
            "electrical_compatible": _boolean(row[17]),
            "package_compatible": _boolean(row[18]),
            "temperature_ok": _boolean(row[19]),
            "power_ok": _boolean(row[20]),
            "manufacturing_ok": _boolean(row[21]),
            "price": _price(row[22:29]),
            "price_tiers": _price_tiers(row[29]),
            "stock_quantity": _integer(row[30]),
            "lead_time_days": _integer(row[31]),
            "manufacturing_difficulty": _integer(row[32]),
        }
        line["candidates"][candidate_index] = candidate

    indexes = sorted(lines)
    if indexes != list(range(len(indexes))):
        raise ValueError("invalid_bom_line_indexes")
    result_lines = []
    for index in indexes:
        line = lines[index]
        candidate_indexes = sorted(line["candidates"])
        if not candidate_indexes and not line["empty"] or candidate_indexes and line["empty"] or \
                candidate_indexes != list(range(len(candidate_indexes))):
            raise ValueError("invalid_bom_candidate_indexes")
        reference, original, quantity, package = line["identity"]
        result_lines.append({
            "reference": _text(reference),
            "original_part_number": _text(original),
            "quantity_per_board": _integer(quantity, required=True, minimum=1),
            "package": _text(package),
            "candidates": [line["candidates"][item] for item in candidate_indexes],
        })
        for candidate in result_lines[-1]["candidates"]:
            if not candidate["part_number"]:
                raise ValueError("candidate_part_number_required")

    if not result_lines:
        raise ValueError("bom_lines_required")
    result: dict[str, Any] = {"order_quantity": order_quantity, "lines": result_lines}
    if currency is not None:
        result["currency"] = currency
    if budget is not None:
        result["budget"] = budget
    if brands is not None:
        result["preferred_brands"] = brands
    return result
