"""One integrated design flow and hard input boundary checks."""
import copy
from decimal import Decimal
from itertools import permutations
import json
from pathlib import Path
import unittest

from pcb_agent.core.autodesign import (
    AutodesignError, _branch_obstacles, _compress_track_operations, _route_layout, run_autodesign,
)
from unittest.mock import patch


def problem():
    return json.loads((Path(__file__).resolve().parents[1] / "examples" / "autodesign.synthetic.json").read_text())


def routing_order_problem():
    pads = {
        "A1": {"x": 0, "y": 0}, "A2": {"x": 2, "y": 0},
        "B1": {"x": 0, "y": 0}, "B2": {"x": 1, "y": 0},
        "C1": {"x": 0, "y": 0}, "C2": {"x": 3, "y": 0},
    }
    nets = [
        {"id": "a", "pad_ids": ["A1", "A2"], "allowed_layers": ["F.Cu", "B.Cu"], "max_vias": 0},
        {"id": "b", "pad_ids": ["B1", "B2"], "allowed_layers": ["F.Cu"], "max_vias": 1},
        {"id": "c", "pad_ids": ["C1", "C2"], "allowed_layers": ["F.Cu", "B.Cu"], "max_vias": 1},
    ]
    return pads, nets, {"obstacles": []}


class AutodesignTests(unittest.TestCase):
    def test_routing_order_selection_ranks_only_verified_candidates(self):
        pads, nets, request = routing_order_problem()

        scenarios = (
            # Vias are the first objective, even when a candidate with more
            # vias has a much shorter estimated route.
            ({"stable_net_id": (1, "10"), "constraint_first": (1, "5"),
              "longest_first": (0, "20")}, "longest_first"),
            # For equal via counts, choose the shortest estimate.
            ({"stable_net_id": (1, "10"), "constraint_first": (1, "5"),
              "longest_first": (2, "1")}, "constraint_first"),
            ({"stable_net_id": (1, "5.0000000000000000001"),
              "constraint_first": (1, "5.0000000000000000000"),
              "longest_first": (2, "1")}, "constraint_first"),
            # Equal quality keeps the deterministic original attempt order.
            ({"stable_net_id": (1, "5"), "constraint_first": (1, "5"),
              "longest_first": (2, "1")}, "stable_net_id"),
        )

        for scores, expected_order in scenarios:
            with self.subTest(scores=scores):
                def fake_route(_pads, _nets, _request, _pad_obstacles, routing_order):
                    vias, length = scores[routing_order]
                    return {
                        "eligible": True,
                        "independent_verification": {"status": "pass"},
                        "summary": {"routed_nets": 3, "via_count": vias,
                                    "length_mm_estimate": length},
                    }

                with patch("pcb_agent.core.autodesign._route_layout_two_terminal",
                           side_effect=fake_route):
                    result = _route_layout(pads, nets, request, {})

                self.assertEqual(result["selected_routing_order"], expected_order)
                selected_trials = [trial for trial in result["routing_order_trials"]
                                   if trial["selected"]]
                self.assertEqual([trial["order"] for trial in selected_trials], [expected_order])
                self.assertTrue(all(trial["status"] == "pass" and trial["eligible"]
                                    for trial in selected_trials))

    def test_routing_order_selection_rejects_better_unverified_candidates(self):
        pads, nets, request = routing_order_problem()
        candidates = {
            "stable_net_id": (False, "pass", 0, "0"),
            "constraint_first": (True, "partial", 0, "1"),
            "longest_first": (True, "pass", 1, "20"),
        }

        def fake_route(_pads, _nets, _request, _pad_obstacles, routing_order):
            eligible, status, vias, length = candidates[routing_order]
            return {
                "eligible": eligible,
                "independent_verification": {"status": status},
                "summary": {"routed_nets": 3, "via_count": vias,
                            "length_mm_estimate": length},
            }

        with patch("pcb_agent.core.autodesign._route_layout_two_terminal",
                   side_effect=fake_route):
            result = _route_layout(pads, nets, request, {})

        self.assertEqual(result["selected_routing_order"], "longest_first")

    def test_routing_strategies_pass_deterministic_net_orders_to_helper(self):
        pads, nets, request = routing_order_problem()
        expected = [
            ("stable_net_id", ["a", "b", "c"]),
            ("constraint_first", ["b", "a", "c"]),
            ("longest_first", ["c", "a", "b"]),
        ]

        for input_nets in permutations(nets):
            with self.subTest(net_ids=[net["id"] for net in input_nets]):
                observed = []

                def fake_route(_pads, ordered_nets, _request, _pad_obstacles, routing_order):
                    observed.append((routing_order, [net["id"] for net in ordered_nets]))
                    return {
                        "eligible": True,
                        "independent_verification": {"status": "pass"},
                        "summary": {"routed_nets": 3, "via_count": 0,
                                    "length_mm_estimate": "1"},
                    }

                with patch("pcb_agent.core.autodesign._route_layout_two_terminal",
                           side_effect=fake_route):
                    _route_layout(pads, list(input_nets), request, {})

                self.assertEqual(observed, expected)

    def test_duplicate_routing_orders_call_helper_once(self):
        pads, nets, request = routing_order_problem()
        candidate = {
            "eligible": True,
            "independent_verification": {"status": "pass"},
            "summary": {"routed_nets": 1, "via_count": 0,
                        "length_mm_estimate": "2"},
        }

        with patch("pcb_agent.core.autodesign._route_layout_two_terminal",
                   return_value=candidate) as route_helper:
            _route_layout(pads, nets[:1], request, {})

        route_helper.assert_called_once()

    def test_routing_order_failure_keeps_stable_baseline_unselected(self):
        pads, nets, request = routing_order_problem()
        scores = {"stable_net_id": (2, "30"), "constraint_first": (1, "10"),
                  "longest_first": (0, "0")}

        def failed_route(_pads, _nets, _request, _pad_obstacles, routing_order):
            vias, length = scores[routing_order]
            return {
                "eligible": False,
                "independent_verification": {
                    "status": "partial",
                    "diagnostics": [{"code": f"{routing_order}_failure"}],
                },
                "summary": {"routed_nets": 1, "via_count": vias,
                            "length_mm_estimate": length},
            }

        with patch("pcb_agent.core.autodesign._route_layout_two_terminal",
                   side_effect=failed_route):
            result = _route_layout(pads, list(reversed(nets)), request, {})

        self.assertIsNone(result["selected_routing_order"])
        self.assertEqual(result["routing_selection_status"],
                         "no_independently_verified_candidate")
        self.assertFalse(any(trial["selected"] for trial in result["routing_order_trials"]))
        self.assertEqual(result["routing_order"], "stable_net_id")
        self.assertEqual(result["net_ids"], ["a", "b", "c"])
        self.assertEqual(result["independent_verification"]["diagnostics"],
                         [{"code": "stable_net_id_failure"}])

    def test_track_operations_compress_only_contiguous_forward_collinear_segments(self):
        first = {"type": "track.create", "net_id": "N1", "layer": "F.Cu",
                 "width_mm": "0.2", "start_mm": {"x": "0", "y": "0"},
                 "end_mm": {"x": "1", "y": "1"}}
        second = {**first, "start_mm": {"x": "1", "y": "1"},
                  "end_mm": {"x": "2", "y": "2"}}

        self.assertEqual(_compress_track_operations([first, second]), [
            {**first, "end_mm": {"x": "2", "y": "2"}},
        ])

        cannot_merge = [
            {**second, "start_mm": {"x": "1", "y": "0"}},  # gap
            {**second, "end_mm": {"x": "2", "y": "3"}},  # bend
            {**second, "end_mm": {"x": "0", "y": "0"}},  # reversal
            {**second, "net_id": "N2"},
            {**second, "layer": "B.Cu"},
            {**second, "width_mm": "0.3"},
        ]
        for next_segment in cannot_merge:
            with self.subTest(next_segment=next_segment):
                self.assertEqual(_compress_track_operations([first, next_segment]), [first, next_segment])

        via = {"type": "via.candidate", "net_id": "N1", "center_mm": {"x": "1", "y": "1"}}
        self.assertEqual(_compress_track_operations([first, via, second]), [first, via, second])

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
        path_step_count = sum(len(route["path"]) - 1 for route in selected["routing"]["routes"])
        track_operations = [row for row in selected["operations"] if row["type"] == "track.create"]
        self.assertLess(len(track_operations), path_step_count)
        routed_net_ids = {route["net_id"] for route in selected["routing"]["routes"]}
        self.assertTrue(all(row["net_id"] in routed_net_ids for row in track_operations))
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


    def test_branch_obstacles_compact_long_paths_and_bound_ids(self):
        path = [{"x": index, "y": 0, "layer": "F.Cu"} for index in range(30_001)]

        obstacles = _branch_obstacles(
            {"path": path}, "n" * 128, "autodesign-branch-123")

        self.assertEqual(len(obstacles), 1)
        self.assertEqual(obstacles[0][1]["min_x"], 0)
        self.assertEqual(obstacles[0][1]["max_x"], 30_000)
        self.assertLessEqual(len(obstacles[0][1]["id"]), 128)
        self.assertNotIn("n" * 64, obstacles[0][1]["id"])

    def test_long_net_id_does_not_leak_into_obstacle_ids_for_following_net(self):
        source = problem()
        long_id = "n" * 120
        for pad in source["pads"][:3]:
            pad["net_id"] = long_id
        source["pads"].append({"id": "R1.2", "reference": "R1", "kind": "smd",
                               "shape": "circle", "x": "1", "y": "0",
                               "diameter_mm": "0.4", "layer": "F.Cu", "net_id": "bias"})
        source["nets"] = [
            {"id": long_id, "pad_ids": ["J1.1", "U1.1", "U1.2"],
             "allowed_layers": ["F.Cu", "B.Cu"], "max_vias": 2},
            {"id": "bias", "pad_ids": ["R1.1", "R1.2"],
             "allowed_layers": ["F.Cu", "B.Cu"], "max_vias": 2},
        ]

        result = run_autodesign(source)

        self.assertGreater(result["eligible_candidate_count"], 0)
        self.assertTrue(all(candidate["routing"]["independent_verification"]["status"] == "pass"
                            for candidate in result["candidates"] if candidate["eligible"]))

    def test_three_terminal_net_obeys_via_budget_across_branches(self):
        source = problem()
        source["routing"]["layers"] = ["F.Cu", "In1.Cu", "B.Cu"]
        source["pads"][0]["layer"] = "B.Cu"
        source["pads"][1]["layer"] = "In1.Cu"
        source["pads"][2]["net_id"] = None
        source["pads"][3]["net_id"] = "signal"
        source["nets"] = [{"id": "signal", "pad_ids": ["R1.1", "J1.1", "U1.1"],
                           "allowed_layers": ["F.Cu", "In1.Cu", "B.Cu"], "max_vias": 1}]

        result = run_autodesign(source)

        self.assertEqual(result["eligible_candidate_count"], 0)
        self.assertTrue(result["candidates"])
        for candidate in result["candidates"]:
            routing = candidate["routing"]
            self.assertFalse(candidate["eligible"])
            self.assertLessEqual(routing["summary"]["via_count"], 1)
            self.assertNotEqual(routing["independent_verification"]["status"], "pass")


if __name__ == "__main__":
    unittest.main()
