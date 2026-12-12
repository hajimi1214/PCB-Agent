from __future__ import annotations

import contextlib
import csv
import io
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from pcb_agent.__main__ import main


SAMPLE = '''(kicad_pcb
  (net 0 "")
  (net 1 "SIG")
  (footprint "Demo:R"
    (layer "F.Cu") (at 10 20 90)
    (property "Reference" "R1")
    (pad "1" smd rect (at 0 0) (size 1 2) (layers "F.Cu") (net 1 "SIG"))
    (pad "2" smd rect (at 1 0) (size 1 2) (layers "F.Cu")))
)'''


class KiCadPadDetailsCliTests(unittest.TestCase):
    def test_exports_pad_rows_and_partial_scope_receipt_under_local(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            (root / "local").mkdir()
            source = root / "board.kicad_pcb"
            source.write_text(SAMPLE, encoding="utf-8")
            with patch("pcb_agent.__main__.Path.cwd", return_value=root), \
                    contextlib.redirect_stdout(io.StringIO()) as output:
                status = main([
                    "pad-details-csv", "--input", str(source), "--output", "local/pads.csv",
                    "--receipt", "local/pads-receipt.json",
                ])

            self.assertEqual(status, 0)
            summary = json.loads(output.getvalue())
            self.assertEqual(summary["rows"], 2)
            self.assertEqual(summary["evidence_scope"], "partial_preview")
            self.assertFalse(summary["eda_access"])
            self.assertEqual(summary["design_writes"], 0)
            with (root / "local/pads.csv").open(encoding="utf-8", newline="") as stream:
                rows = list(csv.DictReader(stream))
            self.assertEqual((rows[0]["pad_number"], rows[0]["declared_net_name"],
                              rows[0]["declared_net_status"]), ("1", "SIG", "observed"))
            self.assertEqual((rows[1]["pad_number"], rows[1]["declared_net_name"],
                              rows[1]["declared_net_status"]), ("2", "", "unknown"))
            receipt = json.loads((root / "local/pads-receipt.json").read_text(encoding="utf-8"))
            self.assertEqual(receipt["rows"], 2)
            self.assertEqual(receipt["evidence_scope"], "partial_preview")


if __name__ == "__main__":
    unittest.main()
