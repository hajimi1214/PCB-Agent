from __future__ import annotations

import contextlib
import io
import json
from pathlib import Path
import tempfile
import unittest

from pcb_agent.ipc.launcher import analyze_offline_file, main, save_offline_report


EXAMPLES = Path(__file__).resolve().parents[1] / "examples"


class LauncherAnalysisTests(unittest.TestCase):
    def test_offline_files_produce_real_results_and_preserve_inputs(self):
        geometry = analyze_offline_file(EXAMPLES / "geometry-touching.json")
        self.assertEqual(geometry["result"]["relation"], "touching")
        self.assertEqual(geometry["status"], "complete")
        model = analyze_offline_file(EXAMPLES / "pcb-ir-valid.json")
        self.assertEqual(model["status"], "valid")
        self.assertEqual(model["error_count"], 0)
        for report in (geometry, model):
            self.assertFalse(report["eda_access"])
            self.assertFalse(report["input_project_identity_authenticated"])
            self.assertEqual(report["design_writes"], 0)

        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source = root / "input.json"
            payload = json.loads((EXAMPLES / "pcb-ir-valid.json").read_bytes())
            payload["adapter"]["adapter_id"] = "wrong-adapter"
            source.write_text(json.dumps(payload), encoding="utf-8")
            before = source.read_bytes()
            invalid = analyze_offline_file(source)
            self.assertEqual(invalid["status"], "invalid")
            self.assertIn("adapter_identity_mismatch", {row["code"] for row in invalid["diagnostics"]})
            with self.assertRaises(ValueError):
                save_offline_report(source, invalid, input_path=source)
            target = root / "result.json"
            save_offline_report(target, invalid, input_path=source)
            self.assertEqual(json.loads(target.read_bytes()), invalid)
            with self.assertRaises(FileExistsError):
                save_offline_report(target, geometry, input_path=source)
            self.assertEqual(source.read_bytes(), before)
            source.write_text("{", encoding="utf-8")
            self.assertEqual(analyze_offline_file(source)["reason_code"], "capture_artifact_invalid_json")

            with contextlib.redirect_stdout(io.StringIO()):
                self.assertEqual(main(["--self-check", "--self-check-output", str(root / "check.json")]), 0)
            self.assertEqual(json.loads((root / "check.json").read_bytes())["status"], "ok")


if __name__ == "__main__":
    unittest.main()
