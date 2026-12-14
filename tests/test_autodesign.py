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

    def test_three_terminal_net_routes_and_verifies_a_connected_candidate_tree(self):
        source = problem()
        source["pads"][2]["net_id"] = None
        source["pads"][3]["net_id"] = "signal"
        source["nets"] = [{"id": "signal", "pad_ids": ["R1.1", "J1.1", "U1.1"],
                           "allowed_layers": ["F.Cu", "B.Cu"], "max_vias": 2}]

        result = run_autodesign(source)

        selected = result["selected"]
        routing = selected["routing"]
        self.assertTrue(result["eligible_candidate_count"] > 0)
        self.assertEqual(routing["independent_verification"]["status"], "pass")
        self.assertEqual(routing["independent_verification"]["logical_terminal_tree"], "pass")
        self.assertEqual(routing["summary"]["total_nets"], 1)
        self.assertEqual(routing["summary"]["routed_nets"], 1)
        self.assertEqual(routing["summary"]["total_branches"], 2)
        self.assertEqual(routing["summary"]["routed_branches"], 2)
        self.assertEqual(routing["terminal_tree_verification"], [{
            "net_id": "signal", "status": "pass", "terminal_count": 3,
            "routed_branch_count": 2, "required_branch_count": 2,
        }])

        graph = {pad_id: set() for pad_id in ("J1.1", "U1.1", "R1.1")}
        pad_grid = {row["id"]: (row["x"], row["y"]) for row in selected["pads"]}
        for route in routing["routes"]:
            self.assertEqual(route["net_id"], "signal")
            first, second = route["branch_pad_ids"]
            self.assertEqual((route["path"][0]["x"], route["path"][0]["y"]), pad_grid[first])
            self.assertEqual((route["path"][-1]["x"], route["path"][-1]["y"]), pad_grid[second])
            graph[first].add(second)
            graph[second].add(first)
        reached = {"J1.1"}
        frontier = ["J1.1"]
        while frontier:
            for neighbor in graph[frontier.pop()]:
                if neighbor not in reached:
                    reached.add(neighbor)
                    frontier.append(neighbor)
        self.assertEqual(reached, set(graph))
        self.assertTrue(all(operation.get("net_id") == "signal"
                            for operation in selected["operations"]
                            if operation["type"] in {"track.create", "via.candidate"}))
        self.assertLessEqual(routing["summary"]["via_count"], 2)
        self.assertFalse(result["eda_access"])
        self.assertEqual(result["design_writes"], 0)


if __name__ == "__main__":
    unittest.main()
