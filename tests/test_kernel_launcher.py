import unittest
from types import SimpleNamespace
from unittest.mock import Mock, patch

from pcb_agent.ipc import launcher
from pcb_agent.ipc.launcher import KernelRunner, read_only_cli_diagnostics, save_cli_diagnostics_report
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


class FakeControl:
    def __init__(self):
        self.configurations = []

    def configure(self, **values):
        self.configurations.append(values)


class KernelLauncherTests(unittest.TestCase):
    def test_cli_diagnostics_export_is_sanitized_and_does_not_overwrite(self):
        report = {
            "status": "observed", "detected": True, "design_writes": 0,
            "doctor": {
                "connected": True, "version_match": True,
                "client_version": "4.1.126", "bridge_version": "4.1.126", "mode": "online",
                "session_id": "private", "project_path": "private",
            },
            "capabilities": {"pcb_Document.save": {"documented": True, "visibility": "public"}},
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
            self.assertEqual(exported["capabilities"]["pcb_Document.save"], {"visibility": "public"})
            with self.assertRaises(FileExistsError):
                save_cli_diagnostics_report(target, report)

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
        with patch.object(launcher, "shutil") as shutil_module, \
                patch.object(launcher, "OfficialCli", return_value=client) as factory:
            shutil_module.which.return_value = "lceda-pro.exe"
            report = read_only_cli_diagnostics()

        factory.assert_called_once_with("lceda-pro.exe")
        self.assertEqual(report["status"], "observed")
        self.assertTrue(report["detected"])
        self.assertEqual(report["doctor"], status)
        self.assertEqual(len(report["capabilities"]), 6)
        self.assertEqual(report["errors"], [])
        self.assertEqual(report["design_writes"], 0)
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
        self.assertEqual(report["design_writes"], 0)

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
        self.assertFalse(hasattr(launcher, "FixedRuntime"))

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
