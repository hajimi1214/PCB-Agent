"""One integrated design flow and hard input boundary checks."""
import copy
from decimal import Decimal
from fractions import Fraction
from itertools import permutations
import json
from pathlib import Path
import unittest

from pcb_agent.core.autodesign import (
    AutodesignError, _branch_obstacles, _compress_track_operations, _minimum_spanning_branches,
    _differential_pair_route_orders, _prepare, _rectangle, _tht_attach_cell, _transformed_pads,
    _verify_pad_contacts,
    _route_layout, _route_layout_terminal_trees, _route_terminal_tree_attempt,
    _preview_geometry, _terminal_tree_route_orders, run_autodesign,
)
from unittest.mock import patch
from pcb_agent.core.routing import RoutingError, route_board, route_differential_pair
from pcb_agent.core.route_verifier import verify_route_candidate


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


def multiterminal_route_inputs():
    layers = ["F.Cu", "B.Cu"]
    pads = {identifier: dict(x=coord, y=7, layer=layer, net_id="T")
            for identifier, coord, layer in (
                ("A", 3, "F.Cu"), ("B", 9, "F.Cu"), ("C", 19, "B.Cu"))}
    nets = [dict(id="T", pad_ids=["A", "B", "C"], allowed_layers=layers, max_vias=2)]
    request = dict(
        board=dict(width_cells=24, height_cells=16, layers=layers, grid_pitch_mm="1"),
        rules=dict(trace_width_mm="0.2", clearance_mm="0.1", via_diameter_mm="0.6",
                   via_clearance_mm="0.1", via_cost=10, bend_cost=1),
        obstacles=[dict(id="wall", min_x=6, max_x=6, min_y=2, max_y=12, layers=["F.Cu"])],
    )
    return pads, nets, request, {}


def tree_candidate(eligible, status, via_count, length, diagnostics=None):
    return {"eligible": eligible,
            "independent_verification": {"status": status,
                                         "diagnostics": copy.deepcopy(diagnostics or [])},
            "pad_obstacle_verification": [], "terminal_tree_verification": [],
            "summary": {"routed_branches": 2 if status == "pass" else 1,
                        "via_count": via_count, "length_mm_estimate": length}}


def differential_pair_route_inputs():
    pads = {
        "P1": {"x": 2, "y": 4, "layer": "F.Cu", "net_id": "positive"},
        "P2": {"x": 22, "y": 4, "layer": "F.Cu", "net_id": "positive"},
        "N1": {"x": 2, "y": 6, "layer": "F.Cu", "net_id": "negative"},
        "N2": {"x": 22, "y": 6, "layer": "F.Cu", "net_id": "negative"},
        "S1": {"x": 2, "y": 15, "layer": "F.Cu", "net_id": "single"},
        "S2": {"x": 22, "y": 15, "layer": "F.Cu", "net_id": "single"},
    }
    nets = [
        {"id": "positive", "pad_ids": ["P1", "P2"], "allowed_layers": ["F.Cu"], "max_vias": 0},
        {"id": "negative", "pad_ids": ["N1", "N2"], "allowed_layers": ["F.Cu"], "max_vias": 0},
        {"id": "single", "pad_ids": ["S1", "S2"], "allowed_layers": ["F.Cu"], "max_vias": 0},
    ]
    request = {
        "board": {"width_cells": 26, "height_cells": 20,
                  "grid_pitch_mm": "1", "layers": ["F.Cu"]},
        "rules": {"trace_width_mm": "0.2", "clearance_mm": "0.1",
                  "via_diameter_mm": "0.6", "via_clearance_mm": "0.1",
                  "via_cost": 10, "bend_cost": 1},
        "obstacles": [],
        "differential_pairs": [{
            "pair_id": "pair-1", "positive_net_id": "positive",
            "negative_net_id": "negative", "pair_spacing_mm": "2",
            "pair_spacing_tolerance_mm": "0",
        }],
    }
    return pads, nets, request


