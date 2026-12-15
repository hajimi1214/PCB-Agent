from __future__ import annotations

import contextlib
import io
import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from pcb_agent.ipc.launcher import (
    _host_diagnostics_next_step,
    _kernel_start_error_message,
    main,
    read_only_cli_diagnostics,
    sanitized_cli_diagnostics_report,
)
from pcb_agent.__main__ import main as cli_main


class PortableLauncherCliTests(unittest.TestCase):
    def test_cli_diagnostics_preserve_dashboard_callback_registration_boolean(self):
        for callback_registered in (True, False, None, "yes"):
            with self.subTest(callback_registered=callback_registered):
                with patch("pcb_agent.ipc.launcher.OfficialCli") as cli, \
                        patch("pcb_agent.ipc.launcher.observe_unique_user_project", return_value={
                            "status": "unavailable", "read_only": True, "design_writes": 0,
                        }):
                    cli.return_value.read_only_status.return_value = {"connected": True}
                    cli.return_value.read_only_capability_summary.return_value = {
                        "schema_version": "jlc-eda-cli-capabilities/1",
                        "capabilities": {},
                    }
                    cli.return_value.read_only_extension_status.return_value = {
                        "recognized": False,
                        "session_count": 0,
                        "inspected_sessions": 0,
                        "complete": True,
                        "dashboard_callback_registered": callback_registered,
                    }

                    report = read_only_cli_diagnostics("lceda-pro")

                expected = callback_registered if type(callback_registered) is bool else None
                self.assertIs(report["extension_status"]["dashboard_callback_registered"], expected)
                exported = sanitized_cli_diagnostics_report(report)
                self.assertIs(exported["extension_status"]["dashboard_callback_registered"], expected)

    def test_cli_diagnostics_default_callback_registration_is_unknown(self):
        with patch("pcb_agent.ipc.launcher.shutil.which", return_value=None):
            report = read_only_cli_diagnostics()

        self.assertIsNone(report["extension_status"]["dashboard_callback_registered"])

    def test_kernel_port_unavailable_explains_safe_recovery(self):
        message = _kernel_start_error_message("service_port_unavailable")

        self.assertIn("切回该窗口并使用它当前显示的配对码", message)
        self.assertIn("不要终止该进程", message)
        self.assertIn("不要复用该配对码", message)
        self.assertIn("确认自己启动的旧内核已停止后，再重试", message)

    def test_host_check_reopen_guidance_accounts_for_missing_project_or_document(self):
        details = {
            "next_step": "open_panel_diagnostics",
            "current_project_capture": {"project_selected": False, "current_document_selected": False},
        }
        self.assertIn("打开并选中工程", _host_diagnostics_next_step(details))

        details["current_project_capture"] = {"project_selected": True, "current_document_selected": False}
        self.assertIn("选中 PCB 或原理图文档", _host_diagnostics_next_step(details))

        details["current_project_capture"]["current_document_selected"] = True
        self.assertEqual(_host_diagnostics_next_step(details), "打开 PCB-Agent 面板运行宿主诊断")

        details["extension_registry"] = {"dashboard_callback_registered": True}
        details["current_project_capture"]["project_selected"] = False
        self.assertIn("已发现 PCB-Agent Dashboard 回调", _host_diagnostics_next_step(details))

    def test_kicad_bundle_cli_exports_read_only_preview_package_under_local(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            local = root / "local"
            output_dir = local / "bundles"
            output_dir.mkdir(parents=True)
            source = root / "sample.kicad_pcb"
            source.write_text(
                '(kicad_pcb (net 0 "") '
                '(footprint "Resistor_SMD:R_0603" (layer "F.Cu") (at 5 7 0) '
                '(property "Reference" "R1") '
                '(pad "1" smd rect (at 0 0) (size 1 1) (layers "F.Cu"))) '
                '(segment (start 1 2) (end 3 4) (width 0.2) (layer "F.Cu")))',
                encoding="utf-8",
            )
            with patch("pcb_agent.__main__.Path.cwd", return_value=root), \
                    contextlib.redirect_stdout(io.StringIO()) as output:
                status = cli_main([
                    "export-kicad-bundle", "--input", str(source), "--output-dir", "local/bundles",
                ])

            self.assertEqual(status, 0)
            summary = json.loads(output.getvalue())
            self.assertEqual(summary["status"], "complete")
            self.assertEqual(summary["evidence_scope"], "partial_preview")
            self.assertFalse(summary["eda_access"])
            self.assertEqual(summary["design_writes"], 0)
            bundle = Path(summary["bundle_path"])
            self.assertTrue(bundle.parent.samefile(output_dir))
            self.assertEqual({path.name for path in bundle.iterdir()}, {
                "analysis.json", "inventory.csv", "geometry.csv", "pad-details.csv",
                "net-inventory.csv", "pcb-ir-v1.json", "manifest.json",
            })

    def test_bundled_kicad_demo_runs_import_ir_validation_and_bundle_export(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            (root / "local").mkdir()
            with patch("pcb_agent.__main__.Path.cwd", return_value=root), \
                    contextlib.redirect_stdout(io.StringIO()) as output:
                status = cli_main(["demo-kicad-bundle"])

            self.assertEqual(status, 0)
            summary = json.loads(output.getvalue())
            self.assertEqual(summary["status"], "complete")
            self.assertEqual(summary["evidence_scope"], "synthetic_kicad_partial_preview")
            self.assertFalse(summary["eda_access"])
            self.assertEqual(summary["design_writes"], 0)
            bundle = Path(summary["bundle_path"])
            self.assertEqual(bundle.parent.parent, root / "local" / "demo-runs")
            self.assertEqual({path.name for path in bundle.iterdir()}, {
                "analysis.json", "inventory.csv", "geometry.csv", "pad-details.csv",
                "net-inventory.csv", "pcb-ir-v1.json", "manifest.json",
            })

    def test_offline_commands_delegate_without_gui(self):
        commands = (
            ["analyze", "--input", "input.json", "--receipt", "local/result.json"],
            ["geometry-csv", "--input", "board.kicad_pcb", "--output", "local/geometry.csv",
             "--receipt", "local/geometry.json"],
            ["pad-details-csv", "--input", "board.kicad_pcb", "--output", "local/pads.csv",
             "--receipt", "local/pads.json"],
            ["net-inventory-csv", "--input", "board.kicad_pcb", "--output", "local/nets.csv",
             "--receipt", "local/nets.json"],
            ["export-kicad-bundle", "--input", "board.kicad_pcb", "--output-dir", "local/bundles"],
            ["manufacturing-cost", "--input", "quotes.json", "--receipt", "local/manufacturing.json"],
            ["placement-candidates", "--input", "placement.json", "--receipt", "local/placements.json"],
            ["routing-candidates", "--input", "routing.json", "--receipt", "local/routes.json"],
            ["host-check", "--receipt", "local/host-check.json"],
            ["open-panel", "--receipt", "local/open-panel.json"],
            ["panel-check", "--receipt", "local/panel-check.json"],
        )
        with patch("pcb_agent.__main__.main", return_value=7) as cli_main, \
                patch("pcb_agent.ipc.launcher.KernelLauncher") as gui:
            for arguments in commands:
                with self.subTest(command=arguments[0]):
                    cli_main.reset_mock()
                    self.assertEqual(main(arguments), 7)
                    cli_main.assert_called_once_with(arguments)

        gui.assert_not_called()

    def test_fixed_read_only_eda_commands_delegate_without_gui(self):
        commands = (
            ["capture-project", "--session", "session-1", "--receipt", "local/capture.json",
             "--ir-output", "local/project-ir.json"],
            ["observe", "inspect_project", "--session", "session-1", "--receipt", "local/observe.json"],
        )
        with patch("pcb_agent.__main__.main") as cli_main, \
                patch("pcb_agent.ipc.launcher.KernelLauncher") as gui:
            for arguments in commands:
                with self.subTest(command=arguments[0]):
                    cli_main.reset_mock()
                    self.assertEqual(main(arguments), cli_main.return_value)
                    cli_main.assert_called_once_with(arguments)

        gui.assert_not_called()

    def test_self_check_remains_headless_without_importing_tk(self):
        with patch.dict(sys.modules, {"tkinter": None}), \
                patch("pcb_agent.ipc.launcher.KernelLauncher") as gui:
            result = main(["--self-check"])

        self.assertEqual(result, 0)
        gui.assert_not_called()


if __name__ == "__main__":
    unittest.main()
