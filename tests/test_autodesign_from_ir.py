from dataclasses import replace
from decimal import Decimal
import unittest

from pcb_agent.core.autodesign import run_autodesign
from pcb_agent.core.autodesign_from_ir import AutodesignIrError, build_autodesign_problem
from pcb_agent.core.placement_from_ir import FootprintEnvelope
from pcb_agent.core.pcb_ir_v1 import NativeIdentity, PadShape, ShapeKind
from tests.test_routing_from_ir import board_fixture, global_rules, observed, q


def ir_board_and_rules():
    board = board_fixture()
    envelopes = {}
    components = []
    pad_kinds = {}
    rotations = {}
    for component in board.components:
        reference = component.reference.value
        footprint_id = f"footprint-{reference}"
        pad = component.pads[0]
        pad = replace(pad, shape=PadShape(
            observed(ShapeKind.CIRCLE), observed(q("0.4")), observed(q("0.4")),
            pad.shape.corner_radius, pad.shape.hole_diameter, pad.shape.opaque_payload,
        ))
        component = replace(
            component,
            footprint_identity=observed(NativeIdentity("lceda", "footprint", footprint_id)),
            pads=(pad,),
        )
        components.append(component)
        envelopes[footprint_id] = FootprintEnvelope(
            footprint_id, observed(q("1"), f"/footprints/{footprint_id}/width"),
            observed(q("1"), f"/footprints/{footprint_id}/height"),
        )
        pad_kinds[pad.pad_id] = observed("smd", f"/pads/{pad.pad_id}/kind")
        rotations[reference] = [0, 90, 180, 270]
    board = replace(board, components=tuple(components))
    rules = {
        **global_rules(),
        "edge_clearance_mm": observed(q("0.3"), "/rules/edge_clearance"),
        "footprint_envelopes": envelopes,
        "allowed_rotations": rotations,
        "pad_kinds_by_id": pad_kinds,
        "allowed_layers_by_net": {"net-1": ["F.Cu"]},
        "max_vias_by_net": {"net-1": 0},
    }
    return board, rules


class AutodesignFromIrTests(unittest.TestCase):
    def test_observed_ir_and_explicit_envelopes_build_supported_problem(self):
        board, rules = ir_board_and_rules()

        problem = build_autodesign_problem(board, rules, "0.5")

        self.assertEqual(problem["placement"]["board"], {
            "board_id": "board-1", "frame_id": "board-frame", "unit": "mm",
            "x": "0", "y": "0", "width": "10", "height": "6",
        })
        self.assertEqual([pad["id"] for pad in problem["pads"]], ["pad-1", "pad-2"])
        self.assertTrue(all(pad["shape"] == "circle" and pad["kind"] == "smd" for pad in problem["pads"]))
        self.assertEqual(problem["nets"], [{"id": "net-1", "pad_ids": ["pad-1", "pad-2"],
                                             "allowed_layers": ["F.Cu"], "max_vias": 0}])
        self.assertEqual(problem["routing"]["existing_copper"], "empty")
        self.assertEqual(problem["routing"]["grid_pitch_mm"], "0.5")
        self.assertEqual(problem["placement"]["components"][0]["width"], "1")
        result = run_autodesign(problem)
        self.assertEqual(result["chosen"]["routing_status"], "routed")
        self.assertEqual(result["chosen"]["independent_verification_status"], "pass")
        self.assertFalse(result["eda_written"])

    def test_missing_footprint_envelope_fails_instead_of_using_pad_extents(self):
        board, rules = ir_board_and_rules()
        rules["footprint_envelopes"] = {}

        with self.assertRaises(AutodesignIrError) as error:
            build_autodesign_problem(board, rules, Decimal("1"))

        self.assertEqual(error.exception.code, "autodesign_ir_component_envelope_unknown")


if __name__ == "__main__":
    unittest.main()
