from __future__ import annotations

import unittest
from dataclasses import replace
from decimal import Decimal

from pcb_agent.core.model import EvidenceStatus
from pcb_agent.core.pcb_ir_v1 import (
    Board,
    BoardPrimitive,
    Coverage,
    CoverageStatus,
    Constraint,
    ConstraintKind,
    CoordinateFrame,
    EvidenceRef,
    Fact,
    FrameKind,
    Geometry,
    Handedness,
    LengthUnit,
    NativeIdentity,
    Net,
    Point2D,
    PrimitiveKind,
    Quantity,
    ShapeKind,
)
from pcb_agent.core.design_constraints import extract_design_constraints


E = EvidenceRef("a" * 64, "fixture", "1.0", "capture", NativeIdentity("fixture", "pcb", "board-1"), "fixture")


def observed(value, path: str) -> Fact:
    evidence = EvidenceRef(E.artifact_sha256, E.adapter_id, E.editor_version, E.capture_id,
                           E.native_document, path)
    return Fact(EvidenceStatus.OBSERVED, value, (evidence,))


def unknown() -> Fact:
    return Fact(EvidenceStatus.UNKNOWN)


def rule(constraint_id: str, kind: ConstraintKind, parameter: str, value: str,
         unit: str = "mm", *, status: EvidenceStatus = EvidenceStatus.OBSERVED,
         applicability: str = "board") -> Constraint:
    return Constraint(
        constraint_id,
        Fact(EvidenceStatus.OBSERVED, kind, (E,)),
        Fact(status, {"parameter": parameter, "value": value, "unit": unit}, (E,)),
        observed(applicability, f"constraints.{constraint_id}.applicability"),
        (E,),
    )


def board(constraints=(), *, outline=True) -> Board:
    identity = NativeIdentity("fixture", "pcb", "board-1")
    frame = CoordinateFrame("board-frame", FrameKind.BOARD, LengthUnit.MM,
                            Fact(EvidenceStatus.OBSERVED, Handedness.RIGHT, (E,)), evidence_refs=(E,))
    primitives = ()
    if outline:
        center = observed(Point2D(Quantity(Decimal("1"), LengthUnit.MM),
                                  Quantity(Decimal("2"), LengthUnit.MM), "board-frame"),
                          "outline.center")
        geometry = Geometry(ShapeKind.RECTANGLE, "board-frame", center=center,
                            width=observed(Quantity(Decimal("10"), LengthUnit.MM), "outline.width"),
                            height=observed(Quantity(Decimal("5"), LengthUnit.MM), "outline.height"))
        primitives = (BoardPrimitive("outline-1", PrimitiveKind.BOARD_OUTLINE,
                                     observed(geometry, "outline.geometry"), unknown(), unknown(), (E,)),)
    return Board("board-1", identity, unknown(), (), (frame,), (), (), (), (), primitives,
                 (), (), tuple(constraints), {}, (E,))


