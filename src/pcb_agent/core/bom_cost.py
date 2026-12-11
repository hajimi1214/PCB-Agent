"""Deterministic BOM cost scenarios backed by explicit compatibility and price facts.

This module recommends candidate selections only. It never writes a schematic or
claims compatibility, price, stock, or supply facts that were not provided.
"""

from __future__ import annotations

from dataclasses import dataclass
from decimal import Decimal, localcontext
from enum import Enum
from typing import Mapping, Sequence


class PriceStatus(str, Enum):
    OBSERVED = "observed"
    ESTIMATED = "estimated"
    UNKNOWN = "unknown"


@dataclass(frozen=True)
class PriceFact:
    """Unit quote for purchases at or above ``quantity`` units.

    ``quantity`` is the quote's tier threshold; scenario cost records carry the
    actual procurement quantity separately.
    """

    status: PriceStatus
    currency: str | None = None
    quantity: int | None = None
    unit_price: Decimal | None = None
    source: str | None = None
    updated_at: str | None = None
    reason: str | None = None

    def __post_init__(self) -> None:
        _validate_price(self.status, self.currency, self.quantity, self.unit_price,
                        self.source, self.updated_at)


@dataclass(frozen=True)
class PriceTier:
    """A unit quote available once the procurement quantity reaches its break."""

    status: PriceStatus
    currency: str | None = None
    quantity: int | None = None
    unit_price: Decimal | None = None
    source: str | None = None
    updated_at: str | None = None
    reason: str | None = None

    def __post_init__(self) -> None:
        _validate_price(self.status, self.currency, self.quantity, self.unit_price,
                        self.source, self.updated_at)


def _validate_price(status, currency, quantity, unit_price, source, updated_at) -> None:
    if status == PriceStatus.UNKNOWN:
        if unit_price is not None:
            raise ValueError("unknown_price_must_not_have_unit_price")
        return
    if currency is None or len(currency) != 3 or not currency.isalpha() or currency != currency.upper():
        raise ValueError("price_currency_must_be_iso_4217_code")
    if isinstance(quantity, bool) or not isinstance(quantity, int) or quantity < 1:
        raise ValueError("price_break_quantity_must_be_positive")
    if not isinstance(unit_price, Decimal) or not unit_price.is_finite() or unit_price < 0:
        raise ValueError("unit_price_must_be_finite_nonnegative_decimal")
    if not source or not source.strip() or not updated_at or not updated_at.strip():
        raise ValueError("known_price_requires_source_and_updated_at")


@dataclass(frozen=True)
class PartCandidate:
    part_number: str
    package: str | None
    electrical_compatible: bool | None
    package_compatible: bool | None
    temperature_ok: bool | None
    power_ok: bool | None
    manufacturing_ok: bool | None
    price: PriceFact
    stock_quantity: int | None = None
    lead_time_days: int | None = None
    manufacturing_difficulty: int | None = None
    price_tiers: tuple[PriceTier, ...] = ()
    brand: str | None = None

    def __post_init__(self) -> None:
        if not self.part_number or not self.part_number.strip():
            raise ValueError("candidate_part_number_required")
        for field_name in ("stock_quantity", "lead_time_days", "manufacturing_difficulty"):
            value = getattr(self, field_name)
            if value is not None and (isinstance(value, bool) or not isinstance(value, int) or value < 0):
                raise ValueError(f"{field_name}_must_be_nonnegative_integer_or_unknown")
        if self.brand is not None and (not isinstance(self.brand, str) or not self.brand.strip()):
            raise ValueError("candidate_brand_must_be_nonempty_text_or_unknown")
        if not isinstance(self.price_tiers, tuple) or any(not isinstance(tier, PriceTier) for tier in self.price_tiers):
            raise ValueError("price_tiers_must_be_a_tuple_of_price_tiers")
        thresholds = [tier.quantity for tier in self.price_tiers if tier.quantity is not None]
        if len(thresholds) != len(set(thresholds)):
            raise ValueError("duplicate_price_break_quantity")
        currencies = {tier.currency for tier in self.price_tiers if tier.status != PriceStatus.UNKNOWN}
        if self.price.status != PriceStatus.UNKNOWN:
            currencies.add(self.price.currency)
        if len(currencies) > 1:
            raise ValueError("price_tiers_must_use_one_currency")

    @property
    def hard_compatible(self) -> bool:
        return all(getattr(self, field_name) is True for field_name in _HARD_CONSTRAINTS)


