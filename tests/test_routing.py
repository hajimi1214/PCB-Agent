"""Focused analytical tests for the independent PCB grid router."""
from copy import deepcopy
import unittest

from pcb_agent.core.routing import ALGORITHM, RoutingError, route_board, route_differential_pair


def net(net_id, start, end, *, start_layers=("F.Cu",), end_layers=("F.Cu",),
        allowed_layers=("F.Cu",), max_vias=2):
    return {
        "id": net_id,
        "start": {"x": start[0], "y": start[1], "layers": list(start_layers)},
        "end": {"x": end[0], "y": end[1], "layers": list(end_layers)},
        "allowed_layers": list(allowed_layers),
        "max_vias": max_vias,
    }


def request(width=15, height=9, nets=None, obstacles=None, layers=("F.Cu", "B.Cu"), **rule_overrides):
    rules = {
        "trace_width_mm": "0.10", "clearance_mm": "0.10",
        "via_diameter_mm": "0.20", "via_clearance_mm": "0.10",
        "via_cost": 40, "bend_cost": 2, "congestion_cost": 500,
        "negotiation_iterations": 6,
    }
    rules.update(rule_overrides)
    return {
        "board": {"width_cells": width, "height_cells": height,
                  "grid_pitch_mm": "1.0", "layers": list(layers)},
        "rules": rules,
        "obstacles": list(obstacles or []),
        "nets": list(nets or []),
    }


def route_by_id(result, net_id):
    return next(row for row in result["routes"] if row["net_id"] == net_id)


