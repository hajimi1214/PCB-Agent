from __future__ import annotations

import contextlib
import io
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from pcb_agent.__main__ import main


EXAMPLES = Path(__file__).resolve().parents[1] / "examples"


class DesignPlanCliTests(unittest.TestCase):
    def _run(self, command: str, source: str, root: Path) -> tuple[int, dict, dict]:
        input_path = EXAMPLES / source
        receipt_path = f"local/{command}.json"
        with patch("pcb_agent.__main__.Path.cwd", return_value=root), \
                contextlib.redirect_stdout(io.StringIO()) as output:
            status = main([command, "--input", str(input_path), "--receipt", receipt_path])
        summary = json.loads(output.getvalue())
        receipt = json.loads((root / receipt_path).read_bytes())
        return status, summary, receipt

    def test_placement_plan_command_generates_receipted_candidate(self):
        with tempfile.TemporaryDirectory() as directory:
            status, summary, receipt = self._run(
                "placement-plan", "placement-plan.synthetic.json", Path(directory))
        self.assertEqual(status, 0)
        self.assertTrue(receipt["result"]["feasible"])
        self.assertEqual(len(receipt["result"]["placements"]), 3)
        self.assertEqual(summary["plan_kind"], "placement")
        self.assertFalse(receipt["eda_access"])
        self.assertEqual(receipt["design_writes"], 0)

    def test_placement_candidates_command_exports_tradeoff_set(self):
        with tempfile.TemporaryDirectory() as directory:
            status, summary, receipt = self._run(
                "placement-candidates", "placement-candidates.synthetic.json", Path(directory))
        result = receipt["result"]
        self.assertEqual(status, 0)
        self.assertEqual(summary["plan_kind"], "placement_candidates")
        self.assertEqual(result["profile_count"], 4)
        self.assertGreater(summary["candidate_count"], 1)
        self.assertGreater(summary["pareto_candidate_count"], 0)
        self.assertEqual(summary["candidate_count"], len(result["candidates"]))
        self.assertTrue(result["hard_constraints_preserved"])
        self.assertFalse(result["eda_written"])
        self.assertFalse(result["drc_verified"])
        self.assertFalse(receipt["eda_access"])
        self.assertEqual(receipt["design_writes"], 0)

    def test_routing_plan_command_generates_multilayer_candidate(self):
        with tempfile.TemporaryDirectory() as directory:
            status, summary, receipt = self._run(
                "routing-plan", "routing-plan.synthetic.json", Path(directory))
        self.assertEqual(status, 0)
        self.assertEqual(receipt["result"]["summary"]["total_nets"], 2)
        self.assertGreater(receipt["result"]["summary"]["routed_nets"], 0)
        self.assertEqual(summary["plan_kind"], "routing")
        self.assertEqual(receipt["independent_grid_verification"]["status"], "pass")
        self.assertEqual(summary["independent_grid_verification"], "pass")
        self.assertFalse(receipt["eda_access"])
        self.assertEqual(receipt["design_writes"], 0)

    def test_routing_candidates_command_exports_verified_tradeoffs(self):
        with tempfile.TemporaryDirectory() as directory:
            status, summary, receipt = self._run(
                "routing-candidates", "routing-plan.synthetic.json", Path(directory))
        result = receipt["result"]
        self.assertEqual(status, 0)
        self.assertEqual(summary["plan_kind"], "routing_candidates")
        self.assertEqual(result["summary"]["profile_runs"], 5)
        self.assertGreater(summary["candidate_count"], 0)
        self.assertGreater(summary["independently_verified_count"], 0)
        self.assertEqual(summary["candidate_count"], len(result["candidates"]))
        self.assertTrue(all(candidate["eligible"] for candidate in result["candidates"]))
        self.assertFalse(result["hard_rules_modified"])
        self.assertFalse(receipt["eda_access"])
        self.assertEqual(receipt["design_writes"], 0)


if __name__ == "__main__":
    unittest.main()
