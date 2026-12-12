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
from pcb_agent.core.pcb_ir_v1 import decode_ir


EXAMPLE = Path(__file__).resolve().parents[1] / "examples/kicad-pad-preview.kicad_pcb"


class KicadIrExportCliTests(unittest.TestCase):
    def test_exports_validated_partial_ir_from_source_bytes_and_receipt(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            source = root / "board.kicad_pcb"
            source_bytes = EXAMPLE.read_bytes()
            source.write_bytes(source_bytes)
            with patch("pcb_agent.__main__.Path.cwd", return_value=root), \
                    contextlib.redirect_stdout(io.StringIO()) as output:
                status = main([
                    "export-kicad-ir", "--input", str(source),
                    "--output", "local/board.pcb-ir.json", "--receipt", "local/board-ir-receipt.json",
                ])

            self.assertEqual(status, 0)
            summary = json.loads(output.getvalue())
            encoded = (root / "local/board.pcb-ir.json").read_bytes()
            model = decode_ir(encoded)
            receipt = json.loads((root / "local/board-ir-receipt.json").read_bytes())
            self.assertEqual(summary["status"], "partial")
            self.assertEqual(summary["source_sha256"], hashlib.sha256(source_bytes).hexdigest())
            self.assertEqual(summary["output_sha256"], hashlib.sha256(encoded).hexdigest())
            self.assertEqual((len(model.project.boards), receipt["component_count"], receipt["pad_count"]),
                             (1, 2, 4))
            self.assertEqual(receipt["verification_scope"],
                             "partial KiCad source conversion to PCB-IR V1; no schematic, DRC, connectivity, or EDA validation")
            self.assertFalse(receipt["input_project_identity_authenticated"])
            self.assertFalse(receipt["eda_access"])
            self.assertEqual(receipt["design_writes"], 0)
            self.assertNotIn(str(source), encoded.decode("utf-8"))


if __name__ == "__main__":
    unittest.main()
