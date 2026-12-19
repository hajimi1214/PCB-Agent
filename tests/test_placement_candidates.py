from __future__ import annotations

import copy
import unittest

from pcb_agent.core.placement import PlacementError
from pcb_agent.core.placement_candidates import generate_placement_candidates


def tradeoff_problem():
    return {
        "board": {"board_id": "tradeoff-board", "frame_id": "board-frame", "unit": "mm",
                  "x": "0", "y": "0", "width": "20", "height": "20"},
        "grid_pitch": "1",
        "clearance": "0",
        "components": [
            {"reference": "U1", "width": "2", "height": "2",
             "pose": {"x": "2", "y": "2", "rotation": 0}},
            {"reference": "R1", "width": "1", "height": "1",
             "pose": {"x": "18", "y": "18", "rotation": 0}},
            {"reference": "C1", "width": "1", "height": "1",
             "pose": {"x": "18", "y": "2", "rotation": 0}},
            {"reference": "J1", "width": "2", "height": "2",
             "pose": {"x": "18", "y": "10", "rotation": 0}, "locked": True},
        ],
        "nets": [
            {"name": "N1", "components": ["U1", "R1"], "weight": "7"},
            {"name": "N2", "components": ["U1", "C1"], "weight": "1"},
        ],
        "functional_groups": [
            {"name": "control", "components": ["U1", "R1", "C1"], "weight": "3"},
        ],
        "improvement_passes": 12,
    }


class PlacementCandidateSetTests(unittest.TestCase):
    def test_profiles_produce_distinct_legal_candidates_and_pareto_labels(self):
        result = generate_placement_candidates(tradeoff_problem())

        self.assertEqual(result["schema"], "pcb-agent-placement-candidate-set/1")
        self.assertEqual(result["status"], "candidate_set")
        self.assertEqual(result["profile_count"], 4)
        self.assertLessEqual(result["candidate_count"], 4)
        self.assertGreaterEqual(result["candidate_count"], 2)
        self.assertEqual(result["candidate_count"], len(result["candidates"]))
        self.assertEqual(len({row["candidate_id"] for row in result["candidates"]}), result["candidate_count"])
        self.assertNotEqual(result["profile_choices"]["balanced"], result["profile_choices"]["stability"])
        self.assertTrue(result["pareto_candidate_ids"])
        for row in result["candidates"]:
            candidate = row["candidate"]
            self.assertTrue(candidate["feasible"])
            self.assertFalse(candidate["eda_written"])
            self.assertFalse(candidate["drc_verified"])
            self.assertTrue(row["profiles"])
            self.assertEqual(set(row["raw_objectives"]), {
                "hpwl", "functional_group_spread", "movement_from_current", "placement_spread"})
            self.assertEqual(candidate["unweighted_metrics"]["unit"], "mm")
            self.assertEqual(row["raw_objectives"], {
                key: candidate["unweighted_metrics"][key] for key in row["raw_objectives"]})
        self.assertEqual(result["candidate_count"], len(result["candidates"]))
        self.assertFalse(result["eda_written"])
        self.assertFalse(result["drc_verified"])

    def test_output_is_deterministic_and_input_is_not_mutated(self):
        source = tradeoff_problem()
        original = copy.deepcopy(source)
        first = generate_placement_candidates(source)
        second = generate_placement_candidates(copy.deepcopy(source))

        self.assertEqual(first, second)
        self.assertEqual(source, original)

    def test_invalid_dimensions_still_fail_through_core_optimizer(self):
        source = tradeoff_problem()
        del source["components"][0]["width"]

        with self.assertRaises(PlacementError) as error:
            generate_placement_candidates(source)

        self.assertEqual(error.exception.code, "placement_component_dimensions_required")


if __name__ == "__main__":
    unittest.main()
