from __future__ import annotations

import json
import hashlib
from decimal import Decimal
from pathlib import Path
import unittest

from pcb_agent.adapters.kicad.capture_ir import parse_kicad_pcb_to_ir
from pcb_agent.adapters.kicad.pcb_import import parse_kicad_pcb, KicadPcbImportError
from pcb_agent.core.model import EvidenceStatus
from pcb_agent.core.pcb_ir_v1 import DiagnosticLevel, decode_ir, to_dict, validate_ir


EXAMPLE = Path(__file__).parents[1] / "examples/kicad-pad-preview.kicad_pcb"


class KicadCaptureIrTests(unittest.TestCase):
    def test_maps_name_only_nets_from_newer_kicad_boards(self):
        source = b'''(kicad_pcb
          (footprint "Demo:R" (layer "F.Cu") (at 0 0)
            (property "Reference" "R1")
            (pad "1" smd rect (at 0 0) (size 1 1) (layers "F.Cu") (net "GND")))
          (segment (start 0 0) (end 1 1) (width 0.2) (layer "F.Cu") (net "GND")))'''
        model = parse_kicad_pcb_to_ir(source)
        board = model.project.boards[0]

        self.assertEqual(len(board.nets), 1)
        self.assertEqual(board.nets[0].net_id, "kicad-net:name:GND")
        self.assertEqual(board.components[0].pads[0].net_id.value.net_id, board.nets[0].net_id)
        self.assertEqual(board.components[0].pads[0].plated.value, False)
        self.assertEqual(board.components[0].pads[0].shape.hole_diameter.limitation_codes,
                         ("native_pad_hole_not_applicable",))
        self.assertEqual(board.components[0].pads[0].shape.opaque_payload.value["native_hole_json"], "null")
        self.assertEqual(board.primitives[0].net_id.value.net_id, board.nets[0].net_id)
        self.assertFalse([item for item in validate_ir(model) if item.level == DiagnosticLevel.ERROR])

    def test_maps_round_through_hole_drill_with_same_pad_evidence(self):
        source = b'''(kicad_pcb
          (net 1 "SIG")
          (footprint "Demo:J" (at 0 0) (layer "F.Cu")
            (property "Reference" "J1")
            (pad "1" thru_hole circle (at 0 0) (size 1.6 1.6)
              (drill 0.8) (layers "*.Cu") (net 1 "SIG"))))'''
        report = parse_kicad_pcb(source)
        self.assertEqual(report["preview"]["pads"][0]["drill"],
                         {"kind": "ROUND", "diameter": "0.8", "unit": "mm"})
        pad = parse_kicad_pcb_to_ir(source).project.boards[0].components[0].pads[0]
        self.assertEqual(pad.shape.hole_diameter.value.value, Decimal("0.8"))
        self.assertEqual(pad.shape.hole_diameter.value.unit.value, "mm")
        self.assertEqual(pad.shape.hole_diameter.evidence_refs[0].field_path.endswith("/drill"), True)
        self.assertEqual(pad.shape.opaque_payload.value["native_hole_unit"], "mm")
        self.assertEqual(pad.raw_hole_offset_x.status, EvidenceStatus.DERIVED)
        self.assertEqual(pad.raw_hole_offset_y.status, EvidenceStatus.DERIVED)
        self.assertEqual(pad.raw_hole_offset_x.value, Decimal(0))
        self.assertEqual(pad.raw_hole_offset_y.value, Decimal(0))
        self.assertEqual(pad.raw_hole_offset_x.evidence_refs[0].native_object_id, pad.pad_id)

    def test_maps_round_non_plated_hole_without_treating_it_as_tht(self):
        source = b'''(kicad_pcb
          (footprint "Demo:Mount" (at 0 0) (layer "F.Cu")
            (property "Reference" "H1")
            (pad "1" np_thru_hole circle (at 0 0) (size 3.0 3.0)
              (drill 2.0) (layers "*.Cu" "*.Mask"))))'''
        pad = parse_kicad_pcb_to_ir(source).project.boards[0].components[0].pads[0]
        self.assertFalse(pad.plated.value)
        self.assertEqual(pad.shape.hole_diameter.value.value, Decimal("2.0"))
        self.assertEqual(pad.shape.hole_diameter.value.unit.value, "mm")
        self.assertEqual(pad.shape.opaque_payload.value["native_hole_unit"], "mm")
        self.assertEqual(pad.raw_hole_offset_x.status, EvidenceStatus.DERIVED)
        self.assertEqual(pad.raw_hole_offset_y.status, EvidenceStatus.DERIVED)
        self.assertEqual(pad.raw_hole_offset_x.value, Decimal(0))
        self.assertEqual(pad.raw_hole_offset_y.value, Decimal(0))

    def test_keeps_non_round_drill_unknown(self):
        source = b'''(kicad_pcb
          (footprint "Demo:J" (at 0 0) (layer "F.Cu")
            (property "Reference" "J1")
            (pad "1" thru_hole circle (at 0 0) (size 1.6 1.6)
              (drill oval 0.8 1.0) (layers "*.Cu"))))'''
        report = parse_kicad_pcb(source)
        self.assertIsNone(report["preview"]["pads"][0]["drill"])
        self.assertEqual(report["preview"]["pads"][0]["drill_reason"],
                         "pad_oval_drill_unsupported")
        pad = parse_kicad_pcb_to_ir(source).project.boards[0].components[0].pads[0]
        self.assertEqual(pad.shape.hole_diameter.status, EvidenceStatus.UNKNOWN)

    def test_smd_drill_field_is_a_conflict_not_a_hole_fact(self):
        source = b'''(kicad_pcb
          (footprint "Demo:R" (at 0 0) (layer "F.Cu")
            (property "Reference" "R1")
            (pad "1" smd rect (at 0 0) (size 1 1)
              (drill 0.4) (layers "F.Cu"))))'''
        report = parse_kicad_pcb(source)
        row = report["preview"]["pads"][0]
        self.assertIsNone(row["drill"])
        self.assertEqual(row["drill_reason"], "smd_pad_drill_conflict")
        pad = parse_kicad_pcb_to_ir(source).project.boards[0].components[0].pads[0]
        self.assertEqual(pad.shape.hole_diameter.limitation_codes,
                         ("native_pad_hole_not_applicable",))

    def test_converts_declared_board_data_and_keeps_unresolved_facts_unknown(self):
        source = EXAMPLE.read_bytes()
        report = parse_kicad_pcb(source)
        ir = parse_kicad_pcb_to_ir(source)

        errors = [item for item in validate_ir(ir) if item.level == DiagnosticLevel.ERROR]
        self.assertEqual(errors, [])
        self.assertEqual(ir.adapter.adapter_id, "kicad-pcb-import")
        board = ir.project.boards[0]
        self.assertEqual(len(board.components), 2)
        self.assertEqual(sum(len(row.pads) for row in board.components), 4)
        self.assertEqual(len(board.nets), 1)
        self.assertEqual(len(board.bindings), 0)
        self.assertEqual(len(board.schematic_document_ids), 0)
        self.assertEqual(len(board.primitives), 7)
        self.assertEqual(board.pcb_document.status, EvidenceStatus.OBSERVED)
        self.assertTrue(all(component.pose.status == EvidenceStatus.UNKNOWN for component in board.components))
        self.assertTrue(all(pad.local_position.status == EvidenceStatus.OBSERVED
                            for component in board.components for pad in component.pads))
        self.assertTrue(all(pad.net_id.status in (EvidenceStatus.OBSERVED, EvidenceStatus.UNKNOWN)
                            for component in board.components for pad in component.pads))
        self.assertTrue(any(pad.net_id.value is not None and pad.net_id.value.net_id is None
                            for component in board.components for pad in component.pads))
        self.assertTrue(all(frame.to_parent.status == EvidenceStatus.UNKNOWN
                            for frame in board.frames if frame.parent_id is not None))
        self.assertEqual(board.pcb_document.value.native_id, f"sha256:{hashlib.sha256(source).hexdigest()}")
        self.assertEqual(decode_ir(json.dumps(to_dict(ir))), ir)

    def test_conversion_rejects_mutable_preview_reports(self):
        report = parse_kicad_pcb(EXAMPLE.read_bytes())
        report["source_sha256"] = "0" * 64
        report["preview"]["pads"][0]["number"] = "FAKE"
        with self.assertRaisesRegex(KicadPcbImportError, "input_type_invalid"):
            parse_kicad_pcb_to_ir(report)

    def test_duplicate_reference_does_not_attach_pad_to_different_footprint(self):
        source = b'''(kicad_pcb
          (footprint "MissingPosition" (property "Reference" "R1")
            (pad "1" smd rect (at 0 0) (size 1 1) (layers "F.Cu")))
          (footprint "Positioned" (at 10 20 0) (layer "F.Cu")
            (property "Reference" "R1")
            (pad "1" smd rect (at 1 2 30) (size 1 1) (layers "F.Cu")))
        )'''
        report = parse_kicad_pcb(source)
        ir = parse_kicad_pcb_to_ir(source)
        board = ir.project.boards[0]

        self.assertEqual(len(report["preview"]["footprints"]), 1)
        self.assertEqual(len(board.components), 1)
        self.assertEqual(len(board.components[0].pads), 1)
        self.assertEqual(len(board.unassigned_pads), 1)
        self.assertNotEqual(board.components[0].pads[0].pad_id, board.unassigned_pads[0].pad.pad_id)
        self.assertFalse([item for item in validate_ir(ir) if item.level == DiagnosticLevel.ERROR])

    def test_evidence_uses_original_form_and_pad_indexes_and_keeps_angle_raw(self):
        source = b'''(kicad_pcb
          (version 20240108)
          (net 1 "SIG")
          (footprint "R" (at 3 4 15) (layer "F.Cu") (property "Reference" "R1")
            (pad "1" smd rect (at 1 2 30) (size 1 2) (layers "F.Cu")))
          (gr_line (start 0 0) (end 10 0) (stroke (width 0.05) (type default))
            (layer "Edge.Cuts"))
        )'''
        report = parse_kicad_pcb(source)
        pad_row = report["preview"]["pads"][0]
        expected_pad_path = (
            f"/kicad_pcb/forms/{pad_row['source_footprint_form_index']}"
            f"/pad[{pad_row['source_pad_index']}]"
        )
        ir = parse_kicad_pcb_to_ir(source)
        pad = ir.project.boards[0].components[0].pads[0]

        self.assertEqual(pad.local_angle_degrees.status, EvidenceStatus.UNKNOWN)
        self.assertEqual(json.loads(pad.native_pose_json.value)["angle"], "30")
        self.assertEqual(pad.local_position.evidence_refs[0].field_path, f"{expected_pad_path}/at")
        self.assertEqual(pad.shape.kind.evidence_refs[0].field_path, f"{expected_pad_path}/shape")
        net = ir.project.boards[0].nets[0]
        net_path = f"/kicad_pcb/forms/{report['preview']['net_inventory'][0]['source_form_index']}"
        self.assertEqual(net.name.evidence_refs[0].field_path, f"{net_path}/name")
        self.assertTrue(all(ref.artifact_sha256 == hashlib.sha256(source).hexdigest()
                            for ref in pad.evidence_refs))
        self.assertTrue(all(ref.field_path.startswith("/kicad_pcb")
                            for ref in ir.project.boards[0].primitives[0].evidence_refs))
        self.assertFalse([item for item in validate_ir(ir) if item.level == DiagnosticLevel.ERROR])

    def test_track_and_via_keep_declared_net_without_claiming_connectivity(self):
        source = b'''(kicad_pcb
          (net 0 "") (net 1 "SIG")
          (segment (start 0 0) (end 2 0) (width 0.2) (layer "F.Cu") (net 1 "SIG"))
          (via (at 2 0) (size 0.6) (drill 0.3) (layers "F.Cu" "B.Cu") (net 1))
          (via (at 3 0) (size 0.6) (drill 0.3) (layers "F.Cu" "B.Cu") (net 0))
        )'''
        ir = parse_kicad_pcb_to_ir(source)
        primitives = ir.project.boards[0].primitives

        self.assertEqual([primitive.net_id.status for primitive in primitives], [
            EvidenceStatus.OBSERVED, EvidenceStatus.OBSERVED, EvidenceStatus.OBSERVED,
        ])
        self.assertEqual([primitive.net_id.value.net_id for primitive in primitives], [
            "kicad-net:1", "kicad-net:1", None,
        ])
        self.assertTrue(all(primitive.net_id.evidence_refs[0].field_path.endswith("/net")
                            for primitive in primitives))
        self.assertFalse([item for item in validate_ir(ir) if item.level == DiagnosticLevel.ERROR])

    def test_primitive_net_conflicts_and_missing_declarations_remain_unknown(self):
        source = b'''(kicad_pcb
          (net 1 "SIG")
          (segment (start 0 0) (end 2 0) (width 0.2) (layer "F.Cu") (net 1 "OTHER"))
          (via (at 2 0) (size 0.6) (drill 0.3) (layers "F.Cu" "B.Cu") (net 8))
          (via (at 3 0) (size 0.6) (drill 0.3) (layers "F.Cu" "B.Cu"))
        )'''
        report = parse_kicad_pcb(source)
        self.assertEqual([row["declared_net"]["status"] for row in report["preview"]["segments"]], ["unknown"])
        self.assertEqual([row["declared_net"]["status"] for row in report["preview"]["vias"]], [
            "unknown", "unknown",
        ])
        ir = parse_kicad_pcb_to_ir(source)
        self.assertTrue(all(primitive.net_id.status == EvidenceStatus.UNKNOWN
                            for primitive in ir.project.boards[0].primitives))

    def test_track_width_and_native_via_drill_survive_ir_round_trip(self):
        source = b'''(kicad_pcb
          (segment (start 0 0) (end 2 0) (width 0.25) (layer "F.Cu"))
          (segment (start 0 1) (end 2 1) (width -1) (layer "F.Cu"))
          (via (at 2 0) (size 0.6) (drill 0.3) (layers "F.Cu" "B.Cu"))
          (via (at 2 1) (size 0.6) (layers "F.Cu" "B.Cu"))
        )'''
        ir = parse_kicad_pcb_to_ir(source)
        track, invalid_track, via, unknown_via = ir.project.boards[0].primitives
        self.assertEqual(track.geometry.value.width.value.value, Decimal("0.25"))
        self.assertEqual(track.geometry.value.width.status, EvidenceStatus.OBSERVED)
        self.assertEqual(invalid_track.geometry.value.width.status, EvidenceStatus.UNKNOWN)
        self.assertEqual(json.loads(via.native_geometry_json.value)["drill"], "0.3")
        self.assertEqual(json.loads(unknown_via.native_geometry_json.value)["drill_status"], "unknown")
        self.assertFalse([item for item in validate_ir(ir) if item.level == DiagnosticLevel.ERROR])
        self.assertEqual(decode_ir(json.dumps(to_dict(ir))), ir)


if __name__ == "__main__":
    unittest.main()
