from __future__ import annotations

import hashlib
import json
import sys
import unittest
from dataclasses import replace
from decimal import Decimal
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))

from pcb_agent.core.model import EvidenceStatus
from pcb_agent.core.geometry import GeometryError, Polygon
from pcb_agent.core.ir_geometry import ir_geometry_to_polygon
from pcb_agent.core.pcb_ir_v1 import (
    AdapterVersion,
    AffineTransform2D,
    Board,
    BoardRelation,
    BoardPrimitive,
    Component,
    Constraint,
    ConstraintKind,
    CoordinateFrame,
    Coverage,
    CoverageStatus,
    DiagnosticLevel,
    ExplicitNoConnect,
    EvidenceRef,
    Fact,
    FrameKind,
    Geometry,
    Handedness,
    Layer,
    LengthUnit,
    LayerIdCrosswalkStatus,
    Net,
    NetMember,
    NetMemberKind,
    NativeIdentity,
    NativeComponentAttributes,
    NetReference,
    PadShape,
    PhysicalStackup,
    PhysicalStackupLayer,
    PhysicalPad,
    Pin,
    PinPadBinding,
    Point2D,
    Pose2D,
    PrimitiveKind,
    Project,
    Quantity,
    SchematicComponent,
    SchematicDocument,
    SchematicPage,
    ShapeKind,
    Side,
    StackupEntry,
    SymbolDefinition,
    DeviceDefinition,
    FootprintDefinition,
    UnassignedPad,
    build_ir,
    canonical_json_bytes,
    decode_ir,
    load_schema,
    schema_path,
    to_dict,
    validate_ir,
)


SHA = "a" * 64
ADAPTER = "lceda"


def ident(doc_type: str, native_id: str) -> NativeIdentity:
    return NativeIdentity(ADAPTER, doc_type, native_id)


def evidence(doc_type="SCH", native_id="SCH-NATIVE-1", path="/project") -> EvidenceRef:
    return EvidenceRef(SHA, ADAPTER, "4.1.126", "capture-1", ident(doc_type, native_id), path)


E = evidence()


def observed(value, ev=E) -> Fact:
    return Fact(EvidenceStatus.OBSERVED, value, (ev,), ())


def unknown(reason="api_field_unavailable") -> Fact:
    return Fact(EvidenceStatus.UNKNOWN, None, (), (reason,))


def complete(count: int) -> Coverage:
    return Coverage(CoverageStatus.COMPLETE, count, count)


def quantity(value: str) -> Quantity:
    return Quantity(Decimal(value), LengthUnit.MM)


def project_fixture() -> Project:
    schematic_pin = Pin("SPIN-1", observed("1"), observed("DATA"), observed(NetReference("NET-1")), observed(False), (E,))
    schematic_nc_pin = Pin("SPIN-2", observed("2"), unknown(), unknown(), observed(True), (E,))
    symbol_identity = ident("SYMBOL", "SYMBOL-NATIVE-1")
    device_identity = ident("DEVICE", "DEVICE-NATIVE-1")
    footprint_identity = ident("FOOTPRINT", "FOOTPRINT-NATIVE-1")
    schematic_component = SchematicComponent(
        "SC-1", ident("SCH_COMPONENT", "SC-NATIVE-1"), observed("U1"), observed(symbol_identity), observed(device_identity), unknown(),
        (schematic_pin, schematic_nc_pin), {"pins": complete(2)}, (E,),
    )
    page = SchematicPage(
        "PAGE-1", ident("SCH_PAGE", "PAGE-NATIVE-1"), unknown(), (schematic_component,),
        {"components": complete(1)}, (E,),
    )
    schematic = SchematicDocument("SCH-DOC-1", ident("SCH", "SCH-NATIVE-1"), (page,), {"pages": complete(1)}, (E,))

    root = CoordinateFrame("BOARD-FRAME", FrameKind.BOARD, LengthUnit.MM, observed(Handedness.RIGHT), None, None, (E,))
    local = CoordinateFrame(
        "FP-FRAME", FrameKind.FOOTPRINT_LOCAL, LengthUnit.MM, observed(Handedness.RIGHT), "BOARD-FRAME",
        observed(AffineTransform2D((Decimal("1"), Decimal("0"), Decimal("0"), Decimal("1")), quantity("10"), quantity("20"))),
        (E,),
    )
    pose = Pose2D(
        Point2D(quantity("10"), quantity("20"), "BOARD-FRAME"), Decimal("0"), "counterclockwise_from_x",
        observed(Side.TOP), observed(False),
    )
    pin = Pin("PIN-1", observed("1"), observed("DATA"), observed(NetReference("NET-1")), observed(False), (E,))
    nc_pin = Pin("PIN-2", observed("2"), unknown(), unknown(), observed(True), (E,))
    shape = PadShape(observed(ShapeKind.RECTANGLE), observed(quantity("1")), observed(quantity("1")), unknown(), unknown(), unknown())
    pad_a = PhysicalPad("PAD-A", observed("1"), observed(Point2D(quantity("0"), quantity("0"), "FP-FRAME")), observed(Decimal("0")), observed(False), shape,
                        observed(NetReference("NET-1")), observed(("TOP-CU",)), observed(True), (E,), observed(0),
                        observed(Decimal("0")), observed(Decimal("0")), observed(Decimal("0")))
    pad_b = PhysicalPad("PAD-B", observed("1"), observed(Point2D(quantity("2"), quantity("0"), "FP-FRAME")), observed(Decimal("0")), observed(False), shape,
                        observed(NetReference("NET-1")), observed(("TOP-CU",)), observed(True), (E,), observed(0),
                        observed(Decimal("0")), observed(Decimal("0")), observed(Decimal("0")))
    component = Component(
        "BC-1", ident("PCB_COMPONENT", "PCB-COMP-1"), observed("U1"), observed("SC-1"), observed(symbol_identity), observed(device_identity), observed(footprint_identity),
        observed(pose), observed(False), observed(False), (pin, nc_pin), (pad_a, pad_b),
        {"pins": complete(2), "pads": complete(2)}, (E,),
    )
    layer = Layer("TOP-CU", observed("Top copper"), observed("copper"), observed(True), observed(True), unknown(), (E,))
    stackup = StackupEntry("TOP-CU", 0, observed("copper"), observed(quantity("0.035")), unknown(), (E,))
    net = Net("NET-1", ident("PCB_NET", "NET-NATIVE-1"), observed("DATA"), (
        NetMember(NetMemberKind.LOGICAL_PIN, "BC-1", "PIN-1", (E,)),
        NetMember(NetMemberKind.PHYSICAL_PAD, "BC-1", "PAD-A", (E,)),
        NetMember(NetMemberKind.PHYSICAL_PAD, "BC-1", "PAD-B", (E,)),
    ), complete(3), (E,))
    outline = BoardPrimitive(
        "OUTLINE-1", PrimitiveKind.BOARD_OUTLINE,
        observed(Geometry(
            ShapeKind.POLYGON, "BOARD-FRAME",
            (Point2D(quantity("0"), quantity("0"), "BOARD-FRAME"),
             Point2D(quantity("20"), quantity("0"), "BOARD-FRAME"),
             Point2D(quantity("20"), quantity("10"), "BOARD-FRAME")),
            holes=observed(()),
        )),
        unknown("outline_has_no_layer"), unknown("outline_has_no_net"), (E,),
    )
    binding_1 = PinPadBinding("BIND-1", "SCH-DOC-1", "SC-1", "SPIN-1", "BC-1", "PIN-1", "PAD-A", observed("native_exact"), (E,))
    binding_2 = PinPadBinding("BIND-2", "SCH-DOC-1", "SC-1", "SPIN-1", "BC-1", "PIN-1", "PAD-B", observed("native_exact"), (E,))
    marker = ExplicitNoConnect("NC-1", "SCH-DOC-1", "SC-1", "SPIN-2", (E,))
    constraint = Constraint("RULE-OPAQUE-1", observed(ConstraintKind.OPAQUE), observed({"native": "kept"}), unknown(), (E,))
    board = Board(
        "BOARD-1", ident("BOARD", "BOARD-NATIVE-1"), observed(ident("PCB", "PCB-NATIVE-1")), ("SCH-DOC-1",),
        (root, local), (component,), (net,), (layer,), (stackup,), (outline,), (binding_1, binding_2), (marker,), (constraint,),
        {"frames": complete(2), "components": complete(1), "nets": complete(1), "layers": complete(1),
         "stackup": complete(1), "primitives": complete(1), "bindings": complete(2), "no_connects": complete(1),
         "constraints": complete(1), "pads": complete(2)}, (E,),
    )
    symbol = SymbolDefinition(
        "SYMBOL-1", symbol_identity,
        (Pin("SYMBOL-PIN-1", observed("1"), observed("DATA"), unknown("library_pin_has_no_instance_net"),
             unknown("library_pin_has_no_instance_nc"), (E,)),),
        observed({"unit": "1"}), {"pins": complete(1)}, (E,),
    )
    device = DeviceDefinition(
        "DEVICE-1", device_identity, observed(symbol_identity), observed((footprint_identity,)), observed({}),
        {"footprints": complete(1)}, (E,),
    )
    footprint_pad = PhysicalPad(
        "FP-PAD-1", observed("1"), observed(Point2D(quantity("0"), quantity("0"), "FP-LOCAL")),
        observed(Decimal("0")), observed(False), shape, unknown("library_pad_has_no_instance_net"),
        observed(("TOP-CU",)), observed(True), (E,), observed(0),
        unknown("hole_offset_unit_unverified"), unknown("hole_offset_unit_unverified"),
        unknown("hole_rotation_not_observed"),
    )
    footprint = FootprintDefinition(
        "FOOTPRINT-1", footprint_identity, observed("FP-LOCAL"), (footprint_pad,), observed({}),
        {"pads": complete(1)}, (E,),
    )
    return Project(
        "PROJECT-1", ident("PROJECT", "PROJECT-NATIVE-1"), observed("Evidence board"), (board,), (schematic,), (symbol,), (device,), (footprint,),
        {"boards": complete(1), "schematics": complete(1), "symbols": complete(1), "devices": complete(1), "footprints": complete(1)}, (E,),
    )


