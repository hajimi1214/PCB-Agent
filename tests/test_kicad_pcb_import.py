import hashlib
import tempfile
import unittest
from pathlib import Path

from pcb_agent.adapters.kicad.pcb_import import (
    KicadPcbImportError,
    parse_kicad_pcb,
    read_kicad_pcb_file,
)


SYNTHETIC_BOARD = b'''(kicad_pcb
  ; parentheses in comments are ignored: (((
  (version 20250114)
  (net 0 "")
  (net 1 "SIG (A)")
  (footprint "Resistor_SMD:R_0603_1608Metric"
    (layer "F.Cu")
    (at 10.5 20.25 90)
    (property "Reference" "R(1)")
    (pad "1" smd rect (at -0.5 0) (size 0.8 0.9) (layers "F.Cu" "F.Paste" "F.Mask") (net 1 "SIG (A)"))
    (pad "2" smd rect (at 0.5 0) (size 0.8 0.9) (layers "F.Cu" "F.Paste" "F.Mask") (net 1 "SIG (A)")))
  (segment (start 1.25 2) (end 3 4.5) (width 0.2) (layer "F.Cu") (net 1 "SIG (A)"))
  (segment (start 3 4.5) (end 5 6) (width 0.2) (layer "In1.Cu") (net 1 "SIG (A)"))
  (via (at 3 4.5) (size 0.6) (drill 0.3) (layers "F.Cu" "B.Cu") (net 1 "SIG (A)"))
  (gr_line (start 0 0) (end 20 0) (stroke (width 0.05) (type default)) (layer "Edge.Cuts"))
  (zone (net 1) (layer "F.Cu") (polygon (pts (xy 0 0) (xy 1 0) (xy 1 1))))
)
'''


class KicadPcbImportTests(unittest.TestCase):
    def test_comment_string_parentheses_and_native_preview_subset(self):
        result = parse_kicad_pcb(SYNTHETIC_BOARD)

        self.assertEqual(result["schema_version"], "pcb-agent-kicad-pcb-import/1")
        self.assertEqual(result["status"], "partial")
        self.assertEqual(result["source_sha256"], hashlib.sha256(SYNTHETIC_BOARD).hexdigest())
        self.assertFalse(result["eda_access"])
        self.assertEqual(result["design_writes"], 0)
        self.assertIsNone(result["source_path"])
        self.assertEqual(result["inventory"]["footprints"]["count"], 1)
        self.assertEqual(result["inventory"]["pads"]["count"], 2)
        self.assertEqual(result["inventory"]["nets"]["count"], 2)
        self.assertEqual(result["inventory"]["tracks"]["count"], 2)
        self.assertEqual(result["inventory"]["vias"]["count"], 1)
        self.assertEqual(result["inventory"]["zones"]["count"], 1)
        self.assertEqual(result["inventory"]["board_outline_segments"]["count"], 1)
        preview = result["preview"]
        self.assertEqual(set(preview), {"unit", "frame_id", "bounds", "outlines", "segments", "vias",
                                        "footprints", "pads", "net_inventory"})
        self.assertEqual(preview["unit"], "mm")
        self.assertEqual(preview["frame_id"], "kicad-board")
        self.assertEqual(preview["segments"], [{
            "source_form_index": 4,
            "start": {"x": "1.25", "y": "2"},
            "end": {"x": "3", "y": "4.5"},
            "layer": "F.Cu",
            "width": "0.2",
            "declared_net": {"code": "1", "name": "SIG (A)", "status": "observed"},
        }])
        self.assertEqual(preview["outlines"], [{
            "source_form_index": 7,
            "start": {"x": "0", "y": "0"},
            "end": {"x": "20", "y": "0"},
        }])
        self.assertEqual(preview["vias"], [{
            "source_form_index": 6,
            "center": {"x": "3", "y": "4.5"},
            "diameter": "0.6",
            "drill": "0.3",
            "layers": ["F.Cu", "B.Cu"],
            "declared_net": {"code": "1", "name": "SIG (A)", "status": "observed"},
        }])
        self.assertEqual(preview["footprints"], [{
            "source_form_index": 3,
            "reference": "R(1)",
            "at": {"x": "10.5", "y": "20.25"},
            "angle": "90",
            "side": "front",
        }])
        self.assertEqual(preview["pads"][0], {
            "source_footprint_form_index": 3,
            "source_pad_index": 0,
            "reference": "R(1)",
            "number": "1",
            "type": "smd",
            "shape": "rect",
            "position_frame": "footprint_local",
            "at": {"x": "-0.5", "y": "0"},
            "angle": None,
            "size": {"x": "0.8", "y": "0.9"},
            "layers": ["F.Cu", "F.Paste", "F.Mask"],
            "declared_net": {"code": "1", "name": "SIG (A)", "status": "observed", "reason": None},
            "geometry_status": "observed",
            "reason": None,
        })

    def test_complex_edge_outline_is_unknown_instead_of_guessed(self):
        source = b'(kicad_pcb (gr_poly (pts (xy 0 0) (xy 1 0) (xy 1 1)) (layer "Edge.Cuts")))'
        result = parse_kicad_pcb(source)

        outline = result["inventory"]["board_outline_segments"]
        self.assertIsNone(outline["count"])
        self.assertTrue(outline["unknown"])

    def test_missing_edge_cuts_stays_unknown(self):
        result = parse_kicad_pcb(b'(kicad_pcb (segment (start 0 0) (end 1 1) (layer "F.Cu")))')
        outline = result["inventory"]["board_outline_segments"]

        self.assertIsNone(outline["count"])
        self.assertEqual(outline["reason"], "edge_cuts_not_found")

    def test_read_file_omits_path_and_rejects_bad_syntax(self):
        with tempfile.TemporaryDirectory() as folder:
            source_path = Path(folder) / "licensed-example.kicad_pcb"
            source_path.write_bytes(SYNTHETIC_BOARD)
            result = read_kicad_pcb_file(source_path)
            self.assertIsNone(result["source_path"])
            self.assertNotIn(str(source_path), repr(result))

        with self.assertRaises(KicadPcbImportError) as raised:
            parse_kicad_pcb(b'(kicad_pcb (segment)')
        self.assertEqual(raised.exception.code, "sexpr_syntax_error")


if __name__ == "__main__":
    unittest.main()
