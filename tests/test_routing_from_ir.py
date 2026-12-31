from dataclasses import replace
from decimal import Decimal
from fractions import Fraction
import hashlib
import contextlib
import io
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from pcb_agent.__main__ import main
from pcb_agent.core.geometry import convert
from pcb_agent.core.model import EvidenceStatus
from pcb_agent.core.design_constraints import extract_design_constraints
from pcb_agent.core.pcb_ir_v1 import (
    AdapterVersion, AffineTransform2D, Board, BoardPrimitive, Component, Constraint, ConstraintKind, CoordinateFrame, Coverage,
    CoverageStatus, EvidenceRef, Fact, FrameKind, Geometry, Handedness, Layer,
    DifferentialPair, LengthUnit, Net, NetMember, NetMemberKind, NativeIdentity, NetReference, Pin,
    PadShape, PhysicalPad, Point2D, Pose2D, PrimitiveKind, Quantity, ShapeKind, Side, build_ir, to_dict,
)
from pcb_agent.core.routing_from_ir import (
    RoutingIrError, _require_supported_pad_attachment, _route_candidate_operations, build_routing_problem,
    decode_routing_ir_request, route_board_ir,
)
from tests.test_pcb_ir_v1 import project_fixture


def evidence(path="/synthetic", native_object_id=None):
    return EvidenceRef("a" * 64, "lceda", "4.1.126", "capture-1",
                       NativeIdentity("lceda", "pcb", "board-1"), path, native_object_id)


def observed(value, path="/synthetic", native_object_id=None):
    return Fact(EvidenceStatus.OBSERVED, value, (evidence(path, native_object_id),), ())


def unknown(reason):
    return Fact(EvidenceStatus.UNKNOWN, None, (), (reason,))


def q(value):
    return Quantity(Decimal(value), LengthUnit.MM)


def board_fixture(pad_positions=("2", "8")):
    board_identity = NativeIdentity("lceda", "board", "board-1")
    root = CoordinateFrame("board-frame", FrameKind.BOARD, LengthUnit.MM,
                           observed(Handedness.RIGHT, "/frames/board/handedness"), None, None,
                           (evidence("/frames/board"),))
    components = []
    frames = [root]
    pads = []
    members = []
    for index, x in enumerate(pad_positions, start=1):
        component_id, frame_id, pad_id = f"component-{index}", f"footprint-{index}", f"pad-{index}"
        pad_path = f"/pads/{pad_id}"
        frames.append(CoordinateFrame(
            frame_id, FrameKind.FOOTPRINT_LOCAL, LengthUnit.MM,
            observed(Handedness.RIGHT, f"/frames/{frame_id}/handedness"),
            root.frame_id,
            observed(AffineTransform2D((Decimal(1), Decimal(0), Decimal(0), Decimal(1)), q(x), q("3")),
                     f"/frames/{frame_id}/transform"),
            (evidence(f"/frames/{frame_id}"),),
        ))
        pose = Pose2D(Point2D(q(x), q("3"), root.frame_id), Decimal(0), "counterclockwise_from_x",
                      observed(Side.TOP), observed(False))
        pad = PhysicalPad(
            pad_id=pad_id, pad_number=observed("1", f"{pad_path}/number", pad_id),
            local_position=observed(Point2D(q("0"), q("0"), frame_id), f"{pad_path}/position", pad_id),
            local_angle_degrees=observed(Decimal(0), f"{pad_path}/angle", pad_id),
            mirrored_x=observed(False, f"{pad_path}/mirror", pad_id),
            shape=PadShape(observed(ShapeKind.RECTANGLE, f"{pad_path}/shape", pad_id),
                           observed(q("0.8"), f"{pad_path}/width", pad_id),
                           observed(q("0.8"), f"{pad_path}/height", pad_id),
                           unknown("corner_radius_not_needed_for_conservative_bound"),
                           unknown("native_pad_hole_not_applicable"),
                           observed({"native_hole_json": "null"}, f"{pad_path}/shape", pad_id)),
            net_id=observed(NetReference("net-1"), f"{pad_path}/net", pad_id),
            layer_ids=observed(("layer-fcu",), f"{pad_path}/layers", pad_id),
            plated=observed(False, f"{pad_path}/plated", pad_id),
            evidence_refs=(evidence(pad_path, pad_id),),
        )
        pads.append(pad)
        components.append(Component(
            component_id=component_id, identity=NativeIdentity("lceda", "component", component_id),
            reference=observed(f"U{index}"), schematic_component_id=unknown("no_schematic"),
            symbol_identity=unknown("no_symbol"), device_identity=unknown("no_device"),
            footprint_identity=unknown("no_footprint_definition"), pose=observed(pose),
            locked=observed(False), fixed=observed(False), pins=(), pads=(pad,),
            coverage={"pins": Coverage(CoverageStatus.COMPLETE, 0, 0),
                      "pads": Coverage(CoverageStatus.COMPLETE, 1, 1)},
            evidence_refs=(evidence(f"/components/{component_id}"),),
        ))
        members.append(NetMember(NetMemberKind.PHYSICAL_PAD, component_id, pad_id,
                                 (evidence(f"/nets/net-1/{pad_id}"),)))

    layer = Layer("layer-fcu", observed("F.Cu"), observed("copper"), observed(True), observed(True),
                  observed(root.frame_id), (evidence("/layers/fcu"),))
    outline_geometry = Geometry(
        ShapeKind.POLYGON, root.frame_id,
        (Point2D(q("0"), q("0"), root.frame_id), Point2D(q("10"), q("0"), root.frame_id),
         Point2D(q("10"), q("6"), root.frame_id), Point2D(q("0"), q("6"), root.frame_id)),
        holes=observed((), "/outline/holes"),
    )
    outline = BoardPrimitive("outline-1", PrimitiveKind.BOARD_OUTLINE, observed(outline_geometry),
                             unknown("outline_layer_not_needed_for_routing_bounds"),
                             unknown("outline_has_no_net"), (evidence("/outline"),))
    net = Net("net-1", NativeIdentity("synthetic", "net", "net-1"), observed("N1"),
              tuple(members), Coverage(CoverageStatus.COMPLETE, len(members), len(members)),
              (evidence("/nets/net-1"),))
    return Board(
        board_id="board-1", identity=board_identity, pcb_document=unknown("synthetic_board"),
        schematic_document_ids=(), frames=tuple(frames), components=tuple(components), nets=(net,),
        layers=(layer,), stackup=(), primitives=(outline,), bindings=(), no_connects=(), constraints=(),
        coverage={
            "frames": Coverage(CoverageStatus.COMPLETE, len(frames), len(frames)),
            "stackup": Coverage(CoverageStatus.COMPLETE, 0, 0),
            "primitives": Coverage(CoverageStatus.COMPLETE, 1, 1),
            "layers": Coverage(CoverageStatus.COMPLETE, 1, 1),
            "components": Coverage(CoverageStatus.COMPLETE, len(components), len(components)),
            "nets": Coverage(CoverageStatus.COMPLETE, 1, 1),
            "pads": Coverage(CoverageStatus.COMPLETE, len(pads), len(pads)),
            "bindings": Coverage(CoverageStatus.COMPLETE, 0, 0),
            "no_connects": Coverage(CoverageStatus.COMPLETE, 0, 0),
            "constraints": Coverage(CoverageStatus.COMPLETE, 0, 0),
            "differential_pairs": Coverage(CoverageStatus.COMPLETE, 0, 0),
        }, evidence_refs=(evidence("/board"),), differential_pairs=(),
    )


def board_with_two_nets():
    board = board_fixture(("1", "2", "7", "8"))
    components = []
    net_members = {"net-1": [], "net-2": []}
    for index, component in enumerate(board.components, start=1):
        pad = component.pads[0]
        net_id = "net-1" if index <= 2 else "net-2"
        pad = replace(pad, net_id=observed(NetReference(net_id), f"/pads/{pad.pad_id}/net", pad.pad_id))
        components.append(replace(component, pads=(pad,)))
        net_members[net_id].append(NetMember(
            NetMemberKind.PHYSICAL_PAD, component.component_id, pad.pad_id,
            (evidence(f"/nets/{net_id}/{pad.pad_id}"),),
        ))
    first_net = replace(
        board.nets[0], members=tuple(net_members["net-1"]),
        member_coverage=Coverage(CoverageStatus.COMPLETE, 2, 2),
    )
    second_net = Net(
        "net-2", NativeIdentity("synthetic", "net", "net-2"), observed("N2", "/nets/net-2/name"),
        tuple(net_members["net-2"]), Coverage(CoverageStatus.COMPLETE, 2, 2),
        (evidence("/nets/net-2"),),
    )
    return replace(board, components=tuple(components), nets=(first_net, second_net), coverage={
        **board.coverage, "nets": Coverage(CoverageStatus.COMPLETE, 2, 2),
    })


def differential_pair_board(negative_y="4", negative_reversed=False):
    board = board_with_two_nets()
    positions = {
        "footprint-1": ("2", "2"),
        "footprint-2": ("8", "2"),
        "footprint-3": ("2", negative_y),
        "footprint-4": ("8", negative_y),
    }
    frames = []
    for frame in board.frames:
        if frame.frame_id not in positions:
            frames.append(frame)
            continue
        x, y = positions[frame.frame_id]
        frames.append(replace(
            frame,
            to_parent=observed(
                AffineTransform2D((Decimal(1), Decimal(0), Decimal(0), Decimal(1)),
                                  q(x), q(y)),
                f"/frames/{frame.frame_id}/transform",
            ),
        ))
    components = []
    for index, component in enumerate(board.components, start=1):
        x, y = positions[f"footprint-{index}"]
        components.append(replace(
            component,
            pose=observed(
                replace(component.pose.value, position=Point2D(q(x), q(y), "board-frame")),
                f"/components/{component.component_id}/pose", component.component_id,
            ),
        ))
    pair = DifferentialPair(
        "pair-usb", observed("USB", "/differential_pairs/pair-usb/name"),
        observed(NetReference("net-1"), "/differential_pairs/pair-usb/positive_net_id"),
        observed(NetReference("net-2"), "/differential_pairs/pair-usb/negative_net_id"),
        (evidence("/differential_pairs/pair-usb"),),
    )
    nets = board.nets
    if negative_reversed:
        nets = (nets[0], replace(nets[1], members=tuple(reversed(nets[1].members))))
    return replace(board, frames=tuple(frames), components=tuple(components), nets=nets,
                   differential_pairs=(pair,), coverage={
        **board.coverage, "differential_pairs": Coverage(CoverageStatus.COMPLETE, 1, 1),
    })


def ratline_ready_board(board):
    nets = []
    for index, net in enumerate(board.nets):
        source = evidence(f"/details/nets/{index}/name")
        nets.append(replace(
            net,
            identity=NativeIdentity("lceda", "pcb_net_name", f"net:{net.name.value}"),
            name=Fact(EvidenceStatus.OBSERVED, net.name.value, (source,), ()),
            evidence_refs=(source,),
        ))
    return replace(
        board,
        pcb_document=observed(NativeIdentity("lceda", "pcb", "board-1"), "/board"),
        nets=tuple(nets), evidence_refs=(evidence("/board"),),
    )


