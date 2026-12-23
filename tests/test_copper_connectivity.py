from dataclasses import replace
from decimal import Decimal
import unittest

from pcb_agent.core.copper_connectivity import analyze_copper_connectivity, analyze_routed_connectivity
from pcb_agent.core.model import EvidenceStatus
from pcb_agent.core.pcb_ir_v1 import (
    Board, BoardPrimitive, Component, CoordinateFrame, Coverage, CoverageStatus,
    EvidenceRef, Fact, FrameKind, Geometry, Layer, LengthUnit, Net, NetMember,
    NetMemberKind, NativeIdentity, NetReference, PadShape, PhysicalPad, Point2D,
    Pose2D, PrimitiveKind, Quantity, ShapeKind, Side,
)


def evidence(path, native_object_id=None):
    return EvidenceRef(
        "a" * 64, "lceda", "4.1.126", "capture-1",
        NativeIdentity("lceda", "pcb", "board-1"), path, native_object_id,
    )


def observed(value, path, native_object_id=None):
    return Fact(EvidenceStatus.OBSERVED, value, (evidence(path, native_object_id),), ())


def unknown(reason):
    return Fact(EvidenceStatus.UNKNOWN, None, (), (reason,))


def quantity(value):
    return Quantity(Decimal(str(value)), LengthUnit.MM)


def board_fixture(pads, tracks=(), layers=("F.Cu",), primitive_coverage=None):
    root = CoordinateFrame(
        "board-frame", FrameKind.BOARD, LengthUnit.MM,
        observed("right", "/frames/board/handedness"), None, None,
        (evidence("/frames/board"),),
    )
    board_layers = tuple(
        Layer(layer_id, observed(layer_id, f"/layers/{index}/name"),
              observed("copper", f"/layers/{index}/kind"),
              observed(True, f"/layers/{index}/copper"),
              observed(True, f"/layers/{index}/enabled"),
              observed(root.frame_id, f"/layers/{index}/frame"),
              (evidence(f"/layers/{index}"),))
        for index, layer_id in enumerate(layers)
    )
    components = []
    members = []
    for index, spec in enumerate(pads):
        component_id = f"component-{index}"
        pad_id = f"pad-{index}"
        position = Point2D(quantity(spec["x"]), quantity(spec["y"]), root.frame_id)
        pad = PhysicalPad(
            pad_id, observed(str(index + 1), f"/pads/{pad_id}/number", pad_id),
            observed(position, f"/pads/{pad_id}/position", pad_id),
            observed(Decimal(0), f"/pads/{pad_id}/angle", pad_id),
            observed(False, f"/pads/{pad_id}/mirror", pad_id),
            PadShape(
                observed(ShapeKind.CIRCLE, f"/pads/{pad_id}/shape", pad_id),
                observed(quantity(spec.get("diameter", "0.5")), f"/pads/{pad_id}/width", pad_id),
                observed(quantity(spec.get("diameter", "0.5")), f"/pads/{pad_id}/height", pad_id),
                unknown("corner_radius_not_applicable"),
                unknown("native_pad_hole_not_applicable"),
                observed({"native_hole_json": "null"}, f"/pads/{pad_id}/hole", pad_id),
            ),
            observed(NetReference(spec.get("net_id", "net-1")), f"/pads/{pad_id}/net", pad_id),
            observed(tuple(spec.get("layers", (layers[0],))), f"/pads/{pad_id}/layers", pad_id),
            observed(False, f"/pads/{pad_id}/plated", pad_id),
            (evidence(f"/pads/{pad_id}", pad_id),),
        )
        components.append(Component(
            component_id, NativeIdentity("lceda", "component", component_id),
            observed(f"U{index + 1}", f"/components/{component_id}/reference"),
            unknown("not_needed"), unknown("not_needed"), unknown("not_needed"),
            unknown("not_needed"),
            observed(Pose2D(position, Decimal(0), "counterclockwise_from_x",
                            observed(Side.TOP, f"/components/{component_id}/side"),
                            observed(False, f"/components/{component_id}/mirror")),
                     f"/components/{component_id}/pose"),
            observed(False, f"/components/{component_id}/locked"),
            observed(False, f"/components/{component_id}/fixed"), (), (pad,),
            {"pads": Coverage(CoverageStatus.COMPLETE, 1, 1)},
            (evidence(f"/components/{component_id}"),),
        ))
        members.append(NetMember(
            NetMemberKind.PHYSICAL_PAD, component_id, pad_id,
            (evidence(f"/nets/net-1/{pad_id}"),),
        ))

    primitives = []
    for index, spec in enumerate(tracks):
        primitive_id = spec.get("id", f"track-{index}")
        geometry = Geometry(
            ShapeKind.SEGMENT, root.frame_id,
            (Point2D(quantity(spec["start"][0]), quantity(spec["start"][1]), root.frame_id),
             Point2D(quantity(spec["end"][0]), quantity(spec["end"][1]), root.frame_id)),
            width=observed(quantity(spec.get("width", "0.2")), f"/primitives/{primitive_id}/width", primitive_id),
        )
        primitives.append(BoardPrimitive(
            primitive_id, PrimitiveKind.TRACK,
            observed(geometry, f"/primitives/{primitive_id}/geometry", primitive_id),
            observed((spec.get("layer", layers[0]),), f"/primitives/{primitive_id}/layers", primitive_id),
            observed(NetReference(spec.get("net_id", "net-1")), f"/primitives/{primitive_id}/net", primitive_id),
            (evidence(f"/primitives/{primitive_id}", primitive_id),),
        ))
    net = Net(
        "net-1", NativeIdentity("lceda", "net", "net-1"),
        observed("N1", "/nets/net-1/name"), tuple(members),
        Coverage(CoverageStatus.COMPLETE, len(members), len(members)),
        (evidence("/nets/net-1"),),
    )
    return Board(
        "board-1", NativeIdentity("lceda", "board", "board-1"),
        unknown("not_needed"), (), (root,), tuple(components), (net,), board_layers, (),
        tuple(primitives), (), (), (),
        {
            "frames": Coverage(CoverageStatus.COMPLETE, 1, 1),
            "layers": Coverage(CoverageStatus.COMPLETE, len(board_layers), len(board_layers)),
            "components": Coverage(CoverageStatus.COMPLETE, len(components), len(components)),
            "pads": Coverage(CoverageStatus.COMPLETE, len(pads), len(pads)),
            "nets": Coverage(CoverageStatus.COMPLETE, 1, 1),
            "primitives": primitive_coverage or Coverage(CoverageStatus.COMPLETE, len(primitives), len(primitives)),
        },
        (evidence("/board"),), differential_pairs=(),
    )


