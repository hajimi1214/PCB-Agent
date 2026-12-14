from __future__ import annotations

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
from pcb_agent.core.placement_from_schematic import optimize_schematic_placement


EVIDENCE = EvidenceRef("b" * 64)


def _component(identifier: str, reference: str) -> SchematicComponent:
    return SchematicComponent(identifier, reference, None, None, None, None, {}, "unknown", EVIDENCE)


def _endpoint(component_id: str, reference: str, pin: str, status=EvidenceStatus.OBSERVED):
    return SchematicEndpoint(component_id, reference, pin, pin, None, status, EVIDENCE)


def _net(name: str, endpoints, status=EvidenceStatus.OBSERVED):
    return SchematicNet(name, name, (), tuple(endpoints), status, (EVIDENCE,))


class SchematicPlacementTests(unittest.TestCase):
    def test_observed_connectivity_drives_layout_and_unknown_nets_are_skipped(self):
        components = (_component("u1", "U1"), _component("r1", "R1"), _component("c1", "C1"))
        nets = (
            _net("feedback", (_endpoint("u1", "U1", "1"), _endpoint("r1", "R1", "1"))),
            _net("uncertain", (_endpoint("u1", "U1", "2"), _endpoint("c1", "C1", "1")),
                 EvidenceStatus.UNKNOWN),
        )
        page = SchematicPage("page", "", components, (), (), nets, {}, EVIDENCE)
        source = Schematic("sch", "", None, (page,), nets, EVIDENCE)
        problem = {
            "board": {"board_id": "b", "frame_id": "board-frame", "unit": "mm",
                      "x": "0", "y": "0", "width": "20", "height": "10"},
            "grid_pitch": "1",
            "components": [
                {"reference": reference, "width": "2", "height": "1"}
                for reference in ("U1", "R1", "C1")
            ],
            # Caller-provided net guesses are deliberately replaced.
            "nets": [{"name": "wrong", "components": ["U1", "C1"], "weight": "999"}],
        }

        result = optimize_schematic_placement(source, problem)

        candidate = result["candidate"]
        self.assertTrue(candidate["feasible"])
        self.assertEqual(candidate["objective"]["weighted_hpwl"], "1")
        self.assertEqual(result["skipped_nets"], [{"id": "uncertain", "reason": "net_evidence_not_usable"}])
        self.assertEqual(result["topology"]["semantics"], "observed_connectivity_only")
        self.assertFalse(result["eda_written"])
        self.assertFalse(result["drc_verified"])


if __name__ == "__main__":
    unittest.main()
