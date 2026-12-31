from dataclasses import replace
from decimal import Decimal
import asyncio
import unittest
from unittest.mock import patch

from pcb_agent.core.autodesign import AutodesignError, run_autodesign
from pcb_agent.core.autodesign_repair_loop import run_autodesign_repair_loop
from pcb_agent.core.autodesign_from_ir import (
    AutodesignIrError, build_autodesign_problem, decode_autodesign_ir_request,
    route_locked_board_from_ir,
)
from pcb_agent.core.model import EvidenceStatus
from pcb_agent.core.placement_from_ir import FootprintEnvelope
from pcb_agent.core.pcb_ir_v1 import (
    AdapterVersion, AffineTransform2D, BoardPrimitive, Constraint, ConstraintKind, CoordinateFrame, Coverage, CoverageStatus, Geometry,
    DifferentialPair, Fact, FrameKind, Handedness, LengthUnit, NativeIdentity, NetMember, NetMemberKind, NetReference,
    PadShape, Pin, PinPadBinding, Point2D, PrimitiveKind, Quantity, ShapeKind, UnassignedPad, _canonical, build_ir, to_dict,
)
from pcb_agent.core.routing_from_ir import build_routing_problem
from pcb_agent.core.routing import RoutingError
from tests.test_routing_from_ir import (
    board_fixture, board_with_two_nets, constrained_board, differential_pair_board, evidence, global_rules,
    observed, q, ratline_capture_for,
    ratline_ready_board, unknown,
)
from tests.test_pcb_ir_v1 import project_fixture


def ir_board_and_rules(pad_positions=("2", "8"), *, source_board=None):
    board = source_board if source_board is not None else board_fixture(pad_positions)
    shared_footprint = project_fixture().footprints[0].identity
    envelopes = {}
    components = []
    pad_kinds = {}
    rotations = {}
    for component in board.components:
        reference = component.reference.value
        footprint_id = shared_footprint.native_id
        pad = component.pads[0]
        pad = replace(pad, shape=PadShape(
            observed(ShapeKind.CIRCLE), observed(q("0.4")), observed(q("0.4")),
            pad.shape.corner_radius, pad.shape.hole_diameter,
            observed({"native_hole_json": "null"}, f"/pads/{pad.pad_id}/shape"),
        ))
        component = replace(
            component,
            footprint_identity=observed(shared_footprint),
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
        "allowed_layers_by_net": {net.net_id: ["F.Cu"] for net in board.nets},
        "max_vias_by_net": {net.net_id: 0 for net in board.nets},
    }
    return board, rules


def with_exact_corner_radius_facts(board):
    components = []
    for component in board.components:
        pads = tuple(replace(
            pad, shape=replace(pad.shape, corner_radius=observed(
                q("0"), f"/pads/{pad.pad_id}/corner_radius", pad.pad_id,
            )),
        ) for pad in component.pads)
        components.append(replace(component, pads=pads))
    return replace(board, components=tuple(components))


