"""Focused tests for bounded, multi-objective routing alternatives."""
from __future__ import annotations

import copy
import json
from decimal import Decimal
from pathlib import Path
import unittest

from pcb_agent.core.routing_candidates import generate_routing_candidates


EXAMPLE = Path(__file__).resolve().parents[1] / "examples/routing-plan.synthetic.json"


class RoutingCandidateTests(unittest.TestCase):
    def test_shorter_planar_profile_trades_vias_for_a_shorter_route(self):
        request = {
            "board": {"width_cells": 15, "height_cells": 11, "grid_pitch_mm": "1.0",
                      "layers": ["F.Cu", "B.Cu"]},
            "rules": {"trace_width_mm": "0.10", "clearance_mm": "0.10",
                       "via_diameter_mm": "0.20", "via_clearance_mm": "0.10",
                       "via_cost": 100, "bend_cost": 0, "congestion_cost": 1,
                       "negotiation_iterations": 1},
            "obstacles": [{"id": "wall", "min_x": 7, "max_x": 7, "min_y": 0,
                             "max_y": 8, "layers": ["F.Cu"]}],
            "nets": [{"id": "N1", "start": {"x": 2, "y": 5, "layers": ["F.Cu"]},
                        "end": {"x": 12, "y": 5, "layers": ["F.Cu"]},
                        "allowed_layers": ["F.Cu", "B.Cu"], "max_vias": 2}],
        }

        result = generate_routing_candidates(request)
        shorter = next(candidate for candidate in result["candidates"]
                       if "shorter_planar_path" in candidate["profiles"])
        balanced = next(candidate for candidate in result["candidates"]
                        if "balanced" in candidate["profiles"])
        shorter_route = shorter["route_candidate"]["routes"][0]
        balanced_route = balanced["route_candidate"]["routes"][0]

        self.assertTrue(shorter["eligible"])
        self.assertTrue(balanced["eligible"])
        self.assertLess(Decimal(shorter["metrics"]["total_length_mm_estimate"]),
                        Decimal(balanced["metrics"]["total_length_mm_estimate"]))
        self.assertEqual(shorter_route["cost"]["via_count"], 2)
        self.assertEqual(balanced_route["cost"]["via_count"], 0)

    def test_candidates_preserve_hard_input_and_include_independent_verification(self):
        request = json.loads(EXAMPLE.read_bytes())
        original = copy.deepcopy(request)

        result = generate_routing_candidates(request)

        self.assertEqual(request, original)
        self.assertEqual(result["algorithm"], "pcb-agent-multi-objective-routing/1")
        self.assertFalse(result["hard_rules_modified"])
        self.assertFalse(result["eda_written"])
        self.assertEqual(result["native_drc"], "not_performed")
        self.assertEqual(result["summary"]["profile_runs"], 5)
        self.assertGreater(result["summary"]["unique_candidates"], 0)
        self.assertTrue(all(candidate["verification"]["native_drc"] == "not_performed"
                            for candidate in result["candidates"]))
        self.assertTrue(all(candidate["eligible"] == (candidate["verification"]["status"] == "pass")
                            for candidate in result["candidates"]))
        self.assertTrue(all(candidate["profiles"] for candidate in result["candidates"]))
        self.assertTrue(all(len(candidate["objective_costs"]) == len(candidate["profiles"])
                            for candidate in result["candidates"]))
        profile_costs = {row["profile"]: row for candidate in result["candidates"]
                         for row in candidate["objective_costs"]}
        self.assertGreater(profile_costs["shorter_planar_path"]["planar_cost"],
                           profile_costs["balanced"]["planar_cost"])
        for candidate in result["candidates"]:
            for route in candidate["route_candidate"]["routes"]:
                if route["status"] in {"routed", "congested"}:
                    self.assertLessEqual(len(route["vias"]), request["nets"][
                        next(index for index, net in enumerate(request["nets"])
                             if net["id"] == route["net_id"])
                    ]["max_vias"])

    def test_hard_wall_remains_unrouted_for_every_objective_profile(self):
        request = {
            "board": {"width_cells": 11, "height_cells": 7, "grid_pitch_mm": "1.0",
                      "layers": ["F.Cu", "B.Cu"]},
            "rules": {"trace_width_mm": "0.1", "clearance_mm": "0.1",
                      "via_diameter_mm": "0.2", "via_clearance_mm": "0.1",
                      "via_cost": 20, "bend_cost": 1, "congestion_cost": 100},
            "obstacles": [{"id": "hard-wall", "min_x": 5, "max_x": 5,
                           "min_y": 0, "max_y": 6, "layers": ["F.Cu", "B.Cu"]}],
            "nets": [{"id": "N1", "start": {"x": 1, "y": 3, "layers": ["F.Cu"]},
                      "end": {"x": 9, "y": 3, "layers": ["F.Cu"]},
                      "allowed_layers": ["F.Cu", "B.Cu"], "max_vias": 2}],
        }

        result = generate_routing_candidates(request)

        self.assertEqual(result["summary"]["unique_candidates"], 1)
        candidate = result["candidates"][0]
        self.assertFalse(candidate["eligible"])
        self.assertEqual(candidate["metrics"]["unrouted_nets"], 1)
        self.assertEqual(candidate["route_candidate"]["routes"][0]["status"], "unrouted")
        self.assertEqual(len(candidate["profiles"]), 5)
        self.assertNotEqual(candidate["verification"]["status"], "pass")


if __name__ == "__main__":
    unittest.main()