@dataclass(frozen=True)
class BomLine:
    reference: str
    original_part_number: str
    quantity_per_board: int
    package: str | None = None
    candidates: tuple[PartCandidate, ...] = ()

    def __post_init__(self) -> None:
        if not self.reference or not self.reference.strip():
            raise ValueError("bom_reference_required")
        if not self.original_part_number or not self.original_part_number.strip():
            raise ValueError("original_part_number_required")
        if (isinstance(self.quantity_per_board, bool) or not isinstance(self.quantity_per_board, int)
                or self.quantity_per_board < 1):
            raise ValueError("quantity_per_board_must_be_positive_integer")
        part_numbers = [candidate.part_number for candidate in self.candidates]
        if len(part_numbers) != len(set(part_numbers)):
            raise ValueError("duplicate_candidate_part_number")


@dataclass(frozen=True)
class CostEvidence:
    status: PriceStatus
    currency: str | None
    quantity: int
    unit_price: Decimal | None
    source: str | None
    updated_at: str | None
    total: Decimal | None
    price_break_quantity: int | None
    reason: str | None = None


@dataclass(frozen=True)
class ScenarioItem:
    reference: str
    original_part_number: str
    selected_part_number: str
    package: str | None
    quantity: int
    cost: CostEvidence
    reason: str
    requires_user_confirmation: bool
    brand: str | None = None
    stock_quantity: int | None = None
    lead_time_days: int | None = None
    manufacturing_difficulty: int | None = None


@dataclass(frozen=True)
class ScenarioTotal:
    status: PriceStatus
    currency: str | None
    total: Decimal | None
    reason: str | None = None


@dataclass(frozen=True)
class CostScenario:
    name: str
    items: tuple[ScenarioItem, ...]
    total_cost: ScenarioTotal
    replacement_count: int
    requires_user_confirmation: bool


@dataclass(frozen=True)
class BudgetScenarioAssessment:
    status: str
    reason: str | None = None


@dataclass(frozen=True)
class BudgetAssessment:
    currency: str
    amount: Decimal
    scenarios: Mapping[str, BudgetScenarioAssessment]


@dataclass(frozen=True)
class BomCostResult:
    order_quantity: int
    original: CostScenario
    economic: CostScenario
    stable_supply: CostScenario
    budget_assessment: BudgetAssessment | None = None


_HARD_CONSTRAINTS = (
    "electrical_compatible",
    "package_compatible",
    "temperature_ok",
    "power_ok",
    "manufacturing_ok",
)
_MONEY_PRECISION = 64


def optimize_bom(
    lines: Sequence[BomLine],
    order_quantity: int,
    *,
    currency: str | None = None,
    budget: Mapping[str, object] | None = None,
    preferred_brands: Sequence[str] | None = None,
) -> BomCostResult:
    """Build original, lowest-cost, and stable-supply scenarios.

    Alternatives must explicitly pass every electrical, package, temperature,
    power, and manufacturing constraint. With no requested currency, economic
    comparisons are disabled when supplied quotes use multiple currencies.
    No scenario mutates the source BOM or an EDA project.
    """

    if isinstance(order_quantity, bool) or not isinstance(order_quantity, int) or order_quantity < 1:
        raise ValueError("order_quantity_must_be_positive_integer")
    if not lines:
        raise ValueError("bom_must_contain_at_least_one_line")
    references = [line.reference for line in lines]
    if len(references) != len(set(references)):
        raise ValueError("duplicate_bom_reference")
    if currency is not None and (len(currency) != 3 or not currency.isalpha() or currency != currency.upper()):
        raise ValueError("currency_must_be_iso_4217_code")
    budget_currency, budget_amount = _validate_budget(budget)
    preferred_brand_keys = _brand_preference_keys(preferred_brands)

    comparable_currency = _comparison_currency(lines, order_quantity, currency)
    original = tuple(_scenario_item(line, _original_candidate(line), order_quantity,
                                   "current_selection_preserved") for line in lines)

    economic_items = []
    stable_items = []
    for line in lines:
        need = line.quantity_per_board * order_quantity
        original_candidate = _original_candidate(line)
        economic_candidate, economic_reason = _economic_choice(
            line, original_candidate, need, comparable_currency, preferred_brand_keys
        )
        economic_items.append(_scenario_item(line, economic_candidate, order_quantity, economic_reason))

        stable_candidate, stable_reason = _stable_choice(
            line, original_candidate, need, preferred_brand_keys
        )
        stable_items.append(_scenario_item(line, stable_candidate, order_quantity, stable_reason))

    original_scenario = _scenario("original", original)
    economic_scenario = _scenario("economic", tuple(economic_items))
    stable_scenario = _scenario("stable_supply", tuple(stable_items))
    budget_assessment = None if budget is None else _assess_budget(
        budget_currency, budget_amount,
        original_scenario, economic_scenario, stable_scenario,
    )
    return BomCostResult(order_quantity, original_scenario, economic_scenario, stable_scenario, budget_assessment)


