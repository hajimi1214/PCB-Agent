from __future__ import annotations

from decimal import Decimal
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
from pcb_agent.core.placement_from_schematic import (
    generate_schematic_placement_candidates,
    optimize_schematic_placement,
)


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

    def test_observed_connectivity_derives_nonsemantic_placement_clusters(self):
        components = tuple(_component(identifier, reference) for identifier, reference in (
            ("u1", "U1"), ("u2", "U2"), ("r1", "R1"), ("r2", "R2"),
        ))
        nets = (
            _net("u-link-a", (_endpoint("u1", "U1", "1"), _endpoint("u2", "U2", "1"))),
            _net("u-link-b", (_endpoint("u1", "U1", "2"), _endpoint("u2", "U2", "2"))),
            _net("r-link-a", (_endpoint("r1", "R1", "1"), _endpoint("r2", "R2", "1"))),
            _net("r-link-b", (_endpoint("r1", "R1", "2"), _endpoint("r2", "R2", "2"))),
            _net("unknown-bridge", (_endpoint("u2", "U2", "3"), _endpoint("r1", "R1", "3")),
                 EvidenceStatus.UNKNOWN),
        )
        page = SchematicPage("page", "", components, (), (), nets, {}, EVIDENCE)
        source = Schematic("sch", "", None, (page,), nets, EVIDENCE)
        problem = {
            "board": {"board_id": "b", "frame_id": "board-frame", "unit": "mm",
                      "x": "0", "y": "0", "width": "22", "height": "10"},
            "grid_pitch": "1",
            "components": [
                {"reference": reference, "width": "2", "height": "1",
                 "pose": {"x": x, "y": "3"}, "locked": True}
                for reference, x in (("U1", "3"), ("U2", "7"),
                                     ("R1", "12"), ("R2", "17"))
            ],
            "clearance": "0",
            "edge_clearance": "0",
            "nets": [{"name": "untrusted", "components": ["U1", "R1"], "weight": "999"}],
        }

        result = optimize_schematic_placement(source, problem)

        groups = result["derived_placement_groups"]
        self.assertEqual(groups["algorithm"], "greedy_modularity_v1")
        self.assertEqual(groups["status"], "derived")
        self.assertFalse(groups["semantic_function_inferred"])
        self.assertEqual(
            [row["components"] for row in groups["groups"]],
            [["R1", "R2"], ["U1", "U2"]],
        )
        self.assertEqual(Decimal(result["candidate"]["objective"]["functional_group_spread"]),
                         Decimal("2.25"))
        self.assertEqual(
            result["skipped_nets"],
            [{"id": "unknown-bridge", "reason": "net_evidence_not_usable"}],
        )

        candidate_result = generate_schematic_placement_candidates(source, problem)
        self.assertEqual(candidate_result["derived_placement_groups"]["groups"], groups["groups"])
        selected_profile = candidate_result["candidate_set"]["candidates"][0]["candidate"]
        self.assertEqual(Decimal(selected_profile["objective"]["functional_group_spread"]),
                         Decimal("2.25"))


if __name__ == "__main__":
    unittest.main()
