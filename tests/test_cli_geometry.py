from __future__ import annotations

import contextlib
import io
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from pcb_agent.__main__ import main


EXAMPLE = Path(__file__).resolve().parents[1] / "examples/geometry-touching.json"


class GeometryCliTests(unittest.TestCase):
    def test_offline_polygon_area_reports_value_and_writes_receipt(self):
        example = EXAMPLE.with_name("geometry-area.json")
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            with patch("pcb_agent.__main__.Path.cwd", return_value=root), \
                    contextlib.redirect_stdout(io.StringIO()) as output:
                status = main(["geometry", "--input", str(example), "--receipt", "local/area.json"])
            self.assertEqual(status, 0)
            summary = json.loads(output.getvalue())
            self.assertEqual((summary["area"], summary["area_unit"]), ("96", "mm^2"))
            self.assertNotIn("relation", summary)
            receipt = json.loads((root / "local/area.json").read_bytes())
            self.assertEqual(receipt["result"]["area"], "96")
            self.assertEqual(receipt["input"], json.loads(example.read_bytes()))
            self.assertEqual(receipt["design_writes"], 0)

    def test_offline_geometry_writes_result_only_under_local(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            with patch("pcb_agent.__main__.Path.cwd", return_value=root), \
                    contextlib.redirect_stdout(io.StringIO()) as output:
                status = main(["geometry", "--input", str(EXAMPLE), "--receipt", "local/geometry.json"])

            self.assertEqual(status, 0)
            summary = json.loads(output.getvalue())
            self.assertEqual(summary["status"], "complete")
            self.assertEqual(summary["relation"], "touching")
            self.assertFalse(summary["eda_access"])
            self.assertEqual(summary["design_writes"], 0)
            receipt = json.loads((root / "local/geometry.json").read_bytes())
            self.assertEqual(receipt["result"]["relation"], "touching")
            self.assertEqual(receipt["input"], json.loads(EXAMPLE.read_bytes()))
            self.assertFalse(receipt["eda_access"])
            self.assertEqual(receipt["design_writes"], 0)
            self.assertEqual([path.relative_to(root).as_posix() for path in root.rglob("*") if path.is_file()],
                             ["local/geometry.json"])


if __name__ == "__main__":
    unittest.main()
