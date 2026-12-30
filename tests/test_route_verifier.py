from __future__ import annotations

import json
from pathlib import Path
import unittest
from unittest.mock import patch

from pcb_agent.core import route_verifier
from pcb_agent.core.routing import route_board, route_differential_pair
from pcb_agent.core.route_verifier import verify_route_candidate


EXAMPLE = Path(__file__).resolve().parents[1] / "examples/routing-plan.synthetic.json"


class RouteVerifierTests(unittest.TestCase):
    def test_differential_pair_via_alignment_is_verified(self):
        request = {
            'board': {'width_cells': 15, 'height_cells': 9,
                      'grid_pitch_mm': '1', 'layers': ['F.Cu', 'B.Cu']},
            'rules': {'trace_width_mm': '0.1', 'clearance_mm': '0.1',
                      'via_diameter_mm': '0.2', 'via_clearance_mm': '0.1',
                      'via_cost': 40, 'bend_cost': 2},
            'obstacles': [{'id': 'front-wall', 'min_x': 6, 'min_y': 0,
                           'max_x': 6, 'max_y': 8, 'layers': ['F.Cu']}],
            'nets': [
                {'id': 'positive', 'start': {'x': 1, 'y': 4, 'layers': ['F.Cu']},
                 'end': {'x': 13, 'y': 4, 'layers': ['F.Cu']},
                 'allowed_layers': ['F.Cu', 'B.Cu'], 'max_vias': 2},
                {'id': 'negative', 'start': {'x': 1, 'y': 6, 'layers': ['F.Cu']},
                 'end': {'x': 13, 'y': 6, 'layers': ['F.Cu']},
                 'allowed_layers': ['F.Cu', 'B.Cu'], 'max_vias': 2},
            ],
            'differential_pairs': [{
                'pair_id': 'pair-1', 'positive_net_id': 'positive',
                'negative_net_id': 'negative', 'pair_spacing_mm': '2',
                'pair_spacing_tolerance_mm': '0',
            }],
        }
        candidate = route_differential_pair(
            request, pair_id='pair-1', positive_net_id='positive', negative_net_id='negative',
            pair_spacing_mm='2', pair_spacing_tolerance_mm='0',
        )

        verification = verify_route_candidate(request, candidate,
                                              branch_owners={'positive': 'pair-1', 'negative': 'pair-1'})

        self.assertEqual(candidate['status'], 'routed')
        self.assertGreaterEqual(len(candidate['routes'][0]['vias']), 2)
        self.assertEqual(verification['status'], 'pass')

    def test_differential_pair_spacing_is_checked_independently(self):
        request, candidate = self._clearance_case([
            [(3, 3, "F.Cu"), (4, 3, "F.Cu"), (5, 3, "F.Cu"), (6, 3, "F.Cu")],
            [(3, 4, "F.Cu"), (4, 4, "F.Cu"), (5, 4, "F.Cu"), (6, 4, "F.Cu")],
        ], trace_width="0.1", clearance="0")
        request["differential_pairs"] = [{
            "pair_id": "USB-FS", "positive_net_id": "one", "negative_net_id": "two",
            "pair_spacing_mm": "1", "pair_spacing_tolerance_mm": "0",
        }]
        verification = verify_route_candidate(request, candidate)
        self.assertEqual(verification["status"], "pass")
        self.assertEqual(verification["differential_pair_count"], 1)

        candidate["routes"][1]["path"] = [
            {"x": x, "y": 5, "layer": "F.Cu"} for x in range(3, 7)
        ]
        verification = verify_route_candidate(request, candidate)
        self.assertEqual(verification["status"], "fail")
        self.assertIn("differential_pair_spacing_violation",
                      {row["code"] for row in verification["diagnostics"]})

        request, candidate = self._clearance_case([
            [(3, 3, "F.Cu"), (4, 4, "F.Cu"), (5, 3, "F.Cu")],
            [(3, 4, "F.Cu"), (4, 3, "F.Cu"), (5, 4, "F.Cu")],
        ], trace_width="0.1", clearance="0")
        request["differential_pairs"] = [{
            "pair_id": "USB-FS", "positive_net_id": "one", "negative_net_id": "two",
            "pair_spacing_mm": "1", "pair_spacing_tolerance_mm": "0",
        }]
        verification = verify_route_candidate(request, candidate,
                                              branch_owners={"one": "USB-FS", "two": "USB-FS"})
        self.assertEqual(verification["status"], "fail")
        self.assertIn("differential_pair_spacing_violation",
                      {row["code"] for row in verification["diagnostics"]})

    def test_through_via_clearance_includes_middle_copper_layer(self):
        layers = ["F.Cu", "In1.Cu", "B.Cu"]
        request = {
            "board": {"width_cells": 12, "height_cells": 12,
                      "grid_pitch_mm": "1", "layers": layers},
            "rules": {"trace_width_mm": "0.2", "clearance_mm": "0",
                       "via_diameter_mm": "1.6", "via_clearance_mm": "0"},
            "obstacles": [],
            "nets": [
                {"id": "via-net", "allowed_layers": layers, "max_vias": 1,
                 "start": {"x": 5, "y": 5, "layers": ["F.Cu"]},
                 "end": {"x": 5, "y": 5, "layers": ["B.Cu"]}},
                {"id": "middle-net", "allowed_layers": layers, "max_vias": 0,
                 "start": {"x": 3, "y": 5, "layers": ["In1.Cu"]},
                 "end": {"x": 7, "y": 5, "layers": ["In1.Cu"]}},
            ],
        }
        candidate = {
            "routes": [
                {"net_id": "via-net", "status": "routed",
                 "path": [{"x": 5, "y": 5, "layer": "F.Cu"},
                           {"x": 5, "y": 5, "layer": "B.Cu"}],
                 "vias": [{"x": 5, "y": 5, "from_layer": "F.Cu","to_layer": "B.Cu"}]},
                {"net_id": "middle-net", "status": "routed",
                 "path": [{"x": x, "y": 5, "layer": "In1.Cu"}
                           for x in range(3, 8)], "vias": []},
            ],
        }

        verification = verify_route_candidate(request, candidate)

        self.assertEqual(verification["status"], "fail")
        self.assertIn("route_net_clearance_violation",
                      {row["code"] for row in verification["diagnostics"]})

    def test_net_specific_via_dimensions_drive_clearance_verification(self):
        request = {
            "board": {"width_cells": 12, "height_cells": 12,
                      "grid_pitch_mm": "1", "layers": ["F.Cu", "B.Cu"]},
            "rules": {"trace_width_mm": "0.1", "clearance_mm": "0",
                      "via_diameter_mm": "0.2", "via_clearance_mm": "0"},
            "obstacles": [{"id": "near-via", "min_x": 5, "min_y": 6,
                           "max_x": 5, "max_y": 6, "layers": ["F.Cu"]}],
            "nets": [{"id": "via-net", "allowed_layers": ["F.Cu", "B.Cu"], "max_vias": 1,
                      "via_diameter_mm": "2", "via_clearance_mm": "0.1",
                      "start": {"x": 5, "y": 5, "layers": ["F.Cu"]},
                      "end": {"x": 5, "y": 5, "layers": ["B.Cu"]}}],
        }
        candidate = {"routes": [{"net_id": "via-net", "status": "routed",
                                  "via_diameter_mm": "2", "via_clearance_mm": "0.1",
                                  "path": [{"x": 5, "y": 5, "layer": "F.Cu"},
                                           {"x": 5, "y": 5, "layer": "B.Cu"}],
                                  "vias": [{"x": 5, "y": 5, "from_layer": "F.Cu",
                                            "to_layer": "B.Cu"}]}]}

        verification = verify_route_candidate(request, candidate)

        self.assertEqual(verification["status"], "fail")
        self.assertIn("route_obstacle_clearance_violation",
                      {row["code"] for row in verification["diagnostics"]})
        candidate["routes"][0]["via_diameter_mm"] = "1.8"
        verification = verify_route_candidate({**request, "obstacles": []}, candidate)
        self.assertIn("route_rule_metadata_mismatch",
                      {row["code"] for row in verification["diagnostics"]})
        request["rules"]["via_diameter_mm"] = "0.6"
        request["rules"]["via_drill_mm"] = "0.5"
        request["nets"][0]["via_diameter_mm"] = "0.4"
        candidate["routes"][0]["via_diameter_mm"] = "0.4"
        candidate["routes"][0]["via_drill_mm"] = "0.5"
        verification = verify_route_candidate({**request, "obstacles": []}, candidate)
        self.assertIn("route_rule_value_invalid",
                      {row["code"] for row in verification["diagnostics"]})
        candidate["routes"][0]["via_diameter_mm"] = "2"
        candidate["routes"][0]["via_drill_mm"] = "not-a-number"
        verification = verify_route_candidate({**request, "obstacles": []}, candidate)
        self.assertIn("route_rule_value_invalid",
                      {row["code"] for row in verification["diagnostics"]})

    @staticmethod
    def _clearance_case(paths, *, grid_pitch="1", trace_width="0.8", clearance="0.05",
                        via_diameter="1", via_clearance="0.1"):
        layers = ["F.Cu", "B.Cu"]
        request = {
            "board": {"width_cells": 12, "height_cells": 12, "grid_pitch_mm": grid_pitch, "layers": layers},
            "rules": {"trace_width_mm": trace_width, "clearance_mm": clearance,
                      "via_diameter_mm": via_diameter, "via_clearance_mm": via_clearance},
            "obstacles": [], "nets": [],
        }
        candidate = {"routes": []}
        for identity, path in zip(("one", "two"), paths):
            start, end = path[0], path[-1]
            vias = [{"x": current[0], "y": current[1], "from_layer": previous[2], "to_layer": current[2]}
                    for previous, current in zip(path, path[1:]) if previous[2] != current[2]]
            request["nets"].append({
                "id": identity, "allowed_layers": layers, "max_vias": len(vias),
                "start": {"x": start[0], "y": start[1], "layers": [start[2]]},
                "end": {"x": end[0], "y": end[1], "layers": [end[2]]},
            })
            candidate["routes"].append({
                "net_id": identity, "status": "routed", "vias": vias,
                "path": [dict(zip(("x", "y", "layer"), point)) for point in path],
            })
        return request, candidate

    def test_continuous_parallel_segments_reject_clearance_missed_by_grid_points(self):
        request, candidate = self._clearance_case([
            [(3, 3, "F.Cu"), (4, 4, "F.Cu")],
            [(3, 4, "F.Cu"), (4, 5, "F.Cu")],
        ])
        candidate["branch_owners"] = {"one": "A", "two": "A"}
        for reverse in (False, True):
            with self.subTest(reverse=reverse):
                if reverse:
                    candidate["routes"].reverse()
                    request["nets"].reverse()
                result = verify_route_candidate(request, candidate, branch_owners={"one": "A", "two": "B"})
                self.assertEqual(result["status"], "fail")
                self.assertIn("route_net_clearance_violation", {row["code"] for row in result["diagnostics"]})
                self.assertEqual(result["native_drc"], "not_performed")
                self.assertEqual(verify_route_candidate(request, candidate)["status"], "fail")
                self.assertEqual(verify_route_candidate(
                    request, candidate, branch_owners={"one": "A", "two": "A"})["status"], "pass")

    def test_continuous_segment_via_clearance_checks_both_layers_and_input_orders(self):
        for layer in ("F.Cu", "B.Cu"):
            for reverse in (False, True):
                with self.subTest(layer=layer, reverse=reverse):
                    request, candidate = self._clearance_case([
                        [(3, 3, layer), (4, 4, layer)],
                        [(4, 3, "F.Cu"), (4, 3, "B.Cu")],
                    ], trace_width="0.2", clearance="0", via_diameter="1.6", via_clearance="0")
                    if reverse:
                        candidate["routes"].reverse()
                    result = verify_route_candidate(request, candidate)
                    self.assertEqual(result["status"], "fail")
                    self.assertIn("route_net_clearance_violation", {row["code"] for row in result["diagnostics"]})
                    self.assertEqual(verify_route_candidate(
                        request, candidate, branch_owners={"one": "A", "two": "A"})["status"], "pass")

    def test_continuous_single_point_segment_clearance_is_layer_specific(self):
        for layer, expected in (("F.Cu", "fail"), ("B.Cu", "pass")):
            with self.subTest(layer=layer):
                request, candidate = self._clearance_case([
                    [(3, 3, "F.Cu"), (4, 4, "F.Cu")], [(4, 3, layer)],
                ], trace_width="0.9", clearance="0")
                self.assertEqual(verify_route_candidate(request, candidate)["status"], expected)

    def test_continuous_exact_clearance_boundary_passes(self):
        for second_path, via_diameter in (
            ([(3, 5, "F.Cu"), (4, 5, "F.Cu")], "0.1"),
            ([(3, 4, "F.Cu"), (3, 4, "B.Cu")], "0.18"),
        ):
            with self.subTest(second_path=second_path):
                request, candidate = self._clearance_case([
                    [(3, 3, "F.Cu"), (4, 3, "F.Cu")], second_path,
                ], grid_pitch="0.1", trace_width="0.02" if len(second_path) == 2 and
                   second_path[0][2] != second_path[1][2] else "0.2", clearance="0",
                   via_diameter=via_diameter, via_clearance="0")
                for reverse in (False, True):
                    if reverse:
                        candidate["routes"].reverse()
                    self.assertEqual(verify_route_candidate(request, candidate)["status"], "pass")

    def test_continuous_broadphase_deduplicates_bbox_cells_and_prunes_distant_segments(self):
        for second_path, comparisons, expected_status in (
            ([(3, 4, "F.Cu"), (4, 3, "F.Cu")], 1, "fail"),
            ([(9, 9, "F.Cu"), (10, 10, "F.Cu")], 0, "pass"),
        ):
            with self.subTest(second_path=second_path):
                request, candidate = self._clearance_case([
                    [(3, 3, "F.Cu"), (4, 4, "F.Cu")], second_path,
                ], trace_width="0.2", clearance="0")
                with patch.object(route_verifier, "_segment_distance_squared",
                                  wraps=route_verifier._segment_distance_squared) as distance_check:
                    verification = verify_route_candidate(request, candidate)
                self.assertEqual(distance_check.call_count, comparisons)
                self.assertEqual(verification["status"], expected_status)

    def test_continuous_broadphase_handles_huge_radius_without_grid_expansion(self):
        request, candidate = self._clearance_case([
            [(3, 3, "F.Cu"), (4, 4, "F.Cu")],
            [(3, 4, "F.Cu"), (4, 3, "F.Cu")],
        ], grid_pitch="0.000001", trace_width="0.2", clearance="0")
        request["board"]["width_cells"] = 1000
        request["board"]["height_cells"] = 1000
        original_range = range

        def bounded_range(*args):
            cells = original_range(*args)
            self.assertLessEqual(len(cells), 2)
            return cells

        with patch.object(route_verifier, "range", side_effect=bounded_range, create=True):
            verification = verify_route_candidate(request, candidate)

        self.assertEqual(verification["status"], "fail")
        self.assertIn("route_diagonal_crossing", {row["code"] for row in verification["diagnostics"]})

    def test_tree_branches_share_clearance_only_by_planner_assignment(self):
        layers = ["F.Cu", "B.Cu"]
        request = {
            "board": {"width_cells": 10, "height_cells": 10, "grid_pitch_mm": "0.5", "layers": layers},
            "rules": {"trace_width_mm": "0.1", "clearance_mm": "0.05", "via_diameter_mm": "2",
                      "via_clearance_mm": "0.1"},
            "obstacles": [],
        }

        def branch(identity, start, end):
            first = dict(zip(("x", "y", "layer"), start))
            last = dict(zip(("x", "y", "layer"), end))
            source = {"id": identity, "allowed_layers": layers,
                      "start": {"x": start[0], "y": start[1], "layers": [start[2]]},
                      "end": {"x": end[0], "y": end[1], "layers": [end[2]]}}
            vias = [] if start[2] == end[2] else [{"x": start[0], "y": start[1],
                                                   "from_layer": start[2], "to_layer": end[2]}]
            return source, {"net_id": identity, "status": "routed", "path": [first, last], "vias": vias}

        for first, second, code in (
            (branch("one", (3, 3, "F.Cu"), (3, 3, "B.Cu")),
             branch("two", (5, 3, "F.Cu"), (6, 3, "F.Cu")), "route_net_clearance_violation"),
            (branch("one", (3, 3, "F.Cu"), (4, 4, "F.Cu")),
             branch("two", (3, 4, "F.Cu"), (4, 3, "F.Cu")), "route_diagonal_crossing"),
        ):
            request["nets"] = [first[0], second[0]]
            for routes in ([first[1], second[1]], [second[1], first[1]]):
                candidate = {"routes": routes}
                verification = verify_route_candidate(request, candidate, branch_owners={"one": "A", "two": "B"})
                self.assertIn(code, {row["code"] for row in verification["diagnostics"]})
                self.assertEqual(verify_route_candidate(request, candidate, branch_owners={"one": "A", "two": "A"})
                                 ["status"], "pass")
                self.assertEqual(verify_route_candidate(request, candidate, branch_owners={"one": "A"})
                                 ["status"], "unknown")

        segments = [branch(identity, (3, 3, "F.Cu"), (4, 4, "F.Cu")) for identity in ("one", "two", "three")]
        request["nets"] = [source for source, _route in segments]
        candidate = {"routes": [route for _source, route in segments]}
        owners = {identity: identity.upper() for identity in ("one", "two", "three")}
        verification = verify_route_candidate(request, candidate, branch_owners=owners)
        self.assertIn("route_diagonal_crossing", {row["code"] for row in verification["diagnostics"]})
        self.assertEqual(verify_route_candidate(
            request, candidate, branch_owners={identity: "A" for identity in owners})["status"], "pass")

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
        violation = next(item for item in verification["diagnostics"]
                         if item["code"] == "route_obstacle_clearance_violation")
        self.assertEqual(violation["obstacle_id"], "later-obstacle")


if __name__ == "__main__":
    unittest.main()
