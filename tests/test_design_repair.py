"""Focused contracts for routing-feedback placement repair inputs."""
import copy
import json
from pathlib import Path
import unittest

from pcb_agent.core.design_repair import generate_design_repair_candidates
from pcb_agent.core.autodesign import _prepare


def problem() -> dict:
    return json.loads((Path(__file__).resolve().parents[1] /
                       "examples" / "autodesign.synthetic.json").read_text())


def failed_result(route_status: str, *, candidate_id: str = "candidate-a",
                  net_ids: tuple[str, ...] = ("signal",)) -> dict:
    source = problem()
    return {
        "schema": "pcb-agent-autodesign/1",
        "status": "infeasible",
        "selected": None,
        "candidates": [{
            "placement_candidate_id": candidate_id,
            "eligible": False,
            "pads": [
                {"id": row["id"], "reference": row["reference"], "net_id": row["net_id"]}
                for row in source["pads"]
            ],
            "routing": {
                "eligible": False,
                "routes": [{"net_id": net_id, "status": route_status,
                            "path": [], "vias": [], "cost": None,
                            "reason": "negotiation_did_not_remove_clearance_conflicts"
                            if route_status == "congested" else "no_grid_path_within_constraints"}
                           for net_id in net_ids],
                "independent_verification": {
                    "status": "partial" if route_status == "congested" else "fail",
                    "diagnostics": [],
                },
                "summary": {"congestion_cells": 1 if route_status == "congested" else 0},
            },
        }],
    }


