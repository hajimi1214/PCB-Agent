from decimal import Decimal
import contextlib
import io
import json
from pathlib import Path
import tempfile
import unittest
from dataclasses import replace
from unittest.mock import patch

from pcb_agent.__main__ import main
from pcb_agent.core.pcb_ir_v1 import AdapterVersion, build_ir, to_dict
from pcb_agent.core.routing_from_ir import RoutingIrError
from pcb_agent.core.routing_retry import (
    MAX_GRID_RETRY_PITCHES,
    _complete_candidate, decode_routing_retry_request, normalize_grid_pitch_candidates,
    route_board_ir_with_grid_retries,
)
from tests.test_pcb_ir_v1 import project_fixture
from tests.test_routing_from_ir import (
    board_fixture, constrained_board, differential_pair_board, global_rules,
    observed, q, ratline_capture_for, ratline_ready_board,
)


def _result(status, verification, route_status, via_count=0, length="1", bend_count=0):
    return {
        "schema": "pcb-agent-routing-ir/1",
        "status": status,
        "candidate_only": True,
        "eda_written": False,
        "drc_verified": False,
        "independent_grid_verification": verification,
        "routes": [{"status": route_status, "cost": {
            "via_count": via_count, "length_mm_estimate": length,
            "bend_count": bend_count,
        }}],
        "omitted_nets": [],
        "candidate_operations": [],
        "limitations": [],
    }


def _pair_copper_verification(pair_id, net_id, start_pad_id, end_pad_id, *, status="pass"):
    connected = status == "pass"
    return {
        "schema": "pcb-agent-selected-pair-copper-verification/1",
        "status": status,
        "scope": "selected_ratline_endpoint_pairs_only",
        "checked_pair_count": 1,
        "expected_pair_count": 1,
        "pairs": [{
            "ratline_id": pair_id, "net_id": net_id,
            "start_pad_id": start_pad_id, "end_pad_id": end_pad_id,
            "status": status, "scope": "selected_ratline_pair",
            "endpoint_connected": connected, "candidate_route_used": connected,
        }],
        "native_drc": "not_performed",
        "whole_net_connectivity": "not_proven",
        "eda_access": False,
        "design_writes": 0,
    }


def _board_copper_verification(*, status="pass", schema="pcb-agent-board-copper-verification/1",
                               checked_net_count=2, expected_net_count=2,
                               native_drc="not_performed", eda_access=False, design_writes=0):
    return {
        "schema": schema,
        "status": status,
        "scope": "all_captured_board_nets",
        "checked_net_count": checked_net_count,
        "expected_net_count": expected_net_count,
        "per_net": [{"net_id": f"net-{index + 1}", "status": "pass"}
                    for index in range(checked_net_count)],
        "native_drc": native_drc,
        "eda_access": eda_access,
        "design_writes": design_writes,
    }


def _complete_pad_geometry(board):
    components = []
    for component in board.components:
        pads = []
        for pad in component.pads:
            pads.append(replace(
                pad,
                shape=replace(pad.shape, corner_radius=observed(
                    q("0"), f"/pads/{pad.pad_id}/corner_radius", pad.pad_id,
                )),
            ))
        components.append(replace(component, pads=tuple(pads)))
    return replace(board, components=tuple(components))


