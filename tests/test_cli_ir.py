from __future__ import annotations

import contextlib
import hashlib
import io
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from pcb_agent.__main__ import main


EXAMPLE = Path(__file__).resolve().parents[1] / "examples/pcb-ir-valid.json"


class IrValidationCliTests(unittest.TestCase):
    def test_validation_creates_a_timestamped_local_receipt_when_none_is_given(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            with patch("pcb_agent.__main__.Path.cwd", return_value=root), \
                    patch("pcb_agent.__main__.OfficialCli") as cli, \
                    contextlib.redirect_stdout(io.StringIO()) as output:
                status = main(["validate-ir", "--input", str(EXAMPLE)])

            cli.assert_not_called()
            summary = json.loads(output.getvalue())
            receipt_path = root / summary["receipt_path"]
            self.assertEqual(status, 0)
            self.assertEqual(summary["status"], "valid")
            self.assertEqual(receipt_path.parent, root / "local/ir-validation")
            self.assertTrue(receipt_path.is_file())
            self.assertEqual(json.loads(receipt_path.read_bytes())["status"], "valid")

    def test_offline_validation_reports_diagnostics_and_writes_only_new_local_receipts(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            invalid = json.loads(EXAMPLE.read_bytes())
            invalid["adapter"]["adapter_id"] = "different-synthetic-adapter"
            invalid_path = root / "invalid.json"
            invalid_path.write_text(json.dumps(invalid), encoding="utf-8")
            malformed_path = root / "malformed.json"
            malformed_path.write_text("{}", encoding="utf-8")

            def invoke(source, destination):
                with patch("pcb_agent.__main__.Path.cwd", return_value=root), \
                        patch("pcb_agent.__main__.OfficialCli") as cli, \
                        contextlib.redirect_stdout(io.StringIO()) as output:
                    status = main(["validate-ir", "--input", str(source), "--receipt", destination])
                cli.assert_not_called()
                return status, json.loads(output.getvalue())

            for source, name, exit_code, expected_status in (
                (EXAMPLE, "valid", 0, "valid"),
                (invalid_path, "invalid", 1, "invalid"),
                (malformed_path, "malformed", 2, "unknown"),
            ):
                with self.subTest(status=expected_status):
                    status, summary = invoke(source, f"local/{name}.json")
                    receipt_path = root / f"local/{name}.json"
                    receipt = json.loads(receipt_path.read_bytes())
                    self.assertEqual(status, exit_code)
                    self.assertEqual(summary["status"], expected_status)
                    self.assertEqual(receipt["status"], expected_status)
                    self.assertEqual(receipt["input_sha256"], hashlib.sha256(source.read_bytes()).hexdigest())
                    self.assertEqual(summary["receipt_sha256"], hashlib.sha256(receipt_path.read_bytes()).hexdigest())
                    for value in (summary, receipt):
                        self.assertFalse(value["eda_access"])
                        self.assertFalse(value["input_project_identity_authenticated"])
                        self.assertEqual(value["design_writes"], 0)
                    if expected_status == "invalid":
                        self.assertGreater(receipt["error_count"], 0)
                        self.assertIn("adapter_identity_mismatch", {row["code"] for row in receipt["diagnostics"]})
                        self.assertEqual(summary["diagnostics"], receipt["diagnostics"])
                    elif expected_status == "valid":
                        self.assertEqual(receipt["error_count"], 0)
                    else:
                        self.assertEqual(receipt["reason_code"], "pcb_ir_v1_decode_failed")

            preserved = (root / "local/valid.json").read_bytes()
            self.assertEqual(invoke(EXAMPLE, "local/valid.json")[0], 2)
            self.assertEqual((root / "local/valid.json").read_bytes(), preserved)
            self.assertEqual(invoke(EXAMPLE, "outside.json")[0], 2)
            self.assertFalse((root / "outside.json").exists())
            self.assertEqual(sorted(path.name for path in (root / "local").iterdir()),
                             ["invalid.json", "malformed.json", "valid.json"])


if __name__ == "__main__":
    unittest.main()
