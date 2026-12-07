"""Real CLI path-boundary checks using Windows 8.3 aliases; no EDA starts."""
from __future__ import annotations

import contextlib
import ctypes
import importlib.util
import io
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch


@unittest.skipUnless(os.name == "nt", "Windows 8.3 path aliases are platform-specific")
class WindowsPathAliasTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory(prefix="pcb-agent-path-alias-")
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name).resolve(strict=True)
        self.workspace = self.root / "workspace with a deliberately long name"
        (self.workspace / "local").mkdir(parents=True)
        (self.workspace / "tools").mkdir()
        # Redirect only the script location. Production _workspace() and all
        # input/output boundary checks still execute unchanged.
        (self.workspace / "tools" / "run_g0_regression.py").touch()
        self.alias = self._short_path(self.workspace)
        if self.alias == self.workspace:
            self.skipTest("This Windows volume does not provide a distinct 8.3 path alias")
        self.assertEqual(self.alias.resolve(strict=True), self.workspace)
        self.target = {"project_uuid": "a" * 32, "board_name": "synthetic-alias",
                       "pcb_uuid": "b" * 32, "schematic_uuid": "c" * 32,
                       "page_uuid": "d" * 32}
        (self.workspace / "local" / "target.json").write_text(
            json.dumps(self.target), encoding="utf-8")
        (self.root / "external.json").write_text("{}", encoding="utf-8")
        (self.workspace / "local" / "existing-evidence").mkdir()
        script = Path(__file__).resolve().parents[1] / "tools" / "run_g0_regression.py"
        spec = importlib.util.spec_from_file_location("g0_cli_windows_alias", script)
        self.tool = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(self.tool)

    def _short_path(self, path: Path) -> Path:
        from ctypes import wintypes

        kernel = ctypes.WinDLL("kernel32", use_last_error=True)
        get_short_path = kernel.GetShortPathNameW
        get_short_path.argtypes = [wintypes.LPCWSTR, wintypes.LPWSTR, wintypes.DWORD]
        get_short_path.restype = wintypes.DWORD
        required = get_short_path(str(path), None, 0)
        if not required:
            self.skipTest("GetShortPathNameW is unavailable for the temporary fixture "
                          f"(Windows error {ctypes.get_last_error()})")
        buffer = ctypes.create_unicode_buffer(required)
        written = get_short_path(str(path), buffer, required)
        if not written or written >= required:
            self.skipTest("GetShortPathNameW could not retrieve the temporary fixture alias "
                          f"(Windows error {ctypes.get_last_error()})")
        return Path(buffer.value)

    def _invoke(self, target: Path, output: Path):
        arguments = ["--executable", "unused.exe", "--session", "SYNTHETIC-SESSION",
                     "--target", str(target), "--output", str(output)]
        stdout = io.StringIO()
        # The CLI performs real parsing, target reads and path checks. Only the
        # EDA execution boundary is replaced, so no native process can start.
        with patch.object(self.tool, "__file__", str(self.alias / "tools" / "run_g0_regression.py")), \
                patch.object(sys, "path", sys.path.copy()), \
                patch("pcb_agent.adapters.lceda.runtime.FixedRuntime") as runtime, \
                patch("pcb_agent.adapters.lceda.g0_runner.capture_g0", return_value={"status": "pass"}) as capture, \
                contextlib.redirect_stdout(stdout):
            result = self.tool.main(arguments)
        return result, json.loads(stdout.getvalue()), runtime, capture

    def test_alias_local_target_reaches_capture_with_canonical_workspace(self):
        output = self.alias / "local" / "new-evidence"
        code, receipt, runtime, capture = self._invoke(self.alias / "local" / "target.json", output)
        self.assertEqual(code, 0)
        self.assertEqual(receipt, {"status": "pass"})
        runtime.assert_called_once()
        runtime.return_value.persist.assert_called_once_with("target-identity.json", self.target)
        capture.assert_called_once()
        self.assertEqual(capture.call_args.args[0], runtime.return_value)
        self.assertEqual(capture.call_args.args[1:3], ("SYNTHETIC-SESSION", self.target))
        self.assertFalse(output.exists())

    def test_alias_does_not_admit_external_target_or_dispatch(self):
        output = self.alias / "local" / "external-rejected"
        code, receipt, runtime, capture = self._invoke(self.alias / ".." / "external.json", output)
        self.assertEqual(code, 2)
        self.assertEqual(receipt["reason_code"], "target_must_be_under_local")
        self.assertEqual(receipt["design_writes"], 0)
        runtime.assert_not_called()
        capture.assert_not_called()
        self.assertFalse(output.exists())

    def test_alias_existing_output_is_rejected_before_dispatch(self):
        output = self.alias / "local" / "existing-evidence"
        code, receipt, runtime, capture = self._invoke(self.alias / "local" / "target.json", output)
        self.assertEqual(code, 2)
        self.assertEqual(receipt["reason_code"], "output_directory_must_be_new")
        self.assertEqual(receipt["design_writes"], 0)
        runtime.assert_not_called()
        capture.assert_not_called()
        self.assertTrue(output.is_dir())
        self.assertEqual(list(output.iterdir()), [])


if __name__ == "__main__":
    unittest.main()