def _brand_preference_keys(preferred_brands: Sequence[str] | None) -> frozenset[str]:
    if preferred_brands is None:
        return frozenset()
    if isinstance(preferred_brands, (str, bytes)) or not isinstance(preferred_brands, Sequence):
        raise ValueError("preferred_brands_must_be_a_sequence_of_text")
    brands = set()
    for brand in preferred_brands:
        if not isinstance(brand, str) or not brand.strip():
            raise ValueError("preferred_brand_must_be_nonempty_text")
        brands.add(brand.strip().casefold())
    return frozenset(brands)


def _matches_preferred_brand(candidate: PartCandidate, preferred_brands: frozenset[str]) -> bool:
    return bool(preferred_brands and candidate.brand and candidate.brand.strip().casefold() in preferred_brands)


def _validate_budget(budget: Mapping[str, object] | None) -> tuple[str | None, Decimal | None]:
    if budget is None:
        return None, None
    if not isinstance(budget, Mapping) or set(budget) != {"currency", "amount"}:
        raise ValueError("budget_requires_currency_and_amount")
    currency = budget["currency"]
    amount = budget["amount"]
    if not isinstance(currency, str) or len(currency) != 3 or not currency.isalpha() or currency != currency.upper():
        raise ValueError("budget_currency_must_be_iso_4217_code")
    if not isinstance(amount, Decimal) or not amount.is_finite() or amount < 0:
        raise ValueError("budget_amount_must_be_finite_nonnegative_decimal")
    return currency, amount


def _assess_budget(currency: str, amount: Decimal, *scenarios: CostScenario) -> BudgetAssessment:
    assessments = {}
    for scenario in scenarios:
        total = scenario.total_cost
        if total.total is None:
            assessment = BudgetScenarioAssessment("unknown", "total_cost_unknown")
        elif total.currency != currency:
            assessment = BudgetScenarioAssessment("unknown", "currency_mismatch")
        else:
            assessment = BudgetScenarioAssessment(
                "within_budget" if total.total <= amount else "over_budget"
            )
        assessments[scenario.name] = assessment
    return BudgetAssessment(currency, amount, assessments)


def _original_candidate(line: BomLine) -> PartCandidate | None:
    return next((candidate for candidate in line.candidates
                 if candidate.part_number == line.original_part_number), None)


def _comparison_currency(lines: Sequence[BomLine], order_quantity: int, preferred: str | None) -> str | None:
    if preferred is not None:
        return preferred
    currencies = set()
    for line in lines:
        need = line.quantity_per_board * order_quantity
        for candidate in line.candidates:
            price = _price_for_quantity(candidate, need)
            if ((candidate.part_number == line.original_part_number or candidate.hard_compatible)
                    and _usable_price(price, need)):
                currencies.add(price.currency)
    return next(iter(currencies)) if len(currencies) == 1 else None


def _usable_price(price: PriceFact, quantity: int) -> bool:
    return price.status != PriceStatus.UNKNOWN and price.quantity is not None and price.quantity <= quantity


def _price_for_quantity(candidate: PartCandidate, quantity: int) -> PriceFact | PriceTier:
    eligible = [tier for tier in candidate.price_tiers if _usable_price(tier, quantity)]
    if eligible:
        return max(eligible, key=lambda tier: tier.quantity)
    if _usable_price(candidate.price, quantity):
        return candidate.price
    known = [tier for tier in candidate.price_tiers if tier.status != PriceStatus.UNKNOWN]
    if candidate.price.status != PriceStatus.UNKNOWN:
        known.append(candidate.price)
    return min(known, key=lambda price: price.quantity) if known else candidate.price


def _economic_choice(
    line: BomLine,
    original: PartCandidate | None,
    quantity: int,
    currency: str | None,
    preferred_brands: frozenset[str],
) -> tuple[PartCandidate | None, str]:
    options = []
    if original is not None:
        price = _price_for_quantity(original, quantity)
        if currency is not None and price.currency == currency and _usable_price(price, quantity):
            options.append((original, price))
    for candidate in line.candidates:
        if candidate.part_number == line.original_part_number or not candidate.hard_compatible:
            continue
        price = _price_for_quantity(candidate, quantity)
        if currency is not None and price.currency == currency and _usable_price(price, quantity):
            options.append((candidate, price))
    if not options:
        return original, "no_comparable_price_candidate_kept_original"
    lowest_price = min(price.unit_price for _, price in options)
    lowest_cost_options = [(candidate, price) for candidate, price in options if price.unit_price == lowest_price]
    lowest_cost_default = min(lowest_cost_options, key=lambda item: item[0].part_number)[0]
    selected, _ = min(lowest_cost_options, key=lambda item: (
        not _matches_preferred_brand(item[0], preferred_brands), item[0].part_number,
    ))
    preferred_brand_won_tie = (
        selected is not lowest_cost_default and _matches_preferred_brand(selected, preferred_brands)
    )
    if preferred_brand_won_tie:
        reason = "preferred_brand_tiebreak_lowest_cost"
    else:
        reason = "lowest_cost_hard_compatible_candidate" if selected is not original else "lowest_cost_current_selection"
    return selected, reason


