from __future__ import annotations

import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

from pcb_agent.adapters.kicad.pcb_import import read_kicad_pcb_file
from pcb_agent.ipc.launcher import KernelLauncher, analyze_offline_file, save_offline_report


SYNTHETIC_BOARD = b'''(kicad_pcb
  (net 0 "")
  (footprint "Resistor_SMD:R_0603"
    (layer "F.Cu") (at 5 7 0)
    (property "Reference" "R1")
    (pad "1" smd rect (at 0 0) (size 1 1) (layers "F.Cu")))
  (segment (start 1 2) (end 3 4) (width 0.2) (layer "F.Cu"))
)
'''


class KicadLauncherFlowTests(unittest.TestCase):
    def test_imported_native_preview_projects_dict_coordinates(self):
        with tempfile.TemporaryDirectory() as folder:
            source = Path(folder) / "synthetic.kicad_pcb"
            source.write_bytes(SYNTHETIC_BOARD)
            report = analyze_offline_file(source)

        instance = KernelLauncher.__new__(KernelLauncher)
        instance.analysis_report = report
        instance.geometry_canvas = Mock()
        instance.geometry_canvas.winfo_width.return_value = 640
        instance.geometry_canvas.winfo_height.return_value = 260
        instance.geometry_preview_status = Mock()

        instance._display_kicad_pcb_preview(report["preview"])

        instance.geometry_canvas.create_line.assert_called_once()
        coordinates = instance.geometry_canvas.create_line.call_args.args
        self.assertTrue(all(isinstance(value, (int, float)) for value in coordinates))
        self.assertEqual(len(coordinates), 4)
        self.assertIn("走线/圆弧 1", instance.geometry_preview_status.set.call_args.args[0])

    def test_import_export_and_reopen_stays_partial_and_path_free(self):
        with tempfile.TemporaryDirectory() as folder:
            source = Path(folder) / "synthetic.kicad_pcb"
            exported = Path(folder) / "synthetic-analysis.json"
            source.write_bytes(SYNTHETIC_BOARD)

            with patch(
                "pcb_agent.adapters.kicad.pcb_import.read_kicad_pcb_file",
                wraps=read_kicad_pcb_file,
            ) as read_source:
                report = analyze_offline_file(source)

            read_source.assert_called_once_with(source)
            self.assertEqual(report["analysis"], "kicad_pcb_import")
            self.assertEqual(report["status"], "partial")
            self.assertFalse(report["eda_access"])
            self.assertEqual(report["design_writes"], 0)
            self.assertFalse(report["input_project_identity_authenticated"])
            self.assertIsNone(report["source_path"])
            self.assertNotIn(str(source), repr(report))

            save_offline_report(exported, report, input_path=source)
            reopened = analyze_offline_file(exported)

        self.assertEqual(reopened["analysis"], "kicad_pcb_import")
        self.assertEqual(reopened["status"], "partial")
        self.assertTrue(reopened["report_reopened"])
        self.assertFalse(reopened["source_file_reloaded"])
        self.assertIsNone(reopened["source_path"])
        self.assertEqual(reopened["preview"]["segments"], report["preview"]["segments"])
        self.assertFalse(reopened["eda_access"])
        self.assertEqual(reopened["design_writes"], 0)


if __name__ == "__main__":
    unittest.main()
