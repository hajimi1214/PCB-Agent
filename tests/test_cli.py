import json
from pathlib import Path
import subprocess
import tempfile
import unittest
from decimal import Decimal
from unittest.mock import patch

from pcb_agent.adapters.lceda.cli import CliError, OfficialCli, parse_envelope
from pcb_agent.core.model import Coordinate2D, EvidenceStatus, Quantity
from pcb_agent.__main__ import _read_comparison_input, _write_new_local, main
from pcb_agent.adapters.lceda.g0_capture import canonical_sha256
import contextlib
import io


class CliContractTests(unittest.TestCase):
    def test_envelope_requires_boolean_ok_and_explicit_value(self):
        for raw in (b'{"ok":1,"value":{}}', b'{"ok":false,"value":{}}', b'{"ok":true}', b'{}'):
            with self.subTest(raw=raw), self.assertRaises(CliError):
                parse_envelope(raw)
        self.assertIs(parse_envelope(b'{"ok":true,"value":false}')["value"], False)

    def test_duplicate_keys_nonfinite_and_incomplete_json_are_rejected(self):
        for raw in (b'{"ok":true,"ok":false,"value":{}}', b'{"ok":true,"value":NaN}',
                    b'{"ok":true,"value":1e999}', b'{"ok":true,"value":{'):
            with self.subTest(raw=raw), self.assertRaises(CliError):
                parse_envelope(raw)

    def test_transport_has_no_arbitrary_command_or_shell_wrapper(self):
        for path in ("cli.cmd", "cli.bat", "cli.ps1"):
            with self.assertRaises(CliError):
                OfficialCli(path)
        client = OfficialCli("synthetic-cli.exe")
        with self.assertRaises(CliError):
            client._run_readonly(["invoke", "--code", "arbitrary"])
        with self.assertRaises(CliError):
            client.documentation("api", "PCB_Document", "save --extra")
        with self.assertRaises(CliError) as raised:
            client._run_readonly(["open", "--path", "ignored.eprj3"])
        self.assertEqual(raised.exception.code, "command_not_allowlisted")

    def test_read_only_status_normalizes_whitelisted_cli_facts(self):
        client = OfficialCli("synthetic-cli.exe")
        with patch.object(client, "doctor", return_value={"ok": True, "value": {
                "endpoint": "private-endpoint", "connected": True, "versionMatch": True,
                "bridgeVersion": "4.1.126.e878aa07", "resultChannel": True,
        }}), patch.object(client, "help", return_value={"ok": True, "value": {
                "format": "text", "first_line": "JLCEDA Pro 4.1.126.e878aa07", "text": "help"}}), \
                patch.object(client, "run_mode", return_value="online"):
            status = client.read_only_status()
        self.assertEqual(status, {
            "connected": True, "version_match": True,
            "client_version": "4.1.126.e878aa07",
            "bridge_version": "4.1.126.e878aa07", "mode": "online",
        })
        self.assertNotIn("endpoint", status)

    def test_read_only_capability_summary_queries_only_fixed_methods_and_discards_docs(self):
        client = OfficialCli("synthetic-cli.exe")
        responses = {
            ("PCB_Layer", "getStackup"): {"title": "stack", "visibility": "beta", "remarks": "private"},
            ("PCB_Net", "getNetLength"): {"title": "net length", "visibility": "public", "remarks": "private"},
            ("SCH_ManufactureData", "getBomFile"): {"title": "bom", "visibility": "beta", "example": "private"},
            ("PCB_ManufactureData", "getBomFile"): {"title": "bom", "visibility": "beta"},
            ("PCB_ManufactureData", "getNetlistFile"): {"title": "netlist", "visibility": "beta"},
            ("SCH_SourcePrimitiveComponent", "get"): {"title": "component", "visibility": "public"},
        }
        with patch.object(client, "documentation", side_effect=lambda _kind, cls, method:
                          {"ok": True, "value": responses[(cls, method)]}) as documented:
            summary = client.read_only_capability_summary()

        self.assertEqual(summary["schema_version"], "jlc-eda-cli-capabilities/1")
        self.assertEqual(summary["source"], "installed_cli_api_reference")
        self.assertEqual(summary["capabilities"], {
            "pcb_stackup_read": {"documented": True, "visibility": "beta"},
            "pcb_net_length_read": {"documented": True, "visibility": "public"},
            "schematic_bom_export": {"documented": True, "visibility": "beta"},
            "pcb_bom_export": {"documented": True, "visibility": "beta"},
            "pcb_netlist_export": {"documented": True, "visibility": "beta"},
            "schematic_source_component_get": {"documented": True, "visibility": "public"},
        })
        self.assertEqual(documented.call_count, 6)
        self.assertNotIn("private", str(summary))

    def test_read_only_capability_summary_keeps_malformed_docs_unknown_as_failure(self):
        client = OfficialCli("synthetic-cli.exe")
        with patch.object(client, "documentation", return_value={"ok": True, "value": {"title": "", "visibility": "public"}}):
            with self.assertRaises(CliError) as raised:
                client.read_only_capability_summary()
        self.assertEqual(raised.exception.code, "invalid_capability_documentation")

    def test_read_only_extension_status_detects_registration_without_returning_session_data(self):
        client = OfficialCli("synthetic-cli.exe")
        sessions = [
            {"sessionId": "cli-session-1", "path": "private/project.eprj3", "title": "private title"},
            {"sessionId": 7, "path": "another/private/project.eprj3", "title": "another title"},
        ]
        responses = {
            "cli-session-1": {"ok": True, "value": [{"extensionUuid": "fc2772281b9343f9ad5a1fdcf366c810",
                                                       "registerFn": "openDashboard"}]},
            "7": {"ok": True, "value": [{"extensionUuid": "another-extension"}]},
        }
        with patch.object(client, "read_only_sessions_value", return_value=sessions), \
                patch.object(client, "functions_for_session", side_effect=lambda value: responses[str(value)]) as functions:
            status = client.read_only_extension_status()

        self.assertEqual(status, {
            "recognized": True, "dashboard_callback_registered": True,
            "session_count": 2, "inspected_sessions": 2, "complete": True,
        })
        self.assertEqual({call.args[0] for call in functions.call_args_list}, {"cli-session-1", "7"})
        self.assertNotIn("path", status)
        self.assertNotIn("sessionId", status)
        self.assertNotIn("private title", str(status))

    def test_read_only_extension_status_reports_dashboard_callback_only_with_registered_extension(self):
        client = OfficialCli("synthetic-cli.exe")
        sessions = [{"sessionId": "session-1"}]
        responses = [
            {"ok": True, "value": [{"extensionUuid": "fc2772281b9343f9ad5a1fdcf366c810",
                                     "registerFn": "openDashboard"}]},
            {"ok": True, "value": [{"extensionUuid": "fc2772281b9343f9ad5a1fdcf366c810",
                                     "registerFn": "someOtherCallback"}]},
            CliError("cli_timeout"),
        ]
        for response, expected in zip(responses, (True, False, None)):
            with self.subTest(expected=expected), \
                    patch.object(client, "read_only_sessions_value", return_value=sessions), \
                    patch.object(client, "functions_for_session", side_effect=[response]):
                status = client.read_only_extension_status()
            self.assertEqual(status["dashboard_callback_registered"], expected)

    def test_read_only_extension_status_does_not_join_uuid_and_callback_from_separate_items(self):
        client = OfficialCli("synthetic-cli.exe")
        sessions = [{"sessionId": "session-1"}]
        response = {"ok": True, "value": [
            {"extensionUuid": "fc2772281b9343f9ad5a1fdcf366c810", "registerFn": "otherCallback"},
            {"extensionUuid": "another-extension", "registerFn": "openDashboard"},
        ]}
        with patch.object(client, "read_only_sessions_value", return_value=sessions), \
                patch.object(client, "functions_for_session", return_value=response):
            status = client.read_only_extension_status()

        self.assertTrue(status["recognized"])
        self.assertTrue(status["complete"])
        self.assertFalse(status["dashboard_callback_registered"])

    def test_read_only_extension_status_keeps_ambiguous_registration_shape_unknown(self):
        client = OfficialCli("synthetic-cli.exe")
        sessions = [{"sessionId": "session-1"}]
        response = {"ok": True, "value": [
            {"extensionUuid": "fc2772281b9343f9ad5a1fdcf366c810", "registerFn": "otherCallback"},
            "openDashboard",
        ]}
        with patch.object(client, "read_only_sessions_value", return_value=sessions), \
                patch.object(client, "functions_for_session", return_value=response):
            status = client.read_only_extension_status()

        self.assertTrue(status["recognized"])
        self.assertTrue(status["complete"])
        self.assertIsNone(status["dashboard_callback_registered"])

    def test_read_only_extension_status_reports_empty_session_inventory(self):
        client = OfficialCli("synthetic-cli.exe")
        with patch.object(client, "read_only_sessions_value", return_value=[]), \
                patch.object(client, "functions_for_session") as functions:
            status = client.read_only_extension_status()

        self.assertEqual(status, {
            "recognized": False, "dashboard_callback_registered": False,
            "session_count": 0, "inspected_sessions": 0, "complete": True,
        })
        functions.assert_not_called()

    def test_read_only_extension_status_skips_closed_sessions(self):
        client = OfficialCli("synthetic-cli.exe")
        sessions = [{"sessionId": "active-session", "status": "active"}]
        sessions.extend({
            "sessionId": f"closed-session-{index}",
            "status": "closed",
            "functions": [{"extensionUuid": "fc2772281b9343f9ad5a1fdcf366c810"}],
        } for index in range(8))
        with patch.object(client, "read_only_sessions_value", return_value=sessions), \
                patch.object(client, "functions_for_session", return_value={"ok": True, "value": []}) as functions:
            status = client.read_only_extension_status()

        self.assertEqual(status, {
            "recognized": False, "dashboard_callback_registered": False,
            "session_count": 9, "inspected_sessions": 1, "complete": True,
        })
        functions.assert_called_once_with("active-session")

    def test_extension_status_command_exports_only_registration_summary(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            receipt_path = root / "local/extension-status.json"
            with patch("pcb_agent.__main__.OfficialCli") as cli_class, \
                    patch("pcb_agent.__main__.Path.cwd", return_value=root), \
                    contextlib.redirect_stdout(io.StringIO()) as output:
                cli_class.return_value.read_only_extension_status.return_value = {
                    "recognized": False, "session_count": 2, "inspected_sessions": 1, "complete": True,
                }
                status = main(["extension-status", "--executable", "lceda-pro.exe",
                               "--receipt", "local/extension-status.json"])

            printed = json.loads(output.getvalue())
            receipt = json.loads(receipt_path.read_text(encoding="utf-8"))
            self.assertEqual(status, 0)
            self.assertEqual(printed["recognized"], False)
            self.assertEqual(receipt["schema_version"], "pcb-agent-cli-extension-status/1")
            self.assertEqual(receipt["status"], "observed")
            self.assertEqual(receipt["scope"],
                             "cli_session_function_registration_only_not_panel_or_project_validation")
            self.assertNotIn("sessionId", json.dumps(receipt))
            self.assertEqual(receipt["design_writes"], 0)

    def test_read_only_extension_status_keeps_bad_ids_and_cli_failures_unknown(self):
        client = OfficialCli("synthetic-cli.exe")
        sessions = [
            {"sessionId": "--help", "path": "private/a.eprj3"},
            {"sessionId": "valid-session", "path": "private/b.eprj3"},
        ]
        with patch.object(client, "read_only_sessions_value", return_value=sessions), \
                patch.object(client, "functions_for_session", side_effect=CliError("cli_timeout")) as functions:
            status = client.read_only_extension_status()

        self.assertEqual(status, {
            "recognized": None, "dashboard_callback_registered": None,
            "session_count": 2, "inspected_sessions": 1, "complete": False,
        })
        functions.assert_called_once_with("valid-session")

    def test_read_only_extension_status_caps_cli_session_queries_at_eight(self):
        client = OfficialCli("synthetic-cli.exe")
        sessions = [{"sessionId": f"session-{index}"} for index in range(9)]
        with patch.object(client, "read_only_sessions_value", return_value=sessions), \
                patch.object(client, "functions_for_session", return_value={"ok": True, "value": []}) as functions:
            status = client.read_only_extension_status()

        self.assertEqual(status, {
            "recognized": False, "dashboard_callback_registered": None,
            "session_count": 9, "inspected_sessions": 8, "complete": False,
        })
        self.assertEqual(functions.call_count, 8)

    def test_help_parses_plain_text_with_fixed_read_only_process_contract(self):
        class FakeProcess:
            def __init__(self):
                self.stdout = io.BytesIO(b"JLCEDA Pro 4.1.126.e878aa07\r\n\r\nUsage:\r\n  lceda-pro <command>\r\n")
                self.stderr = io.BytesIO()
                self.wait_timeout = None

            def wait(self, timeout):
                self.wait_timeout = timeout
                return 0

            def kill(self):
                raise AssertionError("help process should not be killed")

        process = FakeProcess()
        client = OfficialCli("lceda-pro.exe", timeout=7)
        with patch("pcb_agent.adapters.lceda.cli.subprocess.Popen", return_value=process) as popen:
            result = client.help()

        popen.assert_called_once()
        command = popen.call_args.args[0]
        kwargs = popen.call_args.kwargs
        self.assertEqual(command, ["lceda-pro.exe", "--help"])
        self.assertIs(kwargs["shell"], False)
        self.assertIs(kwargs["stdin"], subprocess.DEVNULL)
        self.assertIs(kwargs["stdout"], subprocess.PIPE)
        self.assertIs(kwargs["stderr"], subprocess.PIPE)
        self.assertEqual(process.wait_timeout, 7)
        self.assertEqual(result["value"]["format"], "text")
        self.assertEqual(result["value"]["first_line"], "JLCEDA Pro 4.1.126.e878aa07")
        self.assertIn("Usage:", result["value"]["text"])

    def test_help_rejects_output_over_two_mebibytes(self):
        class FakeProcess:
            def __init__(self):
                self.stdout = io.BytesIO(b"JLCEDA Pro 4.1.126\n" + b"x" * (2 * 1024 * 1024))
                self.stderr = io.BytesIO()

            def wait(self, timeout):
                return 0

            def kill(self):
                pass

        with patch("pcb_agent.adapters.lceda.cli.subprocess.Popen", return_value=FakeProcess()):
            with self.assertRaises(CliError) as raised:
                OfficialCli("lceda-pro.exe").help()
        self.assertEqual(raised.exception.code, "output_limit_exceeded")

    def test_mode_query_is_allowlisted_and_unknown_modes_are_not_guessed(self):
        client = OfficialCli("synthetic-cli.exe")
        for raw, expected in (("ONLINE", "online"), ("HALF_OFFLINE", "half_offline"),
                              ("FUTURE", "unknown")):
            with self.subTest(raw=raw), patch.object(
                    client, "_run_readonly", return_value={"ok": True, "value": {"mode": raw}}) as run:
                self.assertEqual(client.run_mode(), expected)
                run.assert_called_once_with(["mode", "query"])
        with self.assertRaises(CliError) as raised:
            client._run_readonly(["mode", "switch", "offline"])
        self.assertEqual(raised.exception.code, "command_not_allowlisted")

    def test_core_preserves_units_and_unknown_evidence(self):
        point = Coordinate2D(Quantity.create("25.4", "mm"), Quantity.create("0", "mil"), "synthetic", EvidenceStatus.UNKNOWN)
        converted = point.in_unit("mil")
        self.assertEqual(converted.x.value, Decimal("1000"))
        self.assertEqual(converted.status, EvidenceStatus.UNKNOWN)
        with self.assertRaises(ValueError):
            point.x.to("V")

    def test_comparison_input_rejects_duplicate_nonfinite_deep_and_wrong_shapes(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "input.json"
            for raw in (b'{"schematic_netlist":{},"schematic_netlist":{}}',
                        b'{"x":NaN}', b'{"x":' + b'[' * 70 + b'0' + b']' * 70 + b'}', b'{"x":[]}'):
                path.write_bytes(raw)
                with self.subTest(raw=raw[:16]), self.assertRaises(ValueError):
                    _read_comparison_input(path)

    def test_evidence_writer_rejects_symlinked_output_parent(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "local").mkdir()
            outside = root / "outside"
            outside.mkdir()
            try:
                (root / "local" / "linked").symlink_to(outside, target_is_directory=True)
            except (OSError, NotImplementedError):
                self.skipTest("Symlink creation is unavailable to this test account.")
            with patch("pcb_agent.__main__.Path.cwd", return_value=root):
                with self.assertRaises(ValueError):
                    _write_new_local(Path("local/linked/escape.json"), {"ok": True})
            self.assertEqual(list(outside.iterdir()), [])

    def test_cli_audit_binds_exact_query_to_parsed_envelope_and_validation_failure(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            response = {"ok": True, "value": {"connected": True, "versionMatch": True, "resultChannel": True}}
            with patch("pcb_agent.__main__.Path.cwd", return_value=root), \
                    patch.object(OfficialCli, "doctor", return_value=response), \
                    contextlib.redirect_stdout(io.StringIO()):
                status = main(["doctor", "--executable", "synthetic-cli.exe", "--receipt", "local/doctor.json"])
            self.assertEqual(status, 0)
            audit = json.loads((root / "local/doctor.json").read_bytes())
            self.assertEqual(audit["envelope"], response)
            self.assertEqual(audit["envelope_canonical_sha256"], canonical_sha256(response))
            self.assertFalse(audit["raw_transport_bytes_preserved"])
            with patch("pcb_agent.__main__.Path.cwd", return_value=root), \
                    patch.object(OfficialCli, "doctor", return_value={"ok": True, "value": []}), \
                    contextlib.redirect_stdout(io.StringIO()):
                status = main(["doctor", "--executable", "synthetic-cli.exe", "--receipt", "local/invalid.json"])
            self.assertEqual(status, 2)
            audit = json.loads((root / "local/invalid.json").read_bytes())
            self.assertEqual(audit["reason_code"], "invalid_doctor_business_value")
            self.assertEqual(audit["envelope"]["value"], [])

    def test_cli_documentation_audit_records_query_without_printing_raw_value(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            response = {"ok": True, "value": {"private_response_field": "local-only-test"}}
            with patch("pcb_agent.__main__.Path.cwd", return_value=root), \
                    patch.object(OfficialCli, "documentation", return_value=response) as documented, \
                    contextlib.redirect_stdout(io.StringIO()) as output:
                status = main(["doc", "api", "--class-name", "PCB_Document", "--method-name", "save",
                               "--executable", "synthetic-cli.exe", "--receipt", "local/doc.json"])
            self.assertEqual(status, 0)
            documented.assert_called_once_with("api", "PCB_Document", "save")
            self.assertNotIn("local-only-test", output.getvalue())
            audit = json.loads((root / "local/doc.json").read_bytes())
            self.assertEqual(audit["query"], {"kind": "api", "class_name": "PCB_Document", "method_name": "save"})

    def test_capabilities_command_reports_fixed_read_only_summary(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            capability_summary = {
                "schema_version": "jlc-eda-cli-capabilities/1",
                "source": "installed_cli_api_reference",
                "capabilities": {
                    "pcb_stackup_read": {"documented": True, "visibility": "beta"},
                    "pcb_net_length_read": {"documented": True, "visibility": "public"},
                },
            }
            with patch("pcb_agent.__main__.Path.cwd", return_value=root), \
                    patch.object(OfficialCli, "read_only_capability_summary", return_value=capability_summary), \
                    contextlib.redirect_stdout(io.StringIO()) as output:
                status = main(["capabilities", "--executable", "synthetic-cli.exe",
                               "--receipt", "local/capabilities.json"])
            self.assertEqual(status, 0)
            printed = json.loads(output.getvalue())
            self.assertEqual(printed["capability_count"], 2)
            self.assertEqual(printed["design_writes"], 0)
            audit = json.loads((root / "local/capabilities.json").read_bytes())
            self.assertEqual(audit["query"], {"scope": "fixed_read_only_api_capabilities"})
            self.assertEqual(audit["envelope"]["value"], capability_summary)
            self.assertEqual(audit["design_writes"], 0)

    def test_evidence_writer_rejects_overwrite_and_nonlocal_destination(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            with patch("pcb_agent.__main__.Path.cwd", return_value=root):
                _write_new_local(Path("local/evidence.json"), {"first": True})
                with self.assertRaises(FileExistsError):
                    _write_new_local(Path("local/evidence.json"), {"first": False})
                with self.assertRaises(ValueError):
                    _write_new_local(Path("public.json"), {"first": False})
            self.assertEqual(json.loads((root / "local/evidence.json").read_bytes()), {"first": True})


if __name__ == "__main__":
    unittest.main()