def ratline_capture_for(pairs):
    canonical_pairs = json.dumps(pairs, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    return {
        "pcb_capture_sha256": "a" * 64,
        "pair_set_sha256": hashlib.sha256(canonical_pairs.encode("utf-8")).hexdigest(),
    }


def ratline_tht_board():
    board = board_fixture()
    components = []
    for component in board.components:
        pad = component.pads[0]
        pad_path = f"/pads/{pad.pad_id}"
        shape = replace(
            pad.shape,
            kind=observed(ShapeKind.CIRCLE, f"{pad_path}/shape", pad.pad_id),
            width=observed(q("1.5"), f"{pad_path}/width", pad.pad_id),
            height=observed(q("1.5"), f"{pad_path}/height", pad.pad_id),
            hole_diameter=observed(q("0.2"), f"{pad_path}/hole_diameter", pad.pad_id),
            opaque_payload=observed({
                "native_hole_json": '["ROUND","0.2"]', "native_hole_unit": "mm",
            }, f"{pad_path}/shape", pad.pad_id),
        )
        tht_pad = replace(
            pad, shape=shape,
            plated=observed(True, f"{pad_path}/plated", pad.pad_id),
            raw_hole_offset_x=observed(Decimal(0), f"{pad_path}/hole_offset_x", pad.pad_id),
            raw_hole_offset_y=observed(Decimal(0), f"{pad_path}/hole_offset_y", pad.pad_id),
        )
        components.append(replace(component, pads=(tht_pad,)))
    return ratline_ready_board(replace(board, components=tuple(components)))


def global_rules():
    return {
        "trace_width_mm": observed(q("0.10"), "/rules/trace_width"),
        "clearance_mm": observed(q("0.10"), "/rules/clearance"),
        "via_diameter_mm": observed(q("0.20"), "/rules/via_diameter"),
        "via_clearance_mm": observed(q("0.10"), "/rules/via_clearance"),
    }


def constrained_board():
    board = board_fixture()
    definitions = (
        ("clearance", ConstraintKind.CLEARANCE, "clearance_mm", "0.10"),
        ("trace-width", ConstraintKind.WIDTH, "trace_width_mm", "0.10"),
        ("via-diameter", ConstraintKind.VIA, "via_diameter_mm", "0.20"),
        ("via-clearance", ConstraintKind.VIA, "via_clearance_mm", "0.10"),
        ("edge-clearance", ConstraintKind.MECHANICAL, "edge_clearance_mm", "0.30"),
    )
    constraints = tuple(Constraint(
        constraint_id,
        observed(kind, f"/constraints/{constraint_id}/kind"),
        observed({"parameter": parameter, "value": value, "unit": "mm"},
                 f"/constraints/{constraint_id}/value"),
        observed("board", f"/constraints/{constraint_id}/applicability"),
        (evidence(f"/constraints/{constraint_id}"),),
    ) for constraint_id, kind, parameter, value in definitions)
    coverage = dict(board.coverage)
    coverage["constraints"] = Coverage(CoverageStatus.COMPLETE, len(constraints), len(constraints))
    return replace(board, constraints=constraints, coverage=coverage)


class RoutingFromIrTests(unittest.TestCase):
    def test_net_specific_rules_do_not_replace_global_defaults_for_other_nets(self):
        board = board_with_two_nets()
        nets_by_id = {net.net_id: net for net in board.nets}

        def captured(constraint_id, kind, parameter, value, applicability):
            scoped_refs = (() if not applicability.startswith("net:") else
                           nets_by_id[applicability[len("net:"):]].name.evidence_refs)
            refs = (evidence(f"/constraints/{constraint_id}"), *scoped_refs)
            return Constraint(
                constraint_id,
                Fact(EvidenceStatus.OBSERVED, kind, refs),
                Fact(EvidenceStatus.OBSERVED, {"parameter": parameter, "value": value, "unit": "mm"}, refs),
                Fact(EvidenceStatus.OBSERVED, applicability, refs), refs,
            )

        definitions = (
            ("width-global", ConstraintKind.WIDTH, "trace_width_mm", "0.10", "all_nets"),
            ("clearance-global", ConstraintKind.CLEARANCE, "clearance_mm", "0.12", "all_nets"),
            ("via-diameter-global", ConstraintKind.VIA, "via_diameter_mm", "0.60", "all_nets"),
            ("via-clearance-global", ConstraintKind.VIA, "via_clearance_mm", "0.10", "all_nets"),
            ("via-drill-global", ConstraintKind.VIA, "via_drill_mm", "0.08", "all_nets"),
            ("edge-global", ConstraintKind.MECHANICAL, "edge_clearance_mm", "0.30", "board"),
            ("width-net-1", ConstraintKind.WIDTH, "trace_width_mm", "0.20", "net:net-1"),
            ("clearance-net-1", ConstraintKind.CLEARANCE, "clearance_mm", "0.20", "net:net-1"),
            ("via-diameter-net-1", ConstraintKind.VIA, "via_diameter_mm", "0.40", "net:net-1"),
            ("via-clearance-net-1", ConstraintKind.VIA, "via_clearance_mm", "0.05", "net:net-1"),
            ("via-drill-net-1", ConstraintKind.VIA, "via_drill_mm", "0.20", "net:net-1"),
        )
        constraints = tuple(captured(*row) for row in definitions)
        board = replace(board, constraints=constraints, coverage={
            **board.coverage,
            "constraints": Coverage(CoverageStatus.COMPLETE, len(constraints), len(constraints)),
        })

        problem, _ = build_routing_problem(board, grid_pitch_mm="0.5", rules=None)

        self.assertEqual(problem["rules"]["trace_width_mm"], "0.1")
        self.assertEqual(problem["rules"]["via_diameter_mm"], "0.6")
        self.assertEqual(problem["rules"]["via_drill_mm"], "0.08")
        nets = {row["id"]: row for row in problem["nets"]}
        self.assertEqual({key: nets["net-1"][key] for key in
                          ("trace_width_mm", "clearance_mm", "via_diameter_mm",
                           "via_clearance_mm", "via_drill_mm")},
                         {"trace_width_mm": "0.2", "clearance_mm": "0.3", "via_diameter_mm": "0.4",
                          "via_clearance_mm": "0.3", "via_drill_mm": "0.2"})
        self.assertEqual({key: nets["net-2"][key] for key in
                          ("trace_width_mm", "clearance_mm", "via_diameter_mm",
                           "via_clearance_mm", "via_drill_mm")},
                         {"trace_width_mm": "0.1", "clearance_mm": "0.3", "via_diameter_mm": "0.6",
                          "via_clearance_mm": "0.3", "via_drill_mm": "0.08"})

    def test_per_net_routing_rules_reach_router_and_candidate_operations(self):
        board = board_with_two_nets()
        definitions = (
            ("clearance", ConstraintKind.CLEARANCE, "clearance_mm", "0.10", "all_nets"),
            ("via-diameter", ConstraintKind.VIA, "via_diameter_mm", "0.60", "all_nets"),
            ("via-clearance", ConstraintKind.VIA, "via_clearance_mm", "0.10", "all_nets"),
            ("via-drill", ConstraintKind.VIA, "via_drill_mm", "0.50", "all_nets"),
            ("edge-clearance", ConstraintKind.MECHANICAL, "edge_clearance_mm", "0.30", "board"),
            ("width-net-1", ConstraintKind.WIDTH, "trace_width_mm", "0.20", "net:net-1"),
            ("width-net-2", ConstraintKind.WIDTH, "trace_width_mm", "0.10", "net:net-2"),
            ("clearance-net-1", ConstraintKind.CLEARANCE, "clearance_mm", "0.05", "net:net-1"),
            ("clearance-net-2", ConstraintKind.CLEARANCE, "clearance_mm", "0.45", "net:net-2"),
            ("via-diameter-net-1", ConstraintKind.VIA, "via_diameter_mm", "0.40", "net:net-1"),
            ("via-diameter-net-2", ConstraintKind.VIA, "via_diameter_mm", "0.60", "net:net-2"),
            ("via-clearance-net-1", ConstraintKind.VIA, "via_clearance_mm", "0.05", "net:net-1"),
            ("via-clearance-net-2", ConstraintKind.VIA, "via_clearance_mm", "0.45", "net:net-2"),
            ("via-drill-net-1", ConstraintKind.VIA, "via_drill_mm", "0.10", "net:net-1"),
            ("via-drill-net-2", ConstraintKind.VIA, "via_drill_mm", "0.20", "net:net-2"),
        )
        nets_by_id = {net.net_id: net for net in board.nets}
        constraints = tuple(Constraint(
            constraint_id,
            Fact(EvidenceStatus.OBSERVED, kind, (evidence(f"/constraints/{constraint_id}/kind"),
                 *(nets_by_id[applicability[len("net:"):]].name.evidence_refs if applicability.startswith("net:") else ()))),
            Fact(EvidenceStatus.OBSERVED, {"parameter": parameter, "value": value, "unit": "mm"},
                 (evidence(f"/constraints/{constraint_id}/value"),
                  *(nets_by_id[applicability[len("net:"):]].name.evidence_refs if applicability.startswith("net:") else ()))),
            Fact(EvidenceStatus.OBSERVED, applicability,
                 (evidence(f"/constraints/{constraint_id}/applicability"),
                  *(nets_by_id[applicability[len("net:"):]].name.evidence_refs if applicability.startswith("net:") else ()))),
            (evidence(f"/constraints/{constraint_id}"),
             *(nets_by_id[applicability[len("net:"):]].name.evidence_refs if applicability.startswith("net:") else ())),
        ) for constraint_id, kind, parameter, value, applicability in definitions)
        coverage = {**board.coverage,
                    "constraints": Coverage(CoverageStatus.COMPLETE, len(constraints), len(constraints))}
        board = replace(board, constraints=constraints, coverage=coverage)

        problem, provenance = build_routing_problem(board, grid_pitch_mm="0.5", rules=None)
        self.assertEqual({row["id"]: row["trace_width_mm"] for row in problem["nets"]},
                         {"net-1": "0.2", "net-2": "0.1"})
        self.assertEqual({row["id"]: row["clearance_mm"] for row in problem["nets"]},
                         {"net-1": "0.3", "net-2": "0.45"})
        self.assertEqual({row["id"]: row["via_diameter_mm"] for row in problem["nets"]},
                         {"net-1": "0.4", "net-2": "0.6"})
        self.assertEqual({row["id"]: row["via_clearance_mm"] for row in problem["nets"]},
                         {"net-1": "0.3", "net-2": "0.45"})
        self.assertEqual({row["id"]: row["via_drill_mm"] for row in problem["nets"]},
                         {"net-1": "0.1", "net-2": "0.2"})
        result = route_board_ir(board, grid_pitch_mm="0.5")
        self.assertEqual(result["status"], "candidate")
        candidate_clearances = {row["net_id"]: row["clearance_mm"] for row in result["routes"]}
        self.assertEqual(candidate_clearances, {"net-1": "0.3", "net-2": "0.45"})
        candidate_via_sizes = {row["net_id"]: (row["via_diameter_mm"], row["via_clearance_mm"],
                                                row["via_drill_mm"]) for row in result["routes"]}
        self.assertEqual(candidate_via_sizes, {"net-1": ("0.4", "0.3", "0.1"),
                                               "net-2": ("0.6", "0.45", "0.2")})
        via_routes = [{"net_id": net_id, "status": "routed",
                       "path": [{"x": 0, "y": 0, "layer": "F.Cu"},
                                {"x": 0, "y": 0, "layer": "B.Cu"}],
                       "vias": [{"x": 0, "y": 0, "from_layer": "F.Cu", "to_layer": "B.Cu"}],
                       "via_diameter_mm": diameter, "via_drill_mm": drill}
                      for net_id, (diameter, _, drill) in candidate_via_sizes.items()]
        _, via_operations = _route_candidate_operations(via_routes, problem, provenance)
        self.assertEqual({operation["net_id"]: (operation["diameter_mm"], operation["drill_mm"])
                          for operation in via_operations},
                         {"net-1": ("0.4", "0.1"), "net-2": ("0.6", "0.2")})
        without_net_drills = tuple(row for row in board.constraints
                                   if row.constraint_id not in {"via-drill-net-1", "via-drill-net-2"})
        invalid_fallback_board = replace(board, constraints=without_net_drills, coverage={
            **board.coverage,
            "constraints": Coverage(CoverageStatus.COMPLETE, len(without_net_drills), len(without_net_drills)),
        })
        with self.assertRaisesRegex(RoutingIrError, "routing_ir_via_drill_value_invalid"):
            build_routing_problem(invalid_fallback_board, grid_pitch_mm="0.5", rules=None)
        candidate_widths = {
            row["net_id"]: row["width_mm"] for row in result["candidate_operations"]
            if row["type"] == "track.create"
        }
        self.assertEqual(candidate_widths, {"net-1": "0.2", "net-2": "0.1"})

    def test_via_candidates_without_observed_drill_are_partial_not_complete(self):
        board = board_with_two_nets()
        rules = {
            "trace_width_mm": observed(q("0.2"), "/rules/width"),
            "clearance_mm": observed(q("0.1"), "/rules/clearance"),
            "via_diameter_mm": observed(q("0.6"), "/rules/via_diameter"),
            "via_clearance_mm": observed(q("0.1"), "/rules/via_clearance"),
        }

        def routed_with_unknown_drill(payload):
            net = payload["nets"][0]
            start = net["start"]
            end = net["end"]
            start_layer = sorted(start["layers"])[0]
            via_layer = "B.Cu" if start_layer != "B.Cu" else "F.Cu"
            via = {"x": start["x"], "y": start["y"],
                   "from_layer": start_layer, "to_layer": via_layer}
            return {"routes": [{
                "net_id": net["id"], "status": "routed",
                "path": [{"x": start["x"], "y": start["y"], "layer": start_layer},
                         {"x": start["x"], "y": start["y"], "layer": via_layer},
                         {"x": end["x"], "y": end["y"], "layer": via_layer}],
                "vias": [via], "via_diameter_mm": net.get("via_diameter_mm", payload["rules"]["via_diameter_mm"]),
                "via_clearance_mm": net.get("via_clearance_mm", payload["rules"]["via_clearance_mm"]),
                "cost": {"via_count": 1, "length_mm_estimate": "1"},
            }]}

        with patch("pcb_agent.core.routing_from_ir.route_board", side_effect=routed_with_unknown_drill), \
             patch("pcb_agent.core.routing_from_ir.verify_route_candidate",
                   return_value={"status": "pass", "diagnostics": []}), \
             patch("pcb_agent.core.routing_from_ir.analyze_routed_connectivity",
                   return_value={"candidate_status": "pass", "nets": [{"status": "pass"}, {"status": "pass"}],
                                 "uncovered_reasons": []}):
            result = route_board_ir(board, grid_pitch_mm="0.5", rules=rules)

        self.assertEqual(result["independent_grid_verification"], "pass")
        self.assertEqual(result["via_geometry"], {
            "status": "unknown", "candidate_count": 2, "unknown_drill_count": 2,
        })
        self.assertEqual(result["status"], "partial_candidate")
        self.assertTrue(all(operation["drill_mm"] is None for operation in result["candidate_operations"]
                            if operation["type"] == "via.candidate"))

    def test_routing_request_decoder_binds_board_and_rejects_invalid_pitch(self):
        model = build_ir(
            project_fixture(), AdapterVersion("lceda", "4.1.126", "4.1.126", "1.6.31"),
        )
        board = model.project.boards[0]
        request = {
            "pcb_ir": to_dict(model), "board_id": board.board_id,
            "grid_pitch_mm": "0.25", "rules": {},
        }

        decoded_board, rules, pitch = decode_routing_ir_request(request)
        self.assertEqual(decoded_board.board_id, board.board_id)
        self.assertEqual(rules, {})
        self.assertEqual(pitch, Decimal("0.25"))

        with self.assertRaises(RoutingIrError) as invalid_pitch:
            decode_routing_ir_request({**request, "grid_pitch_mm": "not-a-number"})
        self.assertEqual(invalid_pitch.exception.code, "routing_ir_rules_invalid")

    def test_pad_attachment_requires_one_common_exact_source(self):
        board = board_fixture()
        components = list(board.components)
        component = components[0]
        pad = component.pads[0]
        board_source = evidence(f"/pads/{pad.pad_id}")
        foreign_source = replace(
            evidence(f"/pads/{pad.pad_id}/other-board"),
            native_document=NativeIdentity("lceda", "pcb", "board-2"),
        )
        shape = replace(
            pad.shape, kind=observed(ShapeKind.CIRCLE), width=observed(q("0.4")),
            height=observed(q("0.4")),
            hole_diameter=Fact(EvidenceStatus.OBSERVED, q("0.2"), (foreign_source,), ()),
            opaque_payload=Fact(EvidenceStatus.OBSERVED,
                                {"native_hole_json": '["ROUND",7.874015748031496]'},
                                (foreign_source,), ()),
        )
        pad = replace(
            pad, shape=shape, plated=Fact(EvidenceStatus.OBSERVED, True, (board_source,), ()),
            evidence_refs=(board_source, foreign_source),
        )
        components[0] = replace(component, pads=(pad,))
        board = replace(board, components=tuple(components))

        with self.assertRaises(RoutingIrError) as error:
            build_routing_problem(board, grid_pitch_mm="0.5", rules=global_rules(),
                                  allow_annular_pad_terminals=True)

        self.assertEqual(error.exception.code, "routing_ir_pad_evidence_target_mismatch")

    def test_pad_facts_with_pairwise_identity_matches_but_no_common_source_fail(self):
        board = board_fixture()
        components = list(board.components)
        component = components[0]
        pad = component.pads[0]
        source_a = evidence(f"/pads/{pad.pad_id}/source-a")
        source_b = replace(source_a, capture_id="capture-2")
        source_c = replace(source_a, capture_id="capture-3")
        shape = replace(
            pad.shape, kind=observed(ShapeKind.CIRCLE), width=observed(q("0.4")),
            height=observed(q("0.4")),
            hole_diameter=Fact(EvidenceStatus.OBSERVED, q("0.2"), (source_c,), ()),
            opaque_payload=Fact(EvidenceStatus.OBSERVED,
                                {"native_hole_json": '["ROUND",7.874015748031496]'},
                                (source_b,), ()),
        )
        pad = replace(
            pad, shape=shape, plated=Fact(EvidenceStatus.OBSERVED, True, (source_a,), ()),
            evidence_refs=(source_a, source_b, source_c),
        )
        components[0] = replace(component, pads=(pad,))
        board = replace(board, components=tuple(components))

        with self.assertRaises(RoutingIrError) as error:
            build_routing_problem(board, grid_pitch_mm="0.5", rules=global_rules(),
                                  allow_annular_pad_terminals=True)

        self.assertEqual(error.exception.code, "routing_ir_pad_evidence_target_mismatch")

    def test_pad_fact_from_another_pad_in_same_capture_fails_closed(self):
        board = board_fixture()
        components = list(board.components)
        pad = components[0].pads[0]
        shape = replace(pad.shape, width=observed(q("0.9"), "/pads/pad-2/width"))
        components[0] = replace(components[0], pads=(replace(pad, shape=shape),))
        board = replace(board, components=tuple(components))

        with self.assertRaises(RoutingIrError) as error:
            build_routing_problem(board, grid_pitch_mm="0.5", rules=global_rules())

        self.assertEqual(error.exception.code, "routing_ir_pad_evidence_target_mismatch")

    def test_hole_diameter_evidence_must_name_hole_field_on_same_pad(self):
        board = board_fixture()
        components = list(board.components)
        pad = components[0].pads[0]
        pad_path = f"/pads/{pad.pad_id}"
        shape = replace(
            pad.shape,
            kind=observed(ShapeKind.CIRCLE, f"{pad_path}/shape", pad.pad_id),
            width=observed(q("0.4"), f"{pad_path}/width", pad.pad_id),
            height=observed(q("0.4"), f"{pad_path}/height", pad.pad_id),
            hole_diameter=observed(q("0.2"), f"{pad_path}/width", pad.pad_id),
            opaque_payload=observed(
                {"native_hole_json": '["ROUND",7.874015748031496]', "native_hole_unit": "mil"},
                f"{pad_path}/shape", pad.pad_id,
            ),
        )
        pad = replace(pad, shape=shape, plated=observed(True, f"{pad_path}/plated", pad.pad_id))
        components[0] = replace(components[0], pads=(pad,))
        board = replace(board, components=tuple(components))

        with self.assertRaises(RoutingIrError) as error:
            build_routing_problem(board, grid_pitch_mm="0.5", rules=global_rules(),
                                  allow_annular_pad_terminals=True)

        self.assertEqual(error.exception.code, "routing_ir_pad_hole_diameter_evidence_invalid")

    def test_internal_annular_pad_mode_rejects_hole_and_plating_fact_conflicts(self):
        cases = (
            ("unplated_drilled_pad", False, "[\"ROUND\",100]", "2.54",
             "routing_ir_npth_pad_net_unsupported"),
            ("plated_without_hole", True, "null", None,
             "routing_ir_plated_pad_without_hole"),
            ("typed_raw_diameter_mismatch", True, "[\"ROUND\",100]", "1.27",
             "routing_ir_pad_hole_facts_conflict"),
        )
        for name, plated, raw_hole_json, typed_diameter, expected in cases:
            with self.subTest(name=name):
                board = board_fixture()
                components = list(board.components)
                pad = components[0].pads[0]
                hole_fact = (unknown("native_pad_hole_not_applicable") if typed_diameter is None else
                             observed(q(typed_diameter), "/pads/pad-1/hole_diameter"))
                shape = replace(
                    pad.shape, kind=observed(ShapeKind.CIRCLE),
                    width=observed(q("0.4") if name == "unplated_drilled_pad" else q("3")),
                    height=observed(q("0.4") if name == "unplated_drilled_pad" else q("3")),
                    hole_diameter=hole_fact,
                    opaque_payload=observed({"native_hole_json": raw_hole_json}, "/pads/pad-1/shape"),
                )
                components[0] = replace(components[0], pads=(replace(
                    pad, shape=shape, plated=observed(plated, "/pads/pad-1/plated"),
                    raw_hole_offset_x=observed(Decimal(0), "/pads/pad-1/hole_offset_x"),
                    raw_hole_offset_y=observed(Decimal(0), "/pads/pad-1/hole_offset_y"),
                ),))
                board = replace(board, components=tuple(components))

                with self.assertRaises(RoutingIrError) as error:
                    build_routing_problem(board, grid_pitch_mm="0.5", rules=global_rules(),
                                          allow_annular_pad_terminals=True)

                self.assertEqual(error.exception.code, expected)

    def test_annular_pad_accepts_explicit_mm_native_hole_units(self):
        board = board_fixture()
        pad = board.components[0].pads[0]
        shape = replace(
            pad.shape, kind=observed(ShapeKind.CIRCLE), width=observed(q("3")),
            height=observed(q("3")), hole_diameter=observed(q("0.2"), "/details/pads/0/hole"),
            opaque_payload=observed({
                "native_hole_json": '["ROUND","0.2"]', "native_hole_unit": "mm",
            }, "/details/pads/0/shape"),
        )
        _require_supported_pad_attachment(
            replace(pad, shape=shape, plated=observed(True, "/pads/pad-1/plated"),
                    raw_hole_offset_x=observed(Decimal(0), "/details/pads/0/holeOffsetX"),
                    raw_hole_offset_y=observed(Decimal(0), "/details/pads/0/holeOffsetY")),
            allow_annular_terminal=True,
        )

    def test_unplated_pad_with_unknown_typed_hole_fails_closed(self):
        board = board_fixture()
        components = list(board.components)
        pad = components[0].pads[0]
        shape = replace(pad.shape, hole_diameter=unknown("pad_hole_diameter_not_observed"))
        components[0] = replace(components[0], pads=(replace(pad, shape=shape),))
        board = replace(board, components=tuple(components))

        with self.assertRaises(RoutingIrError) as error:
            build_routing_problem(board, grid_pitch_mm="0.5", rules=global_rules())

        self.assertEqual(error.exception.code, "routing_ir_pad_hole_diameter_unknown")

    def test_router_rejects_plated_pads_and_unknown_or_present_drills(self):
        cases = (
            ("plated", observed(True),
             observed({"native_hole_json": '["ROUND",0.2]'}, "/pads/pad-1/shape"),
             "routing_ir_plated_pad_attachment_unsupported"),
            ("present_unplated_hole", observed(False),
             observed({"native_hole_json": '["ROUND",0.2]'}, "/pads/pad-1/shape"),
             "routing_ir_pad_hole_diameter_unknown"),
            ("conflicting_hole_facts", observed(False),
             observed({"native_hole_json": "null"}, "/pads/pad-1/shape"),
             "routing_ir_pad_hole_facts_conflict"),
            ("unknown_hole", observed(False), unknown("hole_capture_missing"),
             "routing_ir_pad_hole_state_unknown"),
        )
        for name, plated, opaque_payload, expected in cases:
            with self.subTest(name=name):
                board = board_fixture()
                components = list(board.components)
                pad = components[0].pads[0]
                shape = replace(pad.shape, opaque_payload=opaque_payload)
                if name == "conflicting_hole_facts":
                    shape = replace(shape, hole_diameter=observed(
                        q("0.2"), "/pads/pad-1/hole_diameter"))
                components[0] = replace(components[0], pads=(replace(
                    pad, plated=plated, shape=shape,
                ),))
                board = replace(board, components=tuple(components))

                with self.assertRaises(RoutingIrError) as error:
                    build_routing_problem(board, grid_pitch_mm="0.5", rules=global_rules())

                self.assertEqual(error.exception.code, expected)

    def test_npth_drill_is_netless_all_copper_mechanical_obstacle(self):
        board = board_fixture()
        component = board.components[0]
        template = component.pads[0]
        pad_id = "mount-hole-pad"
        pad_path = f"/pads/{pad_id}"
        mechanical_pad = replace(
            template,
            pad_id=pad_id,
            pad_number=observed("MH", f"{pad_path}/number", pad_id),
            local_position=observed(
                Point2D(q("3"), q("0"), "footprint-1"), f"{pad_path}/position", pad_id,
            ),
            shape=replace(
                template.shape,
                kind=observed(ShapeKind.RECTANGLE, f"{pad_path}/shape", pad_id),
                width=observed(q("1"), f"{pad_path}/width", pad_id),
                height=observed(q("1"), f"{pad_path}/height", pad_id),
                hole_diameter=observed(q("0.5"), f"{pad_path}/hole_diameter", pad_id),
                opaque_payload=observed({
                    "native_hole_json": '["ROUND","0.5"]', "native_hole_unit": "mm",
                }, f"{pad_path}/shape", pad_id),
            ),
            net_id=observed(NetReference(None), f"{pad_path}/net", pad_id),
            layer_ids=observed(("layer-fcu",), f"{pad_path}/layers", pad_id),
            plated=observed(False, f"{pad_path}/plated", pad_id),
            evidence_refs=(evidence(pad_path, pad_id),),
            raw_hole_offset_x=observed(Decimal(0), f"{pad_path}/hole_offset_x", pad_id),
            raw_hole_offset_y=observed(Decimal(0), f"{pad_path}/hole_offset_y", pad_id),
        )
        component = replace(
            component, pads=(*component.pads, mechanical_pad),
            coverage={"pads": Coverage(CoverageStatus.COMPLETE, 2, 2)},
        )
        back_layer = Layer(
            "layer-bcu", observed("B.Cu"), observed("copper"), observed(True), observed(True),
            observed("board-frame"), (evidence("/layers/bcu"),),
        )
        board = replace(
            board,
            components=(component, *board.components[1:]),
            layers=(*board.layers, back_layer),
            coverage={
                **board.coverage,
                "pads": Coverage(CoverageStatus.COMPLETE, 3, 3),
                "layers": Coverage(CoverageStatus.COMPLETE, 2, 2),
            },
        )

        problem, provenance = build_routing_problem(
            board, grid_pitch_mm="0.5", rules=global_rules(),
        )

        obstacle = next(row for row in problem["obstacles"]
                        if row["id"] == f"physical-pad-hole:{pad_id}")
        self.assertEqual(obstacle["layers"], ["F.Cu", "B.Cu"])
        self.assertEqual((obstacle["min_x"], obstacle["max_x"],
                          obstacle["min_y"], obstacle["max_y"]), (9, 11, 5, 7))
        self.assertNotIn(pad_id, problem["nets"][0]["terminal_pad_ids"])
        physical = next(row for row in provenance["physical_obstacles"] if row["id"] == pad_id)
        self.assertEqual(physical["kind"], "physical_pad_hole")
        self.assertEqual(physical["source_geometry"], "pad_round_hole_aabb_all_copper_layers")
        self.assertEqual(physical["layers"], ["F.Cu", "B.Cu"])
        result = route_board_ir(board, grid_pitch_mm="0.5", rules=global_rules())
        self.assertEqual(result["independent_grid_verification"], "pass")
        self.assertEqual(result["routes"][0]["status"], "routed")
        self.assertTrue(all(
            not (9 <= point["x"] <= 11 and 5 <= point["y"] <= 7)
            for point in result["routes"][0]["path"]
        ))

        connected_pad = replace(
            mechanical_pad, net_id=observed(NetReference("net-1"), f"{pad_path}/net", pad_id),
        )
        connected_component = replace(component, pads=(component.pads[0], connected_pad))
        with self.assertRaises(RoutingIrError) as connected_error:
            build_routing_problem(
                replace(board, components=(connected_component, *board.components[1:])),
                grid_pitch_mm="0.5", rules=global_rules(),
            )
        self.assertEqual(connected_error.exception.code, "routing_ir_npth_pad_net_unsupported")

        wrong_offset_source = replace(
            mechanical_pad,
            raw_hole_offset_x=observed(Decimal(0), f"{pad_path}/height", pad_id),
        )
        wrong_offset_component = replace(component, pads=(component.pads[0], wrong_offset_source))
        with self.assertRaises(RoutingIrError) as offset_error:
            build_routing_problem(
                replace(board, components=(wrong_offset_component, *board.components[1:])),
                grid_pitch_mm="0.5", rules=global_rules(),
            )
        self.assertEqual(
            offset_error.exception.code, "routing_ir_pad_hole_offset_x_evidence_invalid",
        )

        unknown_net_pad = replace(
            mechanical_pad, net_id=unknown("pad_net_unknown_or_declaration_conflict"),
        )
        unknown_net_component = replace(component, pads=(component.pads[0], unknown_net_pad))
        with self.assertRaises(RoutingIrError) as unknown_net_error:
            build_routing_problem(
                replace(board, components=(unknown_net_component, *board.components[1:])),
                grid_pitch_mm="0.5", rules=global_rules(),
            )
        self.assertEqual(unknown_net_error.exception.code, "routing_ir_npth_pad_net_unsupported")

    def test_board_grid_extent_uses_exact_fractional_cell_count(self):
        board = board_fixture()
        outline = board.primitives[0]
        geometry = outline.geometry.value
        upper_x = q("10.999999999999999999999999999999")
        points = (Point2D(q("0"), q("0"), "board-frame"),
                  Point2D(upper_x, q("0"), "board-frame"),
                  Point2D(upper_x, q("6"), "board-frame"),
                  Point2D(q("0"), q("6"), "board-frame"))
        board = replace(board, primitives=(replace(
            outline, geometry=observed(replace(geometry, points=points)),
        ),))

        problem, _ = build_routing_problem(board, grid_pitch_mm="0.5", rules=global_rules())

        self.assertEqual(problem["board"]["width_cells"], 22)

    def test_nonrectangular_board_outline_blocks_outside_cells_and_routes_inside(self):
        board = board_fixture()
        outline = board.primitives[0]
        geometry = outline.geometry.value
        points = (
            Point2D(q("0"), q("0"), "board-frame"),
            Point2D(q("10"), q("0"), "board-frame"),
            Point2D(q("10"), q("6"), "board-frame"),
            Point2D(q("7"), q("6"), "board-frame"),
            Point2D(q("7"), q("4"), "board-frame"),
            Point2D(q("4"), q("4"), "board-frame"),
            Point2D(q("4"), q("6"), "board-frame"),
            Point2D(q("0"), q("6"), "board-frame"),
        )
        board = replace(board, primitives=(replace(
            outline, geometry=observed(replace(geometry, points=points)),
        ),))

        problem, provenance = build_routing_problem(
            board, grid_pitch_mm="0.5", rules=global_rules(),
        )
        outline_obstacles = [row for row in problem["obstacles"]
                             if row["id"].startswith("board-outline:outside")]
        blocked = {(x, y) for row in outline_obstacles
                   for y in range(row["min_y"], row["max_y"] + 1)
                   for x in range(row["min_x"], row["max_x"] + 1)}
        result = route_board_ir(board, grid_pitch_mm="0.5", rules=global_rules())

        self.assertTrue(outline_obstacles)
        self.assertIn((10, 10), blocked)
        self.assertNotIn((10, 6), blocked)
        self.assertEqual(provenance["board_outline"]["source_geometry"],
                         "polygon_interior_grid_cells_conservative")
        self.assertEqual(result["independent_grid_verification"], "pass")
        self.assertTrue(all(route["status"] == "routed" for route in result["routes"]))
        self.assertTrue(all((point["x"], point["y"]) not in blocked
                            for route in result["routes"] for point in route["path"]))

    def test_board_outline_hole_is_rasterized_as_no_board_region(self):
        board = board_fixture()
        outline = board.primitives[0]
        geometry = outline.geometry.value
        hole = (
            Point2D(q("4"), q("2"), "board-frame"),
            Point2D(q("6"), q("2"), "board-frame"),
            Point2D(q("6"), q("4"), "board-frame"),
            Point2D(q("4"), q("4"), "board-frame"),
        )
        outline = replace(outline, geometry=observed(replace(
            geometry, holes=observed((hole,), "/outline/holes"),
        )))
        board = replace(board, primitives=(outline,))

        problem, provenance = build_routing_problem(
            board, grid_pitch_mm="0.5", rules=global_rules(),
        )

        outside_rows = [row for row in problem["obstacles"]
                        if row["id"].startswith("board-outline:outside")]
        blocked_cells = {(x, y) for row in outside_rows
                         for y in range(row["min_y"], row["max_y"] + 1)
                         for x in range(row["min_x"], row["max_x"] + 1)}
        self.assertIn((10, 6), blocked_cells)
        self.assertNotIn((2, 6), blocked_cells)
        self.assertEqual(provenance["board_outline"]["source_geometry"],
                         "polygon_interior_grid_cells_with_holes_conservative")
        result = route_board_ir(board, grid_pitch_mm="0.5", rules=global_rules())
        self.assertEqual(result["independent_grid_verification"], "pass")
        self.assertTrue(all((point["x"], point["y"]) not in blocked_cells
                            for route in result["routes"] for point in route["path"]))

    def test_board_outline_missing_or_unknown_holes_fails_closed_with_stable_reason(self):
        for holes in (None, unknown("outline_holes_not_observed")):
            with self.subTest(holes=holes):
                board = board_fixture()
                outline = board.primitives[0]
                board = replace(board, primitives=(replace(
                    outline, geometry=observed(replace(outline.geometry.value, holes=holes)),
                ),))

                with self.assertRaises(RoutingIrError) as error:
                    build_routing_problem(board, grid_pitch_mm="0.5", rules=global_rules())

                self.assertEqual(error.exception.code, "routing_ir_outline_holes_unknown")

    def test_board_outline_and_hole_evidence_must_match_board_capture(self):
        for field in ("primitive", "geometry", "holes"):
            with self.subTest(field=field):
                board = board_fixture()
                outline = board.primitives[0]
                foreign = replace(evidence("/outline/foreign"), capture_id="capture-other")
                if field == "primitive":
                    outline = replace(outline, evidence_refs=(foreign,))
                elif field == "geometry":
                    outline = replace(outline, geometry=replace(
                        outline.geometry, evidence_refs=(foreign,),
                    ))
                else:
                    geometry = replace(
                        outline.geometry.value,
                        holes=replace(outline.geometry.value.holes, evidence_refs=(foreign,)),
                    )
                    outline = replace(outline, geometry=replace(outline.geometry, value=geometry))
                board = replace(board, primitives=(outline,))

                with self.assertRaises(RoutingIrError) as error:
                    build_routing_problem(board, grid_pitch_mm="0.5", rules=global_rules())

                self.assertEqual(error.exception.code, "routing_ir_outline_evidence_target_mismatch")

    def test_edge_clearance_is_applied_to_track_and_via_radii(self):
        board = board_fixture()
        rules = global_rules()
        rules["edge_clearance_mm"] = observed(q("0.6"), "/rules/edge_clearance")

        problem, _ = build_routing_problem(board, grid_pitch_mm="0.5", rules=rules)

        self.assertEqual(problem["rules"]["clearance_mm"], "0.6")
        self.assertEqual(problem["rules"]["via_clearance_mm"], "0.6")

    def test_off_grid_pad_is_not_rounded_onto_an_integer_grid(self):
        board = board_fixture(pad_positions=("4.000000000000000000000000000001", "8"))

        with self.assertRaises(RoutingIrError) as error:
            build_routing_problem(board, grid_pitch_mm="1", rules=global_rules())

        self.assertEqual(error.exception.code, "routing_ir_endpoint_off_grid")

    def test_native_board_units_are_normalized_to_mm_route_grid(self):
        board = board_fixture(pad_positions=("2.54", "5.08"))
        for board_unit in (LengthUnit.MIL, LengthUnit.UM, LengthUnit.INCH):
            with self.subTest(board_unit=board_unit.value):
                def in_unit(quantity):
                    return Quantity(
                        convert(quantity.value, quantity.unit.value, board_unit.value).quantize(Decimal("1e-12")),
                        board_unit,
                    )

                frames = []
                for frame in board.frames:
                    if frame.kind == FrameKind.BOARD:
                        frames.append(replace(frame, unit=board_unit))
                    elif frame.to_parent is not None and frame.to_parent.status == EvidenceStatus.OBSERVED:
                        transform = frame.to_parent.value
                        transform = replace(transform, offset_x=in_unit(transform.offset_x),
                                            offset_y=in_unit(q("2.54")))
                        frames.append(replace(frame, to_parent=replace(frame.to_parent, value=transform)))
                    else:
                        frames.append(frame)
                components = []
                for component in board.components:
                    pose_fact = component.pose
                    pose = pose_fact.value
                    position = replace(pose.position, x=in_unit(pose.position.x), y=in_unit(q("2.54")))
                    components.append(replace(component,
                        pose=replace(pose_fact, value=replace(pose, position=position))))
                primitives = []
                for primitive in board.primitives:
                    if (primitive.kind == PrimitiveKind.BOARD_OUTLINE and
                            primitive.geometry.status == EvidenceStatus.OBSERVED):
                        geometry_fact = primitive.geometry
                        geometry = geometry_fact.value
                        points = tuple(replace(point, x=in_unit(point.x), y=in_unit(point.y))
                                       for point in geometry.points)
                        primitive = replace(primitive, geometry=replace(geometry_fact,
                            value=replace(geometry, points=points)))
                    primitives.append(primitive)
                native_board = replace(board, frames=tuple(frames), components=tuple(components),
                                       primitives=tuple(primitives))

                problem, _ = build_routing_problem(native_board, grid_pitch_mm="0.254", rules=global_rules())

                self.assertEqual(problem["board"]["width_cells"], 40)
                self.assertEqual(problem["board"]["height_cells"], 24)

    def test_duplicate_primitive_identity_fails_before_region_mapping(self):
        board = board_fixture()
        cutout = BoardPrimitive(
            "outline-1", PrimitiveKind.CUTOUT,
            observed(Geometry(
                ShapeKind.POLYGON, "board-frame",
                (Point2D(q("4"), q("2"), "board-frame"),
                 Point2D(q("6"), q("2"), "board-frame"),
                 Point2D(q("6"), q("4"), "board-frame")),
                holes=observed((), "/cutouts/duplicate/holes"),
            )),
            unknown("cutout_layers_unknown"), unknown("cutout_net_unknown"),
            (evidence("/cutouts/duplicate"),),
        )
        board = replace(board, primitives=(*board.primitives, cutout))

        with self.assertRaises(RoutingIrError) as error:
            build_routing_problem(board, grid_pitch_mm="1", rules=global_rules())

        self.assertEqual(error.exception.code, "routing_ir_primitive_identity_ambiguous")

    def test_unsupported_primitive_kind_has_actionable_routing_diagnostic(self):
        board = board_fixture()
        other = BoardPrimitive(
            "mechanical-primitive-1", PrimitiveKind.MECHANICAL_BOUNDARY,
            unknown("mechanical_geometry_not_supported"),
            unknown("mechanical_layer_not_supported"),
            unknown("mechanical_net_not_applicable"),
            (evidence("/mechanical/primitive-1"),),
        )
        with self.assertRaises(RoutingIrError) as error:
            build_routing_problem(replace(board, primitives=(*board.primitives, other)),
                                  grid_pitch_mm="1", rules=global_rules())
        self.assertEqual(error.exception.code,
                         "routing_ir_primitive_mechanical_boundary_unsupported")

    def test_unmapped_native_type_has_specific_routing_diagnostic(self):
        board = board_fixture()
        fill = BoardPrimitive(
            "copper-fill-1", PrimitiveKind.OTHER, unknown("native_fill_geometry_not_mapped"),
            observed(("layer-fcu",)), unknown("native_fill_net_not_captured"),
            (evidence("/primitives/fill-1"),), native_kind="Fill",
        )
        with self.assertRaises(RoutingIrError) as error:
            build_routing_problem(replace(board, primitives=(*board.primitives, fill)),
                                  grid_pitch_mm="1", rules=global_rules())
        self.assertEqual(error.exception.code, "routing_ir_primitive_fill_unsupported")

    def test_non_copper_track_and_graphic_primitives_do_not_block_copper_routing(self):
        board = board_fixture()
        silk_layer = Layer("layer-fsilk", observed("F.Silk"), observed("silkscreen"),
                           observed(False), observed(True), observed("board-frame"),
                           (evidence("/layers/fsilk"),))
        silk_track = BoardPrimitive(
            "silk-track-1", PrimitiveKind.TRACK, unknown("silkscreen_geometry_not_needed"),
            observed(("layer-fsilk",)), unknown("silkscreen_has_no_net"),
            (evidence("/primitives/silk-track-1"),),
        )
        silk_image = BoardPrimitive(
            "silk-image-1", PrimitiveKind.OTHER, unknown("native_image_geometry_not_mapped"),
            observed(("layer-fsilk",)), unknown("native_image_net_not_captured"),
            (evidence("/primitives/silk-image-1"),), native_kind="Image",
        )
        coverage = dict(board.coverage)
        coverage["layers"] = Coverage(CoverageStatus.COMPLETE, 2, 2)
        coverage["primitives"] = Coverage(CoverageStatus.COMPLETE, 3, 3)
        board = replace(board, layers=(*board.layers, silk_layer),
                        primitives=(*board.primitives, silk_track, silk_image), coverage=coverage)

        problem, _ = build_routing_problem(board, grid_pitch_mm="1", rules=global_rules())

        self.assertFalse(any("silk-track-1" in item["id"] for item in problem["obstacles"]))
        self.assertFalse(any("silk-image-1" in item["id"] for item in problem["obstacles"]))

    def test_unenumerated_primitive_inventory_reports_coverage_gap(self):
        board = board_fixture()
        coverage = dict(board.coverage)
        coverage["primitives"] = Coverage(
            CoverageStatus.PARTIAL, None, len(board.primitives),
            "other_board_primitive_categories_not_enumerated",
        )
        with self.assertRaises(RoutingIrError) as error:
            build_routing_problem(replace(board, coverage=coverage),
                                  grid_pitch_mm="1", rules=global_rules())
        self.assertEqual(error.exception.code,"routing_ir_primitive_categories_unenumerated")

    def test_observed_native_inventory_failures_have_specific_route_diagnostics(self):
        failure_codes = {
            "primitive_inventory_api_unavailable": "routing_ir_primitive_inventory_api_unavailable",
            "primitive_inventory_unreadable": "routing_ir_primitive_inventory_unreadable",
            "primitive_inventory_or_identity_reconciliation_incomplete":
                "routing_ir_primitive_inventory_identity_reconciliation_incomplete",
        }
        for omitted_reason, expected_code in failure_codes.items():
            with self.subTest(omitted_reason=omitted_reason):
                board = board_fixture()
                coverage = dict(board.coverage)
                coverage["primitives"] = Coverage(
                    CoverageStatus.PARTIAL, len(board.primitives), len(board.primitives), omitted_reason,
                )

                with self.assertRaises(RoutingIrError) as error:
                    build_routing_problem(replace(board, coverage=coverage),
                                          grid_pitch_mm="1", rules=global_rules())

                self.assertEqual(error.exception.code, expected_code)

    def test_observed_polygon_cutout_is_transformed_and_rasterized_on_route_grid(self):
        board = board_fixture()
        local_frame = CoordinateFrame(
            "cutout-frame", FrameKind.FOOTPRINT_LOCAL, LengthUnit.MM,
            observed(Handedness.RIGHT), "board-frame",
            observed(AffineTransform2D((Decimal(0), Decimal(1), Decimal(-1), Decimal(0)),
                                       q("6"), q("2")), "/frames/cutout/transform"),
            (evidence("/frames/cutout"),),
        )
        cutout_geometry = Geometry(
            ShapeKind.POLYGON, local_frame.frame_id,
            (Point2D(q("0"), q("0"), local_frame.frame_id),
             Point2D(q("2"), q("0"), local_frame.frame_id),
             Point2D(q("2"), q("1"), local_frame.frame_id),
             Point2D(q("0"), q("1"), local_frame.frame_id)),
            holes=observed((), "/cutouts/cutout-1/holes"),
        )
        cutout = BoardPrimitive(
            "cutout-1", PrimitiveKind.CUTOUT, observed(cutout_geometry),
            observed(("layer-fcu",), "/cutouts/cutout-1/layers"),
            unknown("cutout_has_no_net"), (evidence("/cutouts/cutout-1"),),
        )
        board = replace(board, frames=(*board.frames, local_frame),
                        primitives=(*board.primitives, cutout))

        problem, provenance = build_routing_problem(board, grid_pitch_mm="0.5", rules=global_rules())
        cutout_obstacle = next(item for item in problem["obstacles"]
                               if item["id"] == "physical-region:cutout-1")
        result = route_board_ir(board, grid_pitch_mm="0.5", rules=global_rules())

        self.assertEqual(cutout_obstacle, {
            "id": "physical-region:cutout-1", "min_x": 10, "min_y": 4,
            "max_x": 12, "max_y": 8, "layers": ["F.Cu"],
        })
        physical_cutout = provenance["physical_obstacles"][0]
        self.assertEqual(physical_cutout["id"], "cutout-1")
        self.assertEqual(physical_cutout["kind"], PrimitiveKind.CUTOUT.value)
        self.assertEqual(tuple(Decimal(physical_cutout[key]) for key in ("x", "y", "width", "height")),
                         (Decimal("5"), Decimal("2"), Decimal("1"), Decimal("2")))
        self.assertEqual(physical_cutout["source_geometry"], "polygon_supercover_grid_cells")
        self.assertNotIn("physical_regions_blocked_by_conservative_aabb", provenance["known_limitations"])
        self.assertEqual(result["independent_grid_verification"], "pass")
        self.assertTrue(all(not (10 <= point["x"] <= 12 and 4 <= point["y"] <= 8)
                            for point in result["routes"][0]["path"]))
        self.assertFalse(result["eda_written"])

    def test_board_frame_circular_hole_blocks_disk_supercover_not_square_bbox(self):
        board = board_fixture()
        hole = BoardPrimitive(
            "round-hole-1", PrimitiveKind.HOLE,
            observed(Geometry(
                ShapeKind.CIRCLE, "board-frame",
                center=observed(Point2D(q("5"), q("3"), "board-frame")),
                radius=observed(q("1")),
            )),
            unknown("hole_has_no_layer"), unknown("hole_has_no_net"),
            (evidence("/holes/round-hole-1"),),
        )
        board = replace(board, primitives=(*board.primitives, hole), coverage={
            **board.coverage,
            "primitives": Coverage(CoverageStatus.COMPLETE, 2, 2),
        })

        problem, provenance = build_routing_problem(
            board, grid_pitch_mm="0.5", rules=global_rules(),
        )
        result = route_board_ir(board, grid_pitch_mm="0.5", rules=global_rules())

        obstacle_rows = [row for row in problem["obstacles"]
                         if row["id"] == "physical-region:round-hole-1" or
                         row["id"].startswith("physical-region:round-hole-1:region-")]
        blocked_cells = {(x, y) for row in obstacle_rows
                         for y in range(row["min_y"], row["max_y"] + 1)
                         for x in range(row["min_x"], row["max_x"] + 1)}
        physical = next(row for row in provenance["physical_obstacles"]
                        if row["id"] == "round-hole-1")
        self.assertEqual(physical["source_geometry"], "circle_supercover_grid_cells")
        self.assertIn((10, 6), blocked_cells)
        self.assertNotIn((8, 4), blocked_cells)
        self.assertEqual(result["independent_grid_verification"], "pass")
        self.assertTrue(all((point["x"], point["y"]) not in blocked_cells
                            for route in result["routes"] for point in route["path"]))

    def test_polygon_cutout_preserves_holes_and_concave_board_area(self):
        board = board_fixture()
        outer = (Point2D(q("4"), q("1"), "board-frame"),
                 Point2D(q("8"), q("1"), "board-frame"),
                 Point2D(q("8"), q("3"), "board-frame"),
                 Point2D(q("5"), q("3"), "board-frame"),
                 Point2D(q("5"), q("6"), "board-frame"),
                 Point2D(q("4"), q("6"), "board-frame"))
        hole = (Point2D(q("5.25"), q("1.25"), "board-frame"),
                Point2D(q("6.75"), q("1.25"), "board-frame"),
                Point2D(q("6.75"), q("2.75"), "board-frame"),
                Point2D(q("5.25"), q("2.75"), "board-frame"))
        cutout = BoardPrimitive(
            "cutout-with-hole", PrimitiveKind.CUTOUT,
            observed(Geometry(ShapeKind.POLYGON, "board-frame", outer,
                              holes=observed((hole,), "/cutouts/cutout-with-hole/holes"))),
            observed(("layer-fcu",), "/cutouts/cutout-with-hole/layers"),
            unknown("cutout_has_no_net"), (evidence("/cutouts/cutout-with-hole"),),
        )
        problem, provenance = build_routing_problem(
            replace(board, primitives=(*board.primitives, cutout), coverage={
                **board.coverage,
                "primitives": Coverage(CoverageStatus.COMPLETE, 2, 2),
            }),
            grid_pitch_mm="1", rules=global_rules(),
        )

        obstacles = [row for row in problem["obstacles"]
                     if row["id"].startswith("physical-region:cutout-with-hole")]
        blocked = {(x, y) for row in obstacles
                   for y in range(row["min_y"], row["max_y"] + 1)
                   for x in range(row["min_x"], row["max_x"] + 1)}
        self.assertTrue(obstacles)
        self.assertIn((7, 2), blocked)
        self.assertNotIn((6, 2), blocked)
        self.assertNotIn((6, 5), blocked)
        self.assertEqual(provenance["physical_obstacles"][0]["source_geometry"],
                         "polygon_supercover_grid_cells")

    def test_observed_keepout_becomes_layer_scoped_conservative_obstacle(self):
        board = board_fixture()
        keepout_geometry = Geometry(
            ShapeKind.POLYGON, "board-frame",
            (Point2D(q("4"), q("2"), "board-frame"),
             Point2D(q("6"), q("2"), "board-frame"),
             Point2D(q("6"), q("4"), "board-frame"),
             Point2D(q("4"), q("4"), "board-frame")),
            holes=observed((), "/keepouts/keepout-1/holes"),
        )
        keepout = BoardPrimitive(
            "keepout-1", PrimitiveKind.KEEPOUT, observed(keepout_geometry),
            observed(("layer-fcu",), "/keepouts/keepout-1/layers"),
            unknown("keepout_has_no_net"), (evidence("/keepouts/keepout-1"),),
        )
        problem, provenance = build_routing_problem(
            replace(board, primitives=(*board.primitives, keepout), coverage={
                **board.coverage,
                "primitives": Coverage(CoverageStatus.COMPLETE, 2, 2),
            }),
            grid_pitch_mm="1", rules=global_rules(),
        )
        obstacle = next(row for row in problem["obstacles"]
                        if row["id"] == "physical-region:keepout-1")
        self.assertEqual(obstacle["layers"], ["F.Cu"])
        physical = next(row for row in provenance["physical_obstacles"]
                        if row["id"] == "keepout-1")
        self.assertEqual(physical["kind"], PrimitiveKind.KEEPOUT.value)
        self.assertEqual(physical["source_geometry"], "polygon_supercover_grid_cells")
        self.assertNotIn("keepouts_blocked_by_conservative_aabb",
                         provenance["known_limitations"])

    def test_observed_straight_track_is_net_scoped_routing_obstacle(self):
        board = board_fixture()
        track = BoardPrimitive(
            "track-existing-1", PrimitiveKind.TRACK,
            observed(Geometry(
                ShapeKind.SEGMENT, "board-frame",
                (Point2D(q("4"), q("3"), "board-frame"),
                 Point2D(q("6"), q("3"), "board-frame")),
                width=observed(q("0.2"), "/tracks/track-existing-1/width"),
            )),
            observed(("layer-fcu",), "/tracks/track-existing-1/layers"),
            observed(NetReference("net-1"), "/tracks/track-existing-1/net"),
            (evidence("/tracks/track-existing-1"),),
        )
        board = replace(board, primitives=(*board.primitives, track), coverage={
            **board.coverage,
            "primitives": Coverage(CoverageStatus.COMPLETE, 2, 2),
        })
        problem, provenance = build_routing_problem(board, grid_pitch_mm="1", rules=global_rules())
        obstacle = next(row for row in problem["obstacles"] if row["id"] == "existing-track:track-existing-1")
        self.assertEqual(obstacle["net_id"], "net-1")
        self.assertEqual(obstacle["layers"], ["F.Cu"])
        physical = next(row for row in provenance["physical_obstacles"]
                        if row["id"] == "track-existing-1")
        self.assertEqual(physical["source_geometry"], "segment_capsule_grid_supercover")
        self.assertLessEqual(Decimal(physical["x"]), Decimal("3.9"))
        self.assertGreaterEqual(Decimal(physical["x_max"]), Decimal("6.1"))

        result = route_board_ir(board, grid_pitch_mm="1", rules=global_rules())
        self.assertEqual(result["routes"][0]["status"], "routed")
        self.assertNotIn("existing_tracks_blocked_by_conservative_width_aabb", result["limitations"])
        self.assertIn(
            "Observed tracks, arcs, vias and copper regions are included as conservative obstacles; missing geometry or layer facts fail closed, and unresolved net ownership may block all nets.",
            result["limitations"],
        )

    def test_board_frame_diagonal_track_uses_width_capsule_supercover(self):
        board = board_fixture()
        track = BoardPrimitive(
            "diagonal-track-1", PrimitiveKind.TRACK,
            observed(Geometry(
                ShapeKind.SEGMENT, "board-frame",
                (Point2D(q("4"), q("2"), "board-frame"),
                 Point2D(q("6"), q("4"), "board-frame")),
                width=observed(q("0.2"), "/tracks/diagonal-track-1/width"),
            )),
            observed(("layer-fcu",), "/tracks/diagonal-track-1/layers"),
            observed(NetReference("net-1"), "/tracks/diagonal-track-1/net"),
            (evidence("/tracks/diagonal-track-1"),),
        )
        board = replace(board, primitives=(*board.primitives, track), coverage={
            **board.coverage,
            "primitives": Coverage(CoverageStatus.COMPLETE, 2, 2),
        })

        problem, provenance = build_routing_problem(
            board, grid_pitch_mm="0.5", rules=global_rules(),
        )

        track_rows = [row for row in problem["obstacles"]
                      if row["id"] == "existing-track:diagonal-track-1" or
                      row["id"].startswith("existing-track:diagonal-track-1:region-")]
        blocked_cells = {(x, y) for row in track_rows
                         for y in range(row["min_y"], row["max_y"] + 1)
                         for x in range(row["min_x"], row["max_x"] + 1)}
        physical = next(row for row in provenance["physical_obstacles"]
                        if row["id"] == "diagonal-track-1")
        self.assertEqual(physical["source_geometry"], "segment_capsule_grid_supercover")
        self.assertIn((10, 6), blocked_cells)
        self.assertNotIn((8, 8), blocked_cells)

    def test_observed_via_blocks_all_nets_when_net_ownership_is_unknown(self):
        board = board_fixture()
        via = BoardPrimitive(
            "via-existing-1", PrimitiveKind.VIA,
            observed(Geometry(
                ShapeKind.VIA, "board-frame",
                center=observed(Point2D(q("5"), q("3"), "board-frame"),
                                "/vias/via-existing-1/center"),
                radius=observed(q("1.5"), "/vias/via-existing-1/radius"),
            )),
            unknown("via_layer_span_not_observed_block_all_copper"),
            unknown("via_net_not_observed_block_all_nets"),
            (evidence("/vias/via-existing-1"),),
        )
        board = replace(board, primitives=(*board.primitives, via), coverage={
            **board.coverage,
            "primitives": Coverage(CoverageStatus.COMPLETE, 2, 2),
        })
        problem, provenance = build_routing_problem(board, grid_pitch_mm="1", rules=global_rules())
        obstacle_rows = [row for row in problem["obstacles"]
                         if row["id"] == "existing-via:via-existing-1" or
                         row["id"].startswith("existing-via:via-existing-1:region-")]
        self.assertTrue(obstacle_rows)
        self.assertTrue(all("net_id" not in row for row in obstacle_rows))
        self.assertTrue(all(row["layers"] == ["F.Cu"] for row in obstacle_rows))
        blocked_cells = {(x, y) for row in obstacle_rows
                         for y in range(row["min_y"], row["max_y"] + 1)
                         for x in range(row["min_x"], row["max_x"] + 1)}
        self.assertIn((5, 3), blocked_cells)
        self.assertNotIn((3, 1), blocked_cells)
        physical = next(row for row in provenance["physical_obstacles"]
                        if row["id"] == "via-existing-1")
        self.assertEqual(physical["source_geometry"], "via_disk_grid_supercover_all_copper_layers")

        result = route_board_ir(board, grid_pitch_mm="1", rules=global_rules())
        self.assertEqual(result["routes"][0]["status"], "unrouted")
        self.assertIn("existing_vias_blocked_by_disk_grid_supercover_all_copper_layers",
                      result["limitations"])

    def test_observed_arc_uses_full_circle_width_expanded_obstacle(self):
        board = board_fixture()
        arc = BoardPrimitive(
            "arc-existing-1", PrimitiveKind.ARC,
            observed(Geometry(
                ShapeKind.ARC, "board-frame",
                points=(Point2D(q("6"), q("3"), "board-frame"),
                        Point2D(q("5"), q("4"), "board-frame")),
                center=observed(Point2D(q("5"), q("3"), "board-frame"),
                                "/arcs/arc-existing-1/center"),
                radius=observed(q("1"), "/arcs/arc-existing-1/radius"),
                width=observed(q("0.2"), "/arcs/arc-existing-1/width"),
            )),
            observed(("layer-fcu",), "/arcs/arc-existing-1/layers"),
            unknown("arc_net_not_observed"), (evidence("/arcs/arc-existing-1"),),
        )
        board = replace(board, primitives=(*board.primitives, arc), coverage={
            **board.coverage,
            "primitives": Coverage(CoverageStatus.COMPLETE, 2, 2),
        })
        problem, provenance = build_routing_problem(board, grid_pitch_mm="1", rules=global_rules())
        obstacle = next(row for row in problem["obstacles"]
                        if row["id"] == "existing-arc:arc-existing-1")
        self.assertNotIn("net_id", obstacle)
        physical = next(row for row in provenance["physical_obstacles"]
                        if row["id"] == "arc-existing-1")
        self.assertEqual(physical["source_geometry"], "arc_full_circle_width_aabb_conservative")
        self.assertLessEqual(Decimal(physical["x"]), Decimal("3.9"))
        self.assertGreaterEqual(Decimal(physical["x_max"]), Decimal("6.1"))

    def test_observed_copper_region_outer_boundary_blocks_other_nets_conservatively(self):
        board = board_fixture()
        region = BoardPrimitive(
            "copper-region-1", PrimitiveKind.COPPER_REGION,
            observed(Geometry(
                ShapeKind.COPPER_REGION, "board-frame",
                (Point2D(q("4"), q("2"), "board-frame"),
                 Point2D(q("6"), q("2"), "board-frame"),
                 Point2D(q("6"), q("4"), "board-frame"),
                 Point2D(q("4"), q("4"), "board-frame")),
                holes=unknown("copper_region_holes_not_captured"),
            )),
            observed(("layer-fcu",), "/copper-regions/copper-region-1/layers"),
            unknown("copper_region_net_not_observed"),
            (evidence("/copper-regions/copper-region-1"),),
        )
        board = replace(board, primitives=(*board.primitives, region), coverage={
            **board.coverage,
            "primitives": Coverage(CoverageStatus.COMPLETE, 2, 2),
        })
        problem, provenance = build_routing_problem(board, grid_pitch_mm="1", rules=global_rules())
        obstacle = next(row for row in problem["obstacles"]
                        if row["id"] == "existing-copper-region:copper-region-1")
        self.assertEqual(obstacle["layers"], ["F.Cu"])
        self.assertNotIn("net_id", obstacle)
        physical = next(row for row in provenance["physical_obstacles"]
                        if row["id"] == "copper-region-1")
        self.assertEqual(physical["source_geometry"], "copper_region_outer_aabb_conservative")
        self.assertIn("existing_copper_regions_blocked_by_outer_aabb",
                      provenance["known_limitations"])

    def test_copper_region_with_complete_holes_preserves_clear_hole_cells(self):
        board = board_fixture()
        outer = (Point2D(q("4"), q("1"), "board-frame"),
                 Point2D(q("8"), q("1"), "board-frame"),
                 Point2D(q("8"), q("3"), "board-frame"),
                 Point2D(q("4"), q("3"), "board-frame"))
        hole = (Point2D(q("5.25"), q("1.25"), "board-frame"),
                Point2D(q("6.75"), q("1.25"), "board-frame"),
                Point2D(q("6.75"), q("2.75"), "board-frame"),
                Point2D(q("5.25"), q("2.75"), "board-frame"))
        region = BoardPrimitive(
            "copper-region-hole", PrimitiveKind.COPPER_REGION,
            observed(Geometry(ShapeKind.COPPER_REGION, "board-frame", outer,
                              holes=observed((hole,), "/copper-regions/copper-region-hole/holes"))),
            observed(("layer-fcu",), "/copper-regions/copper-region-hole/layers"),
            unknown("copper_region_net_not_observed"),
            (evidence("/copper-regions/copper-region-hole"),),
        )
        problem, provenance = build_routing_problem(
            replace(board, primitives=(*board.primitives, region), coverage={
                **board.coverage,
                "primitives": Coverage(CoverageStatus.COMPLETE, 2, 2),
            }),
            grid_pitch_mm="1", rules=global_rules(),
        )

        obstacles = [row for row in problem["obstacles"]
                     if row["id"].startswith("existing-copper-region:copper-region-hole")]
        blocked = {(x, y) for row in obstacles
                   for y in range(row["min_y"], row["max_y"] + 1)
                   for x in range(row["min_x"], row["max_x"] + 1)}
        physical = next(row for row in provenance["physical_obstacles"]
                        if row["id"] == "copper-region-hole")
        self.assertTrue(obstacles)
        self.assertIn((7, 2), blocked)
        self.assertNotIn((6, 2), blocked)
        self.assertEqual(physical["source_geometry"], "copper_region_polygon_supercover")
        self.assertNotIn("existing_copper_regions_blocked_by_outer_aabb",
                         provenance["known_limitations"])

    def test_cutout_unknown_or_unsupported_geometry_fails_closed(self):
        board = board_fixture()
        unknown_cutout = BoardPrimitive(
            "cutout-unknown", PrimitiveKind.CUTOUT, unknown("geometry_not_captured"),
            unknown("cutout_layer_unknown"), unknown("cutout_net_unknown"),
            (evidence("/cutouts/unknown"),),
        )
        with self.assertRaises(RoutingIrError) as unknown_error:
            build_routing_problem(replace(board, primitives=(*board.primitives, unknown_cutout)),
                                  grid_pitch_mm="1", rules=global_rules())
        self.assertEqual(unknown_error.exception.code, "routing_ir_cutout_geometry_unknown")

        unsupported = replace(
            unknown_cutout, primitive_id="cutout-track",
            geometry=observed(Geometry(ShapeKind.SEGMENT, "board-frame",
                                       (Point2D(q("4"), q("2"), "board-frame"),
                                        Point2D(q("6"), q("2"), "board-frame")))),
        )
        with self.assertRaises(RoutingIrError) as unsupported_error:
            build_routing_problem(replace(board, primitives=(*board.primitives, unsupported)),
                                  grid_pitch_mm="1", rules=global_rules())
        self.assertEqual(unsupported_error.exception.code, "routing_ir_physical_region_geometry_unsupported")

        outside_geometry = Geometry(
            ShapeKind.POLYGON, "board-frame",
            (Point2D(q("9"), q("2"), "board-frame"), Point2D(q("11"), q("2"), "board-frame"),
             Point2D(q("11"), q("4"), "board-frame"), Point2D(q("9"), q("4"), "board-frame")),
            holes=observed((), "/cutouts/outside/holes"),
        )
        outside = replace(unsupported, primitive_id="cutout-outside",
                           geometry=observed(outside_geometry))
        with self.assertRaises(RoutingIrError) as outside_error:
            build_routing_problem(replace(board, primitives=(*board.primitives, outside)),
                                  grid_pitch_mm="1", rules=global_rules())
        self.assertEqual(outside_error.exception.code, "routing_ir_physical_region_bounds_invalid")

        unknown_holes = replace(
            unsupported, primitive_id="cutout-unknown-holes",
            geometry=observed(Geometry(
                ShapeKind.POLYGON, "board-frame",
                (Point2D(q("4"), q("2"), "board-frame"), Point2D(q("6"), q("2"), "board-frame"),
                 Point2D(q("6"), q("4"), "board-frame")),
                holes=unknown("cutout_holes_not_captured"),
            )),
        )
        with self.assertRaises(RoutingIrError) as holes_error:
            build_routing_problem(replace(board, primitives=(*board.primitives, unknown_holes)),
                                  grid_pitch_mm="1", rules=global_rules())
        self.assertEqual(holes_error.exception.code, "routing_ir_cutout_holes_unknown")

        unknown_circle = replace(
            unknown_cutout, primitive_id="hole-unknown-center", kind=PrimitiveKind.HOLE,
            geometry=observed(Geometry(
                ShapeKind.CIRCLE, "board-frame", center=unknown("center_not_captured"),
                radius=observed(q("0.5")),
            )),
        )
        with self.assertRaises(RoutingIrError) as center_error:
            build_routing_problem(replace(board, primitives=(*board.primitives, unknown_circle)),
                                  grid_pitch_mm="1", rules=global_rules())
        self.assertEqual(center_error.exception.code, "routing_ir_physical_region_center_unknown")

    def test_circle_hole_uses_transformed_center_and_conservative_all_layer_aabb(self):
        board = board_fixture()
        hole_frame = CoordinateFrame(
            "hole-frame", FrameKind.FOOTPRINT_LOCAL, LengthUnit.INCH,
            observed(Handedness.RIGHT), "board-frame",
            observed(AffineTransform2D((Decimal("2"), Decimal("0"), Decimal("1"), Decimal("1")),
                                       q("0"), q("2.46")), "/frames/hole/transform"),
            (evidence("/frames/hole"),),
        )
        back_layer = Layer("layer-bcu", observed("B.Cu"), observed("copper"), observed(True),
                           observed(True), observed("board-frame"), (evidence("/layers/bcu"),))
        board = replace(board, layers=(*board.layers, back_layer),
                        frames=(*board.frames, hole_frame), coverage={
            **board.coverage,
            "layers": replace(board.coverage["layers"], expected=2, observed=2),
            "frames": replace(board.coverage["frames"],
                              expected=len(board.frames) + 1, observed=len(board.frames) + 1),
        })
        hole = BoardPrimitive(
            "mount-hole-1", PrimitiveKind.HOLE,
            observed(Geometry(
                ShapeKind.CIRCLE, "hole-frame",
                center=observed(Point2D(
                    Quantity(Decimal("0.1"), LengthUnit.INCH),
                    Quantity(Decimal("0.05"), LengthUnit.INCH), "hole-frame",
                )),
                radius=observed(Quantity(Decimal("0.01"), LengthUnit.INCH)),
            )),
            unknown("physical_hole_all_layers_blocked_conservatively"),
            unknown("hole_has_no_net"), (evidence("/holes/mount-hole-1"),),
        )

        problem, provenance = build_routing_problem(
            replace(board, primitives=(*board.primitives, hole)),
            grid_pitch_mm="0.5", rules=global_rules(),
        )
        obstacle = next(row for row in problem["obstacles"]
                        if row["id"] == "physical-region:mount-hole-1")

        self.assertEqual(obstacle, {
            "id": "physical-region:mount-hole-1", "min_x": 11, "min_y": 6,
            "max_x": 15, "max_y": 8, "layers": ["F.Cu", "B.Cu"],
        })
        physical_hole = provenance["physical_obstacles"][0]
        self.assertEqual(physical_hole["kind"], PrimitiveKind.HOLE.value)
        self.assertEqual(physical_hole["source_geometry"], "circle_aabb")
        self.assertEqual(tuple(Decimal(physical_hole[key]) for key in ("x", "y", "width", "height")),
                         (Decimal("5.588"), Decimal("3.476"), Decimal("1.524"), Decimal("0.508")))

        result = route_board_ir(replace(board, primitives=(*board.primitives, hole)),
                                grid_pitch_mm="0.5", rules=global_rules())
        self.assertEqual(result["independent_grid_verification"], "partial")
        self.assertEqual(result["routes"][0]["status"], "unrouted")
        self.assertEqual(result["routes"][0]["reason"], "no_grid_path_within_constraints")

        circular_cutout = replace(hole, primitive_id="circular-cutout-1", kind=PrimitiveKind.CUTOUT)
        cutout_problem, cutout_provenance = build_routing_problem(
            replace(board, primitives=(*board.primitives, circular_cutout)),
            grid_pitch_mm="0.5", rules=global_rules(),
        )
        self.assertIn("physical-region:circular-cutout-1",
                      {row["id"] for row in cutout_problem["obstacles"]})
        self.assertEqual(cutout_provenance["physical_obstacles"][0]["source_geometry"], "circle_aabb")

        bad_radius = replace(
            hole, primitive_id="hole-unknown-radius",
            geometry=observed(Geometry(
                ShapeKind.CIRCLE, "board-frame",
                center=observed(Point2D(q("6"), q("3"), "board-frame")),
                radius=unknown("radius_not_captured"),
            )),
        )
        with self.assertRaises(RoutingIrError) as radius_error:
            build_routing_problem(replace(board, primitives=(*board.primitives, bad_radius)),
                                  grid_pitch_mm="0.5", rules=global_rules())
        self.assertEqual(radius_error.exception.code, "routing_ir_physical_region_radius_unknown")

    def test_circle_hole_unit_ratio_and_shear_keep_full_affine_bounds(self):
        board = board_fixture()
        local_frame = CoordinateFrame(
            "mil-hole-frame", FrameKind.FOOTPRINT_LOCAL, LengthUnit.MIL,
            observed(Handedness.RIGHT), "board-frame",
            observed(AffineTransform2D((Decimal("2"), Decimal("0"), Decimal("1"), Decimal("1")),
                                       q("2"), q("1")), "/frames/mil-hole/transform"),
            (evidence("/frames/mil-hole"),),
        )
        hole = BoardPrimitive(
            "mixed-unit-hole", PrimitiveKind.HOLE,
            observed(Geometry(
                ShapeKind.CIRCLE, local_frame.frame_id,
                center=observed(Point2D(
                    Quantity(Decimal("100"), LengthUnit.MIL),
                    Quantity(Decimal("50"), LengthUnit.MIL), local_frame.frame_id,
                )),
                radius=observed(q("0.01")),
            )),
            unknown("hole_layer_map_not_used_for_all_layer_block"),
            unknown("hole_has_no_net"), (evidence("/holes/mixed-unit-hole"),),
        )
        board = replace(
            board, frames=(*board.frames, local_frame), primitives=(*board.primitives, hole),
            coverage={
                **board.coverage,
                "frames": replace(board.coverage["frames"],
                                  expected=len(board.frames) + 1, observed=len(board.frames) + 1),
                "primitives": replace(board.coverage["primitives"],
                                      expected=len(board.primitives) + 1,
                                      observed=len(board.primitives) + 1),
            },
        )

        _, provenance = build_routing_problem(board, grid_pitch_mm="0.02", rules=global_rules())

        region = provenance["physical_obstacles"][0]
        self.assertLessEqual(Decimal(region["x"]), Decimal("8.32"))
        self.assertGreaterEqual(Decimal(region["x_max"]), Decimal("8.38"))
        self.assertLessEqual(Decimal(region["y"]), Decimal("2.26"))
        self.assertGreaterEqual(Decimal(region["y_max"]), Decimal("2.28"))
        self.assertEqual(Fraction(Decimal(region["x"])) + Fraction(Decimal(region["width"])),
                         Fraction(Decimal(region["x_max"])))
        self.assertEqual(Fraction(Decimal(region["y"])) + Fraction(Decimal(region["height"])),
                         Fraction(Decimal(region["y_max"])))

    def test_observed_ir_builds_and_routes_a_two_pad_net_candidate(self):
        board = board_fixture()
        board = replace(board, components=tuple(
            replace(component, pads=(replace(
                component.pads[0],
                shape=replace(component.pads[0].shape, corner_radius=observed(
                    q("0"), f"/pads/{component.pads[0].pad_id}/corner_radius",
                    component.pads[0].pad_id,
                )),
            ),))
            for component in board.components
        ))
        result = route_board_ir(board, grid_pitch_mm="1", rules=global_rules())

        self.assertEqual(result["status"], "candidate")
        self.assertTrue(result["candidate_only"])
        self.assertFalse(result["eda_written"])
        self.assertFalse(result["drc_verified"])
        self.assertEqual(result["independent_grid_verification"], "pass")
        self.assertEqual(result["routing_scope"], "native_supported_nets")
        self.assertEqual(result["routes"][0]["net_id"], "net-1")
        self.assertEqual(result["routes"][0]["status"], "routed")
        copper = result["copper_connectivity_verification"]
        self.assertEqual(copper["schema"], "pcb-agent-board-copper-verification/1")
        self.assertEqual(copper["status"], "pass")
        self.assertEqual(copper["scope"], "all_captured_board_nets")
        self.assertEqual(copper["checked_net_count"], len(board.nets))
        self.assertEqual(copper["native_drc"], "not_performed")
        self.assertTrue(result["rule_evidence"]["trace_width_mm"])
        self.assertEqual(result["grid_transform"], {
            "frame_id": "board-frame", "origin_mm": {"x": "0", "y": "0"},
            "pitch_mm": "1", "coordinate_status": "board_frame_grid_cell_centers",
        })
        self.assertTrue(result["candidate_operations"])
        self.assertTrue(all(operation["type"] == "track.create"
                            for operation in result["candidate_operations"]))
        self.assertEqual(result["candidate_operations"][0]["width_mm"], "0.10")

    def test_ratline_pairs_select_only_the_exact_named_net(self):
        pair = {
            "ratline_id": "ratline-net-2",
            "net_name": "N2",
            "start_pad_id": "pad-3",
            "end_pad_id": "pad-4",
        }
        board = ratline_ready_board(board_with_two_nets())
        board = replace(board, components=tuple(
            replace(component, pads=(replace(
                component.pads[0],
                shape=replace(component.pads[0].shape, corner_radius=observed(
                    q("0"), f"/pads/{component.pads[0].pad_id}/corner_radius",
                    component.pads[0].pad_id,
                )),
            ),))
            for component in board.components
        ))
        capture = ratline_capture_for([pair])

        problem, provenance = build_routing_problem(
            board, grid_pitch_mm="1", rules=global_rules(), ratline_pairs=[pair],
            ratline_capture=capture, expected_capture_sha256="a" * 64,
        )
        result = route_board_ir(
            board, grid_pitch_mm="1", rules=global_rules(), ratline_pairs=[pair],
            ratline_capture=capture, expected_capture_sha256="a" * 64,
        )

        self.assertEqual([row["id"] for row in problem["nets"]], ["net-2"])
        self.assertEqual(problem["nets"][0]["terminal_pad_ids"], ["pad-3", "pad-4"])
        self.assertEqual(provenance["routing_scope"], "native_ratline_pairs")
        self.assertEqual(result["routing_scope"], "native_ratline_pairs")
        self.assertEqual(result["status"], "partial_candidate")
        self.assertEqual(result["independent_grid_verification"], "pass")
        self.assertEqual(result["ratline_pair_count"], 1)
        self.assertEqual(len(result["routes"]), 1)
        self.assertEqual(result["routes"][0]["net_id"], "net-2")
        self.assertEqual(result["routes"][0]["ratline_id"], "ratline-net-2")
        self.assertEqual(result["routes"][0]["start_pad_id"], "pad-3")
        self.assertEqual(result["routes"][0]["end_pad_id"], "pad-4")
        self.assertEqual(result["ratline_pair_provenance"][0]["net_name"], "N2")
        self.assertEqual(result["ratline_capture_provenance"], capture)
        copper_check = result["copper_connectivity_verification"]
        self.assertEqual(copper_check["status"], "pass")
        self.assertEqual(copper_check["scope"], "selected_ratline_endpoint_pairs_only")
        self.assertEqual(copper_check["checked_pair_count"], 1)
        self.assertEqual(copper_check["pairs"][0]["ratline_id"], "ratline-net-2")
        self.assertTrue(copper_check["pairs"][0]["endpoint_connected"])
        self.assertTrue(copper_check["pairs"][0]["candidate_route_used"])
        self.assertFalse(copper_check["whole_net_connectivity"] == "proven")
        self.assertEqual(copper_check["native_drc"], "not_performed")
        self.assertFalse(result["drc_verified"])
        self.assertFalse(result["eda_written"])

    def test_tscircuit_trace_hint_is_bound_to_one_port_pad_pair_and_used_only_as_soft_waypoints(self):
        pair = {"ratline_id": "ratline-net-2", "net_name": "N2",
                "start_pad_id": "pad-3", "end_pad_id": "pad-4"}
        board = ratline_ready_board(board_with_two_nets())
        board = replace(board, components=tuple(
            replace(component, pads=(replace(
                component.pads[0],
                shape=replace(component.pads[0].shape, corner_radius=observed(
                    q("0"), f"/pads/{component.pads[0].pad_id}/corner_radius",
                    component.pads[0].pad_id,
                )),
            ),)) for component in board.components
        ))
        bundle = {
            "schema": "tscircuit-pcb-trace-hint-bundle/1",
            "board_id": board.board_id,
            "pcb_capture_sha256": "a" * 64,
            "coordinate_unit": "m",
            "coordinate_transform": {
                "board_frame_id": "board-frame",
                "matrix": ["0", "-1", "1", "0"],
                "offset_mm": {"x": "11", "y": "-3"},
            },
            "hints": [{
                "type": "pcb_trace_hint", "pcb_trace_hint_id": "hint-1",
                "pcb_component_id": "tsc-component-3", "pcb_port_id": "tsc-port-3",
                "route": [{"x": "0.007", "y": "0.004"}],
            }],
            "port_crosswalk": [{
                "pcb_component_id": "tsc-component-3", "pcb_port_id": "tsc-port-3",
                "ir_component_id": "component-3", "ir_pad_id": "pad-3",
            }],
        }
        bundle_digest = hashlib.sha256(json.dumps(
            bundle, ensure_ascii=False, sort_keys=True, separators=(",", ":"),
        ).encode("utf-8")).hexdigest()
        result = route_board_ir(
            board, grid_pitch_mm="1", rules=global_rules(), ratline_pairs=[pair],
            ratline_capture=ratline_capture_for([pair]), expected_capture_sha256="a" * 64,
            trace_hint_bundle=bundle, expected_trace_hint_bundle_sha256=bundle_digest,
        )

        usage = result["trace_hint_usage"]
        self.assertEqual(usage["schema"], "pcb-agent-tscircuit-trace-hints/1")
        self.assertEqual(usage["bundle_sha256"], bundle_digest)
        self.assertEqual(usage["hint_count"], 1)
        self.assertEqual(result["routes"][0]["trace_hint"], {
            "id": "hint-1", "status": usage["status"],
        })
        self.assertEqual(usage["status"], "applied")
        self.assertIn({"x": 7, "y": 4, "layer": "F.Cu"}, result["routes"][0]["path"])
        self.assertEqual(result["independent_grid_verification"], "pass")
        self.assertFalse(result["eda_written"])
        self.assertFalse(result["drc_verified"])

    def test_tscircuit_trace_hint_rejects_bundle_digest_and_pad_net_identity_drift(self):
        pair = {"ratline_id": "ratline-net-2", "net_name": "N2",
                "start_pad_id": "pad-3", "end_pad_id": "pad-4"}
        board = ratline_ready_board(board_with_two_nets())
        board = replace(board, components=tuple(
            replace(component, pads=(replace(
                component.pads[0],
                shape=replace(component.pads[0].shape, corner_radius=observed(
                    q("0"), f"/pads/{component.pads[0].pad_id}/corner_radius",
                    component.pads[0].pad_id,
                )),
            ),)) for component in board.components
        ))
        bundle = {
            "schema": "tscircuit-pcb-trace-hint-bundle/1", "board_id": board.board_id,
            "pcb_capture_sha256": "a" * 64, "coordinate_unit": "mm",
            "coordinate_transform": {"board_frame_id": "board-frame", "matrix": [1, 0, 0, 1],
                                      "offset_mm": {"x": 0, "y": 0}},
            "hints": [{"type": "pcb_trace_hint", "pcb_trace_hint_id": "hint-1",
                       "pcb_component_id": "tsc-component-3", "pcb_port_id": "tsc-port-3",
                       "route": [{"x": 7, "y": 4}]}],
            "port_crosswalk": [{"pcb_component_id": "tsc-component-3", "pcb_port_id": "tsc-port-3",
                                "ir_component_id": "component-3", "ir_pad_id": "pad-3"}],
        }
        digest = hashlib.sha256(json.dumps(bundle, ensure_ascii=False, sort_keys=True,
                                           separators=(",", ":")).encode("utf-8")).hexdigest()
        kwargs = {"grid_pitch_mm": "1", "rules": global_rules(), "ratline_pairs": [pair],
                  "ratline_capture": ratline_capture_for([pair]), "expected_capture_sha256": "a" * 64,
                  "trace_hint_bundle": bundle, "expected_trace_hint_bundle_sha256": digest}
        with self.assertRaises(RoutingIrError) as digest_error:
            route_board_ir(board, **{**kwargs, "expected_trace_hint_bundle_sha256": "b" * 64})
        self.assertEqual(digest_error.exception.code, "routing_ir_trace_hint_bundle_digest_mismatch")

        bad_bundle = {**bundle, "port_crosswalk": [{**bundle["port_crosswalk"][0], "ir_pad_id": "pad-1"}]}
        bad_digest = hashlib.sha256(json.dumps(bad_bundle, ensure_ascii=False, sort_keys=True,
                                              separators=(",", ":")).encode("utf-8")).hexdigest()
        with self.assertRaises(RoutingIrError) as mapping_error:
            route_board_ir(board, **{**kwargs, "trace_hint_bundle": bad_bundle,
                                     "expected_trace_hint_bundle_sha256": bad_digest})
        self.assertEqual(mapping_error.exception.code, "routing_ir_trace_hint_crosswalk_pad_mismatch")

    def test_ratline_pairs_route_distinct_pairs_on_the_same_multi_terminal_net(self):
        pairs = [
            {"ratline_id": "pair-1", "net_name": "N1",
             "start_pad_id": "pad-1", "end_pad_id": "pad-2"},
            {"ratline_id": "pair-2", "net_name": "N1",
             "start_pad_id": "pad-2", "end_pad_id": "pad-3"},
        ]

        result = route_board_ir(
            ratline_ready_board(board_fixture(("2", "5", "8"))), grid_pitch_mm="1", rules=global_rules(),
            ratline_pairs=pairs, ratline_capture=ratline_capture_for(pairs),
            expected_capture_sha256="a" * 64,
        )

        self.assertEqual(result["status"], "partial_candidate")
        self.assertEqual([row["ratline_id"] for row in result["routes"]], ["pair-1", "pair-2"])
        self.assertEqual([(row["start_pad_id"], row["end_pad_id"]) for row in result["routes"]],
                         [("pad-1", "pad-2"), ("pad-2", "pad-3")])
        self.assertTrue(all(row["net_id"] == "net-1" for row in result["routes"]))

    def test_ratline_pair_mode_accepts_only_verified_tht_layer_span_and_drill_facts(self):
        pair = {"ratline_id": "pair-tht", "net_name": "N1",
                "start_pad_id": "pad-1", "end_pad_id": "pad-2"}
        board = ratline_tht_board()

        result = route_board_ir(
            board, grid_pitch_mm="0.25", rules=global_rules(), ratline_pairs=[pair],
            ratline_capture=ratline_capture_for([pair]), expected_capture_sha256="a" * 64,
        )

        self.assertEqual(result["status"], "partial_candidate")
        self.assertEqual(result["independent_grid_verification"], "pass")
        self.assertTrue(any("complete_active_copper_layer_span" in item
                            for item in result["limitations"]))

        inner_layer = Layer(
            "layer-icu", observed("In1.Cu"), observed("copper"), observed(True), observed(True),
            observed("board-frame"), (evidence("/layers/inner"),),
        )
        incomplete_board = replace(board, layers=(*board.layers, inner_layer), coverage={
            **board.coverage, "layers": Coverage(CoverageStatus.COMPLETE, 2, 2),
        })
        with self.assertRaises(RoutingIrError) as error:
            build_routing_problem(
                incomplete_board, grid_pitch_mm="0.25", rules=global_rules(), ratline_pairs=[pair],
                ratline_capture=ratline_capture_for([pair]), expected_capture_sha256="a" * 64,
            )
        self.assertEqual(error.exception.code, "routing_ir_ratline_plated_pad_layer_span_incomplete")

    def test_ratline_pairs_reject_unobserved_net_name(self):
        pair = {"ratline_id": "pair-1", "net_name": "N2",
                "start_pad_id": "pad-1", "end_pad_id": "pad-2"}

        with self.assertRaises(RoutingIrError) as error:
            build_routing_problem(
                ratline_ready_board(board_fixture()), grid_pitch_mm="1", rules=global_rules(),
                ratline_pairs=[pair], ratline_capture=ratline_capture_for([pair]),
                expected_capture_sha256="a" * 64,
            )

        self.assertEqual(error.exception.code, "routing_ir_ratline_net_not_observed")

    def test_ratline_pairs_reject_ambiguous_observed_net_name(self):
        board = ratline_ready_board(board_with_two_nets())
        board = replace(board, nets=(board.nets[0], replace(
            board.nets[1], name=observed("N1", "/details/nets/1/name"),
        )))
        pair = {"ratline_id": "pair-1", "net_name": "N1",
                "start_pad_id": "pad-1", "end_pad_id": "pad-2"}

        with self.assertRaises(RoutingIrError) as error:
            build_routing_problem(
                board, grid_pitch_mm="1", rules=global_rules(), ratline_pairs=[pair],
                ratline_capture=ratline_capture_for([pair]), expected_capture_sha256="a" * 64,
            )

        self.assertEqual(error.exception.code, "routing_ir_ratline_net_name_ambiguous")

    def test_ratline_pairs_allow_partial_whole_net_coverage_with_exact_pad_net_facts(self):
        board = ratline_ready_board(board_fixture())
        net = replace(board.nets[0], member_coverage=Coverage(CoverageStatus.PARTIAL, 7, 2))
        components = tuple(replace(
            component,
            coverage={**component.coverage, "pads": Coverage(CoverageStatus.PARTIAL, 1, 1)},
        ) for component in board.components)
        board = replace(board, nets=(net,), components=components)
        pair = {"ratline_id": "pair-1", "net_name": "N1",
                "start_pad_id": "pad-1", "end_pad_id": "pad-2"}

        result = route_board_ir(
            board, grid_pitch_mm="1", rules=global_rules(), ratline_pairs=[pair],
            ratline_capture=ratline_capture_for([pair]), expected_capture_sha256="a" * 64,
        )

        self.assertEqual(result["routing_scope"], "native_ratline_pairs")
        self.assertEqual(result["status"], "partial_candidate")
        self.assertIn("whole-net member coverage", result["limitations"][-1])

    def test_ratline_pairs_reject_net_name_evidence_from_another_capture(self):
        board = ratline_ready_board(board_fixture())
        net = replace(board.nets[0], name=observed("N1", "/details/nets/0/name"))
        foreign_ref = replace(evidence("/details/nets/0/name"), artifact_sha256="b" * 64,
                              capture_id="other-capture")
        net = replace(net, name=replace(net.name, evidence_refs=(foreign_ref,)))
        board = replace(board, nets=(net,))
        pair = {"ratline_id": "pair-1", "net_name": "N1",
                "start_pad_id": "pad-1", "end_pad_id": "pad-2"}

        with self.assertRaises(RoutingIrError) as error:
            build_routing_problem(
                board, grid_pitch_mm="1", rules=global_rules(), ratline_pairs=[pair],
                ratline_capture=ratline_capture_for([pair]), expected_capture_sha256="a" * 64,
            )

        self.assertEqual(error.exception.code, "routing_ir_ratline_capture_source_mismatch")

    def test_ratline_pairs_bind_pair_digest_to_pcb_capture_sha(self):
        board = ratline_ready_board(board_fixture())
        pair = {"ratline_id": "pair-1", "net_name": "N1",
                "start_pad_id": "pad-1", "end_pad_id": "pad-2"}
        capture = ratline_capture_for([pair])
        capture["pair_set_sha256"] = "0" * 64

        with self.assertRaises(RoutingIrError) as error:
            build_routing_problem(
                board, grid_pitch_mm="1", rules=global_rules(), ratline_pairs=[pair],
                ratline_capture=capture, expected_capture_sha256="a" * 64,
            )

        self.assertEqual(error.exception.code, "routing_ir_ratline_capture_digest_mismatch")
        capture = ratline_capture_for([pair])
        capture["pcb_capture_sha256"] = "b" * 64
        with self.assertRaises(RoutingIrError) as error:
            build_routing_problem(
                board, grid_pitch_mm="1", rules=global_rules(), ratline_pairs=[pair],
                ratline_capture=capture, expected_capture_sha256="a" * 64,
            )
        self.assertEqual(error.exception.code, "routing_ir_ratline_capture_binding_mismatch")

    def test_ratline_pairs_reject_pad_outside_selected_net_membership(self):
        pair = {"ratline_id": "pair-1", "net_name": "N1",
                "start_pad_id": "pad-1", "end_pad_id": "pad-3"}

        with self.assertRaises(RoutingIrError) as error:
            build_routing_problem(
                ratline_ready_board(board_with_two_nets()), grid_pitch_mm="1", rules=global_rules(),
                ratline_pairs=[pair], ratline_capture=ratline_capture_for([pair]),
                expected_capture_sha256="a" * 64,
            )

        self.assertEqual(error.exception.code, "routing_ir_ratline_pad_net_mismatch")

    def test_ratline_pairs_reject_pad_net_reference_mismatch(self):
        board = ratline_ready_board(board_fixture(("2", "8")))
        component = board.components[1]
        pad = replace(component.pads[0], net_id=observed(NetReference("net-foreign"), "/pads/pad-2/net"))
        board = replace(board, components=(board.components[0], replace(component, pads=(pad,))))
        pair = {"ratline_id": "pair-1", "net_name": "N1",
                "start_pad_id": "pad-1", "end_pad_id": "pad-2"}

        with self.assertRaises(RoutingIrError) as error:
            build_routing_problem(
                board, grid_pitch_mm="1", rules=global_rules(), ratline_pairs=[pair],
                ratline_capture=ratline_capture_for([pair]), expected_capture_sha256="a" * 64,
            )

        self.assertEqual(error.exception.code, "routing_ir_ratline_pad_net_mismatch")

    def test_ratline_pairs_reject_duplicate_ids(self):
        pair = {"ratline_id": "duplicate", "net_name": "N1",
                "start_pad_id": "pad-1", "end_pad_id": "pad-2"}
        duplicate = {**pair, "start_pad_id": "pad-2", "end_pad_id": "pad-1"}

        with self.assertRaises(RoutingIrError) as error:
            build_routing_problem(
                board_fixture(), grid_pitch_mm="1", rules=global_rules(),
                ratline_pairs=[pair, duplicate],
            )

        self.assertEqual(error.exception.code, "routing_ir_ratline_id_duplicate")

    def test_ratline_pairs_require_bounded_list_and_exact_pair_shape(self):
        pair = {"ratline_id": "pair-1", "net_name": "N1",
                "start_pad_id": "pad-1", "end_pad_id": "pad-2"}
        cases = (
            ((), "routing_ir_ratline_pairs_invalid"),
            ([], "routing_ir_ratline_pair_count_invalid"),
            ([pair] * 1001, "routing_ir_ratline_pair_count_invalid"),
            ([{**pair, "extra": "field"}], "routing_ir_ratline_pair_schema_invalid"),
            ([{**pair, "ratline_id": ""}], "routing_ir_ratline_pair_schema_invalid"),
            ([{**pair, "end_pad_id": "pad-1"}], "routing_ir_ratline_endpoints_not_distinct"),
        )

        for pairs, expected_code in cases:
            with self.subTest(expected_code=expected_code):
                with self.assertRaises(RoutingIrError) as error:
                    build_routing_problem(
                        board_fixture(), grid_pitch_mm="1", rules=global_rules(), ratline_pairs=pairs,
                    )
                self.assertEqual(error.exception.code, expected_code)

    def test_ratline_pair_mode_retains_existing_track_obstacles(self):
        board = ratline_ready_board(board_fixture())
        track = BoardPrimitive(
            "track-existing-1", PrimitiveKind.TRACK,
            observed(Geometry(
                ShapeKind.SEGMENT, "board-frame",
                (Point2D(q("4"), q("3"), "board-frame"),
                 Point2D(q("6"), q("3"), "board-frame")),
                width=observed(q("0.2"), "/tracks/track-existing-1/width"),
            )),
            observed(("layer-fcu",), "/tracks/track-existing-1/layers"),
            observed(NetReference("net-1"), "/tracks/track-existing-1/net"),
            (evidence("/tracks/track-existing-1"),),
        )
        board = replace(board, primitives=(*board.primitives, track), coverage={
            **board.coverage, "primitives": Coverage(CoverageStatus.COMPLETE, 2, 2),
        })
        pair = {"ratline_id": "pair-1", "net_name": "N1",
                "start_pad_id": "pad-1", "end_pad_id": "pad-2"}

        problem, provenance = build_routing_problem(
            board, grid_pitch_mm="1", rules=global_rules(), ratline_pairs=[pair],
            ratline_capture=ratline_capture_for([pair]), expected_capture_sha256="a" * 64,
        )

        obstacle = next(row for row in problem["obstacles"]
                        if row["id"] == "existing-track:track-existing-1")
        self.assertEqual(obstacle["net_id"], "net-1")
        self.assertTrue(any(row["id"] == "track-existing-1"
                            for row in provenance["physical_obstacles"]))

    def test_observed_board_rules_feed_router_without_manual_rule_overrides(self):
        result = route_board_ir(constrained_board(), grid_pitch_mm="1")

        self.assertEqual(result["status"], "candidate")
        self.assertEqual(result["rule_evidence"]["edge_clearance_mm"],
                         ["/constraints/edge-clearance/kind", "/constraints/edge-clearance/value",
                          "/constraints/edge-clearance/applicability", "/constraints/edge-clearance"])
        self.assertEqual(result["routes"][0]["status"], "routed")

    def test_empty_override_mapping_uses_captured_board_rules(self):
        result = route_board_ir(constrained_board(), grid_pitch_mm="1", rules={})

        self.assertEqual(result["status"], "candidate")
        self.assertIn("trace_width_mm", result["rule_evidence"])
        self.assertIn("clearance_mm", result["rule_evidence"])

    def test_partial_rule_input_inherits_captured_via_drill(self):
        board = constrained_board()
        drill_rule = Constraint(
            "via-drill", observed(ConstraintKind.VIA, "/constraints/via-drill/kind"),
            observed({"parameter": "via_drill_mm", "value": "0.05", "unit": "mm"},
                     "/constraints/via-drill/value"),
            observed("all_nets", "/constraints/via-drill/applicability"),
            (evidence("/constraints/via-drill"),),
        )
        constraints = (*board.constraints, drill_rule)
        board = replace(board, constraints=constraints, coverage={
            **board.coverage,
            "constraints": Coverage(CoverageStatus.COMPLETE, len(constraints), len(constraints)),
        })
        rules = extract_design_constraints(board).routing_input_facts()
        rules.pop("via_drill_mm")

        result = route_board_ir(board, grid_pitch_mm="1", rules=rules)

        self.assertEqual(result["rule_evidence"]["via_drill_mm"], [
            "/constraints/via-drill/kind", "/constraints/via-drill/value",
            "/constraints/via-drill/applicability", "/constraints/via-drill",
        ])
        conflicting_drill_rule = Constraint(
            "via-drill-conflict", observed(ConstraintKind.VIA, "/constraints/via-drill-conflict/kind"),
            observed({"parameter": "via_drill_mm", "value": "0.075", "unit": "mm"},
                     "/constraints/via-drill-conflict/value"),
            observed("all_nets", "/constraints/via-drill-conflict/applicability"),
            (evidence("/constraints/via-drill-conflict"),),
        )
        conflicting_constraints = (*board.constraints, conflicting_drill_rule)
        conflicting_board = replace(board, constraints=conflicting_constraints, coverage={
            **board.coverage,
            "constraints": Coverage(CoverageStatus.COMPLETE, len(conflicting_constraints),
                                    len(conflicting_constraints)),
        })
        with self.assertRaises(RoutingIrError) as error:
            route_board_ir(conflicting_board, grid_pitch_mm="1", rules={})
        self.assertEqual(error.exception.code, "routing_ir_design_constraints_unresolved")

    def test_captured_constraints_cannot_be_overridden_by_external_rule_values(self):
        with self.assertRaises(RoutingIrError) as error:
            route_board_ir(constrained_board(), grid_pitch_mm="1", rules=global_rules())
        self.assertEqual(error.exception.code, "routing_ir_captured_rules_override_rejected")

    def test_captured_minimum_width_raises_candidate_route_width_and_reports_selection(self):
        board = constrained_board()
        net = board.nets[0]
        minimum_width_refs = (evidence("/constraints/net-width-minimum"), *net.name.evidence_refs)
        minimum_width = Constraint(
            "net-width-minimum",
            Fact(EvidenceStatus.OBSERVED, ConstraintKind.WIDTH, minimum_width_refs),
            Fact(EvidenceStatus.OBSERVED,
                 {"parameter": "minimum_trace_width_mm", "value": "0.12", "unit": "mm"},
                 minimum_width_refs),
            Fact(EvidenceStatus.OBSERVED, "net:" + net.net_id, minimum_width_refs),
            minimum_width_refs,
        )
        constraints = (*board.constraints, minimum_width)
        board = replace(board, constraints=constraints, coverage={
            **board.coverage, "constraints": Coverage(CoverageStatus.COMPLETE, len(constraints), len(constraints)),
        })

        result = route_board_ir(board, grid_pitch_mm="1")

        self.assertEqual(result["status"], "candidate")
        self.assertEqual(result["constraint_coverage"]["status"], "complete")
        route = result["routes"][0]
        self.assertEqual(route["trace_width_mm"], "0.12")
        self.assertEqual(route["minimum_trace_width_mm"], "0.12")
        self.assertEqual(route["trace_width_requested_mm"], "0.1")
        self.assertEqual(route["trace_width_selection"], "raised_to_captured_minimum")
        track_operations = [row for row in result["candidate_operations"] if row["type"] == "track.create"]
        self.assertTrue(track_operations)
        self.assertTrue(all(row["width_mm"] == "0.12" for row in track_operations))

    def test_explicit_minimum_width_legalizes_router_rules_without_constraint_rows(self):
        rules = {**global_rules(), "minimum_trace_width_mm": observed(
            q("0.16"), "/rules/minimum_trace_width")}
        result = route_board_ir(board_fixture(), grid_pitch_mm="1", rules=rules)

        route = result["routes"][0]
        self.assertEqual(route["trace_width_requested_mm"], "0.10")
        self.assertEqual(route["minimum_trace_width_mm"], "0.16")
        self.assertEqual(route["trace_width_mm"], "0.16")
        self.assertEqual(route["trace_width_selection"], "raised_to_captured_minimum")

    def test_unknown_edge_clearance_blocks_route_candidate(self):
        board = constrained_board()
        constraints = tuple(
            replace(row, value=unknown("edge_clearance_not_observed"))
            if row.constraint_id == "edge-clearance" else row
            for row in board.constraints
        )
        board = replace(board, constraints=constraints)

        with self.assertRaises(RoutingIrError) as error:
            route_board_ir(board, grid_pitch_mm="1")

        self.assertEqual(error.exception.code, "routing_ir_design_constraints_unresolved")

    def test_route_candidate_reports_and_validates_objective_profile(self):
        board = constrained_board()
        result = route_board_ir(board, grid_pitch_mm="1", objective_profile="shorter_planar_path")
        self.assertEqual(result["routing_objective"],
                         {"profile": "shorter_planar_path", "planar_cost": 4})
        self.assertEqual(result["constraint_coverage"]["status"], "complete")
        self.assertEqual(result["constraint_coverage"]["expected"],
                         result["constraint_coverage"]["observed"])

        with self.assertRaises(RoutingIrError) as error:
            route_board_ir(board, grid_pitch_mm="1", objective_profile="untrusted")
        self.assertEqual(error.exception.code, "routing_ir_objective_profile_invalid")

    def test_partial_constraint_coverage_cannot_produce_route_candidate(self):
        board = constrained_board()
        board = replace(board, coverage={
            **board.coverage,
            "constraints": Coverage(CoverageStatus.PARTIAL, len(board.constraints) + 1, len(board.constraints),
                                    "per_net_rule_value_unknown"),
        })

        with self.assertRaises(RoutingIrError) as error:
            route_board_ir(board, grid_pitch_mm="1")

        self.assertEqual(error.exception.code, "routing_ir_constraints_coverage_incomplete")

    def test_differential_pair_pins_are_not_routed_as_independent_nets(self):
        board = board_fixture()
        component = board.components[0]
        pin = Pin(
            "logical-pair-pin", observed("1"), unknown("pin_name_unknown"),
            observed(NetReference("net-1")), unknown("pin_nc_unknown"),
            (evidence("/pins/logical-pair-pin"),),
            observed("USB_FS", "/details/pins/0/pinDifferentialPairClass"),
        )
        board = replace(board, components=(replace(component, pins=(pin,)), *board.components[1:]))

        with self.assertRaises(RoutingIrError) as error:
            build_routing_problem(board, grid_pitch_mm="1", rules=global_rules())

        self.assertEqual(error.exception.code, "routing_ir_differential_pair_unsupported")

    def test_differential_pair_inventory_is_required_and_nonempty_inventory_is_not_routed(self):
        board = board_fixture()
        with self.assertRaises(RoutingIrError) as missing:
            build_routing_problem(replace(board, differential_pairs=None,
                                          coverage={key: value for key, value in board.coverage.items()
                                                    if key != "differential_pairs"}),
                                  grid_pitch_mm="1", rules=global_rules())
        self.assertEqual(missing.exception.code, "routing_ir_differential_pair_inventory_incomplete")

        pair_board = board_with_two_nets()
        pair = DifferentialPair(
            "pair-usb", observed("USB"), observed(NetReference("net-1")),
            observed(NetReference("net-2")), (evidence("/differential_pairs/0"),),
        )
        with self.assertRaises(RoutingIrError) as unsupported:
            build_routing_problem(replace(pair_board, differential_pairs=(pair,), coverage={
                **pair_board.coverage, "differential_pairs": Coverage(CoverageStatus.COMPLETE, 1, 1),
            }), grid_pitch_mm="1", rules=global_rules())
        self.assertEqual(unsupported.exception.code, "routing_ir_differential_pair_rules_required")

    def test_matching_differential_pair_routes_on_one_layer_without_vias(self):
        result = route_board_ir(
            differential_pair_board(), grid_pitch_mm="0.25", rules=global_rules(),
            differential_pair_rules={
                "pair-usb": {"pair_spacing_mm": "2", "pair_spacing_tolerance_mm": "0"},
            },
        )

        self.assertEqual(result["independent_grid_verification"], "pass")
        verification = result["differential_pair_verification"]
        self.assertEqual(verification["status"], "pass")
        self.assertEqual(verification["pair_count"], 1)
        self.assertEqual(verification["pairs"], [{
            "pair_id": "pair-usb", "status": "observed", "scope": "software_grid_estimate_only",
            "length_skew_mm_estimate": "0", "via_count_per_leg": 0,
            "bend_count_per_leg": result["routes"][0]["cost"]["bend_count"],
        }])
        self.assertEqual(len(result["routes"]), 2)
        self.assertTrue(all(route["status"] == "routed" for route in result["routes"]))
        self.assertTrue(all(route["vias"] == [] for route in result["routes"]))
        route_layers = [{point["layer"] for point in route["path"]} for route in result["routes"]]
        self.assertEqual(route_layers[0], route_layers[1])
        self.assertEqual(len(route_layers[0]), 1)
        for positive_point, negative_point in zip(result["routes"][0]["path"],
                                                 result["routes"][1]["path"]):
            self.assertEqual(positive_point["layer"], negative_point["layer"])
            self.assertEqual(negative_point["x"] - positive_point["x"], 0)
            self.assertEqual(negative_point["y"] - positive_point["y"], 8)

        invalid_routes = [dict(route) for route in result["routes"]]
        invalid_routes[1] = {**invalid_routes[1],
                             "cost": {**invalid_routes[1]["cost"], "bend_count": None}}
        with patch("pcb_agent.core.routing_from_ir.route_differential_pair", return_value={
            "status": "routed", "pair_id": "pair-usb", "routes": invalid_routes,
        }):
            incomplete = route_board_ir(
                differential_pair_board(), grid_pitch_mm="0.25", rules=global_rules(),
                differential_pair_rules={
                    "pair-usb": {"pair_spacing_mm": "2", "pair_spacing_tolerance_mm": "0"},
                },
            )
        self.assertEqual(incomplete["differential_pair_verification"]["status"], "pass")
        self.assertEqual(incomplete["differential_pair_verification"]["pairs"], [{
            "pair_id": "pair-usb", "status": "unknown", "scope": "software_grid_estimate_only",
            "length_skew_mm_estimate": None, "via_count_per_leg": None, "bend_count_per_leg": None,
        }])

    def test_differential_pair_route_requires_explicit_center_distance_facts(self):
        board = differential_pair_board()
        with self.assertRaises(RoutingIrError) as missing:
            route_board_ir(board, grid_pitch_mm="0.25", rules=global_rules())
        self.assertEqual(missing.exception.code, "routing_ir_differential_pair_rules_required")
        with self.assertRaises(RoutingIrError) as invalid:
            route_board_ir(board, grid_pitch_mm="0.25", rules=global_rules(), differential_pair_rules={
                "pair-usb": {"pair_spacing_mm": "2", "pair_spacing_tolerance_mm": "2"},
            })
        self.assertEqual(invalid.exception.code, "routing_ir_differential_pair_rules_invalid")

    def test_differential_pair_aligns_reversed_net_terminal_order(self):
        result = route_board_ir(
            differential_pair_board(negative_reversed=True), grid_pitch_mm="0.25", rules=global_rules(),
            differential_pair_rules={
                "pair-usb": {"pair_spacing_mm": "2", "pair_spacing_tolerance_mm": "0"},
            },
        )
        self.assertEqual(result["differential_pair_verification"]["status"], "pass")
        negative = next(row for row in result["routes"] if row["net_id"] == "net-2")
        self.assertEqual(negative["path"][0]["x"], 32)
        self.assertEqual(negative["path"][-1]["x"], 8)

    def test_differential_pair_rejects_wrong_parallel_rail_spacing(self):
        with self.assertRaises(RoutingIrError) as error:
            route_board_ir(
                differential_pair_board("3.75"), grid_pitch_mm="0.25", rules=global_rules(),
                differential_pair_rules={
                    "pair-usb": {"pair_spacing_mm": "2", "pair_spacing_tolerance_mm": "0"},
                },
            )
        self.assertEqual(error.exception.code, "routing_ir_differential_pair_endpoint_spacing_mismatch")

    def test_multi_terminal_inventory_is_separate_and_default_router_never_collapses_it(self):
        board = board_fixture(("2", "5", "8"))

        problem, provenance = build_routing_problem(
            board, grid_pitch_mm="1", rules=global_rules(), include_multi_terminal_nets=True,
        )

        self.assertEqual(problem["nets"], [], "single-path route nets remain strictly two-terminal")
        self.assertEqual(problem["multi_terminal_nets"], [{
            "id": "net-1", "terminal_pad_ids": ["pad-1", "pad-2", "pad-3"],
            "allowed_layers": ["F.Cu"],
        }])
        self.assertEqual(provenance["omitted_nets"], [])
        with self.assertRaises(RoutingIrError) as error:
            route_board_ir(board, grid_pitch_mm="1", rules=global_rules())
        self.assertEqual(error.exception.code, "routing_ir_no_supported_two_terminal_nets")

    def test_multi_terminal_inventory_requires_complete_membership(self):
        board = board_fixture(("2", "5", "8"))
        net = replace(board.nets[0], member_coverage=Coverage(CoverageStatus.PARTIAL, 3, 2))
        board = replace(board, nets=(net,))

        with self.assertRaises(RoutingIrError) as error:
            build_routing_problem(board, grid_pitch_mm="1", rules=global_rules(),
                                  include_multi_terminal_nets=True)
        self.assertEqual(error.exception.code, "routing_ir_net_membership_incomplete")

    def test_logical_pin_member_requires_complete_binding_coverage(self):
        board = board_fixture()
        net = replace(board.nets[0],
                      members=(*board.nets[0].members,
                               NetMember(NetMemberKind.LOGICAL_PIN, "component-1", "pin-1",
                                         (evidence("/nets/net-1/pin-1"),))),
                      member_coverage=Coverage(CoverageStatus.COMPLETE, 3, 3))
        board = replace(board, nets=(net,), coverage={
            **board.coverage,
            "bindings": Coverage(CoverageStatus.PARTIAL, 1, 0),
        })

        with self.assertRaises(RoutingIrError) as error:
            build_routing_problem(board, grid_pitch_mm="1", rules=global_rules(),
                                  include_multi_terminal_nets=True)
        self.assertEqual(error.exception.code, "routing_ir_binding_coverage_incomplete")

    def test_routing_ir_plan_cli_runs_from_pcb_ir_to_receipt(self):
        project = replace(project_fixture(), boards=(constrained_board(),))
        ir = build_ir(project, AdapterVersion("lceda", "4.1.126", "4.1.126", "1.6.31"))
        request = {"pcb_ir": to_dict(ir), "board_id": "board-1", "grid_pitch_mm": "1"}
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            input_path = root / "request.json"
            input_path.write_text(json.dumps(request), encoding="utf-8")
            with patch("pcb_agent.__main__.Path.cwd", return_value=root), \
                    contextlib.redirect_stdout(io.StringIO()) as output:
                status = main(["routing-ir-plan", "--input", str(input_path),
                               "--receipt", "local/routing-ir.json"])
            summary = json.loads(output.getvalue())
            receipt = json.loads((root / "local/routing-ir.json").read_bytes())

        self.assertEqual(status, 0)
        self.assertEqual(summary["plan_kind"], "routing_from_pcb_ir")
        self.assertEqual(summary["independent_grid_verification"], "pass")
        self.assertEqual(receipt["result"]["routes"][0]["status"], "routed")
        self.assertEqual(receipt["result"]["status"], "candidate")
        self.assertFalse(receipt["eda_access"])
        self.assertEqual(receipt["design_writes"], 0)

    def test_routing_ir_plan_cli_accepts_explicit_evidence_bound_rules(self):
        project = replace(project_fixture(), boards=(board_fixture(),))
        ir = build_ir(project, AdapterVersion("lceda", "4.1.126", "4.1.126", "1.6.31"))
        request = {"pcb_ir": to_dict(ir), "board_id": "board-1", "grid_pitch_mm": "1",
                   "rules": to_dict(global_rules())}
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            input_path = root / "request.json"
            input_path.write_text(json.dumps(request), encoding="utf-8")
            with patch("pcb_agent.__main__.Path.cwd", return_value=root), \
                    contextlib.redirect_stdout(io.StringIO()) as output:
                status = main(["routing-ir-plan", "--input", str(input_path),
                               "--receipt", "local/routing-ir-explicit-rules.json"])
            summary = json.loads(output.getvalue())

        self.assertEqual(status, 0)
        self.assertEqual(summary["independent_grid_verification"], "pass")

    def test_unknown_frame_transform_blocks_candidate_generation(self):
        board = board_fixture()
        local = replace(board.frames[1], to_parent=unknown("transform_not_captured"))
        board = replace(board, frames=(board.frames[0], local, board.frames[2]))

        with self.assertRaises(RoutingIrError) as error:
            route_board_ir(board, grid_pitch_mm="1", rules=global_rules())
        self.assertEqual(error.exception.code, "routing_ir_frame_transform_unknown")


if __name__ == "__main__":
    unittest.main()
