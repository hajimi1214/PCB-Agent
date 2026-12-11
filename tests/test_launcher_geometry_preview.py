import json
from pathlib import Path
import unittest

from pcb_agent.ipc.geometry_canvas import geometry_canvas_scene
from pcb_agent.ipc.launcher import analyze_offline_file


class LauncherGeometryPreviewTests(unittest.TestCase):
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
