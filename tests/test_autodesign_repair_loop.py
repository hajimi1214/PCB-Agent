"""Focused contracts for bounded offline autodesign repair selection."""

from copy import deepcopy
import unittest
from unittest.mock import patch

from pcb_agent.core import autodesign_repair_loop


def run_result(marker: str, *, eligible: bool, verification_status: str) -> dict:
    candidate = {
        "placement_candidate_id": f"{marker}-candidate",
        "eligible": eligible,
        "placement_objectives": {
            "hpwl": "10",
            "functional_group_spread": "4",
            "movement_from_current": "0",
            "placement_spread": "10",
        },
        "routing": {
            "eligible": eligible,
            "independent_verification": {"status": verification_status},
            "summary": {
                "via_count": 0,
                "length_mm_estimate": "20",
                "bend_count": 1,
                "negotiated_congestion_penalty": 0,
            },
        },
    }
    selected = candidate if marker != "baseline" or eligible else None
    return {
        "schema": "pcb-agent-autodesign/1",
        "status": "candidate" if eligible and verification_status == "pass" else "infeasible",
        "candidate_only": True,
        "candidate_count": 1,
        "eligible_candidate_count": int(eligible),
        "chosen": {"layout_candidate_id": candidate["placement_candidate_id"]}
        if selected is not None else None,
        "selected": selected,
        "candidates": [candidate],
        "selection": {"selected_candidate_id": selected["placement_candidate_id"]}
        if selected is not None else {"selected_candidate_id": None},
        "run_marker": marker,
        "diagnostics": {"run_marker": marker},
        "eda_access": False,
        "design_writes": 0,
    }


def repair(repair_id: str, problem_tag: str) -> dict:
    return {
        "repair_id": repair_id,
        "strategy": "test_soft_objective",
        "source_candidate_id": "baseline-source",
        "problem": {"tag": problem_tag},
        "rerun_patch": {"schema": "pcb-agent-design-repair-rerun-patch/1", "status": "available",
                        "placement": {"objectives": {"net_weight": "2"}},
                        "changed_fields": ["placement.objectives"], "hard_constraints_preserved": True},
    }


class AutodesignRepairLoopTests(unittest.TestCase):
    def test_verified_repair_wins_and_promotes_its_result_fields(self):
        source_problem = {"tag": "baseline", "fixed": {"net": "N1"}}
        original_problem = deepcopy(source_problem)
        results = {
            "baseline": run_result("baseline", eligible=False, verification_status="fail"),
            "repair-b": run_result("repair-b", eligible=True, verification_status="pass"),
            "repair-a": run_result("repair-a", eligible=True, verification_status="pass"),
        }
        suggestions = {
            "status": "candidate",
            "repairs": [repair("repair-b", "repair-b"),
                        repair("repair-a", "repair-a"),
                        repair("repair-c", "unused")],
        }

        def run(problem):
            marker = problem["tag"]
            problem["mutated_by_run"] = True
            return deepcopy(results[marker])

        def generate(problem, baseline):
            problem["mutated_by_suggestions"] = True
            baseline["diagnostics"]["mutated_by_suggestions"] = True
            return deepcopy(suggestions)

        with patch.object(autodesign_repair_loop, "run_autodesign", side_effect=run) as run_mock, \
                patch.object(autodesign_repair_loop, "generate_design_repair_candidates",
                             side_effect=generate):
            result = autodesign_repair_loop.run_autodesign_repair_loop(source_problem)

        self.assertEqual(source_problem, original_problem)
        self.assertEqual(run_mock.call_count, 3)
        self.assertEqual(result["schema"], "pcb-agent-autodesign/1")
        self.assertEqual(result["run_marker"], "repair-a")
        self.assertEqual(result["selected"]["placement_candidate_id"], "repair-a-candidate")
        self.assertEqual(result["chosen"]["layout_candidate_id"], "repair-a-candidate")
        self.assertEqual(result["selection"]["selected_candidate_id"], "repair-a-candidate")
        self.assertEqual(result["candidates"][0]["placement_candidate_id"], "repair-a-candidate")
        self.assertFalse(result["eda_access"])
        self.assertEqual(result["design_writes"], 0)

        feedback = result["repair_feedback"]
        self.assertEqual(feedback["schema"], "pcb-agent-autodesign-repair-feedback/2")
        self.assertEqual(feedback["baseline"], results["baseline"])
        self.assertNotIn("mutated_by_suggestions", feedback["baseline"]["diagnostics"])
        self.assertEqual(feedback["attempt_limit"], 2)
        self.assertEqual(feedback["attempted_repair_count"], 2)
        self.assertEqual([row["repair_id"] for row in feedback["repairs"]],
                         ["repair-b", "repair-a"])
        self.assertTrue(all(row["accepted"] for row in feedback["repairs"]))
        self.assertFalse("problem" in feedback["repairs"][0])
        self.assertEqual(feedback["repairs"][0]["rerun_patch"]["placement"],
                         {"objectives": {"net_weight": "2"}})
        self.assertFalse("result" in feedback["repairs"][1])
        self.assertTrue(feedback["repairs"][1]["result_promoted"])
        self.assertEqual(feedback["selection"]["policy"],
                         "pareto_minimax_normalized_regret/1")
        self.assertEqual(feedback["selection"]["selected_repair_id"], "repair-a")
        self.assertEqual(feedback["provenance"]["source"], "repair")
        self.assertEqual(feedback["provenance"]["repair_id"], "repair-a")

    def test_unverified_repairs_keep_baseline_and_retain_every_rerun(self):
        source_problem = {"tag": "baseline"}
        baseline = run_result("baseline", eligible=False, verification_status="fail")
        results = {
            "baseline": baseline,
            "repair-ineligible": run_result("repair-ineligible", eligible=False,
                                               verification_status="pass"),
            "repair-unverified": run_result("repair-unverified", eligible=True,
                                                verification_status="fail"),
        }
        suggestions = {
            "repairs": [repair("repair-1", "repair-ineligible"),
                        repair("repair-2", "repair-unverified")],
        }

        def run(problem):
            return deepcopy(results[problem["tag"]])

        with patch.object(autodesign_repair_loop, "run_autodesign", side_effect=run), \
                patch.object(autodesign_repair_loop, "generate_design_repair_candidates",
                             return_value=deepcopy(suggestions)):
            result = autodesign_repair_loop.run_autodesign_repair_loop(source_problem)

        self.assertEqual(result["run_marker"], "baseline")
        self.assertIsNone(result["selected"])
        self.assertIsNone(result["repair_feedback"]["baseline"])
        self.assertTrue(result["repair_feedback"]["baseline_retained_in_result"])
        repaired_runs = result["repair_feedback"]["repairs"]
        self.assertEqual(len(repaired_runs), 2)
        self.assertFalse(repaired_runs[0]["accepted"])
        self.assertFalse(repaired_runs[1]["accepted"])
        self.assertEqual(repaired_runs[0]["result"]["run_marker"], "repair-ineligible")
        self.assertEqual(repaired_runs[1]["result"]["run_marker"], "repair-unverified")
        self.assertEqual(result["repair_feedback"]["selection"]["reason"],
                         "no_repair_passed_independent_verification")
        self.assertEqual(result["repair_feedback"]["provenance"]["source"], "baseline")


if __name__ == "__main__":
    unittest.main()
