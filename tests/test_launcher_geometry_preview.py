import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import Mock

from pcb_agent.ipc.geometry_canvas import geometry_canvas_scene
from pcb_agent.ipc.launcher import (KernelLauncher, analyze_offline_file,
                                    offline_example_path, pcb_ir_measurement_points,
                                    pcb_ir_point_distance_input, save_offline_report)


class Selection:
    def __init__(self, value=""):
        self.value = value
        self.options = ()
        self.state = "disabled"

    def get(self):
        return self.value

    def set(self, value):
        self.value = value

    def configure(self, *, values=None, state=None):
        if values is not None:
            self.options = tuple(values)
        if state is not None:
            self.state = state


def stub_ir_distance_controls(instance):
    instance.ir_distance_board_select = Mock()
    instance.ir_distance_point_a_select = Mock()
    instance.ir_distance_point_b_select = Mock()
    instance.ir_distance_button = Mock()
    instance.ir_distance_status = Mock()
    instance.ir_distance_points = {}


class LauncherGeometryPreviewTests(unittest.TestCase):
    def test_manual_point_distance_uses_strings_and_clears_stale_result_on_invalid_input(self):
        class Value:
            def __init__(self, value=""):
                self.value = value

            def get(self):
                return self.value

            def set(self, value):
                self.value = value

        instance = KernelLauncher.__new__(KernelLauncher)
        instance.manual_distance_values = {
            name: Value(value) for name, value in {
                "ax": "0.10", "ay": "0", "bx": "0.40", "by": "0",
            }.items()
        }
        instance.manual_distance_unit = Value("10mil")
        instance.manual_distance_status = Value()
        instance.analysis_file = Value()
        instance.analysis_status = Value()
        instance.analysis_run_button = Mock()
        instance.analysis_export_button = Mock()
        instance.analysis_inventory_csv_button = Mock()
        instance.analysis_results = Mock()
        stub_ir_distance_controls(instance)
        instance.geometry_tab = object()
        instance.inventory_tab = object()
        instance.ir_pose_tab = object()
        instance.analysis_json_tab = object()
        for name in ("_display_analysis", "_display_inventory", "_display_geometry_preview",
                     "_display_ir_board_choices", "_display_ir_pose_preview"):
            setattr(instance, name, Mock())

        instance._run_manual_point_distance()

        report = instance.analysis_report
        self.assertEqual(report["status"], "complete")
        self.assertEqual(report["result"]["distance"], "0.30")
        self.assertEqual(report["result"]["distance_unit"], "10mil")
        self.assertEqual(report["input"]["points"], [["0.10", "0"], ["0.40", "0"]])
        self.assertFalse(report["eda_access"])
        self.assertEqual(report["design_writes"], 0)
        self.assertEqual(instance.analysis_file.get(), "手动坐标输入（未证明来自 EDA）")
        instance.analysis_export_button.configure.assert_called_once_with(state="normal")

        with tempfile.TemporaryDirectory() as directory:
            saved_path = Path(directory) / "manual-distance.json"
            save_offline_report(saved_path, report, input_path=instance.analysis_path)
            self.assertEqual(json.loads(saved_path.read_bytes())["input"], report["input"])

        instance.manual_distance_values["ax"].value = "Infinity"
        instance._run_manual_point_distance()
        self.assertIsNone(instance.analysis_report)
        self.assertIsNone(instance.analysis_path)
        self.assertIn("坐标输入无效", instance.manual_distance_status.get())
        self.assertNotIn("result", instance.analysis_report or {})
        self.assertEqual(instance.analysis_export_button.configure.call_args.kwargs, {"state": "disabled"})
        self.assertEqual(instance.analysis_inventory_csv_button.configure.call_args.kwargs, {"state": "disabled"})
        instance._display_analysis.assert_called_with("")
        instance._display_inventory.assert_called_with(None)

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
        stub_ir_distance_controls(instance)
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

    def test_valid_pcb_ir_selects_typed_track_endpoint_and_via_center_for_distance(self):
        source = offline_example_path("pcb-ir-measurement.json")
        self.assertIsNotNone(source)
        report = analyze_offline_file(source)
        self.assertEqual(report["status"], "valid", report.get("diagnostics"))
        board_id = report["pcb_ir"]["project"]["boards"][0]["board_id"]
        points = pcb_ir_measurement_points(report["pcb_ir"], board_id)
        track_start = next(point for point in points
                           if point["primitive_kind"] == "track" and point["endpoint"] == "start")
        via_center = next(point for point in points
                          if point["primitive_kind"] == "via" and point["endpoint"] == "center")
        expected_input, expected_origin = pcb_ir_point_distance_input(
            report["pcb_ir"], board_id, track_start["label"], via_center["label"],
        )

        instance = KernelLauncher.__new__(KernelLauncher)
        instance.analysis_path = source
        instance.ir_distance_board_select = Selection(board_id)
        instance.ir_distance_point_a_select = Selection()
        instance.ir_distance_point_b_select = Selection()
        instance.ir_distance_button = Mock()
        instance.ir_distance_status = Selection()
        for name in ("_display_analysis", "_display_inventory", "_display_geometry_preview",
                     "_display_ir_board_choices", "_display_ir_pose_preview", "analysis_results",
                     "analysis_export_button", "analysis_inventory_csv_button", "analysis_status"):
            setattr(instance, name, Mock())
        instance.geometry_tab = object()
        instance.inventory_tab = object()
        instance.ir_pose_tab = object()
        instance.analysis_json_tab = object()
        instance._show_analysis_report(report)
        instance.ir_distance_point_a_select.set(track_start["label"])
        instance._select_ir_distance_point_a()
        self.assertIn(via_center["label"], instance.ir_distance_point_b_select.options)
        instance.ir_distance_point_b_select.set(via_center["label"])
        instance._update_ir_distance_button()
        instance.ir_distance_button.configure.assert_called_with(state="normal")

        instance._run_ir_point_distance()
        measured = instance.analysis_report
        self.assertEqual(measured["analysis"], "geometry_point_distance_from_pcb_ir")
        self.assertEqual(measured["input"], expected_input)
        self.assertEqual(measured["input_origin"], expected_origin)
        self.assertFalse(measured["input_project_identity_authenticated"])
        self.assertFalse(measured["eda_access"])
        self.assertEqual(measured["design_writes"], 0)
        self.assertIs(instance.ir_distance_source_report, report)
        self.assertEqual(instance.ir_distance_point_a_select.get(), track_start["label"])
        self.assertEqual(instance.ir_distance_point_b_select.get(), via_center["label"])

        track_end = next(point for point in points
                         if point["primitive_kind"] == "track" and point["endpoint"] == "end")
        second_input, second_origin = pcb_ir_point_distance_input(
            report["pcb_ir"], board_id, track_start["label"], track_end["label"],
        )
        instance.ir_distance_point_b_select.set(track_end["label"])
        instance._update_ir_distance_button()
        instance._run_ir_point_distance()
        measured = instance.analysis_report
        self.assertEqual(measured["input"], second_input)
        self.assertEqual(measured["input_origin"], second_origin)
        self.assertIs(instance.ir_distance_source_report, report)
        self.assertEqual(instance.ir_distance_point_a_select.get(), track_start["label"])
        self.assertEqual(instance.ir_distance_point_b_select.get(), track_end["label"])

        with tempfile.TemporaryDirectory() as directory:
            exported = Path(directory) / "pcb-ir-distance.json"
            save_offline_report(exported, measured, input_path=source)
            reopened = analyze_offline_file(exported)
        self.assertEqual(reopened["status"], "complete")
        self.assertEqual(reopened["input"], second_input)
        self.assertEqual(reopened["result"], measured["result"])
        self.assertEqual(reopened["input_origin"], second_origin)

        instance._show_analysis_report(report)
        self.assertIs(instance.ir_distance_source_report, report)
        self.assertEqual(instance.ir_distance_point_a_select.get(), "")
        self.assertEqual(instance.ir_distance_point_b_select.get(), "")

        instance.manual_distance_values = {name: Selection(value) for name, value in {
            "ax": "0", "ay": "0", "bx": "3", "by": "4",
        }.items()}
        instance.manual_distance_unit = Selection("mm")
        instance.manual_distance_status = Selection()
        instance.analysis_file = Selection()
        instance.analysis_run_button = Mock()
        instance._run_manual_point_distance()
        self.assertIsNone(instance.ir_distance_source_report)
        self.assertEqual(instance.ir_distance_point_a_select.options, ())
        self.assertEqual(instance.ir_distance_point_b_select.options, ())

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
