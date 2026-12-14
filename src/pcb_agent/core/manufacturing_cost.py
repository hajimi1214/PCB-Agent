"""Deterministic cost scenarios for explicit PCB fabrication and SMT quotes.

The calculator never fetches or invents supplier prices. Quotes are tied to a
board specification, currency, quantity breaks, source, update time and expiry.
Unknown or inapplicable quote facts remain unknown in the result.
"""
from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timezone
from decimal import Decimal, localcontext
from enum import Enum
from typing import Mapping, Sequence


class QuoteStatus(str, Enum):
    OBSERVED = "observed"
    ESTIMATED = "estimated"
    UNKNOWN = "unknown"


_MONEY_PRECISION = 64


def _decimal(value: Decimal, code: str) -> Decimal:
    if not isinstance(value, Decimal) or not value.is_finite():
        raise ValueError(code)
    return value


def _positive_int(value: int, code: str) -> None:
    if isinstance(value, bool) or not isinstance(value, int) or value < 1:
        raise ValueError(code)


def _timestamp(value: str, code: str) -> datetime:
    if not isinstance(value, str) or not value.strip():
        raise ValueError(code)
    try:
        parsed = datetime.fromisoformat(value.strip().replace("Z", "+00:00"))
    except ValueError:
        raise ValueError(code) from None
    if parsed.tzinfo is None or parsed.utcoffset() is None:
        raise ValueError(code)
    return parsed.astimezone(timezone.utc)


@dataclass(frozen=True)
class BoardSpec:
    """Explicit dimensions, true area and fabrication details for one design."""

    width_mm: Decimal
    height_mm: Decimal
    area_mm2: Decimal
    layer_count: int
    thickness_mm: Decimal
    surface_finish: str
    component_count: int | None = None
    smt_sides: int | None = None

    def __post_init__(self) -> None:
        width = _decimal(self.width_mm, "board_width_must_be_decimal")
        height = _decimal(self.height_mm, "board_height_must_be_decimal")
        area = _decimal(self.area_mm2, "board_area_must_be_decimal")
        thickness = _decimal(self.thickness_mm, "board_thickness_must_be_decimal")
        _positive_int(self.layer_count, "board_layer_count_must_be_positive")
        if width <= 0 or height <= 0 or area <= 0 or area > width * height or thickness <= 0:
            raise ValueError("board_geometry_or_thickness_invalid")
        if not isinstance(self.surface_finish, str) or not self.surface_finish.strip():
            raise ValueError("board_surface_finish_required")
        for name in ("component_count", "smt_sides"):
            value = getattr(self, name)
            if value is not None and (isinstance(value, bool) or not isinstance(value, int) or value < 0):
                raise ValueError("board_assembly_counts_must_be_nonnegative_or_unknown")


