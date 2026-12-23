from __future__ import annotations

import contextlib
from dataclasses import replace
import hashlib
import io
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import Mock, patch

from pcb_agent.adapters.lceda.cli import OfficialCli
from pcb_agent.core.pcb_ir_v1 import CoverageStatus, build_ir, decode_ir, to_dict
from pcb_agent.ipc.launcher import (analyze_offline_file, main, pcb_ir_inventory,
                                    pcb_ir_inventory_csv, read_only_cli_diagnostics, save_offline_report,
                                    KernelLauncher,
                                    OFFLINE_EXAMPLES)
from tests.test_pcb_ir_v1 import AdapterVersion, build_ir, project_fixture, to_dict
from tests.test_routing_from_ir import constrained_board, observed, q


EXAMPLES = Path(__file__).resolve().parents[1] / "examples"


def with_exact_corner_radius_facts(board):
    components = []
    for component in board.components:
        pads = tuple(replace(
            pad, shape=replace(pad.shape, corner_radius=observed(
                q("0"), f"/pads/{pad.pad_id}/corner_radius", pad.pad_id,
            )),
        ) for pad in component.pads)
        components.append(replace(component, pads=pads))
    return replace(board, components=tuple(components))


class LauncherAnalysisTests(unittest.TestCase):
    def test_autodesign_candidate_view_clears_when_analysis_changes(self):
        instance = KernelLauncher.__new__(KernelLauncher)
        instance.autodesign_candidate_tree = Mock()
        instance.autodesign_candidate_tree.get_children.return_value = ("previous-candidate",)
        instance.autodesign_status = Mock()

        instance._display_autodesign_candidates(None)

        instance.autodesign_candidate_tree.delete.assert_called_once_with("previous-candidate")
        self.assertIn("打开已有结果", instance.autodesign_status.set.call_args.args[0])

    def test_autodesign_analysis_status_distinguishes_invalid_and_infeasible(self):
        invalid = KernelLauncher._autodesign_analysis_status({
            "status": "invalid", "reason_code": "autodesign_ir_rules_unknown",
        })
        infeasible = KernelLauncher._autodesign_analysis_status({
            "status": "infeasible", "candidate_count": 2, "eligible_candidate_count": 0,
            "pareto_candidate_count": 0,
        })

        self.assertIn("输入无效：autodesign_ir_rules_unknown", invalid)
        self.assertNotIn("独立网格未通过", invalid)
        self.assertIn("没有通过独立网格复核的可行候选", infeasible)

    def test_routing_retry_receipt_reopens_with_trial_summary(self):
        receipt = {
            "schema_version": "pcb-agent-design-plan-receipt/1",
            "plan_kind": "routing_from_pcb_ir_grid_retry",
            "status": "candidate",
            "result": {
                "schema": "pcb-agent-routing-ir/1",
                "status": "candidate",
                "grid_retry": {
                    "trials": [{"trial_index": 0}, {"trial_index": 1}],
                    "selected_grid_pitch_mm": "0.25",
                },
            },
        }
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "routing-ir-retry.json"
            path.write_text(json.dumps(receipt), encoding="utf-8")
            report = analyze_offline_file(path)

        self.assertEqual(report["analysis"], "routing_ir_retry")
        self.assertEqual(report["status"], "observed")
        self.assertTrue(report["report_reopened"])
        self.assertEqual(report["retry"]["selected_grid_pitch_mm"], "0.25")

    def test_offline_launcher_runs_bounded_routing_retry_request(self):
        project = replace(project_fixture(), boards=(with_exact_corner_radius_facts(constrained_board()),))
        model = build_ir(project, AdapterVersion("lceda", "4.1.126", "4.1.126", "1.6.31"))
        request = {
            "pcb_ir": to_dict(model),
            "board_id": "board-1",
            "grid_pitch_mm_candidates": ["1", "0.5"],
            "rules": {},
        }
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "routing-ir-retry-input.json"
            path.write_text(json.dumps(request), encoding="utf-8")
            report = analyze_offline_file(path)

        self.assertEqual(report["analysis"], "routing_ir_retry")
        self.assertEqual(report["status"], "complete")
        self.assertEqual(len(report["retry"]["trials"]), 2)
        self.assertEqual(report["selected_grid_pitch_mm"], "0.5")
        self.assertFalse(report["eda_access"])
        self.assertEqual(report["design_writes"], 0)

    def test_autodesign_candidate_view_shows_feasibility_frontier_and_quality_metrics(self):
        instance = KernelLauncher.__new__(KernelLauncher)
        instance.autodesign_candidate_tree = Mock()
        instance.autodesign_candidate_tree.get_children.return_value = ()
        instance.autodesign_status = Mock()
        instance._display_autodesign_candidates({
            "analysis": "autodesign_from_pcb_ir", "board_id": "synthetic-board",
            "status": "complete", "candidate_count": 1, "eligible_candidate_count": 1,
            "pareto_candidate_count": 1, "selected_candidate_id": "candidate-1",
            "result": {"candidates": [{
                "placement_candidate_id": "candidate-1", "eligible": True, "pareto_optimal": True,
                "placement_objectives": {"hpwl": "2.5", "movement_from_current": "3",
                                          "placement_spread": "1"},
                "routing": {"summary": {"via_count": 0, "length_mm_estimate": "4.5"},
                            "independent_verification": {"status": "pass"}},
            }]},
        })

        values = instance.autodesign_candidate_tree.insert.call_args.kwargs["values"]
        self.assertEqual(values, (
            "candidate-1 · 已选", "可行", "是", "pass", 0, "4.5", "2.5", "3", "1",
        ))
        self.assertIn("输入的 PCB-IR/规则由调用方提供", instance.autodesign_status.set.call_args.args[0])

    def test_multiterminal_pcb_ir_autodesign_preview_saves_and_recomputes_on_reopen(self):
        source = EXAMPLES / "autodesign-ir.multiterminal.synthetic.json"
        self.assertIn(source.name, OFFLINE_EXAMPLES)
        original_bytes = source.read_bytes()
        first = analyze_offline_file(source)

        self.assertEqual(first["analysis"], "autodesign_from_pcb_ir")
        self.assertEqual(first["status"], "complete")
        self.assertEqual(first["candidate_count"], len(first["result"]["candidates"]))
        self.assertGreater(first["eligible_candidate_count"], 0)
        self.assertGreater(first["pareto_candidate_count"], 0)
        self.assertEqual(first["result"]["chosen"]["independent_verification_status"], "pass")
        self.assertFalse(first["eda_access"])
        self.assertEqual(first["design_writes"], 0)
        self.assertFalse(first["input_project_identity_authenticated"])

        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            saved_path = root / "autodesign-preview.json"
            save_offline_report(saved_path, first, input_path=source)
            saved = json.loads(saved_path.read_text(encoding="utf-8"))
            saved["result"] = {"tampered": True}
            saved_path.write_text(json.dumps(saved), encoding="utf-8")
            saved_sha256 = hashlib.sha256(saved_path.read_bytes()).hexdigest()
            reopened = analyze_offline_file(saved_path)

        self.assertEqual(reopened["analysis"], "autodesign_from_pcb_ir")
        self.assertEqual(reopened["status"], "complete")
        self.assertTrue(reopened["report_reopened"])
        self.assertTrue(reopened["recomputed_from_saved_input"])
        self.assertEqual(reopened["source_receipt_sha256"], saved_sha256)
        self.assertEqual(reopened["result"], first["result"])
        self.assertEqual(source.read_bytes(), original_bytes)
        self.assertEqual(reopened["design_writes"], 0)
        self.assertIn("独立网格通过", KernelLauncher._autodesign_analysis_status(reopened))

    def make_cli_client(self, extension_status):
        client = Mock(spec_set=OfficialCli)
        client.read_only_status.return_value = {
            "connected": True, "version_match": True,
            "client_version": "4.1.126", "bridge_version": "4.1.126", "mode": "online",
        }
        client.read_only_capability_summary.return_value = {
            "schema_version": "jlc-eda-cli-capabilities/1", "capabilities": {},
        }
        client.read_only_extension_status.return_value = extension_status
        client.read_only_sessions_value.return_value = []
        return client

    def test_inventory_csv_preserves_unknown_coverage(self):
        csv_text = pcb_ir_inventory_csv({
            "boards": {"observed": 1, "expected": None, "status": "unknown"},
            "components": {"observed": 2, "expected": 2, "status": "complete"},
        })
        self.assertIn("pcb-agent-inventory/1,Board,1,UNKNOWN,unknown", csv_text)
        self.assertIn("pcb-agent-inventory/1,器件,2,2,complete", csv_text)
        self.assertEqual(csv_text.count("pcb-agent-inventory/1"), 6)

    def test_cli_diagnostics_keeps_extension_recognition_path_free(self):
        client = self.make_cli_client({
            "recognized": True, "session_count": 2,
            "inspected_sessions": 2, "complete": True,
            "session_ids": ["private"], "paths": ["private"],
        })
        with patch("pcb_agent.ipc.launcher.shutil.which", return_value="lceda-pro.exe"), \
                patch("pcb_agent.ipc.launcher.OfficialCli", return_value=client), \
                patch("pcb_agent.ipc.launcher.FixedRuntime") as runtime:
            report = read_only_cli_diagnostics()
        self.assertEqual(report["extension_status"], {
            "recognized": True, "session_count": 2,
            "inspected_sessions": 2, "complete": True,
            "dashboard_callback_registered": None,
        })
        self.assertNotIn("private", json.dumps(report))
        self.assertEqual(report["errors"], [])
        self.assertEqual(report["project_observation"], {
            "status": "unavailable", "read_only": True, "design_writes": 0,
            "reason": "no_active_user_session",
        })
        self.assertEqual(report["design_writes"], 0)
        client.read_only_sessions_value.assert_called_once_with()
        runtime.assert_not_called()

    def test_incomplete_cli_extension_scan_stays_unknown(self):
        client = self.make_cli_client({
            "recognized": False, "session_count": 9,
            "inspected_sessions": 8, "complete": False,
        })
        with patch("pcb_agent.ipc.launcher.shutil.which", return_value="lceda-pro.exe"), \
                patch("pcb_agent.ipc.launcher.OfficialCli", return_value=client), \
                patch("pcb_agent.ipc.launcher.FixedRuntime") as runtime:
            report = read_only_cli_diagnostics()
        self.assertIsNone(report["extension_status"]["recognized"])
        self.assertFalse(report["extension_status"]["complete"])
        self.assertIsNone(report["extension_status"]["dashboard_callback_registered"])
        self.assertEqual(report["errors"], [])
        self.assertEqual(report["design_writes"], 0)
        client.read_only_sessions_value.assert_called_once_with()
        runtime.assert_not_called()

    def test_valid_pcb_ir_shows_inventory_and_keeps_unknown_coverage(self):
        path = EXAMPLES / "pcb-ir-valid.json"
        report = analyze_offline_file(path)
        self.assertEqual(report["status"], "valid")
        self.assertEqual(
            {key: (row["observed"], row["expected"], row["status"])
             for key, row in report["inventory"].items()},
            {
                "boards": (1, 1, "complete"),
                "components": (1, 1, "complete"),
                "logical_pins": (2, 2, "complete"),
                "physical_pads": (2, 2, "complete"),
                "nets": (1, 1, "complete"),
                "explicit_nc": (1, 1, "complete"),
            },
        )

        model = decode_ir(path.read_bytes())
        coverage = dict(model.project.coverage)
        coverage["boards"] = replace(
            coverage["boards"], status=CoverageStatus.UNKNOWN,
            expected=None, observed=None, omitted_reason="board_inventory_unavailable",
        )
        incomplete = replace(model, project=replace(model.project, coverage=coverage))
        self.assertEqual(pcb_ir_inventory(incomplete)["boards"], {
            "observed": 1, "expected": None, "status": "unknown",
        })
        board = model.project.boards[0]
        board_coverage = dict(board.coverage)
        board_coverage["nets"] = replace(
            board_coverage["nets"], status=CoverageStatus.PARTIAL,
            expected=3, observed=1, omitted_reason="net_inventory_partial",
        )
        partial_board = replace(board, coverage=board_coverage)
        partial = replace(model, project=replace(model.project, boards=(partial_board,)))
        self.assertEqual(pcb_ir_inventory(partial)["nets"], {
            "observed": 1, "expected": 3, "status": "partial",
        })

    def test_analysis_report_reopens_embedded_pcb_ir(self):
        payload = json.loads((EXAMPLES / "pcb-ir-valid.json").read_bytes())
        with tempfile.TemporaryDirectory() as directory:
            source = Path(directory) / "analysis-report.json"
            source.write_text(json.dumps({
                "schema_version": "pcb-agent-analysis-report/1",
                "scope": "current_plugin_capture", "read_only": True,
                "design_writes": 0, "limitations": ["unknown preserved"], "pcb_ir": payload,
            }), encoding="utf-8")
            report = analyze_offline_file(source)
        self.assertEqual(report["analysis"], "pcb_analysis_report")
        self.assertEqual(report["status"], "valid", report.get("diagnostics"))
        self.assertEqual(report["source_report"]["design_writes"], 0)
        self.assertEqual(report["inventory"]["boards"]["observed"], 1)

    def test_offline_analysis_report_round_trip_revalidates_embedded_pcb_ir(self):
        payload = json.loads((EXAMPLES / "pcb-ir-valid.json").read_bytes())
        with tempfile.TemporaryDirectory() as directory:
            source = Path(directory) / "pcb-ir.json"
            source.write_text(json.dumps(payload), encoding="utf-8")
            first = analyze_offline_file(source)
            self.assertEqual(first["pcb_ir"], payload)

            report_path = Path(directory) / "analysis.json"
            save_offline_report(report_path, first, input_path=source)
            saved = json.loads(report_path.read_bytes())
            saved["status"] = "invalid"
            saved["inventory"] = {"boards": {"observed": 999, "status": "complete"}}
            report_path.write_text(json.dumps(saved), encoding="utf-8")

            reopened = analyze_offline_file(report_path)

        self.assertEqual(reopened["analysis"], "pcb_offline_analysis_report")
        self.assertEqual(reopened["status"], "valid", reopened.get("diagnostics"))
        self.assertEqual(reopened["inventory"]["boards"]["observed"], 1)
        self.assertEqual(reopened["pcb_ir"], payload)
        csv_text = pcb_ir_inventory_csv(reopened["inventory"])
        self.assertIn("pcb-agent-inventory/1,Board,1,1,complete", csv_text)

    def test_saved_geometry_results_recompute_embedded_input(self):
        source_payload = json.loads((EXAMPLES / "geometry-point-distance.json").read_bytes())
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source = root / "point-distance.json"
            source.write_text(json.dumps(source_payload), encoding="utf-8")
            first = analyze_offline_file(source)
            self.assertEqual(first["result"]["distance"], "5")

            offline_report = dict(first, status="invalid", result={"distance": "999", "distance_unit": "mm"})
            offline_path = root / "tampered-offline-report.json"
            offline_path.write_text(json.dumps(offline_report), encoding="utf-8")
            reopened_offline = analyze_offline_file(offline_path)

            geometry_receipt = {
                "schema_version": "pcb-agent-geometry-result/1",
                "status": "unknown", "input": source_payload,
                "result": {"distance": "999", "distance_unit": "mm"},
                "eda_access": False, "design_writes": 0,
            }
            receipt_path = root / "tampered-geometry-receipt.json"
            receipt_path.write_text(json.dumps(geometry_receipt), encoding="utf-8")
            reopened_receipt = analyze_offline_file(receipt_path)

        for report in (reopened_offline, reopened_receipt):
            self.assertEqual(report["analysis"], "geometry_point_distance")
            self.assertEqual(report["status"], "complete")
            self.assertEqual(report["result"]["distance"], "5")
            self.assertEqual(report["input"], source_payload)

    def test_synthetic_native_capture_converts_to_valid_offline_analysis(self):
        from tests.test_g0_runner import synthetic_fixture

        _target, native, model, pins, libraries = synthetic_fixture()
        payload = {
            "schematic_netlist": native, "pcb_netlist": native,
            "physical_components": model["snapshot"]["components"],
            "physical_pads": model["snapshot"]["pads"],
            "schematic_pins": pins["pins"], "library_bindings": libraries,
        }
        with tempfile.TemporaryDirectory() as directory:
            source = Path(directory) / "synthetic-native-capture.json"
            source.write_text(json.dumps(payload), encoding="utf-8")
            before = source.read_bytes()
            report = analyze_offline_file(source)
            self.assertEqual(source.read_bytes(), before)

        self.assertEqual(report["analysis"], "native_capture_conversion")
        self.assertEqual(report["status"], "valid", report.get("diagnostics", report))
        self.assertEqual(report["pcb_ir"]["adapter"]["editor_version"], "unknown")
        self.assertEqual(
            {key: row["observed"] for key, row in report["inventory"].items()},
            {"boards": 1, "components": 14, "logical_pins": 84,
             "physical_pads": 96, "nets": 19, "explicit_nc": 8},
        )
        self.assertFalse(report["eda_access"])
        self.assertFalse(report["input_project_identity_authenticated"])
        self.assertEqual(report["design_writes"], 0)

    def test_offline_files_produce_real_results_and_preserve_inputs(self):
        geometry = analyze_offline_file(EXAMPLES / "geometry-touching.json")
        self.assertEqual(geometry["result"]["relation"], "touching")
        self.assertEqual(geometry["status"], "complete")
        model = analyze_offline_file(EXAMPLES / "pcb-ir-valid.json")
        self.assertEqual(model["status"], "valid")
        self.assertEqual(model["error_count"], 0)
        for report in (geometry, model):
            self.assertFalse(report["eda_access"])
            self.assertFalse(report["input_project_identity_authenticated"])
            self.assertEqual(report["design_writes"], 0)

        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source = root / "input.json"
            payload = json.loads((EXAMPLES / "pcb-ir-valid.json").read_bytes())
            payload["adapter"]["adapter_id"] = "wrong-adapter"
            source.write_text(json.dumps(payload), encoding="utf-8")
            before = source.read_bytes()
            invalid = analyze_offline_file(source)
            self.assertEqual(invalid["status"], "invalid")
            self.assertIsNone(invalid["inventory"])
            self.assertIn("adapter_identity_mismatch", {row["code"] for row in invalid["diagnostics"]})
            with self.assertRaises(ValueError):
                save_offline_report(source, invalid, input_path=source)
            target = root / "result.json"
            save_offline_report(target, invalid, input_path=source)
            self.assertEqual(json.loads(target.read_bytes()), invalid)
            with self.assertRaises(FileExistsError):
                save_offline_report(target, geometry, input_path=source)
            self.assertEqual(source.read_bytes(), before)
            source.write_text("{", encoding="utf-8")
            self.assertEqual(analyze_offline_file(source)["reason_code"], "capture_artifact_invalid_json")

            with contextlib.redirect_stdout(io.StringIO()):
                self.assertEqual(main(["--self-check", "--self-check-output", str(root / "check.json")]), 0)
            self.assertEqual(json.loads((root / "check.json").read_bytes())["status"], "ok")

    def test_valid_multi_board_analysis_keeps_independent_preview_choices(self):
        model = decode_ir((EXAMPLES / "pcb-ir-valid.json").read_bytes())
        first = model.project.boards[0]
        coverage = dict(first.coverage)
        for name in ("components", "nets", "bindings", "pads"):
            coverage[name] = replace(coverage[name], expected=0, observed=0)
        second = replace(
            first, board_id="BOARD-2", identity=replace(first.identity, native_id="BOARD-NATIVE-2"),
            pcb_document=replace(first.pcb_document, value=replace(first.pcb_document.value, native_id="PCB-NATIVE-2")),
            components=(), nets=(), bindings=(), no_connects=first.no_connects, coverage=coverage,
        )
        project_coverage = dict(model.project.coverage)
        project_coverage["boards"] = replace(project_coverage["boards"], expected=2, observed=2)
        payload = to_dict(build_ir(replace(model.project, boards=(first, second), coverage=project_coverage), model.adapter))
        with tempfile.TemporaryDirectory() as directory:
            source = Path(directory) / "multi-board.json"
            source.write_text(json.dumps(payload), encoding="utf-8")
            report = analyze_offline_file(source)
        self.assertEqual(report["status"], "valid", report.get("diagnostics"))
        self.assertIsNone(report["selected_board_id"])
        self.assertEqual(report["pose_preview"]["reason"], "board_selection_ambiguous")
        self.assertEqual([row["board_id"] for row in report["pose_previews"]], [first.board_id, "BOARD-2"])
        self.assertEqual(report["pose_previews"][0]["scene"]["status"], "preview")
        self.assertEqual(report["pose_previews"][1]["scene"]["items"], [])


if __name__ == "__main__":
    unittest.main()
