from dataclasses import replace
from decimal import Decimal
import unittest
from unittest.mock import patch

from tests.test_pcb_ir_v1 import ADAPTER, evidence, observed, project_fixture, quantity, unknown

from pcb_agent.core.pcb_ir_v1 import (
    AdapterVersion, AffineTransform2D, CoordinateFrame, Coverage, CoverageStatus, FrameKind,
    Geometry, Handedness, LengthUnit, Point2D, PrimitiveKind, ShapeKind, build_ir,
)
from pcb_agent.core.placement import optimize_placement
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


def board_ir_with_obstacles(*obstacles, base_ir=None):
    ir = base_ir or rectangle_board_ir()
    board = ir.project.boards[0]
    primitives = (board.primitives[0], *obstacles)
    board = replace(board, primitives=primitives, coverage={
        **board.coverage,
        "primitives": Coverage(CoverageStatus.COMPLETE, len(primitives), len(primitives)),
    })
    return build_ir(replace(ir.project, boards=(board,)), ir.adapter)


class PlacementFromIrTests(unittest.TestCase):
    def _optimize(self, ir):
        envelope = FootprintEnvelope(
            "FOOTPRINT-NATIVE-1", observed(quantity("2.0")), observed(quantity("1.0")),
        )
        return optimize_ir_placement(
            ir, "BOARD-1", {envelope.footprint_id: envelope},
            grid_pitch="1", clearance="0.25", edge_clearance="0.5",
            allowed_rotations={"U1": (0, 90, 180, 270)},
        )

    def _assert_placement_avoids_bounds(self, result, bounds):
        self.assertEqual(result["status"], "candidate")
        placement = result["candidate"]["placements"][0]
        center_x = Decimal(placement["center"]["x"])
        center_y = Decimal(placement["center"]["y"])
        half_width = Decimal(placement["envelope"]["width"]) / 2
        half_height = Decimal(placement["envelope"]["height"]) / 2
        left, bottom = center_x - half_width, center_y - half_height
        right, top = center_x + half_width, center_y + half_height
        x0, y0, x1, y1 = map(Decimal, bounds)
        self.assertTrue(right <= x0 or left >= x1 or top <= y0 or bottom >= y1)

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

    def test_complete_concave_board_outline_and_holes_produce_a_safe_candidate(self):
        ir = rectangle_board_ir()
        board = ir.project.boards[0]
        outline_geometry_evidence = evidence(
            "PCB", "OUTLINE-1", "/boards/BOARD-1/primitives/OUTLINE-1/geometry",
        )
        outline_holes_evidence = evidence(
            "PCB", "OUTLINE-1", "/boards/BOARD-1/primitives/OUTLINE-1/geometry/holes",
        )
        hole_rings = ((Point2D(quantity("15"), quantity("5"), "BOARD-FRAME"),
                       Point2D(quantity("17"), quantity("5"), "BOARD-FRAME"),
                       Point2D(quantity("17"), quantity("7"), "BOARD-FRAME"),
                       Point2D(quantity("15"), quantity("7"), "BOARD-FRAME")),)
        outline_geometry = Geometry(
            ShapeKind.POLYGON, "BOARD-FRAME",
            (Point2D(quantity("0"), quantity("0"), "BOARD-FRAME"),
             Point2D(quantity("20"), quantity("0"), "BOARD-FRAME"),
             Point2D(quantity("20"), quantity("10"), "BOARD-FRAME"),
             Point2D(quantity("12"), quantity("10"), "BOARD-FRAME"),
             Point2D(quantity("12"), quantity("4"), "BOARD-FRAME"),
             Point2D(quantity("8"), quantity("4"), "BOARD-FRAME"),
             Point2D(quantity("8"), quantity("10"), "BOARD-FRAME"),
             Point2D(quantity("0"), quantity("10"), "BOARD-FRAME")),
            holes=observed(hole_rings, outline_holes_evidence),
        )
        outline = replace(
            board.primitives[0],
            geometry=observed(outline_geometry, outline_geometry_evidence),
        )
        cutout_geometry_evidence = evidence(
            "PCB", "CUTOUT-1", "/boards/BOARD-1/primitives/CUTOUT-1/geometry",
        )
        cutout_holes_evidence = evidence(
            "PCB", "CUTOUT-1", "/boards/BOARD-1/primitives/CUTOUT-1/geometry/holes",
        )
        cutout_geometry = Geometry(
            ShapeKind.POLYGON, "BOARD-FRAME",
            (Point2D(quantity("2"), quantity("7"), "BOARD-FRAME"),
             Point2D(quantity("3"), quantity("7"), "BOARD-FRAME"),
             Point2D(quantity("3"), quantity("8"), "BOARD-FRAME"),
             Point2D(quantity("2"), quantity("8"), "BOARD-FRAME")),
            holes=observed((), cutout_holes_evidence),
        )
        cutout = replace(
            board.primitives[0], primitive_id="CUTOUT-1", kind=PrimitiveKind.CUTOUT,
            geometry=observed(cutout_geometry, cutout_geometry_evidence),
        )
        hole_geometry_evidence = evidence(
            "PCB", "HOLE-1", "/boards/BOARD-1/primitives/HOLE-1/geometry",
        )
        hole = replace(
            board.primitives[0], primitive_id="HOLE-1", kind=PrimitiveKind.HOLE,
            geometry=observed(Geometry(
                ShapeKind.CIRCLE, "BOARD-FRAME",
                center=observed(Point2D(quantity("16"), quantity("8"), "BOARD-FRAME")),
                radius=observed(quantity("0.4")),
            ), hole_geometry_evidence),
        )
        track_geometry_evidence = evidence(
            "PCB", "TRACK-1", "/boards/BOARD-1/primitives/TRACK-1/geometry",
        )
        track_layer_evidence = evidence(
            "PCB", "TRACK-1", "/boards/BOARD-1/primitives/TRACK-1/layer_ids",
        )
        track = replace(
            board.primitives[0], primitive_id="TRACK-1", kind=PrimitiveKind.TRACK,
            geometry=observed(Geometry(
                ShapeKind.SEGMENT, "BOARD-FRAME",
                (Point2D(quantity("2"), quantity("2"), "BOARD-FRAME"),
                 Point2D(quantity("5"), quantity("2"), "BOARD-FRAME")),
                width=observed(quantity("0.2")),
            ), track_geometry_evidence),
            layer_ids=observed(("TOP-CU",), track_layer_evidence),
        )
        base_ir = build_ir(replace(ir.project, boards=(replace(board, primitives=(outline,)),)), ir.adapter)
        ir = board_ir_with_obstacles(cutout, hole, track, base_ir=base_ir)

        result = self._optimize(ir)

        self.assertEqual(result["status"], "candidate")
        placement = result["candidate"]["placements"][0]
        center_x = Decimal(placement["center"]["x"])
        center_y = Decimal(placement["center"]["y"])
        half_width = Decimal(placement["envelope"]["width"]) / 2 + Decimal("0.5")
        half_height = Decimal(placement["envelope"]["height"]) / 2 + Decimal("0.5")
        left, right = center_x - half_width, center_x + half_width
        bottom, top = center_y - half_height, center_y + half_height
        self.assertTrue(right <= 8 or left >= 12 or top <= 4)
        self.assertTrue(right < 15 or left > 17 or top < 5 or bottom > 7)
        source_fields = {item["field_path"] for item in result["source_evidence"]}
        self.assertTrue({
            "/boards/BOARD-1/primitives/OUTLINE-1/geometry",
            "/boards/BOARD-1/primitives/OUTLINE-1/geometry/holes",
            "/boards/BOARD-1/primitives/CUTOUT-1/geometry",
            "/boards/BOARD-1/primitives/CUTOUT-1/geometry/holes",
            "/boards/BOARD-1/primitives/HOLE-1/geometry",
            "/boards/BOARD-1/primitives/TRACK-1/geometry",
            "/boards/BOARD-1/primitives/TRACK-1/layer_ids",
        }.issubset(source_fields))

    def test_incomplete_board_outline_holes_remain_blocked(self):
        ir = rectangle_board_ir()
        board = ir.project.boards[0]
        outline = replace(board.primitives[0], geometry=observed(Geometry(
            ShapeKind.POLYGON, "BOARD-FRAME",
            (Point2D(quantity("0"), quantity("0"), "BOARD-FRAME"),
             Point2D(quantity("20"), quantity("0"), "BOARD-FRAME"),
             Point2D(quantity("20"), quantity("10"), "BOARD-FRAME"),
             Point2D(quantity("0"), quantity("10"), "BOARD-FRAME")),
            holes=unknown("holes_not_captured"),
        )))
        ir = build_ir(replace(ir.project, boards=(replace(board, primitives=(outline,)),)), ir.adapter)

        result = self._optimize(ir)

        self.assertEqual(result["status"], "blocked")
        self.assertEqual(result["reason_code"], "placement_ir_invalid")
        self.assertEqual(result["design_writes"], 0)

    def test_board_outline_hole_outside_outer_ring_remains_blocked(self):
        ir = rectangle_board_ir()
        board = ir.project.boards[0]
        outline = replace(board.primitives[0], geometry=observed(Geometry(
            ShapeKind.POLYGON, "BOARD-FRAME",
            (Point2D(quantity("0"), quantity("0"), "BOARD-FRAME"),
             Point2D(quantity("20"), quantity("0"), "BOARD-FRAME"),
             Point2D(quantity("20"), quantity("10"), "BOARD-FRAME"),
             Point2D(quantity("0"), quantity("10"), "BOARD-FRAME")),
            holes=observed(((Point2D(quantity("19"), quantity("4"), "BOARD-FRAME"),
                             Point2D(quantity("21"), quantity("4"), "BOARD-FRAME"),
                             Point2D(quantity("21"), quantity("6"), "BOARD-FRAME"),
                             Point2D(quantity("19"), quantity("6"), "BOARD-FRAME")),)),
        )))
        ir = build_ir(replace(ir.project, boards=(replace(board, primitives=(outline,)),)), ir.adapter)

        result = self._optimize(ir)

        self.assertEqual(result["status"], "blocked")
        self.assertEqual(result["reason_code"], "placement_ir_invalid")
        self.assertEqual(result["design_writes"], 0)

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

    def test_observed_circle_hole_blocks_its_conservative_millimeter_bounds(self):
        base_ir = rectangle_board_ir()
        outline = base_ir.project.boards[0].primitives[0]
        hole = replace(
            outline, primitive_id="HOLE-1", kind=PrimitiveKind.HOLE,
            geometry=observed(Geometry(
                ShapeKind.CIRCLE, "BOARD-FRAME",
                center=observed(Point2D(quantity("10"), quantity("5"), "BOARD-FRAME")),
                radius=observed(quantity("1.27")),
            )),
        )

        result = self._optimize(board_ir_with_obstacles(hole))

        self._assert_placement_avoids_bounds(result, ("8.73", "3.73", "11.27", "6.27"))
        self.assertIn("AABB", result["limitations"][-1])

    def test_observed_polygon_cutout_blocks_its_outer_bounds(self):
        base_ir = rectangle_board_ir()
        outline = base_ir.project.boards[0].primitives[0]
        def mm(value):
            return quantity(value)

        cutout = replace(
            outline, primitive_id="CUTOUT-1", kind=PrimitiveKind.CUTOUT,
            geometry=observed(Geometry(
                ShapeKind.POLYGON, "BOARD-FRAME",
                (Point2D(mm("7.62"), mm("2.54"), "BOARD-FRAME"),
                 Point2D(mm("12.7"), mm("2.54"), "BOARD-FRAME"),
                 Point2D(mm("12.7"), mm("7.62"), "BOARD-FRAME"),
                 Point2D(mm("7.62"), mm("7.62"), "BOARD-FRAME")),
                holes=observed(()),
            )),
        )

        result = self._optimize(board_ir_with_obstacles(cutout))

        self._assert_placement_avoids_bounds(result, ("7.62", "2.54", "12.7", "7.62"))

    def test_observed_polygon_keepout_blocks_its_conservative_outer_bounds(self):
        base_ir = rectangle_board_ir()
        outline = base_ir.project.boards[0].primitives[0]
        keepout = replace(
            outline, primitive_id="KEEPOUT-1", kind=PrimitiveKind.KEEPOUT,
            geometry=observed(Geometry(
                ShapeKind.POLYGON, "BOARD-FRAME",
                (Point2D(quantity("7.62"), quantity("2.54"), "BOARD-FRAME"),
                 Point2D(quantity("12.7"), quantity("2.54"), "BOARD-FRAME"),
                 Point2D(quantity("12.7"), quantity("7.62"), "BOARD-FRAME"),
                 Point2D(quantity("7.62"), quantity("7.62"), "BOARD-FRAME")),
                holes=observed(()),
            )),
        )

        result = self._optimize(board_ir_with_obstacles(keepout))

        self._assert_placement_avoids_bounds(result, ("7.62", "2.54", "12.7", "7.62"))

    def test_unknown_internal_obstacle_still_blocks(self):
        base_ir = rectangle_board_ir()
        outline = base_ir.project.boards[0].primitives[0]
        hole = replace(
            outline, primitive_id="HOLE-UNKNOWN", kind=PrimitiveKind.HOLE,
            geometry=unknown("api_field_unavailable"),
        )

        result = self._optimize(board_ir_with_obstacles(hole))

        self.assertEqual(result["status"], "blocked")
        self.assertEqual(result["reason_code"], "placement_internal_obstacle_unsupported")
        self.assertEqual(result["design_writes"], 0)

    def test_observed_copper_shapes_block_conservative_bounds(self):
        base_ir = rectangle_board_ir()
        outline = base_ir.project.boards[0].primitives[0]

        def copper_primitive(primitive_id, kind, geometry):
            return replace(
                outline, primitive_id=primitive_id, kind=kind, geometry=observed(geometry),
                layer_ids=observed(("TOP-CU",)),
            )

        cases = (
            (copper_primitive(
                "TRACK-1", PrimitiveKind.TRACK,
                Geometry(ShapeKind.SEGMENT, "BOARD-FRAME",
                         (Point2D(quantity("3"), quantity("5"), "BOARD-FRAME"),
                          Point2D(quantity("9"), quantity("5"), "BOARD-FRAME")),
                         width=observed(quantity("1"))),
            ), ("2.5", "4.5", "9.5", "5.5")),
            (copper_primitive(
                "ARC-1", PrimitiveKind.ARC,
                Geometry(ShapeKind.ARC, "BOARD-FRAME",
                         (Point2D(quantity("11.5"), quantity("5"), "BOARD-FRAME"),
                          Point2D(quantity("10"), quantity("6.5"), "BOARD-FRAME")),
                         center=observed(Point2D(quantity("10"), quantity("5"), "BOARD-FRAME")),
                         width=observed(quantity("1")), radius=observed(quantity("1.5"))),
            ), ("8", "3", "12", "7")),
            (copper_primitive(
                "VIA-1", PrimitiveKind.VIA,
                Geometry(ShapeKind.VIA, "BOARD-FRAME",
                         center=observed(Point2D(quantity("4"), quantity("3"), "BOARD-FRAME")),
                         radius=observed(quantity("1"))),
            ), ("3", "2", "5", "4")),
            (copper_primitive(
                "COPPER-1", PrimitiveKind.COPPER_REGION,
                Geometry(ShapeKind.POLYGON, "BOARD-FRAME",
                         (Point2D(quantity("14"), quantity("2"), "BOARD-FRAME"),
                          Point2D(quantity("17"), quantity("2"), "BOARD-FRAME"),
                          Point2D(quantity("17"), quantity("6"), "BOARD-FRAME"),
                          Point2D(quantity("14"), quantity("6"), "BOARD-FRAME")),
                         holes=observed(())),
            ), ("14", "2", "17", "6")),
        )
        for primitive, bounds in cases:
            with self.subTest(primitive=primitive.kind.value):
                result = self._optimize(board_ir_with_obstacles(primitive))
                self._assert_placement_avoids_bounds(result, bounds)

    def test_copper_geometry_in_observed_child_frame_transforms_to_board(self):
        base_ir = rectangle_board_ir()
        board = base_ir.project.boards[0]
        local_frame = CoordinateFrame(
            "COPPER-FRAME", FrameKind.FOOTPRINT_LOCAL, LengthUnit.MM, observed(Handedness.RIGHT),
            "BOARD-FRAME", observed(AffineTransform2D(
                (Decimal("1"), Decimal("0"), Decimal("0"), Decimal("1")),
                quantity("5"), quantity("0"),
            )), board.frames[0].evidence_refs,
        )
        board = replace(board, frames=(*board.frames, local_frame), coverage={
            **board.coverage, "frames": Coverage(CoverageStatus.COMPLETE, 3, 3),
        })
        transformed_ir = build_ir(replace(base_ir.project, boards=(board,)), base_ir.adapter)
        outline = board.primitives[0]
        track = replace(
            outline, primitive_id="TRACK-LOCAL", kind=PrimitiveKind.TRACK,
            layer_ids=observed(("TOP-CU",)),
            geometry=observed(Geometry(
                ShapeKind.SEGMENT, "COPPER-FRAME",
                (Point2D(quantity("0"), quantity("5"), "COPPER-FRAME"),
                 Point2D(quantity("10"), quantity("5"), "COPPER-FRAME")),
                width=observed(quantity("1")),
            )),
        )

        result = self._optimize(board_ir_with_obstacles(track, base_ir=transformed_ir))

        self._assert_placement_avoids_bounds(result, ("4.5", "4.5", "15.5", "5.5"))

    def test_polygon_keepout_in_child_frame_transforms_to_board(self):
        base_ir = rectangle_board_ir()
        board = base_ir.project.boards[0]
        board_frame_path = "/boards/BOARD-1/frames/BOARD-FRAME"
        board_frame = replace(
            board.frames[0],
            handedness=observed(
                Handedness.RIGHT,
                evidence("PCB", "BOARD-FRAME", f"{board_frame_path}/handedness"),
            ),
            evidence_refs=(evidence("PCB", "BOARD-FRAME", board_frame_path),),
        )
        frame_path = "/boards/BOARD-1/frames/REGION-FRAME"
        parent_path = "/boards/BOARD-1/frames/REGION-PARENT"
        parent_frame = CoordinateFrame(
            "REGION-PARENT", FrameKind.FOOTPRINT_LOCAL, LengthUnit.MM,
            observed(Handedness.RIGHT, evidence("PCB", "REGION-PARENT", f"{parent_path}/handedness")),
            "BOARD-FRAME", observed(AffineTransform2D(
                (Decimal("1"), Decimal("0"), Decimal("0"), Decimal("1")),
                quantity("2"), quantity("0"),
            ), evidence("PCB", "REGION-PARENT", f"{parent_path}/to_parent")),
            (evidence("PCB", "REGION-PARENT", parent_path),),
        )
        local_frame = CoordinateFrame(
            "REGION-FRAME", FrameKind.FOOTPRINT_LOCAL, LengthUnit.MM,
            observed(Handedness.RIGHT, evidence("PCB", "REGION-FRAME", f"{frame_path}/handedness")),
            "REGION-PARENT", observed(AffineTransform2D(
                (Decimal("1"), Decimal("0"), Decimal("0"), Decimal("1")),
                quantity("5"), quantity("0"),
            ), evidence("PCB", "REGION-FRAME", f"{frame_path}/to_parent")),
            (evidence("PCB", "REGION-FRAME", frame_path),),
        )
        board = replace(board, frames=(board_frame, *board.frames[1:], parent_frame, local_frame), coverage={
            **board.coverage, "frames": Coverage(CoverageStatus.COMPLETE, 4, 4),
        })
        local_ir = build_ir(replace(base_ir.project, boards=(board,)), base_ir.adapter)
        primitive = replace(
            board.primitives[0], primitive_id="KEEPOUT-LOCAL", kind=PrimitiveKind.KEEPOUT,
            geometry=observed(Geometry(
                ShapeKind.POLYGON, "REGION-FRAME",
                (Point2D(quantity("2"), quantity("2"), "REGION-FRAME"),
                 Point2D(quantity("4"), quantity("2"), "REGION-FRAME"),
                 Point2D(quantity("4"), quantity("4"), "REGION-FRAME"),
                 Point2D(quantity("2"), quantity("4"), "REGION-FRAME")),
                holes=observed(()),
            )),
        )

        with patch(
            "pcb_agent.core.placement_from_ir.optimize_placement", wraps=optimize_placement,
        ) as placement_optimizer:
            result = self._optimize(board_ir_with_obstacles(primitive, base_ir=local_ir))

        self._assert_placement_avoids_bounds(result, ("9", "2", "11", "4"))
        keepouts = placement_optimizer.call_args.args[0]["keepouts"]
        self.assertEqual(len(keepouts), 1)
        bounds = keepouts[0]["bounds_mm"]
        self.assertEqual(
            {key: Decimal(value) for key, value in bounds.items()},
            {"min_x": Decimal("9"), "min_y": Decimal("2"),
             "max_x": Decimal("11"), "max_y": Decimal("4")},
        )
        source_fields = {item["field_path"] for item in result["source_evidence"]}
        self.assertTrue({
            board_frame_path,
            f"{board_frame_path}/handedness",
            parent_path,
            f"{parent_path}/handedness",
            f"{parent_path}/to_parent",
            frame_path,
            f"{frame_path}/handedness",
            f"{frame_path}/to_parent",
        }.issubset(source_fields))

    def test_known_non_copper_layer_is_ignored_and_unknown_layer_blocks(self):
        base_ir = rectangle_board_ir()
        board = base_ir.project.boards[0]
        silkscreen = replace(
            board.layers[0], layer_id="TOP-SILK", name=observed("Top silkscreen"),
            kind=observed("silkscreen"), copper=observed(False),
        )
        board = replace(board, layers=(*board.layers, silkscreen), coverage={
            **board.coverage, "layers": Coverage(CoverageStatus.COMPLETE, 2, 2),
        })
        non_copper_ir = build_ir(replace(base_ir.project, boards=(board,)), base_ir.adapter)
        outline = board.primitives[0]
        non_copper_track = replace(
            outline, primitive_id="SILK-TRACK", kind=PrimitiveKind.TRACK,
            layer_ids=observed(("TOP-SILK",), evidence(
                "PCB", "SILK-TRACK", "/boards/BOARD-1/primitives/SILK-TRACK/layer_ids",
            )), geometry=unknown("geometry_not_captured"),
        )
        skipped = self._optimize(board_ir_with_obstacles(non_copper_track, base_ir=non_copper_ir))
        self.assertEqual(skipped["status"], "candidate")
        self.assertIn(
            "/boards/BOARD-1/primitives/SILK-TRACK/layer_ids",
            {item["field_path"] for item in skipped["source_evidence"]},
        )

        copper_track = replace(
            non_copper_track, primitive_id="COPPER-LAYER-UNKNOWN",
            layer_ids=unknown("layer_mapping_unavailable"),
        )
        blocked = self._optimize(board_ir_with_obstacles(copper_track))
        self.assertEqual(blocked["status"], "blocked")
        self.assertEqual(blocked["reason_code"], "placement_copper_layer_unknown")


if __name__ == "__main__":
    unittest.main()
