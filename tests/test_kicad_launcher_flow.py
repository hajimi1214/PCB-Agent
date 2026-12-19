from __future__ import annotations

import csv
import contextlib
import io
import json
import sys
import tempfile
from types import ModuleType
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

from pcb_agent.adapters.kicad.pcb_import import parse_kicad_pcb, read_kicad_pcb_file
from pcb_agent.core.pcb_ir_v1 import decode_ir
from pcb_agent.ipc.launcher import (OFFLINE_EXAMPLES, KernelLauncher, analyze_offline_file,
                                    kicad_geometry_csv, kicad_inventory_csv, kicad_pad_details_csv,
                                    kicad_pcb_ir_v1_json, save_offline_report,
                                    write_kicad_export_bundle)
from pcb_agent.__main__ import main as cli_main


SYNTHETIC_BOARD = b'''(kicad_pcb
  (net 0 "")
  (net 1 "SIG (A)")
  (footprint "Resistor_SMD:R_0603"
    (layer "F.Cu") (at 5 7 0)
    (property "Reference" "R1")
    (pad "1" smd rect (at 0 0) (size 1 1) (layers "F.Cu") (net 1 "SIG (A)"))
    (pad "2" smd rect (at 1 0) (size 1 1) (layers "F.Cu")))
  (segment (start 1 2) (end 3 4) (width 0.2) (layer "F.Cu"))
  (gr_line (start 0 0) (end 10 0) (stroke (width 0.05)) (layer "Edge.Cuts"))
)
'''