class PcbIrV1Tests(unittest.TestCase):
    def setUp(self):
        self.project = project_fixture()
        self.ir = build_ir(self.project, AdapterVersion(ADAPTER, "4.1.126", "4.1.126", "1.6.31"))

    def _diagnostics_for(self, project):
        return validate_ir(build_ir(project, self.ir.adapter))

    def _add_schematic_document(self, components=()):
        page = SchematicPage("PAGE-2", ident("SCH_PAGE", "PAGE-NATIVE-2"), unknown(), components,
                             {"components": complete(len(components))}, (E,))
        schematic = SchematicDocument("SCH-DOC-2", ident("SCH", "SCH-NATIVE-2"), (page,),
                                      {"pages": complete(1)}, (E,))
        board = replace(self.project.boards[0], schematic_document_ids=("SCH-DOC-1", "SCH-DOC-2"))
        return replace(self.project, boards=(board,), schematics=(*self.project.schematics, schematic),
                       coverage={**self.project.coverage, "schematics": complete(2)})

    def test_model_round_trips_with_bound_payload_hash(self):
        diagnostics = validate_ir(self.ir)
        self.assertEqual([item for item in diagnostics if item.level == DiagnosticLevel.ERROR], [])
        decoded = decode_ir(json.dumps(to_dict(self.ir)))
        self.assertEqual(decoded, self.ir)
        self.assertEqual(decoded.project.schematics[0].pages[0].components[0].symbol_identity.value,
                         decoded.project.symbols[0].identity)
        self.assertEqual(decoded.project.devices[0].symbol.value, decoded.project.symbols[0].identity)
        self.assertEqual(decoded.project.devices[0].footprints.value, (decoded.project.footprints[0].identity,))
        self.assertEqual(decoded.project.boards[0].components[0].footprint_identity.value,
                         decoded.project.footprints[0].identity)
        self.assertEqual(decoded.project.boards[0].components[0].pads[0].pad_number.value,
                         decoded.project.boards[0].components[0].pads[1].pad_number.value)
        self.assertNotEqual(decoded.project.boards[0].components[0].pads[0].pad_id,
                            decoded.project.boards[0].components[0].pads[1].pad_id)

    def test_differential_pair_class_round_trips_and_remains_optional_for_legacy_ir(self):
        board = self.project.boards[0]
        component = board.components[0]
        pair_evidence = evidence("PCB", "PCB-NATIVE-1",
                                 "/native/pinInfoMap/1/pinDifferentialPairClass")
        pin = replace(component.pins[0], differential_pair_class=observed("USB_FS", pair_evidence))
        component = replace(component, pins=(pin, *component.pins[1:]))
        board = replace(board, components=(component, *board.components[1:]))
        model = build_ir(replace(self.project, boards=(board,)), self.ir.adapter)

        decoded = decode_ir(json.dumps(to_dict(model)))
        decoded_pin = decoded.project.boards[0].components[0].pins[0]
        self.assertEqual(decoded_pin.differential_pair_class.value, "USB_FS")
        self.assertIn("/native/pinInfoMap/1/pinDifferentialPairClass",
                      [ref.field_path for ref in decoded_pin.differential_pair_class.evidence_refs])
        self.assertFalse([item for item in validate_ir(decoded) if item.level == DiagnosticLevel.ERROR])

        legacy = to_dict(self.ir)
        for board_row in legacy["project"]["boards"]:
            for component_row in board_row["components"]:
                for pin_row in component_row["pins"]:
                    pin_row.pop("differential_pair_class", None)
        legacy_decoded = decode_ir(json.dumps(legacy))
        self.assertIsNone(legacy_decoded.project.boards[0].components[0].pins[0].differential_pair_class)

    def test_board_relation_metadata_round_trips_without_a_synthetic_board_id(self):
        relation = BoardRelation(
            observed("Main board"), observed(self.project.identity),
            observed(ident("schematic", "SCH-NATIVE-1")), observed(("SCH-PAGE-1", "SCH-PAGE-2")), observed(2),
            observed(ident("pcb", "PCB-NATIVE-1")), observed(True), (E,),
        )
        project = replace(self.project, board_relations=(relation,), coverage={
            **self.project.coverage,
            "board_relations": Coverage(CoverageStatus.PARTIAL, None, 1, "other_or_unknown_project_ownership_excluded"),
        })
        ir = build_ir(project, self.ir.adapter)

        restored = decode_ir(canonical_json_bytes(ir))
        self.assertEqual(restored.project.board_relations, (relation,))
        self.assertNotIn("board_id", to_dict(ir)["project"]["board_relations"][0])
        self.assertIn("BoardRelation", load_schema()["$defs"])

    def test_old_ir_omitting_optional_board_relations_stays_decodable(self):
        encoded = to_dict(self.ir)
        self.assertNotIn("board_relations", encoded["project"])
        self.assertEqual(decode_ir(canonical_json_bytes(encoded)), self.ir)

    def test_board_relation_rejects_negative_page_count(self):
        relation = BoardRelation(
            observed("Main board"), observed(self.project.identity),
            observed(ident("schematic", "SCH-NATIVE-1")), observed(("SCH-PAGE-1",)), observed(-1),
            observed(ident("pcb", "PCB-NATIVE-1")), observed(True), (E,),
        )
        project = replace(self.project, board_relations=(relation,), coverage={
            **self.project.coverage,
            "board_relations": Coverage(CoverageStatus.PARTIAL, None, 1, "other_or_unknown_project_ownership_excluded"),
        })
        ir = build_ir(project, self.ir.adapter)

        with self.assertRaisesRegex(ValueError, "board_relation_page_count_negative"):
            decode_ir(canonical_json_bytes(ir))

    def test_board_relation_requires_matching_collection_coverage(self):
        relation = BoardRelation(
            observed("Main board"), observed(self.project.identity),
            observed(ident("schematic", "SCH-NATIVE-1")), observed(("SCH-PAGE-1", "SCH-PAGE-2")), observed(2),
            observed(ident("pcb", "PCB-NATIVE-1")), observed(True), (E,),
        )
        project = replace(self.project, board_relations=(relation,))
        ir = build_ir(project, self.ir.adapter)
        with self.assertRaisesRegex(ValueError, "coverage_entry_missing"):
            decode_ir(canonical_json_bytes(ir))

        project = replace(project, coverage={**project.coverage, "board_relations":
                           Coverage(CoverageStatus.PARTIAL, None, 0, "omitted")})
        ir = build_ir(project, self.ir.adapter)
        with self.assertRaisesRegex(ValueError, "coverage_observed_count_mismatch"):
            decode_ir(canonical_json_bytes(ir))

    def test_board_relation_rejects_foreign_project_ownership(self):
        relation = BoardRelation(
            observed("Foreign board"), observed(ident(self.project.identity.document_type, "OTHER-PROJECT")),
            observed(ident("schematic", "SCH-FOREIGN")), observed(("SCH-FOREIGN-PAGE",)), observed(1),
            observed(ident("pcb", "PCB-FOREIGN")), observed(False), (E,),
        )
        project = replace(self.project, board_relations=(relation,), coverage={
            **self.project.coverage,
            "board_relations": Coverage(CoverageStatus.PARTIAL, None, 1, "other_or_unknown_project_ownership_excluded"),
        })
        ir = build_ir(project, self.ir.adapter)

        with self.assertRaisesRegex(ValueError, "board_relation_project_mismatch"):
            decode_ir(canonical_json_bytes(ir))

    def test_board_relation_schematic_page_uuids_must_be_unique_and_nonempty(self):
        relation = BoardRelation(
            observed("Main board"), observed(self.project.identity),
            observed(ident("schematic", "SCH-NATIVE-1")), observed(("PAGE-1", "PAGE-1")), observed(2),
            observed(ident("pcb", "PCB-NATIVE-1")), observed(True), (E,),
        )
        project = replace(self.project, board_relations=(relation,), coverage={
            **self.project.coverage,
            "board_relations": Coverage(CoverageStatus.PARTIAL, None, 1, "other_or_unknown_project_ownership_excluded"),
        })
        with self.assertRaisesRegex(ValueError, "board_relation_page_uuid_duplicate"):
            decode_ir(canonical_json_bytes(build_ir(project, self.ir.adapter)))

        relation = replace(relation, schematic_page_uuids=observed(("",)))
        project = replace(project, board_relations=(relation,))
        with self.assertRaisesRegex(ValueError, "board_relation_page_uuid_empty"):
            decode_ir(canonical_json_bytes(build_ir(project, self.ir.adapter)))

    def test_pad_ellipse_and_oval_kinds_round_trip_distinctly(self):
        footprint = self.project.footprints[0]
        ellipse_shape = replace(footprint.pads[0].shape, kind=observed(ShapeKind.ELLIPSE),
                                width=observed(quantity("1")), height=observed(quantity("0.5")))
        oval_shape = replace(ellipse_shape, kind=observed(ShapeKind.OVAL))
        ellipse_pad = replace(footprint.pads[0], pad_id="FP-ELLIPSE", shape=ellipse_shape)
        oval_pad = replace(footprint.pads[0], pad_id="FP-OVAL", pad_number=observed("2"), shape=oval_shape)
        project = replace(self.project, footprints=(replace(footprint, pads=(ellipse_pad, oval_pad),
                                                           coverage={"pads": complete(2)}),))

        model = build_ir(project, self.ir.adapter)
        errors = [item for item in validate_ir(model) if item.level == DiagnosticLevel.ERROR]
        self.assertEqual(errors, [])
        decoded = decode_ir(canonical_json_bytes(model))
        kinds = tuple(pad.shape.kind.value for pad in decoded.project.footprints[0].pads)
        self.assertEqual(kinds, (ShapeKind.ELLIPSE, ShapeKind.OVAL))
        schema_kinds = load_schema()["$defs"]["Fact_ShapeKind"]["properties"]["value"]["enum"]
        self.assertIn("ellipse", schema_kinds)
        self.assertIn("oval", schema_kinds)

    def test_native_primitive_geometry_json_is_optional_and_provenance_bound(self):
        board = self.project.boards[0]
        primitive = board.primitives[0]
        raw_json = '{"startX":10,"startY":20,"endX":30,"endY":40,"unit":"unknown"}'
        with_payload = replace(primitive, native_geometry_json=observed(raw_json))
        project = replace(self.project, boards=(replace(board, primitives=(with_payload,)),))
        ir = build_ir(project, self.ir.adapter)
        errors = [item for item in validate_ir(ir) if item.level == DiagnosticLevel.ERROR]
        self.assertEqual(errors, [])
        decoded = decode_ir(json.dumps(to_dict(ir)))
        restored = decoded.project.boards[0].primitives[0]
        self.assertEqual(restored.native_geometry_json, observed(raw_json))
        self.assertEqual(restored.geometry, primitive.geometry,
                         "Opaque source JSON must not be converted into typed geometry or frame claims.")

        legacy = to_dict(self.ir)
        self.assertNotIn("native_geometry_json", legacy["project"]["boards"][0]["primitives"][0])
        self.assertIsNone(decode_ir(json.dumps(legacy)).project.boards[0].primitives[0].native_geometry_json)

        schema = load_schema()["$defs"]["BoardPrimitive"]
        self.assertNotIn("native_geometry_json", schema["required"])
        self.assertEqual(schema["properties"]["native_geometry_json"], {
            "anyOf": [{"$ref": "#/$defs/Fact_str"}, {"type": "null"}],
        })
        missing_evidence = replace(with_payload, native_geometry_json=Fact(EvidenceStatus.OBSERVED, raw_json, (), ()))
        invalid_project = replace(self.project, boards=(replace(board, primitives=(missing_evidence,)),))
        self.assertIn("fact_evidence_missing", [item.code for item in self._diagnostics_for(invalid_project)])

    def test_native_pad_pose_json_is_optional_and_keeps_raw_provenance(self):
        board = self.project.boards[0]
        component = board.components[0]
        pad = component.pads[0]
        raw_json = ('{"schema_id":"pcb-agent-native-pad-pose/1","coordinate_frame":"unknown",'
                    '"coordinate_unit":"unknown","rotation_convention":"unknown",'
                    '"fields":{"x":{"status":"observed","valueType":"number","value":10},'
                    '"y":{"status":"unknown","reason":"api_getter_y_unavailable"},'
                    '"rotation":{"status":"observed","valueType":"number","value":90}}}')
        with_pose = replace(pad, native_pose_json=observed(raw_json))
        project = replace(self.project, boards=(replace(board,
            components=(replace(component, pads=(with_pose, *component.pads[1:])),)),))
        ir = build_ir(project, self.ir.adapter)
        errors = [item for item in validate_ir(ir) if item.level == DiagnosticLevel.ERROR]
        self.assertEqual(errors, [])
        restored = decode_ir(json.dumps(to_dict(ir))).project.boards[0].components[0].pads[0]
        self.assertEqual(restored.native_pose_json, observed(raw_json))
        self.assertEqual(restored.local_position, pad.local_position)
        self.assertEqual(restored.local_angle_degrees, pad.local_angle_degrees)
        self.assertEqual(restored.mirrored_x, pad.mirrored_x)

        legacy = to_dict(self.ir)
        native_pad = legacy["project"]["boards"][0]["components"][0]["pads"][0]
        self.assertNotIn("native_pose_json", native_pad)
        self.assertIsNone(decode_ir(json.dumps(legacy)).project.boards[0].components[0].pads[0].native_pose_json)

        schema = load_schema()["$defs"]["PhysicalPad"]
        self.assertNotIn("native_pose_json", schema["required"])
        self.assertEqual(schema["properties"]["native_pose_json"], {
            "anyOf": [{"$ref": "#/$defs/Fact_str"}, {"type": "null"}],
        })

        missing_evidence = replace(with_pose, native_pose_json=Fact(EvidenceStatus.OBSERVED, raw_json, (), ()))
        invalid_project = replace(self.project, boards=(replace(board,
            components=(replace(component, pads=(missing_evidence, *component.pads[1:])),)),))
        self.assertIn("fact_evidence_missing", [item.code for item in self._diagnostics_for(invalid_project)])

    def test_native_component_pose_json_is_optional_and_keeps_raw_provenance(self):
        board = self.project.boards[0]
        component = board.components[0]
        raw_json = ('{"schema_id":"pcb-agent-native-component-pose/1","coordinate_frame":"unknown",'
                    '"coordinate_unit":"unknown","rotation_convention":"unknown",'
                    '"mirror_convention":"unknown","fields":{"x":{"status":"observed",'
                    '"valueType":"number","value":10},"mirror":{"status":"unknown",'
                    '"reason":"api_getter_mirror_unavailable"}}}')
        with_pose = replace(component, native_pose_json=observed(raw_json))
        project = replace(self.project, boards=(replace(board, components=(with_pose,)),))
        ir = build_ir(project, self.ir.adapter)
        errors = [item for item in validate_ir(ir) if item.level == DiagnosticLevel.ERROR]
        self.assertEqual(errors, [])
        restored = decode_ir(json.dumps(to_dict(ir))).project.boards[0].components[0]
        self.assertEqual(restored.native_pose_json, observed(raw_json))
        self.assertEqual(restored.pose, component.pose)

        legacy = to_dict(self.ir)
        native_component = legacy["project"]["boards"][0]["components"][0]
        self.assertNotIn("native_pose_json", native_component)
        self.assertIsNone(decode_ir(json.dumps(legacy)).project.boards[0].components[0].native_pose_json)

        schema = load_schema()["$defs"]["Component"]
        self.assertNotIn("native_pose_json", schema["required"])
        self.assertEqual(schema["properties"]["native_pose_json"], {
            "anyOf": [{"$ref": "#/$defs/Fact_str"}, {"type": "null"}],
        })

        missing_evidence = replace(with_pose, native_pose_json=Fact(EvidenceStatus.OBSERVED, raw_json, (), ()))
        invalid_project = replace(self.project, boards=(replace(board, components=(missing_evidence,)),))
        self.assertIn("fact_evidence_missing", [item.code for item in self._diagnostics_for(invalid_project)])

    def test_native_component_attributes_keep_independent_field_evidence_and_unknown_model(self):
        board = self.project.boards[0]
        component = board.components[0]
        source = lambda path: evidence("PCB_COMPONENT", "PCB-COMP-1", path)
        attributes = NativeComponentAttributes(
            name=observed("MCU device", source("components/PCB-COMP-1/name")),
            manufacturer=observed("Example Semi", source("components/PCB-COMP-1/manufacturer")),
            manufacturer_id=observed("EX-123", source("components/PCB-COMP-1/manufacturer_id")),
            model=unknown("native_model_field_not_exposed"),
            supplier=observed("JLC", source("components/PCB-COMP-1/supplier")),
            supplier_id=observed("JLC-456", source("components/PCB-COMP-1/supplier_id")),
            other_properties_json=observed(
                '{"Value":"STM32","Voltage":"3.3V"}',
                source("components/PCB-COMP-1/other_property")),
            component_type=observed("IC", source("components/PCB-COMP-1/component_type")),
            add_into_bom=observed(False, source("components/PCB-COMP-1/add_into_bom")),
        )
        updated_component = replace(component, native_attributes=attributes)
        project = replace(self.project, boards=(replace(board, components=(updated_component,)),))
        ir = build_ir(project, self.ir.adapter)
        errors = [item for item in validate_ir(ir) if item.level == DiagnosticLevel.ERROR]
        self.assertEqual(errors, [])

        component_data = to_dict(ir)["project"]["boards"][0]["components"][0]
        self.assertEqual(component_data["reference"]["value"], "U1")
        self.assertEqual(component_data["native_attributes"]["component_type"]["value"], "IC")
        self.assertEqual(component_data["native_attributes"]["component_type"]["evidence_refs"][0]["field_path"],
                         "components/PCB-COMP-1/component_type")
        self.assertIs(component_data["native_attributes"]["add_into_bom"]["value"], False)
        self.assertEqual(component_data["native_attributes"]["add_into_bom"]["evidence_refs"][0]["field_path"],
                         "components/PCB-COMP-1/add_into_bom")
        self.assertEqual(component_data["native_attributes"]["model"]["status"], "unknown")
        self.assertNotIn("value", component_data["native_attributes"]["model"])
        restored = decode_ir(json.dumps(to_dict(ir))).project.boards[0].components[0]
        self.assertEqual(restored.native_attributes, attributes)
        self.assertEqual(restored.reference, component.reference)

        legacy = to_dict(self.ir)
        legacy_component = legacy["project"]["boards"][0]["components"][0]
        self.assertNotIn("native_attributes", legacy_component)
        self.assertIsNone(decode_ir(json.dumps(legacy)).project.boards[0].components[0].native_attributes)

        schema = load_schema()["$defs"]["Component"]
        self.assertNotIn("native_attributes", schema["required"])
        self.assertEqual(schema["properties"]["native_attributes"], {
            "anyOf": [{"$ref": "#/$defs/NativeComponentAttributes"}, {"type": "null"}],
        })
        native_attribute_schema = load_schema()["$defs"]["NativeComponentAttributes"]
        self.assertNotIn("component_type", native_attribute_schema["required"])
        self.assertEqual(native_attribute_schema["properties"]["component_type"], {
            "anyOf": [{"$ref": "#/$defs/Fact_str"}, {"type": "null"}],
        })
        self.assertNotIn("add_into_bom", native_attribute_schema["required"])
        self.assertEqual(native_attribute_schema["properties"]["add_into_bom"], {
            "anyOf": [{"$ref": "#/$defs/Fact_bool"}, {"type": "null"}],
        })
        missing_evidence = replace(attributes, manufacturer=Fact(EvidenceStatus.OBSERVED, "Example Semi", (), ()))
        invalid_project = replace(self.project, boards=(replace(board, components=(
            replace(component, native_attributes=missing_evidence),)),))
        self.assertIn("fact_evidence_missing", [item.code for item in self._diagnostics_for(invalid_project)])

        invalid_json = replace(attributes,
            other_properties_json=observed("not-json", source("components/PCB-COMP-1/other_property")))
        invalid_project = replace(self.project, boards=(replace(board, components=(
            replace(component, native_attributes=invalid_json),)),))
        self.assertIn("component_other_properties_json_invalid",
                      [item.code for item in self._diagnostics_for(invalid_project)])

        older_payload = to_dict(ir)
        older_component_data = older_payload["project"]["boards"][0]["components"][0]
        older_component_data["native_attributes"].pop("add_into_bom")
        older_component = decode_ir(json.dumps(older_payload), validate=False).project.boards[0].components[0]
        self.assertIsNone(older_component.native_attributes.add_into_bom)

    def test_legacy_payload_without_physical_stackup_keeps_its_digest(self):
        legacy_digest = "af6ddead7e1f03ee3facfc0997e4713f796167c958294d5e2cd48c5375369800"
        legacy_document = to_dict(self.ir)
        board = legacy_document["project"]["boards"][0]
        board.pop("physical_stackup", None)
        geometry = board["primitives"][0]["geometry"]["value"]
        typed_holes = geometry.pop("holes")
        geometry["opaque_payload"] = {**typed_holes, "value": {"holes": []}}
        for component in board["components"]:
            for pad in component["pads"]:
                for field_name in ("native_pad_type", "raw_hole_offset_x", "raw_hole_offset_y", "raw_hole_rotation"):
                    pad.pop(field_name, None)
        for footprint in legacy_document["project"]["footprints"]:
            for pad in footprint["pads"]:
                for field_name in ("native_pad_type", "raw_hole_offset_x", "raw_hole_offset_y", "raw_hole_rotation"):
                    pad.pop(field_name, None)
        legacy_document["payload_sha256"] = legacy_digest

        decoded = decode_ir(json.dumps(legacy_document))
        self.assertIsNone(decoded.project.boards[0].physical_stackup)
        self.assertIsNone(decoded.project.boards[0].primitives[0].geometry.value.holes)
        self.assertEqual(decoded.payload_sha256, legacy_digest)
        self.assertEqual(decoded.payload_sha256, build_ir(decoded.project, decoded.adapter).payload_sha256)
        self.assertNotIn("physical_stackup", to_dict(decoded)["project"]["boards"][0])

    def test_physical_stackup_preserves_raw_rows_without_layer_id_linkage(self):
        row_a = PhysicalStackupLayer(
            0, observed("native-copper-id"), observed("Top"), observed("SIGNAL"), observed("copper"), observed("Copper"),
            observed("0.035"), observed("number"), observed(quantity("0.035")), observed(Decimal("4.2")),
            observed(Decimal("0.02")), observed(False), observed(0), (E,), observed("number"), observed("string"),
        )
        row_b = PhysicalStackupLayer(
            1, observed("native-copper-id"), observed("Core"), observed("DIELECTRIC"), observed("dielectric"), observed("FR-4"),
            observed("1.53"), observed("string"), observed(quantity("1.53")), unknown("permittivity_not_returned"),
            unknown("loss_tangent_not_returned"), observed(False), observed(0), (E,),
            unknown("permittivity_not_observed"), unknown("loss_tangent_not_observed"),
        )
        row_c = PhysicalStackupLayer(
            2, unknown("native_layer_id_not_returned"), observed("Bottom"), observed("SIGNAL"), observed("copper"), observed("Copper"),
            observed("0.035"), observed("number"), observed(quantity("0.035")), observed(Decimal("4.2")),
            observed(Decimal("0.02")), observed(False), unknown("z_index_not_returned"), (E,),
            observed("boolean"), observed("null"),
        )
        stackup = PhysicalStackup(
            observed("mm"), observed("1.6"), observed("string"), observed(quantity("1.6")), (row_a, row_b, row_c), (E,),
        )
        board = replace(
            self.project.boards[0],
            coverage={**self.project.boards[0].coverage,
                      "physical_stackup": Coverage(CoverageStatus.PARTIAL, 4, 3, "native_rows_not_fully_observed")},
            physical_stackup=observed(stackup),
        )
        project = replace(self.project, boards=(board,))
        ir = build_ir(project, self.ir.adapter)

        diagnostics = validate_ir(ir)
        errors = [item for item in diagnostics if item.level == DiagnosticLevel.ERROR]
        warning_codes = {item.code for item in diagnostics if item.level == DiagnosticLevel.WARNING}
        self.assertEqual(errors, [])
        self.assertIn("physical_stackup_native_layer_id_incomplete", warning_codes)
        self.assertIn("physical_stackup_z_order_inconsistent", warning_codes)
        self.assertEqual(board.coverage["physical_stackup"].status, CoverageStatus.PARTIAL)
        self.assertEqual(board.coverage["physical_stackup"].observed, 3)
        decoded = decode_ir(json.dumps(to_dict(ir)))
        layers = decoded.project.boards[0].physical_stackup.value.layers
        self.assertEqual([layer.array_index for layer in layers], [0, 1, 2])
        self.assertEqual([layer.native_layer_id.value for layer in layers], ["native-copper-id", "native-copper-id", None])
        self.assertEqual(layers[2].native_layer_id.status, EvidenceStatus.UNKNOWN)
        self.assertEqual(layers[2].z_index.status, EvidenceStatus.UNKNOWN)
        self.assertEqual(layers[1].kind.value, "dielectric")
        self.assertEqual(layers[1].permittivity.status, EvidenceStatus.UNKNOWN)
        self.assertEqual(layers[0].raw_permittivity_type.value, "number")
        self.assertEqual(layers[0].raw_loss_tangent_type.value, "string")
        self.assertEqual(layers[1].raw_permittivity_type.status, EvidenceStatus.UNKNOWN)
        self.assertEqual(layers[2].raw_permittivity_type.value, "boolean")
        self.assertEqual(layers[2].raw_loss_tangent_type.value, "null")
        self.assertEqual(layers[0].raw_thickness_type.value, "number")
        self.assertEqual(layers[0].thickness.value, quantity("0.035"))
        self.assertEqual(decoded.project.boards[0].layers[0].layer_id, "TOP-CU")

        missing_coverage = replace(board, coverage={key: value for key, value in board.coverage.items()
                                                    if key != "physical_stackup"})
        missing_ir = build_ir(replace(self.project, boards=(missing_coverage,)), self.ir.adapter)
        self.assertIn("coverage_entry_missing", {item.code for item in validate_ir(missing_ir)})

    def test_physical_stackup_editor_layer_correspondence_is_candidate_only_and_backward_compatible(self):
        row = PhysicalStackupLayer(
            0, observed("1"), observed("Top"), observed("SIGNAL"), observed("copper"), observed("Copper"),
            observed("0.035"), observed("number"), observed(quantity("0.035")), observed(Decimal("4.2")),
            observed(Decimal("0.02")), observed(False), observed(0), (E,),
        )
        editor_id_evidence = evidence("PCB", "PCB-NATIVE", "/details/layers/0/id")
        candidate = Fact(EvidenceStatus.CANDIDATE, 1, (E, editor_id_evidence),
                         ("layer_id_namespace_unconfirmed", "exact_raw_id_equality_only"))
        rows = (
            replace(row, editor_layer_match_status=LayerIdCrosswalkStatus.CANDIDATE,
                    editor_layer_id_candidate=candidate),
            replace(row, array_index=1, native_layer_id=observed("2"),
                    editor_layer_match_status=LayerIdCrosswalkStatus.MISSING,
                    editor_layer_id_candidate=unknown("editor_layer_id_candidate_not_found")),
            replace(row, array_index=2, native_layer_id=observed("3"),
                    editor_layer_match_status=LayerIdCrosswalkStatus.AMBIGUOUS,
                    editor_layer_id_candidate=unknown("duplicate_editor_layer_id")),
            replace(row, array_index=3, native_layer_id=unknown("native_layer_id_not_returned"),
                    editor_layer_match_status=LayerIdCrosswalkStatus.UNKNOWN,
                    editor_layer_id_candidate=unknown("physical_stackup_layer_ids_incomplete")),
        )
        stackup = PhysicalStackup(observed("mm"), observed("1.6"), observed("number"),
                                  observed(quantity("1.6")), rows, (E,))
        base_board = self.project.boards[0]
        board = replace(base_board,
                        coverage={**base_board.coverage, "physical_stackup": complete(4)},
                        physical_stackup=observed(stackup))
        ir = build_ir(replace(self.project, boards=(board,)), self.ir.adapter)
        errors = [item.code for item in validate_ir(ir) if item.level == DiagnosticLevel.ERROR]
        self.assertEqual(errors, [])

        decoded = decode_ir(json.dumps(to_dict(ir)))
        decoded_rows = decoded.project.boards[0].physical_stackup.value.layers
        self.assertEqual([item.editor_layer_match_status for item in decoded_rows], [
            LayerIdCrosswalkStatus.CANDIDATE, LayerIdCrosswalkStatus.MISSING,
            LayerIdCrosswalkStatus.AMBIGUOUS, LayerIdCrosswalkStatus.UNKNOWN,
        ])
        self.assertEqual(decoded_rows[0].editor_layer_id_candidate.value, 1)
        self.assertIn("layer_id_namespace_unconfirmed", decoded_rows[0].editor_layer_id_candidate.limitation_codes)
        self.assertIsNone(decoded_rows[1].editor_layer_id_candidate.value)

        legacy_rows = tuple(replace(item, editor_layer_match_status=None, editor_layer_id_candidate=None)
                            for item in decoded_rows)
        legacy_stackup = replace(decoded.project.boards[0].physical_stackup.value, layers=legacy_rows)
        legacy_board = replace(decoded.project.boards[0], physical_stackup=observed(legacy_stackup))
        legacy_ir = build_ir(replace(decoded.project, boards=(legacy_board,)), decoded.adapter)
        legacy_decoded = decode_ir(json.dumps(to_dict(legacy_ir)))
        self.assertTrue(all(item.editor_layer_match_status is None and item.editor_layer_id_candidate is None
                            for item in legacy_decoded.project.boards[0].physical_stackup.value.layers))

    def test_physical_stackup_unknown_unit_keeps_raw_values_and_checks_nested_facts(self):
        layer = PhysicalStackupLayer(
            0, observed("copper-top"), observed("Top"), observed("SIGNAL"), observed("copper"), observed("Copper"),
            observed("63"), observed("number"), unknown("unsupported_native_unit"), unknown("permittivity_not_returned"),
            unknown("loss_tangent_not_returned"), unknown("keep_island_not_returned"), observed(0), (E,),
            unknown("permittivity_not_observed"), unknown("loss_tangent_not_observed"),
        )
        stackup = PhysicalStackup(
            observed("thou"), observed("1600"), observed("number"), unknown("unsupported_native_unit"), (layer,), (E,),
        )
        base_board = self.project.boards[0]
        board = replace(
            base_board,
            coverage={**base_board.coverage,
                      "physical_stackup": Coverage(CoverageStatus.PARTIAL, 2, 1, "native_rows_not_fully_observed")},
            physical_stackup=observed(stackup),
        )
        ir = build_ir(replace(self.project, boards=(board,)), self.ir.adapter)

        errors = [item for item in validate_ir(ir) if item.level == DiagnosticLevel.ERROR]
        self.assertEqual(errors, [])
        decoded_layer = decode_ir(json.dumps(to_dict(ir))).project.boards[0].physical_stackup.value.layers[0]
        decoded_stackup = decode_ir(json.dumps(to_dict(ir))).project.boards[0].physical_stackup.value
        self.assertEqual(decoded_stackup.raw_unit.value, "thou")
        self.assertEqual(decoded_stackup.raw_total_thickness.value, "1600")
        self.assertEqual(decoded_stackup.total_thickness.status, EvidenceStatus.UNKNOWN)
        self.assertEqual(decoded_layer.raw_thickness.value, "63")
        self.assertEqual(decoded_layer.thickness.status, EvidenceStatus.UNKNOWN)

        invalid_layer = replace(layer, thickness=observed(quantity("0")))
        invalid_stackup = replace(stackup, total_thickness=observed(quantity("-1")), layers=(invalid_layer,))
        invalid_board = replace(board, physical_stackup=observed(invalid_stackup))
        range_codes = [item.code for item in validate_ir(build_ir(replace(self.project, boards=(invalid_board,)),
                                                                 self.ir.adapter))
                       if item.level == DiagnosticLevel.ERROR]
        self.assertEqual(range_codes.count("quantity_range_invalid"), 2)

        invalid_nested_layer = replace(layer, kind=Fact(EvidenceStatus.UNKNOWN, "copper", (), ()))
        invalid_nested_stackup = replace(stackup, layers=(invalid_nested_layer,))
        invalid_nested_board = replace(board, physical_stackup=observed(invalid_nested_stackup))
        nested_codes = {item.code for item in validate_ir(build_ir(replace(self.project, boards=(invalid_nested_board,)),
                                                                   self.ir.adapter))
                        if item.level == DiagnosticLevel.ERROR}
        self.assertIn("unknown_fact_has_value", nested_codes)
        self.assertIn("fact_limitation_missing", nested_codes)

    def test_physical_stackup_unhashable_array_index_only_warns(self):
        layer = PhysicalStackupLayer(
            [], observed("copper-top"), observed("Top"), observed("SIGNAL"), observed("copper"), observed("Copper"),
            observed("0.035"), observed("number"), observed(quantity("0.035")), unknown("permittivity_not_returned"),
            unknown("loss_tangent_not_returned"), unknown("keep_island_not_returned"), observed(0), (E,),
        )
        stackup = PhysicalStackup(
            observed("mm"), observed("1.6"), observed("number"), observed(quantity("1.6")), (layer,), (E,),
        )
        base_board = self.project.boards[0]
        board = replace(base_board,
                        coverage={**base_board.coverage, "physical_stackup": complete(1)},
                        physical_stackup=observed(stackup))
        diagnostics = validate_ir(build_ir(replace(self.project, boards=(board,)), self.ir.adapter))
        errors = [item for item in diagnostics if item.level == DiagnosticLevel.ERROR]
        warning_codes = {item.code for item in diagnostics if item.level == DiagnosticLevel.WARNING}
        self.assertEqual(errors, [])
        self.assertIn("physical_stackup_array_index_invalid", warning_codes)
        self.assertIn("physical_stackup_array_index_inconsistent", warning_codes)
        self.assertEqual(board.physical_stackup.value.layers[0].array_index, [])

    def test_canonical_json_matches_javascript_utf16_key_order(self):
        # JavaScript compares UTF-16 code units, so the supplementary key's
        # leading D800 surrogate sorts before U+E000 even though its code point
        # is larger. Python's old json.dumps(sort_keys=True) did the opposite.
        value = {"outer": {"\ue000": "bmp", "\U00010000": "astral"}}
        expected = '{"outer":{"\U00010000":"astral","\ue000":"bmp"}}'.encode("utf-8")
        actual = canonical_json_bytes(value)
        self.assertEqual(actual, expected)
        self.assertEqual(
            hashlib.sha256(actual).hexdigest(),
            "cec364822f407121113cfa75238d4e1176cc681e1e241c389a85ac9055b61df1",
        )
        legacy_python = json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode("utf-8")
        self.assertNotEqual(legacy_python, expected)
        # The input retains its insertion order; canonicalization is read-only.
        self.assertEqual(list(value["outer"]), ["\ue000", "\U00010000"])
        unwrapped = value["outer"]
        self.assertEqual(hashlib.sha256(canonical_json_bytes(unwrapped)).hexdigest(),
                         "5e72745dd500f8b8d997ef851679707b89099da29d2aca4b93dfd85810ebaa20")

    def test_canonical_json_enforces_safe_integer_domain_and_unicode(self):
        safe = {"minimum": -9_007_199_254_740_991, "maximum": 9_007_199_254_740_991}
        self.assertEqual(canonical_json_bytes(safe),
                         b'{"maximum":9007199254740991,"minimum":-9007199254740991}')
        for invalid in (1.0, 9_007_199_254_740_992, -9_007_199_254_740_992, "\ud800"):
            with self.subTest(invalid=type(invalid).__name__):
                with self.assertRaises(ValueError):
                    canonical_json_bytes({"nested": [invalid]})
        with self.assertRaisesRegex(ValueError, "canonical_unicode_invalid"):
            canonical_json_bytes({"\udfff": "unpaired_key"})
        with self.assertRaisesRegex(ValueError, "canonical_mapping_key_invalid"):
            canonical_json_bytes({1: "ambiguous_stringification"})
        self.assertEqual(canonical_json_bytes({"length": Decimal("1.2300")}), b'{"length":"1.2300"}')

    def test_safe_integer_boundaries_and_supplementary_keys_round_trip(self):
        attributes = {"\ue000": {"minimum": -9_007_199_254_740_991},
                      "\U00010000": [9_007_199_254_740_991, "1.25", True, None]}
        symbol = replace(self.project.symbols[0], attributes=observed(attributes))
        ir = build_ir(replace(self.project, symbols=(symbol,)), self.ir.adapter)
        self.assertFalse([row for row in validate_ir(ir) if row.level == DiagnosticLevel.ERROR])
        decoded = decode_ir(json.dumps(to_dict(ir), ensure_ascii=True))
        self.assertEqual(decoded, ir)

    def test_semantic_validation_rejects_noncanonical_json_numbers(self):
        symbol = self.project.symbols[0]
        for invalid, code in ((1.0, "canonical_float_unsupported"),
                              (9_007_199_254_740_992, "canonical_integer_unsafe")):
            with self.subTest(code=code):
                changed_symbol = replace(symbol, attributes=observed({"opaque": {"value": invalid}}))
                changed_project = replace(self.project, symbols=(changed_symbol,))
                diagnostics = validate_ir(replace(self.ir, project=changed_project))
                self.assertIn(code, [row.code for row in diagnostics])

    def test_decoder_rejects_noncanonical_json_values_before_digest_check(self):
        for invalid, code in ((1.0, "canonical_float_unsupported"),
                              (9_007_199_254_740_992, "canonical_integer_unsafe"),
                              ("\ud800", "canonical_unicode_invalid")):
            with self.subTest(code=code):
                document = to_dict(self.ir)
                document["project"]["symbols"][0]["attributes"]["value"] = {"opaque": {"value": invalid}}
                serialized = json.dumps(document, ensure_ascii=True)
                with self.assertRaisesRegex(ValueError, code):
                    decode_ir(serialized)

    def test_duplicate_pad_numbers_and_many_to_many_binding_are_preserved(self):
        board = self.project.boards[0]
        self.assertEqual([pad.pad_number.value for pad in board.components[0].pads], ["1", "1"])
        self.assertEqual([row.physical_pad_id for row in board.bindings], ["PAD-A", "PAD-B"])
        self.assertNotIn("duplicate_physical_pad_number", [item.code for item in validate_ir(self.ir)])

    def test_logical_pin_can_bind_to_differently_numbered_physical_pad(self):
        board = self.project.boards[0]
        component = board.components[0]
        pads = (replace(component.pads[0], pad_number=observed("A1")), component.pads[1])
        changed_component = replace(component, pads=pads)
        changed_project = replace(self.project, boards=(replace(board, components=(changed_component,)),))
        errors = [row for row in self._diagnostics_for(changed_project) if row.level == DiagnosticLevel.ERROR]
        self.assertEqual(errors, [])

    def test_binding_without_evidence_or_verified_method_is_rejected(self):
        board = self.project.boards[0]
        unverified = replace(board.bindings[0], method=unknown("binding_not_proven"), evidence_refs=())
        changed = replace(board, bindings=(unverified, board.bindings[1]))
        codes = [row.code for row in self._diagnostics_for(replace(self.project, boards=(changed,)))]
        self.assertIn("binding_evidence_missing", codes)
        self.assertIn("binding_method_unverified", codes)

    def test_known_pad_shape_dimensions_are_finite_positive_and_unit_bound(self):
        board = self.project.boards[0]
        component = board.components[0]
        self.assertEqual([row for row in self._diagnostics_for(self.project) if row.level == DiagnosticLevel.ERROR], [])
        invalid_width = replace(component.pads[0].shape, width=observed(quantity("-1")))
        invalid_pad = replace(component.pads[0], shape=invalid_width)
        changed_component = replace(component, pads=(invalid_pad, component.pads[1]))
        project = replace(self.project, boards=(replace(board, components=(changed_component,)),))
        self.assertIn("quantity_range_invalid", [row.code for row in self._diagnostics_for(project)])

        footprint = self.project.footprints[0]
        invalid_footprint_shape = replace(footprint.pads[0].shape, width=observed(quantity("0")))
        invalid_footprint_pad = replace(footprint.pads[0], shape=invalid_footprint_shape)
        project = replace(self.project, footprints=(replace(footprint, pads=(invalid_footprint_pad,)),))
        self.assertIn("quantity_range_invalid", [row.code for row in self._diagnostics_for(project)])

        mismatched_unit_shape = replace(component.pads[0].shape,
                                        width=observed(Quantity(Decimal("1"), LengthUnit.MIL)))
        mismatched_unit_pad = replace(component.pads[0], shape=mismatched_unit_shape)
        changed_component = replace(component, pads=(mismatched_unit_pad, component.pads[1]))
        project = replace(self.project, boards=(replace(board, components=(changed_component,)),))
        self.assertIn("pad_shape_unit_mismatch", [row.code for row in self._diagnostics_for(project)])

    def test_geometry_requires_shape_facts_and_valid_center_frame_and_dimensions(self):
        board = self.project.boards[0]
        outline = board.primitives[0]
        cases = (
            Geometry(ShapeKind.CIRCLE, "BOARD-FRAME"),
            Geometry(ShapeKind.CIRCLE, "BOARD-FRAME", center=observed(Point2D(quantity("0"), quantity("0"), "MISSING-FRAME")),
                     radius=observed(quantity("-1"))),
        )
        primitive = replace(outline, geometry=observed(cases[0]))
        project = replace(self.project, boards=(replace(board, primitives=(primitive,)),))
        codes = [row.code for row in self._diagnostics_for(project)]
        self.assertGreaterEqual(codes.count("geometry_fact_missing"), 2, codes)

        primitive = replace(outline, geometry=observed(cases[1]))
        project = replace(self.project, boards=(replace(board, primitives=(primitive,)),))
        codes = [row.code for row in self._diagnostics_for(project)]
        for code in ("geometry_center_frame_mismatch", "coordinate_frame_missing", "quantity_range_invalid"):
            self.assertIn(code, codes)

    def test_known_geometry_shape_contracts_and_units(self):
        board = self.project.boards[0]
        outline = board.primitives[0]
        center = observed(Point2D(quantity("5"), quantity("5"), "BOARD-FRAME"))
        radius = observed(quantity("2"))
        valid_circle = Geometry(ShapeKind.CIRCLE, "BOARD-FRAME", center=center, radius=radius)
        project = replace(self.project, boards=(replace(board, primitives=(replace(outline, geometry=observed(valid_circle)),)),))
        errors = [row for row in self._diagnostics_for(project) if row.level == DiagnosticLevel.ERROR]
        self.assertEqual(errors, [])

        wrong_unit_center = observed(Point2D(Quantity(Decimal("5"), LengthUnit.MIL), quantity("5"), "BOARD-FRAME"))
        invalid_circle = replace(valid_circle, center=wrong_unit_center)
        project = replace(self.project, boards=(replace(board, primitives=(replace(outline, geometry=observed(invalid_circle)),)),))
        self.assertIn("coordinate_unit_mismatch", [row.code for row in self._diagnostics_for(project)])

        valid_rectangle = Geometry(ShapeKind.RECTANGLE, "BOARD-FRAME", center=center,
                                   width=observed(quantity("4")), height=observed(quantity("3")))
        project = replace(self.project, boards=(replace(board, primitives=(replace(outline, geometry=observed(valid_rectangle)),)),))
        self.assertEqual([row for row in self._diagnostics_for(project) if row.level == DiagnosticLevel.ERROR], [])

        cases = (
            (Geometry(ShapeKind.RECTANGLE, "BOARD-FRAME", width=observed(quantity("2")),
                      height=observed(quantity("2"))), "geometry_fact_missing"),
            (Geometry(ShapeKind.OVAL, "BOARD-FRAME", center=center, width=observed(Quantity(Decimal("1"), LengthUnit.MIL)),
                      height=observed(quantity("2"))), "geometry_dimension_unit_mismatch"),
            (Geometry(ShapeKind.SEGMENT, "BOARD-FRAME",
                      (Point2D(quantity("0"), quantity("0"), "BOARD-FRAME"),
                       Point2D(quantity("1"), quantity("0"), "BOARD-FRAME"))), "geometry_fact_missing"),
            (Geometry(ShapeKind.ARC, "BOARD-FRAME",
                      (Point2D(quantity("1"), quantity("0"), "BOARD-FRAME"),
                       Point2D(quantity("0"), quantity("1"), "BOARD-FRAME")),
                      center=observed(Point2D(quantity("0"), quantity("0"), "MISSING-FRAME")),
                      radius=observed(quantity("1"))), "coordinate_frame_missing"),
            (Geometry(ShapeKind.VIA, "BOARD-FRAME", center=center,
                      radius=observed(quantity("0"))), "quantity_range_invalid"),
        )
        for geometry, expected_code in cases:
            with self.subTest(kind=geometry.kind):
                project = replace(self.project, boards=(replace(board, primitives=(replace(outline, geometry=observed(geometry)),)),))
                self.assertIn(expected_code, [row.code for row in self._diagnostics_for(project)])

    def test_collinear_or_self_intersecting_polygon_is_rejected(self):
        board = self.project.boards[0]
        outline = board.primitives[0]
        closed_two_vertex_ring = Geometry(ShapeKind.POLYGON, "BOARD-FRAME", (
            Point2D(quantity("0"), quantity("0"), "BOARD-FRAME"),
            Point2D(quantity("1"), quantity("0"), "BOARD-FRAME"),
            Point2D(quantity("0"), quantity("0"), "BOARD-FRAME"),
        ), holes=observed(()))
        project = replace(self.project, boards=(replace(board, primitives=(replace(outline, geometry=observed(closed_two_vertex_ring)),)),))
        self.assertIn("polygon_degenerate", [row.code for row in self._diagnostics_for(project)])

        collinear = Geometry(ShapeKind.POLYGON, "BOARD-FRAME", (
            Point2D(quantity("0"), quantity("0"), "BOARD-FRAME"),
            Point2D(quantity("1"), quantity("1"), "BOARD-FRAME"),
            Point2D(quantity("2"), quantity("2"), "BOARD-FRAME"),
        ), holes=observed(()))
        project = replace(self.project, boards=(replace(board, primitives=(replace(outline, geometry=observed(collinear)),)),))
        self.assertIn("polygon_degenerate", [row.code for row in self._diagnostics_for(project)])

        crossed = Geometry(ShapeKind.POLYGON, "BOARD-FRAME", (
            Point2D(quantity("0"), quantity("0"), "BOARD-FRAME"),
            Point2D(quantity("2"), quantity("2"), "BOARD-FRAME"),
            Point2D(quantity("0"), quantity("2"), "BOARD-FRAME"),
            Point2D(quantity("2"), quantity("0"), "BOARD-FRAME"),
        ), holes=observed(()))
        project = replace(self.project, boards=(replace(board, primitives=(replace(outline, geometry=observed(crossed)),)),))
        self.assertIn("polygon_self_intersection", [row.code for row in self._diagnostics_for(project)])

    def test_polygon_hole_fact_preserves_empty_known_nonempty_and_unknown_states(self):
        board = self.project.boards[0]
        outline = board.primitives[0]
        square = (
            Point2D(quantity("0"), quantity("0"), "BOARD-FRAME"),
            Point2D(quantity("20"), quantity("0"), "BOARD-FRAME"),
            Point2D(quantity("20"), quantity("10"), "BOARD-FRAME"),
            Point2D(quantity("0"), quantity("10"), "BOARD-FRAME"),
        )
        source = replace(outline.geometry.value, points=square)
        known_project = replace(self.project, boards=(replace(board, primitives=(replace(
            outline, geometry=observed(replace(source, holes=observed(())))),)),))
        self.assertNotIn("polygon_holes_unknown", {row.code for row in self._diagnostics_for(known_project)})
        self.assertEqual(ir_geometry_to_polygon(replace(source, holes=observed(())), board.board_id).holes, ())

        hole = (
            Point2D(quantity("5"), quantity("2"), "BOARD-FRAME"),
            Point2D(quantity("8"), quantity("2"), "BOARD-FRAME"),
            Point2D(quantity("8"), quantity("5"), "BOARD-FRAME"),
            Point2D(quantity("5"), quantity("5"), "BOARD-FRAME"),
        )
        with_hole = replace(source, holes=observed((hole,)))
        primitive = replace(outline, geometry=observed(with_hole))
        project = replace(self.project, boards=(replace(board, primitives=(primitive,)),))
        self.assertNotIn("polygon_holes_unknown", {row.code for row in self._diagnostics_for(project)})
        converted = ir_geometry_to_polygon(with_hole, board.board_id)
        self.assertIsInstance(converted, Polygon)
        self.assertEqual(len(converted.holes), 1)
        self.assertEqual(converted.holes[0][0].board_id, board.board_id)
        decoded = decode_ir(canonical_json_bytes(build_ir(project, self.ir.adapter)))
        self.assertEqual(decoded.project.boards[0].primitives[0].geometry.value.holes, observed((hole,)))

        unknown_geometry = replace(source, holes=unknown("holes_not_read"))
        unknown_primitive = replace(outline, geometry=observed(unknown_geometry))
        unknown_project = replace(self.project, boards=(replace(board, primitives=(unknown_primitive,)),))
        self.assertIn("polygon_holes_unknown", {row.code for row in self._diagnostics_for(unknown_project)})
        with self.assertRaisesRegex(GeometryError, "polygon_holes_unknown"):
            ir_geometry_to_polygon(unknown_geometry, board.board_id)

        outside_hole = (
            Point2D(quantity("22"), quantity("2"), "BOARD-FRAME"),
            Point2D(quantity("25"), quantity("2"), "BOARD-FRAME"),
            Point2D(quantity("25"), quantity("5"), "BOARD-FRAME"),
            Point2D(quantity("22"), quantity("5"), "BOARD-FRAME"),
        )
        invalid_geometry = replace(source, holes=observed((outside_hole,)))
        invalid_primitive = replace(outline, geometry=observed(invalid_geometry))
        invalid_project = replace(self.project, boards=(replace(board, primitives=(invalid_primitive,)),))
        self.assertIn("polygon_hole_topology_invalid", {row.code for row in self._diagnostics_for(invalid_project)})
        with self.assertRaisesRegex(GeometryError, "polygon_hole_invalid"):
            ir_geometry_to_polygon(invalid_geometry, board.board_id)

    def test_unknown_value_must_not_be_smuggled_in(self):
        board = self.project.boards[0]
        bad_component = Component(
            **{**board.components[0].__dict__, "locked": Fact(EvidenceStatus.UNKNOWN, False, (), ("not_read",))}
        )
        bad_project = Project(
            **{**self.project.__dict__, "boards": (Board(**{**board.__dict__, "components": (bad_component,)}),)}
        )
        bad_ir = build_ir(bad_project, self.ir.adapter)
        self.assertIn("unknown_fact_has_value", [row.code for row in validate_ir(bad_ir)])

    def test_incomplete_collection_must_explain_omissions(self):
        board = self.project.boards[0]
        coverage = dict(board.coverage)
        coverage["layers"] = Coverage(CoverageStatus.PARTIAL, 3, 1, None)
        bad_project = Project(**{**self.project.__dict__, "boards": (Board(**{**board.__dict__, "coverage": coverage}),)})
        bad_ir = build_ir(bad_project, self.ir.adapter)
        codes = [row.code for row in validate_ir(bad_ir)]
        self.assertIn("coverage_reason_missing", codes)

    def test_every_collection_coverage_count_is_bound_to_its_actual_items(self):
        board = self.project.boards[0]
        component = board.components[0]
        schematic = self.project.schematics[0]
        page = schematic.pages[0]
        schematic_component = page.components[0]
        cases = []

        def wrong_coverage(row, key):
            return replace(row, coverage={**row.coverage, key: complete(0)})

        for key in self.project.coverage:
            cases.append((f"project.{key}", wrong_coverage(self.project, key)))
        for key in board.coverage:
            cases.append((f"board.{key}", replace(self.project, boards=(wrong_coverage(board, key),))))
        for key in component.coverage:
            changed_board = replace(board, components=(wrong_coverage(component, key),))
            cases.append((f"component.{key}", replace(self.project, boards=(changed_board,))))
        cases.append(("schematic.pages", replace(self.project, schematics=(wrong_coverage(schematic, "pages"),))))
        changed_schematic = replace(schematic, pages=(wrong_coverage(page, "components"),))
        cases.append(("page.components", replace(self.project, schematics=(changed_schematic,))))
        changed_page = replace(page, components=(wrong_coverage(schematic_component, "pins"),))
        cases.append(("schematic_component.pins",
                      replace(self.project, schematics=(replace(schematic, pages=(changed_page,)),))))
        for field, key in (("symbols", "pins"), ("devices", "footprints"), ("footprints", "pads")):
            cases.append((f"{field}.{key}", replace(self.project, **{field: (wrong_coverage(getattr(self.project, field)[0], key),)})))
        net = replace(board.nets[0], member_coverage=complete(0))
        cases.append(("net.members", replace(self.project, boards=(replace(board, nets=(net,)),))))

        for path, project in cases:
            with self.subTest(collection=path):
                errors = [row for row in self._diagnostics_for(project) if row.level == DiagnosticLevel.ERROR]
                self.assertIn("coverage_observed_count_mismatch", [row.code for row in errors])

    def test_partial_coverage_count_cannot_disagree_with_or_hide_observed_items(self):
        board = self.project.boards[0]
        for observed_count in (0, None):
            with self.subTest(observed=observed_count):
                changed = replace(board, coverage={**board.coverage,
                                  "frames": Coverage(CoverageStatus.PARTIAL, 3, observed_count, "capture_incomplete")})
                diagnostics = self._diagnostics_for(replace(self.project, boards=(changed,)))
                self.assertIn("coverage_observed_count_mismatch", [row.code for row in diagnostics])

    def test_unknown_empty_collection_can_retain_unknown_total_count(self):
        board = self.project.boards[0]
        changed = replace(board, bindings=(), coverage={**board.coverage,
                          "bindings": Coverage(CoverageStatus.UNKNOWN, None, None, "api_unavailable")})
        errors = [row for row in self._diagnostics_for(replace(self.project, boards=(changed,)))
                  if row.level == DiagnosticLevel.ERROR]
        self.assertEqual(errors, [])

    def test_not_applicable_coverage_cannot_contain_actual_items(self):
        board = self.project.boards[0]
        changed = replace(board, coverage={**board.coverage,
                          "frames": Coverage(CoverageStatus.NOT_APPLICABLE)})
        diagnostics = self._diagnostics_for(replace(self.project, boards=(changed,)))
        self.assertIn("not_applicable_coverage_nonempty", [row.code for row in diagnostics])

    def test_not_applicable_empty_collection_can_omit_observed_count(self):
        board = self.project.boards[0]
        changed = replace(board, bindings=(), coverage={**board.coverage,
                          "bindings": Coverage(CoverageStatus.NOT_APPLICABLE)})
        errors = [row for row in self._diagnostics_for(replace(self.project, boards=(changed,)))
                  if row.level == DiagnosticLevel.ERROR]
        self.assertEqual(errors, [])

    def test_matching_known_unconnected_binding_facts_are_valid(self):
        board = self.project.boards[0]
        component = board.components[0]
        schematic = self.project.schematics[0]
        page = schematic.pages[0]
        schematic_component = page.components[0]
        changed_schematic_component = replace(schematic_component,
            pins=(replace(schematic_component.pins[0], net_id=observed(NetReference(None))), schematic_component.pins[1]))
        changed_component = replace(component,
            pins=(replace(component.pins[0], net_id=observed(NetReference(None))), component.pins[1]),
            pads=tuple(replace(pad, net_id=observed(NetReference(None))) for pad in component.pads))
        changed_board = replace(board, components=(changed_component,),
                                nets=(replace(board.nets[0], members=(), member_coverage=complete(0)),))
        changed_schematic = replace(schematic, pages=(replace(page, components=(changed_schematic_component,)),))
        project = replace(self.project, boards=(changed_board,), schematics=(changed_schematic,))
        self.assertEqual([row for row in self._diagnostics_for(project) if row.level == DiagnosticLevel.ERROR], [])

    def test_device_footprints_unknown_is_not_a_known_empty_collection(self):
        device = self.project.devices[0]
        unavailable = replace(device, footprints=unknown(), coverage={"footprints": complete(0)})
        diagnostics = self._diagnostics_for(replace(self.project, devices=(unavailable,)))
        self.assertIn("coverage_collection_unavailable", [row.code for row in diagnostics])
        honest = replace(unavailable, coverage={"footprints": Coverage(CoverageStatus.UNKNOWN, None, None, "api_unavailable")})
        errors = [row for row in self._diagnostics_for(replace(self.project, devices=(honest,)))
                  if row.level == DiagnosticLevel.ERROR]
        self.assertEqual(errors, [])

    def test_missing_frame_transform_is_warning_not_guessed(self):
        board = self.project.boards[0]
        frames = list(board.frames)
        frames[1] = CoordinateFrame("FP-FRAME", FrameKind.FOOTPRINT_LOCAL, LengthUnit.MM, observed(Handedness.RIGHT), "BOARD-FRAME", None, (E,))
        bad_project = Project(**{**self.project.__dict__, "boards": (Board(**{**board.__dict__, "frames": tuple(frames)}),)})
        bad_ir = build_ir(bad_project, self.ir.adapter)
        diagnostics = validate_ir(bad_ir)
        self.assertIn("frame_transform_missing", [row.code for row in diagnostics])
        self.assertFalse(any(row.level == DiagnosticLevel.ERROR and row.code == "frame_transform_missing" for row in diagnostics))

    def test_frame_cycle_is_rejected(self):
        board = self.project.boards[0]
        first = CoordinateFrame("BOARD-FRAME", FrameKind.BOARD, LengthUnit.MM, observed(Handedness.RIGHT), "FP-FRAME",
                                observed(AffineTransform2D((Decimal("1"), Decimal("0"), Decimal("0"), Decimal("1")), quantity("0"), quantity("0"))), (E,))
        frames = (first, board.frames[1])
        bad_project = Project(**{**self.project.__dict__, "boards": (Board(**{**board.__dict__, "frames": frames}),)})
        bad_ir = build_ir(bad_project, self.ir.adapter)
        self.assertIn("coordinate_frame_cycle", [row.code for row in validate_ir(bad_ir)])

    def test_explicit_nc_cannot_also_claim_connected_net(self):
        board = self.project.boards[0]
        component = board.components[0]
        nc_pin = Pin("PIN-2", observed("2"), unknown(), observed(NetReference("NET-1")), observed(True), (E,))
        changed = Component(**{**component.__dict__, "pins": (component.pins[0], nc_pin)})
        bad_board = Board(**{**board.__dict__, "components": (changed,)})
        bad_project = Project(**{**self.project.__dict__, "boards": (bad_board,)})
        bad_ir = build_ir(bad_project, self.ir.adapter)
        codes = [row.code for row in validate_ir(bad_ir)]
        self.assertIn("no_connect_net_conflict", codes)

    def test_binding_must_resolve_both_pins_and_all_known_nets_must_agree(self):
        board = self.project.boards[0]
        changed_binding = PinPadBinding("BIND-1", "SCH-DOC-1", "SC-1", "SPIN-1", "BC-1", "MISSING-PIN", "PAD-A", observed("native_exact"), (E,))
        bad_board = Board(**{**board.__dict__, "bindings": (changed_binding, board.bindings[1])})
        bad_ir = build_ir(Project(**{**self.project.__dict__, "boards": (bad_board,)}), self.ir.adapter)
        self.assertIn("binding_board_pin_missing", [row.code for row in validate_ir(bad_ir)])

    def test_binding_known_unconnected_conflicts_with_connected_net(self):
        board = self.project.boards[0]
        component = board.components[0]
        schematic = self.project.schematics[0]
        page = schematic.pages[0]
        schematic_component = page.components[0]
        for terminal in ("schematic_pin", "board_pin", "physical_pad"):
            with self.subTest(terminal=terminal):
                if terminal == "schematic_pin":
                    changed_pin = replace(schematic_component.pins[0], net_id=observed(NetReference(None)))
                    changed_component = replace(schematic_component, pins=(changed_pin, schematic_component.pins[1]))
                    changed_page = replace(page, components=(changed_component,))
                    project = replace(self.project, schematics=(replace(schematic, pages=(changed_page,)),))
                elif terminal == "board_pin":
                    changed_pin = replace(component.pins[0], net_id=observed(NetReference(None)))
                    changed_component = replace(component, pins=(changed_pin, component.pins[1]))
                    project = replace(self.project, boards=(replace(board, components=(changed_component,)),))
                else:
                    changed_pad = replace(component.pads[0], net_id=observed(NetReference(None)))
                    changed_component = replace(component, pads=(changed_pad, component.pads[1]))
                    project = replace(self.project, boards=(replace(board, components=(changed_component,)),))
                self.assertIn("binding_net_mismatch", [row.code for row in self._diagnostics_for(project)])

    def test_binding_unknown_net_does_not_claim_unconnected(self):
        schematic = self.project.schematics[0]
        page = schematic.pages[0]
        component = page.components[0]
        changed = replace(component, pins=(replace(component.pins[0], net_id=unknown()), component.pins[1]))
        project = replace(self.project, schematics=(replace(schematic, pages=(replace(page, components=(changed,)),)),))
        self.assertEqual([row for row in self._diagnostics_for(project) if row.level == DiagnosticLevel.ERROR], [])

    def test_binding_explicit_nc_cannot_connect_through_another_bound_terminal(self):
        board = self.project.boards[0]
        schematic = self.project.schematics[0]
        page = schematic.pages[0]
        component = page.components[0]
        changed_pin = replace(component.pins[0], net_id=unknown(), explicit_no_connect=observed(True))
        changed_component = replace(component, pins=(changed_pin, component.pins[1]))
        marker = ExplicitNoConnect("NC-SIGNAL", "SCH-DOC-1", "SC-1", "SPIN-1", (E,))
        changed_board = replace(board, no_connects=(*board.no_connects, marker),
                                coverage={**board.coverage, "no_connects": complete(2)})
        project = replace(self.project, boards=(changed_board,),
                          schematics=(replace(schematic, pages=(replace(page, components=(changed_component,)),)),))
        self.assertIn("no_connect_net_conflict", [row.code for row in self._diagnostics_for(project)])

    def test_schematic_component_ids_are_unique_across_pages_in_one_document(self):
        schematic = self.project.schematics[0]
        page = schematic.pages[0]
        duplicate = replace(page.components[0], identity=ident("SCH_COMPONENT", "SC-NATIVE-2"))
        second_page = replace(page, page_id="PAGE-2", identity=ident("SCH_PAGE", "PAGE-NATIVE-2"), components=(duplicate,))
        changed = replace(schematic, pages=(*schematic.pages, second_page), coverage={"pages": complete(2)})
        diagnostics = self._diagnostics_for(replace(self.project, schematics=(changed,)))
        self.assertIn("duplicate_schematic_component_id", [row.code for row in diagnostics])

    def test_binding_and_nc_lookups_are_scoped_by_schematic_document(self):
        first_component = self.project.schematics[0].pages[0].components[0]
        second_component = replace(first_component, identity=ident("SCH_COMPONENT", "SC-NATIVE-2"),
                                   reference=observed("U2"),
                                   pins=(first_component.pins[0],), coverage={"pins": complete(1)})
        project = self._add_schematic_document((second_component,))
        self.assertEqual([row for row in self._diagnostics_for(project) if row.level == DiagnosticLevel.ERROR], [])

    def test_binding_cannot_resolve_component_from_a_different_document(self):
        project = self._add_schematic_document()
        board = project.boards[0]
        binding = replace(board.bindings[0], schematic_document_id="SCH-DOC-2")
        changed = replace(board, bindings=(binding, board.bindings[1]))
        diagnostics = self._diagnostics_for(replace(project, boards=(changed,)))
        self.assertIn("binding_pin_missing", [row.code for row in diagnostics])

    def test_nc_marker_cannot_resolve_or_satisfy_a_pin_in_a_different_document(self):
        project = self._add_schematic_document()
        board = project.boards[0]
        marker = replace(board.no_connects[0], schematic_document_id="SCH-DOC-2")
        changed = replace(board, no_connects=(marker,))
        diagnostics = self._diagnostics_for(replace(project, boards=(changed,)))
        self.assertIn("no_connect_pin_missing", [row.code for row in diagnostics])
        self.assertIn("explicit_nc_marker_missing", [row.code for row in diagnostics])

    def test_binding_must_match_pcb_component_schematic_identity(self):
        board = self.project.boards[0]
        schematic = self.project.schematics[0]
        page = schematic.pages[0]
        other = replace(page.components[0], component_id="SC-2", identity=ident("SCH_COMPONENT", "SC-NATIVE-2"))
        changed_page = replace(page, components=(*page.components, other), coverage={"components": complete(2)})
        binding = replace(board.bindings[0], schematic_component_id="SC-2")
        marker = ExplicitNoConnect("NC-2", "SCH-DOC-1", "SC-2", "SPIN-2", (E,))
        changed_board = replace(board, bindings=(binding, board.bindings[1]), no_connects=(*board.no_connects, marker),
                                coverage={**board.coverage, "no_connects": complete(2)})
        project = replace(self.project, boards=(changed_board,), schematics=(replace(schematic, pages=(changed_page,)),))
        self.assertIn("binding_component_identity_mismatch", [row.code for row in self._diagnostics_for(project)])

    def test_duplicate_nc_targets_and_duplicate_nc_ids_are_rejected(self):
        board = self.project.boards[0]
        for marker_id, expected_code in (("NC-2", "duplicate_no_connect_marker"), ("NC-1", "duplicate_no_connect_id")):
            with self.subTest(marker_id=marker_id):
                duplicate = replace(board.no_connects[0], no_connect_id=marker_id)
                changed = replace(board, no_connects=(*board.no_connects, duplicate),
                                  coverage={**board.coverage, "no_connects": complete(2)})
                self.assertIn(expected_code, [row.code for row in self._diagnostics_for(replace(self.project, boards=(changed,)))])

    def test_duplicate_binding_edges_with_distinct_ids_are_rejected(self):
        board = self.project.boards[0]
        duplicate = replace(board.bindings[0], binding_id="BIND-3")
        changed = replace(board, bindings=(*board.bindings, duplicate), coverage={**board.coverage, "bindings": complete(3)})
        diagnostics = self._diagnostics_for(replace(self.project, boards=(changed,)))
        self.assertIn("duplicate_binding_edge", [row.code for row in diagnostics])

    def test_symbol_pin_ids_must_be_unique(self):
        symbol = self.project.symbols[0]
        changed = replace(symbol, pins=(*symbol.pins, symbol.pins[0]), coverage={"pins": complete(2)})
        self.assertIn("duplicate_symbol_pin_id", [row.code for row in self._diagnostics_for(replace(self.project, symbols=(changed,)))])

    def test_observed_unconnected_is_distinct_from_unknown(self):
        board = self.project.boards[0]
        component = board.components[0]
        pin = Pin("PIN-2", observed("2"), unknown(), observed(NetReference(None)), observed(False), (E,))
        changed = Component(**{**component.__dict__, "pins": (component.pins[0], pin)})
        valid = build_ir(Project(**{**self.project.__dict__, "boards": (Board(**{**board.__dict__, "components": (changed,)}),)}), self.ir.adapter)
        self.assertNotIn("pin_net_missing", [row.code for row in validate_ir(valid)])

    def _project_with_unassigned_pad(self, pad_id="PAD-U"):
        board = self.project.boards[0]
        source_pad = board.components[0].pads[0]
        pad = replace(source_pad, pad_id=pad_id)
        unassigned = UnassignedPad(
            pad,
            unknown("parent_component_not_observed"),
            unknown("component_owner_unresolved"),
        )
        changed_board = replace(
            board,
            coverage={**board.coverage, "pads": complete(3)},
            unassigned_pads=(unassigned,),
        )
        return replace(self.project, boards=(changed_board,))

    def test_unassigned_board_pad_facts_round_trip_and_count_toward_board_coverage(self):
        project = self._project_with_unassigned_pad()
        ir = build_ir(project, self.ir.adapter)
        diagnostics = validate_ir(ir)
        self.assertFalse([row for row in diagnostics if row.level == DiagnosticLevel.ERROR])
        board = ir.project.boards[0]
        self.assertEqual(board.coverage["pads"], complete(3))
        self.assertEqual(board.unassigned_pads[0].pad.pad_id, "PAD-U")
        self.assertEqual(board.unassigned_pads[0].reported_parent_component_primitive_id.limitation_codes,
                         ("parent_component_not_observed",))
        decoded = decode_ir(canonical_json_bytes(to_dict(ir)))
        self.assertEqual(decoded.project.boards[0].unassigned_pads, board.unassigned_pads)
        self.assertIn("UnassignedPad", load_schema()["$defs"])
        self.assertIn("unassigned_pads", load_schema()["$defs"]["Board"]["properties"])

    def test_unassigned_pad_cannot_satisfy_component_scoped_net_or_binding_edges(self):
        project = self._project_with_unassigned_pad()
        board = project.boards[0]
        net = replace(
            board.nets[0],
            members=(*board.nets[0].members, NetMember(NetMemberKind.PHYSICAL_PAD, "BC-1", "PAD-U", (E,))),
            member_coverage=complete(4),
        )
        binding = PinPadBinding("BIND-U", "SCH-DOC-1", "SC-1", "SPIN-1", "BC-1", "PIN-1", "PAD-U",
                                observed("native_exact"), (E,))
        changed_board = replace(
            board,
            nets=(net,),
            bindings=(*board.bindings, binding),
            coverage={**board.coverage, "bindings": complete(3)},
        )
        diagnostics = self._diagnostics_for(replace(project, boards=(changed_board,)))
        codes = [row.code for row in diagnostics]
        self.assertIn("net_member_unassigned_pad", codes)
        self.assertIn("binding_unassigned_pad", codes)

    def test_unassigned_pad_cannot_claim_resolved_component_ownership(self):
        project = self._project_with_unassigned_pad()
        board = project.boards[0]
        unassigned = replace(board.unassigned_pads[0], owner_resolution=observed("component-1"))
        changed_board = replace(board, unassigned_pads=(unassigned,))

        codes = [row.code for row in self._diagnostics_for(replace(project, boards=(changed_board,)))]

        self.assertIn("unassigned_pad_owner_resolution_invalid", codes)

    def test_board_pad_ids_are_unique_across_attached_and_unassigned_records(self):
        project = self._project_with_unassigned_pad("PAD-A")
        diagnostics = self._diagnostics_for(project)
        self.assertIn("duplicate_board_physical_pad_id", [row.code for row in diagnostics])

    def test_legacy_v1_payload_without_unassigned_pads_keeps_digest(self):
        document = to_dict(self.ir)
        board_data = document["project"]["boards"][0]
        self.assertNotIn("unassigned_pads", board_data)
        original_digest = document["payload_sha256"]

        decoded = decode_ir(json.dumps(document, separators=(",", ":")))

        self.assertIsNone(decoded.project.boards[0].unassigned_pads)
        self.assertEqual(decoded.payload_sha256, original_digest)
        self.assertEqual(to_dict(decoded)["payload_sha256"], original_digest)

    def test_strict_decoder_rejects_unknown_fields_and_digest_mismatch(self):
        document = to_dict(self.ir)
        document["unexpected"] = True
        with self.assertRaisesRegex(ValueError, "unknown field"):
            decode_ir(json.dumps(document))
        document = to_dict(self.ir)
        document["payload_sha256"] = "0" * 64
        with self.assertRaisesRegex(ValueError, "payload_hash_mismatch"):
            decode_ir(json.dumps(document))

    def test_strict_decoder_rejects_duplicate_json_object_keys(self):
        serialized = json.dumps(to_dict(self.ir), separators=(",", ":"))
        candidates = (
            serialized.replace('"schema_version":"1"', '"schema_version":"999","schema_version":"1"', 1),
            serialized.replace('"native_id":"PROJECT-NATIVE-1"',
                               '"native_id":"wrong","native_id":"PROJECT-NATIVE-1"', 1),
        )
        self.assertTrue(all(candidate != serialized for candidate in candidates))
        for duplicated in candidates:
            with self.subTest(nested=duplicated != candidates[0]), self.assertRaisesRegex(ValueError, "not valid JSON"):
                decode_ir(duplicated)

    def test_bundled_schema_has_local_refs_and_strict_object_contracts(self):
        schema = load_schema()
        self.assertTrue(schema_path().is_file())
        self.assertEqual(schema["$schema"], "https://json-schema.org/draft/2020-12/schema")
        self.assertIn("PcbProjectIRV1", schema["$defs"])
        self.assertIn("additionalProperties", schema["$defs"]["PcbProjectIRV1"])
        self.assertIn("SymbolDefinition", schema["$defs"])
        self.assertIn("DeviceDefinition", schema["$defs"])
        self.assertIn("FootprintDefinition", schema["$defs"])
        fact_schema = schema["$defs"]["Fact_NetReference"]
        self.assertGreaterEqual(len(fact_schema["allOf"]), 5)
        unresolved = []

        def walk(value):
            if isinstance(value, dict):
                ref = value.get("$ref")
                if ref and ref.startswith("#/$defs/") and ref.removeprefix("#/$defs/") not in schema["$defs"]:
                    unresolved.append(ref)
                for item in value.values():
                    walk(item)
            elif isinstance(value, list):
                for item in value:
                    walk(item)

        walk(schema)
        self.assertEqual(unresolved, [])

    def test_schema_any_values_use_recursive_safe_integer_json_domain(self):
        definitions = load_schema()["$defs"]
        canonical = definitions["CanonicalJsonValue"]
        by_type = {row["type"]: row for row in canonical["anyOf"]}
        self.assertEqual(set(by_type), {"null", "string", "boolean", "integer", "array", "object"})
        self.assertEqual(by_type["integer"]["minimum"], -9_007_199_254_740_991)
        self.assertEqual(by_type["integer"]["maximum"], 9_007_199_254_740_991)
        reference = {"$ref": "#/$defs/CanonicalJsonValue"}
        self.assertEqual(by_type["array"]["items"], reference)
        self.assertEqual(by_type["object"]["additionalProperties"], reference)
        mappings = [definition["properties"]["value"]
                    for name, definition in definitions.items() if name.startswith("Fact_Mapping_")]
        self.assertTrue(mappings)
        for mapping in mappings:
            self.assertEqual(mapping["additionalProperties"], reference)


if __name__ == "__main__":
    unittest.main()