class DesignConstraintExtractionTests(unittest.TestCase):
    def test_observed_outline_and_rules_are_normalized_for_planners(self):
        source = board((
            rule("clearance-1", ConstraintKind.CLEARANCE, "clearance_mm", "10", "mil"),
            rule("width-1", ConstraintKind.WIDTH, "trace_width_mm", "5", "mil"),
            rule("via-1", ConstraintKind.VIA, "via_diameter_mm", "8", "mil"),
            rule("via-2", ConstraintKind.VIA, "via_clearance_mm", "6", "mil"),
            rule("edge-1", ConstraintKind.MECHANICAL, "edge_clearance_mm", "0.3"),
        ))

        report = extract_design_constraints(source)

        self.assertEqual(report.placement["board_bounds"].status, EvidenceStatus.OBSERVED)
        self.assertEqual(report.placement["board_bounds"].value,
                         {"x": "-4", "y": "-0.5", "width": "10", "height": "5",
                          "unit": "mm", "frame_id": "board-frame"})
        self.assertEqual(report.routing_rule_facts(), {
            "trace_width_mm": "0.127", "clearance_mm": "0.254",
            "via_diameter_mm": "0.2032", "via_clearance_mm": "0.1524",
        })
        self.assertTrue(report.routing_ready)
        self.assertIn("clearance-1", report.routing["clearance_mm"].source_ids)
        self.assertIn("constraints.clearance-1.applicability", report.routing["clearance_mm"].evidence_paths)

    def test_conflicting_or_unresolved_rules_remain_non_usable(self):
        report = extract_design_constraints(board((
            rule("clearance-a", ConstraintKind.CLEARANCE, "clearance_mm", "0.15"),
            rule("clearance-b", ConstraintKind.CLEARANCE, "clearance_mm", "0.20"),
            rule("via-unknown", ConstraintKind.VIA, "via_diameter_mm", "0.2",
                 status=EvidenceStatus.UNKNOWN),
        )))

        self.assertEqual(report.routing["clearance_mm"].status, EvidenceStatus.CONFLICT)
        self.assertIsNone(report.routing["clearance_mm"].value)
        self.assertEqual(report.routing["via_diameter_mm"].status, EvidenceStatus.UNKNOWN)
        self.assertEqual(report.routing["via_clearance_mm"].reason_code,
                         "constraint_not_observed")
        self.assertNotIn("clearance_mm", report.routing_rule_facts())
        self.assertFalse(report.routing_ready)

    def test_absent_outline_and_minimum_width_are_not_promoted_to_defaults(self):
        report = extract_design_constraints(board((
            rule("width-min", ConstraintKind.WIDTH, "minimum_trace_width_mm", "0.12"),
        ), outline=False))

        self.assertEqual(report.placement["board_bounds"].reason_code, "board_outline_missing")
        self.assertEqual(report.routing["trace_width_mm"].status, EvidenceStatus.UNKNOWN)
        self.assertEqual(report.routing["minimum_trace_width_mm"].status, EvidenceStatus.OBSERVED)
        self.assertEqual(report.routing["minimum_trace_width_mm"].value, "0.12")
        self.assertEqual(report.routing_rule_facts(), {"minimum_trace_width_mm": "0.12"})
        self.assertFalse(report.routing_ready)
        self.assertEqual(report.unresolved_constraints, ())

    def test_minimum_width_bound_does_not_replace_observed_selected_width(self):
        report = extract_design_constraints(board((
            rule("width-global", ConstraintKind.WIDTH, "trace_width_mm", "0.20"),
            rule("width-min", ConstraintKind.WIDTH, "minimum_trace_width_mm", "0.12"),
            rule("width-min-stronger", ConstraintKind.WIDTH, "minimum_trace_width_mm", "0.15"),
        )))

        self.assertEqual(report.routing["trace_width_mm"].status, EvidenceStatus.OBSERVED)
        self.assertEqual(report.routing["trace_width_mm"].value, "0.2")
        self.assertEqual(report.routing["minimum_trace_width_mm"].value, "0.15")
        self.assertEqual(report.routing_rule_facts()["trace_width_mm"], "0.2")

    def test_net_scoped_hard_rule_blocks_board_wide_router_fallback(self):
        report = extract_design_constraints(board((
            rule("net-width", ConstraintKind.WIDTH, "trace_width_mm", "0.18",
                 applicability="net:USB_DP"),
        )))

        self.assertEqual(report.routing["trace_width_mm"].status, EvidenceStatus.UNKNOWN)
        self.assertEqual(report.routing["trace_width_mm"].reason_code, "applicable_constraint_unresolved")
        self.assertEqual(report.routing["trace_width_mm"].source_ids, ("net-width",))
        self.assertFalse(report.routing_ready)
        self.assertEqual(report.unresolved_constraints[0]["reason_code"], "constraint_net_identity_unobserved")

    def test_observed_per_net_routing_rules_are_preserved_and_aggregated_conservatively(self):
        nets = (
            Net("net:USB_DP", NativeIdentity("fixture", "net", "USB_DP"),
                observed("USB_DP", "nets.USB_DP.name"), (), Coverage(CoverageStatus.COMPLETE, 0, 0), (E,)),
            Net("net:USB_DN", NativeIdentity("fixture", "net", "USB_DN"),
                observed("USB_DN", "nets.USB_DN.name"), (), Coverage(CoverageStatus.COMPLETE, 0, 0), (E,)),
        )
        scoped_rules = []
        for net, width, clearance, via_diameter, via_clearance, via_drill in zip(
                nets, ("0.18", "0.12"), ("0.15", "0.25"), ("0.60", "0.80"),
                ("0.20", "0.35"), ("0.25", "0.30")):
            refs = net.name.evidence_refs
            for parameter, kind, value in (("trace_width_mm", ConstraintKind.WIDTH, width),
                                           ("clearance_mm", ConstraintKind.CLEARANCE, clearance),
                                           ("via_diameter_mm", ConstraintKind.VIA, via_diameter),
                                           ("via_clearance_mm", ConstraintKind.VIA, via_clearance),
                                           ("via_drill_mm", ConstraintKind.VIA, via_drill)):
                scoped_rules.append(Constraint(
                    parameter + "-" + net.net_id,
                    Fact(EvidenceStatus.OBSERVED, kind, refs),
                    Fact(EvidenceStatus.OBSERVED, {"parameter": parameter, "value": value, "unit": "mm"}, refs),
                    Fact(EvidenceStatus.OBSERVED, net.net_id, refs), refs,
                ))
        source = replace(board(scoped_rules), nets=nets)

        report = extract_design_constraints(source)

        self.assertEqual(report.routing["trace_width_mm"].status, EvidenceStatus.OBSERVED)
        self.assertEqual(report.routing["trace_width_mm"].value, "0.18")
        self.assertEqual(report.routing["clearance_mm"].value, "0.25")
        self.assertEqual(report.routing["via_diameter_mm"].value, "0.8")
        self.assertEqual(report.routing["via_clearance_mm"].value, "0.35")
        self.assertEqual(report.routing["via_drill_mm"].status, EvidenceStatus.UNKNOWN)
        self.assertEqual(report.routing_input_facts_for_net("net:USB_DP")["via_drill_mm"].value.value,
                         Decimal("0.25"))
        self.assertEqual(report.routing_input_facts_for_net("net:USB_DN")["via_drill_mm"].value.value,
                         Decimal("0.30"))
        self.assertEqual(report.routing_input_facts_for_net("net:USB_DP")["trace_width_mm"].value.value,
                         Decimal("0.18"))
        self.assertEqual(report.routing_input_facts_for_net("net:USB_DP")["clearance_mm"].value.value,
                         Decimal("0.15"))
        self.assertEqual(report.routing_input_facts_for_net("net:USB_DN")["trace_width_mm"].value.value,
                         Decimal("0.12"))
        self.assertEqual(report.routing_input_facts_for_net("net:USB_DN")["clearance_mm"].value.value,
                         Decimal("0.25"))
        self.assertEqual(report.routing_input_facts_for_net("net:USB_DP")["via_diameter_mm"].value.value,
                         Decimal("0.60"))
        self.assertEqual(report.routing_input_facts_for_net("net:USB_DN")["via_drill_mm"].value.value,
                         Decimal("0.30"))
        self.assertEqual(report.as_dict()["net_routing"]["net:USB_DP"]["trace_width_mm"]["value"],
                         "0.18")
        self.assertEqual(report.unresolved_constraints, ())

        global_rules = (
            rule("global-width", ConstraintKind.WIDTH, "trace_width_mm", "0.09", applicability="all_nets"),
            rule("global-clearance", ConstraintKind.CLEARANCE, "clearance_mm", "0.11", applicability="all_nets"),
            rule("global-via-diameter", ConstraintKind.VIA, "via_diameter_mm", "0.50", applicability="all_nets"),
            rule("global-via-clearance", ConstraintKind.VIA, "via_clearance_mm", "0.10", applicability="all_nets"),
            rule("global-via-drill", ConstraintKind.VIA, "via_drill_mm", "0.08", applicability="all_nets"),
        )
        all_constraints = (*scoped_rules, *global_rules)
        global_source = replace(source, constraints=all_constraints, coverage={
            **source.coverage,
            "constraints": Coverage(CoverageStatus.COMPLETE, len(all_constraints), len(all_constraints)),
        })
        global_report = extract_design_constraints(global_source)

        self.assertEqual(global_report.routing["trace_width_mm"].value, "0.09")
        self.assertEqual(global_report.routing["clearance_mm"].value, "0.11")
        self.assertEqual(global_report.routing["via_diameter_mm"].value, "0.5")
        self.assertEqual(global_report.routing["via_clearance_mm"].value, "0.1")
        self.assertEqual(global_report.routing["via_drill_mm"].value, "0.08")
        self.assertEqual(global_report.routing_input_facts_for_net("net:USB_DP")["trace_width_mm"].value.value,
                         Decimal("0.18"))

    def test_unresolved_board_width_rule_prevents_per_net_aggregate_fallback(self):
        net = Net("net:USB_DP", NativeIdentity("fixture", "net", "USB_DP"),
                  observed("USB_DP", "nets.USB_DP.name"), (), Coverage(CoverageStatus.COMPLETE, 0, 0), (E,))
        refs = net.name.evidence_refs
        scoped_rule = Constraint(
            "net-width-dp", Fact(EvidenceStatus.OBSERVED, ConstraintKind.WIDTH, refs),
            Fact(EvidenceStatus.OBSERVED, {"parameter": "trace_width_mm", "value": "0.18", "unit": "mm"}, refs),
            Fact(EvidenceStatus.OBSERVED, net.net_id, refs), refs,
        )
        source = replace(board((
            rule("width-min", ConstraintKind.WIDTH, "minimum_trace_width_mm", "0.08"), scoped_rule,
        )), nets=(
            net,
        ))

        report = extract_design_constraints(source)

        self.assertEqual(report.routing["trace_width_mm"].status, EvidenceStatus.OBSERVED)
        self.assertEqual(report.routing["trace_width_mm"].value, "0.18")
        self.assertEqual(report.routing["minimum_trace_width_mm"].value, "0.08")
        self.assertFalse(report.routing_ready)

    def test_net_scoped_rule_requires_same_capture_net_identity_evidence(self):
        net = Net("net:USB_DP", NativeIdentity("fixture", "net", "USB_DP"),
                  observed("USB_DP", "nets.USB_DP.name"), (), Coverage(CoverageStatus.COMPLETE, 0, 0), (E,))
        foreign_net_evidence = EvidenceRef(E.artifact_sha256, E.adapter_id, E.editor_version,
                                           E.capture_id, E.native_document, "nets.USB_DN.name")
        scoped_rule = Constraint(
            "net-width-dp", Fact(EvidenceStatus.OBSERVED, ConstraintKind.WIDTH, (E,)),
            Fact(EvidenceStatus.OBSERVED,
                 {"parameter": "trace_width_mm", "value": "0.18", "unit": "mm"}, (E,)),
            Fact(EvidenceStatus.OBSERVED, net.net_id, (foreign_net_evidence,)), (E,),
        )
        report = extract_design_constraints(replace(board((scoped_rule,)), nets=(net,)))

        self.assertEqual(report.routing["trace_width_mm"].status, EvidenceStatus.UNKNOWN)
        self.assertEqual(report.unresolved_constraints[0]["reason_code"], "constraint_net_evidence_unbound")


if __name__ == "__main__":
    unittest.main()
