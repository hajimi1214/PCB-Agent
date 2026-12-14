from dataclasses import replace
from decimal import Decimal
import unittest

from tests.test_pcb_ir_v1 import ADAPTER, observed, project_fixture, quantity

from pcb_agent.core.pcb_ir_v1 import (
    AdapterVersion, Coverage, CoverageStatus, Geometry, Point2D, ShapeKind, build_ir,
)
from pcb_agent.core.placement_from_ir import FootprintEnvelope, optimize_ir_placement


def rectangle_board_ir():
    project = project_fixture()
    board = project.boards[0]
    outline = replace(
        board.primitives[0],
        geometry=observed(Geometry(
            ShapeKind.POLYGON,
            "BOARD-FRAME",
            (
                Point2D(quantity("0"), quantity("0"), "BOARD-FRAME"),
                Point2D(quantity("20"), quantity("0"), "BOARD-FRAME"),
                Point2D(quantity("20"), quantity("10"), "BOARD-FRAME"),
                Point2D(quantity("0"), quantity("10"), "BOARD-FRAME"),
            ),
            holes=observed(()),
        )),
    )
    board = replace(board, primitives=(outline,))
    return build_ir(replace(project, boards=(board,)), AdapterVersion(ADAPTER, "4.1.126", "4.1.126", "1.6.31"))


class PlacementFromIrTests(unittest.TestCase):
    def test_observed_board_and_footprint_facts_produce_candidate(self):
        ir = rectangle_board_ir()
        envelope = FootprintEnvelope("FOOTPRINT-NATIVE-1", observed(quantity("2.0")), observed(quantity("1.0")))

        result = optimize_ir_placement(
            ir,
            "BOARD-1",
            {envelope.footprint_id: envelope},
            grid_pitch="1",
            clearance="0.25",
            edge_clearance="0.5",
            allowed_rotations={"U1": (0, 90, 180, 270)},
        )

        self.assertEqual(result["status"], "candidate")
        self.assertEqual(result["schema"], "pcb-agent-ir-placement/1")
        self.assertFalse(result["eda_written"])
        self.assertFalse(result["drc_verified"])
        placement = result["candidate"]["placements"][0]
        self.assertEqual(placement["reference"], "U1")
        self.assertEqual(placement["envelope"], {"width": "2.0", "height": "1.0", "unit": "mm"})
        self.assertEqual(placement["center"]["frame_id"], "BOARD-FRAME")
        self.assertGreater(len(result["source_evidence"]), 0)

    def test_missing_package_envelope_blocks_instead_of_using_pad_extents(self):
        result = optimize_ir_placement(
            rectangle_board_ir(),
            "BOARD-1",
            {},
            grid_pitch="1",
            clearance="0.25",
            edge_clearance="0.5",
            allowed_rotations={"U1": (0, 90)},
        )

        self.assertEqual(result["status"], "blocked")
        self.assertEqual(result["reason_code"], "placement_component_facts_incomplete")
        self.assertIn("component_envelope_unknown", {item["reason_code"] for item in result["unresolved"]})
        self.assertIsNone(result["candidate"])
        self.assertEqual(result["design_writes"], 0)

    def test_unknown_outline_does_not_create_a_board_rectangle(self):
        ir = rectangle_board_ir()
        board = replace(ir.project.boards[0], primitives=(), coverage={
            **ir.project.boards[0].coverage,
            "primitives": Coverage(CoverageStatus.COMPLETE, 0, 0),
        })
        project = replace(ir.project, boards=(board,))
        ir = build_ir(project, ir.adapter)
        envelope = FootprintEnvelope("FOOTPRINT-NATIVE-1", observed(quantity("2")), observed(quantity("1")))

        result = optimize_ir_placement(
            ir,
            "BOARD-1",
            {envelope.footprint_id: envelope},
            grid_pitch=Decimal("1"),
            clearance=Decimal("0.25"),
            edge_clearance=Decimal("0.5"),
            allowed_rotations={"U1": (0, 90)},
        )

        self.assertEqual(result["status"], "blocked")
        self.assertEqual(result["reason_code"], "placement_board_outline_unknown")


if __name__ == "__main__":
    unittest.main()
