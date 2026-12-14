from __future__ import annotations

import json
from pathlib import Path
import unittest

from pcb_agent.core.routing import route_board
from pcb_agent.core.route_verifier import verify_route_candidate


EXAMPLE = Path(__file__).resolve().parents[1] / "examples/routing-plan.synthetic.json"


class RouteVerifierTests(unittest.TestCase):
    def test_independent_grid_check_accepts_sample_and_keeps_native_checks_unknown(self):
        request = json.loads(EXAMPLE.read_bytes())
        result = route_board(request)
        verification = verify_route_candidate(request, result)

        self.assertEqual(verification["status"], "pass")
        self.assertEqual(verification["routed_count"], 2)
        self.assertEqual(verification["native_drc"], "not_performed")
        self.assertEqual(verification["electrical_connectivity"], "not_performed")

    def test_independent_check_detects_obstacle_added_after_routing(self):
        request = {
            "board": {"width_cells": 10, "height_cells": 5, "grid_pitch_mm": "0.5", "layers": ["F.Cu"]},
            "rules": {"trace_width_mm": "0.2", "clearance_mm": "0.1", "via_diameter_mm": "0.6",
                      "via_clearance_mm": "0.2", "via_cost": 50},
            "obstacles": [],
            "nets": [{"id": "N1", "start": {"x": 1, "y": 2, "layers": ["F.Cu"]},
                      "end": {"x": 8, "y": 2, "layers": ["F.Cu"]}, "allowed_layers": ["F.Cu"]}],
        }
        candidate = route_board(request)
        request["obstacles"] = [{"id": "later-obstacle", "min_x": 4, "max_x": 4,
                                  "min_y": 2, "max_y": 2, "layers": ["F.Cu"]}]

        verification = verify_route_candidate(request, candidate)

        self.assertEqual(verification["status"], "fail")
        self.assertIn("route_obstacle_clearance_violation",
                      {item["code"] for item in verification["diagnostics"]})


if __name__ == "__main__":
    unittest.main()