class RoutingRetryTests(unittest.TestCase):
    def test_decoder_keeps_differential_pair_rules_outside_global_fact_rules(self):
        project = replace(project_fixture(), boards=(differential_pair_board(),))
        model = build_ir(project, AdapterVersion('lceda', '4.1.126', '4.1.126', '1.6.31'))
        board_id = model.project.boards[0].board_id
        board, rules, pitches, ratline_pairs, ratline_capture = decode_routing_retry_request({
            'pcb_ir': to_dict(model), 'board_id': board_id,
            'grid_pitch_mm_candidates': ['0.25'],
            'rules': {
                **{key: to_dict(value) for key, value in global_rules().items()},
                'differential_pair_rules': {
                    'pair-usb': {'pair_spacing_mm': '2', 'pair_spacing_tolerance_mm': '0'},
                },
            },
        })

        self.assertEqual(board.board_id, board_id)
        self.assertEqual(pitches, (Decimal('0.25'),))
        self.assertEqual(ratline_pairs, None)
        self.assertEqual(ratline_capture, None)
        self.assertEqual(rules['differential_pair_rules']['pair-usb']['pair_spacing_mm'], '2')

    def test_preserves_differential_pair_rules_for_each_fresh_trial(self):
        result = route_board_ir_with_grid_retries(
            _complete_pad_geometry(differential_pair_board()), grid_pitch_mm_candidates=['0.25'], rules={
                **global_rules(),
                'differential_pair_rules': {
                    'pair-usb': {'pair_spacing_mm': '2', 'pair_spacing_tolerance_mm': '0'},
                },
            },
        )

        self.assertEqual(result['status'], 'candidate')
        self.assertEqual(result['independent_grid_verification'], 'pass')
        self.assertEqual(result['differential_pair_verification']['status'], 'pass')
        self.assertTrue(result['grid_retry']['trials'][0]['eligible'])

    def test_normalizes_deduplicates_and_bounds_grid_pitches(self):
        self.assertEqual(
            normalize_grid_pitch_candidates(["0.5", "0.25", "0.50"]),
            (Decimal("0.25"), Decimal("0.5")),
        )
        with self.assertRaises(RoutingIrError) as error:
            normalize_grid_pitch_candidates(["0.1"] * (MAX_GRID_RETRY_PITCHES + 1))
        self.assertEqual(error.exception.code, "routing_ir_grid_pitch_candidates_invalid")

    def test_keeps_trials_and_selects_only_verified_complete_candidate(self):
        partial = _result("partial_candidate", "partial", "unrouted")
        complete = _result("candidate", "pass", "routed", via_count=1, length="2")
        complete["copper_connectivity_verification"] = _board_copper_verification()
        self.assertTrue(_complete_candidate(complete))
        with patch("pcb_agent.core.routing_retry.route_board_ir",
                   side_effect=[partial, complete]) as route:
            result = route_board_ir_with_grid_retries(
                board_fixture(), grid_pitch_mm_candidates=["0.5", "0.25"],
                rules=global_rules(),
            )

        self.assertEqual([call.kwargs["grid_pitch_mm"] for call in route.call_args_list],
                         [Decimal("0.25"), Decimal("0.5")])
        self.assertEqual(result["selected_trial_index"], 1)
        self.assertEqual(result["selected_grid_pitch_mm"], "0.5")
        self.assertEqual(len(result["grid_retry"]["trials"]), 2)
        self.assertTrue(all(row["fresh_problem"] and row["fresh_router_state"]
                            for row in result["grid_retry"]["trials"]))
        self.assertFalse(result["grid_retry"]["trials"][0]["eligible"])
        self.assertTrue(result["grid_retry"]["trials"][1]["eligible"])

    def test_rejects_complete_candidate_without_board_copper_verification(self):
        candidate = _result("candidate", "pass", "routed")

        self.assertFalse(_complete_candidate(candidate))

    def test_does_not_mark_full_board_retry_trial_eligible_without_copper_pass(self):
        candidate = _result("candidate", "pass", "routed")
        candidate["copper_connectivity_verification"] = _board_copper_verification(
            status="unknown",
        )
        with patch("pcb_agent.core.routing_retry.route_board_ir", return_value=candidate):
            result = route_board_ir_with_grid_retries(
                board_fixture(), grid_pitch_mm_candidates=["0.25"], rules=global_rules(),
            )

        self.assertFalse(result["grid_retry"]["trials"][0]["eligible"])

    def test_rejects_complete_candidate_with_non_pass_board_copper_status(self):
        for status in ("fail", "unknown"):
            with self.subTest(status=status):
                candidate = _result("candidate", "pass", "routed")
                candidate["copper_connectivity_verification"] = _board_copper_verification(
                    status=status,
                )

                self.assertFalse(_complete_candidate(candidate))

    def test_rejects_complete_candidate_with_mismatched_board_copper_counts(self):
        candidate = _result("candidate", "pass", "routed")
        candidate["copper_connectivity_verification"] = _board_copper_verification(
            checked_net_count=1, expected_net_count=2,
        )

        self.assertFalse(_complete_candidate(candidate))

    def test_rejects_complete_candidate_with_invalid_board_copper_net_inventory(self):
        candidate = _result("candidate", "pass", "routed")
        verification = _board_copper_verification()
        verification["per_net"][1]["net_id"] = verification["per_net"][0]["net_id"]
        candidate["copper_connectivity_verification"] = verification

        self.assertFalse(_complete_candidate(candidate))

        candidate["copper_connectivity_verification"] = _board_copper_verification(
            expected_net_count=True,
        )
        self.assertFalse(_complete_candidate(candidate))

    def test_rejects_complete_candidate_with_unrecognized_board_copper_schema(self):
        candidate = _result("candidate", "pass", "routed")
        candidate["copper_connectivity_verification"] = _board_copper_verification(
            schema="pcb-agent-selected-pair-copper-verification/1",
        )

        self.assertFalse(_complete_candidate(candidate))

    def test_rejects_complete_candidate_when_board_copper_evidence_is_not_offline(self):
        invalid_evidence = (
            {"native_drc": "pass"},
            {"eda_access": True},
            {"design_writes": 1},
        )
        for changes in invalid_evidence:
            with self.subTest(changes=changes):
                candidate = _result("candidate", "pass", "routed")
                candidate["copper_connectivity_verification"] = _board_copper_verification(
                    **changes,
                )

                self.assertFalse(_complete_candidate(candidate))

    def test_chooses_lowest_via_then_length_then_trial_index(self):
        candidates = [
            _result("candidate", "pass", "routed", via_count=1, length="2"),
            _result("candidate", "pass", "routed", via_count=0, length="9"),
            _result("candidate", "pass", "routed", via_count=0, length="3"),
        ]
        for candidate in candidates:
            candidate["copper_connectivity_verification"] = _board_copper_verification()
        with patch("pcb_agent.core.routing_retry.route_board_ir", side_effect=candidates):
            result = route_board_ir_with_grid_retries(
                board_fixture(), grid_pitch_mm_candidates=["0.1", "0.2", "0.3"],
                rules=global_rules(),
            )
        self.assertEqual(result["selected_trial_index"], 2)
        self.assertEqual(result["selected_grid_pitch_mm"], "0.3")

    def test_prefers_fewer_turns_after_length_and_preserves_trial_order_for_ties(self):
        candidates = [
            _result("candidate", "pass", "routed", length="3.000", bend_count=2),
            _result("candidate", "pass", "routed", length="3", bend_count=1),
            _result("candidate", "pass", "routed", length="3.0", bend_count=1),
        ]
        for candidate in candidates:
            candidate["copper_connectivity_verification"] = _board_copper_verification()
        with patch("pcb_agent.core.routing_retry.route_board_ir", side_effect=candidates):
            result = route_board_ir_with_grid_retries(
                board_fixture(), grid_pitch_mm_candidates=["0.1", "0.2", "0.3"],
                rules=global_rules(),
            )

        self.assertEqual(result["selected_trial_index"], 1)
        self.assertEqual(result["selected_grid_pitch_mm"], "0.2")

    def test_candidate_without_turn_count_is_not_eligible(self):
        candidate = _result("candidate", "pass", "routed")
        candidate["copper_connectivity_verification"] = _board_copper_verification()
        candidate["routes"][0]["cost"].pop("bend_count")
        with patch("pcb_agent.core.routing_retry.route_board_ir", return_value=candidate):
            result = route_board_ir_with_grid_retries(
                board_fixture(), grid_pitch_mm_candidates=["0.25"], rules=global_rules(),
            )

        self.assertIsNone(result["selected_trial_index"])
        self.assertFalse(result["grid_retry"]["trials"][0]["eligible"])

    def test_selects_only_fully_routed_ratline_pair_trials_without_claiming_board_complete(self):
        pairs = [{"ratline_id": "pair-1", "net_name": "N1",
                  "start_pad_id": "pad-1", "end_pad_id": "pad-2"}]
        capture = ratline_capture_for(pairs)
        partial = _result("partial_candidate", "partial", "unrouted")
        partial.update(routing_scope="native_ratline_pairs", ratline_pair_count=1)
        routed = _result("partial_candidate", "pass", "routed", via_count=0, length="4")
        routed.update(routing_scope="native_ratline_pairs", ratline_pair_count=1)
        routed["routes"][0].update(
            ratline_id="pair-1", start_pad_id="pad-1", end_pad_id="pad-2", net_id="net-1",
        )
        routed["ratline_pair_provenance"] = [{
            "ratline_id": "pair-1", "net_name": "N1", "net_id": "net-1",
            "start_pad_id": "pad-1", "end_pad_id": "pad-2",
        }]
        routed["ratline_capture_provenance"] = capture
        routed["copper_connectivity_verification"] = _pair_copper_verification(
            "pair-1", "net-1", "pad-1", "pad-2",
        )
        with patch("pcb_agent.core.routing_retry.route_board_ir", side_effect=[partial, routed]) as route:
            result = route_board_ir_with_grid_retries(
                ratline_ready_board(board_fixture()), grid_pitch_mm_candidates=["0.5", "0.25"],
                rules=global_rules(), ratline_pairs=pairs, ratline_capture=capture,
                expected_capture_sha256="a" * 64,
            )

        self.assertEqual([call.kwargs["grid_pitch_mm"] for call in route.call_args_list],
                         [Decimal("0.25"), Decimal("0.5")])
        self.assertEqual(result["status"], "partial_candidate")
        self.assertEqual(result["routing_scope"], "native_ratline_pairs")
        self.assertEqual(result["ratline_pair_count"], 1)
        self.assertEqual(result["selected_grid_pitch_mm"], "0.5")
        trials = result["grid_retry"]["trials"]
        self.assertFalse(trials[0]["eligible"])
        self.assertFalse(trials[1]["complete"])
        self.assertTrue(trials[1]["eligible"])
        self.assertTrue(all(call.kwargs["ratline_pairs"] == pairs and
                            call.kwargs["ratline_capture"] == capture
                            for call in route.call_args_list))

    def test_rejects_grid_valid_pair_candidate_without_passed_copper_connectivity(self):
        pair = {"ratline_id": "pair-1", "net_name": "N1",
                "start_pad_id": "pad-1", "end_pad_id": "pad-2"}
        capture = ratline_capture_for([pair])
        routed = _result("partial_candidate", "pass", "routed", via_count=0, length="4")
        routed.update(
            routing_scope="native_ratline_pairs", ratline_pair_count=1,
            ratline_pair_provenance=[{
                "ratline_id": "pair-1", "net_name": "N1", "net_id": "net-1",
                "start_pad_id": "pad-1", "end_pad_id": "pad-2",
            }],
            ratline_capture_provenance=capture,
            copper_connectivity_verification=_pair_copper_verification(
                "pair-1", "net-1", "pad-1", "pad-2", status="fail",
            ),
        )
        routed["routes"][0].update(
            ratline_id="pair-1", start_pad_id="pad-1", end_pad_id="pad-2", net_id="net-1",
        )
        with patch("pcb_agent.core.routing_retry.route_board_ir", return_value=routed):
            result = route_board_ir_with_grid_retries(
                ratline_ready_board(board_fixture()), grid_pitch_mm_candidates=["0.25"],
                rules=global_rules(), ratline_pairs=[pair], ratline_capture=capture,
                expected_capture_sha256="a" * 64,
            )
        self.assertIsNone(result["selected_grid_pitch_mm"])
        self.assertFalse(result["grid_retry"]["trials"][0]["eligible"])

    def test_rejects_pair_retry_candidate_with_mismatched_endpoint_provenance(self):
        pairs = [{"ratline_id": "pair-1", "net_name": "N1",
                  "start_pad_id": "pad-1", "end_pad_id": "pad-2"}]
        capture = ratline_capture_for(pairs)
        mismatched = _result("partial_candidate", "pass", "routed", via_count=0, length="4")
        mismatched.update(
            routing_scope="native_ratline_pairs", ratline_pair_count=1,
            ratline_pair_provenance=[{
                "ratline_id": "pair-1", "net_name": "N1", "net_id": "net-1",
                "start_pad_id": "pad-1", "end_pad_id": "pad-3",
            }],
            ratline_capture_provenance=capture,
        )
        mismatched["routes"][0].update(
            ratline_id="pair-1", start_pad_id="pad-1", end_pad_id="pad-3", net_id="net-1",
        )
        with patch("pcb_agent.core.routing_retry.route_board_ir", return_value=mismatched):
            result = route_board_ir_with_grid_retries(
                ratline_ready_board(board_fixture()), grid_pitch_mm_candidates=["0.25"],
                rules=global_rules(), ratline_pairs=pairs, ratline_capture=capture,
                expected_capture_sha256="a" * 64,
            )
        self.assertIsNone(result["selected_grid_pitch_mm"])
        self.assertFalse(result["grid_retry"]["trials"][0]["eligible"])

    def test_rejects_complete_candidate_without_comparable_quality_metrics(self):
        invalid = _result("candidate", "pass", "routed")
        invalid["routes"][0]["cost"].pop("length_mm_estimate")
        with patch("pcb_agent.core.routing_retry.route_board_ir", return_value=invalid):
            result = route_board_ir_with_grid_retries(
                board_fixture(), grid_pitch_mm_candidates=["0.25"], rules=global_rules(),
            )
        self.assertIsNone(result["selected_grid_pitch_mm"])
        self.assertFalse(result["grid_retry"]["trials"][0]["eligible"])

    def test_cli_writes_bounded_retry_receipt_without_eda_access(self):
        project = replace(project_fixture(), boards=(_complete_pad_geometry(constrained_board()),))
        model = build_ir(
            project,
            AdapterVersion("lceda", "4.1.126", "4.1.126", "1.6.31"),
        )
        request = {
            "pcb_ir": to_dict(model), "board_id": "board-1",
            "grid_pitch_mm_candidates": ["1", "0.5"], "rules": {},
        }
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            input_path = root / "request.json"
            input_path.write_text(json.dumps(request), encoding="utf-8")
            with patch("pcb_agent.__main__.Path.cwd", return_value=root), contextlib.redirect_stdout(io.StringIO()) as output:
                status = main(["routing-ir-retry", "--input", str(input_path),
                               "--receipt", "local/routing-ir-retry.json"])
            summary = json.loads(output.getvalue())
            receipt = json.loads((root / "local/routing-ir-retry.json").read_bytes())

        self.assertEqual(status, 0)
        self.assertEqual(summary["plan_kind"], "routing_from_pcb_ir_grid_retry")
        self.assertEqual(summary["trial_count"], 2)
        self.assertEqual(receipt["result"]["selected_grid_pitch_mm"], "0.5")
        self.assertFalse(receipt["eda_access"])
        self.assertEqual(receipt["design_writes"], 0)


if __name__ == "__main__":
    unittest.main()
