import unittest
from decimal import Decimal

from pcb_agent.core.manufacturing_cost import (
    BoardSpec,
    ManufacturingQuote,
    ManufacturingScenario,
    QuoteApplicability,
    QuoteStatus,
    QuoteTier,
    compare_manufacturing_scenarios,
)


AS_OF = "2026-12-14T12:00:00Z"


def board(width, height, area, *, components=20, smt_sides=2):
    return BoardSpec(
        width_mm=Decimal(width),
        height_mm=Decimal(height),
        area_mm2=Decimal(area),
        layer_count=4,
        thickness_mm=Decimal("1.6"),
        surface_finish="ENIG",
        component_count=components,
        smt_sides=smt_sides,
    )


def quote(price="1", *, source, status=QuoteStatus.OBSERVED, breaks=None,
          max_width="80", max_height="60", max_area="4000", max_components=None,
          max_smt_sides=None, currency="CNY", updated="2026-12-01T00:00:00Z",
          valid_until="2026-12-31T23:59:59Z"):
    applicability = QuoteApplicability(
        layer_count=4,
        thickness_mm=Decimal("1.6"),
        surface_finish="ENIG",
        max_width_mm=Decimal(max_width) if max_width is not None else None,
        max_height_mm=Decimal(max_height) if max_height is not None else None,
        max_area_mm2=Decimal(max_area) if max_area is not None else None,
        max_components=max_components,
        max_smt_sides=max_smt_sides,
    )
    price_breaks = breaks if breaks is not None else ((1, price),)
    tiers = tuple(QuoteTier(quantity_break=q, unit_price=Decimal(value)) for q, value in price_breaks)
    return ManufacturingQuote(
        status=status,
        currency=currency,
        source=source,
        updated_at=updated,
        valid_until=valid_until,
        applicability=applicability,
        tiers=tiers,
    )


class ManufacturingCostTests(unittest.TestCase):
    def test_quantity_breaks_and_smt_quote_produce_provenanced_decimal_totals(self):
        fabrication = quote(
            source="user-entered fabrication quote", breaks=((1, "10.00"), (10, "8.50"))
        )
        smt = quote(
            source="user-entered SMT estimate", status=QuoteStatus.ESTIMATED,
            breaks=((1, "20.00"), (5, "15.00")), max_components=50, max_smt_sides=2,
        )

        result = compare_manufacturing_scenarios(
            (
                ManufacturingScenario("current", board("50", "30", "1500"), fabrication, smt),
                ManufacturingScenario("alternate", board("50", "30", "1500"),
                                      quote("10.00", source="alternate fabrication quote"), smt),
            ),
            6,
            as_of=AS_OF,
        )

        cost = result.scenarios[0]
        self.assertEqual(cost.status, QuoteStatus.ESTIMATED)
        self.assertEqual(cost.scope, "pcb_and_smt")
        self.assertEqual(cost.fabrication.quantity_break, 1)
        self.assertEqual(cost.fabrication.total, Decimal("60.00"))
        self.assertEqual(cost.smt.quantity_break, 5)
        self.assertEqual(cost.smt.total, Decimal("90.00"))
        self.assertEqual(cost.total, Decimal("150.00"))
        self.assertEqual(cost.per_board, Decimal("25"))
        self.assertEqual(cost.fabrication.source, "user-entered fabrication quote")
        self.assertEqual(cost.smt.source, "user-entered SMT estimate")
        self.assertEqual(cost.currency, "CNY")

    def test_geometry_scenarios_compare_user_quotes_without_interpolating_prices(self):
        wide_board = board("60", "40", "2400")
        compact_board = board("40", "30", "1200")
        wide = ManufacturingScenario("wide", wide_board, quote("12", source="quote for wide board"))
        compact = ManufacturingScenario("compact", compact_board, quote("9", source="quote for compact board"))

        result = compare_manufacturing_scenarios((wide, compact), 4, as_of=AS_OF)

        comparison = result.differences_vs_baseline["compact"]
        self.assertEqual(result.scenarios[0].board, wide_board)
        self.assertEqual(result.scenarios[1].board, compact_board)
        self.assertEqual(result.scenarios[0].total, Decimal("48"))
        self.assertEqual(result.scenarios[1].total, Decimal("36"))
        self.assertEqual(comparison.amount, Decimal("-12"))
        self.assertEqual(comparison.per_board, Decimal("-3"))
        self.assertEqual(comparison.currency, "CNY")

    def test_unmatched_board_applicability_preserves_quote_provenance_as_unknown(self):
        too_small_quote = quote(
            "1.25", source="supplier quote", max_width="50", max_height="40", max_area="1800"
        )
        scenario = ManufacturingScenario("large-board", board("60", "40", "2400"), too_small_quote)

        result = compare_manufacturing_scenarios(
            (scenario, ManufacturingScenario("reference", board("40", "30", "1200"),
                                             quote("2", source="reference quote"))),
            10,
            as_of=AS_OF,
        )

        cost = result.scenarios[0]
        self.assertEqual(cost.status, QuoteStatus.UNKNOWN)
        self.assertIsNone(cost.total)
        self.assertIsNone(cost.per_board)
        self.assertEqual(cost.fabrication.reason, "quote_max_width_exceeded")
        self.assertEqual(cost.fabrication.currency, "CNY")
        self.assertEqual(cost.fabrication.source, "supplier quote")
        self.assertEqual(result.differences_vs_baseline["reference"].status, QuoteStatus.UNKNOWN)

    def test_unavailable_expired_or_unbounded_quotes_never_become_costs(self):
        unknown_quote = ManufacturingQuote(
            status=QuoteStatus.UNKNOWN,
            currency="CNY",
            source="price unavailable",
            updated_at="2026-12-13T00:00:00Z",
            valid_until=None,
            applicability=None,
            reason="supplier_has_no_quote",
        )
        expired = quote("1.00", source="expired quote", valid_until="2026-12-10T00:00:00Z")
        unbounded = quote("1.00", source="quote without board-size scope",
                          max_width=None, max_height=None, max_area=None)
        scenarios = (
            ManufacturingScenario("unavailable", board("40", "30", "1200"), unknown_quote),
            ManufacturingScenario("expired", board("40", "30", "1200"), expired),
            ManufacturingScenario("unbounded", board("40", "30", "1200"), unbounded),
        )

        result = compare_manufacturing_scenarios(scenarios, 2, as_of=AS_OF, smt_required=True)

        unavailable, stale, no_scope = result.scenarios
        self.assertEqual(unavailable.fabrication.reason, "supplier_has_no_quote")
        self.assertEqual(stale.fabrication.reason, "quote_expired")
        self.assertEqual(no_scope.fabrication.reason, "quote_board_size_scope_unknown")
        for cost in result.scenarios:
            self.assertEqual(cost.status, QuoteStatus.UNKNOWN)
            self.assertIsNone(cost.total)
            self.assertIsNone(cost.per_board)
            self.assertEqual(cost.smt.reason, "smt_quote_not_provided")


if __name__ == "__main__":
    unittest.main()