class DesignRepairTests(unittest.TestCase):
    def test_differential_pair_spacing_feedback_targets_both_pair_nets(self):
        source = problem()
        source["routing"]["differential_pairs"] = [{
            "pair_id": "pair-usb", "positive_net_id": "signal",
            "negative_net_id": "bias", "pair_spacing_mm": "0.2",
            "pair_spacing_tolerance_mm": "0.02",
        }]
        result = failed_result("routed", net_ids=("signal", "bias"))
        result["candidates"][0]["routing"]["differential_pair_verification"] = [{
            "pair_id": "pair-usb", "status": "fail",
            "diagnostics": [{"code": "differential_pair_spacing_violation",
                              "pair_id": "pair-usb"}],
        }]

        repairs = generate_design_repair_candidates(source, result)

        self.assertEqual(repairs["problem_classification"]["categories"], ["net_clearance"])
        self.assertEqual(repairs["problem_classification"]["net_clearance_net_ids"], ["bias", "signal"])
        self.assertEqual(repairs["problem_classification"]["affected_net_ids"], ["bias", "signal"])

    def test_differential_pair_obstacle_limit_feedback_targets_only_pair_nets(self):
        source = problem()
        source["routing"]["differential_pairs"] = [{
            "pair_id": "pair-usb", "positive_net_id": "signal",
            "negative_net_id": "bias", "pair_spacing_mm": "0.2",
            "pair_spacing_tolerance_mm": "0.02",
        }]
        result = failed_result("routed", net_ids=("signal", "bias", "unpaired"))
        result["candidates"][0]["routing"]["differential_pair_verification"] = [{
            "pair_id": "pair-usb", "status": "fail",
            "diagnostics": [{"code": "differential_pair_obstacle_limit_exceeded",
                              "pair_id": "pair-usb"}],
        }]

        repairs = generate_design_repair_candidates(source, result)

        self.assertEqual(repairs["problem_classification"]["categories"], ["obstacle_clearance"])
        self.assertEqual(repairs["problem_classification"]["obstacle_clearance_net_ids"],
                         ["bias", "signal"])
        self.assertEqual(repairs["problem_classification"]["affected_net_ids"], ["bias", "signal"])

    def test_tht_pad_contact_diagnostic_targets_only_its_net(self):
        source = problem()
        result = failed_result("routed", net_ids=("signal", "bias"))
        result["candidates"][0]["routing"]["pad_contact_verification"] = {
            "status": "fail",
            "diagnostics": [{
                "code": "autodesign_tht_terminal_not_on_annulus",
                "pad_id": "pad-bias",
                "net_id": "bias",
            }, {
                "code": "autodesign_tht_endpoint_in_drill_clearance",
                "pad_id": "pad-bias",
                "net_id": "bias",
            }],
        }

        repairs = generate_design_repair_candidates(source, result)

        self.assertEqual(repairs["problem_classification"]["categories"],
                         ["pad_contact", "obstacle_clearance"])
        self.assertEqual(repairs["problem_classification"]["pad_contact_net_ids"], ["bias"])
        self.assertEqual(repairs["problem_classification"]["obstacle_clearance_net_ids"], ["bias"])
        self.assertEqual(repairs["problem_classification"]["affected_net_ids"], ["bias"])
        self.assertEqual(repairs["source_candidates"][0]["evidence_codes"], [
            "autodesign_tht_endpoint_in_drill_clearance",
            "autodesign_tht_terminal_not_on_annulus",
        ])
        self.assertTrue(all(row["affected_net_ids"] == ["bias"] for row in repairs["repairs"]))

    def test_obstacle_clearance_feedback_preserves_blocking_obstacle_identity(self):
        source = problem()
        result = failed_result("routed")
        result["candidates"][0]["routing"]["independent_verification"]["diagnostics"] = [{
            "code": "route_obstacle_clearance_violation",
            "net_id": "signal", "obstacle_id": "physical-region:keepout-7",
        }]
        repairs = generate_design_repair_candidates(source, result)
        self.assertEqual(repairs["problem_classification"]["obstacle_ids"],
                         ["physical-region:keepout-7"])
        self.assertEqual(repairs["source_candidates"][0]["obstacle_ids"],
                         ["physical-region:keepout-7"])

    def test_unrouted_feedback_only_groups_unlocked_candidate_components(self):
        source = problem()
        result = failed_result("unrouted")
        original_source = copy.deepcopy(source)
        original_result = copy.deepcopy(result)

        repairs = generate_design_repair_candidates(source, result)

        self.assertEqual(repairs["issue_classification"], "unrouted_nets")
        self.assertEqual(repairs["source_candidate_ids"], ["candidate-a"])
        self.assertLessEqual(repairs["repair_count"], 2)
        self.assertEqual(repairs["repair_count"], 1)
        objective_repair = repairs["repairs"][0]
        self.assertEqual(objective_repair["strategy"], "affected_net_weights")
        self.assertEqual(objective_repair["movable_components"], ["U1"])
        self.assertEqual(objective_repair["problem"]["nets"], source["nets"])
        self.assertEqual(objective_repair["problem"]["routing"], source["routing"])
        self.assertEqual(objective_repair["problem"]["placement"]["nets"][0]["weight"], "2")
        self.assertEqual(source, original_source)
        self.assertEqual(result, original_result)

    def test_congestion_feedback_is_deterministic_and_preserves_hard_inputs(self):
        source = problem()
        result = failed_result("congested", net_ids=("signal", "bias"))
        first = generate_design_repair_candidates(source, result)
        second = generate_design_repair_candidates(source, result)

        self.assertEqual(first, second)
        self.assertEqual(first["problem_classification"]["categories"], ["congestion"])
        self.assertEqual(first["repair_count"], 2)
        group_repair = next(row for row in first["repairs"]
                            if row["strategy"] == "functional_groups")
        self.assertEqual(group_repair["movable_components"], ["R1", "U1"])
        self.assertEqual(group_repair["rerun_patch"]["schema"], "pcb-agent-design-repair-rerun-patch/1")
        self.assertEqual(group_repair["rerun_patch"]["status"], "available")
        self.assertEqual(group_repair["rerun_patch"]["changed_fields"], ["placement.functional_groups"])
        self.assertEqual(group_repair["rerun_patch"]["placement"]["functional_groups"],
                         group_repair["problem"]["placement"]["functional_groups"])
        self.assertNotIn("routing", group_repair["rerun_patch"])
        self.assertNotIn("pads", group_repair["rerun_patch"])
        objective_repair = next(row for row in first["repairs"]
                                if row["strategy"] == "affected_net_weights")
        self.assertEqual(objective_repair["rerun_patch"]["changed_fields"], ["placement.nets"])
        self.assertEqual(objective_repair["rerun_patch"]["placement"]["nets"],
                         objective_repair["problem"]["placement"]["nets"])
        self.assertEqual(objective_repair["problem"]["routing"], source["routing"])
        self.assertEqual(objective_repair["problem"]["pads"], source["pads"])
        self.assertEqual(objective_repair["problem"]["nets"], source["nets"])
        weighted_nets = {row["name"]: row["weight"]
                         for row in objective_repair["problem"]["placement"]["nets"]}
        self.assertEqual(weighted_nets, {"signal": "2", "bias": "2"})
        self.assertTrue(first["hard_constraints_preserved"])
        self.assertFalse(first["eda_access"])
        self.assertEqual(first["design_writes"], 0)

    def test_routing_feedback_reweights_only_the_identified_placement_net(self):
        source = problem()
        source["placement"]["nets"] = [
            {"name": "signal", "components": ["J1", "U1"]},
            {"name": "bias", "components": ["R1", "U1"]},
        ]
        result = failed_result("unrouted", net_ids=("signal",))

        repairs = generate_design_repair_candidates(source, result)

        self.assertEqual(repairs["repair_count"], 1)
        repair = repairs["repairs"][0]
        self.assertEqual(repair["strategy"], "affected_net_weights")
        repaired_nets = {row["name"]: row for row in repair["problem"]["placement"]["nets"]}
        self.assertEqual(repaired_nets["signal"]["weight"], "2")
        self.assertNotIn("weight", repaired_nets["bias"])
        self.assertEqual(repair["problem"]["nets"], source["nets"])
        self.assertEqual(repair["problem"]["routing"], source["routing"])
        self.assertEqual(repair["affected_net_ids"], ["signal"])
        self.assertTrue(repair["hard_constraints_preserved"])

    def test_ir_style_empty_placement_net_list_derives_targeted_edges_from_pad_facts(self):
        source = problem()
        source["placement"]["nets"] = []
        result = failed_result("unrouted", net_ids=("signal",))

        repairs = generate_design_repair_candidates(source, result)

        repair = repairs["repairs"][0]
        self.assertEqual(repair["strategy"], "affected_net_weights")
        placement_nets = {row["name"]: row for row in repair["problem"]["placement"]["nets"]}
        self.assertEqual(placement_nets["signal"]["components"], ["J1", "U1"])
        self.assertEqual(placement_nets["signal"]["weight"], "2")
        self.assertEqual(placement_nets["bias"]["components"], ["R1", "U1"])
        self.assertNotIn("weight", placement_nets["bias"])
        self.assertEqual(repair["problem"]["nets"], source["nets"])
        prepared_placement, *_ = _prepare(repair["problem"])
        self.assertEqual({row["name"]: row.get("weight", "1")
                          for row in prepared_placement["nets"]},
                         {"signal": "2", "bias": "1"})

    def test_per_net_weight_at_cap_is_not_reduced(self):
        source = problem()
        source["placement"]["nets"] = [
            {"name": "signal", "components": ["J1", "U1"], "weight": "128"},
        ]
        repairs = generate_design_repair_candidates(source, failed_result("unrouted"))

        repair = repairs["repairs"][0]
        self.assertEqual(repair["strategy"], "objective_weights")
        self.assertEqual(repair["problem"]["placement"]["nets"][0]["weight"], "128")


if __name__ == "__main__":
    unittest.main()
