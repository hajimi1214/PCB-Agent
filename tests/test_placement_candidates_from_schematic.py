from __future__ import annotations

import copy
import unittest

from pcb_agent.core.model import (
    EvidenceRef,
    EvidenceStatus,
    Schematic,
    SchematicComponent,
    SchematicEndpoint,
    SchematicNet,
    SchematicPage,
)
from pcb_agent.core.placement import PlacementError
from pcb_agent.core.placement_from_schematic import generate_schematic_placement_candidates


EVIDENCE = EvidenceRef("c" * 64)


def _component(identifier: str, reference: str) -> SchematicComponent:
    return SchematicComponent(identifier, reference, None, None, None, None, {}, "unknown", EVIDENCE)


def _endpoint(component_id: str, reference: str, pin: str, status=EvidenceStatus.OBSERVED):
    return SchematicEndpoint(component_id, reference, pin, pin, None, status, EVIDENCE)


def _net(name: str, endpoints, status=EvidenceStatus.OBSERVED):
    return SchematicNet(name, name, (), tuple(endpoints), status, (EVIDENCE,))


def _schematic() -> Schematic:
    components = (_component("u1", "U1"), _component("r1", "R1"), _component("c1", "C1"))
    nets = (
        _net("feedback", (_endpoint("u1", "U1", "1"), _endpoint("r1", "R1", "1"))),
        _net("uncertain", (_endpoint("u1", "U1", "2"), _endpoint("c1", "C1", "1")),
             EvidenceStatus.UNKNOWN),
    )
    page = SchematicPage("page", "", components, (), (), nets, {}, EVIDENCE)
    return Schematic("sch", "", None, (page,), nets, EVIDENCE)


def _problem() -> dict:
    return {
        "board": {"board_id": "b", "frame_id": "board-frame", "unit": "mm",
                  "x": "0", "y": "0", "width": "20", "height": "10"},
        "grid_pitch": "1",
        "components": [
            {"reference": "U1", "width": "2", "height": "1",
             "pose": {"x": "3", "y": "3", "rotation": 0}},
            {"reference": "R1", "width": "2", "height": "1",
             "pose": {"x": "17", "y": "3", "rotation": 0}},
            {"reference": "C1", "width": "2", "height": "1",
             "pose": {"x": "10", "y": "8", "rotation": 0}},
        ],
        # These untrusted caller nets must be replaced by schematic evidence.
        "nets": [{"name": "not-observed", "components": ["U1", "C1"], "weight": "500"}],
    }


class SchematicPlacementCandidateTests(unittest.TestCase):
    def test_observed_topology_drives_candidates_and_unknown_nets_stay_skipped(self):
        problem = _problem()
        original = copy.deepcopy(problem)

        result = generate_schematic_placement_candidates(_schematic(), problem)

        self.assertEqual(result["schema"], "pcb-agent-schematic-placement-candidates/1")
        self.assertEqual(result["topology"]["semantics"], "observed_connectivity_only")
        self.assertEqual(result["topology"]["component_edges"], [{
            "component_a": "r1", "component_b": "u1", "weight": "1", "net_ids": ["feedback"],
        }])
        self.assertEqual(result["skipped_nets"], [{"id": "uncertain", "reason": "net_evidence_not_usable"}])
        candidate_set = result["candidate_set"]
        self.assertEqual(candidate_set["status"], "candidate_set")
        self.assertEqual(candidate_set["profile_count"], 4)
        self.assertGreater(candidate_set["candidate_count"], 0)
        self.assertTrue(candidate_set["hard_constraints_preserved"])
        self.assertFalse(result["eda_written"])
        self.assertFalse(result["drc_verified"])
        for row in candidate_set["candidates"]:
            self.assertTrue(row["candidate"]["feasible"])
            self.assertFalse(row["candidate"]["eda_written"])
            self.assertFalse(row["candidate"]["drc_verified"])
        self.assertEqual(problem, original)

    def test_current_positions_are_required_for_candidate_comparison(self):
        problem = _problem()
        del problem["components"][1]["pose"]

        with self.assertRaises(PlacementError) as error:
            generate_schematic_placement_candidates(_schematic(), problem)

        self.assertEqual(error.exception.code, "placement_component_pose_required")


if __name__ == "__main__":
    unittest.main()
