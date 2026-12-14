from __future__ import annotations

import contextlib
import io
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from pcb_agent.__main__ import main
from pcb_agent.core.model import to_jsonable
from tests.test_placement_candidates_from_schematic import _problem, _schematic


class SchematicPlacementCliTests(unittest.TestCase):
    def test_schematic_candidate_command_preserves_evidence_and_explicit_geometry(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source = root / "request.json"
            source.write_text(json.dumps({
                "schematic": to_jsonable(_schematic()),
                "placement_problem": _problem(),
            }), encoding="utf-8")
            receipt_path = "local/schematic-candidates.json"
            with patch("pcb_agent.__main__.Path.cwd", return_value=root), \
                    patch("pcb_agent.__main__.OfficialCli") as cli, \
                    contextlib.redirect_stdout(io.StringIO()) as output:
                status = main(["schematic-placement-candidates", "--input", str(source),
                               "--receipt", receipt_path])
            cli.assert_not_called()
            summary = json.loads(output.getvalue())
            receipt = json.loads((root / receipt_path).read_bytes())

        self.assertEqual(status, 0)
        self.assertEqual(summary["plan_kind"], "placement_candidates_from_schematic")
        self.assertEqual(summary["status"], "candidate_set")
        self.assertGreater(summary["candidate_count"], 0)
        self.assertGreater(summary["pareto_candidate_count"], 0)
        self.assertEqual(summary["skipped_net_count"], 1)
        result = receipt["result"]
        self.assertEqual(result["skipped_nets"], [{"id": "uncertain", "reason": "net_evidence_not_usable"}])
        self.assertTrue(result["candidate_set"]["hard_constraints_preserved"])
        self.assertFalse(receipt["input_project_identity_authenticated"])
        self.assertFalse(receipt["eda_access"])
        self.assertEqual(receipt["design_writes"], 0)
        self.assertFalse(result["eda_written"])
        self.assertFalse(result["drc_verified"])


if __name__ == "__main__":
    unittest.main()