class AutodesignFromIrTests(unittest.TestCase):
    def test_per_net_routing_rules_reach_autodesign_candidate_operations(self):
        source_board = board_with_two_nets()
        nets_by_id = {net.net_id: net for net in source_board.nets}
        definitions = (
            ("clearance", ConstraintKind.CLEARANCE, "clearance_mm", "0.02", "all_nets", None),
            ("via-diameter", ConstraintKind.VIA, "via_diameter_mm", "0.10", "all_nets", None),
            ("via-clearance", ConstraintKind.VIA, "via_clearance_mm", "0.02", "all_nets", None),
            ("edge-clearance", ConstraintKind.MECHANICAL, "edge_clearance_mm", "0.05", "board", None),
            ("width-net-1", ConstraintKind.WIDTH, "trace_width_mm", "0.06", "net:net-1", "net-1"),
            ("width-net-2", ConstraintKind.WIDTH, "trace_width_mm", "0.03", "net:net-2", "net-2"),
            ("clearance-net-1", ConstraintKind.CLEARANCE, "clearance_mm", "0.01", "net:net-1", "net-1"),
            ("clearance-net-2", ConstraintKind.CLEARANCE, "clearance_mm", "0.08", "net:net-2", "net-2"),
            ("via-diameter-net-1", ConstraintKind.VIA, "via_diameter_mm", "0.40", "net:net-1", "net-1"),
            ("via-diameter-net-2", ConstraintKind.VIA, "via_diameter_mm", "0.60", "net:net-2", "net-2"),
            ("via-clearance-net-1", ConstraintKind.VIA, "via_clearance_mm", "0.01", "net:net-1", "net-1"),
            ("via-clearance-net-2", ConstraintKind.VIA, "via_clearance_mm", "0.10", "net:net-2", "net-2"),
            ("via-drill-net-1", ConstraintKind.VIA, "via_drill_mm", "0.10", "net:net-1", "net-1"),
            ("via-drill-net-2", ConstraintKind.VIA, "via_drill_mm", "0.20", "net:net-2", "net-2"),
        )
        constraints = []
        for constraint_id, kind, parameter, value, applicability, net_id in definitions:
            refs = () if net_id is None else nets_by_id[net_id].name.evidence_refs
            constraints.append(Constraint(
                constraint_id,
                observed(kind, f"/constraints/{constraint_id}/kind"),
                observed({"parameter": parameter, "value": value, "unit": "mm"},
                         f"/constraints/{constraint_id}/value"),
                Fact(EvidenceStatus.OBSERVED, applicability,
                     (evidence(f"/constraints/{constraint_id}/applicability"), *refs)),
                (evidence(f"/constraints/{constraint_id}"), *refs),
            ))
        source_board = replace(source_board, constraints=tuple(constraints), coverage={
            **source_board.coverage,
            "constraints": Coverage(CoverageStatus.COMPLETE, len(constraints), len(constraints)),
        })
        board, rules = ir_board_and_rules(source_board=source_board)
        for key in ("trace_width_mm", "clearance_mm", "via_diameter_mm", "via_clearance_mm",
                    "edge_clearance_mm"):
            rules.pop(key)

        problem = build_autodesign_problem(board, rules, "0.25")
        self.assertEqual(problem["routing"]["rules"]["trace_width_mm"], "0.06")
        self.assertEqual(problem["routing"]["rules"]["clearance_mm"], "0.05")
        self.assertEqual({net["id"]: net["trace_width_mm"] for net in problem["nets"]},
                         {"net-1": "0.06", "net-2": "0.03"})
        self.assertEqual({net["id"]: net["clearance_mm"] for net in problem["nets"]},
                         {"net-1": "0.05", "net-2": "0.08"})
        self.assertEqual({net["id"]: net["via_diameter_mm"] for net in problem["nets"]},
                         {"net-1": "0.4", "net-2": "0.6"})
        self.assertEqual({net["id"]: net["via_clearance_mm"] for net in problem["nets"]},
                         {"net-1": "0.05", "net-2": "0.1"})
        self.assertEqual({net["id"]: net["via_drill_mm"] for net in problem["nets"]},
                         {"net-1": "0.1", "net-2": "0.2"})
        result = run_autodesign(problem)
        self.assertIsNotNone(result["selected"], result["status"])
        self.assertEqual(result["chosen"]["independent_verification_status"], "pass")
        route_clearances = {route["net_id"]: route["clearance_mm"]
                            for route in result["selected"]["routing"]["routes"]}
        self.assertEqual(route_clearances, {"net-1": "0.05", "net-2": "0.08"})
        route_via_sizes = {route["net_id"]: (route["via_diameter_mm"], route["via_clearance_mm"],
                                              route["via_drill_mm"])
                           for route in result["selected"]["routing"]["routes"]}
        self.assertEqual(route_via_sizes, {"net-1": ("0.4", "0.05", "0.1"),
                                           "net-2": ("0.6", "0.1", "0.2")})
        operation_widths = {operation["net_id"]: operation["width_mm"]
                            for operation in result["selected"]["operations"]
                            if operation["type"] == "track.create"}
        self.assertEqual(operation_widths, {"net-1": "0.06", "net-2": "0.03"})

    def test_complete_captured_routing_rules_fill_omitted_request_values(self):
        source_board = constrained_board()
        drill_rule = Constraint(
            "via-drill", observed(ConstraintKind.VIA, "/constraints/via-drill/kind"),
            observed({"parameter": "via_drill_mm", "value": "0.05", "unit": "mm"},
                     "/constraints/via-drill/value"),
            observed("all_nets", "/constraints/via-drill/applicability"),
            (evidence("/constraints/via-drill"),),
        )
        constraints = (*source_board.constraints, drill_rule)
        source_board = replace(source_board, constraints=constraints, coverage={
            **source_board.coverage,
            "constraints": Coverage(CoverageStatus.COMPLETE, len(constraints), len(constraints)),
        })
        board, rules = ir_board_and_rules(source_board=source_board)
        for key in ("trace_width_mm", "clearance_mm", "via_diameter_mm", "via_clearance_mm",
                    "edge_clearance_mm", "pad_kinds_by_id", "footprint_envelopes"):
            rules.pop(key)
        rules.pop("allowed_rotations")
        project = project_fixture()
        footprint = project.footprints[0]
        full_bbox = observed({
            "minX": Quantity(Decimal(-40), LengthUnit.MIL),
            "minY": Quantity(Decimal(-25), LengthUnit.MIL),
            "maxX": Quantity(Decimal(50), LengthUnit.MIL),
            "maxY": Quantity(Decimal(35), LengthUnit.MIL),
        }, f"/footprints/{footprint.identity.native_id}/full_bbox")
        project = replace(project, footprints=(replace(footprint, full_bbox=full_bbox),))
        ir = build_ir(
            replace(project, boards=(board,)),
            AdapterVersion("lceda", "4.1.126", "4.1.126", "1.6.31"),
        )
        raw_rules = {
            "allowed_layers_by_net": rules["allowed_layers_by_net"],
            "max_vias_by_net": rules["max_vias_by_net"],
        }
        request = {"pcb_ir": to_dict(ir), "board_id": board.board_id,
                   "grid_pitch_mm": "0.5", "rules": raw_rules}

        decoded_board, decoded_rules, pitch = decode_autodesign_ir_request(request)
        problem = build_autodesign_problem(decoded_board, decoded_rules, pitch)

        self.assertEqual(problem["routing"]["rules"]["trace_width_mm"], "0.1")
        self.assertEqual(problem["routing"]["rules"]["clearance_mm"], "0.3")
        self.assertEqual(problem["routing"]["rules"]["via_diameter_mm"], "0.2")
        self.assertEqual(problem["routing"]["rules"]["via_clearance_mm"], "0.3")
        self.assertEqual(problem["routing"]["rules"]["via_drill_mm"], "0.05")
        self.assertTrue(all(pad["kind"] == "smd" for pad in problem["pads"]))
        self.assertTrue(all(component["width"] == "2.5400" and component["height"] == "1.7780"
                            for component in problem["placement"]["components"]),
                        repr(problem["placement"]["components"]))
        self.assertTrue(all(component["allowed_rotations"] == [component["pose"]["rotation"]]
                            for component in problem["placement"]["components"]))
        conflicting_rules = dict(decoded_rules)
        conflicting_rules["trace_width_mm"] = observed(q("0.15"), "/rules/manual_trace_width")
        with self.assertRaisesRegex(AutodesignIrError, "autodesign_ir_captured_rule_override"):
            build_autodesign_problem(decoded_board, conflicting_rules, pitch)

    def test_observed_differential_pair_rules_reach_constrained_autodesign_kernel(self):
        board, rules = ir_board_and_rules(source_board=differential_pair_board())
        rules["differential_pair_rules"] = {
            "pair-usb": {"pair_spacing_mm": "2", "pair_spacing_tolerance_mm": "0"},
        }

        problem = build_autodesign_problem(board, rules, Decimal("0.25"))
        self.assertEqual(problem["routing"]["differential_pairs"], [{
            "pair_id": "pair-usb", "positive_net_id": "net-1",
            "negative_net_id": "net-2", "pair_spacing_mm": "2",
            "pair_spacing_tolerance_mm": "0",
        }])

        result = run_autodesign(problem)
        self.assertIsNotNone(result["selected"])
        self.assertEqual(result["chosen"]["independent_verification_status"], "pass")
        self.assertEqual(
            result["selected"]["routing"]["differential_pair_verification"][0]["status"],
            "pass",
        )
        self.assertEqual(result["selected"]["routing"]["independent_verification"]["native_drc"],
                         "not_performed")

    def test_pcb_ir_net_topology_drives_soft_autodesign_placement_objective(self):
        board, rules = ir_board_and_rules()
        first_component = board.components[0]
        pin = Pin(
            "pin-1", observed("1", "/pins/pin-1/number"), observed("SIG", "/pins/pin-1/name"),
            observed(NetReference("net-1"), "/pins/pin-1/net"),
            observed(False, "/pins/pin-1/no_connect"), (evidence("/pins/pin-1"),),
        )
        first_component = replace(
            first_component,
            schematic_component_id=observed("schematic-component-1", "/components/component-1/schematic_id"),
            pins=(pin,),
            coverage={**first_component.coverage,
                      "pins": replace(first_component.coverage["pins"], expected=1, observed=1)},
        )
        net = replace(
            board.nets[0],
            members=(*board.nets[0].members, NetMember(
                NetMemberKind.LOGICAL_PIN, "component-1", "pin-1",
                (evidence("/nets/net-1/pin-1"),),
            )),
            member_coverage=replace(board.nets[0].member_coverage, expected=3, observed=3),
        )
        binding = PinPadBinding(
            "binding-1", "schematic-document-1", "schematic-component-1", "schematic-pin-1",
            "component-1", "pin-1", "pad-1", observed("native_exact", "/bindings/binding-1/method"),
            (evidence("/bindings/binding-1"),),
        )
        board = replace(
            board, components=(first_component, *board.components[1:]), nets=(net,),
            schematic_document_ids=("schematic-document-1",), bindings=(binding,),
            coverage={**board.coverage,
                      "bindings": replace(board.coverage["bindings"], expected=1, observed=1)},
        )

        problem = build_autodesign_problem(board, rules, "0.5")

        self.assertEqual(problem["placement"]["functional_groups"][0]["components"], ["U1", "U2"])
        self.assertEqual(problem["placement"]["topology_grouping"], {
            "algorithm": "greedy_modularity_v1",
            "status": "derived",
            "basis": "observed_pcb_ir_net_membership",
            "cluster_count": 1,
            "semantic_function_inferred": False,
        })

        result = run_autodesign(problem)

        self.assertEqual(result["placement_grouping"]["cluster_count"], 1)
        self.assertTrue(any(
            "functional_group_spread" in row.get("placement_objectives", {})
            for row in result["candidates"]
        ))

        foreign_binding = replace(
            binding, evidence_refs=(replace(evidence("/bindings/binding-1"), capture_id="capture-2"),),
        )
        with self.assertRaises(AutodesignIrError) as mismatch:
            build_autodesign_problem(replace(board, bindings=(foreign_binding,)), rules, "0.5")
        self.assertEqual(mismatch.exception.code,
                         "autodesign_ir_logical_pin_binding_evidence_target_mismatch")

    def test_pad_position_shape_and_layers_must_share_identity_capture(self):
        cases = (
            ("position", lambda pad, foreign: replace(
                pad, local_position=replace(pad.local_position, evidence_refs=(foreign,)))),
            ("shape", lambda pad, foreign: replace(
                pad, shape=replace(pad.shape, width=replace(pad.shape.width, evidence_refs=(foreign,))))),
            ("layers", lambda pad, foreign: replace(
                pad, layer_ids=replace(pad.layer_ids, evidence_refs=(foreign,)))),
            ("net", lambda pad, foreign: replace(
                pad, net_id=replace(pad.net_id, evidence_refs=(foreign,)))),
        )
        for name, mutate_pad in cases:
            with self.subTest(name=name):
                board, rules = ir_board_and_rules()
                component = board.components[0]
                pad = component.pads[0]
                foreign = replace(evidence(f"/pads/{pad.pad_id}/{name}"), capture_id="capture-2")
                pad = mutate_pad(pad, foreign)
                board = replace(board, components=(replace(component, pads=(pad,)), *board.components[1:]))

                with self.assertRaises(AutodesignIrError) as error:
                    build_autodesign_problem(board, rules, "0.5")

                self.assertEqual(error.exception.code,
                                 "autodesign_ir_component_evidence_target_mismatch"
                                 if name == "owner_pose" else
                                 "autodesign_ir_pad_evidence_target_mismatch")

    def test_pad_coordinates_require_same_source_for_frame_transform_and_owner_pose(self):
        for name in ("frame_transform", "owner_pose"):
            with self.subTest(name=name):
                board, rules = ir_board_and_rules()
                component = board.components[0]
                pad = component.pads[0]
                foreign = replace(evidence(f"/pads/{pad.pad_id}/{name}"), capture_id="capture-2")
                if name == "frame_transform":
                    local_frame = board.frames[1]
                    transform = replace(local_frame.to_parent, evidence_refs=(foreign,))
                    frames = (*board.frames[:1], replace(local_frame, to_parent=transform), *board.frames[2:])
                    board = replace(board, frames=frames)
                else:
                    pose = replace(component.pose, evidence_refs=(foreign,))
                    board = replace(board, components=(replace(component, pose=pose), *board.components[1:]))

                with self.assertRaises(AutodesignIrError) as error:
                    build_autodesign_problem(board, rules, "0.5")

                self.assertEqual(error.exception.code,
                                 "autodesign_ir_component_evidence_target_mismatch"
                                 if name == "owner_pose" else
                                 "autodesign_ir_pad_evidence_target_mismatch")

    def test_owner_identity_and_mobility_facts_require_pad_source(self):
        for field_name in ("reference", "footprint_identity", "locked", "fixed", "component_refs"):
            with self.subTest(field_name=field_name):
                board, rules = ir_board_and_rules()
                component = board.components[0]
                pad = component.pads[0]
                foreign = replace(evidence(f"/components/{component.component_id}/{field_name}"),
                                  capture_id="capture-2")
                if field_name == "component_refs":
                    component = replace(component, evidence_refs=(foreign,))
                else:
                    fact = getattr(component, field_name)
                    component = replace(component, **{field_name: replace(fact, evidence_refs=(foreign,))})
                board = replace(board, components=(component, *board.components[1:]))

                with self.assertRaises(AutodesignIrError) as error:
                    build_autodesign_problem(board, rules, "0.5")

                self.assertEqual(error.exception.code,
                                 "autodesign_ir_component_evidence_target_mismatch")

    def test_subprecision_board_extent_survives_ir_to_autodesign_input(self):
        origin_x = "0.123456789012345678901234567890"
        upper_x = "11.123456789012345678901234567889"
        board, rules = ir_board_and_rules((
            "2.123456789012345678901234567890",
            "8.123456789012345678901234567890",
        ))
        outline = board.primitives[0]
        geometry = outline.geometry.value
        points = (Point2D(q(origin_x), q("0"), "board-frame"),
                  Point2D(q(upper_x), q("0"), "board-frame"),
                  Point2D(q(upper_x), q("6"), "board-frame"),
                  Point2D(q(origin_x), q("6"), "board-frame"))
        board = replace(board, primitives=(replace(
            outline, geometry=observed(replace(geometry, points=points)),
        ),))

        problem = build_autodesign_problem(board, rules, "1")
        route_problem, _ = build_routing_problem(board, grid_pitch_mm="1", rules=rules)

        self.assertEqual(problem["placement"]["board"]["width"],
                         "10.999999999999999999999999999999")
        self.assertEqual(route_problem["board"]["width_cells"], 11)

    def test_polygon_cutout_bbox_blocks_layout_and_autodesign_routes(self):
        board, rules = ir_board_and_rules()
        board_frame = CoordinateFrame(
            "cutout-frame", FrameKind.FOOTPRINT_LOCAL, LengthUnit.MM,
            observed(Handedness.RIGHT), "board-frame",
            observed(AffineTransform2D((Decimal(0), Decimal(1), Decimal(-1), Decimal(0)),
                                       q("4"), q("2")), "/frames/cutout/transform"),
            (evidence("/frames/cutout"),),
        )
        geometry = Geometry(
            ShapeKind.POLYGON, board_frame.frame_id,
            (Point2D(q("0"), q("0"), board_frame.frame_id),
             Point2D(q("2"), q("0"), board_frame.frame_id),
             Point2D(q("2"), q("1"), board_frame.frame_id),
             Point2D(q("0"), q("1"), board_frame.frame_id)),
            holes=observed((), "/cutouts/cutout-1/holes"),
        )
        cutout = BoardPrimitive(
            "cutout-1", PrimitiveKind.CUTOUT, observed(geometry),
            unknown("cutout_layers_not_used_for_conservative_all_layer_block"),
            unknown("cutout_has_no_net"), (evidence("/cutouts/cutout-1"),),
        )
        hole = BoardPrimitive(
            "mount-hole-1", PrimitiveKind.HOLE,
            observed(Geometry(
                ShapeKind.CIRCLE, "board-frame",
                center=observed(Point2D(q("6.5"), q("3"), "board-frame")),
                radius=observed(q("0.3")),
            )),
            unknown("physical_hole_all_layers_blocked_conservatively"),
            unknown("hole_has_no_net"), (evidence("/holes/mount-hole-1"),),
        )
        board = replace(
            board, frames=(*board.frames, board_frame),
            primitives=(*board.primitives, cutout, hole),
            coverage={
                **board.coverage,
                "frames": replace(board.coverage["frames"],
                                  expected=len(board.frames) + 1, observed=len(board.frames) + 1),
                "primitives": replace(board.coverage["primitives"],
                                      expected=len(board.primitives) + 2,
                                      observed=len(board.primitives) + 2),
            },
        )

        problem = build_autodesign_problem(board, rules, "0.5")
        result = run_autodesign(problem)

        cutout_keepouts = [row for row in problem["placement"]["keepouts"]
                           if row.get("preview_kind") == "cutout"]
        self.assertTrue(cutout_keepouts)
        self.assertTrue(any(
            Decimal(row["bounds_mm"]["min_x"]) <= Decimal("3") and
            Decimal(row["bounds_mm"]["min_y"]) <= Decimal("2") and
            Decimal(row["bounds_mm"]["max_x"]) >= Decimal("4") and
            Decimal(row["bounds_mm"]["max_y"]) >= Decimal("4")
            for row in cutout_keepouts
        ))
        keepout = cutout_keepouts[0]
        self.assertEqual(keepout["layers"], ["F.Cu"])
        self.assertIsNotNone(result["selected"])
        preview = result["selected"]["preview_geometry"]
        self.assertEqual(preview["board_bounds_mm"], {
            "min_x": "0", "min_y": "0", "max_x": "10", "max_y": "6",
        })
        self.assertEqual({row["kind"] for row in preview["obstacles"]}, {"cutout", "hole"})
        for candidate in result["candidates"]:
            if not candidate.get("eligible"):
                continue
            for placement in candidate["placement"]["placements"]:
                center = placement["center"]
                width = Decimal(placement["envelope"]["width"])
                height = Decimal(placement["envelope"]["height"])
                self.assertTrue(
                    Decimal(center["x"]) + width / 2 <= 3 or
                    Decimal(center["x"]) - width / 2 >= 4 or
                    Decimal(center["y"]) + height / 2 <= 2 or
                    Decimal(center["y"]) - height / 2 >= 4,
                )
                self.assertTrue(
                    Decimal(center["x"]) + width / 2 <= Decimal("6.2") or
                    Decimal(center["x"]) - width / 2 >= Decimal("6.8") or
                    Decimal(center["y"]) + height / 2 <= Decimal("2.7") or
                    Decimal(center["y"]) - height / 2 >= Decimal("3.3"),
                )
        routing = result["selected"]["routing"]
        self.assertEqual(routing["independent_verification"]["status"], "pass")
        self.assertTrue(all(
            not (6 <= point["x"] <= 8 and 4 <= point["y"] <= 8) and
            not (12 <= point["x"] <= 14 and 5 <= point["y"] <= 7)
            for route in routing["routes"] for point in route["path"]
        ))
        self.assertEqual(result["eda_written"], False)
        self.assertEqual(result["design_writes"], 0)

        from pcb_agent.ipc.service import default_task_registry
        pcb_document = NativeIdentity("lceda", "pcb", "pcb-document-1")
        board = replace(board, pcb_document=observed(pcb_document, "/board/pcb_document"))
        ir = build_ir(replace(project_fixture(), boards=(board,)),
                      AdapterVersion("lceda", "4.1.126", "4.1.126", "1.6.31"))
        raw_rules = {key: _canonical(value) for key, value in rules.items()
                     if key in {"trace_width_mm", "clearance_mm", "via_diameter_mm", "via_clearance_mm",
                                "edge_clearance_mm"}}
        raw_rules.update({
            "footprint_envelopes": {identity: {
                "width": _canonical(envelope.width), "height": _canonical(envelope.height),
            } for identity, envelope in rules["footprint_envelopes"].items()},
            "allowed_rotations": rules["allowed_rotations"],
            "pad_kinds_by_id": {key: _canonical(value) for key, value in rules["pad_kinds_by_id"].items()},
            "allowed_layers_by_net": rules["allowed_layers_by_net"],
            "max_vias_by_net": rules["max_vias_by_net"],
        })
        request = {"pcb_ir": to_dict(ir), "board_id": "board-1",
                   "grid_pitch_mm": "0.5", "rules": raw_rules}
        decoded_board, decoded_rules, decoded_pitch = decode_autodesign_ir_request(request)
        decoded_problem = build_autodesign_problem(decoded_board, decoded_rules, decoded_pitch)
        self.assertEqual(len(decoded_problem["placement"]["keepouts"]),
                         len(problem["placement"]["keepouts"]))
        target = {"board": {"native_id": "board-1"},
                  "documents": [{"kind": "pcb", "native_id": pcb_document.native_id}]}
        ipc_result = asyncio.run(default_task_registry().run("design.autoplan", request, target))
        self.assertEqual(ipc_result["chosen"]["independent_verification_status"], "pass")
        self.assertEqual(ipc_result["design_writes"], 0)
        self.assertEqual(ipc_result["constraint_coverage"]["status"], "complete")
        requested_id = ipc_result["selected"]["placement_candidate_id"]
        reselected_result = asyncio.run(default_task_registry().run("design.autoplan",
            {**request, "requested_candidate_id": requested_id}, target))
        self.assertEqual(reselected_result["selected"]["placement_candidate_id"], requested_id)
        self.assertEqual(reselected_result["candidate_reselection"]["status"],
                         "recomputed_verified_candidate_selected")
        self.assertEqual(reselected_result["selected"]["routing"]["independent_verification"]["status"],
                         "pass")

    def test_nonrectangular_board_outline_constrains_autodesign_placement_and_routing(self):
        board, rules = ir_board_and_rules()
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

        problem = build_autodesign_problem(board, rules, "0.5")
        result = run_autodesign(problem)

        board_keepouts = [row for row in problem["placement"]["keepouts"]
                          if row.get("preview_kind") == "keepout"]
        self.assertTrue(board_keepouts)
        self.assertTrue(any(
            Decimal(row["bounds_mm"]["min_x"]) < Decimal("5.5") < Decimal(row["bounds_mm"]["max_x"]) and
            Decimal(row["bounds_mm"]["min_y"]) < Decimal("5") < Decimal(row["bounds_mm"]["max_y"])
            for row in board_keepouts
        ))
        self.assertIsNotNone(result["selected"])
        self.assertEqual(result["selected"]["routing"]["independent_verification"]["status"], "pass")
        preview_outline = result["selected"]["preview_geometry"]["board_outline_points_mm"]
        self.assertEqual(len(preview_outline), len(points))
        self.assertEqual(result["selected"]["preview_geometry"]["obstacles"], [])
        for candidate in result["candidates"]:
            if not candidate.get("eligible"):
                continue
            for placement in candidate["placement"]["placements"]:
                center = placement["center"]
                half_width = Decimal(placement["envelope"]["width"]) / 2
                half_height = Decimal(placement["envelope"]["height"]) / 2
                self.assertTrue(
                    Decimal(center["x"]) + half_width <= Decimal("4") or
                    Decimal(center["x"]) - half_width >= Decimal("7") or
                    Decimal(center["y"]) + half_height <= Decimal("4") or
                    Decimal(center["y"]) - half_height >= Decimal("6"),
                )
        self.assertTrue(all(
            not (8 <= point["x"] <= 14 and 8 <= point["y"] <= 12)
            for route in result["selected"]["routing"]["routes"] for point in route["path"]
        ))

    def test_board_outline_hole_flows_into_autodesign_and_candidate_preview(self):
        board, rules = ir_board_and_rules()
        outline = board.primitives[0]
        geometry = outline.geometry.value
        hole = (
            Point2D(q("4"), q("2"), "board-frame"),
            Point2D(q("6"), q("2"), "board-frame"),
            Point2D(q("6"), q("4"), "board-frame"),
            Point2D(q("4"), q("4"), "board-frame"),
        )
        board = replace(board, primitives=(replace(
            outline, geometry=observed(replace(
                geometry, holes=observed((hole,), "/outline/holes"),
            )),
        ),))

        problem = build_autodesign_problem(board, rules, "0.5")
        result = run_autodesign(problem)

        self.assertEqual(len(problem["placement"]["board"]["outline_holes_mm"]), 1)
        outline_mask = [row for row in problem["routing"]["grid_obstacles"]
                        if row["id"].startswith("board-outline:outside")]
        blocked_cells = {(x, y) for row in outline_mask
                         for y in range(row["min_y"], row["max_y"] + 1)
                         for x in range(row["min_x"], row["max_x"] + 1)}
        self.assertIn((10, 6), blocked_cells)
        self.assertIsNotNone(result["selected"])
        self.assertEqual(result["selected"]["routing"]["independent_verification"]["status"], "pass")
        self.assertEqual(len(result["selected"]["preview_geometry"]["board_outline_holes_mm"]), 1)
        self.assertTrue(all((point["x"], point["y"]) not in blocked_cells
                            for route in result["selected"]["routing"]["routes"]
                            for point in route["path"]))

    def test_full_autodesign_routes_against_polygon_cutout_grid_not_its_bounding_box(self):
        board, rules = ir_board_and_rules()
        points = (
            Point2D(q("4"), q("1"), "board-frame"),
            Point2D(q("8"), q("1"), "board-frame"),
            Point2D(q("8"), q("2"), "board-frame"),
            Point2D(q("5"), q("2"), "board-frame"),
            Point2D(q("5"), q("4"), "board-frame"),
            Point2D(q("4"), q("4"), "board-frame"),
        )
        cutout_geometry = Geometry(
            ShapeKind.POLYGON, "board-frame", points,
            holes=observed((), "/cutouts/cutout-L/holes"),
        )
        cutout = BoardPrimitive(
            "cutout-L", PrimitiveKind.CUTOUT, observed(cutout_geometry),
            observed(("layer-fcu",), "/cutouts/cutout-L/layers"),
            unknown("cutout_has_no_net"), (evidence("/cutouts/cutout-L"),),
        )
        round_hole = BoardPrimitive(
            "round-hole-autodesign", PrimitiveKind.HOLE,
            observed(Geometry(
                ShapeKind.CIRCLE, "board-frame",
                center=observed(Point2D(q("9.5"), q("5.5"), "board-frame")),
                radius=observed(q("0.25")),
            )),
            unknown("hole_has_no_layer"), unknown("hole_has_no_net"),
            (evidence("/holes/round-hole-autodesign"),),
        )
        board = replace(board, primitives=(*board.primitives, cutout, round_hole), coverage={
            **board.coverage,
            "primitives": replace(board.coverage["primitives"], expected=3, observed=3),
        })

        problem = build_autodesign_problem(board, rules, "0.5")
        result = run_autodesign(problem)

        prefix = "physical-region:cutout-L"
        routing_mask = [row for row in problem["routing"]["grid_obstacles"]
                        if row["id"] == prefix or row["id"].startswith(prefix + ":region-")]
        circle_mask = [row for row in problem["routing"]["grid_obstacles"]
                       if row["id"] == "physical-region:round-hole-autodesign" or
                       row["id"].startswith("physical-region:round-hole-autodesign:region-")]
        placement_mask = [row for row in problem["placement"]["keepouts"]
                          if row.get("placement_only") is True and row.get("preview_kind") == "cutout"]
        circle_placement_mask = [row for row in problem["placement"]["keepouts"]
                                 if row.get("placement_only") is True and row.get("preview_kind") == "hole"]
        self.assertGreater(len(routing_mask), 1, routing_mask)
        self.assertEqual(len(placement_mask), len(routing_mask))
        self.assertTrue(circle_mask)
        self.assertEqual(len(circle_placement_mask), len(circle_mask))
        self.assertIsNotNone(result["selected"])
        self.assertEqual(result["selected"]["routing"]["independent_verification"]["status"], "pass")
        preview_kinds = [row["kind"] for row in result["selected"]["preview_geometry"]["obstacles"]]
        self.assertEqual(preview_kinds.count("cutout"), len(placement_mask))
        self.assertEqual(preview_kinds.count("hole"), len(circle_placement_mask))
        blocked_cells = {(x, y) for row in routing_mask
                         for y in range(row["min_y"], row["max_y"] + 1)
                         for x in range(row["min_x"], row["max_x"] + 1)}
        self.assertTrue(any(
            8 <= x <= 16 and 2 <= y <= 8 and (x, y) not in blocked_cells
            for x in range(8, 17) for y in range(2, 9)
        ))
        route_points = [point for route in result["selected"]["routing"]["routes"]
                        for point in route["path"]]
        self.assertTrue(all((point["x"], point["y"]) not in blocked_cells for point in route_points))

    def test_observed_ir_and_explicit_envelopes_derive_simple_surface_pads(self):
        board, rules = ir_board_and_rules()
        rules["pad_kinds_by_id"].clear()

        problem = build_autodesign_problem(board, rules, "0.5")

        self.assertEqual(problem["placement"]["board"], {
            "board_id": "board-1", "frame_id": "board-frame", "unit": "mm",
            "x": "0", "y": "0", "width": "10", "height": "6",
            "outline_points_mm": [["0", "0"], ["10", "0"], ["10", "6"], ["0", "6"]],
            "outline_holes_mm": [],
        })
        self.assertEqual([pad["id"] for pad in problem["pads"]], ["pad-1", "pad-2"])
        self.assertTrue(all(pad["shape"] == "circle" and pad["kind"] == "smd" for pad in problem["pads"]))
        self.assertTrue(all(pad["routing_envelope"]["kind"] == "native_circle" for pad in problem["pads"]))
        self.assertEqual(problem["nets"], [{"id": "net-1", "pad_ids": ["pad-1", "pad-2"],
                                             "allowed_layers": ["F.Cu"], "max_vias": 0}])
        self.assertEqual(problem["routing"]["existing_copper"], "empty")
        self.assertEqual(problem["routing"]["grid_pitch_mm"], "0.5")
        self.assertEqual(problem["placement"]["components"][0]["width"], "1")
        result = run_autodesign(problem)
        self.assertEqual(result["chosen"]["routing_status"], "routed")
        self.assertEqual(result["chosen"]["independent_verification_status"], "pass")
        self.assertFalse(result["eda_written"])

        rules["pad_kinds_by_id"]["pad-1"] = observed("tht", "/pads/pad-1/kind")
        with self.assertRaises(AutodesignIrError) as conflict_error:
            build_autodesign_problem(board, rules, "0.5")
        self.assertEqual(conflict_error.exception.code, "autodesign_ir_pad_kind_hole_conflict")

    def test_complete_plated_tht_stack_routes_to_an_inner_layer_endpoint(self):
        board, rules = ir_board_and_rules()
        base_layer = board.layers[0]
        inner_layer = replace(base_layer, layer_id="layer-inner",
                              name=observed("In1.Cu", "/layers/inner/name"),
                              evidence_refs=(evidence("/layers/inner"),))
        back_layer = replace(base_layer, layer_id="layer-bcu",
                             name=observed("B.Cu", "/layers/back/name"),
                             evidence_refs=(evidence("/layers/back"),))
        components = []
        for component in board.components:
            pad = component.pads[0]
            pad = replace(
                pad,
                shape=replace(pad.shape, width=observed(q("1.4")),
                              height=observed(q("1.4")),
                              hole_diameter=observed(q("0.2"),
                                                     f"/pads/{pad.pad_id}/hole_diameter"),
                              opaque_payload=observed({"native_hole_json": '["ROUND",7.874015748031496]'},
                                                     f"/pads/{pad.pad_id}/shape")),
                layer_ids=observed(("layer-fcu", "layer-inner", "layer-bcu"),
                                   f"/pads/{pad.pad_id}/layers"),
                plated=observed(True, f"/pads/{pad.pad_id}/plated"),
                raw_hole_offset_x=observed(Decimal(0), f"/pads/{pad.pad_id}/hole_offset_x"),
                raw_hole_offset_y=observed(Decimal(0), f"/pads/{pad.pad_id}/hole_offset_y"),
            )
            components.append(replace(component, pads=(pad,)))
            rules["pad_kinds_by_id"].pop(pad.pad_id, None)
            footprint_id = component.footprint_identity.value.native_id
            rules["footprint_envelopes"][footprint_id] = FootprintEnvelope(
                footprint_id, observed(q("2"), f"/footprints/{footprint_id}/width"),
                observed(q("2"), f"/footprints/{footprint_id}/height"),
            )
        board = replace(board, components=tuple(components), layers=(base_layer, inner_layer, back_layer),
                        coverage={**board.coverage,
                                  "layers": replace(board.coverage["layers"], expected=3, observed=3)})
        rules["allowed_layers_by_net"] = {"net-1": ["In1.Cu"]}

        problem = build_autodesign_problem(board, rules, "0.1")
        result = run_autodesign(problem)

        self.assertEqual(problem["pads"][0]["layers"], ["F.Cu", "In1.Cu", "B.Cu"])
        self.assertEqual(problem["pads"][0]["layer_span_basis"],
                         "observed_complete_copper_layer_inventory")
        self.assertEqual(result["selected"]["routing"]["pad_contact_verification"]["status"],
                         "pass")
        self.assertEqual(result["selected"]["routing"]["summary"]["via_count"], 0)
        self.assertTrue(all(point["layer"] == "In1.Cu"
                            for route in result["selected"]["routing"]["routes"]
                            for point in route["path"]))
        self.assertEqual(result["design_writes"], 0)

    def test_npth_pad_is_movable_mechanical_obstacle_not_a_net_terminal(self):
        board, rules = ir_board_and_rules()
        component = board.components[0]
        source_pad = component.pads[0]
        pad_id = "mount-hole-pad"
        pad_path = f"/pads/{pad_id}"
        npth_pad = replace(
            source_pad,
            pad_id=pad_id,
            pad_number=observed("MH", f"{pad_path}/number", pad_id),
            local_position=observed(
                Point2D(q("1"), q("0"), "footprint-1"), f"{pad_path}/position", pad_id,
            ),
            shape=replace(
                source_pad.shape,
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
            component, pads=(*component.pads, npth_pad),
            locked=observed(True, f"/components/{component.component_id}/locked"),
            fixed=observed(True, f"/components/{component.component_id}/fixed"),
            coverage={**component.coverage,
                      "pads": replace(component.coverage["pads"], expected=2, observed=2)},
        )
        second_component = replace(
            board.components[1],
            locked=observed(True, f"/components/{board.components[1].component_id}/locked"),
            fixed=observed(True, f"/components/{board.components[1].component_id}/fixed"),
        )
        board = replace(
            board,
            components=(component, second_component),
            coverage={**board.coverage,
                      "pads": replace(board.coverage["pads"], expected=3, observed=3)},
        )
        footprint_id = component.footprint_identity.value.native_id
        rules["footprint_envelopes"][footprint_id] = FootprintEnvelope(
            footprint_id, observed(q("2.6"), f"/footprints/{footprint_id}/width"),
            observed(q("1"), f"/footprints/{footprint_id}/height"),
        )

        problem = build_autodesign_problem(board, rules, "0.1")
        result = run_autodesign(problem)

        mechanical = next(pad for pad in problem["pads"] if pad["id"] == pad_id)
        self.assertEqual(mechanical["kind"], "npth")
        self.assertIsNone(mechanical["net_id"])
        self.assertEqual(mechanical["layers"], ["F.Cu"])
        self.assertEqual(mechanical["diameter_mm"], "0.5")
        self.assertNotIn(pad_id, problem["nets"][0]["pad_ids"])
        self.assertEqual(problem["placement"]["keepouts"], [])
        self.assertIsNotNone(result["selected"])
        route = result["selected"]["routing"]["routes"][0]
        self.assertEqual(route["status"], "routed")
        self.assertTrue(all(
            not (27 <= point["x"] <= 33 and 27 <= point["y"] <= 33)
            for point in route["path"]
        ))
        self.assertEqual(
            result["selected"]["routing"]["independent_verification"]["status"], "pass",
        )
        self.assertFalse(result["eda_written"])

        rules["pad_kinds_by_id"][pad_id] = observed("smd", f"{pad_path}/kind", pad_id)
        with self.assertRaises(AutodesignIrError) as conflict_error:
            build_autodesign_problem(board, rules, "0.1")
        self.assertEqual(conflict_error.exception.code, "autodesign_ir_pad_kind_hole_conflict")

    def test_unassigned_netless_pad_becomes_static_keepout_and_unknown_net_fails_closed(self):
        board, rules = ir_board_and_rules()
        pad_id = "unassigned-surface-pad"
        pad_path = f"/pads/{pad_id}"
        source_pad = board.components[0].pads[0]
        unassigned_pad = replace(
            source_pad,
            pad_id=pad_id,
            pad_number=observed("2", f"{pad_path}/number", pad_id),
            local_position=observed(
                Point2D(q("5"), q("3"), "board-frame"), f"{pad_path}/position", pad_id,
            ),
            shape=replace(
                source_pad.shape,
                kind=observed(ShapeKind.CIRCLE, f"{pad_path}/shape", pad_id),
                width=observed(q("0.4"), f"{pad_path}/width", pad_id),
                height=observed(q("0.4"), f"{pad_path}/height", pad_id),
                hole_diameter=unknown("native_pad_hole_not_applicable"),
                opaque_payload=observed({"native_hole_json": "null"}, f"{pad_path}/shape", pad_id),
            ),
            net_id=observed(NetReference(None), f"{pad_path}/net", pad_id),
            layer_ids=observed(("layer-fcu",), f"{pad_path}/layers", pad_id),
            plated=observed(False, f"{pad_path}/plated", pad_id),
            evidence_refs=(evidence(pad_path, pad_id),),
        )
        unassigned = UnassignedPad(
            unassigned_pad,
            unknown("standalone_or_parent_unknown"),
            unknown("pad_owner_not_observed"),
        )
        board = replace(
            board,
            unassigned_pads=(unassigned,),
            coverage={**board.coverage,
                      "pads": replace(board.coverage["pads"], expected=3, observed=3)},
        )

        problem = build_autodesign_problem(board, rules, "0.1")
        result = run_autodesign(problem)
        keepout = problem["placement"]["keepouts"][-1]
        bounds = keepout["bounds_mm"]
        self.assertEqual(keepout["layers"], ["F.Cu"])
        self.assertLessEqual(Decimal(bounds["min_x"]), Decimal("5"))
        self.assertGreaterEqual(Decimal(bounds["max_x"]), Decimal("5"))
        self.assertLessEqual(Decimal(bounds["min_y"]), Decimal("3"))
        self.assertGreaterEqual(Decimal(bounds["max_y"]), Decimal("3"))
        self.assertIsNotNone(result["selected"])
        selected = result["selected"]["routing"]
        self.assertEqual(selected["independent_verification"]["status"], "pass")
        for route in selected["routes"]:
            self.assertTrue(all(
                not (47 <= point["x"] <= 53 and 27 <= point["y"] <= 33)
                for point in route["path"]
            ))

        unknown_board = replace(
            board, unassigned_pads=(replace(
                unassigned, pad=replace(unassigned_pad, net_id=unknown("pad_net_missing")),
            ),),
        )
        with self.assertRaises(AutodesignIrError) as unknown_error:
            build_autodesign_problem(unknown_board, rules, "0.1")
        self.assertEqual(unknown_error.exception.code, "autodesign_ir_unassigned_pad_net_unknown")

        connected_board = replace(
            board, unassigned_pads=(replace(
                unassigned,
                pad=replace(unassigned_pad,
                            net_id=observed(NetReference("net-1"), f"{pad_path}/net", pad_id)),
            ),),
        )
        with self.assertRaises(AutodesignIrError) as connected_error:
            build_autodesign_problem(connected_board, rules, "0.1")
        self.assertEqual(connected_error.exception.code, "autodesign_ir_unassigned_pad_net_unsupported")

    def test_tht_unknown_hole_unplated_pad_and_partial_layer_span_fail_closed(self):
        mutations = (
            ("hole_unknown", {"hole_diameter": unknown("not_captured")}, None),
            ("unplated", {}, False),
            ("layer_span_unknown", {"layer_ids": unknown("multi_layer_selector_not_mapped")}, None),
            ("hole_offset_unknown", {"raw_hole_offset_x": unknown("offset_not_captured")}, None),
            ("hole_offset_nonzero", {"raw_hole_offset_x": observed(Decimal("0.1"),
                                                                          "/pads/pad-1/hole_offset_x")}, None),
            ("typed_native_hole_mismatch", {"native_hole_json": '["ROUND",80]'}, None),
            ("native_hole_missing", {"native_hole_json": "null"}, None),
            ("partial_layer_span", {"layer_ids": observed(("layer-fcu", "layer-bcu"),
                                                                    "/pads/pad-1/layers")}, True),
            ("pad_kind_conflict", {}, None),
        )
        expected_codes = {
            "hole_unknown": "autodesign_ir_pad_hole_diameter_unknown",
            "unplated": "autodesign_ir_npth_pad_net_unsupported",
            "layer_span_unknown": "autodesign_ir_tht_pad_layer_span_unknown",
            "hole_offset_unknown": "autodesign_ir_pad_hole_offset_x_unknown",
            "hole_offset_nonzero": "autodesign_ir_pad_hole_offset_unsupported",
            "typed_native_hole_mismatch": "autodesign_ir_pad_hole_facts_conflict",
            "native_hole_missing": "autodesign_ir_plated_pad_without_hole",
            "partial_layer_span": "autodesign_ir_tht_pad_layer_span_incomplete",
            "pad_kind_conflict": "autodesign_ir_pad_kind_conflict",
        }
        for name, pad_changes, plated in mutations:
            with self.subTest(name=name):
                board, rules = ir_board_and_rules()
                layer_ids = ("layer-fcu",)
                if name == "partial_layer_span":
                    base_layer = board.layers[0]
                    inner_layer = replace(base_layer, layer_id="layer-inner",
                                          name=observed("In1.Cu", "/layers/inner/name"),
                                          evidence_refs=(evidence("/layers/inner"),))
                    back_layer = replace(base_layer, layer_id="layer-bcu",
                                         name=observed("B.Cu", "/layers/back/name"),
                                         evidence_refs=(evidence("/layers/back"),))
                    board = replace(board, layers=(base_layer, inner_layer, back_layer), coverage={
                        **board.coverage,
                        "layers": replace(board.coverage["layers"], expected=3, observed=3),
                    })
                    layer_ids = ("layer-fcu", "layer-inner", "layer-bcu")
                components = []
                for component in board.components:
                    pad = component.pads[0]
                    shape = replace(pad.shape, kind=observed(ShapeKind.CIRCLE),
                                    width=observed(q("0.4")), height=observed(q("0.4")),
                                    hole_diameter=observed(q("0.2"),
                                                           f"/pads/{pad.pad_id}/hole_diameter"),
                                    opaque_payload=observed({"native_hole_json": '["ROUND",7.874015748031496]'},
                                                           f"/pads/{pad.pad_id}/shape"))
                    pad = replace(pad, shape=shape, plated=observed(True),
                                  layer_ids=observed(layer_ids, f"/pads/{pad.pad_id}/layers"),
                                  raw_hole_offset_x=observed(Decimal(0),
                                                             f"/pads/{pad.pad_id}/hole_offset_x"),
                                  raw_hole_offset_y=observed(Decimal(0),
                                                             f"/pads/{pad.pad_id}/hole_offset_y"))
                    if pad.pad_id == "pad-1":
                        if "hole_diameter" in pad_changes:
                            pad = replace(pad, shape=replace(pad.shape,
                                hole_diameter=pad_changes["hole_diameter"]))
                        if "layer_ids" in pad_changes:
                            pad = replace(pad, layer_ids=pad_changes["layer_ids"])
                        if "native_hole_json" in pad_changes:
                            pad = replace(pad, shape=replace(
                                pad.shape, opaque_payload=observed(
                                    {"native_hole_json": pad_changes["native_hole_json"]},
                                    f"/pads/{pad.pad_id}/shape")))
                        for field_name in ("raw_hole_offset_x", "raw_hole_offset_y"):
                            if field_name in pad_changes:
                                pad = replace(pad, **{field_name: pad_changes[field_name]})
                        if plated is not None:
                            pad = replace(pad, plated=observed(plated))
                    components.append(replace(component, pads=(pad,)))
                    kind_fact = observed("tht", f"/pads/{pad.pad_id}/kind")
                    if name == "pad_kind_conflict" and pad.pad_id == "pad-1":
                        kind_fact = replace(kind_fact, status=EvidenceStatus.CONFLICT, value=None)
                    rules["pad_kinds_by_id"][pad.pad_id] = kind_fact
                board = replace(board, components=tuple(components))

                with self.assertRaises(AutodesignIrError) as error:
                    build_autodesign_problem(board, rules, "0.5")
                self.assertEqual(error.exception.code, expected_codes[name])

    def test_pad_kind_evidence_from_another_board_is_rejected(self):
        board, rules = ir_board_and_rules()
        fact = rules["pad_kinds_by_id"]["pad-1"]
        other_document = replace(fact.evidence_refs[0].native_document, native_id="another-board")
        rules["pad_kinds_by_id"]["pad-1"] = replace(
            fact, evidence_refs=(replace(fact.evidence_refs[0], native_document=other_document),))

        with self.assertRaises(AutodesignIrError) as error:
            build_autodesign_problem(board, rules, "0.5")

        self.assertEqual(error.exception.code, "autodesign_ir_pad_kind_evidence_target_mismatch")

    def test_autodesign_refuses_existing_track_copper_until_incremental_connectivity_is_modeled(self):
        board, rules = ir_board_and_rules()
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
            "primitives": replace(board.coverage["primitives"], expected=2, observed=2),
        })
        problem = build_autodesign_problem(board, rules, "0.5")
        self.assertEqual(problem["routing"]["existing_copper"], "present")
        with self.assertRaises(AutodesignError) as error:
            run_autodesign(problem)
        self.assertEqual(str(error.exception), "autodesign_empty_copper_required")

        from pcb_agent.ipc.service import KernelTaskError, default_task_registry

        target = {
            "board": {"native_id": problem["placement"]["board"]["board_id"]},
            "documents": [{"kind": "pcb", "native_id": "pcb-document-1"}],
        }

        async def invoke():
            return await default_task_registry().run("design.autoplan", problem, target)

        with self.assertRaises(KernelTaskError) as task_error:
            asyncio.run(invoke())
        self.assertEqual(task_error.exception.code, "autodesign_empty_copper_required")

    def test_json_pcb_ir_request_runs_the_closed_layout_to_route_ipc_task(self):
        from dataclasses import replace as dc_replace
        from pcb_agent.ipc.service import default_task_registry

        board, rules = ir_board_and_rules()
        pcb_document = NativeIdentity("lceda", "pcb", "pcb-document-1")
        board = dc_replace(board, pcb_document=observed(pcb_document, "/board/pcb_document"))
        project = dc_replace(project_fixture(), boards=(board,))
        ir = build_ir(project,
                      AdapterVersion("lceda", "4.1.126", "4.1.126", "1.6.31"))
        raw_rules = {key: _canonical(value) for key, value in rules.items()
                     if key in {"trace_width_mm", "clearance_mm", "via_diameter_mm", "via_clearance_mm",
                                "edge_clearance_mm"}}
        raw_rules.update({
            "footprint_envelopes": {identity: {"width": _canonical(envelope.width),
                                                 "height": _canonical(envelope.height)}
                                     for identity, envelope in rules["footprint_envelopes"].items()},
            "allowed_rotations": rules["allowed_rotations"],
            "pad_kinds_by_id": {key: _canonical(value) for key, value in rules["pad_kinds_by_id"].items()},
            "allowed_layers_by_net": rules["allowed_layers_by_net"],
            "max_vias_by_net": rules["max_vias_by_net"],
        })
        request = {"pcb_ir": to_dict(ir), "board_id": "board-1", "grid_pitch_mm": "0.25", "rules": raw_rules}
        target = {"board": {"native_id": "board-1"},
                  "documents": [{"kind": "pcb", "native_id": pcb_document.native_id}]}

        decoded_board, decoded_rules, pitch = decode_autodesign_ir_request(request)
        self.assertEqual(decoded_board.board_id, "board-1")
        problem = build_autodesign_problem(decoded_board, decoded_rules, pitch)
        result = run_autodesign(problem)
        self.assertEqual(result["chosen"]["routing_status"], "routed")
        self.assertEqual(result["chosen"]["independent_verification_status"], "pass")
        self.assertFalse(result["eda_written"])

        async def invoke():
            return await default_task_registry().run("design.autoplan", request, target)

        ipc_result = asyncio.run(invoke())
        self.assertEqual(ipc_result["chosen"]["routing_status"], "routed")
        self.assertEqual(ipc_result["chosen"]["independent_verification_status"], "pass")
        self.assertEqual(ipc_result["repair_feedback"]["schema"],
                         "pcb-agent-autodesign-repair-feedback/1")
        self.assertTrue(ipc_result["repair_feedback"]["baseline_retained_in_result"])
        self.assertEqual(ipc_result["design_writes"], 0)

    def test_routing_ir_ipc_forwards_explicit_ratline_pairs_to_the_core(self):
        from dataclasses import replace as dc_replace
        from pcb_agent.ipc.service import default_task_registry

        board = with_exact_corner_radius_facts(ratline_ready_board(board_fixture()))
        pcb_document = NativeIdentity("lceda", "pcb", "board-1")
        source_project = project_fixture()
        source_board = source_project.boards[0]
        board = dc_replace(
            board,
            pcb_document=observed(pcb_document, "/board/pcb_document"),
            schematic_document_ids=tuple(row.document_id for row in source_project.schematics),
            no_connects=source_board.no_connects,
            coverage={**board.coverage, "no_connects": Coverage(
                CoverageStatus.COMPLETE, len(source_board.no_connects), len(source_board.no_connects))},
        )
        ir = build_ir(
            dc_replace(source_project, boards=(board,)),
            AdapterVersion("lceda", "4.1.126", "4.1.126", "1.6.31"),
        )
        raw_rules = {key: _canonical(value) for key, value in global_rules().items()}
        request = {
            "pcb_ir": to_dict(ir),
            "board_id": board.board_id,
            "grid_pitch_mm": "1",
            "rules": raw_rules,
            "routing_objective_profile": "shorter_planar_path",
            "ratline_pairs": [{
                "ratline_id": "native-ratline-1", "net_name": "N1",
                "start_pad_id": "pad-1", "end_pad_id": "pad-2",
            }],
            "ratline_capture": ratline_capture_for([{
                "ratline_id": "native-ratline-1", "net_name": "N1",
                "start_pad_id": "pad-1", "end_pad_id": "pad-2",
            }]),
        }
        target = {"board": {"native_id": board.identity.native_id},
                  "documents": [{"kind": "pcb", "native_id": pcb_document.native_id,
                                 "capture_sha256": "a" * 64}]}

        result = asyncio.run(default_task_registry().run("routing.ir.plan", request, target))

        self.assertEqual(result["routing_scope"], "native_ratline_pairs")
        self.assertEqual(result["routing_objective"],
                         {"profile": "shorter_planar_path", "planar_cost": 4})
        self.assertEqual(result["constraint_coverage"]["status"], "complete")
        self.assertEqual(result["constraint_coverage"]["expected"],
                         result["constraint_coverage"]["observed"])
        self.assertEqual(result["ratline_pair_provenance"][0]["ratline_id"], "native-ratline-1")
        self.assertEqual(result["ratline_capture_provenance"], request["ratline_capture"])
        self.assertEqual(result["routes"][0]["start_pad_id"], "pad-1")
        self.assertFalse(result["eda_written"])
        self.assertFalse(result["drc_verified"])

        retry_request = {
            "pcb_ir": request["pcb_ir"],
            "board_id": request["board_id"],
            "grid_pitch_mm_candidates": ["1", "0.5"],
            "rules": request["rules"],
            "routing_objective_profile": "shorter_planar_path",
            "ratline_pairs": request["ratline_pairs"],
            "ratline_capture": request["ratline_capture"],
        }
        retry_result = asyncio.run(default_task_registry().run("routing.ir.retry", retry_request, target))

        self.assertEqual(retry_result["status"], "partial_candidate")
        self.assertEqual(retry_result["routing_objective"],
                         {"profile": "shorter_planar_path", "planar_cost": 4})
        self.assertEqual(retry_result["constraint_coverage"]["status"], "complete")
        self.assertEqual(retry_result["routing_scope"], "native_ratline_pairs")
        self.assertEqual(retry_result["ratline_pair_count"], 1)
        self.assertIn(retry_result["selected_grid_pitch_mm"], {"0.5", "1"})
        selected_trial = next(row for row in retry_result["grid_retry"]["trials"]
                              if row["trial_index"] == retry_result["selected_trial_index"])
        self.assertTrue(selected_trial["eligible"])
        self.assertFalse(retry_result["eda_written"])
        self.assertFalse(retry_result["drc_verified"])

    def test_missing_footprint_envelope_fails_instead_of_using_pad_extents(self):
        board, rules = ir_board_and_rules()
        rules["footprint_envelopes"] = {}

        with self.assertRaises(AutodesignIrError) as error:
            build_autodesign_problem(board, rules, Decimal("1"))

        self.assertEqual(error.exception.code, "autodesign_ir_component_envelope_unknown")

    def test_autodesign_rejects_pin_pair_class_without_board_pair_mapping(self):
        board, rules = ir_board_and_rules()
        component = board.components[0]
        pin = Pin(
            "logical-pair-pin", observed("1"), unknown("pin_name_unknown"),
            observed(NetReference("net-1")), unknown("pin_nc_unknown"),
            (evidence("/pins/logical-pair-pin"),), observed("USB_FS", "/pins/logical-pair-pin/pair_class"),
        )
        board = replace(board, components=(replace(component, pins=(pin,)), *board.components[1:]))

        with self.assertRaises(AutodesignIrError) as error:
            build_autodesign_problem(board, rules, Decimal("0.5"))

        self.assertEqual(error.exception.code, "autodesign_ir_differential_pair_unsupported")

    def test_autodesign_adapts_complete_pair_facts_and_routes_jointly(self):
        board, rules = ir_board_and_rules(source_board=differential_pair_board())
        rules["differential_pair_rules"] = {
            "pair-usb": {"pair_spacing_mm": "2", "pair_spacing_tolerance_mm": "0"},
        }

        problem = build_autodesign_problem(board, rules, Decimal("0.25"))
        self.assertEqual(problem["routing"]["differential_pairs"][0]["pair_id"], "pair-usb")
        result = run_autodesign_repair_loop(problem)
        self.assertIsNotNone(result["selected"])
        self.assertEqual(result["chosen"]["independent_verification_status"], "pass")
        self.assertEqual(
            result["selected"]["routing"]["differential_pair_verification"][0]["status"],
            "pass",
        )
        self.assertEqual(result["selected"]["routing"]["independent_verification"]["native_drc"],
                         "not_performed")
        self.assertTrue(result["repair_feedback"]["baseline_retained_in_result"])
        self.assertEqual(result["repair_feedback"]["attempted_repair_count"], 0)

    def test_decoded_autodesign_ir_preserves_differential_pair_rules(self):
        board, rules = ir_board_and_rules(source_board=differential_pair_board())
        rules["differential_pair_rules"] = {
            "pair-usb": {"pair_spacing_mm": "2", "pair_spacing_tolerance_mm": "0"},
        }
        ir = build_ir(replace(project_fixture(), boards=(board,)),
                      AdapterVersion("lceda", "4.1.126", "4.1.126", "1.6.31"))
        raw_rules = {key: _canonical(value) for key, value in rules.items()
                     if key in {"trace_width_mm", "clearance_mm", "via_diameter_mm", "via_clearance_mm",
                                "edge_clearance_mm"}}
        raw_rules.update({
            "footprint_envelopes": {identity: {
                "width": _canonical(envelope.width), "height": _canonical(envelope.height),
            } for identity, envelope in rules["footprint_envelopes"].items()},
            "allowed_rotations": rules["allowed_rotations"],
            "pad_kinds_by_id": {key: _canonical(value) for key, value in rules["pad_kinds_by_id"].items()},
            "allowed_layers_by_net": rules["allowed_layers_by_net"],
            "max_vias_by_net": rules["max_vias_by_net"],
            "differential_pair_rules": rules["differential_pair_rules"],
        })
        request = {"pcb_ir": to_dict(ir), "board_id": board.board_id,
                   "grid_pitch_mm": "0.25", "rules": raw_rules}

        decoded_board, decoded_rules, grid_pitch = decode_autodesign_ir_request(request)
        problem = build_autodesign_problem(decoded_board, decoded_rules, grid_pitch)

        self.assertEqual(problem["routing"]["differential_pairs"][0]["pair_id"], "pair-usb")

    def test_locked_incremental_route_respects_existing_copper_obstacle(self):
        board = ratline_ready_board(board_with_two_nets())
        board = replace(board, components=tuple(replace(
            component, locked=observed(True, f"/components/{component.component_id}/primitiveLock"),
        ) for component in board.components))
        track = BoardPrimitive(
            "track-existing", PrimitiveKind.TRACK,
            observed(Geometry(
                ShapeKind.SEGMENT, "board-frame",
                (Point2D(q("7.3"), q("3"), "board-frame"),
                 Point2D(q("7.7"), q("3"), "board-frame")),
                width=observed(q("0.2"), "/tracks/track-existing/width"),
            ), "/tracks/track-existing/geometry"),
            observed(("layer-fcu",), "/tracks/track-existing/layers"),
            observed(NetReference("net-1"), "/tracks/track-existing/net"),
            (evidence("/tracks/track-existing"),),
        )
        primitives = (*board.primitives, track)
        board = replace(board, primitives=primitives, coverage={
            **board.coverage,
            "primitives": Coverage(CoverageStatus.COMPLETE, len(primitives), len(primitives)),
        })
        pairs = [{"ratline_id": "pair-1", "net_name": "N2",
                  "start_pad_id": "pad-3", "end_pad_id": "pad-4"}]
        capture = ratline_capture_for(pairs)
        unobstructed_board = replace(board, primitives=board.primitives[:-1], coverage={
            **board.coverage,
            "primitives": Coverage(
                CoverageStatus.COMPLETE, len(board.primitives) - 1, len(board.primitives) - 1,
            ),
        })

        unobstructed = route_locked_board_from_ir(
            unobstructed_board, global_rules(), ["0.5"], pairs, capture, "a" * 64,
        )
        result = route_locked_board_from_ir(
            board, global_rules(), ["0.5"], pairs, capture, "a" * 64,
        )

        self.assertEqual(result["status"], "partial_candidate")
        self.assertEqual(result["routing_scope"], "native_ratline_pairs")
        self.assertEqual(result["ratline_pair_count"], 1)
        self.assertEqual(result["ratline_pair_provenance"][0]["ratline_id"], "pair-1")
        self.assertEqual(result["incremental_mode"], "locked_native_ratline_routing")
        self.assertEqual(result["existing_geometry_policy"], "preserve_and_block")
        self.assertTrue(result["eda_written"] is False)
        self.assertEqual(result["design_writes"], 0)
        self.assertEqual(result["independent_grid_verification"], "partial")
        self.assertEqual(result["routes"][0]["status"], "unrouted")
        self.assertEqual(unobstructed["independent_grid_verification"], "pass")

    def test_locked_incremental_route_rejects_unlocked_component(self):
        board = ratline_ready_board(board_with_two_nets())
        component = board.components[0]
        board = replace(board, components=(
            replace(component, locked=observed(False, f"/components/{component.component_id}/primitiveLock")),
            *board.components[1:],
        ))
        pairs = [{"ratline_id": "pair-1", "net_name": "N1",
                  "start_pad_id": "pad-1", "end_pad_id": "pad-2"}]

        with self.assertRaises(AutodesignIrError) as error:
            route_locked_board_from_ir(
                board, global_rules(), ["0.5"], pairs, ratline_capture_for(pairs), "a" * 64,
            )

        self.assertEqual(error.exception.code, "autodesign_incremental_component_not_locked")

    def test_locked_incremental_route_requires_primitive_lock_field_evidence(self):
        board = ratline_ready_board(board_with_two_nets())
        component = board.components[0]
        board = replace(board, components=(
            replace(
                component,
                locked=observed(True, f"/components/{component.component_id}/reference"),
            ),
            *board.components[1:],
        ))
        pairs = [{"ratline_id": "pair-1", "net_name": "N1",
                  "start_pad_id": "pad-1", "end_pad_id": "pad-2"}]

        with self.assertRaises(AutodesignIrError) as error:
            route_locked_board_from_ir(
                board, global_rules(), ["0.5"], pairs, ratline_capture_for(pairs), "a" * 64,
            )

        self.assertEqual(
            error.exception.code,
            "autodesign_incremental_component_evidence_target_mismatch",
        )

    def test_locked_incremental_route_rejects_stale_pair_capture(self):
        board = ratline_ready_board(board_with_two_nets())
        board = replace(board, components=tuple(replace(
            component, locked=observed(True, f"/components/{component.component_id}/primitiveLock"),
        ) for component in board.components))
        pairs = [{"ratline_id": "pair-1", "net_name": "N1",
                  "start_pad_id": "pad-1", "end_pad_id": "pad-2"}]
        capture = ratline_capture_for(pairs)
        capture["pcb_capture_sha256"] = "b" * 64

        result = route_locked_board_from_ir(
            board, global_rules(), ["0.5"], pairs, capture, "a" * 64,
        )

        self.assertIsNone(result["selected_grid_pitch_mm"])
        self.assertEqual(
            result["grid_retry"]["trials"][0]["error_code"],
            "routing_ir_ratline_capture_binding_mismatch",
        )

    def test_locked_incremental_route_runs_through_design_autoplan_ipc_target_binding(self):
        from pcb_agent.ipc.service import KernelTaskError, default_task_registry

        board = ratline_ready_board(board_with_two_nets())
        board = replace(board, components=tuple(replace(
            component, locked=observed(True, f"/components/{component.component_id}/primitiveLock"),
        ) for component in board.components))
        ir = build_ir(replace(project_fixture(), boards=(board,)),
                      AdapterVersion("lceda", "4.1.126", "4.1.126", "1.6.31"))
        pairs = [{"ratline_id": "pair-1", "net_name": "N1",
                  "start_pad_id": "pad-1", "end_pad_id": "pad-2"}]
        request = {
            "mode": "incremental_locked_route",
            "pcb_ir": to_dict(ir),
            "board_id": board.board_id,
            "grid_pitch_mm_candidates": ["0.5"],
            "rules": {key: _canonical(value) for key, value in global_rules().items()},
            "ratline_pairs": pairs,
            "ratline_capture": ratline_capture_for(pairs),
        }
        target = {
            "board": {"native_id": board.identity.native_id},
            "documents": [{"kind": "pcb", "native_id": board.pcb_document.value.native_id,
                             "capture_sha256": "a" * 64}],
        }

        result = asyncio.run(default_task_registry().run("design.autoplan", request, target))

        self.assertEqual(result["incremental_mode"], "locked_native_ratline_routing")
        self.assertEqual(result["independent_grid_verification"], "pass")
        self.assertEqual(result["constraint_coverage"]["status"], "complete")
        self.assertEqual(result["design_writes"], 0)
        self.assertFalse(result["eda_written"])

        target["documents"][0]["capture_sha256"] = "b" * 64
        with self.assertRaises(KernelTaskError) as error:
            asyncio.run(default_task_registry().run("design.autoplan", request, target))
        self.assertEqual(error.exception.code, "target_mismatch")

    def test_pair_spacing_failure_targets_both_nets_in_autodesign_repair_loop(self):
        board, rules = ir_board_and_rules(source_board=differential_pair_board())
        rules["differential_pair_rules"] = {
            "pair-usb": {"pair_spacing_mm": "2", "pair_spacing_tolerance_mm": "0"},
        }
        problem = build_autodesign_problem(board, rules, Decimal("0.25"))

        with patch("pcb_agent.core.autodesign.route_differential_pair",
                   side_effect=RoutingError("differential_pair_endpoint_spacing_mismatch")):
            result = run_autodesign_repair_loop(problem)

        feedback = result["repair_feedback"]
        self.assertEqual(feedback["problem_classification"]["net_clearance_net_ids"],
                         ["net-1", "net-2"])
        self.assertEqual(feedback["problem_classification"]["affected_net_ids"],
                         ["net-1", "net-2"])
        self.assertGreater(feedback["attempted_repair_count"], 0)
        self.assertTrue(feedback["baseline_retained_in_result"])

    def test_autodesign_requires_complete_differential_pair_inventory(self):
        board, rules = ir_board_and_rules()
        board = replace(board, differential_pairs=None,
                        coverage={key: value for key, value in board.coverage.items()
                                  if key != "differential_pairs"})
        with self.assertRaises(AutodesignIrError) as error:
            build_autodesign_problem(board, rules, Decimal("0.5"))
        self.assertEqual(error.exception.code, "autodesign_ir_differential_pair_inventory_incomplete")

    def test_footprint_envelope_dimensions_must_share_board_capture(self):
        board, rules = ir_board_and_rules()
        footprint_id = next(iter(rules["footprint_envelopes"]))
        envelope = rules["footprint_envelopes"][footprint_id]
        foreign_ref = replace(evidence("/foreign-footprint"), artifact_sha256="b" * 64)
        rules["footprint_envelopes"][footprint_id] = FootprintEnvelope(
            footprint_id, replace(envelope.width, evidence_refs=(foreign_ref,)), envelope.height,
        )

        with self.assertRaises(AutodesignIrError) as error:
            build_autodesign_problem(board, rules, Decimal("1"))

        self.assertEqual(error.exception.code, "autodesign_ir_component_envelope_evidence_target_mismatch")

    def test_footprint_envelope_dimensions_must_match_footprint_identity(self):
        board, rules = ir_board_and_rules()
        footprint_id = next(iter(rules["footprint_envelopes"]))
        envelope = rules["footprint_envelopes"][footprint_id]
        rules["footprint_envelopes"][footprint_id] = FootprintEnvelope(
            footprint_id, replace(envelope.width, evidence_refs=(evidence("/footprints/other/width"),)),
            envelope.height,
        )

        with self.assertRaises(AutodesignIrError) as error:
            build_autodesign_problem(board, rules, Decimal("1"))

        self.assertEqual(error.exception.code, "autodesign_ir_component_envelope_evidence_target_mismatch")

    def test_primitive_inventory_failures_have_specific_autodesign_diagnostics(self):
        failure_codes = {
            "other_board_primitive_categories_not_enumerated":
                "autodesign_ir_primitive_categories_unenumerated",
            "some_supported_primitive_inventory_or_identity_is_incomplete":
                "autodesign_ir_primitive_inventory_or_identity_incomplete",
            "primitive_inventory_api_unavailable": "autodesign_ir_primitive_inventory_api_unavailable",
            "primitive_inventory_unreadable": "autodesign_ir_primitive_inventory_unreadable",
            "primitive_inventory_or_identity_reconciliation_incomplete":
                "autodesign_ir_primitive_inventory_identity_reconciliation_incomplete",
        }
        for omitted_reason, expected_code in failure_codes.items():
            with self.subTest(omitted_reason=omitted_reason):
                board, rules = ir_board_and_rules()
                coverage = dict(board.coverage)
                coverage["primitives"] = replace(
                    coverage["primitives"], status=CoverageStatus.PARTIAL, omitted_reason=omitted_reason,
                )
                board = replace(board, coverage=coverage)

                with self.assertRaises(AutodesignIrError) as error:
                    build_autodesign_problem(board, rules, Decimal("1"))

                self.assertEqual(error.exception.code, expected_code)

    def test_mil_board_frame_reaches_layout_and_routing_problem_in_mm(self):
        board, rules = ir_board_and_rules(("2.54", "5.08"))

        def mil(quantity):
            return replace(quantity, value=Decimal(str(quantity.value)) / Decimal("0.0254"),
                           unit=LengthUnit.MIL)

        frames = []
        for frame in board.frames:
            if frame.kind == FrameKind.BOARD:
                frames.append(replace(frame, unit=LengthUnit.MIL))
            elif frame.to_parent is not None and frame.to_parent.status is EvidenceStatus.OBSERVED:
                transform = frame.to_parent.value
                transform = replace(transform, offset_x=mil(transform.offset_x),
                                    offset_y=mil(q("2.54")))
                frames.append(replace(frame, to_parent=replace(frame.to_parent, value=transform)))
            else:
                frames.append(frame)
        components = []
        for component in board.components:
            pose_fact = component.pose
            pose = pose_fact.value
            position = replace(pose.position, y=q("2.54"))
            components.append(replace(component, pose=replace(pose_fact, value=replace(pose, position=position))))
        primitives = []
        for primitive in board.primitives:
            if primitive.kind == PrimitiveKind.BOARD_OUTLINE and primitive.geometry.status is EvidenceStatus.OBSERVED:
                geometry_fact = primitive.geometry
                geometry = geometry_fact.value
                points = tuple(replace(point, x=mil(point.x), y=mil(point.y))
                               for point in geometry.points)
                primitive = replace(primitive, geometry=replace(geometry_fact,
                    value=replace(geometry, points=points)))
            primitives.append(primitive)
        board = replace(board, frames=tuple(frames), components=tuple(components),
                        primitives=tuple(primitives))

        problem = build_autodesign_problem(board, rules, "0.254")

        self.assertEqual(problem["placement"]["board"]["unit"], "mm")
        self.assertLess(abs(Decimal(problem["placement"]["board"]["width"]) - Decimal("10")),
                        Decimal("1e-25"))
        self.assertLess(abs(Decimal(problem["placement"]["board"]["height"]) - Decimal("6")),
                        Decimal("1e-25"))
        self.assertEqual(problem["placement"]["components"][0]["pose"]["x"], "2.54")
        self.assertEqual(problem["placement"]["components"][1]["pose"]["x"], "5.08")

    def test_smd_rect_oval_use_conservative_circumscribed_circle_and_unknown_shapes_fail(self):
        board, rules = ir_board_and_rules()
        shapes = ((ShapeKind.RECTANGLE, "0.4", "0.2"), (ShapeKind.OVAL, "0.6", "0.3"))
        components = []
        for component, (kind, width, height) in zip(board.components, shapes):
            pad = component.pads[0]
            pad = replace(pad, shape=replace(
                pad.shape, kind=observed(kind), width=observed(q(width)), height=observed(q(height)),
            ))
            components.append(replace(component, pads=(pad,)))
        supported_board = replace(board, components=tuple(components))

        problem = build_autodesign_problem(supported_board, rules, "0.5")

        for actual, (kind, width, height) in zip(problem["pads"], shapes):
            expected_diameter = (Decimal(width) ** 2 + Decimal(height) ** 2).sqrt().next_plus()
            self.assertEqual(actual["diameter_mm"], str(expected_diameter))
            self.assertGreaterEqual(Decimal(actual["diameter_mm"]) ** 2,
                                    Decimal(width) ** 2 + Decimal(height) ** 2)
            self.assertEqual(actual["source_shape"], kind.value)
            self.assertEqual(actual["routing_envelope"]["kind"], "circumscribed_circle")
            self.assertEqual(actual["routing_envelope"]["source_width_mm"], width)
            self.assertEqual(actual["routing_envelope"]["source_height_mm"], height)

        unknown_board = replace(
            board,
            components=(replace(board.components[0], pads=(replace(
                board.components[0].pads[0],
                shape=replace(board.components[0].pads[0].shape, width=unknown("width_unknown")),
            ),)), *board.components[1:]),
        )
        with self.assertRaises(AutodesignIrError) as unknown_error:
            build_autodesign_problem(unknown_board, rules, "0.5")
        self.assertEqual(unknown_error.exception.code, "autodesign_ir_pad_dimensions_unknown")

        unsupported_board = replace(
            board,
            components=(replace(board.components[0], pads=(replace(
                board.components[0].pads[0],
                shape=replace(board.components[0].pads[0].shape, kind=observed(ShapeKind.POLYGON)),
            ),)), *board.components[1:]),
        )
        with self.assertRaises(AutodesignIrError) as unsupported_error:
            build_autodesign_problem(unsupported_board, rules, "0.5")
        self.assertEqual(unsupported_error.exception.code, "autodesign_ir_pad_shape_unsupported")

    def test_three_pad_ir_net_builds_and_routes_a_connected_autodesign_tree(self):
        board, rules = ir_board_and_rules(("2", "4", "8"))
        board = replace(board, components=tuple(replace(component, locked=observed(True))
                                                for component in board.components))

        problem = build_autodesign_problem(board, rules, "0.5")

        self.assertEqual(len(problem["pads"]), 3)
        self.assertEqual(problem["nets"], [{
            "id": "net-1", "pad_ids": ["pad-1", "pad-2", "pad-3"],
            "allowed_layers": ["F.Cu"], "max_vias": 0,
        }])
        result = run_autodesign(problem)
        self.assertGreater(result["eligible_candidate_count"], 0)
        routing = result["selected"]["routing"]
        self.assertEqual(routing["independent_verification"]["logical_terminal_tree"], "pass")
        self.assertEqual(routing["terminal_tree_verification"], [{
            "net_id": "net-1", "status": "pass", "terminal_count": 3,
            "routed_branch_count": 2, "required_branch_count": 2,
        }])
        self.assertEqual(routing["summary"]["total_branches"], 2)
        self.assertEqual(routing["summary"]["routed_branches"], 2)
        self.assertTrue(all(route["net_id"] == "net-1" for route in routing["routes"]))
        self.assertEqual([trial["branch_indices"] for trial in routing["routing_order_trials"]],
                         [[0, 1], [1, 0]])
        self.assertEqual([trial["order"] for trial in routing["routing_order_trials"]],
                         ["stable_internal_index", "constraint_first"])
        self.assertEqual(routing["selected_routing_order"], "stable_internal_index")
        self.assertEqual(routing["routing_selection_status"], "verified_candidate_selected")
        self.assertTrue(all(trial["eligible"] and trial["status"] == "pass"
                            for trial in routing["routing_order_trials"]))


if __name__ == "__main__":
    unittest.main()
