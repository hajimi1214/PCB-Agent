"""One integrated design flow and hard input boundary checks."""
import copy
from decimal import Decimal
import json
from pathlib import Path
import unittest

from pcb_agent.core.autodesign import AutodesignError, run_autodesign


def problem():
    return json.loads((Path(__file__).resolve().parents[1] / "examples" / "autodesign.synthetic.json").read_text())


class AutodesignTests(unittest.TestCase):
    def test_layout_pad_transform_routing_and_independent_verification(self):
        source = problem()
        original = copy.deepcopy(source)
        result = run_autodesign(source)
        self.assertEqual(source, original)
        self.assertEqual(result["schema"], "pcb-agent-autodesign/1")
        self.assertEqual(result["status"], "candidate")
        self.assertGreater(result["eligible_candidate_count"], 0)
        selected = result["selected"]
        self.assertEqual(selected["routing"]["independent_verification"]["status"], "pass")
        self.assertEqual(selected["routing"]["summary"]["routed_nets"], 2)
        eligible = [row for row in result["candidates"] if row["eligible"]]
        self.assertEqual(len(eligible), 2)
        self.assertTrue(selected["pareto_optimal"])
        self.assertEqual(set(result["pareto_candidate_ids"]),
                         {row["placement_candidate_id"] for row in eligible})
        alternate = next(row for row in eligible if row["placement_candidate_id"] !=
                         selected["placement_candidate_id"])
        self.assertLess(Decimal(selected["routing"]["summary"]["length_mm_estimate"]),
                        Decimal(alternate["routing"]["summary"]["length_mm_estimate"]))
        self.assertLess(Decimal(selected["placement_objectives"]["hpwl"]),
                        Decimal(alternate["placement_objectives"]["hpwl"]))
        locked = next(row for row in selected["placement"]["placements"] if row["reference"] == "J1")
        self.assertEqual((locked["center"]["x"], locked["center"]["y"], locked["rotation_degrees"]), ("4", "12", 90))
        pad = next(row for row in selected["pads"] if row["id"] == "J1.1")
        self.assertEqual((Decimal(pad["x_mm"]), Decimal(pad["y_mm"])), (Decimal(4), Decimal(13)))
        self.assertTrue(any(row["type"] == "component.pose" for row in selected["operations"]))
        self.assertTrue(any(row["type"] == "track.create" for row in selected["operations"]))
        self.assertFalse(any(row.get("reference") == "J1" for row in selected["operations"]))
        self.assertFalse(result["eda_access"])
        self.assertEqual(result["design_writes"], 0)
        self.assertFalse(result["drc_verified"])

    def test_missing_or_conflicting_hard_facts_are_not_guessed(self):
        for change, code in (
            (lambda value: value["routing"].pop("existing_copper"), "autodesign_empty_copper_required"),
            (lambda value: value["pads"][0].update(net_id="wrong-net"), "autodesign_pad_net_conflict"),
            (lambda value: value["routing"]["rules"].pop("edge_clearance_mm"), "autodesign_number_invalid"),
        ):
            with self.subTest(code=code):
                source = problem()
                change(source)
                with self.assertRaises(AutodesignError) as error:
                    run_autodesign(source)
                self.assertEqual(str(error.exception), code)


if __name__ == "__main__":
    unittest.main()