class AutodesignTests(unittest.TestCase):
    def test_minimum_trace_width_is_applied_to_routes_and_track_operations(self):
        source = problem()
        source["routing"]["rules"]["minimum_trace_width_mm"] = "0.30"
        source["nets"][0]["trace_width_mm"] = "0.20"
        source["nets"][1].update(trace_width_mm="0.40", minimum_trace_width_mm="0.45")

        _, _, nets, _, _, request = _prepare(source)
        by_id = {row["id"]: row for row in nets}

        self.assertEqual(request["rules"]["trace_width_mm"], "0.30")
        self.assertEqual(by_id["signal"]["trace_width_requested_mm"], "0.20")
        self.assertEqual(by_id["signal"]["trace_width_mm"], "0.30")
        self.assertEqual(by_id["signal"]["trace_width_selection"], "minimum_rule")
        self.assertEqual(by_id["bias"]["minimum_trace_width_mm"], "0.45")
        self.assertEqual(by_id["bias"]["trace_width_mm"], "0.45")

        selected = run_autodesign(source)["selected"]
        self.assertIsNotNone(selected)
        route_widths = {route["net_id"]: route["trace_width_mm"]
                        for route in selected["routing"]["routes"]}
        self.assertEqual(route_widths, {"signal": "0.30", "bias": "0.45"})
        track_operations = [operation for operation in selected["operations"]
                            if operation["type"] == "track.create"]
        self.assertTrue(track_operations)
        self.assertEqual({operation["width_mm"] for operation in track_operations},
                         {"0.30", "0.45"})
        self.assertTrue(all(operation["width_mm"] == route_widths[operation["net_id"]]
                            for operation in track_operations))

    def test_net_rule_clearances_respect_board_edge_and_via_drill_fallback(self):
        source = problem()
        source["routing"]["rules"].update(
            edge_clearance_mm="0.75", clearance_mm="0.10", via_clearance_mm="0.20",
            via_drill_mm="0.10",
        )
        source["nets"][0].update(clearance_mm="0.10", via_clearance_mm="0.20",
                                 via_diameter_mm="0.40", via_drill_mm="0.10")
        source["nets"][1].update(via_diameter_mm="0.30")

        _, _, nets, _, _, request = _prepare(source)

        self.assertEqual(request["rules"]["clearance_mm"], "0.75")
        self.assertEqual(request["rules"]["via_clearance_mm"], "0.75")
        self.assertEqual(nets[0]["clearance_mm"], "0.75")
        self.assertEqual(nets[0]["via_clearance_mm"], "0.75")
        self.assertEqual(nets[1]["via_diameter_mm"], "0.30")

        source["routing"]["rules"]["via_drill_mm"] = "0.35"
        with self.assertRaisesRegex(AutodesignError, "autodesign_via_drill_invalid"):
            _prepare(source)

    def test_differential_pair_spacing_uses_both_net_specific_widths_and_clearances(self):
        source = problem()
        source["nets"][0].update(trace_width_mm="0.4", clearance_mm="0.2")
        source["nets"][1].update(trace_width_mm="0.2", clearance_mm="0.1")
        source["routing"]["differential_pairs"] = [{
            "pair_id": "pair-signal-bias", "positive_net_id": "signal", "negative_net_id": "bias",
            "pair_spacing_mm": "0.8", "pair_spacing_tolerance_mm": "0.1",
        }]

        with self.assertRaisesRegex(AutodesignError, "autodesign_differential_pair_rules_unsupported"):
            _prepare(source)

    def test_differential_pair_order_heuristics_are_bounded_deterministic_and_distinct(self):
        pads, nets, pairs = {}, [], []
        definitions = (("pair-a-long", 10, ["F.Cu", "B.Cu"]),
                       ("pair-b-narrow", 2, ["F.Cu"]),
                       ("pair-c-mid", 6, ["F.Cu", "B.Cu"]))
        for pair_index, (pair_id, distance, layers) in enumerate(definitions):
            positive_id, negative_id = f"{pair_id}-p", f"{pair_id}-n"
            pads[f"{pair_id}-p1"] = {"x": 0, "y": pair_index * 3, "layers": layers}
            pads[f"{pair_id}-p2"] = {"x": distance, "y": pair_index * 3, "layers": layers}
            pads[f"{pair_id}-n1"] = {"x": 0, "y": pair_index * 3 + 1, "layers": layers}
            pads[f"{pair_id}-n2"] = {"x": distance, "y": pair_index * 3 + 1, "layers": layers}
            nets.extend([
                {"id": positive_id, "pad_ids": [f"{pair_id}-p1", f"{pair_id}-p2"],
                 "allowed_layers": layers, "max_vias": 0},
                {"id": negative_id, "pad_ids": [f"{pair_id}-n1", f"{pair_id}-n2"],
                 "allowed_layers": layers, "max_vias": 0},
            ])
            pairs.append({"pair_id": pair_id, "positive_net_id": positive_id,
                          "negative_net_id": negative_id})

        first = _differential_pair_route_orders(pads, nets, pairs)
        second = _differential_pair_route_orders(pads, nets, pairs)
        self.assertEqual([(name, tuple(pair["pair_id"] for pair in rows)) for name, rows in first],
                         [("stable_pair_id", ("pair-a-long", "pair-b-narrow", "pair-c-mid")),
                          ("constraint_first", ("pair-b-narrow", "pair-a-long", "pair-c-mid")),
                          ("longest_first", ("pair-a-long", "pair-c-mid", "pair-b-narrow"))])
        self.assertEqual(first, second)
        many_pairs = [*pairs, *[
            {"pair_id": f"pair-extra-{index}",
             "positive_net_id": "pair-a-long-p", "negative_net_id": "pair-a-long-n"}
            for index in range(6)
        ]]
        bounded_orders = _differential_pair_route_orders(pads, nets, many_pairs)
        self.assertLessEqual(len(bounded_orders), 2)
        self.assertNotIn("longest_first", [name for name, _ in bounded_orders])

    def test_failed_pair_does_not_skip_other_pairs_or_unpaired_nets(self):
        pads, nets, request = differential_pair_route_inputs()
        pads.update({
            "P3": {"x": 2, "y": 10, "layer": "F.Cu", "net_id": "positive-2"},
            "P4": {"x": 24, "y": 10, "layer": "F.Cu", "net_id": "positive-2"},
            "N3": {"x": 2, "y": 12, "layer": "F.Cu", "net_id": "negative-2"},
            "N4": {"x": 24, "y": 12, "layer": "F.Cu", "net_id": "negative-2"},
        })
        nets.extend([
            {"id": "positive-2", "pad_ids": ["P3", "P4"],
             "allowed_layers": ["F.Cu"], "max_vias": 0},
            {"id": "negative-2", "pad_ids": ["N3", "N4"],
             "allowed_layers": ["F.Cu"], "max_vias": 0},
        ])
        request["differential_pairs"].append({
            "pair_id": "pair-2", "positive_net_id": "positive-2",
            "negative_net_id": "negative-2", "pair_spacing_mm": "2",
            "pair_spacing_tolerance_mm": "0",
        })
        calls = []
        failed_first_pair = False

        def fail_first_pair(payload, **kwargs):
            nonlocal failed_first_pair
            calls.append(kwargs["pair_id"])
            if kwargs["pair_id"] == "pair-1" and not failed_first_pair:
                failed_first_pair = True
                raise RoutingError("differential_pair_endpoint_spacing_mismatch")
            return route_differential_pair(payload, **kwargs)

        with patch("pcb_agent.core.autodesign.route_differential_pair", side_effect=fail_first_pair):
            result = _route_layout(pads, nets, request, {})

        self.assertEqual(calls, ["pair-1", "pair-2", "pair-2", "pair-1"])
        self.assertTrue(result["eligible"])
        checks = {row["pair_id"]: row["status"] for row in result["differential_pair_verification"]}
        self.assertEqual(checks, {"pair-1": "pass", "pair-2": "pass"})
        route_status = {row["net_id"]: row["status"] for row in result["routes"]}
        self.assertEqual(route_status["positive-2"], "routed")
        self.assertEqual(route_status["negative-2"], "routed")
        self.assertEqual(route_status["single"], "routed")
        order_trials = result["differential_pair_routing_order_trials"]
        self.assertEqual([row["order"] for row in order_trials],
                         ["stable_pair_id", "constraint_first"])
        self.assertEqual(order_trials[0]["pair_ids"], ["pair-1", "pair-2"])
        self.assertEqual(order_trials[1]["pair_ids"], ["pair-2", "pair-1"])
        first_checks = {row["pair_id"]: row["status"]
                        for row in order_trials[0]["differential_pair_verification"]}
        self.assertEqual(first_checks, {"pair-1": "fail", "pair-2": "pass"})
        self.assertEqual(result["selected_differential_pair_routing_order"], "constraint_first")
        self.assertEqual([row["selected"] for row in order_trials], [False, True])

    def test_pair_obstacle_limit_rejection_keeps_attempt_and_other_order(self):
        pads, nets, request = differential_pair_route_inputs()
        pads.update({
            "P3": {"x": 2, "y": 10, "layer": "F.Cu", "net_id": "positive-2"},
            "P4": {"x": 24, "y": 10, "layer": "F.Cu", "net_id": "positive-2"},
            "N3": {"x": 2, "y": 12, "layer": "F.Cu", "net_id": "negative-2"},
            "N4": {"x": 24, "y": 12, "layer": "F.Cu", "net_id": "negative-2"},
        })
        nets.extend([
            {"id": "positive-2", "pad_ids": ["P3", "P4"],
             "allowed_layers": ["F.Cu"], "max_vias": 0},
            {"id": "negative-2", "pad_ids": ["N3", "N4"],
             "allowed_layers": ["F.Cu"], "max_vias": 0},
        ])
        request["differential_pairs"].append({
            "pair_id": "pair-2", "positive_net_id": "positive-2",
            "negative_net_id": "negative-2", "pair_spacing_mm": "2",
            "pair_spacing_tolerance_mm": "0",
        })
        with patch("pcb_agent.core.autodesign.MAX_OBSTACLES", 1):
            result = _route_layout(pads, nets, request, {})

        self.assertFalse(result["eligible"])
        attempts = result["differential_pair_routing_order_trials"]
        self.assertEqual(len(attempts), 2)
        self.assertTrue(all(row["eligible"] is False for row in attempts))
        failed_pair_ids = [{
            row["pair_id"] for row in trial["differential_pair_verification"]
            if any(item.get("code") == "differential_pair_obstacle_limit_exceeded"
                   for item in row["diagnostics"])
        } for trial in attempts]
        self.assertEqual(failed_pair_ids, [{"pair-2"}, {"pair-1"}])

    def test_candidate_specific_differential_endpoint_failure_is_ineligible_not_fatal(self):
        pads, nets, request = differential_pair_route_inputs()
        with patch("pcb_agent.core.autodesign.route_differential_pair",
                   side_effect=RoutingError("differential_pair_endpoint_spacing_mismatch")):
            result = _route_layout(pads, nets, request, {})

        self.assertFalse(result["eligible"])
        self.assertEqual([row["status"] for row in result["routes"]],
                         ["unrouted", "unrouted", "routed"])
        self.assertEqual(result["differential_pair_verification"][0]
                         ["software_grid_estimate"]["status"], "not_routed")
        self.assertEqual(result["routes"][2]["net_id"], "single")
        diagnostic = next(row for row in result["independent_verification"]["diagnostics"]
                          if row.get("code") == "differential_pair_spacing_violation")
        self.assertEqual(diagnostic["pair_id"], "pair-1")

    def test_differential_pair_routes_jointly_with_unpaired_net(self):
        pads, nets, request = differential_pair_route_inputs()

        with patch("pcb_agent.core.autodesign.route_differential_pair",
                   wraps=route_differential_pair) as pair_router:
            result = _route_layout(pads, nets, request, {})

        self.assertEqual(pair_router.call_count, 1)
        self.assertTrue(result["eligible"])
        self.assertEqual(result["independent_verification"]["status"], "pass")
        self.assertEqual(result["differential_pair_verification"][0]["status"], "pass")
        pair_estimate = result["differential_pair_verification"][0]["software_grid_estimate"]
        self.assertEqual(pair_estimate["status"], "observed")
        self.assertEqual(pair_estimate["scope"], "software_grid_estimate_only")
        self.assertEqual(pair_estimate["length_skew_mm_estimate"], "0")
        self.assertEqual(pair_estimate["via_count_per_leg"], 0)
        self.assertEqual(pair_estimate["bend_count_per_leg"],
                         result["routes"][0]["cost"]["bend_count"])
        routes = {row["net_id"]: row for row in result["routes"]}
        self.assertEqual(set(routes), {"positive", "negative", "single"})
        self.assertTrue(all(row["status"] == "routed" for row in routes.values()))
        positive, negative = routes["positive"]["path"], routes["negative"]["path"]
        self.assertEqual(len(positive), len(negative))
        self.assertTrue(all((left["x"] - right["x"]) ** 2 +
                            (left["y"] - right["y"]) ** 2 == 4
                            for left, right in zip(positive, negative)))

    def test_prepare_rejects_invalid_differential_pair_contracts(self):
        incomplete = problem()
        incomplete["routing"]["differential_pairs"] = [{
            "pair_id": "pair-1", "positive_net_id": "signal", "negative_net_id": "bias",
            "pair_spacing_mm": "2",
        }]
        with self.assertRaisesRegex(AutodesignError, "autodesign_differential_pair_spec_invalid"):
            _prepare(incomplete)

        rules = problem()
        rules["routing"]["differential_pairs"] = [{
            "pair_id": "pair-1", "positive_net_id": "signal", "negative_net_id": "bias",
            "pair_spacing_mm": "0.5", "pair_spacing_tolerance_mm": "0",
        }]
        with self.assertRaisesRegex(AutodesignError, "autodesign_differential_pair_rules_unsupported"):
            _prepare(rules)

        topology = problem()
        topology["pads"].append({
            "id": "R1.2", "reference": "R1", "kind": "smd", "shape": "circle",
            "x": "1", "y": "0", "diameter_mm": "0.4", "layer": "F.Cu",
            "net_id": "signal",
        })
        topology["nets"][0]["pad_ids"].append("R1.2")
        topology["routing"]["differential_pairs"] = [{
            "pair_id": "pair-1", "positive_net_id": "signal", "negative_net_id": "bias",
            "pair_spacing_mm": "2", "pair_spacing_tolerance_mm": "0",
        }]
        with self.assertRaisesRegex(AutodesignError,
                                    "autodesign_differential_pair_topology_unsupported"):
            _prepare(topology)

    def test_prepare_preserves_matching_per_net_repair_weights(self):
        source = problem()
        source["placement"]["nets"] = [
            {"name": "signal", "components": ["J1", "U1"], "weight": "4"},
            {"name": "bias", "components": ["R1", "U1"], "weight": "2"},
        ]

        placement, *_ = _prepare(source)

        weights = {row["name"]: row["weight"] for row in placement["nets"]}
        self.assertEqual(weights, {"signal": "4", "bias": "2"})

    def test_prepare_rejects_per_net_weight_with_mismatched_membership(self):
        source = problem()
        source["placement"]["nets"] = [
            {"name": "signal", "components": ["J1", "R1"], "weight": "4"},
        ]

        with self.assertRaises(AutodesignError) as caught:
            _prepare(source)

        self.assertEqual(str(caught.exception),
                         "autodesign_placement_net_weight_membership_mismatch")

    def test_preview_geometry_is_bounded_and_kept_only_on_selected_candidate(self):
        obstacles = [dict(id=f"keepout:{index}", min_x=1, min_y=1, max_x=2, max_y=2,
                          layers=["F.Cu"], preview_kind="cutout")
                     for index in range(1030)]
        preview = _preview_geometry(
            {"board": {"x": "0", "y": "0", "width": "10", "height": "8"}},
            {"obstacles": obstacles}, (Decimal("0"), Decimal("0")), Decimal("0.5"),
        )

        self.assertEqual(preview["board_bounds_mm"], {
            "min_x": "0", "min_y": "0", "max_x": "10", "max_y": "8",
        })
        self.assertEqual(len(preview["obstacles"]), 1024)
        self.assertTrue(preview["obstacles_truncated"])
        self.assertEqual(preview["obstacles"][0]["kind"], "cutout")
        self.assertEqual(preview["obstacles"][0]["bounds_mm"], {
            "min_x": "0.5", "min_y": "0.5", "max_x": "1.5", "max_y": "1.5",
        })
        result = run_autodesign(problem())
        self.assertIn("preview_geometry", result["selected"])
        self.assertTrue(all("preview_geometry" not in row for row in result["candidates"]))

    def test_plated_tht_pad_routes_on_explicit_inner_layer_without_added_vias(self):
        source = problem()
        components = {row["reference"]: copy.deepcopy(row)
                      for row in source["placement"]["components"]}
        source["placement"]["components"] = []
        for reference in ("J1", "U1"):
            component = components[reference]
            component.update(width="1", height="1")
            source["placement"]["components"].append(component)
        source["pads"] = [copy.deepcopy(row) for row in source["pads"]
                             if row["id"] in {"J1.1", "U1.1"}]
        source["routing"]["grid_pitch_mm"] = "0.1"
        source["routing"]["rules"]["trace_width_mm"] = "0.1"
        source["routing"]["rules"]["clearance_mm"] = "0.1"
        source["routing"]["rules"]["edge_clearance_mm"] = "0.1"
        for pad in source["pads"]:
            pad.pop("layer")
            pad.update(x="0", y="0")
            pad.update({
                "kind": "tht", "layers": ["F.Cu", "B.Cu"],
                "plated": True, "hole_diameter_mm": "0.2",
                "hole_offset_x_mm": "0", "hole_offset_y_mm": "0",
                "diameter_mm": "0.8",
            })
        source["nets"] = [{"id": "signal", "pad_ids": ["J1.1", "U1.1"],
                              "allowed_layers": ["B.Cu"], "max_vias": 0}]

        with patch("pcb_agent.core.autodesign._tht_attach_cell",
                   wraps=_tht_attach_cell) as attach_picker:
            result = run_autodesign(source)

        self.assertIsNotNone(result["selected"])
        self.assertTrue(result["selected"]["eligible"])
        self.assertEqual(result["selected"]["routing"]["summary"]["via_count"], 0)
        selected = result["selected"]
        self.assertIn("board_bounds_mm", selected["preview_geometry"])
        self.assertEqual(attach_picker.call_count, len(source["pads"]) * len(result["candidates"]))
        self.assertEqual(selected["routing"]["pad_contact_verification"]["status"], "pass")
        pads = {pad["id"]: pad for pad in selected["pads"]}
        nets = {net["id"]: net for net in source["nets"]}
        for route in selected["routing"]["routes"]:
            self.assertTrue(all(point["layer"] == "B.Cu" for point in route["path"]))
            terminal_ids = nets[route["net_id"]]["pad_ids"]
            for identity, endpoint in ((terminal_ids[0], route["path"][0]),
                                       (terminal_ids[1], route["path"][-1])):
                pad = pads[identity]
                delta_x = Fraction(endpoint["x"]) * Fraction("0.1") - Fraction(pad["x_mm"])
                delta_y = Fraction(endpoint["y"]) * Fraction("0.1") - Fraction(pad["y_mm"])
                distance_squared = delta_x * delta_x + delta_y * delta_y
                self.assertGreater(distance_squared, Fraction("0.15") ** 2)
                self.assertLess(distance_squared, Fraction("0.45") ** 2)

        prepared = _prepare(source)
        raw_pads, raw_nets, origin, pitch, request = prepared[1:]
        transformed, _, drill_obstacles = _transformed_pads(
            raw_pads, selected["placement"], origin, pitch, request)
        request["obstacles"] = [*request["obstacles"], *drill_obstacles]
        unsafe_routes = copy.deepcopy(selected["routing"]["routes"])
        first_pad_id = raw_nets[0]["pad_ids"][0]
        first_pad = transformed[first_pad_id]
        unsafe_x = int(Fraction(first_pad["x_mm"]) / Fraction(pitch)) + 2
        unsafe_y = int(Fraction(first_pad["y_mm"]) / Fraction(pitch))
        first_pad.update(x=unsafe_x, y=unsafe_y)
        unsafe_routes[0]["path"][0].update(x=unsafe_x, y=unsafe_y)
        unsafe_check = _verify_pad_contacts(transformed, raw_nets, unsafe_routes, request)
        self.assertEqual(unsafe_check["status"], "fail")
        self.assertIn("autodesign_tht_endpoint_in_drill_clearance",
                      {item["code"] for item in unsafe_check["diagnostics"]})

    def test_tht_requires_complete_plated_stack_and_known_hole(self):
        mutations = (
            ("partial_stack", {"layers": ["F.Cu"], "plated": True, "hole_diameter_mm": "0.2"}),
            ("unplated", {"layers": ["F.Cu", "B.Cu"], "plated": False, "hole_diameter_mm": "0.2"}),
            ("unknown_hole", {"layers": ["F.Cu", "B.Cu"], "plated": True}),
            ("hole_not_smaller_than_pad", {"layers": ["F.Cu", "B.Cu"],
                                              "plated": True, "hole_diameter_mm": "0.4"}),
        )
        for name, facts in mutations:
            with self.subTest(name=name):
                source = problem()
                pad = source["pads"][0]
                pad.pop("layer")
                pad.update({"kind": "tht", "hole_offset_x_mm": "0",
                            "hole_offset_y_mm": "0", **facts})
                with self.assertRaises(AutodesignError):
                    _prepare(source)

    def test_tht_requires_known_zero_hole_offsets(self):
        for offset_facts in ({}, {"hole_offset_x_mm": "0"},
                             {"hole_offset_x_mm": "0.01", "hole_offset_y_mm": "0"},
                             {"hole_offset_x_mm": "0", "hole_offset_y_mm": "-0.01"}):
            with self.subTest(offset_facts=offset_facts):
                source = problem()
                pad = source["pads"][0]
                pad.pop("layer")
                pad.update(kind="tht", layers=["F.Cu", "B.Cu"], plated=True,
                           hole_diameter_mm="0.2", **offset_facts)
                with self.assertRaises(AutodesignError) as error:
                    _prepare(source)
                self.assertEqual(str(error.exception), "autodesign_tht_hole_offset_invalid")

    def test_tht_without_a_supported_annulus_grid_cell_fails_closed(self):
        source = problem()
        source["routing"]["grid_pitch_mm"] = "0.5"
        for pad in source["pads"]:
            pad.pop("layer")
            pad.update(kind="tht", layers=["F.Cu", "B.Cu"], plated=True,
                       hole_diameter_mm="0.3", hole_offset_x_mm="0",
                       hole_offset_y_mm="0", diameter_mm="0.4")
        result = run_autodesign(source)
        self.assertIsNone(result["selected"])
        self.assertEqual(result["eligible_candidate_count"], 0)
        self.assertTrue(all(candidate["reason"] == "autodesign_tht_attach_cell_unavailable"
                            for candidate in result["candidates"]))

    def test_generated_tht_drill_obstacle_blocks_crossing(self):
        pads = {"P1": {"id": "P1", "reference": "J1", "kind": "tht",
                         "shape": "circle",
                         "x": "0", "y": "0", "diameter_mm": "6",
                         "hole_diameter_mm": "2", "hole_offset_x_mm": "0",
                         "hole_offset_y_mm": "0", "plated": True,
                         "net_id": "P", "_routing_layers": ["F.Cu", "B.Cu"]}}
        placement = {"placements": [{"reference": "J1", "rotation_degrees": 0,
                                       "center": {"x": "5", "y": "5"}}]}
        request = {"board": {"width_cells": 11, "height_cells": 11,
                                "grid_pitch_mm": "1", "layers": ["F.Cu", "B.Cu"]},
                   "rules": {"trace_width_mm": "1", "clearance_mm": "0"}}
        transformed, pad_obstacles, drill_obstacles = _transformed_pads(
            pads, placement, (Decimal(0), Decimal(0)), Decimal(1), request)
        self.assertEqual((transformed["P1"]["x"], transformed["P1"]["y"]), (5, 2))
        self.assertEqual(drill_obstacles[0]["layers"], ["F.Cu", "B.Cu"])
        self.assertEqual(set(pad_obstacles["P1"]["layers"]), {"F.Cu", "B.Cu"})
        request.update(obstacles=drill_obstacles, nets=[{
            "id": "crossing", "start": {"x": 0, "y": 5, "layers": ["F.Cu"]},
            "end": {"x": 10, "y": 5, "layers": ["F.Cu"]},
            "allowed_layers": ["F.Cu"], "max_vias": 0,
        }])
        request["rules"].update(via_diameter_mm="1", via_clearance_mm="0", via_cost=10)
        crossing = route_board(request)["routes"][0]
        self.assertEqual(crossing["status"], "routed")
        self.assertTrue(any(point["y"] != 5 for point in crossing["path"]))
        self.assertFalse(any(3 <= point["x"] <= 7 and 3 <= point["y"] <= 7
                             for point in crossing["path"]))
        crossing_request = {**request, "nets": [{
            "id": "crossing", "start": {"x": 0, "y": 5, "layers": ["F.Cu"]},
            "end": {"x": 10, "y": 5, "layers": ["F.Cu"]},
            "allowed_layers": ["F.Cu"], "max_vias": 0,
        }]}
        forged = {"routes": [{
            "net_id": "crossing", "status": "routed", "vias": [],
            "path": [{"x": x, "y": 5, "layer": "F.Cu"} for x in range(11)],
        }]}
        verification = verify_route_candidate(crossing_request, forged)
        self.assertEqual(verification["status"], "fail")
        self.assertIn("route_obstacle_clearance_violation",
                      {item["code"] for item in verification["diagnostics"]})

    def test_pad_kind_with_invalid_type_returns_stable_autodesign_error(self):
        source = problem()
        source["pads"][0]["kind"] = []

        with self.assertRaises(AutodesignError) as error:
            _prepare(source)

        self.assertEqual(str(error.exception), "autodesign_circular_smd_pad_required")

    def test_obstacle_bounds_round_out_exactly_above_grid_lines(self):
        obstacle = _rectangle(
            "narrow-physical-region",
            (Decimal("4"), Decimal("1"), Decimal("4.000000000000000000000000000001"), Decimal("2")),
            ["F.Cu"], (Decimal("0"), Decimal("0")), Decimal("1"), 10, 6,
        )

        self.assertEqual(obstacle["min_x"], 4)
        self.assertEqual(obstacle["max_x"], 5)
        self.assertEqual((obstacle["min_y"], obstacle["max_y"]), (1, 2))

    def test_legacy_keepout_width_rounds_out_before_grid_indexing(self):
        source = problem()
        source["placement"]["keepouts"] = [{"x": "4", "y": "0",
                                                "width": "1e-60", "height": "24"}]

        _, _, _, _, _, request = _prepare(source)

        obstacle = next(row for row in request["obstacles"] if row["id"] == "keepout:0")
        self.assertEqual((obstacle["min_x"], obstacle["max_x"]), (8, 9))

    def test_keepout_decimal_exponent_is_bounded_before_fraction_conversion(self):
        source = problem()
        source["placement"]["keepouts"] = [{"x": "4", "y": "0",
                                                "width": "1e-1000000", "height": "24"}]

        with self.assertRaises(AutodesignError) as error:
            _prepare(source)

        self.assertEqual(str(error.exception), "autodesign_number_invalid")

    def test_board_grid_extent_does_not_round_up_to_integer_cell_ratio(self):
        source = problem()
        source["placement"]["board"]["width"] = "10.999999999999999999999999999999"

        _, _, _, _, _, request = _prepare(source)

        self.assertEqual(request["board"]["width_cells"], 22)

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

    def test_terminal_tree_orders_are_deterministic_bounded_and_unique(self):
        branches = [
            {"internal_index": index, "logical_net_id": "T", "allowed_layers": layers,
             "start": {"x": 0, "y": 0, "layers": ["F.Cu"]},
             "end": {"x": length, "y": 0, "layers": [end_layer]}}
            for index, length, end_layer, layers in (
                (0, 5, "F.Cu", ["F.Cu", "B.Cu"]),
                (1, 2, "B.Cu", ["F.Cu", "B.Cu"]),
                (2, 10, "F.Cu", ["F.Cu"]))
        ]
        nets = {"T": {"max_vias": 2}}
        expected = [("stable_internal_index", (0, 1, 2)),
                    ("constraint_first", (1, 2, 0)), ("longest_first", (2, 0, 1))]
        self.assertEqual(_terminal_tree_route_orders(branches, nets), expected)
        self.assertEqual(_terminal_tree_route_orders(list(reversed(branches)), nets), expected)
        self.assertEqual(_terminal_tree_route_orders(branches[:1], nets),
                         [("stable_internal_index", (0,))])
        large = [{**branches[index % 3], "internal_index": index} for index in range(9)]
        orders = _terminal_tree_route_orders(large, nets)
        self.assertLessEqual(len(orders), 2)
        self.assertNotIn("longest_first", [name for name, _ in orders])
        self.assertTrue(all(set(indices) == set(range(9)) for _, indices in orders))

    def test_terminal_tree_attempt_rejects_missing_or_duplicate_branches(self):
        branches = [{"internal_index": 0}, {"internal_index": 1}]
        for indices in ((0,), (0, 0), (0, 2)):
            with self.subTest(indices=indices), self.assertRaisesRegex(
                    AutodesignError, "autodesign_branch_order_invalid"):
                _route_terminal_tree_attempt({}, {}, branches, indices, {}, {})

    def test_real_multiterminal_attempts_reset_budget_obstacles_and_cache_orders(self):
        pads, nets, request, pad_obstacles = multiterminal_route_inputs()
        original_orders = _terminal_tree_route_orders
        emitted_orders = []

        def with_duplicate_order(branch_specs, nets_by_id):
            orders = original_orders(branch_specs, nets_by_id)
            emitted_orders.extend(orders)
            return [*orders, ("duplicate_stable", orders[0][1])]

        with patch("pcb_agent.core.autodesign._terminal_tree_route_orders",
                   side_effect=with_duplicate_order), \
                patch("pcb_agent.core.autodesign._route_terminal_tree_attempt",
                      wraps=_route_terminal_tree_attempt) as attempt_router, \
                patch("pcb_agent.core.autodesign.route_board", wraps=route_board) as board_router:
            result = _route_layout_terminal_trees(pads, nets, request, pad_obstacles)

        expected_orders = [tuple(indices) for _, indices in emitted_orders]
        observed_orders = [tuple(call.args[3]) for call in attempt_router.call_args_list]
        self.assertEqual(observed_orders, expected_orders)
        self.assertEqual(attempt_router.call_count, len(set(expected_orders)))
        self.assertEqual(len(result["routing_order_trials"]), len(emitted_orders) + 1)
        self.assertEqual(result["routing_order_trials"][-1]["branch_indices"],
                         result["routing_order_trials"][0]["branch_indices"])
        self.assertEqual(expected_orders, [(0, 1), (1, 0)])
        self.assertEqual(result["selected_routing_order"], "constraint_first")
        self.assertEqual(result["routing_selection_status"], "verified_candidate_selected")
        self.assertEqual(result["branch_indices"], [1, 0])
        self.assertEqual(result["routing_order_trials"][0]["status"], "partial")
        self.assertEqual(result["routing_order_trials"][0]["routed_branches"], 1)
        self.assertEqual(result["routing_order_trials"][0]["via_count"], 2)
        self.assertFalse(result["routing_order_trials"][0]["eligible"])
        self.assertEqual(result["routing_order_trials"][1]["status"], "pass")
        self.assertEqual(result["routing_order_trials"][1]["routed_branches"], 2)
        self.assertEqual(result["routing_order_trials"][1]["via_count"], 1)
        self.assertTrue(result["eligible"])
        self.assertEqual(result["independent_verification"]["status"], "pass")
        self.assertEqual(result["terminal_tree_verification"][0]["status"], "pass")

        branch_specs = attempt_router.call_args_list[0].args[2]
        branches_per_attempt = len(branch_specs)
        self.assertEqual(board_router.call_count, branches_per_attempt * len(expected_orders))
        for attempt_index, attempt_call in enumerate(attempt_router.call_args_list):
            nets_by_id = attempt_call.args[1]
            order_indices = attempt_call.args[3]
            first_route_call = board_router.call_args_list[
                attempt_index * branches_per_attempt]
            first_payload = first_route_call.args[0]
            first_branch = next(row for row in branch_specs
                                if row["internal_index"] == order_indices[0])
            logical_id = first_branch["logical_net_id"]
            self.assertEqual(first_branch["max_vias"], nets_by_id[logical_id]["max_vias"])
            self.assertEqual(first_payload["nets"][0]["max_vias"],
                             nets_by_id[logical_id]["max_vias"])
            self.assertEqual(first_payload["obstacles"], request["obstacles"])

    def test_terminal_tree_selection_ranks_only_eligible_verified_candidates(self):
        pads, nets, request, pad_obstacles = multiterminal_route_inputs()
        scenarios = (
            ({(0, 1): tree_candidate(True, "pass", 2, "0.0001"),
              (1, 0): tree_candidate(True, "pass", 1, "100")}, "constraint_first"),
            ({(0, 1): tree_candidate(True, "pass", 1, "10.0000000000000000001"),
              (1, 0): tree_candidate(True, "pass", 1, "10.0000000000000000000")},
             "constraint_first"),
            ({(0, 1): tree_candidate(True, "pass", 1, "5"),
              (1, 0): tree_candidate(True, "pass", 1, "5")}, "stable_internal_index"),
            ({(0, 1): tree_candidate(False, "partial", 0, "0"),
              (1, 0): tree_candidate(True, "pass", 2, "3")}, "constraint_first"),
            ({(0, 1): tree_candidate(False, "pass", 0, "0"),
              (1, 0): tree_candidate(True, "pass", 2, "3")}, "constraint_first"),
            ({(0, 1): tree_candidate(True, "partial", 0, "0"),
              (1, 0): tree_candidate(True, "pass", 2, "3")}, "constraint_first"),
        )

        for outcomes, expected_order in scenarios:
            with self.subTest(outcomes=outcomes):
                def fake_attempt(_pads, nets_by_id, branch_specs, order_indices,
                                 _request, _pad_obstacles):
                    self.assertTrue(all(
                        branch["max_vias"] == nets_by_id[branch["logical_net_id"]]["max_vias"]
                        for branch in branch_specs))
                    result = copy.deepcopy(outcomes[tuple(order_indices)])
                    result["branch_indices"] = list(order_indices)
                    return result

                with patch("pcb_agent.core.autodesign._route_terminal_tree_attempt",
                           side_effect=fake_attempt):
                    result = _route_layout_terminal_trees(
                        pads, nets, request, pad_obstacles)

                self.assertEqual(result["selected_routing_order"], expected_order)
                selected_trials = [trial for trial in result["routing_order_trials"]
                                   if trial["selected"]]
                self.assertEqual([trial["order"] for trial in selected_trials],
                                 [expected_order])
                self.assertTrue(result["eligible"])
                self.assertEqual(result["independent_verification"]["status"], "pass")

    def test_complete_tree_verifier_rejects_conflict_missed_by_branch_obstacles(self):
        pads, nets, request, pad_obstacles = multiterminal_route_inputs()
        request["board"]["layers"] = ["F.Cu"]
        request["obstacles"] = []
        pads["C"]["layer"] = "F.Cu"
        pads.update({"D": {"x": 6, "y": 3, "layer": "F.Cu", "net_id": "U"},
                     "E": {"x": 6, "y": 11, "layer": "F.Cu", "net_id": "U"}})
        nets[0].update(allowed_layers=["F.Cu"], max_vias=0)
        nets.append({"id": "U", "pad_ids": ["D", "E"], "allowed_layers": ["F.Cu"], "max_vias": 0})

        with patch("pcb_agent.core.autodesign._branch_obstacles", return_value=[]):
            result = _route_layout_terminal_trees(pads, nets, request, pad_obstacles)

        self.assertTrue(all(check["status"] == "pass" for check in result["pad_obstacle_verification"]))
        self.assertTrue(all(check["status"] == "pass" for check in result["terminal_tree_verification"]))
        self.assertEqual(result["independent_verification"]["combined_grid_status"], "fail")
        self.assertFalse(result["eligible"])
        self.assertIsNone(result["selected_routing_order"])
        self.assertTrue(all(not trial["selected"] for trial in result["routing_order_trials"]))

    def test_terminal_tree_selection_failure_preserves_stable_baseline(self):
        pads, nets, request, pad_obstacles = multiterminal_route_inputs()
        baseline_diagnostics = [{"code": "stable_tree_failure"}]
        outcomes = {
            (0, 1): tree_candidate(False, "fail", 2, "30", baseline_diagnostics),
            (1, 0): tree_candidate(False, "partial", 0, "0",
                                   [{"code": "constraint_tree_failure"}]),
        }

        def fake_attempt(_pads, nets_by_id, branch_specs, order_indices,
                         _request, _pad_obstacles):
            self.assertTrue(all(
                branch["max_vias"] == nets_by_id[branch["logical_net_id"]]["max_vias"]
                for branch in branch_specs))
            result = copy.deepcopy(outcomes[tuple(order_indices)])
            result["branch_indices"] = list(order_indices)
            return result

        with patch("pcb_agent.core.autodesign._route_terminal_tree_attempt",
                   side_effect=fake_attempt):
            result = _route_layout_terminal_trees(pads, nets, request, pad_obstacles)

        self.assertIsNone(result["selected_routing_order"])
        self.assertEqual(result["routing_selection_status"],
                         "no_independently_verified_candidate")
        self.assertEqual(result["routing_order"], "stable_internal_index")
        self.assertEqual(result["branch_indices"], [0, 1])
        self.assertFalse(any(trial["selected"] for trial in result["routing_order_trials"]))
        self.assertEqual(result["independent_verification"]["diagnostics"],
                         baseline_diagnostics)
        self.assertEqual(result["routing_order_trials"][1]["independent_verification"]["diagnostics"],
                         [{"code": "constraint_tree_failure"}])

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
        routes = selected["routing"]["routes"]
        summary = selected["routing"]["summary"]
        self.assertEqual(summary["bend_count"], sum(
            (route.get("cost") or {}).get("bend_count", 0) for route in routes))
        self.assertEqual(summary["negotiated_congestion_penalty"], sum(
            (route.get("cost") or {}).get("negotiated_congestion_penalty", 0) for route in routes))
        self.assertIn("route_bend_count", result["selection"]["objectives"])
        self.assertIn("negotiated_congestion_penalty", result["selection"]["objectives"])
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

    def test_requested_candidate_is_recomputed_and_selected_only_after_verification(self):
        source = problem()
        baseline = run_autodesign(source)
        alternate = next(row for row in baseline["candidates"]
                         if row["eligible"] and row["placement_candidate_id"] !=
                         baseline["selected"]["placement_candidate_id"])

        result = run_autodesign({**source, "requested_candidate_id": alternate["placement_candidate_id"]})

        self.assertEqual(result["selected"]["placement_candidate_id"], alternate["placement_candidate_id"])
        self.assertEqual(result["selected"]["routing"]["independent_verification"]["status"], "pass")
        self.assertTrue(result["selected"]["operations"])
        self.assertEqual(result["selection"]["policy"], "requested_verified_candidate_recompute/1")
        self.assertEqual(result["candidate_reselection"]["status"],
                         "recomputed_verified_candidate_selected")
        self.assertFalse(result["candidate_reselection"]["eda_written"])

        for requested_id, code in (("not-a-digest", "autodesign_candidate_selection_invalid"),
                                   ("f" * 64, "autodesign_requested_candidate_unverified")):
            with self.subTest(code=code), self.assertRaises(AutodesignError) as error:
                run_autodesign({**source, "requested_candidate_id": requested_id})
            self.assertEqual(error.exception.code, code)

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
        self.assertEqual(routing["routing_order_trials"][0]["order"],
                         "stable_internal_index")
        self.assertEqual(routing["routing_order_trials"][0]["branch_indices"], [0, 1])
        self.assertEqual(routing["independent_verification"]["status"], "pass")
        self.assertEqual(routing["independent_verification"]["logical_terminal_tree"], "pass")
        self.assertEqual(routing["summary"]["total_nets"], 1)
        self.assertEqual(routing["summary"]["routed_nets"], 1)
        self.assertEqual(routing["summary"]["total_branches"], 2)
        self.assertEqual(routing["summary"]["routed_branches"], 2)
        self.assertEqual(routing["summary"]["bend_count"], sum(
            (route.get("cost") or {}).get("bend_count", 0) for route in routing["routes"]))
        self.assertEqual(routing["summary"]["negotiated_congestion_penalty"], sum(
            (route.get("cost") or {}).get("negotiated_congestion_penalty", 0)
            for route in routing["routes"]))
        self.assertEqual(routing["terminal_tree_verification"], [{
            "net_id": "signal", "status": "pass", "terminal_count": 3,
            "routed_branch_count": 2, "required_branch_count": 2,
        }])

        graph = {pad_id: set() for pad_id in ("J1.1", "U1.1", "R1.1")}
        pad_grid = {row["id"]: (row["x"], row["y"]) for row in selected["pads"]}
        expected_branches = {
            index: list(pair) for index, pair in enumerate(
                _minimum_spanning_branches(graph, {pad_id: {"x": point[0], "y": point[1]}
                                                   for pad_id, point in pad_grid.items()}))
        }
        self.assertEqual({route["branch_index"]: route["branch_pad_ids"]
                          for route in routing["routes"]}, expected_branches)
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
            {"path": path}, "n" * 128, "autodesign-branch-123", ["F.Cu", "B.Cu"])

        self.assertEqual(len(obstacles), 1)
        self.assertEqual(obstacles[0][1]["min_x"], 0)
        self.assertEqual(obstacles[0][1]["max_x"], 30_000)
        self.assertLessEqual(len(obstacles[0][1]["id"]), 128)
        self.assertNotIn("n" * 64, obstacles[0][1]["id"])

    def test_branch_via_obstacle_spans_every_board_copper_layer(self):
        all_layers = ["F.Cu", "In1.Cu", "B.Cu"]
        obstacles = _branch_obstacles({"path": [
            {"x": 4, "y": 4, "layer": "F.Cu"},
            {"x": 4, "y": 4, "layer": "B.Cu"},
        ]}, "net-1", "branch-1", all_layers)

        self.assertEqual(obstacles[0][1]["layers"], all_layers)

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
            self.assertEqual(routing["routing_selection_status"],
                             "no_independently_verified_candidate")
            self.assertEqual(routing["routing_order"], "stable_internal_index")
            self.assertIsNone(routing["selected_routing_order"])


if __name__ == "__main__":
    unittest.main()
