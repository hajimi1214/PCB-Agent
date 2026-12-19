from __future__ import annotations

import unittest
from decimal import Decimal

from pcb_agent.core.model import EvidenceStatus
from pcb_agent.core.pcb_ir_v1 import (
    Board,
    BoardPrimitive,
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
        self.assertEqual(report.routing["trace_width_mm"].reason_code, "applicable_constraint_unresolved")
        self.assertEqual(report.routing_rule_facts(), {})
        self.assertFalse(report.routing_ready)
        self.assertEqual(report.unresolved_constraints[0]["reason_code"],
                         "constraint_parameter_unsupported")
        self.assertEqual(report.unresolved_constraints[0]["constraint_id"], "width-min")

    def test_unrecognized_applicable_width_parameter_blocks_observed_global_width(self):
        report = extract_design_constraints(board((
            rule("width-global", ConstraintKind.WIDTH, "trace_width_mm", "0.20"),
            rule("width-min", ConstraintKind.WIDTH, "minimum_trace_width_mm", "0.12"),
        )))

        self.assertEqual(report.routing["trace_width_mm"].status, EvidenceStatus.UNKNOWN)
        self.assertEqual(report.routing["trace_width_mm"].reason_code, "applicable_constraint_unresolved")
        self.assertEqual(set(report.routing["trace_width_mm"].source_ids), {"width-global", "width-min"})
        self.assertNotIn("trace_width_mm", report.routing_rule_facts())

    def test_net_scoped_hard_rule_blocks_board_wide_router_fallback(self):
        report = extract_design_constraints(board((
            rule("net-width", ConstraintKind.WIDTH, "trace_width_mm", "0.18",
                 applicability="net:USB_DP"),
        )))

        self.assertEqual(report.routing["trace_width_mm"].status, EvidenceStatus.UNKNOWN)
        self.assertEqual(report.routing["trace_width_mm"].reason_code, "applicable_constraint_unresolved")
        self.assertEqual(report.routing["trace_width_mm"].source_ids, ("net-width",))
        self.assertFalse(report.routing_ready)
        self.assertEqual(report.unresolved_constraints[0]["reason_code"], "constraint_applicability_unsupported")


if __name__ == "__main__":
    unittest.main()
