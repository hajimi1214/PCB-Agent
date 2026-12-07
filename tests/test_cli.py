import json
import unittest
from decimal import Decimal

from pcb_agent.adapters.lceda.cli import CliError, OfficialCli, parse_envelope
from pcb_agent.core.model import Coordinate2D, EvidenceStatus, Quantity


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

    def test_core_preserves_units_and_unknown_evidence(self):
        point = Coordinate2D(Quantity.create("25.4", "mm"), Quantity.create("0", "mil"), "synthetic", EvidenceStatus.UNKNOWN)
        converted = point.in_unit("mil")
        self.assertEqual(converted.x.value, Decimal("1000"))
        self.assertEqual(converted.status, EvidenceStatus.UNKNOWN)
        with self.assertRaises(ValueError):
            point.x.to("V")


if __name__ == "__main__":
    unittest.main()