def _stable_choice(
    line: BomLine,
    original: PartCandidate | None,
    quantity: int,
    preferred_brands: frozenset[str],
) -> tuple[PartCandidate | None, str]:
    options = []
    if original is not None and original.stock_quantity is not None and original.stock_quantity >= quantity and original.lead_time_days is not None:
        options.append(original)
    for candidate in line.candidates:
        if candidate.part_number == line.original_part_number or not candidate.hard_compatible:
            continue
        if candidate.stock_quantity is not None and candidate.stock_quantity >= quantity and candidate.lead_time_days is not None:
            options.append(candidate)
    if not options:
        return original, "supply_facts_incomplete_or_insufficient_kept_original"
    def supply_key(candidate: PartCandidate) -> tuple[int, int, int]:
        return (-candidate.stock_quantity, candidate.lead_time_days,
                candidate.manufacturing_difficulty if candidate.manufacturing_difficulty is not None else 2**31 - 1)

    best_supply_facts = min(supply_key(candidate) for candidate in options)
    best_supply_options = [candidate for candidate in options if supply_key(candidate) == best_supply_facts]
    best_supply_default = min(best_supply_options, key=lambda candidate: candidate.part_number)
    selected = min(best_supply_options, key=lambda candidate: (
        not _matches_preferred_brand(candidate, preferred_brands),
        candidate.part_number,
    ))
    preferred_brand_won_tie = (
        selected is not best_supply_default and _matches_preferred_brand(selected, preferred_brands)
    )
    if preferred_brand_won_tie:
        reason = "preferred_brand_tiebreak_best_supply"
    else:
        reason = "best_observed_stock_lead_time_and_manufacturing_facts" if selected is not original else "current_selection_has_sufficient_supply"
    return selected, reason


def _cost(candidate: PartCandidate | None, quantity: int) -> CostEvidence:
    if candidate is None:
        return CostEvidence(PriceStatus.UNKNOWN, None, quantity, None, None, None, None, None,
                            "original_price_not_provided")
    price = _price_for_quantity(candidate, quantity)
    if price.status == PriceStatus.UNKNOWN:
        return CostEvidence(PriceStatus.UNKNOWN, price.currency, quantity, None, price.source,
                            price.updated_at, None, price.quantity, price.reason or "price_unknown")
    if price.quantity is None or price.quantity > quantity:
        return CostEvidence(PriceStatus.UNKNOWN, price.currency, quantity, price.unit_price,
                            price.source, price.updated_at, None, price.quantity,
                            "price_break_quantity_not_met")
    with localcontext() as context:
        context.prec = _MONEY_PRECISION
        amount = price.unit_price * quantity
    return CostEvidence(price.status, price.currency, quantity, price.unit_price, price.source,
                        price.updated_at, amount, price.quantity, price.reason)


def _scenario_item(line: BomLine, candidate: PartCandidate | None, order_quantity: int, reason: str) -> ScenarioItem:
    selected_part_number = candidate.part_number if candidate is not None else line.original_part_number
    return ScenarioItem(
        reference=line.reference,
        original_part_number=line.original_part_number,
        selected_part_number=selected_part_number,
        brand=candidate.brand if candidate is not None else None,
        package=candidate.package if candidate is not None else line.package,
        quantity=line.quantity_per_board * order_quantity,
        cost=_cost(candidate, line.quantity_per_board * order_quantity),
        reason=reason,
        requires_user_confirmation=selected_part_number != line.original_part_number,
        stock_quantity=candidate.stock_quantity if candidate is not None else None,
        lead_time_days=candidate.lead_time_days if candidate is not None else None,
        manufacturing_difficulty=candidate.manufacturing_difficulty if candidate is not None else None,
    )


def _scenario(name: str, items: tuple[ScenarioItem, ...]) -> CostScenario:
    priced = [item.cost for item in items]
    currencies = {cost.currency for cost in priced if cost.total is not None}
    if len(currencies) != 1 or any(cost.total is None for cost in priced):
        total = ScenarioTotal(PriceStatus.UNKNOWN, None, None,
                              "missing_price_or_mixed_currency_no_conversion_available")
    else:
        statuses = {cost.status for cost in priced}
        status = PriceStatus.ESTIMATED if PriceStatus.ESTIMATED in statuses else PriceStatus.OBSERVED
        with localcontext() as context:
            context.prec = _MONEY_PRECISION
            amount = sum((cost.total for cost in priced), Decimal(0))
        total = ScenarioTotal(status, next(iter(currencies)), amount)
    replacements = sum(item.requires_user_confirmation for item in items)
    return CostScenario(name, items, total, replacements, replacements > 0)

