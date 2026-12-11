import unittest
from decimal import Decimal

from pcb_agent.core.bom_cost import BomLine, PartCandidate, PriceFact, PriceStatus, PriceTier, optimize_bom


def quote(unit_price, *, status=PriceStatus.OBSERVED, quantity=1, source="JLC official quote"):
    if status == PriceStatus.UNKNOWN:
        return PriceFact(status=status, reason="price_not_returned")
    return PriceFact(status=status, currency="CNY", quantity=quantity, unit_price=Decimal(unit_price),
                     source=source, updated_at="2026-12-11T00:00:00Z")


def tier(unit_price, quantity):
    return PriceTier(status=PriceStatus.OBSERVED, currency="CNY", quantity=quantity,
                     unit_price=Decimal(unit_price), source=f"quote tier {quantity}",
                     updated_at="2026-12-11T00:00:00Z")


def candidate(part_number, price, *, electrical=True, package=True, temperature=True,
              power=True, manufacturing=True, stock=None, lead=None, difficulty=None, price_tiers=(), brand=None):
    return PartCandidate(
        part_number=part_number,
        package="0603",
        electrical_compatible=electrical,
        package_compatible=package,
        temperature_ok=temperature,
        power_ok=power,
        manufacturing_ok=manufacturing,
        price=price,
        price_tiers=price_tiers,
        stock_quantity=stock,
        lead_time_days=lead,
        manufacturing_difficulty=difficulty,
        brand=brand,
    )


