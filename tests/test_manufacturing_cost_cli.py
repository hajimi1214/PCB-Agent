from __future__ import annotations

import contextlib
import io
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from pcb_agent.__main__ import main


EXAMPLE = Path(__file__).resolve().parents[1] / "examples/manufacturing-cost.synthetic.json"


class ManufacturingCostCliTests(unittest.TestCase):
    def test_quote_comparison_preserves_estimates_and_exact_order_costs(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            with patch("pcb_agent.__main__.Path.cwd", return_value=root), \
                    contextlib.redirect_stdout(io.StringIO()) as output:
                code = main(["manufacturing-cost", "--input", str(EXAMPLE),
                             "--receipt", "local/manufacturing.json"])
            summary = json.loads(output.getvalue())
            report = json.loads((root / "local/manufacturing.json").read_bytes())
        self.assertEqual(code, 0)
        self.assertEqual(summary["scenario_count"], 2)
        self.assertEqual(summary["unknown_cost_count"], 0)
        result = report["result"]
        self.assertEqual(result["scenarios"][0]["total"], "320.00")
        self.assertEqual(result["scenarios"][1]["total"], "285.00")
        self.assertEqual(result["differences_vs_baseline"]["compact"]["amount"], "-35.00")
        self.assertTrue(all(row["status"] == "estimated" for row in result["scenarios"]))
        self.assertEqual(report["input_facts_provenance"], "caller_supplied_not_supplier_authenticated")
        self.assertFalse(report["eda_access"])
        self.assertEqual(report["design_writes"], 0)


if __name__ == "__main__":
    unittest.main()
