from decimal import Decimal
import unittest
from unittest.mock import patch

from pcb_agent.core.routing_from_ir import RoutingIrError
from pcb_agent.core.routing_retry import (
    MAX_GRID_RETRY_PITCHES,
    normalize_grid_pitch_candidates,
    route_board_ir_with_grid_retries,
)
from tests.test_routing_from_ir import board_fixture, global_rules


def _result(status, verification, route_status, via_count=0, length="1"):
    return {
        "schema": "pcb-agent-routing-ir/1",
        "status": status,
        "candidate_only": True,
        "eda_written": False,
        "drc_verified": False,
        "independent_grid_verification": verification,
        "routes": [{"status": route_status, "cost": {
            "via_count": via_count, "length_mm_estimate": length,
        }}],
        "omitted_nets": [],
        "candidate_operations": [],
        "limitations": [],
    }


class RoutingRetryTests(unittest.TestCase):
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

    def test_chooses_lowest_via_then_length_then_trial_index(self):
        candidates = [
            _result("candidate", "pass", "routed", via_count=1, length="2"),
            _result("candidate", "pass", "routed", via_count=0, length="9"),
            _result("candidate", "pass", "routed", via_count=0, length="3"),
        ]
        with patch("pcb_agent.core.routing_retry.route_board_ir", side_effect=candidates):
            result = route_board_ir_with_grid_retries(
                board_fixture(), grid_pitch_mm_candidates=["0.1", "0.2", "0.3"],
                rules=global_rules(),
            )
        self.assertEqual(result["selected_trial_index"], 2)
        self.assertEqual(result["selected_grid_pitch_mm"], "0.3")


if __name__ == "__main__":
    unittest.main()
