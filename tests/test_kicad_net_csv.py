from __future__ import annotations

import csv
import io
import unittest

from pcb_agent.adapters.kicad.pcb_import import parse_kicad_pcb
from pcb_agent.ipc.kicad_net_csv import kicad_net_inventory_csv


class KicadNetInventoryTests(unittest.TestCase):
    def test_declared_membership_counts_and_unknown_assignment_export(self):
        source = b'''(kicad_pcb
          (net 0 "") (net 1 "=SIGNAL")
          (footprint "Demo:R" (layer "F.Cu") (at 0 0)
            (property "Reference" "R1")
            (pad "1" smd rect (at 0 0) (size 1 1) (layers "F.Cu") (net 1 "=SIGNAL"))
            (pad "2" smd rect (at 1 0) (size 1 1) (layers "F.Cu") (net 0 ""))
            (pad "3" smd rect (at 2 0) (size 1 1) (layers "F.Cu")))
          (segment (start 0 0) (end 1 1) (width 0.2) (layer "F.Cu") (net 1))
          (arc (start 1 1) (mid 2 2) (end 3 1) (width 0.2) (layer "F.Cu") (net 1))
          (via (at 1 1) (size 0.8) (drill 0.4) (layers "F.Cu" "B.Cu") (net 1)))'''

        report = parse_kicad_pcb(source)
        rows = report["preview"]["net_inventory"]
        self.assertEqual(rows, [
            {"net_code": "0", "declared_name": "", "status": "observed", "pad_count": 1,
             "track_segment_count": 0, "track_arc_count": 0, "via_count": 0},
            {"net_code": "1", "declared_name": "=SIGNAL", "status": "observed", "pad_count": 1,
             "track_segment_count": 1, "track_arc_count": 1, "via_count": 1},
            {"net_code": None, "declared_name": None, "status": "unknown", "pad_count": 1,
             "track_segment_count": 0, "track_arc_count": 0, "via_count": 0},
        ])

        csv_rows = list(csv.DictReader(io.StringIO(kicad_net_inventory_csv(report))))
        self.assertEqual(tuple(csv_rows[0]), (
            "schema_id", "net_code", "declared_name", "status", "pad_count",
            "track_segment_count", "track_arc_count", "via_count", "evidence_scope",
        ))
        self.assertEqual((csv_rows[0]["net_code"], csv_rows[0]["declared_name"], csv_rows[0]["status"],
                          csv_rows[0]["pad_count"]), ("0", "", "observed", "1"))
        self.assertEqual(csv_rows[1]["declared_name"], "'=SIGNAL")
        self.assertEqual((csv_rows[1]["status"], csv_rows[1]["pad_count"],
                          csv_rows[1]["track_segment_count"], csv_rows[1]["track_arc_count"],
                          csv_rows[1]["via_count"]), ("observed", "1", "1", "1", "1"))
        self.assertEqual((csv_rows[2]["net_code"], csv_rows[2]["declared_name"],
                          csv_rows[2]["status"], csv_rows[2]["pad_count"]),
                         ("UNKNOWN", "UNKNOWN", "unknown", "1"))
        self.assertEqual((csv_rows[2]["track_segment_count"], csv_rows[2]["track_arc_count"],
                          csv_rows[2]["via_count"], csv_rows[2]["evidence_scope"]),
                         ("0", "0", "0", "partial_preview"))

    def test_duplicate_net_code_stays_unknown(self):
        report = parse_kicad_pcb(b'(kicad_pcb (net 1 "A") (net 1 "B") (segment (net 1)))')
        self.assertEqual(report["preview"]["net_inventory"], [{
            "net_code": "1", "declared_name": None, "status": "unknown", "pad_count": None,
            "track_segment_count": None, "track_arc_count": None, "via_count": None,
        }])


if __name__ == "__main__":
    unittest.main()