class BomCostTests(unittest.TestCase):
    def test_preferred_brand_breaks_only_equal_cost_and_supply_ties_after_hard_constraints(self):
        original = candidate("A-ORIGINAL", quote("0.50"), stock=100, lead=5,
                             difficulty=3, brand="Other")
        preferred = candidate("Z-PREFERRED", quote("0.50"), stock=100, lead=5,
                              difficulty=3, brand="  acme  ")
        unsafe_preferred = candidate("0-UNSAFE", quote("0.01"), electrical=None,
                                     stock=1000, lead=1, brand="Acme")
        line = BomLine("R1", "A-ORIGINAL", 1, "0603", (original, preferred, unsafe_preferred))

        result = optimize_bom([line], 1, preferred_brands=["ACME"])

        self.assertEqual(result.economic.items[0].selected_part_number, "Z-PREFERRED")
        self.assertEqual(result.economic.items[0].brand, "  acme  ")
        self.assertEqual(result.economic.items[0].reason, "preferred_brand_tiebreak_lowest_cost")
        self.assertEqual(result.stable_supply.items[0].selected_part_number, "Z-PREFERRED")
        self.assertEqual(result.stable_supply.items[0].brand, "  acme  ")
        self.assertEqual(result.stable_supply.items[0].reason, "preferred_brand_tiebreak_best_supply")
        self.assertNotEqual(result.economic.items[0].selected_part_number, "0-UNSAFE")
        self.assertNotEqual(result.stable_supply.items[0].selected_part_number, "0-UNSAFE")

        easier = candidate("E-EASIER", quote("0.50"), stock=100, lead=5,
                           difficulty=1, brand="Other")
        harder_preferred = candidate("P-HARDER", quote("0.50"), stock=100, lead=5,
                                     difficulty=3, brand="Acme")
        difficulty_result = optimize_bom(
            [BomLine("R2", "E-EASIER", 1, "0603", (easier, harder_preferred))],
            1, preferred_brands=["Acme"],
        )
        self.assertEqual(difficulty_result.economic.items[0].selected_part_number, "P-HARDER",
                         "Economic brand preference can break equal-price ties.")
        self.assertEqual(difficulty_result.stable_supply.items[0].selected_part_number, "E-EASIER",
                         "Brand preference cannot override better manufacturing difficulty.")

    def test_price_tiers_select_highest_break_reached_and_preserve_legacy_fallback(self):
        original = candidate("R-ORIGINAL", quote("0.00", status=PriceStatus.UNKNOWN),
                             price_tiers=(tier("0.50", 1), tier("0.30", 10), tier("0.10", 13)))
        economic = candidate("R-ECON", quote("0.00", status=PriceStatus.UNKNOWN),
                             price_tiers=(tier("0.20", 1), tier("0.15", 12), tier("0.01", 13)))
        result = optimize_bom([BomLine("R1", "R-ORIGINAL", 1, "0603", (original, economic))], 12)

        self.assertEqual(result.original.items[0].cost.price_break_quantity, 10)
        self.assertIsNone(result.original.items[0].brand)
        self.assertEqual(result.original.items[0].cost.total, Decimal("3.60"))
        self.assertEqual(result.economic.items[0].selected_part_number, "R-ECON")
        self.assertEqual(result.economic.items[0].cost.price_break_quantity, 12)
        self.assertEqual(result.economic.items[0].cost.unit_price, Decimal("0.15"))
        self.assertEqual(result.economic.items[0].cost.source, "quote tier 12")
        self.assertEqual(result.economic.items[0].cost.total, Decimal("1.80"))

        legacy = candidate("R-LEGACY", quote("0.40"), price_tiers=(tier("0.05", 20),))
        fallback = optimize_bom([BomLine("R2", "R-LEGACY", 1, "0603", (legacy,))], 12)
        self.assertEqual(fallback.original.items[0].cost.price_break_quantity, 1)
        self.assertEqual(fallback.original.items[0].cost.total, Decimal("4.80"))

    def test_generates_cost_and_stable_supply_scenarios_without_applying_replacements(self):
        original = candidate("R-ORIGINAL", quote("1.00"), stock=100, lead=10, difficulty=1)
        economic = candidate("R-ECON", quote("0.50"), stock=1000, lead=2, difficulty=1)
        electrically_unsafe = candidate("R-UNSAFE", quote("0.01"), electrical=None, stock=5000, lead=1)
        line = BomLine("R1", "R-ORIGINAL", 2, "0603", (original, economic, electrically_unsafe))

        result = optimize_bom([line], order_quantity=10)

        self.assertEqual(result.original.items[0].selected_part_number, "R-ORIGINAL")
        self.assertEqual(result.original.total_cost.total, Decimal("20.00"))
        self.assertEqual(result.economic.items[0].selected_part_number, "R-ECON")
        self.assertEqual(result.economic.items[0].quantity, 20)
        self.assertEqual(result.economic.items[0].cost.source, "JLC official quote")
        self.assertEqual(result.economic.items[0].cost.total, Decimal("10.00"))
        self.assertTrue(result.economic.items[0].requires_user_confirmation)
        self.assertEqual(result.economic.total_cost.currency, "CNY")
        self.assertEqual(result.economic.total_cost.total, Decimal("10.00"))
        self.assertEqual((result.original.items[0].stock_quantity,
                          result.original.items[0].lead_time_days,
                          result.original.items[0].manufacturing_difficulty), (100, 10, 1))
        self.assertEqual((result.economic.items[0].stock_quantity,
                          result.economic.items[0].lead_time_days,
                          result.economic.items[0].manufacturing_difficulty), (1000, 2, 1))
        self.assertEqual((result.stable_supply.items[0].stock_quantity,
                          result.stable_supply.items[0].lead_time_days,
                          result.stable_supply.items[0].manufacturing_difficulty), (1000, 2, 1))
        self.assertEqual(result.stable_supply.items[0].selected_part_number, "R-ECON")
        self.assertNotEqual(result.economic.items[0].selected_part_number, "R-UNSAFE")
        self.assertIsNone(result.budget_assessment)

    def test_supply_evidence_keeps_unknown_values_unknown(self):
        original = candidate("R-ORIGINAL", quote("0.50"), stock=20, lead=None, difficulty=None)
        alternative = candidate("R-ALT", quote("0.40"), stock=None, lead=3, difficulty=2)
        result = optimize_bom(
            [BomLine("R1", "R-ORIGINAL", 1, "0603", (original, alternative))], 1,
        )

        self.assertEqual(result.original.items[0].stock_quantity, 20)
        self.assertIsNone(result.original.items[0].lead_time_days)
        self.assertIsNone(result.original.items[0].manufacturing_difficulty)
        self.assertIsNone(result.economic.items[0].stock_quantity)
        self.assertEqual(result.economic.items[0].lead_time_days, 3)
        self.assertEqual(result.economic.items[0].manufacturing_difficulty, 2)

    def test_unknown_hard_constraint_or_price_never_becomes_a_costed_substitute(self):
        original = candidate("U-ORIGINAL", quote("0.80", status=PriceStatus.UNKNOWN))
        unknown_electrical = candidate("U-UNKNOWN-ELEC", quote("0.01"), electrical=None,
                                       stock=100, lead=1)
        unknown_price = candidate("U-UNKNOWN-PRICE", quote("0.01", status=PriceStatus.UNKNOWN),
                                  stock=100, lead=1)
        line = BomLine("U1", "U-ORIGINAL", 1, "QFN", (original, unknown_electrical, unknown_price))

        result = optimize_bom([line], order_quantity=5)

        self.assertEqual(result.economic.items[0].selected_part_number, "U-ORIGINAL")
        self.assertEqual(result.economic.items[0].cost.status, PriceStatus.UNKNOWN)
        self.assertIsNone(result.economic.items[0].cost.total)
        self.assertEqual(result.economic.total_cost.status, PriceStatus.UNKNOWN)
        self.assertEqual(result.stable_supply.items[0].selected_part_number, "U-UNKNOWN-PRICE")
        self.assertEqual(result.stable_supply.items[0].cost.status, PriceStatus.UNKNOWN)
        self.assertIsNone(result.stable_supply.total_cost.total)

    def test_large_procurement_total_keeps_all_decimal_digits_exact(self):
        unit_price = "999999999999999999.99999999"
        quantity_per_board = 2_000_000_000
        order_quantity = 1_000_000
        scale = 100_000_000
        unit_price_scaled = 999_999_999_999_999_999 * scale + 99_999_999
        scaled_total = unit_price_scaled * quantity_per_board * order_quantity
        whole, fraction = divmod(scaled_total, scale)
        expected = Decimal(f"{whole}.{fraction:08d}")

        line = BomLine("R1", "R-LARGE", quantity_per_board, "0603",
                       (candidate("R-LARGE", quote(unit_price)),))
        result = optimize_bom([line], order_quantity)

        self.assertEqual(result.original.items[0].cost.total, expected)
        self.assertEqual(result.original.total_cost.total, expected)

    def test_budget_assessment_is_currency_scoped_and_does_not_change_scenarios(self):
        original = candidate("R-ORIGINAL", quote("12.00"), stock=100, lead=10)
        economic = candidate("R-ECON", quote("8.00"), stock=50, lead=5)
        supply_only = candidate("R-STABLE", quote("0.00", status=PriceStatus.UNKNOWN), stock=1000, lead=1)
        line = BomLine("R1", "R-ORIGINAL", 1, "0603", (original, economic, supply_only))

        result = optimize_bom([line], 1, budget={"currency": "CNY", "amount": Decimal("10.00")})

        self.assertEqual(result.original.total_cost.total, Decimal("12.00"))
        self.assertEqual(result.economic.total_cost.total, Decimal("8.00"))
        self.assertEqual(result.stable_supply.total_cost.status, PriceStatus.UNKNOWN)
        self.assertEqual(result.budget_assessment.scenarios["original"].status, "over_budget")
        self.assertIsNone(result.budget_assessment.scenarios["original"].reason)
        self.assertEqual(result.budget_assessment.scenarios["economic"].status, "within_budget")
        self.assertEqual(result.budget_assessment.scenarios["stable_supply"].status, "unknown")
        self.assertEqual(result.budget_assessment.scenarios["stable_supply"].reason, "total_cost_unknown")

        other_currency = optimize_bom([line], 1, budget={"currency": "USD", "amount": Decimal("10.00")})
        self.assertEqual(other_currency.budget_assessment.scenarios["original"].status, "unknown")
        self.assertEqual(other_currency.budget_assessment.scenarios["original"].reason, "currency_mismatch")


if __name__ == "__main__":
    unittest.main()