class RoutingTests(unittest.TestCase):
    def test_planar_cost_weights_grid_distance_without_changing_hard_geometry(self):
        base = route_board(request(nets=[net("N1", (1, 4), (8, 4))], layers=("F.Cu",)))
        weighted = route_board(request(nets=[net("N1", (1, 4), (8, 4))],
                                      layers=("F.Cu",), planar_cost=4))
        base_route = route_by_id(base, "N1")
        weighted_route = route_by_id(weighted, "N1")

        self.assertEqual(weighted_route["path"], base_route["path"])
        self.assertEqual(weighted_route["cost"]["planar_cost"], 4)
        self.assertEqual(weighted_route["cost"]["movement_cost"],
                         base_route["cost"]["movement_cost"] * 4)
        self.assertEqual(weighted_route["cost"]["length_mm_estimate"],
                         base_route["cost"]["length_mm_estimate"])

    def test_net_specific_via_dimensions_are_used_and_returned(self):
        routed_net = net("N1", (1, 4), (13, 4), start_layers=("F.Cu",), end_layers=("B.Cu",),
                         allowed_layers=("F.Cu", "B.Cu"), max_vias=1)
        routed_net.update(via_diameter_mm="0.65", via_clearance_mm="0.25", via_drill_mm="0.3")
        result = route_board(request(15, 9, nets=[routed_net]))
        route = route_by_id(result, "N1")

        self.assertEqual(route["status"], "routed")
        self.assertEqual(route["cost"]["via_count"], 1)
        self.assertEqual(route["via_diameter_mm"], "0.65")
        self.assertEqual(route["via_clearance_mm"], "0.25")
        self.assertEqual(route["via_drill_mm"], "0.3")
        routed_net["via_drill_mm"] = "0.65"
        with self.assertRaisesRegex(RoutingError, "via_drill_invalid"):
            route_board(request(15, 9, nets=[routed_net]))
        routed_net["via_diameter_mm"] = "0.4"
        routed_net.pop("via_drill_mm")
        with self.assertRaisesRegex(RoutingError, "via_drill_invalid"):
            route_board(request(15, 9, nets=[routed_net], via_diameter_mm="0.6", via_drill_mm="0.5"))

    def test_routes_through_ordered_waypoint_on_one_no_via_layer(self):
        hinted_net = net("N1", (1, 4), (13, 4), allowed_layers=("F.Cu",))
        hinted_net["waypoints"] = [{"x": 7, "y": 1}]
        result = route_board(request(15, 9, nets=[hinted_net], layers=("F.Cu",)))

        route = route_by_id(result, "N1")
        self.assertEqual(route["status"], "routed")
        self.assertEqual((route["path"][0]["x"], route["path"][0]["y"]), (1, 4))
        self.assertEqual((route["path"][-1]["x"], route["path"][-1]["y"]), (13, 4))
        self.assertIn({"x": 7, "y": 1, "layer": "F.Cu"}, route["path"])
        self.assertTrue(all(point["layer"] == "F.Cu" for point in route["path"]))
        self.assertEqual(route["vias"], [])
        self.assertEqual(route["cost"]["via_count"], 0)

    def test_unusable_waypoint_returns_unrouted_and_allows_baseline_fallback(self):
        obstacle = {"id": "block", "min_x": 6, "min_y": 2, "max_x": 8,
                    "max_y": 6, "layers": ["F.Cu"]}
        hinted_net = net("N1", (1, 4), (13, 4), allowed_layers=("F.Cu",))
        hinted_net["waypoints"] = [{"x": 7, "y": 4}]
        hinted = route_by_id(route_board(request(15, 9, nets=[hinted_net], obstacles=[obstacle],
                                            layers=("F.Cu",))), "N1")
        baseline = route_by_id(route_board(request(15, 9,
                                                   nets=[net("N1", (1, 4), (13, 4),
                                                             allowed_layers=("F.Cu",))],
                                                   obstacles=[obstacle], layers=("F.Cu",))), "N1")

        self.assertEqual(hinted["status"], "unrouted")
        self.assertEqual(hinted["reason"], "waypoint_route_unavailable")
        self.assertEqual(hinted["path"], [])
        self.assertEqual(hinted["vias"], [])
        self.assertIsNone(hinted["cost"])
        self.assertEqual(baseline["status"], "routed")

    def test_validates_waypoints_and_empty_list_keeps_baseline_result(self):
        base = request(15, 9, nets=[net("N1", (1, 1), (13, 7),
                                         allowed_layers=("F.Cu",))], layers=("F.Cu",))
        empty = deepcopy(base)
        empty["nets"][0]["waypoints"] = []
        self.assertEqual(route_board(base), route_board(empty))

        invalid_lists = [
            None,
            [{"x": 2, "y": "1"}],
            [{"x": 2, "y": 2}, {"x": 2, "y": 2}],
            [{"x": 1, "y": 1}],
            [{"x": 15, "y": 1}],
            ([{"x": x, "y": 0} for x in range(15)] +
             [{"x": 0, "y": 1}, {"x": 2, "y": 1}]),
        ]
        for waypoints in invalid_lists:
            payload = deepcopy(base)
            payload["nets"][0]["waypoints"] = waypoints
            with self.subTest(waypoints=waypoints):
                with self.assertRaisesRegex(RoutingError, "waypoints_invalid"):
                    route_board(payload)

        pair_payload = request(15, 9, nets=[
            net("P", (1, 3), (13, 3), allowed_layers=("F.Cu", "B.Cu")),
            net("N", (1, 5), (13, 5), allowed_layers=("F.Cu", "B.Cu")),
        ])
        pair_payload["nets"][0]["waypoints"] = [{"x": 7, "y": 1}]
        with self.assertRaisesRegex(RoutingError, "waypoints_not_supported_for_differential_pair"):
            route_differential_pair(pair_payload, pair_id="P-N", positive_net_id="P",
                                    negative_net_id="N", pair_spacing_mm="2",
                                    pair_spacing_tolerance_mm="0")

    def test_differential_pair_syncs_vias_across_a_layer_specific_wall(self):
        result = route_differential_pair(request(
            15, 9,
            nets=[
                net('positive', (1, 4), (13, 4), start_layers=('F.Cu',),
                    end_layers=('F.Cu',), allowed_layers=('F.Cu', 'B.Cu')),
                net('negative', (1, 6), (13, 6), start_layers=('F.Cu',),
                    end_layers=('F.Cu',), allowed_layers=('F.Cu', 'B.Cu')),
            ],
            obstacles=[{'id': 'front-wall', 'min_x': 6, 'min_y': 0, 'max_x': 6,
                        'max_y': 8, 'layers': ['F.Cu']}],
            layers=('F.Cu', 'B.Cu'),
        ), pair_id='pair-1', positive_net_id='positive', negative_net_id='negative',
            pair_spacing_mm='2', pair_spacing_tolerance_mm='0')

        self.assertEqual(result['status'], 'routed')
        positive, negative = result['routes']
        self.assertGreaterEqual(len(positive['vias']), 2)
        self.assertEqual(len(positive['vias']), len(negative['vias']))
        self.assertTrue(all(left['from_layer'] == right['from_layer'] and
                            left['to_layer'] == right['to_layer'] and
                            right['y'] - left['y'] == 2
                            for left, right in zip(positive['vias'], negative['vias'])))

    def test_routes_around_inflated_layer_obstacle(self):
        obstacle = {"id": "block", "min_x": 6, "min_y": 2, "max_x": 8,
                    "max_y": 6, "layers": ["F.Cu"]}
        result = route_board(request(
            15, 9, nets=[net("N1", (1, 4), (13, 4))], obstacles=[obstacle], layers=("F.Cu",),
        ))
        route = route_by_id(result, "N1")
        self.assertEqual(route["status"], "routed")
        self.assertTrue(all(not (5 <= point["x"] <= 9 and 1 <= point["y"] <= 7)
                            for point in route["path"]))
        self.assertEqual(result["status"], "candidate")
        self.assertTrue(result["candidate_only"])
        self.assertFalse(result["drc_verified"])
        self.assertFalse(result["eda_written"])
        self.assertEqual(result["algorithm"], ALGORITHM)

    def test_uses_vias_to_cross_layer_specific_wall(self):
        wall = {"id": "front-wall", "min_x": 6, "min_y": 0, "max_x": 6,
                "max_y": 8, "layers": ["F.Cu"]}
        result = route_board(request(
            13, 9,
            nets=[net("N1", (1, 4), (11, 4), allowed_layers=("F.Cu", "B.Cu"))],
            obstacles=[wall], layers=("F.Cu", "B.Cu"),
        ))
        route = route_by_id(result, "N1")
        self.assertEqual(route["status"], "routed")
        self.assertGreaterEqual(len(route["vias"]), 2)
        self.assertTrue(any(point["layer"] == "B.Cu" for point in route["path"]))
        self.assertLessEqual(route["cost"]["via_count"], 2)

    def test_full_width_hard_wall_reports_unrouted_without_relaxing_rules(self):
        wall = {"id": "all-layer-wall", "min_x": 6, "min_y": 0, "max_x": 6,
                "max_y": 8, "layers": ["F.Cu", "B.Cu"]}
        result = route_board(request(
            13, 9,
            nets=[net("N1", (1, 4), (11, 4), allowed_layers=("F.Cu", "B.Cu"))],
            obstacles=[wall], layers=("F.Cu", "B.Cu"),
        ))
        route = route_by_id(result, "N1")
        self.assertEqual(route["status"], "unrouted")
        self.assertEqual(result["summary"]["unrouted_nets"], 1)
        self.assertEqual(route["reason"], "no_grid_path_within_constraints")

    def test_negotiated_multi_net_result_is_deterministic_and_avoids_shared_clearance(self):
        input_data = request(
            17, 17,
            nets=[
                net("H", (1, 8), (15, 8)),
                net("V", (8, 1), (8, 15)),
            ], layers=("F.Cu",),
        )
        first = route_board(input_data)
        second = route_board(input_data)
        self.assertEqual(first, second)
        self.assertEqual(first["summary"]["routed_nets"], 2)
        self.assertEqual(first["summary"]["congestion_cells"], 0)
        self.assertTrue(all(row["status"] == "routed" for row in first["routes"]))

    def test_detects_and_negotiates_diagonal_crossings_between_grid_cells(self):
        result = route_board(request(
            9, 9,
            nets=[net("A", (1, 1), (7, 7)), net("B", (1, 7), (7, 1))],
            layers=("F.Cu",),
        ))

        self.assertEqual(result["summary"]["routed_nets"], 2)
        self.assertEqual(result["summary"]["congested_nets"], 0)
        self.assertEqual(result["summary"]["congestion_cells"], 0)
        self.assertGreater(result["summary"]["negotiation_iterations"], 1,
                           "the crossing should trigger a negotiated reroute")
        self.assertTrue(all(row["status"] == "routed" for row in result["routes"]))

    def test_routes_layer_constrained_net_before_flexible_crossing_net(self):
        result = route_board(request(
            9, 9,
            nets=[
                net("A-flex", (4, 1), (4, 7), allowed_layers=("F.Cu", "B.Cu"), max_vias=2),
                net("Z-single-layer", (1, 4), (7, 4), allowed_layers=("F.Cu",), max_vias=0),
            ],
            layers=("F.Cu", "B.Cu"), negotiation_iterations=1,
        ))

        constrained = route_by_id(result, "Z-single-layer")
        flexible = route_by_id(result, "A-flex")
        self.assertEqual(result["summary"]["routed_nets"], 2)
        self.assertEqual(result["summary"]["congested_nets"], 0)
        self.assertEqual(constrained["cost"]["via_count"], 0)
        self.assertTrue(all(point["layer"] == "F.Cu" for point in constrained["path"]))
        self.assertEqual(flexible["status"], "routed")

    def test_rejects_missing_dimensions_rules_and_unknown_layers(self):
        payload = request(nets=[net("N1", (1, 1), (5, 5))], layers=("F.Cu",))
        del payload["board"]["grid_pitch_mm"]
        with self.assertRaisesRegex(RoutingError, "grid_pitch_invalid"):
            route_board(payload)

        payload = request(nets=[net("N1", (1, 1), (5, 5), allowed_layers=("Inner1.Cu",))], layers=("F.Cu",))
        with self.assertRaisesRegex(RoutingError, "net_layers_invalid"):
            route_board(payload)

    def test_reports_search_budget_exhaustion_separately_from_hard_unroutable(self):
        wall = {"id": "wall", "min_x": 6, "min_y": 0, "max_x": 6,
                "max_y": 8, "layers": ["F.Cu"]}
        result = route_board(request(
            13, 9, nets=[net("N1", (1, 4), (11, 4))], obstacles=[wall], layers=("F.Cu",),
            max_expansions_per_net=100,
        ))
        route = route_by_id(result, "N1")
        self.assertEqual(route["status"], "unrouted")
        self.assertEqual(route["reason"], "search_limit_exceeded")


if __name__ == "__main__":
    unittest.main()
