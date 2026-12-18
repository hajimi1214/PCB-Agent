from __future__ import annotations

import contextlib
import csv
import io
import json
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

from pcb_agent.__main__ import _derive_single_capture_target, _request_dashboard_open, _sanitize_capture_summary, main
from pcb_agent.adapters.lceda.g0_capture import CaptureError
from pcb_agent.adapters.lceda.cli import PCB_AGENT_EXTENSION_UUID


class ObserveCommandTests(unittest.TestCase):
    def test_panel_check_existing_receipt_reports_new_filename_without_overwrite(self):
        diagnostics = {
            "doctor": {"connected": False, "version_match": None},
            "extension_status": {"recognized": False, "dashboard_callback_registered": False,
                                 "session_count": 0, "inspected_sessions": 0, "complete": True},
        }
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            existing = root / "local/panel-check.json"
            existing.parent.mkdir()
            existing.write_text("keep-existing", encoding="utf-8")
            with patch("pcb_agent.__main__.Path.cwd", return_value=root), \
                    patch("pcb_agent.__main__.read_only_cli_diagnostics", return_value=diagnostics), \
                    contextlib.redirect_stdout(io.StringIO()) as output:
                status = main(["panel-check", "--receipt", "local/panel-check.json"])

            self.assertEqual(status, 2)
            self.assertEqual(existing.read_text(encoding="utf-8"), "keep-existing")
            summary = json.loads(output.getvalue())
            self.assertEqual(summary["reason_code"], "receipt_already_exists")
            self.assertFalse(summary["evidence_write_confirmed"])
            self.assertIn("不会覆盖", summary["next_step"])

    def test_panel_check_receipt_io_failure_reports_recovery_without_claiming_saved(self):
        diagnostics = {
            "doctor": {"connected": False, "version_match": None},
            "extension_status": {"recognized": None, "dashboard_callback_registered": None,
                                 "session_count": 0, "inspected_sessions": 0, "complete": True},
        }
        with tempfile.TemporaryDirectory() as directory, \
                patch("pcb_agent.__main__.Path.cwd", return_value=Path(directory)), \
                patch("pcb_agent.__main__.read_only_cli_diagnostics", return_value=diagnostics), \
                patch("pcb_agent.__main__._write_new_local", side_effect=PermissionError("read-only output")), \
                contextlib.redirect_stdout(io.StringIO()) as output:
            status = main(["panel-check", "--receipt", "local/panel-check.json"])

        self.assertEqual(status, 2)
        summary = json.loads(output.getvalue())
        self.assertEqual(summary["reason_code"], "evidence_io_failed")
        self.assertFalse(summary["evidence_write_confirmed"])
        self.assertIn("local/", summary["next_step"])
        self.assertIn("--receipt local/<文件名>.json", summary["next_step"])
        self.assertTrue(summary["eda_access"])
        self.assertEqual(summary["design_writes"], 0)

    def test_panel_check_reports_registration_and_does_not_open_when_callback_missing(self):
        diagnostics = {
            "doctor": {"connected": True, "version_match": True, "client_version": "4.1.126",
                       "bridge_version": "4.1.126"},
            "extension_status": {"recognized": False, "dashboard_callback_registered": False,
                                 "session_count": 1, "inspected_sessions": 1, "complete": True},
        }
        with tempfile.TemporaryDirectory() as directory, \
                patch("pcb_agent.__main__._bundled_extension_filename", return_value="pcb-agent_v0.1.3.eext"):
            root = Path(directory)
            with patch("pcb_agent.__main__.Path.cwd", return_value=root), \
                    patch("pcb_agent.__main__.read_only_cli_diagnostics", return_value=diagnostics), \
                    patch("pcb_agent.__main__._request_dashboard_open") as request_open, \
                    contextlib.redirect_stdout(io.StringIO()) as output:
                status = main(["panel-check", "--receipt", "local/panel-check.json"])

            self.assertEqual(status, 2)
            request_open.assert_not_called()
            receipt = json.loads((root / "local/panel-check.json").read_text(encoding="utf-8"))
            self.assertTrue(receipt["cli"]["connected"])
            self.assertFalse(receipt["extension_registry"]["dashboard_callback_registered"])
            self.assertFalse(receipt["panel_open"]["open_requested"])
            self.assertFalse(receipt["panel_display_confirmed"])
            self.assertFalse(receipt["project_read"])
            self.assertEqual(receipt["design_writes"], 0)
            self.assertEqual(receipt["recovery"]["action"], "import_extension")
            self.assertEqual(receipt["recovery"]["extension_filename"], "pcb-agent_v0.1.3.eext")
            self.assertEqual(receipt["recovery"]["commands"], [
                "python -m pcb_agent panel-check --receipt local/panel-check.json",
                "python -m pcb_agent open-panel --receipt local/open-panel.json",
                "python -m pcb_agent host-check --receipt local/host-check.json",
            ])
            self.assertIn("receipt_sha256", json.loads(output.getvalue()))

    def test_panel_check_empty_session_inventory_stays_unknown_and_guides_user_to_open_eda(self):
        diagnostics = {
            "doctor": {"connected": True, "version_match": True, "client_version": "4.1.126",
                       "bridge_version": "4.1.126"},
            "extension_status": {"recognized": None, "dashboard_callback_registered": None,
                                 "session_count": 0, "inspected_sessions": 0, "complete": True},
        }
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            with patch("pcb_agent.__main__.Path.cwd", return_value=root), \
                    patch("pcb_agent.__main__.read_only_cli_diagnostics", return_value=diagnostics), \
                    patch("pcb_agent.__main__._request_dashboard_open") as request_open, \
                    contextlib.redirect_stdout(io.StringIO()):
                status = main(["panel-check", "--receipt", "local/panel-check.json"])

            self.assertEqual(status, 2)
            request_open.assert_not_called()
            receipt = json.loads((root / "local/panel-check.json").read_text(encoding="utf-8"))
            self.assertIsNone(receipt["extension_registry"]["recognized"])
            self.assertIsNone(receipt["extension_registry"]["dashboard_callback_registered"])
            self.assertEqual(receipt["panel_open"]["reason_code"], "no_user_session")
            self.assertFalse(receipt["panel_open"]["open_requested"])
            self.assertEqual(receipt["recovery"]["action"], "open_eda_window")
            self.assertFalse(receipt["project_read"])
            self.assertEqual(receipt["design_writes"], 0)

    def test_panel_check_requests_open_only_when_callback_registered(self):
        diagnostics = {
            "doctor": {"connected": True, "version_match": True, "client_version": "4.1.126",
                       "bridge_version": "4.1.126"},
            "extension_status": {"recognized": True, "dashboard_callback_registered": True,
                                 "session_count": 1, "inspected_sessions": 1, "complete": True},
        }
        opening = {
            "schema_version": "pcb-agent-open-panel/1", "status": "open_requested_unconfirmed",
            "reason_code": "panel_display_not_confirmed", "callback_registered": True,
            "live_user_session_count": 1, "open_requested": True,
            "panel_display_confirmed": False, "next_step": "在 EDA 界面确认",
            "eda_access": True, "design_writes": 0,
        }
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            with patch("pcb_agent.__main__.Path.cwd", return_value=root), \
                    patch("pcb_agent.__main__.read_only_cli_diagnostics", return_value=diagnostics), \
                    patch("pcb_agent.__main__._request_dashboard_open", return_value=opening) as request_open, \
                    contextlib.redirect_stdout(io.StringIO()) as output:
                status = main(["panel-check", "--receipt", "local/panel-check.json"])

            self.assertEqual(status, 0)
            request_open.assert_called_once_with(None)
            receipt = json.loads((root / "local/panel-check.json").read_text(encoding="utf-8"))
            self.assertTrue(receipt["extension_registry"]["dashboard_callback_registered"])
            self.assertTrue(receipt["panel_open"]["open_requested"])
            self.assertFalse(receipt["panel_display_confirmed"])
            self.assertFalse(receipt["project_read"])
            self.assertEqual(receipt["design_writes"], 0)
            self.assertTrue(json.loads(output.getvalue())["panel_display_confirmed"] is False)

            with patch("pcb_agent.__main__.Path.cwd", return_value=root), \
                    contextlib.redirect_stdout(io.StringIO()) as reopen_output:
                reopen_status = main(["analyze", "--input", str(root / "local/panel-check.json"),
                                      "--receipt", "local/panel-check-reopened.json"])

            self.assertEqual(reopen_status, 0, reopen_output.getvalue())
            reopened = json.loads((root / "local/panel-check-reopened.json").read_text(encoding="utf-8"))
            self.assertTrue(reopened["report_reopened"])
            self.assertEqual(reopened["status"], "observed")
            self.assertFalse(reopened["panel_check"]["panel_display_confirmed"])
            self.assertEqual(reopened["design_writes"], 0)

    def test_open_panel_refuses_multiple_live_user_sessions(self):
        with patch("pcb_agent.__main__.OfficialCli") as cli, patch("pcb_agent.__main__.subprocess.run") as run:
            cli.return_value.read_only_sessions_value.return_value = [
                {"sessionId": "user-session-1", "origin": "user", "status": "alive"},
                {"sessionId": "user-session-2", "origin": "user", "status": "alive"},
            ]

            result = _request_dashboard_open("lceda-pro")

        self.assertEqual(result["status"], "ambiguous")
        self.assertFalse(result["open_requested"])
        self.assertEqual(result["design_writes"], 0)
        self.assertNotIn("user-session", json.dumps(result))
        cli.return_value.functions_for_session.assert_not_called()
        run.assert_not_called()

    def test_open_panel_invokes_only_unique_registered_callback_and_does_not_claim_display(self):
        with patch("pcb_agent.__main__.OfficialCli") as cli, patch("pcb_agent.__main__.subprocess.run") as run:
            cli.return_value.executable = "lceda-pro"
            cli.return_value._session_id_argument.side_effect = lambda value: value
            cli.return_value.read_only_sessions_value.return_value = [
                {"sessionId": "user-session-1", "origin": "user", "status": "alive"},
                {"sessionId": "cli-session", "origin": "cli", "status": "alive"},
            ]
            cli.return_value.functions_for_session.return_value = {"ok": True, "value": [
                {"extensionUuid": PCB_AGENT_EXTENSION_UUID, "functions": ["openDashboard"]},
            ]}
            run.return_value = subprocess.CompletedProcess(
                [], 0, stdout=b'{"ok":true,"value":{"open_requested":true,"panel_display_confirmed":false}}',
                stderr=b"",
            )

            result = _request_dashboard_open("lceda-pro")

        self.assertEqual(result["status"], "open_requested_unconfirmed")
        self.assertTrue(result["open_requested"])
        self.assertFalse(result["panel_display_confirmed"])
        self.assertEqual(result["design_writes"], 0)
        command = run.call_args.args[0]
        self.assertEqual(command[command.index("--session") + 1], "user-session-1")
        self.assertNotIn("--fn", command)
        self.assertEqual(
            command[command.index("--code") + 1],
            "return await external.pcbAgent_fc2772281b9343f9ad5a1fdcf366c810.openDashboard();",
        )

    def test_open_panel_cli_failure_suggests_manual_menu_recovery(self):
        with patch("pcb_agent.__main__.OfficialCli") as cli, patch("pcb_agent.__main__.subprocess.run") as run:
            cli.return_value.executable = "lceda-pro"
            cli.return_value._session_id_argument.side_effect = lambda value: value
            cli.return_value.read_only_sessions_value.return_value = [
                {"sessionId": "user-session-1", "origin": "user", "status": "alive"},
            ]
            cli.return_value.functions_for_session.return_value = {"ok": True, "value": [
                {"extensionUuid": PCB_AGENT_EXTENSION_UUID, "functions": ["openDashboard"]},
            ]}
            run.return_value = subprocess.CompletedProcess(
                [], 1, stdout=b"private CLI output", stderr=b"private CLI error",
            )

            result = _request_dashboard_open("lceda-pro")

        self.assertEqual(result["status"], "unknown")
        self.assertEqual(result["reason_code"], "dashboard_invoke_failed")
        self.assertFalse(result["panel_display_confirmed"])
        self.assertEqual(result["design_writes"], 0)
        self.assertIn("关闭扩展管理器", result["next_step"])
        self.assertIn("EDA 顶部 PCB-Agent 菜单", result["next_step"])
        self.assertIn("扩展运行日志", result["next_step"])
        serialized = json.dumps(result)
        self.assertNotIn("private CLI output", serialized)
        self.assertNotIn("private CLI error", serialized)

    def test_open_panel_reports_safe_callback_error_code_without_raw_message(self):
        with patch("pcb_agent.__main__.OfficialCli") as cli, patch("pcb_agent.__main__.subprocess.run") as run:
            cli.return_value.executable = "lceda-pro"
            cli.return_value._session_id_argument.side_effect = lambda value: value
            cli.return_value.read_only_sessions_value.return_value = [
                {"sessionId": "user-session-1", "origin": "user", "status": "alive"},
            ]
            cli.return_value.functions_for_session.return_value = {"ok": True, "value": [
                {"extensionUuid": PCB_AGENT_EXTENSION_UUID, "functions": ["openDashboard"]},
            ]}
            run.return_value = subprocess.CompletedProcess(
                [], 0, stdout=b'{"ok":false,"error":{"code":"iframe_open_failed",'
                               b'"message":"private response details"}}', stderr=b"",
            )

            result = _request_dashboard_open("lceda-pro")

        self.assertEqual(result["reason_code"], "iframe_open_failed")
        self.assertFalse(result["open_requested"])
        self.assertFalse(result["panel_display_confirmed"])
        self.assertEqual(result["design_writes"], 0)
        self.assertNotIn("private response details", json.dumps(result))

    def test_open_panel_keeps_safe_error_code_from_nonzero_cli_envelope(self):
        with patch("pcb_agent.__main__.OfficialCli") as cli, patch("pcb_agent.__main__.subprocess.run") as run:
            cli.return_value.executable = "lceda-pro"
            cli.return_value._session_id_argument.side_effect = lambda value: value
            cli.return_value.read_only_sessions_value.return_value = [
                {"sessionId": "user-session-1", "origin": "user", "status": "alive"},
            ]
            cli.return_value.functions_for_session.return_value = {"ok": True, "value": [
                {"extensionUuid": PCB_AGENT_EXTENSION_UUID, "functions": ["openDashboard"]},
            ]}
            run.return_value = subprocess.CompletedProcess(
                [], 1, stdout=b'{"ok":false,"error":{"code":"iframe_open_failed",'
                               b'"message":"private runtime details"}}',
                stderr=b"private CLI error",
            )

            result = _request_dashboard_open("lceda-pro")

        self.assertEqual(result["status"], "unknown")
        self.assertEqual(result["reason_code"], "iframe_open_failed")
        self.assertFalse(result["panel_display_confirmed"])
        self.assertEqual(result["design_writes"], 0)
        self.assertNotIn("private runtime details", json.dumps(result))
        self.assertNotIn("private CLI error", json.dumps(result))

    def test_open_panel_command_saves_unconfirmed_request_receipt(self):
        result = {
            "schema_version": "pcb-agent-open-panel/1", "status": "open_requested_unconfirmed",
            "reason_code": "panel_display_not_confirmed", "callback_registered": True,
            "live_user_session_count": 1, "open_requested": True,
            "panel_display_confirmed": False, "next_step": "请在 EDA 查看面板",
            "eda_access": True, "design_writes": 0,
        }
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            with patch("pcb_agent.__main__.Path.cwd", return_value=root), \
                    patch("pcb_agent.__main__._request_dashboard_open", return_value=result), \
                    contextlib.redirect_stdout(io.StringIO()) as output:
                status = main(["open-panel", "--receipt", "local/open-panel.json"])

            self.assertEqual(status, 0)
            summary = json.loads(output.getvalue())
            self.assertTrue(summary["open_requested"])
            self.assertFalse(summary["panel_display_confirmed"])
            saved = json.loads((root / "local/open-panel.json").read_text(encoding="utf-8"))
            self.assertEqual(saved["status"], "open_requested_unconfirmed")
            self.assertEqual(saved["design_writes"], 0)

    def test_host_check_receipt_reopens_as_sanitized_partial_diagnostics(self):
        diagnostics = {
            "schema_version": "pcb-agent-cli-diagnostics/1", "status": "observed", "detected": True,
            "doctor": {"connected": True, "version_match": True, "client_version": "4.1.126",
                       "bridge_version": "4.1.126", "mode": "online", "session_id": "private"},
            "capabilities": {},
            "extension_status": {"recognized": True, "session_count": 2,
                                 "inspected_sessions": 2, "complete": True,
                                 "dashboard_callback_registered": True},
            "project_observation": {"status": "unavailable", "reason": "no_active_user_session"},
            "errors": [], "design_writes": 0,
        }
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            with patch("pcb_agent.__main__.Path.cwd", return_value=root), \
                    patch("pcb_agent.__main__.read_only_cli_diagnostics", return_value=diagnostics), \
                    contextlib.redirect_stdout(io.StringIO()) as output:
                status = main(["host-check", "--receipt", "local/host-check.json"])
            self.assertEqual(status, 0)
            summary = json.loads(output.getvalue())
            self.assertEqual(summary["plugin_host_transport"]["status"], "unknown")
            self.assertEqual(summary["next_step"], "open_panel_diagnostics")
            self.assertIn("Dashboard 回调", summary["next_step_text"])
            self.assertIn("先在 EDA", summary["next_step_text"])
            receipt = json.loads((root / "local/host-check.json").read_text(encoding="utf-8"))
            self.assertEqual(receipt["schema_version"], "pcb-agent-host-diagnostics/1")
            self.assertEqual(receipt["status"], "partial")
            self.assertEqual(receipt["extension_registry"]["recognized"], True)
            self.assertEqual(receipt["extension_registry"]["dashboard_callback_registered"], True)
            self.assertEqual(receipt["current_project_capture"]["status"], "unavailable")
            self.assertEqual(receipt["host_transport"]["status"], "unknown")
            self.assertEqual(receipt["next_step"], "open_panel_diagnostics")
            self.assertNotIn("session_id", json.dumps(receipt))
            self.assertEqual(receipt["design_writes"], 0)

            with patch("pcb_agent.__main__.Path.cwd", return_value=root), \
                    contextlib.redirect_stdout(io.StringIO()) as reopen_output:
                reopen_status = main(["analyze", "--input", str(root / "local/host-check.json"),
                                      "--receipt", "local/host-check-reopened.json"])
            self.assertEqual(reopen_status, 0, reopen_output.getvalue())
            reopened_summary = json.loads(reopen_output.getvalue())
            self.assertEqual(reopened_summary["analysis"], "host_diagnostics_report")
            self.assertEqual(reopened_summary["status"], "partial")
            reopened = json.loads((root / "local/host-check-reopened.json").read_text(encoding="utf-8"))
            self.assertTrue(reopened["report_reopened"])
            safe = reopened["host_diagnostics"]
            self.assertEqual(safe["host_transport"], {
                "status": "unknown", "reason": "requires_running_plugin_iframe",
            })
            self.assertEqual(safe["extension_registry"]["recognized"], True)
            self.assertEqual(safe["extension_registry"]["dashboard_callback_registered"], True)
            self.assertEqual(safe["next_step"], "open_panel_diagnostics")
            self.assertNotIn("private", json.dumps(reopened))
            self.assertEqual(reopened["design_writes"], 0)

    def test_bom_cost_command_writes_deterministic_result(self):
        value = {"order_quantity": 10, "currency": "CNY", "lines": [{
            "reference": "=R1", "original_part_number": "OLD", "quantity_per_board": 1,
            "candidates": [{
                "part_number": "NEW", "electrical_compatible": True, "package_compatible": True,
                "temperature_ok": True, "power_ok": True, "manufacturing_ok": True,
                "price": {"status": "observed", "currency": "CNY", "quantity": 1,
                           "unit_price": "0.50", "source": " @fixture", "updated_at": "2026-12-12"},
            }],
        }]}
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source = root / "bom.json"
            source.write_text(json.dumps(value), encoding="utf-8")
            with patch("pcb_agent.__main__.Path.cwd", return_value=root), \
                    contextlib.redirect_stdout(io.StringIO()) as output:
                status = main(["bom-cost", "--input", str(source), "--receipt", "local/bom-cost.json",
                               "--csv-output", "local/bom-cost.csv"])
            self.assertEqual(status, 0)
            printed = json.loads(output.getvalue())
            self.assertFalse(printed["eda_access"])
            self.assertEqual(printed["scenario_count"], 3)
            result = json.loads((root / "local/bom-cost.json").read_bytes())
            self.assertEqual(result["schema_version"], "pcb-agent-bom-cost-result/1")
            self.assertEqual(result["result"]["economic"]["items"][0]["selected_part_number"], "NEW")
            csv_text = (root / "local/bom-cost.csv").read_text(encoding="utf-8")
            rows = list(csv.DictReader(io.StringIO(csv_text)))
            self.assertEqual(len(rows), 6)
            summary = next(row for row in rows if row["scenario"] == "economic" and row["row_type"] == "summary")
            item = next(row for row in rows if row["scenario"] == "economic" and row["row_type"] == "item")
            self.assertEqual(summary["total"], "5.00")
            self.assertEqual(item["requires_user_confirmation"], "True")
            self.assertEqual(item["reference"], "'=R1")
            self.assertEqual(item["source"], "' @fixture")
            self.assertEqual(result["result"]["economic"]["items"][0]["reference"], "=R1")

    def test_analyze_command_writes_complete_offline_report(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            with patch("pcb_agent.__main__.Path.cwd", return_value=root), \
                    contextlib.redirect_stdout(io.StringIO()) as output:
                status = main(["analyze", "--input", str(Path(__file__).parents[1] / "examples/pcb-ir-valid.json"),
                               "--receipt", "local/analysis.json"])
            self.assertEqual(status, 0)
            printed = json.loads(output.getvalue())
            self.assertEqual(printed["analysis"], "pcb_ir_validation")
            report = json.loads((root / "local/analysis.json").read_bytes())
            self.assertEqual(report["status"], "valid")
            self.assertFalse(report["eda_access"])
            self.assertEqual(report["design_writes"], 0)

            with patch("pcb_agent.__main__.Path.cwd", return_value=root), \
                    contextlib.redirect_stdout(io.StringIO()) as output:
                status = main(["inventory-csv", "--input", str(root / "local/analysis.json"),
                               "--output", "local/inventory.csv", "--receipt", "local/inventory.json"])
            self.assertEqual(status, 0)
            export = json.loads(output.getvalue())
            self.assertEqual(export["status"], "complete")
            receipt = json.loads((root / "local/inventory.json").read_bytes())
            self.assertEqual(receipt["input_analysis"], "pcb_offline_analysis_report")
            csv_text = (root / "local/inventory.csv").read_text(encoding="utf-8")
            self.assertIn("pcb-agent-inventory/1,Board,1,1,complete", csv_text)

    def test_analyze_pcb_ir_point_distance_from_synthetic_example(self):
        source = Path(__file__).parents[1] / "examples/pcb-ir-measurement.json"
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            with patch("pcb_agent.__main__.Path.cwd", return_value=root), \
                    contextlib.redirect_stdout(io.StringIO()) as output:
                status = main([
                    "analyze", "--input", str(source), "--receipt", "local/point-distance.json",
                    "--board-id", "SYNTHETIC-BOARD", "--point-a", "TRACK-1:end",
                    "--point-b", "VIA-1:center",
                ])
            self.assertEqual(status, 0)
            printed = json.loads(output.getvalue())
            self.assertEqual(printed["distance"], "5")
            self.assertEqual(printed["distance_unit"], "mm")
            self.assertFalse(printed["eda_access"])
            self.assertEqual(printed["design_writes"], 0)

            receipt_path = root / "local/point-distance.json"
            receipt = json.loads(receipt_path.read_bytes())
            self.assertEqual(receipt["schema_version"], "pcb-agent-offline-analysis/1")
            self.assertEqual(receipt["input_origin"]["kind"], "pcb_ir_measurement_points")
            self.assertEqual(receipt["input_origin"]["pcb_ir_board_id"], "SYNTHETIC-BOARD")
            self.assertEqual(receipt["input_origin"]["unit"], "mm")
            self.assertEqual(
                [(point["primitive_id"], point["endpoint"], point["evidence_status"])
                 for point in receipt["input_origin"]["points"]],
                [("TRACK-1", "end", "derived"), ("VIA-1", "center", "derived")],
            )
            self.assertEqual(receipt["result"]["distance"], "5")
            portable_receipt = json.dumps(receipt, ensure_ascii=False)
            self.assertNotIn(str(root), portable_receipt)
            self.assertNotIn(str(source.resolve()), portable_receipt)
            self.assertNotIn("session", portable_receipt.lower())

            with patch("pcb_agent.__main__.Path.cwd", return_value=root), \
                    contextlib.redirect_stdout(io.StringIO()) as reopen_output:
                reopen_status = main([
                    "analyze", "--input", str(receipt_path), "--receipt", "local/reopened.json",
                ])
            self.assertEqual(reopen_status, 0)
            reopened = json.loads((root / "local/reopened.json").read_bytes())
            self.assertEqual(reopened["analysis"], "geometry_point_distance")
            self.assertEqual(reopened["result"]["distance"], receipt["result"]["distance"])
            self.assertEqual(reopened["input_origin"], receipt["input_origin"])

    def test_host_diagnostics_export_and_reopen_keeps_only_sanitized_snapshot(self):
        diagnostic = {
            "schema_version": "pcb-agent-host-diagnostics/1", "generated_at": "2026-12-13T10:00:00Z",
            "status": "complete", "panel": {"active": True, "iframe_origin": "https://extension.example"},
            "kernel": {"authenticated": True},
            "host_transport": {"status": "connected", "transport": "SYS_WebSocket",
                               "evidence": "authenticated_kernel_roundtrip"},
            "cli": {"status": "observed", "connected": True, "version_match": True,
                    "client_version": "4.1.126", "bridge_version": "4.1.126", "mode": "online"},
            "extension_registry": {"status": "observed", "recognized": False, "complete": True,
                                   "session_count": 1, "inspected_sessions": 1,
                                   "dashboard_callback_registered": False},
            "current_project_capture": {"status": "observed", "project_selected": True,
                "current_document_selected": True, "document_type": "pcb", "statistics": {
                    "components": {"status": "observed", "count": 2},
                    "logicalPins": {"status": "unknown"},
                    "physicalPads": {"status": "observed", "count": 4},
                    "nets": {"status": "observed", "count": 1},
                }},
            "eda_access": True, "design_writes": 0, "identity_authenticated": False,
            "project_uuid": "secret-project", "session_id": "secret-session", "project_path": "D:/private/project.eprj3",
        }
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source = root / "host-diagnostics.json"
            source.write_text(json.dumps(diagnostic), encoding="utf-8")
            with patch("pcb_agent.__main__.Path.cwd", return_value=root), \
                    contextlib.redirect_stdout(io.StringIO()) as output:
                status = main(["analyze", "--input", str(source), "--receipt", "local/host-diagnostics.json"])
            self.assertEqual(status, 0)
            summary = json.loads(output.getvalue())
            self.assertEqual(summary["analysis"], "host_diagnostics_report")
            self.assertTrue(summary["eda_access"] is False)
            saved = root / "local" / "host-diagnostics.json"
            receipt = json.loads(saved.read_bytes())
            self.assertTrue(receipt["report_reopened"])
            self.assertEqual(receipt["host_diagnostics"]["host_transport"], {
                "status": "connected", "transport": "SYS_WebSocket",
                "evidence": "authenticated_kernel_roundtrip",
            })
            self.assertEqual(receipt["host_diagnostics"]["current_project_capture"]["statistics"]["physicalPads"]["count"], 4)
            for private in ("project_uuid", "session_id", "project_path", "project.eprj3"):
                self.assertNotIn(private, saved.read_text(encoding="utf-8"))

            with patch("pcb_agent.__main__.Path.cwd", return_value=root), \
                    contextlib.redirect_stdout(io.StringIO()) as reopen_output:
                reopen_status = main(["analyze", "--input", str(saved), "--receipt", "local/host-diagnostics-reopened.json"])
            self.assertEqual(reopen_status, 0)
            reopened_summary = json.loads(reopen_output.getvalue())
            self.assertEqual(reopened_summary["analysis"], "host_diagnostics_report")
            reopened = json.loads((root / "local" / "host-diagnostics-reopened.json").read_bytes())
            self.assertTrue(reopened["report_reopened"])
            self.assertEqual(reopened["host_diagnostics"], receipt["host_diagnostics"])

    def test_inventory_csv_command_writes_csv_and_receipt(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            with patch("pcb_agent.__main__.Path.cwd", return_value=root), \
                    contextlib.redirect_stdout(io.StringIO()) as output:
                status = main(["inventory-csv", "--input", str(Path(__file__).parents[1] / "examples/pcb-ir-valid.json"),
                               "--output", "local/inventory.csv", "--receipt", "local/inventory.json"])
            self.assertEqual(status, 0)
            printed = json.loads(output.getvalue())
            self.assertFalse(printed["eda_access"])
            self.assertEqual(printed["design_writes"], 0)
            csv_text = (root / "local/inventory.csv").read_text(encoding="utf-8")
            self.assertIn("pcb-agent-inventory/1,Board,1,1,complete", csv_text)
            receipt = json.loads((root / "local/inventory.json").read_bytes())
            self.assertEqual(receipt["schema_version"], "pcb-agent-inventory-csv/1")

    def test_capture_summary_drops_private_evidence_references(self):
        result = _sanitize_capture_summary({
            "status": "pass", "comparison_status": "pass",
            "counts": {"components": 2, "pins": 6, "pads": 5, "nets": 2, "no_connects": 1},
            "identity_verified": True, "source_chain_verified": True,
            "library_owner_authenticated": False, "native_save_verified": False,
            "independent_reopen_verified": False,
            "unresolved_library_getters": {"device": 1, "footprint": 2, "symbol": 0},
            "capture_result_sha256": "a" * 64, "input_sha256": "b" * 64,
            "receipt": {"path": "private/session/receipt.json", "session_id": "private"},
        })
        serialized = json.dumps(result, ensure_ascii=False)
        self.assertEqual(result["counts"]["components"], 2)
        self.assertEqual(result["unresolved_library_getters"], {"device": 1, "footprint": 2, "symbol": 0})
        self.assertEqual(len(result["limitations"]), 4)
        self.assertNotIn("private", serialized)
        self.assertNotIn("receipt", result)

    def test_capture_project_writes_sanitized_summary_receipt(self):
        observed = {
            "ok": True, "project": {"uuid": "a" * 32},
            "boards": [{"name": "Board-1", "pcb": {"uuid": "b" * 32},
                        "schematic": {"uuid": "c" * 32, "pages": [{"uuid": "d" * 32}]}}],
        }
        captured = {
            "status": "pass", "comparison_status": "pass",
            "counts": {"components": 2, "pins": 6, "pads": 5, "nets": 2, "no_connects": 1},
            "identity_verified": True, "source_chain_verified": True,
            "library_owner_authenticated": False, "native_save_verified": False,
            "independent_reopen_verified": False,
            "capture_result_sha256": "a" * 64, "input_sha256": "b" * 64,
            "receipt": {"path": "private/session/receipt.json"},
        }
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            payload = json.loads((Path(__file__).parents[1] / "examples/valid-duplicate-pads.json").read_bytes())
            capture_dir = root / "local/capture"
            capture_dir.mkdir(parents=True)
            (capture_dir / "live-capture-comparison-input.json").write_text(json.dumps(payload), encoding="utf-8")
            with patch("pcb_agent.__main__.Path.cwd", return_value=root), \
                    patch("pcb_agent.__main__.FixedRuntime") as runtime_factory, \
                    patch("pcb_agent.__main__.capture_g0", return_value=captured) as capture, \
                    contextlib.redirect_stdout(io.StringIO()) as output:
                runtime_factory.return_value.directory = capture_dir
                runtime_factory.return_value.invoke.return_value = observed
                status = main(["capture-project", "--session", "private-session",
                               "--executable", "lceda-pro.exe", "--receipt", "local/result.json",
                               "--ir-output", "local/project-ir.json"])
            self.assertEqual(status, 0)
            printed = json.loads(output.getvalue())
            receipt = json.loads((root / "local/result.json").read_bytes())
            self.assertEqual(printed["counts"], captured["counts"])
            self.assertEqual(receipt["summary"]["limitations"], printed["limitations"])
            self.assertNotIn("private", json.dumps(receipt, ensure_ascii=False))
            self.assertNotIn("session", json.dumps(receipt, ensure_ascii=False))
            model = json.loads((root / "local/project-ir.json").read_bytes())
            self.assertEqual(model["schema_id"], "pcb-agent-project-ir/1")
            self.assertEqual(len(model["project"]["boards"][0]["components"][0]["pads"]), 5)
            self.assertEqual(len(printed["pcb_ir_sha256"]), 64)
            capture.assert_called_once_with(runtime_factory.return_value, "private-session", {
                "project_uuid": "a" * 32, "board_name": "Board-1", "pcb_uuid": "b" * 32,
                "schematic_uuid": "c" * 32, "page_uuid": "d" * 32,
            }, "live-capture", strict_counts=False)

    def test_capture_target_requires_one_complete_board_without_losing_identity(self):
        value = {
            "ok": True,
            "project": {"uuid": "a" * 32},
            "boards": [{
                "name": "Board-1", "pcb": {"uuid": "b" * 32},
                "schematic": {"uuid": "c" * 32, "pages": [{"uuid": "d" * 32}]},
            }],
        }
        target = _derive_single_capture_target(value)
        self.assertEqual(target["board_name"], "Board-1")
        self.assertEqual(set(target), {"project_uuid", "board_name", "pcb_uuid", "schematic_uuid", "page_uuid"})
        with self.assertRaises(CaptureError) as raised:
            _derive_single_capture_target({**value, "boards": [*value["boards"], value["boards"][0]]})
        self.assertEqual(raised.exception.code, "live_capture_board_ambiguous")

    def test_capture_project_failure_uses_live_capture_schema(self):
        value = {"ok": False, "status": "unavailable", "reason": "No current project"}
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            with patch("pcb_agent.__main__.Path.cwd", return_value=root), \
                    patch("pcb_agent.__main__.FixedRuntime") as runtime_factory, \
                    contextlib.redirect_stdout(io.StringIO()) as output:
                runtime_factory.return_value.invoke.return_value = value
                status = main(["capture-project", "--session", "session-1",
                               "--receipt", "local/capture.json"])
            self.assertEqual(status, 1)
            printed = json.loads(output.getvalue())
            self.assertEqual(printed["reason_code"], "live_capture_project_unavailable")
            self.assertTrue(printed["eda_access"])
            receipt = json.loads((root / "local/capture.json").read_bytes())
            self.assertEqual(receipt["schema_version"], "pcb-agent-cli-live-capture/1")
            self.assertTrue(receipt["read_only"])
            self.assertEqual(receipt["design_writes"], 0)

    def test_observe_sanitizes_environment_and_writes_receipt(self):
        value = {
            "ok": True, "status": "observed", "read_only": True, "version": "4.1.126",
            "is_client": True, "is_jlceda_pro": True,
            "runtime_mode": {"online": True, "half_offline": False, "offline": False, "status": "observed"},
            "current_document": {"uuid": "private"},
            "capabilities": {"pcb_Document.save": True},
        }
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            with patch("pcb_agent.__main__.Path.cwd", return_value=root), \
                    patch("pcb_agent.__main__.FixedRuntime") as runtime_factory, \
                    contextlib.redirect_stdout(io.StringIO()) as output:
                runtime_factory.return_value.invoke.return_value = value
                status = main(["observe", "inspect_environment", "--session", "session-1",
                               "--receipt", "local/observe.json"])
            self.assertEqual(status, 0)
            printed = json.loads(output.getvalue())
            self.assertEqual(printed["capability_count"], 1)
            self.assertFalse(printed["current_document_selected"] is False)
            self.assertNotIn("uuid", printed)
            receipt = json.loads((root / "local/observe.json").read_bytes())
            self.assertEqual(receipt["design_writes"], 0)
            self.assertEqual(receipt["summary"]["status"], "observed")
            runtime_factory.return_value.invoke.assert_called_once_with(
                "inspect_environment", "session-1", {}, allow_read_only_failure=True)

    def test_observe_preserves_read_only_business_unavailable(self):
        value = {"ok": False, "status": "unavailable", "reason": "No current project"}
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            with patch("pcb_agent.__main__.Path.cwd", return_value=root), \
                    patch("pcb_agent.__main__.FixedRuntime") as runtime_factory, \
                    contextlib.redirect_stdout(io.StringIO()) as output:
                runtime_factory.return_value.invoke.return_value = value
                status = main(["observe", "inspect_project", "--session", "session-1",
                               "--receipt", "local/observe.json"])
            self.assertEqual(status, 0)
            self.assertEqual(json.loads(output.getvalue())["status"], "unavailable")


if __name__ == "__main__":
    unittest.main()
