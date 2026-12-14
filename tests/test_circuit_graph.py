from __future__ import annotations

import unittest

from pcb_agent.core.circuit_graph import analyze_schematic_topology
from pcb_agent.core.model import (
    EvidenceRef,
    EvidenceStatus,
    Schematic,
    SchematicComponent,
    SchematicEndpoint,
    SchematicNet,
    SchematicPage,
)


EVIDENCE = EvidenceRef("a" * 64)


def component(identifier: str, reference: str) -> SchematicComponent:
    return SchematicComponent(identifier, reference, None, None, None, None, {}, "unknown", EVIDENCE)


def endpoint(component_id: str, pin_id: str, status=EvidenceStatus.OBSERVED) -> SchematicEndpoint:
    return SchematicEndpoint(component_id, component_id, pin_id, pin_id, None, status, EVIDENCE)


def net(identifier: str, endpoints, status=EvidenceStatus.OBSERVED) -> SchematicNet:
    return SchematicNet(identifier, identifier, (), tuple(endpoints), status, (EVIDENCE,))


def schematic(nets) -> Schematic:
    components = (component("c1", "U1"), component("c2", "R1"), component("c3", "C1"))
    page = SchematicPage("page-1", "", components, (), (), tuple(nets), {}, EVIDENCE)
    return Schematic("sch-1", "", None, (page,), tuple(nets), EVIDENCE)


class CircuitTopologyTests(unittest.TestCase):
    def test_builds_deterministic_inverse_degree_component_weights(self):
        result = analyze_schematic_topology(schematic((
            net("n1", (endpoint("c1", "1"), endpoint("c2", "1"))),
            net("n2", (endpoint("c1", "2"), endpoint("c2", "2"), endpoint("c3", "1"))),
        )))

        edge_weights = {(row["component_a"], row["component_b"]): row["weight"]
                        for row in result["component_edges"]}
        self.assertEqual(edge_weights, {("c1", "c2"): "1.5", ("c1", "c3"): "0.5", ("c2", "c3"): "0.5"})
        self.assertEqual(result["semantics"], "observed_connectivity_only")
        self.assertEqual(result["design_writes"], 0)

    def test_unknown_net_remains_visible_but_does_not_create_optimization_edge(self):
        result = analyze_schematic_topology(schematic((
            net("n-unknown", (endpoint("c1", "1"), endpoint("c3", "1")), EvidenceStatus.UNKNOWN),
        )))

        self.assertEqual(result["nets"][0]["status"], "unknown")
        self.assertFalse(result["nets"][0]["optimization_eligible"])
        self.assertEqual(result["component_edges"], [])
        self.assertTrue(any(item["code"] == "net_evidence_not_usable" for item in result["diagnostics"]))

    def test_rejects_duplicate_net_identity(self):
        first = net("n1", (endpoint("c1", "1"), endpoint("c2", "1")))
        with self.assertRaisesRegex(ValueError, "duplicate_net_id"):
            analyze_schematic_topology(schematic((first, first)))


if __name__ == "__main__":
    unittest.main()
