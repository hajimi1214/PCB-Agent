import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import Mock

from pcb_agent.ipc.geometry_canvas import geometry_canvas_scene
from pcb_agent.ipc.launcher import (KernelLauncher, analyze_offline_file,
                                    offline_example_path, save_offline_report)


class LauncherGeometryPreviewTests(unittest.TestCase):
    def test_point_distance_example_runs_previews_and_exports_exact_result(self):
        source = offline_example_path("geometry-point-distance.json")
        self.assertIsNotNone(source)
        original = source.read_bytes()
        report = analyze_offline_file(source)
        self.assertEqual(report["analysis"], "geometry_point_distance")
        self.assertEqual(report["status"], "complete")
        self.assertEqual(report["result"]["distance"], "5")
        self.assertEqual(report["result"]["distance_unit"], "mm")
        self.assertEqual(report["input"], json.loads(original))
        self.assertFalse(report["eda_access"])
        self.assertEqual(report["design_writes"], 0)

        scene = geometry_canvas_scene(report["input"], 640, 240)
        line, first, second = scene["items"]
        self.assertEqual(scene["status"], "preview")
        self.assertEqual([item["kind"] for item in scene["items"]], ["segment", "point", "point"])
        self.assertEqual(line["coordinates"], (*first["coordinates"], *second["coordinates"]))
        self.assertGreater(second["coordinates"][0], first["coordinates"][0])
        self.assertLess(second["coordinates"][1], first["coordinates"][1])

        instance = KernelLauncher.__new__(KernelLauncher)
        for name in ("_display_analysis", "_display_inventory", "_display_ir_board_choices",
                     "_display_ir_pose_preview", "analysis_results", "analysis_export_button",
                     "analysis_inventory_csv_button", "analysis_status", "geometry_preview_status"):
            setattr(instance, name, Mock())
        instance.geometry_canvas = Mock()
        instance.geometry_canvas.winfo_width.return_value = 640
        instance.geometry_canvas.winfo_height.return_value = 240
        instance.geometry_tab = object()
        instance._show_analysis_report(report)
        instance.analysis_status.set.assert_called_once_with("点间距离：5 mm；仅几何测量，不是 DRC 或边缘间距。")
        self.assertEqual(instance.geometry_canvas.create_line.call_count, 1)
        self.assertEqual(instance.geometry_canvas.create_oval.call_count, 2)

        with tempfile.TemporaryDirectory() as directory:
            target = Path(directory) / "distance-analysis.json"
            save_offline_report(target, instance.analysis_report, input_path=source)
            saved = json.loads(target.read_bytes())
        self.assertEqual(saved["input"], report["input"])
        self.assertEqual(saved["result"], report["result"])
        self.assertEqual(source.read_bytes(), original)

    def test_area_input_runs_analysis_and_projects_outer_ring_and_hole(self):
        source = Path(__file__).resolve().parents[1] / "examples/geometry-area.json"
        report = analyze_offline_file(source)
        self.assertEqual(report["analysis"], "geometry_area")
        self.assertEqual(report["result"]["area"], "96")
        self.assertFalse(report["eda_access"])
        scene = geometry_canvas_scene(report["input"], 640, 240)
        self.assertEqual(scene["status"], "preview")
        self.assertEqual(len(scene["items"]), 1)
        item = scene["items"][0]
        self.assertEqual(item["kind"], "polygon")
        self.assertEqual([len(ring) for ring in item["rings"]], [8, 8])
        outer, hole = item["rings"]
        self.assertLess(outer[0], hole[0])
        self.assertGreater(outer[1], hole[1])
        self.assertLess(hole[2], outer[2])

    def test_screen_preview_uses_actual_input_common_scale_and_explicit_unknown(self):
        source = Path(__file__).resolve().parents[1] / "examples/geometry-touching.json"
        report = analyze_offline_file(source)
        self.assertEqual(report["input"], json.loads(source.read_text(encoding="utf-8")))
        scene = geometry_canvas_scene(report["input"], 640, 240)
        self.assertEqual(scene["status"], "preview")
        first, second = scene["items"]
        self.assertEqual(first["coordinates"][2], second["coordinates"][0])
        self.assertEqual(first["coordinates"][3] - first["coordinates"][1],
                         first["coordinates"][2] - first["coordinates"][0])

        payload = {"operation": "relation",
                   "a": {"kind": "aabb", "lower": ["0", "0"], "upper": ["2", "2"]},
                   "b": {"kind": "segment", "start": ["0", "0"], "end": ["2", "2"]}}
        scene = geometry_canvas_scene(payload)
        self.assertEqual([row["kind"] for row in scene["items"]], ["aabb", "segment"])
        self.assertLess(scene["items"][1]["coordinates"][3], scene["items"][1]["coordinates"][1])
        payload["b"] = {"kind": "arc"}
        self.assertEqual(geometry_canvas_scene(payload),
                         {"status": "unknown", "reason": "shape_preview_unsupported", "items": []})


if __name__ == "__main__":
    unittest.main()
