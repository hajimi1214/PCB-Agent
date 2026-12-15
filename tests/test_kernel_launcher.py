import json
from pathlib import Path
import unittest
from types import SimpleNamespace
from unittest.mock import Mock, patch

from pcb_agent.ipc import launcher
from pcb_agent.ipc.launcher import (KernelRunner, observe_unique_user_project, read_only_cli_diagnostics,
                                   save_cli_diagnostics_report, save_project_observation_report)
from pcb_agent.adapters.lceda.cli import CliError


class FakeServer:
    def __init__(self, **kwargs):
        self.arguments = kwargs
        self.bound_port = 49621 if kwargs["port"] == 0 else kwargs["port"]
        self.pairing_token = "p" * 43

    async def start(self):
        pass

    async def close(self):
        pass


class FakeValue:
    def __init__(self, value=""):
        self.value = value

    def get(self):
        return self.value

    def set(self, value):
        self.value = value


class FakeControl(FakeValue):
    def __init__(self, value=""):
        super().__init__(value)
        self.configurations = []

    def configure(self, **values):
        self.configurations.append(values)


class KernelLauncherTests(unittest.TestCase):
    def test_pcb_ir_inventory_keeps_launcher_csv_contract(self):
        from pcb_agent.core.ir_inventory import pcb_ir_inventory as core_pcb_ir_inventory
        from pcb_agent.core.pcb_ir_v1 import AdapterVersion, build_ir
        from pcb_agent.ipc.launcher import pcb_ir_inventory_csv
        from tests.test_pcb_ir_v1 import project_fixture

        model = build_ir(project_fixture(), AdapterVersion("lceda", "4.1.126", "4.1.126", "1.6.31"))
        inventory = launcher.pcb_ir_inventory(model)

        self.assertIs(launcher.pcb_ir_inventory, core_pcb_ir_inventory)
        self.assertEqual(inventory["physical_pads"], {
            "observed": 2, "expected": 2, "status": "complete",
        })
        self.assertIn("pcb-agent-inventory/1,物理 Pad,2,2,complete\r\n", pcb_ir_inventory_csv(inventory))

    def test_live_capture_updates_analysis_from_background_queue(self):
        instance = launcher.KernelLauncher.__new__(launcher.KernelLauncher)
        instance.background_events = launcher.Queue()
        instance.background_jobs = set()
        instance.eda_executable = FakeValue("C:/EDA/lceda-pro.exe")
        instance.live_capture_button = FakeControl()
        instance.live_capture_status = FakeValue()
        instance.analysis_file = FakeValue()
        instance.analysis_status = FakeValue("模型校验通过")
        instance.analysis_run_button = FakeControl()
        instance._show_analysis_report = Mock()
        instance.notebook = Mock()
        instance.offline_analysis_tab = object()
        report = {
            "status": "captured", "analysis_path": "local/capture/analysis.json",
            "analysis": {"analysis": "native_capture_conversion", "status": "valid"},
            "capture_summary": {
                "comparison_status": "fail", "counts": {"components": 14, "pins": 84,
                    "pads": 96, "nets": 19, "no_connects": 8},
                "unresolved_library_getters": {"device": 1, "footprint": 2, "symbol": 0},
            },
        }
        with patch.object(launcher.threading, "Thread") as thread, \
                patch("pcb_agent.ipc.project_capture.capture_unique_user_project", return_value=report) as capture:
            instance.capture_current_project()
            capture.assert_not_called()
            thread.call_args.kwargs["target"]()
            capture.assert_called_once_with("C:/EDA/lceda-pro.exe")
            instance._show_analysis_report.assert_not_called()
            instance._drain_background_events()
        instance._show_analysis_report.assert_called_once_with(report["analysis"])
        instance.notebook.select.assert_called_once_with(instance.offline_analysis_tab)
        self.assertEqual(instance.analysis_path.as_posix(), "local/capture/analysis.json")
        self.assertNotIn("声明比较 fail", instance.analysis_status.get())
        self.assertIn("Pad 96", instance.live_capture_status.get())
        self.assertIn("本次模型校验 valid；当前声明比较 fail", instance.live_capture_status.get())
        self.assertIn("库查询未解析影响的器件数 Device 1 / Footprint 2 / Symbol 0", instance.live_capture_status.get())
        self.assertEqual(instance.background_jobs, set())
        instance._show_live_capture_analysis({"status": "ambiguous", "reason": "multiple_active_user_sessions"})
        instance._show_analysis_report.assert_called_once()
        self.assertIn("ambiguous", instance.live_capture_status.get())

    def test_reopened_capture_shows_saved_comparison_separately(self):
        instance = launcher.KernelLauncher.__new__(launcher.KernelLauncher)
        instance.analysis_path = Path("capture-report.json")
        instance.analysis_status = FakeValue()
        instance.analysis_results = Mock()
        instance.geometry_tab = object()
        instance.inventory_tab = object()
        instance.ir_pose_tab = object()
        instance.analysis_json_tab = object()
        instance.analysis_export_button = FakeControl()
        instance.analysis_inventory_csv_button = FakeControl()
        instance._display_analysis = Mock()
        instance._display_inventory = Mock()
        instance._display_geometry_preview = Mock()
        instance._display_ir_board_choices = Mock()
        instance._display_ir_pose_preview = Mock()
        instance.ir_distance_source_report = {"status": "valid", "pcb_ir": {}}
        instance.ir_distance_board_select = FakeControl("previous-board")
        instance.ir_distance_point_a_select = FakeControl("previous-point-a")
        instance.ir_distance_point_b_select = FakeControl("previous-point-b")
        instance.ir_distance_button = FakeControl()
        instance.ir_distance_status = FakeValue()
        report = {
            "analysis": "pcb_offline_analysis_report", "status": "valid",
            "error_count": 0, "warning_count": 1,
            "capture_summary": {"status": "fail", "comparison_status": "fail"},
        }

        with patch("pcb_agent.ipc.launcher.analyze_offline_file", return_value=report):
            instance.run_analysis()

        self.assertIn("本次模型校验通过", instance.analysis_status.get())
        self.assertIn("保存时 CLI 声明比较 fail（未重新采集）", instance.analysis_status.get())
        self.assertEqual(instance.analysis_report["capture_summary"]["comparison_status"], "fail")
        self.assertIsNone(instance.ir_distance_source_report)
        self.assertEqual(instance.ir_distance_points, {})
        for control in (instance.ir_distance_board_select, instance.ir_distance_point_a_select,
                        instance.ir_distance_point_b_select):
            self.assertEqual(control.get(), "")
            self.assertEqual(control.configurations, [{"values": (), "state": "disabled"}])
        self.assertEqual(instance.ir_distance_button.configurations, [{"state": "disabled"}])
        instance.analysis_results.select.assert_called_once_with(instance.analysis_json_tab)

    def test_unique_user_session_project_observation_is_read_only_and_sanitized(self):
        client = Mock()
        client.executable = "lceda-pro.exe"
        client._session_id_argument.side_effect = launcher.OfficialCli._session_id_argument
        client.read_only_sessions_value.return_value = [
            {"origin": "cli", "status": "alive", "sessionId": "owned-cli-session"},
            {"origin": "user", "sessionId": 123, "path": "private"},
        ]
        value = {"ok": True, "status": "observed", "read_only": True,
                 "project": {"uuid": "private", "name": "private"},
                 "current_document": {"uuid": "private"}, "boards": [{"name": "private"}],
                 "pcbs": [{"uuid": "private"}], "schematics": [{"uuid": "private"}]}
        runtime = Mock()
        runtime.invoke.return_value = value
        with patch.object(launcher, "OfficialCli", return_value=client), \
                patch.object(launcher, "FixedRuntime", return_value=runtime):
            report = observe_unique_user_project("lceda-pro.exe")

        self.assertEqual(report["status"], "observed")
        self.assertEqual((report["board_count"], report["pcb_count"], report["schematic_count"]), (1, 1, 1))
        self.assertEqual(report["design_writes"], 0)
        self.assertEqual(report["observed_fields"]["project_tree"], "observed")
        self.assertEqual(report["observed_fields"]["components_pins_pads_nets"], "unknown")
        self.assertIn("器件", report["limitation"])
        self.assertNotIn("private", json.dumps(report))
        runtime.invoke.assert_called_once_with("inspect_project", "123", {},
                                               allow_read_only_failure=True)

    def test_project_observation_refuses_no_or_multiple_user_sessions(self):
        for sessions, expected in (
            ([{"origin": "cli", "status": "alive", "sessionId": "cli-session"}], "unavailable"),
            ([{"origin": "user", "sessionId": "one-session"},
              {"origin": "user", "sessionId": "two-session"}], "ambiguous"),
        ):
            with self.subTest(status=expected):
                client = Mock()
                client.executable = "lceda-pro.exe"
                client.read_only_sessions_value.return_value = sessions
                with patch.object(launcher, "OfficialCli", return_value=client), \
                        patch.object(launcher, "FixedRuntime") as runtime:
                    report = observe_unique_user_project("lceda-pro.exe")
                self.assertEqual(report["status"], expected)
                self.assertEqual(report["design_writes"], 0)
                runtime.assert_not_called()

    def test_project_observation_preserves_no_project_business_status(self):
        client = Mock()
        client.executable = "lceda-pro.exe"
        client.read_only_sessions_value.return_value = [
            {"origin": "user", "status": "alive", "sessionId": "active-user-session"},
        ]
        runtime = Mock()
        runtime.invoke.return_value = {"ok": False, "status": "unavailable", "reason": "No current project"}
        with patch.object(launcher, "OfficialCli", return_value=client), \
                patch.object(launcher, "FixedRuntime", return_value=runtime):
            report = observe_unique_user_project("lceda-pro.exe")
        self.assertEqual(report["status"], "unavailable")
        self.assertEqual(report["reason"], "current_project_unavailable")
        self.assertEqual(report["design_writes"], 0)

    def test_cli_diagnostics_export_is_sanitized_and_does_not_overwrite(self):
        report = {
            "status": "observed", "detected": True, "design_writes": 0,
            "doctor": {
                "connected": True, "version_match": True,
                "client_version": "4.1.126", "bridge_version": "4.1.126", "mode": "online",
                "session_id": "private", "project_path": "private",
            },
            "capabilities": {"pcb_Document.save": {"documented": True, "visibility": "public"}},
            "project_observation": {
                "status": "observed", "read_only": True,
                "project_selected": True, "current_document_selected": True,
                "board_count": 1, "pcb_count": 2, "schematic_count": 1,
                "observed_fields": {
                    "project_tree": "observed", "board_pcb_schematic_links": "observed",
                    "components_pins_pads_nets": "unknown", "connectivity": "unknown",
                },
                "limitation": "private runtime details must not be exported",
                "session_id": "private-session", "project_path": "C:/private/project",
            },
            "errors": [],
        }
        import json
        import tempfile
        from pathlib import Path

        with tempfile.TemporaryDirectory() as directory:
            target = Path(directory) / "diagnostics.json"
            save_cli_diagnostics_report(target, report)
            exported = json.loads(target.read_bytes())
            self.assertEqual(exported["design_writes"], 0)
            self.assertNotIn("session_id", json.dumps(exported))
            self.assertNotIn("project_path", json.dumps(exported))
            self.assertNotIn("private runtime", json.dumps(exported))
            self.assertNotIn("private-session", json.dumps(exported))
            self.assertEqual(exported["project_observation"]["board_count"], 1)
            self.assertEqual(exported["project_observation"]["pcb_count"], 2)
            self.assertEqual(exported["project_observation"]["observed_fields"]["connectivity"], "unknown")
            self.assertEqual(exported["capabilities"]["pcb_Document.save"], {"visibility": "public"})
            with self.assertRaises(FileExistsError):
                save_cli_diagnostics_report(target, report)

    def test_project_observation_export_is_sanitized_and_does_not_overwrite(self):
        report = {
            "status": "observed", "read_only": True, "project_selected": True,
            "current_document_selected": True, "board_count": 1, "pcb_count": 1,
            "schematic_count": 1, "observed_fields": {"project_tree": "observed"},
            "limitation": "工程树只读观察", "design_writes": 0,
            "session_id": "private", "project_path": "private",
        }
        import tempfile
        from pathlib import Path

        with tempfile.TemporaryDirectory() as directory:
            target = Path(directory) / "project-observation.json"
            save_project_observation_report(target, report)
            exported = json.loads(target.read_bytes())
            self.assertEqual(exported["schema_version"], "pcb-agent-project-observation-export/1")
            self.assertEqual(exported["board_count"], 1)
            self.assertNotIn("session_id", json.dumps(exported))
            self.assertNotIn("project_path", json.dumps(exported))
            with self.assertRaises(FileExistsError):
                save_project_observation_report(target, report)

    def test_cli_diagnostics_returns_path_free_status_and_capabilities(self):
        status = {
            "connected": True,
            "version_match": True,
            "client_version": "4.1.126.e878aa07",
            "bridge_version": "4.1.126.e878aa07",
            "mode": "online",
        }
        capabilities = {
            "schema_version": "jlc-eda-cli-capabilities/1",
            "source": "installed_cli_api_reference",
            "capabilities": {
                f"capability_{index}": {"documented": True, "visibility": "public"}
                for index in range(6)
            },
        }
        client = Mock()
        client.read_only_status.return_value = status
        client.read_only_capability_summary.return_value = capabilities
        observation = {
            "status": "observed", "read_only": True, "design_writes": 0,
            "board_count": 2, "pcb_count": 1, "schematic_count": 3,
            "observed_fields": {"components_pins_pads_nets": "unknown"},
        }
        with patch.object(launcher, "shutil") as shutil_module, \
                patch.object(launcher, "OfficialCli", return_value=client) as factory, \
                patch.object(launcher, "observe_unique_user_project", return_value=observation) as observe:
            shutil_module.which.return_value = "lceda-pro.exe"
            report = read_only_cli_diagnostics()

        factory.assert_called_once_with("lceda-pro.exe")
        self.assertEqual(report["status"], "observed")
        self.assertTrue(report["detected"])
        self.assertEqual(report["doctor"], status)
        self.assertEqual(len(report["capabilities"]), 6)
        self.assertEqual(report["errors"], [])
        self.assertEqual(report["design_writes"], 0)
        self.assertEqual(report["project_observation"], observation)
        observe.assert_called_once_with("lceda-pro.exe")
        self.assertNotIn("executable", report)

    def test_cli_diagnostics_degrades_to_unknown_when_cli_is_unavailable(self):
        with patch.object(launcher, "shutil") as shutil_module, \
                patch.object(launcher, "OfficialCli", side_effect=CliError("executable_unavailable")):
            shutil_module.which.return_value = "lceda-pro.exe"
            report = read_only_cli_diagnostics()

        self.assertEqual(report["status"], "unknown")
        self.assertFalse(report["detected"])
        self.assertEqual(report["doctor"], None)
        self.assertEqual(report["capabilities"], None)
        self.assertEqual(report["errors"], ["executable_unavailable"])
        self.assertEqual(report["project_observation"]["status"], "unknown")
        self.assertEqual(report["design_writes"], 0)

    def test_background_launcher_operations_update_ui_from_poll_queue(self):
        instance = launcher.KernelLauncher.__new__(launcher.KernelLauncher)
        instance.background_events = launcher.Queue()
        instance.background_jobs = set()
        instance.cli_diagnostics_button = FakeControl()
        instance.cli_diagnostics_status = FakeValue()
        instance.cli_diagnostics_export_button = FakeControl()
        instance.cli_diagnostics_output = FakeValue()
        instance.cli_diagnostics_report = None
        instance.project_observation_button = FakeControl()
        instance.project_observation_export_button = FakeControl()
        instance.project_observation_report = None
        instance.project_observation_status = FakeValue()
        cli_report = {
            "status": "observed", "detected": True, "doctor": {"connected": True},
            "capabilities": {}, "errors": [], "design_writes": 0,
        }
        project_report = {"status": "observed", "board_count": 1, "pcb_count": 1,
                          "schematic_count": 2, "design_writes": 0}
        workers = []

        class FakeThread:
            def __init__(self, *, target, **kwargs):
                self.target = target
                workers.append(self)

            def start(self):
                pass

        with patch.object(launcher.threading, "Thread", FakeThread), \
                patch.object(launcher, "read_only_cli_diagnostics", return_value=cli_report) as cli_operation, \
                patch.object(launcher, "observe_unique_user_project", return_value=project_report) as project_operation:
            launcher.KernelLauncher.query_cli_diagnostics(instance)
            launcher.KernelLauncher.observe_current_project(instance)
            self.assertEqual(instance.cli_diagnostics_button.configurations, [{"state": "disabled"}])
            self.assertEqual(instance.project_observation_button.configurations, [{"state": "disabled"}])
            self.assertIn("正在查询", instance.cli_diagnostics_status.get())
            self.assertIn("正在只读检查", instance.project_observation_status.get())
            cli_operation.assert_not_called()
            project_operation.assert_not_called()

            workers[0].target()
            workers[1].target()
            cli_operation.assert_called_once_with()
            project_operation.assert_called_once_with()
            self.assertIsNone(instance.cli_diagnostics_report)
            self.assertEqual(instance.cli_diagnostics_button.configurations, [{"state": "disabled"}])
            self.assertEqual(instance.project_observation_button.configurations, [{"state": "disabled"}])

            launcher.KernelLauncher._drain_background_events(instance)

            self.assertEqual(instance.cli_diagnostics_button.configurations[-1], {"state": "normal"})
            self.assertEqual(instance.project_observation_button.configurations[-1], {"state": "normal"})
            self.assertIs(instance.cli_diagnostics_report, cli_report)
            self.assertEqual(instance.cli_diagnostics_export_button.configurations[-1], {"state": "normal"})
            self.assertIn("只读诊断完成", instance.cli_diagnostics_status.get())
            self.assertIn("Board 1，PCB 1", instance.project_observation_status.get())
            self.assertEqual(instance.background_jobs, set())

            cli_operation.side_effect = RuntimeError("private")
            launcher.KernelLauncher.query_cli_diagnostics(instance)
            workers[2].target()
            launcher.KernelLauncher._drain_background_events(instance)

        self.assertEqual(instance.cli_diagnostics_button.configurations[-1], {"state": "normal"})
        self.assertIn("未知", instance.cli_diagnostics_status.get())
        self.assertIn("background_operation_failed", instance.cli_diagnostics_report["errors"])

    def test_runner_starts_only_the_model_validation_service(self):
        servers = []

        def make_server(**kwargs):
            server = FakeServer(**kwargs)
            servers.append(server)
            return server

        runner = KernelRunner("https://eda.example", port=0)
        with patch.object(launcher, "KernelServer", side_effect=make_server):
            runner.start()
            event, result = runner.events.get(timeout=5)
            self.assertEqual(event, "ready")
            port, token = result
            runner.stop()
            runner.thread.join(timeout=5)

        self.assertFalse(runner.thread.is_alive())
        self.assertEqual(runner.events.get(timeout=1), ("stopped", None))
        self.assertEqual(port, 49621)
        self.assertEqual(token, "p" * 43)
        self.assertEqual(servers[0].arguments, {"allowed_origins": ["https://eda.example"], "port": 0})
        self.assertFalse(hasattr(servers[0], "native_copy_provider"))
        self.assertTrue(hasattr(launcher, "FixedRuntime"))

    def make_launcher(self, origin):
        instance = launcher.KernelLauncher.__new__(launcher.KernelLauncher)
        instance.runner = None
        instance.token = None
        instance.origin = FakeValue(origin)
        instance.status = FakeValue()
        instance.start_button = FakeControl()
        instance.copy_button = FakeControl()
        instance.stop_button = FakeControl()
        instance.origin_entry = FakeControl()
        return instance

    def test_empty_or_opaque_origin_does_not_start_the_kernel(self):
        for origin, expected in (
            ("", "从插件面板复制当前 IFrame Origin"),
            ("null", "不透明来源"),
        ):
            with self.subTest(origin=origin):
                instance = SimpleNamespace(runner=None, origin=Mock(), status=Mock())
                instance.origin.get.return_value = origin
                with patch.object(launcher, "KernelRunner") as runner_factory:
                    launcher.KernelLauncher.start(instance)

                runner_factory.assert_not_called()
                self.assertIsNone(instance.runner)
                self.assertIn(expected, instance.status.set.call_args.args[0])

    def test_valid_origin_starts_the_existing_kernel_runner(self):
        instance = SimpleNamespace(
            runner=None, origin=Mock(), status=Mock(), token=None,
            start_button=Mock(), copy_button=Mock(), stop_button=Mock(), origin_entry=Mock(),
        )
        instance.origin.get.return_value = "  https://eda.example  "
        runner = SimpleNamespace(start=Mock())
        with patch.object(launcher, "KernelRunner", return_value=runner) as runner_factory:
            launcher.KernelLauncher.start(instance)

        runner_factory.assert_called_once_with("https://eda.example")
        self.assertIs(instance.runner, runner)

    def test_clipboard_failure_shows_manual_token_and_stop_clears_it(self):
        token = "p" * 43
        clipboard = Mock()
        clipboard.clipboard_clear.side_effect = OSError("clipboard unavailable")
        runner = Mock()
        manual_token = FakeValue()
        manual_token_frame = Mock()
        instance = launcher.KernelLauncher.__new__(launcher.KernelLauncher)
        instance.token = token
        instance.closing = False
        instance.root = clipboard
        instance.status = FakeValue()
        instance.manual_token = manual_token
        instance.manual_token_frame = manual_token_frame
        instance.runner = runner
        instance.copy_button = FakeControl()
        instance.stop_button = FakeControl()

        launcher.KernelLauncher.copy_token(instance)

        self.assertEqual(manual_token.get(), token)
        manual_token_frame.grid.assert_called_once()
        self.assertIn("手动复制", instance.status.get())
        clipboard.clipboard_append.assert_not_called()

        launcher.KernelLauncher.stop(instance)

        self.assertIsNone(instance.token)
        self.assertEqual(manual_token.get(), "")
        manual_token_frame.grid_remove.assert_called_once()
        runner.stop.assert_called_once()

if __name__ == "__main__":
    unittest.main()
