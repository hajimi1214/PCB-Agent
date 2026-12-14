from __future__ import annotations

import copy
import unittest

from pcb_agent.ipc.manufacturing_cost_task import run_manufacturing_cost_task


def known_quote(*, price="10", source="supplier quote", breaks=None, status="observed", valid_until="2026-12-31T23:59:59Z"):
    return {
        "status": status,
        "currency": "CNY",
        "source": source,
        "updated_at": "2026-12-01T00:00:00Z",
        "valid_until": valid_until,
        "applicability": {
            "layer_count": 4,
            "thickness_mm": "1.6",
            "surface_finish": "ENIG",
            "max_width_mm": "80",
            "max_height_mm": "60",
            "max_area_mm2": "4000",
            "max_components": 50,
            "max_smt_sides": 2,
        },
        "tiers": [
            {"quantity_break": quantity, "unit_price": amount}
            for quantity, amount in (breaks or ((1, price),))
        ],
    }


def board(*, width="50", height="30", area="1500"):
    return {
        "width_mm": width,
        "height_mm": height,
        "area_mm2": area,
        "layer_count": 4,
        "thickness_mm": "1.6",
        "surface_finish": "ENIG",
        "component_count": 20,
        "smt_sides": 2,
    }


def request():
    return {
        "order_quantity": 6,
        "as_of": "2026-12-14T12:00:00Z",
        "smt_required": True,
        "scenarios": [
            {
                "name": "current",
                "board": board(),
                "fabrication_quote": known_quote(breaks=((1, "10.00"), (10, "8.50"))),
                "smt_quote": known_quote(price="15.00", status="estimated", source="user SMT estimate"),
            },
            {
                "name": "compact",
                "board": board(width="40", height="30", area="1200"),
                "fabrication_quote": known_quote(price="9.00", source="compact board quote"),
                "smt_quote": known_quote(price="14.00", status="estimated", source="user SMT estimate"),
            },
        ],
    }


class ManufacturingCostTaskTests(unittest.TestCase):
    def test_orders_select_applicable_tiers_and_preserve_quote_provenance(self):
        source = request()
        before = copy.deepcopy(source)

        result = run_manufacturing_cost_task(source)

        self.assertEqual(source, before)
        self.assertEqual(result["order_quantity"], 6)
        baseline = result["scenarios"][0]
        self.assertEqual(baseline["status"], "estimated")
        self.assertEqual(baseline["fabrication"]["total"], "60.00")
        self.assertEqual(baseline["fabrication"]["quantity_break"], 1)
        self.assertEqual(baseline["smt"]["total"], "90.00")
        self.assertEqual(baseline["total"], "150.00")
        self.assertEqual(result["differences_vs_baseline"]["compact"]["amount"], "-12.00")
        self.assertEqual(baseline["fabrication"]["source"], "supplier quote")

    def test_unknown_expired_and_unpriced_smt_are_not_invented(self):
        source = request()
        source["scenarios"][0]["fabrication_quote"] = {
            "status": "unknown", "reason": "no_supplier_quote", "tiers": [],
        }
        source["scenarios"][0]["smt_quote"] = None
        source["scenarios"][1]["fabrication_quote"] = known_quote(
            valid_until="2026-12-10T00:00:00Z")

        result = run_manufacturing_cost_task(source)

        first, second = result["scenarios"]
        self.assertEqual(first["status"], "unknown")
        self.assertIsNone(first["total"])
        self.assertEqual(first["fabrication"]["reason"], "no_supplier_quote")
        self.assertEqual(first["smt"]["reason"], "smt_quote_not_provided")
        self.assertEqual(second["fabrication"]["reason"], "quote_expired")
        self.assertIsNone(result["differences_vs_baseline"]["compact"]["amount"])

    def test_decimal_json_numbers_are_rejected(self):
        source = request()
        source["scenarios"][0]["fabrication_quote"]["tiers"][0]["unit_price"] = 10.0

        with self.assertRaisesRegex(ValueError, "invalid_unit_price"):
            run_manufacturing_cost_task(source)

    def test_invalid_quote_applicability_preserves_unknown_or_rejects_bad_types(self):
        source = request()
        source["scenarios"][0]["board"]["width_mm"] = 50.0

        with self.assertRaisesRegex(ValueError, "invalid_board_width"):
            run_manufacturing_cost_task(source)

        source = request()
        source["as_of"] = "2026-12-14T12:00:00"
        with self.assertRaisesRegex(ValueError, "invalid_as_of"):
            run_manufacturing_cost_task(source)


if __name__ == "__main__":
    unittest.main()