@dataclass(frozen=True)
class QuoteApplicability:
    """Bound the quote to board specs and optional fabrication-size limits."""

    layer_count: int
    thickness_mm: Decimal
    surface_finish: str
    max_width_mm: Decimal | None = None
    max_height_mm: Decimal | None = None
    max_area_mm2: Decimal | None = None
    max_components: int | None = None
    max_smt_sides: int | None = None

    def __post_init__(self) -> None:
        _positive_int(self.layer_count, "quote_layer_count_must_be_positive")
        _decimal(self.thickness_mm, "quote_thickness_must_be_decimal")
        if self.thickness_mm <= 0:
            raise ValueError("quote_thickness_must_be_positive")
        if not isinstance(self.surface_finish, str) or not self.surface_finish.strip():
            raise ValueError("quote_surface_finish_required")
        for name in ("max_width_mm", "max_height_mm", "max_area_mm2"):
            value = getattr(self, name)
            if value is not None and (_decimal(value, f"quote_{name}_must_be_decimal") <= 0):
                raise ValueError(f"quote_{name}_must_be_positive")
        for name in ("max_components", "max_smt_sides"):
            value = getattr(self, name)
            if value is not None and (isinstance(value, bool) or not isinstance(value, int) or value < 0):
                raise ValueError(f"quote_{name}_must_be_nonnegative")

    def mismatch(self, spec: BoardSpec) -> str | None:
        if self.layer_count != spec.layer_count:
            return "quote_layer_count_mismatch"
        if self.thickness_mm != spec.thickness_mm:
            return "quote_thickness_mismatch"
        if self.surface_finish.strip().casefold() != spec.surface_finish.strip().casefold():
            return "quote_surface_finish_mismatch"
        if (self.max_width_mm is None and self.max_height_mm is None and self.max_area_mm2 is None):
            return "quote_board_size_scope_unknown"
        if self.max_width_mm is not None and spec.width_mm > self.max_width_mm:
            return "quote_max_width_exceeded"
        if self.max_height_mm is not None and spec.height_mm > self.max_height_mm:
            return "quote_max_height_exceeded"
        if self.max_area_mm2 is not None and spec.area_mm2 > self.max_area_mm2:
            return "quote_max_area_exceeded"
        if self.max_components is not None:
            if spec.component_count is None:
                return "board_component_count_unknown"
            if spec.component_count > self.max_components:
                return "quote_component_limit_exceeded"
        if self.max_smt_sides is not None:
            if spec.smt_sides is None:
                return "board_smt_side_count_unknown"
            if spec.smt_sides > self.max_smt_sides:
                return "quote_smt_side_limit_exceeded"
        return None


@dataclass(frozen=True)
class QuoteTier:
    """Per-board price available at this minimum order quantity."""

    quantity_break: int
    unit_price: Decimal

    def __post_init__(self) -> None:
        _positive_int(self.quantity_break, "quote_quantity_break_must_be_positive")
        _decimal(self.unit_price, "quote_unit_price_must_be_decimal")
        if self.unit_price < 0:
            raise ValueError("quote_unit_price_must_be_nonnegative")


@dataclass(frozen=True)
class ManufacturingQuote:
    """A supplier quote for either bare PCB fabrication or SMT assembly."""

    status: QuoteStatus
    currency: str | None
    source: str | None
    updated_at: str | None
    valid_until: str | None
    applicability: QuoteApplicability | None
    tiers: tuple[QuoteTier, ...] = ()
    reason: str | None = None

    def __post_init__(self) -> None:
        if not isinstance(self.status, QuoteStatus):
            raise ValueError("quote_status_invalid")
        if self.status is QuoteStatus.UNKNOWN:
            if self.tiers:
                raise ValueError("unknown_quote_must_not_contain_price_tiers")
            return
        if (not isinstance(self.currency, str) or len(self.currency) != 3 or
                not self.currency.isalpha() or self.currency != self.currency.upper()):
            raise ValueError("quote_currency_must_be_three_letter_uppercase_code")
        if not isinstance(self.source, str) or not self.source.strip():
            raise ValueError("known_quote_source_required")
        updated_at = _timestamp(self.updated_at, "quote_updated_at_invalid")
        valid_until = _timestamp(self.valid_until, "quote_valid_until_invalid")
        if updated_at > valid_until:
            raise ValueError("quote_validity_precedes_update")
        if self.applicability is None or not isinstance(self.applicability, QuoteApplicability):
            raise ValueError("known_quote_applicability_required")
        if not isinstance(self.tiers, tuple) or not self.tiers:
            raise ValueError("known_quote_price_tiers_required")
        if any(not isinstance(tier, QuoteTier) for tier in self.tiers):
            raise ValueError("quote_tier_invalid")
        breaks = [tier.quantity_break for tier in self.tiers]
        if len(set(breaks)) != len(breaks):
            raise ValueError("duplicate_quote_quantity_break")


@dataclass(frozen=True)
class CostLine:
    status: QuoteStatus
    currency: str | None
    order_quantity: int
    unit_price: Decimal | None
    total: Decimal | None
    quantity_break: int | None
    source: str | None
    updated_at: str | None
    valid_until: str | None
    reason: str | None = None


