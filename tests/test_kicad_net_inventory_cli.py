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
  (segment (start 1 2) (end 3 4) (width 0.2) (layer "F.Cu") (net 1))
  (via (at 3 4) (size 0.8) (drill 0.4) (layers "F.Cu" "B.Cu") (net 0))
)'''


class KiCadNetInventoryCliTests(unittest.TestCase):
    def test_exports_declared_net_counts_and_explicit_unknown_bucket(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            (root / "local").mkdir()
            source = root / "board.kicad_pcb"
            source.write_text(SAMPLE, encoding="utf-8")
            with patch("pcb_agent.__main__.Path.cwd", return_value=root), \
                    contextlib.redirect_stdout(io.StringIO()) as output:
                status = main([
                    "net-inventory-csv", "--input", str(source), "--output", "local/nets.csv",
                    "--receipt", "local/nets-receipt.json",
                ])

            self.assertEqual(status, 0)
            summary = json.loads(output.getvalue())
            self.assertEqual(summary["rows"], 3)
            self.assertFalse(summary["eda_access"])
            self.assertEqual(summary["design_writes"], 0)
            with (root / "local/nets.csv").open(encoding="utf-8", newline="") as stream:
                rows = list(csv.DictReader(stream))
            by_code = {row["net_code"]: row for row in rows}
            self.assertEqual((by_code["1"]["declared_name"], by_code["1"]["status"],
                              by_code["1"]["pad_count"], by_code["1"]["track_segment_count"]),
                             ("SIG", "observed", "1", "1"))
            self.assertEqual((by_code["0"]["declared_name"], by_code["0"]["status"],
                              by_code["0"]["via_count"]), ("", "observed", "1"))
            self.assertEqual((by_code["UNKNOWN"]["status"], by_code["UNKNOWN"]["pad_count"]),
                             ("unknown", "1"))
            receipt = json.loads((root / "local/nets-receipt.json").read_text(encoding="utf-8"))
            self.assertEqual(receipt["schema_version"], "pcb-agent-kicad-net-inventory-csv/1")
            self.assertEqual(receipt["evidence_scope"], "partial_preview")


if __name__ == "__main__":
    unittest.main()
