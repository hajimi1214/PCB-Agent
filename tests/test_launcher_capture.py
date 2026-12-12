from __future__ import annotations

import copy
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import Mock, patch

from pcb_agent.adapters.lceda.cli import OfficialCli
from pcb_agent.ipc import project_capture
from pcb_agent.ipc.launcher import analyze_offline_file, pcb_ir_inventory_csv
from tests.test_g0_runner import synthetic_fixture


class LauncherProjectCaptureTests(unittest.TestCase):
    def test_unique_user_session_capture_is_analyzed_and_kept_local(self):
        target, netlist, pcb_model, schematic_pins, library_bindings = synthetic_fixture()
        payload = {
            "schematic_netlist": netlist,
            "pcb_netlist": copy.deepcopy(netlist),
            "physical_components": pcb_model["snapshot"]["components"],
            "physical_pads": pcb_model["snapshot"]["pads"],
            "schematic_pins": schematic_pins["pins"],
            "library_bindings": library_bindings,
        }
        observed = {
            "ok": True, "project": {"uuid": target["project_uuid"]},
            "boards": [{"name": target["board_name"], "pcb": {"uuid": target["pcb_uuid"]},
                        "schematic": {"uuid": target["schematic_uuid"],
                                      "pages": [{"uuid": target["page_uuid"]}]}}],
        }
        capture_result = {
            "status": "fail", "comparison_status": "fail",
            "counts": {"components": 14, "pins": 84, "pads": 96, "nets": 19, "no_connects": 8},
            "unresolved_library_getters": {"device": 1, "footprint": 2, "symbol": 0},
            "identity_verified": True, "source_chain_verified": True,
            "library_owner_authenticated": False, "native_save_verified": False,
            "independent_reopen_verified": False,
            "capture_result_sha256": "a" * 64, "input_sha256": "b" * 64,
            "receipt": {"path": "private/session/receipt.json"}, "design_writes": 0,
        }

        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            capture_directory = root / "local/launcher-capture/fixture"
            capture_directory.mkdir(parents=True)
            client = Mock()
            client.executable = "lceda-pro.exe"
            client._session_id_argument.side_effect = OfficialCli._session_id_argument
            # The official session list does not promise a status field.
            client.read_only_sessions_value.return_value = [
                {"origin": "cli", "sessionId": "task-owned-session"},
                {"origin": "user", "sessionId": "u" * 32},
            ]
            runtime = Mock()
            runtime.directory = capture_directory
            runtime.invoke.return_value = observed

            def write_capture(_runtime, session, actual_target, prefix, *, strict_counts):
                self.assertEqual(session, "u" * 32)
                self.assertEqual(actual_target, target)
                self.assertEqual(prefix, "live-capture")
                self.assertFalse(strict_counts)
                (capture_directory / "live-capture-comparison-input.json").write_text(
                    json.dumps(payload), encoding="utf-8",
                )
                return capture_result

            with patch("pcb_agent.ipc.project_capture.Path.cwd", return_value=root), \
                    patch.object(project_capture, "OfficialCli", return_value=client), \
                    patch.object(project_capture, "FixedRuntime", return_value=runtime), \
                    patch.object(project_capture, "capture_g0", side_effect=write_capture):
                result = project_capture.capture_unique_user_project()

            self.assertEqual(result["status"], "captured")
            self.assertTrue(result["eda_access"])
            self.assertEqual(result["design_writes"], 0)
            self.assertEqual(result["capture_summary"]["status"], "fail")
            self.assertEqual(result["capture_summary"]["comparison_status"], "fail")
            self.assertEqual(result["analysis"]["status"], "valid")
            self.assertEqual(
                {name: metric["observed"] for name, metric in result["analysis"]["inventory"].items()},
                {"boards": 1, "components": 14, "logical_pins": 84,
                 "physical_pads": 96, "nets": 19, "explicit_nc": 8},
            )
            analysis_path = Path(result["analysis_path"])
            self.assertTrue(analysis_path.is_relative_to(root / "local"))
            self.assertTrue(analysis_path.is_file())
            self.assertNotIn("private", json.dumps(result["capture_summary"]))

            saved = json.loads(analysis_path.read_bytes())
            self.assertFalse(saved["eda_access"])
            self.assertEqual(saved["capture_summary"], result["capture_summary"])
            self.assertNotIn("private", json.dumps(saved["capture_summary"]))

            reopened = analyze_offline_file(analysis_path)
            self.assertEqual(reopened["status"], "valid", reopened.get("diagnostics"))
            self.assertEqual(reopened["capture_summary"]["status"], "fail")
            self.assertEqual(reopened["capture_summary"]["comparison_status"], "fail")
            self.assertEqual(reopened["capture_summary"]["counts"], result["capture_summary"]["counts"])
            self.assertEqual(reopened["capture_summary"]["unresolved_library_getters"], {
                "device": 1, "footprint": 2, "symbol": 0,
            })
            self.assertEqual(
                reopened["inventory"]["physical_pads"]["observed"],
                result["analysis"]["inventory"]["physical_pads"]["observed"],
            )
            csv_text = pcb_ir_inventory_csv(reopened["inventory"])
            self.assertIn("pcb-agent-inventory/1,物理 Pad,96,UNKNOWN,partial", csv_text)
            runtime.invoke.assert_called_once_with("inspect_project", "u" * 32, {}, allow_read_only_failure=True)

    def test_no_or_multiple_user_sessions_do_not_start_runtime(self):
        for sessions, expected_status, expected_reason in (
            ([{"origin": "cli", "sessionId": "task-owned-session"}],
             "unavailable", "no_active_user_session"),
            ([{"origin": "user", "sessionId": "u" * 32},
              {"origin": "user", "sessionId": "v" * 32}],
             "ambiguous", "multiple_active_user_sessions"),
        ):
            with self.subTest(status=expected_status):
                client = Mock()
                client.read_only_sessions_value.return_value = sessions
                with patch.object(project_capture, "OfficialCli", return_value=client), \
                        patch.object(project_capture, "FixedRuntime") as runtime:
                    result = project_capture.capture_unique_user_project()

                self.assertEqual(result["status"], expected_status)
                self.assertEqual(result["reason"], expected_reason)
                self.assertTrue(result["eda_access"])
                self.assertEqual(result["design_writes"], 0)
                runtime.assert_not_called()


if __name__ == "__main__":
    unittest.main()