@dataclass(frozen=True)
class ManufacturingScenario:
    name: str
    board: BoardSpec
    fabrication_quote: ManufacturingQuote
    smt_quote: ManufacturingQuote | None = None

    def __post_init__(self) -> None:
        if not isinstance(self.name, str) or not self.name.strip():
            raise ValueError("scenario_name_required")
        if not isinstance(self.board, BoardSpec):
            raise ValueError("scenario_board_spec_required")
        if not isinstance(self.fabrication_quote, ManufacturingQuote):
            raise ValueError("fabrication_quote_required")
        if self.smt_quote is not None and not isinstance(self.smt_quote, ManufacturingQuote):
            raise ValueError("smt_quote_invalid")


@dataclass(frozen=True)
class ManufacturingScenarioCost:
    name: str
    board: BoardSpec
    status: QuoteStatus
    currency: str | None
    fabrication: CostLine
    smt: CostLine | None
    total: Decimal | None
    per_board: Decimal | None
    scope: str
    reason: str | None = None


@dataclass(frozen=True)
class CostDifference:
    status: QuoteStatus
    currency: str | None
    amount: Decimal | None
    per_board: Decimal | None
    reason: str | None = None


@dataclass(frozen=True)
class ManufacturingComparison:
    order_quantity: int
    scenarios: tuple[ManufacturingScenarioCost, ...]
    differences_vs_baseline: Mapping[str, CostDifference]
    as_of: str


def _unknown_line(quantity: int, reason: str, quote: ManufacturingQuote | None = None) -> CostLine:
    return CostLine(QuoteStatus.UNKNOWN, quote.currency if quote else None, quantity,
                    None, None, None, quote.source if quote else None,
                    quote.updated_at if quote else None, quote.valid_until if quote else None, reason)


def _price_line(quote: ManufacturingQuote | None, spec: BoardSpec, quantity: int,
                as_of: datetime) -> CostLine:
    if quote is None:
        return _unknown_line(quantity, "quote_not_provided")
    if quote.status is QuoteStatus.UNKNOWN:
        return _unknown_line(quantity, quote.reason or "quote_unknown", quote)
    mismatch = quote.applicability.mismatch(spec)
    if mismatch is not None:
        return _unknown_line(quantity, mismatch, quote)
    updated_at = _timestamp(quote.updated_at, "quote_updated_at_invalid")
    valid_until = _timestamp(quote.valid_until, "quote_valid_until_invalid")
    if updated_at > as_of:
        return _unknown_line(quantity, "quote_updated_in_future", quote)
    if as_of > valid_until:
        return _unknown_line(quantity, "quote_expired", quote)
    eligible = [tier for tier in quote.tiers if tier.quantity_break <= quantity]
    if not eligible:
        nearest = min(quote.tiers, key=lambda tier: tier.quantity_break)
        return CostLine(QuoteStatus.UNKNOWN, quote.currency, quantity, nearest.unit_price, None,
                        nearest.quantity_break, quote.source, quote.updated_at, quote.valid_until,
                        "quote_quantity_break_not_met")
    tier = max(eligible, key=lambda row: row.quantity_break)
    with localcontext() as context:
        context.prec = _MONEY_PRECISION
        total = tier.unit_price * quantity
    return CostLine(quote.status, quote.currency, quantity, tier.unit_price, total,
                    tier.quantity_break, quote.source, quote.updated_at, quote.valid_until)