class CopperConnectivityTests(unittest.TestCase):
    @staticmethod
    def _analyze_pair(board, *, layer, route_status="routed", with_candidate=True):
        path = [{"x": 0, "y": 0, "layer": layer},
                {"x": 8, "y": 0, "layer": layer}]
        route = {
            "net_id": "net-1", "status": route_status, "ratline_id": "ratline-1",
            "start_pad_id": "pad-0", "end_pad_id": "pad-1",
            "path": path if route_status == "routed" else [], "vias": [],
        }
        operations = ([{
            "type": "track.create", "net_id": "net-1", "layer": layer,
            "start_mm": {"x": "0", "y": "0"},
            "end_mm": {"x": "2", "y": "0"}, "width_mm": "0.2",
        }] if with_candidate and route_status == "routed" else [])
        return analyze_routed_connectivity(
            board, [route], operations,
            grid_transform={"origin_mm": {"x": "0", "y": "0"},
                            "pitch_mm": "0.25",
                            "coordinate_status": "board_frame_grid_cell_centers"},
            selected_pairs=[{"ratline_id": "ratline-1", "net_id": "net-1",
                             "start_pad_id": "pad-0", "end_pad_id": "pad-1"}],
        )

    def test_track_width_tangent_to_two_pads_connects_net(self):
        board = board_fixture(
            [{"x": "0", "y": "0"}, {"x": "2", "y": "0"}],
            [{"start": ("0.25", "0"), "end": ("1.75", "0"), "width": "0.2"}],
        )
        result = analyze_copper_connectivity(board)
        self.assertEqual(result["status"], "pass")
        self.assertEqual(len(result["nets"][0]["observed_components"]), 1)

    def test_complete_copper_region_geometry_connects_same_net_pads(self):
        board = board_fixture([{"x": "0", "y": "0"}, {"x": "2", "y": "0"}])
        outer = tuple(Point2D(quantity(x), quantity(y), "board-frame")
                      for x, y in (("-1", "-1"), ("3", "-1"), ("3", "1"), ("-1", "1")))
        region_id = "copper-region-1"
        region = BoardPrimitive(
            region_id, PrimitiveKind.COPPER_REGION,
            observed(Geometry(ShapeKind.COPPER_REGION, "board-frame", outer,
                              holes=observed((), "/primitives/copper-region-1/holes")),
                     "/primitives/copper-region-1/geometry", region_id),
            observed(("F.Cu",), "/primitives/copper-region-1/layers", region_id),
            observed(NetReference("net-1"), "/primitives/copper-region-1/net", region_id),
            (evidence("/primitives/copper-region-1", region_id),),
            native_kind="Poured",
        )
        board = replace(board, primitives=(region,), coverage={
            **board.coverage, "primitives": Coverage(CoverageStatus.COMPLETE, 1, 1),
        })
        result = analyze_copper_connectivity(board)
        self.assertEqual(result["status"], "pass")
        self.assertEqual(result["nets"][0]["status"], "pass")
        self.assertTrue(any(row["kind"] == "copper_region" for row in result["nodes"]))

        pour_boundary = replace(region, native_kind="Pour")
        boundary_result = analyze_copper_connectivity(replace(board, primitives=(pour_boundary,)))
        self.assertEqual(boundary_result["status"], "unknown")
        self.assertIn("copper_region_fill_semantics_unknown",
                      boundary_result["nets"][0]["uncovered_reasons"])

        unknown_region = replace(region, geometry=observed(
            Geometry(ShapeKind.COPPER_REGION, "board-frame", outer,
                     holes=unknown("copper_region_holes_not_captured")),
            "/primitives/copper-region-1/geometry", region_id),
        )
        unknown_board = replace(board, primitives=(unknown_region,))
        unknown_result = analyze_copper_connectivity(unknown_board)
        self.assertEqual(unknown_result["status"], "unknown")
        self.assertIn("copper_region_holes_unknown",
                      unknown_result["nets"][0]["uncovered_reasons"])

        mixed_frame_outer = (*outer[:3], Point2D(quantity("-1"), quantity("1"), "other-frame"))
        mixed_frame_region = replace(region, geometry=observed(
            Geometry(ShapeKind.COPPER_REGION, "board-frame", mixed_frame_outer,
                     holes=observed((), "/primitives/copper-region-1/holes")),
            "/primitives/copper-region-1/geometry", region_id),
        )
        mixed_frame_result = analyze_copper_connectivity(replace(board, primitives=(mixed_frame_region,)))
        self.assertEqual(mixed_frame_result["status"], "unknown")
        self.assertIn("copper_region_point_frame_mismatch",
                      mixed_frame_result["nets"][0]["uncovered_reasons"])

    def test_overlapping_bounds_without_shape_contact_remain_disconnected(self):
        board = board_fixture([
            {"x": "0", "y": "0", "diameter": "2"},
            {"x": "1.5", "y": "1.5", "diameter": "2"},
        ])
        result = analyze_copper_connectivity(board)
        self.assertEqual(result["status"], "fail")
        self.assertEqual(len(result["nets"][0]["observed_components"]), 2)

    def test_contact_on_different_copper_layers_does_not_connect(self):
        board = board_fixture(
            [{"x": "0", "y": "0", "layers": ("F.Cu",)},
             {"x": "0", "y": "0", "layers": ("B.Cu",)}],
            layers=("F.Cu", "B.Cu"),
        )
        result = analyze_copper_connectivity(board)
        self.assertEqual(result["status"], "fail")
        self.assertEqual(len(result["nets"][0]["observed_components"]), 2)

    def test_candidate_track_is_independent_derived_node(self):
        board = board_fixture([{"x": "0", "y": "0"}, {"x": "2", "y": "0"}])
        result = analyze_copper_connectivity(board, [{
            "type": "track.create", "net_id": "net-1", "layer": "F.Cu",
            "start_mm": {"x": "0.25", "y": "0"},
            "end_mm": {"x": "1.75", "y": "0"}, "width_mm": "0.2",
        }])
        self.assertEqual(result["observed_status"], "fail")
        self.assertEqual(result["candidate_status"], "pass")
        candidate_node = next(node for node in result["nodes"]
                              if node["node_id"] == "candidate:000000")
        self.assertEqual(candidate_node["source_status"], "derived")

    def test_through_via_candidate_bridges_layers_through_annular_copper(self):
        board = board_fixture(
            [{"x": "0", "y": "0", "layers": ("F.Cu",)},
             {"x": "2", "y": "0", "layers": ("B.Cu",)}],
            [{"start": ("0.25", "0"), "end": ("1", "0"),
              "layer": "F.Cu", "width": "0.2"},
             {"start": ("1", "0"), "end": ("1.75", "0"),
              "layer": "B.Cu", "width": "0.2"}],
            layers=("F.Cu", "B.Cu"),
        )
        result = analyze_copper_connectivity(board, [{
            "type": "via.candidate", "net_id": "net-1", "via_type": "through",
            "center_mm": {"x": "1", "y": "0"},
            "from_layer": "F.Cu", "to_layer": "B.Cu",
            "diameter_mm": "0.4", "drill_mm": "0.2",
        }])
        self.assertEqual(result["observed_status"], "fail")
        self.assertEqual(result["candidate_status"], "pass")
        self.assertEqual(len(result["nets"][0]["components"]), 1)

    def test_candidate_track_entirely_inside_via_drill_does_not_connect(self):
        board = board_fixture(
            [{"x": "0", "y": "0", "layers": ("F.Cu",)},
             {"x": "3", "y": "0", "layers": ("B.Cu",)}],
            layers=("F.Cu", "B.Cu"),
        )
        result = analyze_copper_connectivity(board, [
            {"type": "via.candidate", "net_id": "net-1", "via_type": "through",
             "center_mm": {"x": "1.5", "y": "0"},
             "from_layer": "F.Cu", "to_layer": "B.Cu",
             "diameter_mm": "0.4", "drill_mm": "0.3"},
            {"type": "track.create", "net_id": "net-1", "layer": "F.Cu",
             "start_mm": {"x": "1.48", "y": "0"},
             "end_mm": {"x": "1.52", "y": "0"}, "width_mm": "0.05"},
        ])
        components = result["nets"][0]["components"]
        via_component = next(group for group in components if "candidate:000000" in group)
        track_component = next(group for group in components if "candidate:000001" in group)
        self.assertNotEqual(via_component, track_component)

    def test_incomplete_primitive_coverage_returns_unknown(self):
        board = board_fixture(
            [{"x": "0", "y": "0"}, {"x": "2", "y": "0"}],
            primitive_coverage=Coverage(CoverageStatus.PARTIAL, 1, 0, "record_omitted"),
        )
        result = analyze_copper_connectivity(board)
        self.assertEqual(result["status"], "unknown")
        self.assertIn("primitives_coverage_incomplete", result["nets"][0]["uncovered_reasons"])

    def test_observed_via_without_typed_drill_keeps_net_unknown(self):
        board = board_fixture(
            [{"x": "0", "y": "0"}, {"x": "2", "y": "0"}],
            layers=("F.Cu", "B.Cu"),
        )
        via = BoardPrimitive(
            "via-1", PrimitiveKind.VIA,
            observed(Geometry(ShapeKind.VIA, "board-frame",
                              center=observed(Point2D(quantity("1"), quantity("0"), "board-frame"),
                                              "/vias/via-1/center", "via-1"),
                              radius=observed(quantity("0.2"), "/vias/via-1/radius", "via-1")),
                     "/vias/via-1/geometry", "via-1"),
            observed(("F.Cu", "B.Cu"), "/vias/via-1/layers", "via-1"),
            observed(NetReference("net-1"), "/vias/via-1/net", "via-1"),
            (evidence("/vias/via-1", "via-1"),),
        )
        result = analyze_copper_connectivity(replace(board, primitives=(via,), coverage={
            **board.coverage, "primitives": Coverage(CoverageStatus.COMPLETE, 1, 1),
        }))
        self.assertEqual(result["status"], "unknown")
        self.assertIn("via_drill_not_typed_in_pcb_ir", result["nets"][0]["uncovered_reasons"])

    def test_disconnected_candidate_does_not_pass_on_legacy_copper_alone(self):
        board = board_fixture(
            [{"x": "0", "y": "0"}, {"x": "2", "y": "0"}],
            [{"start": ("0", "0"), "end": ("2", "0"),
              "layer": "F.Cu", "width": "0.2"}],
            layers=("F.Cu", "B.Cu"),
        )
        result = self._analyze_pair(board, layer="B.Cu")
        pair = result["selected_pairs"][0]
        self.assertEqual(pair["status"], "fail")
        self.assertFalse(pair["candidate_route_used"])

    def test_scoped_candidate_route_connects_selected_pad_pair(self):
        board = board_fixture([{"x": "0", "y": "0"}, {"x": "2", "y": "0"}])
        result = self._analyze_pair(board, layer="F.Cu")
        self.assertEqual(result["scope"], "selected_ratline_pairs")
        self.assertEqual(result["status"], "pass")
        self.assertEqual(len(result["selected_pairs"]), 1)
        self.assertEqual(result["selected_pairs"][0]["status"], "pass")

    def test_missing_routed_row_and_candidate_are_unknown(self):
        board = board_fixture([{"x": "0", "y": "0"}, {"x": "2", "y": "0"}])
        result = self._analyze_pair(board, layer="F.Cu", route_status="unrouted",
                                    with_candidate=False)
        self.assertEqual(result["selected_pairs"][0]["status"], "unknown")
        self.assertIn("selected_pair_route_not_routed",
                      result["selected_pairs"][0]["uncovered_reasons"])


if __name__ == "__main__":
    unittest.main()
