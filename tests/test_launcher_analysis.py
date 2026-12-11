from __future__ import annotations

import contextlib
from dataclasses import replace
import io
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from pcb_agent.core.pcb_ir_v1 import CoverageStatus, decode_ir
from pcb_agent.ipc.launcher import (analyze_offline_file, main, pcb_ir_inventory,
                                    read_only_cli_diagnostics, save_offline_report)


EXAMPLES = Path(__file__).resolve().parents[1] / "examples"


class LauncherAnalysisTests(unittest.TestCase):
    def test_cli_diagnostics_keeps_extension_recognition_path_free(self):
        client = type("Client", (), {
            "read_only_status": lambda self: {
                "connected": True, "version_match": True,
                "client_version": "4.1.126", "bridge_version": "4.1.126", "mode": "online",
            },
            "read_only_capability_summary": lambda self: {
                "schema_version": "jlc-eda-cli-capabilities/1", "capabilities": {},
            },
            "read_only_extension_status": lambda self: {
                "recognized": True, "session_count": 2,
                "inspected_sessions": 2, "complete": True,
                "session_ids": ["private"], "paths": ["private"],
            },
        })()
        with patch("pcb_agent.ipc.launcher.shutil.which", return_value="lceda-pro.exe"), \
                patch("pcb_agent.ipc.launcher.OfficialCli", return_value=client):
            report = read_only_cli_diagnostics()
        self.assertEqual(report["extension_status"], {
            "recognized": True, "session_count": 2,
            "inspected_sessions": 2, "complete": True,
        })
        self.assertNotIn("private", json.dumps(report))
        self.assertEqual(report["errors"], [])

    def test_incomplete_cli_extension_scan_stays_unknown(self):
        client = type("Client", (), {
            "read_only_status": lambda self: {
                "connected": True, "version_match": True,
                "client_version": "4.1.126", "bridge_version": "4.1.126", "mode": "online",
            },
            "read_only_capability_summary": lambda self: {
                "schema_version": "jlc-eda-cli-capabilities/1", "capabilities": {},
            },
            "read_only_extension_status": lambda self: {
                "recognized": False, "session_count": 9,
                "inspected_sessions": 8, "complete": False,
            },
        })()
        with patch("pcb_agent.ipc.launcher.shutil.which", return_value="lceda-pro.exe"), \
                patch("pcb_agent.ipc.launcher.OfficialCli", return_value=client):
            report = read_only_cli_diagnostics()
        self.assertIsNone(report["extension_status"]["recognized"])
        self.assertFalse(report["extension_status"]["complete"])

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


if __name__ == "__main__":
    unittest.main()