def _scenario_cost(scenario: ManufacturingScenario, quantity: int, as_of: datetime,
                   *, smt_required: bool) -> ManufacturingScenarioCost:
    fabrication = _price_line(scenario.fabrication_quote, scenario.board, quantity, as_of)
    smt = _price_line(scenario.smt_quote, scenario.board, quantity, as_of) if scenario.smt_quote else None
    if smt_required and smt is None:
        smt = _unknown_line(quantity, "smt_quote_not_provided")
    lines = [fabrication, *([smt] if smt is not None else [])]
    known_currencies = {line.currency for line in lines if line.total is not None}
    if any(line.total is None for line in lines):
        return ManufacturingScenarioCost(
            scenario.name, scenario.board, QuoteStatus.UNKNOWN,
            next(iter(known_currencies)) if len(known_currencies) == 1 else None,
            fabrication, smt, None, None,
            "pcb_and_smt" if smt is not None else "pcb_fabrication_only",
            next((line.reason for line in lines if line.total is None), "cost_unknown"),
        )
    if len(known_currencies) != 1:
        return ManufacturingScenarioCost(scenario.name, scenario.board, QuoteStatus.UNKNOWN, None,
                                         fabrication, smt, None, None,
                                         "pcb_and_smt" if smt is not None else "pcb_fabrication_only",
                                         "quote_currency_mismatch")
    with localcontext() as context:
        context.prec = _MONEY_PRECISION
        total = sum((line.total for line in lines if line.total is not None), Decimal(0))
        per_board = total / quantity
    status = QuoteStatus.ESTIMATED if any(line.status is QuoteStatus.ESTIMATED for line in lines) \
        else QuoteStatus.OBSERVED
    return ManufacturingScenarioCost(
        scenario.name, scenario.board, status, next(iter(known_currencies)), fabrication, smt, total, per_board,
        "pcb_and_smt" if smt is not None else "pcb_fabrication_only",
    )


def compare_manufacturing_scenarios(
    scenarios: Sequence[ManufacturingScenario],
    order_quantity: int,
    *,
    as_of: str,
    smt_required: bool = False,
) -> ManufacturingComparison:
    """Compare board scenarios using only applicable, user-supplied quote facts.

    ``amount`` in each difference is alternative minus the first scenario; a
    negative value means the alternative quote is cheaper. Missing or stale
    quote data produces an unknown delta instead of a guessed saving. A supplied
    SMT quote is included; ``smt_required`` makes an absent SMT quote unknown.
    This calculator prices scenarios only and cannot waive design constraints.
    """
    _positive_int(order_quantity, "order_quantity_must_be_positive")
    if not isinstance(smt_required, bool):
        raise ValueError("smt_required_must_be_boolean")
    if not isinstance(scenarios, Sequence) or isinstance(scenarios, (str, bytes)) or len(scenarios) < 2:
        raise ValueError("at_least_two_manufacturing_scenarios_required")
    names = [scenario.name for scenario in scenarios]
    if len(set(names)) != len(names):
        raise ValueError("duplicate_scenario_name")
    as_of_dt = _timestamp(as_of, "as_of_timestamp_invalid")
    costs = tuple(_scenario_cost(scenario, order_quantity, as_of_dt, smt_required=smt_required)
                  for scenario in scenarios)
    baseline = costs[0]
    deltas: dict[str, CostDifference] = {}
    for alternative in costs[1:]:
        if baseline.total is None or alternative.total is None:
            reason = "baseline_cost_unknown" if baseline.total is None else "scenario_cost_unknown"
            delta = CostDifference(QuoteStatus.UNKNOWN, None, None, None, reason)
        elif baseline.currency != alternative.currency:
            delta = CostDifference(QuoteStatus.UNKNOWN, None, None, None, "scenario_currency_mismatch")
        else:
            with localcontext() as context:
                context.prec = _MONEY_PRECISION
                amount = alternative.total - baseline.total
                per_board = amount / order_quantity
            status = QuoteStatus.ESTIMATED if QuoteStatus.ESTIMATED in (baseline.status, alternative.status) \
                else QuoteStatus.OBSERVED
            delta = CostDifference(status, baseline.currency, amount, per_board)
        deltas[alternative.name] = delta
    return ManufacturingComparison(order_quantity, costs, deltas, as_of)
