from __future__ import annotations

import contextlib
from dataclasses import replace
import io
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import Mock, patch

from pcb_agent.adapters.lceda.cli import OfficialCli
from pcb_agent.core.pcb_ir_v1 import CoverageStatus, build_ir, decode_ir, to_dict
from pcb_agent.ipc.launcher import (analyze_offline_file, main, pcb_ir_inventory,
                                    pcb_ir_inventory_csv, read_only_cli_diagnostics, save_offline_report)


EXAMPLES = Path(__file__).resolve().parents[1] / "examples"


class LauncherAnalysisTests(unittest.TestCase):
    def make_cli_client(self, extension_status):
        client = Mock(spec_set=OfficialCli)
        client.read_only_status.return_value = {
            "connected": True, "version_match": True,
            "client_version": "4.1.126", "bridge_version": "4.1.126", "mode": "online",
        }
        client.read_only_capability_summary.return_value = {
            "schema_version": "jlc-eda-cli-capabilities/1", "capabilities": {},
        }
        client.read_only_extension_status.return_value = extension_status
        client.read_only_sessions_value.return_value = []
        return client

    def test_inventory_csv_preserves_unknown_coverage(self):
        csv_text = pcb_ir_inventory_csv({
            "boards": {"observed": 1, "expected": None, "status": "unknown"},
            "components": {"observed": 2, "expected": 2, "status": "complete"},
        })
        self.assertIn("pcb-agent-inventory/1,Board,1,UNKNOWN,unknown", csv_text)
        self.assertIn("pcb-agent-inventory/1,器件,2,2,complete", csv_text)
        self.assertEqual(csv_text.count("pcb-agent-inventory/1"), 6)

    def test_cli_diagnostics_keeps_extension_recognition_path_free(self):
        client = self.make_cli_client({
            "recognized": True, "session_count": 2,
            "inspected_sessions": 2, "complete": True,
            "session_ids": ["private"], "paths": ["private"],
        })
        with patch("pcb_agent.ipc.launcher.shutil.which", return_value="lceda-pro.exe"), \
                patch("pcb_agent.ipc.launcher.OfficialCli", return_value=client), \
                patch("pcb_agent.ipc.launcher.FixedRuntime") as runtime:
            report = read_only_cli_diagnostics()
        self.assertEqual(report["extension_status"], {
            "recognized": True, "session_count": 2,
            "inspected_sessions": 2, "complete": True,
            "dashboard_callback_registered": None,
        })
        self.assertNotIn("private", json.dumps(report))
        self.assertEqual(report["errors"], [])
        self.assertEqual(report["project_observation"], {
            "status": "unavailable", "read_only": True, "design_writes": 0,
            "reason": "no_active_user_session",
        })
        self.assertEqual(report["design_writes"], 0)
        client.read_only_sessions_value.assert_called_once_with()
        runtime.assert_not_called()

    def test_incomplete_cli_extension_scan_stays_unknown(self):
        client = self.make_cli_client({
            "recognized": False, "session_count": 9,
            "inspected_sessions": 8, "complete": False,
        })
        with patch("pcb_agent.ipc.launcher.shutil.which", return_value="lceda-pro.exe"), \
                patch("pcb_agent.ipc.launcher.OfficialCli", return_value=client), \
                patch("pcb_agent.ipc.launcher.FixedRuntime") as runtime:
            report = read_only_cli_diagnostics()
        self.assertIsNone(report["extension_status"]["recognized"])
        self.assertFalse(report["extension_status"]["complete"])
        self.assertIsNone(report["extension_status"]["dashboard_callback_registered"])
        self.assertEqual(report["errors"], [])
        self.assertEqual(report["design_writes"], 0)
        client.read_only_sessions_value.assert_called_once_with()
        runtime.assert_not_called()

    def test_valid_pcb_ir_shows_inventory_and_keeps_unknown_coverage(self):
        path = EXAMPLES / "pcb-ir-valid.json"
        report = analyze_offline_file(path)
        self.assertEqual(report["status"], "valid")
        self.assertEqual(
            {key: (row["observed"], row["expected"], row["status"])
             for key, row in report["inventory"].items()},
            {
                "boards": (1, 1, "complete"),
                "components": (1, 1, "complete"),
                "logical_pins": (2, 2, "complete"),
                "physical_pads": (2, 2, "complete"),
                "nets": (1, 1, "complete"),
                "explicit_nc": (1, 1, "complete"),
            },
        )

        model = decode_ir(path.read_bytes())
        coverage = dict(model.project.coverage)
        coverage["boards"] = replace(
            coverage["boards"], status=CoverageStatus.UNKNOWN,
            expected=None, observed=None, omitted_reason="board_inventory_unavailable",
        )
        incomplete = replace(model, project=replace(model.project, coverage=coverage))
        self.assertEqual(pcb_ir_inventory(incomplete)["boards"], {
            "observed": 1, "expected": None, "status": "unknown",
        })
        board = model.project.boards[0]
        board_coverage = dict(board.coverage)
        board_coverage["nets"] = replace(
            board_coverage["nets"], status=CoverageStatus.PARTIAL,
            expected=3, observed=1, omitted_reason="net_inventory_partial",
        )
        partial_board = replace(board, coverage=board_coverage)
        partial = replace(model, project=replace(model.project, boards=(partial_board,)))
        self.assertEqual(pcb_ir_inventory(partial)["nets"], {
            "observed": 1, "expected": 3, "status": "partial",
        })

    def test_analysis_report_reopens_embedded_pcb_ir(self):
        payload = json.loads((EXAMPLES / "pcb-ir-valid.json").read_bytes())
        with tempfile.TemporaryDirectory() as directory:
            source = Path(directory) / "analysis-report.json"
            source.write_text(json.dumps({
                "schema_version": "pcb-agent-analysis-report/1",
                "scope": "current_plugin_capture", "read_only": True,
                "design_writes": 0, "limitations": ["unknown preserved"], "pcb_ir": payload,
            }), encoding="utf-8")
            report = analyze_offline_file(source)
        self.assertEqual(report["analysis"], "pcb_analysis_report")
        self.assertEqual(report["status"], "valid", report.get("diagnostics"))
        self.assertEqual(report["source_report"]["design_writes"], 0)
        self.assertEqual(report["inventory"]["boards"]["observed"], 1)

    def test_offline_analysis_report_round_trip_revalidates_embedded_pcb_ir(self):
        payload = json.loads((EXAMPLES / "pcb-ir-valid.json").read_bytes())
        with tempfile.TemporaryDirectory() as directory:
            source = Path(directory) / "pcb-ir.json"
            source.write_text(json.dumps(payload), encoding="utf-8")
            first = analyze_offline_file(source)
            self.assertEqual(first["pcb_ir"], payload)

            report_path = Path(directory) / "analysis.json"
            save_offline_report(report_path, first, input_path=source)
            saved = json.loads(report_path.read_bytes())
            saved["status"] = "invalid"
            saved["inventory"] = {"boards": {"observed": 999, "status": "complete"}}
            report_path.write_text(json.dumps(saved), encoding="utf-8")

            reopened = analyze_offline_file(report_path)

        self.assertEqual(reopened["analysis"], "pcb_offline_analysis_report")
        self.assertEqual(reopened["status"], "valid", reopened.get("diagnostics"))
        self.assertEqual(reopened["inventory"]["boards"]["observed"], 1)
        self.assertEqual(reopened["pcb_ir"], payload)
        csv_text = pcb_ir_inventory_csv(reopened["inventory"])
        self.assertIn("pcb-agent-inventory/1,Board,1,1,complete", csv_text)

    def test_saved_geometry_results_recompute_embedded_input(self):
        source_payload = json.loads((EXAMPLES / "geometry-point-distance.json").read_bytes())
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source = root / "point-distance.json"
            source.write_text(json.dumps(source_payload), encoding="utf-8")
            first = analyze_offline_file(source)
            self.assertEqual(first["result"]["distance"], "5")

            offline_report = dict(first, status="invalid", result={"distance": "999", "distance_unit": "mm"})
            offline_path = root / "tampered-offline-report.json"
            offline_path.write_text(json.dumps(offline_report), encoding="utf-8")
            reopened_offline = analyze_offline_file(offline_path)

            geometry_receipt = {
                "schema_version": "pcb-agent-geometry-result/1",
                "status": "unknown", "input": source_payload,
                "result": {"distance": "999", "distance_unit": "mm"},
                "eda_access": False, "design_writes": 0,
            }
            receipt_path = root / "tampered-geometry-receipt.json"
            receipt_path.write_text(json.dumps(geometry_receipt), encoding="utf-8")
            reopened_receipt = analyze_offline_file(receipt_path)

        for report in (reopened_offline, reopened_receipt):
            self.assertEqual(report["analysis"], "geometry_point_distance")
            self.assertEqual(report["status"], "complete")
            self.assertEqual(report["result"]["distance"], "5")
            self.assertEqual(report["input"], source_payload)

    def test_synthetic_native_capture_converts_to_valid_offline_analysis(self):
        from tests.test_g0_runner import synthetic_fixture

        _target, native, model, pins, libraries = synthetic_fixture()
        payload = {
            "schematic_netlist": native, "pcb_netlist": native,
            "physical_components": model["snapshot"]["components"],
            "physical_pads": model["snapshot"]["pads"],
            "schematic_pins": pins["pins"], "library_bindings": libraries,
        }
        with tempfile.TemporaryDirectory() as directory:
            source = Path(directory) / "synthetic-native-capture.json"
            source.write_text(json.dumps(payload), encoding="utf-8")
            before = source.read_bytes()
            report = analyze_offline_file(source)
            self.assertEqual(source.read_bytes(), before)

        self.assertEqual(report["analysis"], "native_capture_conversion")
        self.assertEqual(report["status"], "valid", report.get("diagnostics", report))
        self.assertEqual(report["pcb_ir"]["adapter"]["editor_version"], "unknown")
        self.assertEqual(
            {key: row["observed"] for key, row in report["inventory"].items()},
            {"boards": 1, "components": 14, "logical_pins": 84,
             "physical_pads": 96, "nets": 19, "explicit_nc": 8},
        )
        self.assertFalse(report["eda_access"])
        self.assertFalse(report["input_project_identity_authenticated"])
        self.assertEqual(report["design_writes"], 0)

    def test_offline_files_produce_real_results_and_preserve_inputs(self):
        geometry = analyze_offline_file(EXAMPLES / "geometry-touching.json")
        self.assertEqual(geometry["result"]["relation"], "touching")
        self.assertEqual(geometry["status"], "complete")
        model = analyze_offline_file(EXAMPLES / "pcb-ir-valid.json")
        self.assertEqual(model["status"], "valid")
        self.assertEqual(model["error_count"], 0)
        for report in (geometry, model):
            self.assertFalse(report["eda_access"])
            self.assertFalse(report["input_project_identity_authenticated"])
            self.assertEqual(report["design_writes"], 0)

        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source = root / "input.json"
            payload = json.loads((EXAMPLES / "pcb-ir-valid.json").read_bytes())
            payload["adapter"]["adapter_id"] = "wrong-adapter"
            source.write_text(json.dumps(payload), encoding="utf-8")
            before = source.read_bytes()
            invalid = analyze_offline_file(source)
            self.assertEqual(invalid["status"], "invalid")
            self.assertIsNone(invalid["inventory"])
            self.assertIn("adapter_identity_mismatch", {row["code"] for row in invalid["diagnostics"]})
            with self.assertRaises(ValueError):
                save_offline_report(source, invalid, input_path=source)
            target = root / "result.json"
            save_offline_report(target, invalid, input_path=source)
            self.assertEqual(json.loads(target.read_bytes()), invalid)
            with self.assertRaises(FileExistsError):
                save_offline_report(target, geometry, input_path=source)
            self.assertEqual(source.read_bytes(), before)
            source.write_text("{", encoding="utf-8")
            self.assertEqual(analyze_offline_file(source)["reason_code"], "capture_artifact_invalid_json")

            with contextlib.redirect_stdout(io.StringIO()):
                self.assertEqual(main(["--self-check", "--self-check-output", str(root / "check.json")]), 0)
            self.assertEqual(json.loads((root / "check.json").read_bytes())["status"], "ok")

    def test_valid_multi_board_analysis_keeps_independent_preview_choices(self):
        model = decode_ir((EXAMPLES / "pcb-ir-valid.json").read_bytes())
        first = model.project.boards[0]
        coverage = dict(first.coverage)
        for name in ("components", "nets", "bindings", "pads"):
            coverage[name] = replace(coverage[name], expected=0, observed=0)
        second = replace(
            first, board_id="BOARD-2", identity=replace(first.identity, native_id="BOARD-NATIVE-2"),
            pcb_document=replace(first.pcb_document, value=replace(first.pcb_document.value, native_id="PCB-NATIVE-2")),
            components=(), nets=(), bindings=(), no_connects=first.no_connects, coverage=coverage,
        )
        project_coverage = dict(model.project.coverage)
        project_coverage["boards"] = replace(project_coverage["boards"], expected=2, observed=2)
        payload = to_dict(build_ir(replace(model.project, boards=(first, second), coverage=project_coverage), model.adapter))
        with tempfile.TemporaryDirectory() as directory:
            source = Path(directory) / "multi-board.json"
            source.write_text(json.dumps(payload), encoding="utf-8")
            report = analyze_offline_file(source)
        self.assertEqual(report["status"], "valid", report.get("diagnostics"))
        self.assertIsNone(report["selected_board_id"])
        self.assertEqual(report["pose_preview"]["reason"], "board_selection_ambiguous")
        self.assertEqual([row["board_id"] for row in report["pose_previews"]], [first.board_id, "BOARD-2"])
        self.assertEqual(report["pose_previews"][0]["scene"]["status"], "preview")
        self.assertEqual(report["pose_previews"][1]["scene"]["items"], [])


if __name__ == "__main__":
    unittest.main()