class KicadLauncherFlowTests(unittest.TestCase):
    def test_design_report_reopens_with_software_gate_and_no_eda_claim(self):
        receipt = {
            "schema": "pcb-agent-design-report/1", "generated_at": "2026-12-19T11:00:00Z",
            "source": "imported_result", "task": None,
            "candidate_result": {
                "schema": "pcb-agent-autodesign/1", "status": "candidate",
                "candidate_count": 1, "eligible_candidate_count": 1,
                "pareto_candidate_ids": ["candidate-a"], "selected": None,
            },
            "manufacturing_cost_comparison": None,
            "evidence": {
                "software_independent_verification": "pass", "eda_access": False,
                "design_writes": 0, "native_drc": "not_performed",
                "electrical_connectivity": "not_performed",
                "manufacturing_validation": "not_performed", "save_reopen": "not_performed",
            },
            "limitations": ["software candidate only"],
        }
        with tempfile.TemporaryDirectory() as folder:
            source = Path(folder) / "design-report.json"
            source.write_text(json.dumps(receipt), encoding="utf-8")
            report = analyze_offline_file(source)
        self.assertEqual(report["analysis"], "design_report")
        self.assertEqual(report["status"], "observed")
        self.assertTrue(report["report_reopened"])
        self.assertFalse(report["eda_access"])
        self.assertEqual(report["design_writes"], 0)
        self.assertEqual(report["design_report"]["evidence"]["native_drc"], "not_performed")

        receipt["evidence"]["design_writes"] = 1
        with tempfile.TemporaryDirectory() as folder:
            source = Path(folder) / "invalid-design-report.json"
            source.write_text(json.dumps(receipt), encoding="utf-8")
            invalid = analyze_offline_file(source)
        self.assertEqual(invalid["analysis"], "design_report")
        self.assertEqual(invalid["status"], "invalid")
        self.assertEqual(invalid["reason_code"], "design_report_receipt_invalid")

    def test_autodesign_review_reopens_as_bounded_offline_report(self):
        receipt = {
            "schema": "pcb-agent-autodesign-review/1", "status": "candidate",
            "source": "imported_result", "candidate_count": 1,
            "eligible_candidate_count": 1, "pareto_candidate_count": 1,
            "pareto_candidate_ids": ["candidate-a"],
            "selected": {"candidate_id": "candidate-a", "eligible": True,
                "pareto_optimal": True, "routing_status": "routed",
                "independent_verification_status": "pass",
                "metrics": {key: "1" for key in (
                    "via_count", "route_length_mm", "route_bend_count",
                    "negotiated_congestion_penalty", "hpwl",
                    "functional_group_spread", "movement_from_current", "placement_spread")}},
            "selection": {"policy": "pareto_minimax_normalized_regret/1",
                "objectives": ["via_count", "route_length_mm"],
                "selected_candidate_id": "candidate-a"},
            "repair_summary": {"status": "repair_selected", "source": "repair",
                "selected_from_repair": True, "attempted_count": 1, "verified_count": 1,
                "categories": ["pad_contact"], "affected_net_count": 1},
            "gate": {"independent_verification": "pass",
                "native_drc": "not_performed",
                "electrical_connectivity": "not_performed",
                "manufacturing_validation": "not_performed",
                "eda_access": False, "design_writes": 0},
            "limitations": ["software review only"],
        }
        with tempfile.TemporaryDirectory() as folder:
            source = Path(folder) / "review.json"
            source.write_text(json.dumps(receipt), encoding="utf-8")
            report = analyze_offline_file(source)
        self.assertEqual(report["analysis"], "autodesign_review")
        self.assertEqual(report["status"], "observed")
        self.assertEqual(report["review"]["gate"]["design_writes"], 0)
        self.assertEqual(report["review"]["repair_summary"]["selected_from_repair"], True)
        self.assertNotIn("task_id", json.dumps(report))

        legacy_receipt = {key: value for key, value in receipt.items() if key != "repair_summary"}
        with tempfile.TemporaryDirectory() as folder:
            source = Path(folder) / "legacy-review.json"
            source.write_text(json.dumps(legacy_receipt), encoding="utf-8")
            legacy = analyze_offline_file(source)
        self.assertEqual(legacy["status"], "observed")
        self.assertIsNone(legacy["review"]["repair_summary"])

        invalid_receipt = {**receipt, "repair_summary": {
            **receipt["repair_summary"], "status": "baseline_retained",
        }}
        with tempfile.TemporaryDirectory() as folder:
            source = Path(folder) / "invalid-review.json"
            source.write_text(json.dumps(invalid_receipt), encoding="utf-8")
            invalid = analyze_offline_file(source)
        self.assertEqual(invalid["status"], "invalid")
        self.assertEqual(invalid["reason_code"], "autodesign_review_receipt_invalid")

    def test_host_diagnostics_json_reopens_as_sanitized_snapshot(self):
        receipt = {
            "schema_version": "pcb-agent-host-diagnostics/1", "generated_at": "2026-12-13T10:00:00Z",
            "status": "complete", "panel": {"active": True, "iframe_origin": "https://extension.example"},
            "kernel": {"authenticated": True},
            "host_transport": {"status": "connected", "transport": "SYS_WebSocket",
                               "evidence": "authenticated_kernel_roundtrip"},
            "cli": {"status": "observed", "connected": True, "version_match": True,
                    "client_version": "4.1.126.e878aa07", "bridge_version": "4.1.126.e878aa07", "mode": "online"},
            "extension_registry": {"status": "observed", "recognized": True, "complete": True,
                                   "session_count": 1, "inspected_sessions": 1},
            "current_project_capture": {"status": "observed", "project_selected": True,
                "current_document_selected": True, "document_type": "pcb", "statistics": {
                    "components": {"status": "observed", "count": 14},
                    "logicalPins": {"status": "observed", "count": 84},
                    "physicalPads": {"status": "observed", "count": 96},
                    "nets": {"status": "observed", "count": 19},
                }},
            "eda_access": True, "design_writes": 0, "identity_authenticated": False,
            "private_project_uuid": "private-project", "private_path": "D:/private/project.eprj3",
        }
        with tempfile.TemporaryDirectory() as folder:
            source = Path(folder) / "host-diagnostics.json"
            source.write_text(json.dumps(receipt), encoding="utf-8")
            report = analyze_offline_file(source)

        self.assertEqual(report["analysis"], "host_diagnostics_report")
        self.assertEqual(report["status"], "complete")
        self.assertTrue(report["report_reopened"])
        self.assertEqual(report["host_diagnostics"]["host_transport"]["status"], "connected")
        self.assertEqual(report["host_diagnostics"]["current_project_capture"]["statistics"]["physicalPads"]["count"], 96)
        self.assertNotIn("private_project_uuid", json.dumps(report))
        self.assertNotIn("private-project", json.dumps(report))
        self.assertNotIn("private.eprj3", json.dumps(report))
        self.assertFalse(report["input_project_identity_authenticated"])
        self.assertFalse(report["eda_access"])
        self.assertEqual(report["design_writes"], 0)

    def test_invalid_host_diagnostics_json_does_not_render_as_valid(self):
        with tempfile.TemporaryDirectory() as folder:
            source = Path(folder) / "invalid-host-diagnostics.json"
            source.write_text(json.dumps({"schema_version": "pcb-agent-host-diagnostics/1",
                                          "status": "complete", "design_writes": 1}), encoding="utf-8")
            report = analyze_offline_file(source)

        self.assertEqual(report["analysis"], "host_diagnostics_report")
        self.assertEqual(report["status"], "invalid")
        self.assertEqual(report["reason_code"], "host_diagnostics_receipt_invalid")
        self.assertFalse(report["report_reopened"])

    def test_panel_check_receipt_reopens_as_sanitized_offline_report(self):
        receipt = {
            "schema_version": "pcb-agent-panel-check/1", "generated_at": "2026-12-14T10:00:00Z",
            "cli": {"status": "observed", "connected": False, "version_match": None,
                    "client_version": "4.1.126", "bridge_version": None},
            "extension_registry": {"status": "observed", "recognized": False,
                "dashboard_callback_registered": False, "session_count": 0, "inspected_sessions": 0},
            "panel_open": {"status": "unavailable", "reason_code": "eda_cli_unavailable",
                "callback_registered": False, "live_user_session_count": 0, "open_requested": False,
                "panel_display_confirmed": False, "design_writes": 0,
                "next_step": "启动 EDA"},
            "recovery": {"action": "open_eda_window", "extension_filename": None},
            "panel_display_confirmed": False, "project_read": False,
            "design_writes": 0, "private_path": "D:/private/project.eprj3",
        }
        with tempfile.TemporaryDirectory() as folder:
            source = Path(folder) / "panel-check.json"
            source.write_text(json.dumps(receipt), encoding="utf-8")
            report = analyze_offline_file(source)

        self.assertEqual(report["analysis"], "panel_check_report")
        self.assertEqual(report["status"], "observed")
        self.assertTrue(report["report_reopened"])
        self.assertEqual(report["panel_check"]["panel_open"]["status"], "unavailable")
        self.assertFalse(report["panel_check"]["project_read"])
        self.assertEqual(report["panel_check"]["design_writes"], 0)
        self.assertNotIn("private_path", json.dumps(report))
        self.assertNotIn("private.eprj3", json.dumps(report))

    def test_older_panel_check_receipt_reopens_with_derived_recovery_step(self):
        receipt = {
            "schema_version": "pcb-agent-panel-check/1", "generated_at": "2026-12-14T10:00:00Z",
            "cli": {"status": "observed", "connected": True, "version_match": True,
                    "client_version": "4.1.126", "bridge_version": "4.1.126"},
            "extension_registry": {"status": "observed", "recognized": False,
                "dashboard_callback_registered": False, "session_count": 1, "inspected_sessions": 1},
            "panel_open": {"status": "unavailable", "reason_code": "dashboard_callback_not_registered",
                "callback_registered": False, "live_user_session_count": 1, "open_requested": False,
                "panel_display_confirmed": False, "design_writes": 0},
            "panel_display_confirmed": False, "project_read": False, "design_writes": 0,
        }
        with tempfile.TemporaryDirectory() as folder:
            source = Path(folder) / "old-panel-check.json"
            source.write_text(json.dumps(receipt), encoding="utf-8")
            report = analyze_offline_file(source)

        self.assertEqual(report["analysis"], "panel_check_report")
        self.assertEqual(report["panel_check"]["recovery"]["action"], "import_extension")
        self.assertTrue(report["report_reopened"])

    def test_panel_check_import_receipt_reopens_with_sanitized_extension_filename(self):
        receipt = {
            "schema_version": "pcb-agent-panel-check/1", "generated_at": "2026-12-14T10:00:00Z",
            "cli": {"status": "observed", "connected": True, "version_match": True,
                    "client_version": "4.1.126", "bridge_version": "4.1.126"},
            "extension_registry": {"status": "observed", "recognized": False,
                "dashboard_callback_registered": False, "session_count": 1, "inspected_sessions": 1},
            "panel_open": {"status": "unavailable", "reason_code": "dashboard_callback_not_registered",
                "callback_registered": False, "live_user_session_count": 1, "open_requested": False,
                "panel_display_confirmed": False, "design_writes": 0},
            "recovery": {"action": "import_extension", "extension_filename": "pcb-agent_v0.1.3.eext"},
            "panel_display_confirmed": False, "project_read": False, "design_writes": 0,
        }
        with tempfile.TemporaryDirectory() as folder:
            source = Path(folder) / "panel-check-import.json"
            source.write_text(json.dumps(receipt), encoding="utf-8")
            report = analyze_offline_file(source)

        self.assertEqual(report["analysis"], "panel_check_report")
        self.assertTrue(report["report_reopened"])
        self.assertEqual(report["panel_check"]["recovery"]["action"], "import_extension")
        self.assertEqual(report["panel_check"]["recovery"]["extension_filename"],
                         "pcb-agent_v0.1.3.eext")
        self.assertEqual(report["panel_check"]["recovery"]["commands"][1],
                         "python -m pcb_agent open-panel --receipt local/open-panel.json")
        self.assertEqual(report["panel_check"]["design_writes"], 0)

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

        self.assertEqual(instance.geometry_canvas.create_line.call_count, 2)
        outline = instance.geometry_canvas.create_line.call_args_list[0]
        coordinates = outline.args
        self.assertEqual(outline.kwargs["fill"], "#111827")
        self.assertTrue(all(isinstance(value, (int, float)) for value in coordinates))
        self.assertEqual(len(coordinates), 4)
        self.assertIn("走线/圆弧 1", instance.geometry_preview_status.set.call_args.args[0])
        self.assertIn("板框直线段 1", instance.geometry_preview_status.set.call_args.args[0])
        self.assertIn("Pad 局部几何可导出 2/2 条", instance.geometry_preview_status.set.call_args.args[0])

    def test_selected_pad_highlights_only_its_unique_footprint_center(self):
        report = parse_kicad_pcb(SYNTHETIC_BOARD)
        instance = KernelLauncher.__new__(KernelLauncher)
        instance.analysis_report = report
        instance.kicad_pad_tree = Mock()
        instance.kicad_pad_tree.selection.return_value = ("pad-row-1",)
        instance.kicad_pad_tree.item.return_value = ("R1", "1")
        instance.geometry_canvas = Mock()
        instance.geometry_canvas.winfo_width.return_value = 640
        instance.geometry_canvas.winfo_height.return_value = 260
        instance.geometry_preview_status = Mock()

        instance._display_kicad_pcb_preview(report["preview"])

        marker = instance.geometry_canvas.create_oval.call_args
        self.assertEqual(marker.kwargs["fill"], "#f59e0b")
        self.assertEqual(marker.args[2] - marker.args[0], 10)
        self.assertIn("封装 R1 的中心已高亮", instance.geometry_preview_status.set.call_args.args[0])
        self.assertIn("Pad 坐标仍为封装局部系", instance.geometry_preview_status.set.call_args.args[0])

    def test_selected_net_highlights_only_declared_tracks_and_vias(self):
        report = parse_kicad_pcb(b'''(kicad_pcb
          (net 0 "") (net 1 "SIG") (net 2 "GND")
          (segment (start 0 0) (end 2 0) (width 0.25) (layer "F.Cu") (net 1))
          (segment (start 0 1) (end 2 1) (width 0.25) (layer "F.Cu") (net 2))
          (segment (start 0 2) (end 2 2) (width 0.25) (layer "F.Cu"))
          (via (at 2 0) (size 0.6) (drill 0.3) (layers "F.Cu" "B.Cu") (net 1))
          (via (at 2 1) (size 0.6) (drill 0.3) (layers "F.Cu" "B.Cu") (net 0))
        )''')
        report["analysis"] = "kicad_pcb_import"
        instance = KernelLauncher.__new__(KernelLauncher)
        instance.analysis_report = report
        instance.kicad_net_tree = Mock()
        instance.kicad_net_tree.selection.return_value = ("net-row-1",)
        instance.kicad_net_tree.item.return_value = (1, "SIG", "已观察")
        instance.geometry_canvas = Mock()
        instance.geometry_canvas.winfo_width.return_value = 640
        instance.geometry_canvas.winfo_height.return_value = 260
        instance.geometry_preview_status = Mock()
        instance.analysis_results = Mock()
        instance.geometry_tab = object()

        instance._show_kicad_net_geometry()

        lines = instance.geometry_canvas.create_line.call_args_list
        self.assertEqual([line.kwargs["fill"] for line in lines], ["#f59e0b", "#cbd5e1", "#cbd5e1"])
        self.assertEqual([line.kwargs["width"] for line in lines], [4, 2, 2])
        vias = instance.geometry_canvas.create_oval.call_args_list
        self.assertEqual([via.kwargs["outline"] for via in vias], ["#f59e0b", "#cbd5e1"])
        self.assertIn("高亮 1 段走线、1 个过孔", instance.geometry_preview_status.set.call_args.args[0])
        instance.analysis_results.select.assert_called_once_with(instance.geometry_tab)

        instance.kicad_net_tree.selection.return_value = ()
        instance._clear_kicad_net_highlight()
        self.assertEqual(instance.geometry_canvas.create_line.call_args_list[-1].kwargs["fill"], "#2563eb")

    def test_selected_name_only_net_highlights_its_declared_objects(self):
        report = parse_kicad_pcb(b'''(kicad_pcb
          (segment (start 0 0) (end 2 0) (width 0.25) (layer "F.Cu") (net "GND"))
          (segment (start 0 1) (end 2 1) (width 0.25) (layer "F.Cu") (net "VCC")))''')
        report["analysis"] = "kicad_pcb_import"
        instance = KernelLauncher.__new__(KernelLauncher)
        instance.analysis_report = report
        instance.kicad_net_tree = Mock()
        instance.kicad_net_tree.selection.return_value = ("net-row-1",)
        instance.kicad_net_tree.item.return_value = ("name:GND", "GND", "已观察")
        instance.geometry_canvas = Mock()
        instance.geometry_canvas.winfo_width.return_value = 640
        instance.geometry_canvas.winfo_height.return_value = 260
        instance.geometry_preview_status = Mock()
        instance.analysis_results = Mock()
        instance.geometry_tab = object()

        instance._show_kicad_net_geometry()

        self.assertEqual([line.kwargs["fill"] for line in instance.geometry_canvas.create_line.call_args_list],
                         ["#f59e0b", "#cbd5e1"])
        self.assertIn("高亮 1 段走线", instance.geometry_preview_status.set.call_args.args[0])

    def test_unknown_or_unconnected_net_does_not_jump_to_highlight(self):
        instance = KernelLauncher.__new__(KernelLauncher)
        instance.kicad_net_tree = Mock()
        instance.kicad_net_tree.selection.return_value = ("net-row-1",)
        instance.kicad_net_status = Mock()
        instance.analysis_results = Mock()
        instance._display_geometry_preview = Mock()

        for values in (("0", "（未连接声明）", "已观察"), ("1", "未知", "未知")):
            instance.kicad_net_tree.item.return_value = values
            instance._show_kicad_net_geometry()
        instance._display_geometry_preview.assert_not_called()
        instance.analysis_results.select.assert_not_called()
        self.assertIn("非零 Net", instance.kicad_net_status.set.call_args.args[0])

    def test_native_geometry_csv_exports_only_preview_objects(self):
        report = parse_kicad_pcb(SYNTHETIC_BOARD)
        rows = list(csv.DictReader(kicad_geometry_csv(report).splitlines()))

        self.assertEqual([row["object_type"] for row in rows], [
            "board_outline_segment", "track_segment", "footprint",
        ])
        self.assertEqual(rows[0]["layer"], "Edge.Cuts")
        self.assertEqual((rows[0]["x"], rows[0]["y"], rows[0]["end_x"], rows[0]["end_y"]),
                         ("0", "0", "10", "0"))
        self.assertEqual((rows[2]["reference"], rows[2]["side"], rows[2]["x"], rows[2]["y"]),
                         ("R1", "front", "5", "7"))
        self.assertEqual(rows[0]["evidence_scope"], "partial_preview")

    def test_geometry_csv_exports_declared_track_and_via_nets_as_non_connectivity_facts(self):
        source = b'''(kicad_pcb
          (net 0 "") (net 1 "SIG")
          (segment (start 0 0) (end 2 0) (width 0.2) (layer "F.Cu") (net 1 "SIG"))
          (via (at 2 0) (size 0.6) (drill 0.3) (layers "F.Cu" "B.Cu") (net 1))
        )'''
        rows = list(csv.DictReader(kicad_geometry_csv(parse_kicad_pcb(source)).splitlines()))

        self.assertEqual([(row["net_code"], row["net_name"], row["net_status"], row["net_semantics"])
                          for row in rows], [
            ("1", "SIG", "observed", "declared_assignment_not_connectivity"),
            ("1", "SIG", "observed", "declared_assignment_not_connectivity"),
        ])
        self.assertTrue(all(row["schema_id"] == "pcb-agent-kicad-geometry/3" for row in rows))
        self.assertEqual((rows[0]["width"], rows[0]["width_status"]), ("0.2", "observed"))
        self.assertEqual((rows[1]["drill"], rows[1]["drill_status"]), ("0.3", "observed"))

    def test_geometry_csv_cli_writes_preview_and_local_receipt(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            source = root / "synthetic.kicad_pcb"
            source.write_bytes(SYNTHETIC_BOARD)
            with patch("pcb_agent.__main__.Path.cwd", return_value=root), \
                    contextlib.redirect_stdout(io.StringIO()) as output:
                status = cli_main([
                    "geometry-csv", "--input", str(source), "--output", "local/geometry.csv",
                    "--receipt", "local/geometry-receipt.json",
                ])

            self.assertEqual(status, 0)
            summary = json.loads(output.getvalue())
            self.assertFalse(summary["eda_access"])
            self.assertEqual(summary["design_writes"], 0)
            rows = list(csv.DictReader((root / "local/geometry.csv").read_text(encoding="utf-8").splitlines()))
            self.assertEqual([row["object_type"] for row in rows], [
                "board_outline_segment", "track_segment", "footprint",
            ])
            receipt = json.loads((root / "local/geometry-receipt.json").read_bytes())
            self.assertEqual(receipt["schema_version"], "pcb-agent-kicad-geometry-csv/3")
            self.assertEqual(receipt["rows"], 3)
            self.assertFalse(receipt["eda_access"])

    def test_native_inventory_csv_preserves_known_and_unknown_counts(self):
        inventory = {
            "footprints": {"count": 2, "unknown": False},
            "board_outline_segments": {"count": None, "unknown": True,
                                       "reason": "unsupported_edge_cuts_primitive"},
            "=@HYPERLINK(\"x\")": {"count": None, "unknown": True, "reason": "=2+2"},
        }
        rows = list(csv.reader(kicad_inventory_csv(inventory).splitlines()))

        self.assertEqual(rows[0], ["schema_id", "object_type", "count", "unknown", "reason"])
        self.assertEqual(rows[1], ["pcb-agent-kicad-inventory/1", "footprints", "2", "False", ""])
        self.assertEqual(rows[2], ["pcb-agent-kicad-inventory/1", "board_outline_segments", "UNKNOWN", "True",
                                   "unsupported_edge_cuts_primitive"])
        self.assertEqual(rows[3], ["pcb-agent-kicad-inventory/1", "'=@HYPERLINK(\"x\")", "UNKNOWN", "True", "'=2+2"])

    def test_pad_details_csv_keeps_footprint_local_frame_and_declared_net(self):
        report = parse_kicad_pcb(SYNTHETIC_BOARD)
        rows = list(csv.DictReader(kicad_pad_details_csv(report).splitlines()))

        self.assertEqual(len(rows), 2)
        self.assertEqual((rows[0]["footprint_reference"], rows[0]["pad_number"], rows[0]["shape"]),
                         ("R1", "1", "rect"))
        self.assertEqual((rows[0]["coordinate_frame"], rows[0]["local_x"], rows[0]["local_y"]),
                         ("footprint_local", "0", "0"))
        self.assertEqual((rows[0]["width"], rows[0]["height"], rows[0]["declared_net_name"]),
                         ("1", "1", "SIG (A)"))
        self.assertEqual(rows[0]["declared_net_status"], "observed")
        self.assertEqual(rows[0]["evidence_scope"], "partial_preview")
        self.assertEqual((rows[1]["pad_number"], rows[1]["declared_net_name"], rows[1]["declared_net_status"]),
                         ("2", "", "unknown"))

    def test_kicad_export_bundle_contains_path_free_analysis_and_preview_artifacts(self):
        report = parse_kicad_pcb(SYNTHETIC_BOARD)
        report["analysis"] = "kicad_pcb_import"
        report["source_path"] = r"D:\private\customer-board.kicad_pcb"
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            source = root / "customer-board.kicad_pcb"
            source.write_bytes(SYNTHETIC_BOARD)
            first = write_kicad_export_bundle(report, root, source)

            self.assertEqual(first.name, f"pcb-agent-kicad-{report['source_sha256'][:12]}")
            self.assertEqual({path.name for path in first.iterdir()}, {
                "analysis.json", "inventory.csv", "geometry.csv", "pad-details.csv", "net-inventory.csv",
                "pcb-ir-v1.json", "manifest.json",
            })
            with self.assertRaises(FileExistsError):
                write_kicad_export_bundle(report, root, source)
            analysis_text = (first / "analysis.json").read_text(encoding="utf-8")
            analysis = json.loads(analysis_text)
            manifest = json.loads((first / "manifest.json").read_text(encoding="utf-8"))
            pcb_ir = decode_ir((first / "pcb-ir-v1.json").read_bytes())
            geometry_rows = list(csv.DictReader((first / "geometry.csv").read_text(encoding="utf-8").splitlines()))
            pad_rows = list(csv.DictReader((first / "pad-details.csv").read_text(encoding="utf-8").splitlines()))
            net_rows = list(csv.DictReader((first / "net-inventory.csv").read_text(encoding="utf-8").splitlines()))

        self.assertIsNone(analysis["source_path"])
        self.assertNotIn("customer-board.kicad_pcb", analysis_text)
        self.assertEqual(manifest["schema_version"], "pcb-agent-kicad-export-bundle/2")
        self.assertEqual(manifest["files"], ["analysis.json", "inventory.csv", "geometry.csv",
                                             "pad-details.csv", "net-inventory.csv", "pcb-ir-v1.json"])
        self.assertEqual(len(pcb_ir.project.boards[0].components), 1)
        self.assertEqual(len(pcb_ir.project.boards[0].components[0].pads), 2)
        self.assertEqual(manifest["evidence_scope"], "partial_preview")
        self.assertFalse(manifest["eda_access"])
        self.assertEqual(manifest["design_writes"], 0)
        self.assertEqual((pad_rows[0]["footprint_reference"], pad_rows[0]["pad_number"]), ("R1", "1"))
        self.assertEqual(net_rows[0]["declared_name"], "")
        self.assertEqual(net_rows[0]["status"], "observed")
        self.assertEqual([row["object_type"] for row in geometry_rows], [
            "board_outline_segment", "track_segment", "footprint",
        ])

    def test_kicad_export_bundle_rejects_non_kicad_analysis(self):
        with tempfile.TemporaryDirectory() as folder:
            with self.assertRaises(ValueError):
                write_kicad_export_bundle({"analysis": "pcb_ir", "status": "valid"}, Path(folder),
                                          Path(folder) / "board.kicad_pcb")

    def test_kicad_export_bundle_rejects_source_change_without_partial_output(self):
        report = parse_kicad_pcb(SYNTHETIC_BOARD)
        report["analysis"] = "kicad_pcb_import"
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            source = root / "board.kicad_pcb"
            source.write_bytes(SYNTHETIC_BOARD + b"\n")
            with self.assertRaisesRegex(ValueError, "source_changed_since_import"):
                write_kicad_export_bundle(report, root, source)
            self.assertEqual(list(root.iterdir()), [source])

    def test_kicad_ir_export_builds_partial_typed_model_from_unchanged_source(self):
        with tempfile.TemporaryDirectory() as folder:
            source = Path(folder) / "synthetic.kicad_pcb"
            output = Path(folder) / "synthetic-pcb-ir-v1.json"
            source.write_bytes(SYNTHETIC_BOARD)
            report = parse_kicad_pcb(SYNTHETIC_BOARD)
            instance = KernelLauncher.__new__(KernelLauncher)
            instance.root = None
            instance.analysis_path = source
            instance.analysis_report = {**report, "analysis": "kicad_pcb_import", "status": "partial"}
            instance.analysis_status = Mock()

            tkinter_module = ModuleType("tkinter")
            filedialog_module = ModuleType("tkinter.filedialog")
            filedialog_module.asksaveasfilename = Mock(return_value=str(output))
            tkinter_module.filedialog = filedialog_module
            with patch.dict(sys.modules, {
                "tkinter": tkinter_module,
                "tkinter.filedialog": filedialog_module,
            }):
                instance.export_kicad_pcb_ir_v1()

            exported = json.loads(output.read_text(encoding="utf-8"))
            self.assertEqual(exported["schema_id"], "pcb-agent-project-ir/1")
            self.assertEqual(exported["adapter"]["adapter_id"], "kicad-pcb-import")
            self.assertEqual(len(exported["project"]["boards"]), 1)
            self.assertEqual(exported["project"]["boards"][0]["coverage"]["primitives"]["status"], "partial")
            self.assertIn("partial", instance.analysis_status.set.call_args.args[0])
            self.assertNotIn(str(source), output.read_text(encoding="utf-8"))
            with self.assertRaises(FileExistsError):
                output.open("x", encoding="utf-8")

    def test_kicad_ir_export_rejects_source_changed_since_import(self):
        with tempfile.TemporaryDirectory() as folder:
            source = Path(folder) / "synthetic.kicad_pcb"
            source.write_bytes(SYNTHETIC_BOARD + b"\n")
            prior_digest = parse_kicad_pcb(SYNTHETIC_BOARD)["source_sha256"]

            with self.assertRaisesRegex(ValueError, "source_changed_since_import"):
                kicad_pcb_ir_v1_json(source, prior_digest)

    def test_partial_import_shows_counts_and_enables_native_csv_export(self):
        report = parse_kicad_pcb(SYNTHETIC_BOARD)
        report["analysis"] = "kicad_pcb_import"
        instance = KernelLauncher.__new__(KernelLauncher)
        instance.analysis_results = Mock()
        instance.geometry_tab = object()
        instance.inventory_tab = object()
        instance.ir_pose_tab = object()
        instance.analysis_json_tab = object()
        instance.analysis_export_button = Mock()
        instance.analysis_inventory_csv_button = Mock()
        instance.analysis_geometry_csv_button = Mock()
        instance.analysis_status = Mock()
        instance.ir_distance_points = {}
        for name in ("_display_analysis", "_display_inventory", "_display_geometry_preview",
                     "_display_ir_board_choices", "_display_ir_pose_preview", "_update_ir_distance_controls"):
            setattr(instance, name, Mock())

        instance._show_analysis_report(report)

        instance.analysis_results.select.assert_called_once_with(instance.geometry_tab)
        instance.analysis_inventory_csv_button.configure.assert_called_once_with(state="normal")
        instance.analysis_geometry_csv_button.configure.assert_called_once_with(state="normal")
        instance._display_inventory.assert_called_once_with(report["inventory"])
        instance.analysis_status.set.assert_called_once()
        self.assertIn("封装 1", instance.analysis_status.set.call_args.args[0])

    def test_pad_list_search_preserves_unknown_local_data_and_builtin_input_clears_it(self):
        class Variable:
            def __init__(self, value=""):
                self.value = value

            def get(self):
                return self.value

            def set(self, value):
                self.value = value

        rows = {}
        tree = Mock()
        tree.get_children.side_effect = lambda: tuple(rows)
        tree.delete.side_effect = lambda item: rows.pop(item)
        tree.insert.side_effect = lambda _parent, _index, values: rows.setdefault(str(len(rows)), values)

        report = parse_kicad_pcb(SYNTHETIC_BOARD)
        report["analysis"] = "kicad_pcb_import"
        instance = KernelLauncher.__new__(KernelLauncher)
        instance.analysis_report = report
        instance.kicad_pad_tree = tree
        instance.kicad_pad_search = Variable()
        instance.kicad_pad_status = Mock()

        instance._display_kicad_pad_list(report)
        self.assertEqual(len(rows), 2)
        instance.kicad_pad_search.set("SIG (A)")
        instance._display_kicad_pad_list(report)
        self.assertEqual(len(rows), 1)
        signal_pad = next(iter(rows.values()))
        self.assertEqual((signal_pad[0], signal_pad[1], signal_pad[6], signal_pad[7]),
                         ("R1", "1", "SIG (A)", "已观察"))
        self.assertEqual((signal_pad[8], signal_pad[9]), ("封装局部", "0, 0"))

        instance.kicad_pad_search.set("2")
        instance._display_kicad_pad_list(report)
        unknown_pad = next(iter(rows.values()))
        self.assertEqual((unknown_pad[1], unknown_pad[6], unknown_pad[7]), ("2", "未知", "未知"))
        self.assertEqual((unknown_pad[8], unknown_pad[9]), ("封装局部", "1, 0"))

        instance.analysis_file = Mock()
        instance.analysis_run_button = Mock()
        instance.analysis_export_button = Mock()
        instance.analysis_status = Mock()
        with patch("pcb_agent.ipc.launcher.offline_example_path", return_value=Path("sample.kicad_pcb")) as example, \
                patch.object(instance, "run_analysis") as run_analysis:
            self.assertIn("kicad-pad-preview.kicad_pcb", OFFLINE_EXAMPLES)
            instance.run_builtin_example("kicad-pad-preview.kicad_pcb")

        example.assert_called_once_with("kicad-pad-preview.kicad_pcb")
        run_analysis.assert_called_once_with()
        self.assertEqual(instance.kicad_pad_search.get(), "")
        self.assertEqual(rows, {})

    def test_net_list_shows_declared_membership_and_unknown_without_connectivity_claim(self):
        rows = {}
        tree = Mock()
        tree.get_children.side_effect = lambda: tuple(rows)
        tree.delete.side_effect = lambda item: rows.pop(item)
        tree.insert.side_effect = lambda _parent, _index, values: rows.setdefault(str(len(rows)), values)
        status = Mock()
        report = parse_kicad_pcb(SYNTHETIC_BOARD)
        report["analysis"] = "kicad_pcb_import"
        instance = KernelLauncher.__new__(KernelLauncher)
        instance.analysis_report = report
        instance.kicad_net_tree = tree
        instance.kicad_net_status = status

        instance._display_kicad_net_list(report)

        by_code = {row[0]: row for row in rows.values()}
        self.assertEqual(by_code["0"][1:4], ("（未连接声明）", "已观察", "0"))
        self.assertEqual(by_code["1"][1:4], ("SIG (A)", "已观察", "1"))
        self.assertEqual(by_code["未知"][2], "未知")
        self.assertIn("不代表实际电气连通或 DRC", status.set.call_args.args[0])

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
