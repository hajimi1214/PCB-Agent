from __future__ import annotations

import contextlib
import io
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from pcb_agent.__main__ import _derive_single_capture_target, main
from pcb_agent.adapters.lceda.g0_capture import CaptureError


class ObserveCommandTests(unittest.TestCase):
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
