"""Declaration conversion tests; these do not start or authenticate EDA."""
from __future__ import annotations

import copy
import json
from pathlib import Path
import unittest

from pcb_agent.adapters.lceda.capture_ir import capture_payload_to_ir
from pcb_agent.adapters.lceda.g0_capture import CaptureError
from pcb_agent.core.model import EvidenceStatus
from pcb_agent.core.pcb_ir_v1 import DiagnosticLevel, decode_ir, to_dict, validate_ir
from tests.test_g0_runner import synthetic_fixture


class CaptureIrTests(unittest.TestCase):
    def test_differential_pair_class_retains_observed_values_and_exact_field_paths(self):
        _, netlist, pcb, schematic, libraries = synthetic_fixture()
        payload = {
            "schematic_netlist": netlist, "pcb_netlist": copy.deepcopy(netlist),
            "physical_components": pcb["snapshot"]["components"],
            "physical_pads": pcb["snapshot"]["pads"],
            "schematic_pins": schematic["pins"], "library_bindings": libraries,
        }
        schematic_pin = payload["schematic_netlist"]["components"]["native-key-0"]["pinInfoMap"]["1"]
        pcb_pin = payload["pcb_netlist"]["components"]["native-key-0"]["pinInfoMap"]["1"]

        missing_ir = capture_payload_to_ir(payload)
        schematic_fact = missing_ir.project.schematics[0].pages[0].components[0].pins[0].differential_pair_class
        pcb_fact = missing_ir.project.boards[0].components[0].pins[0].differential_pair_class
        self.assertEqual(schematic_fact.status, EvidenceStatus.UNKNOWN)
        self.assertEqual(pcb_fact.status, EvidenceStatus.UNKNOWN)

        schematic_pin["pinDifferentialPairClass"] = "SYNTHETIC_SCH_DIFF"
        pcb_pin["pinDifferentialPairClass"] = "SYNTHETIC_PCB_DIFF"
        observed_ir = capture_payload_to_ir(payload)
        schematic_fact = observed_ir.project.schematics[0].pages[0].components[0].pins[0].differential_pair_class
        pcb_fact = observed_ir.project.boards[0].components[0].pins[0].differential_pair_class
        self.assertEqual((schematic_fact.status, schematic_fact.value), (EvidenceStatus.OBSERVED, "SYNTHETIC_SCH_DIFF"))
        self.assertEqual((pcb_fact.status, pcb_fact.value), (EvidenceStatus.OBSERVED, "SYNTHETIC_PCB_DIFF"))
        self.assertEqual(
            schematic_fact.evidence_refs[0].field_path,
            "/schematic_netlist/components/native-key-0/pinInfoMap/1/pinDifferentialPairClass",
        )
        self.assertEqual(
            pcb_fact.evidence_refs[0].field_path,
            "/pcb_netlist/components/native-key-0/pinInfoMap/1/pinDifferentialPairClass",
        )

    def test_capture_preserves_counts_duplicate_pads_nc_unknowns_and_roundtrip(self):
        _, netlist, pcb, schematic, libraries = synthetic_fixture()
        payload = {
            "schematic_netlist": netlist, "pcb_netlist": copy.deepcopy(netlist),
            "physical_components": pcb["snapshot"]["components"],
            "physical_pads": pcb["snapshot"]["pads"],
            "schematic_pins": schematic["pins"], "library_bindings": libraries,
        }
        payload["physical_pads"][0]["pad_shape"] = ["RECT", 12.5, 3.75]
        original = copy.deepcopy(payload)
        ir = capture_payload_to_ir(payload, editor_version="synthetic-test")
        errors = [row for row in validate_ir(ir) if row.level == DiagnosticLevel.ERROR]
        self.assertEqual(errors, [])
        board = ir.project.boards[0]
        self.assertEqual(len(board.components), 14)
        self.assertEqual(sum(len(row.pins) for row in ir.project.schematics[0].pages[0].components), 84)
        self.assertEqual(sum(len(row.pads) for row in board.components), 96)
        self.assertEqual(len(board.nets), 19)
        self.assertEqual(len(board.no_connects), 8)
        duplicate = [pad for pad in board.components[0].pads if pad.pad_number.value == "1"]
        self.assertEqual(len(duplicate), 2)
        self.assertNotEqual(duplicate[0].pad_id, duplicate[1].pad_id)
        self.assertEqual(board.pcb_document.status, EvidenceStatus.UNKNOWN)
        self.assertEqual(board.components[0].pose.status, EvidenceStatus.UNKNOWN)
        self.assertEqual(board.bindings, ())
        self.assertEqual(board.coverage["bindings"].omitted_reason, "pin_pad_crosswalk_not_proven")
        shape = json.loads(board.components[0].pads[0].shape.opaque_payload.value["native_json"])
        self.assertEqual(shape["pad_shape"], ["RECT", 12.5, 3.75])
        decoded = decode_ir(json.dumps(to_dict(ir)))
        self.assertEqual(decoded, ir)
        self.assertEqual(payload, original)

    def test_legacy_capture_keeps_independent_unassigned_pad_without_invented_crosswalk(self):
        example = Path(__file__).parents[1] / "examples/valid-duplicate-pads.json"
        payload = json.loads(example.read_bytes())
        row = copy.deepcopy(payload["physical_pads"][0])
        row.update(primitive_id="UNASSIGNED", component_id=None, parent_component_id=None)
        payload["physical_pads"].append(row)
        ir = capture_payload_to_ir(payload)
        self.assertEqual([row for row in validate_ir(ir) if row.level == DiagnosticLevel.ERROR], [])
        board = ir.project.boards[0]
        self.assertEqual(len(board.unassigned_pads), 1)
        self.assertEqual(board.components[0].schematic_component_id.status, EvidenceStatus.UNKNOWN)
        self.assertEqual(board.components[0].pins, ())
        self.assertEqual(len(board.no_connects), 1)
        self.assertEqual(decode_ir(json.dumps(to_dict(ir))), ir)
        payload["physical_pads"][1]["primitive_id"] = payload["physical_pads"][0]["primitive_id"]
        with self.assertRaises(CaptureError):
            capture_payload_to_ir(payload)

    def test_ambiguous_schematic_pin_rows_do_not_choose_an_nc_marker(self):
        example = Path(__file__).parents[1] / "examples/valid-duplicate-pads.json"
        payload = json.loads(example.read_bytes())
        payload["schematic_pins"].append({
            **copy.deepcopy(payload["schematic_pins"][0]),
            "primitive_id": "PIN-AMBIGUOUS",
        })
        ir = capture_payload_to_ir(payload)
        pin = ir.project.schematics[0].pages[0].components[0].pins[0]
        self.assertEqual(pin.explicit_no_connect.status, EvidenceStatus.UNKNOWN)
        self.assertEqual(pin.explicit_no_connect.limitation_codes, ("explicit_nc_pin_identity_ambiguous",))
        self.assertNotIn(pin.pin_id, {marker.pin_id for marker in ir.project.boards[0].no_connects})
