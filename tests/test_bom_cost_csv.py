from __future__ import annotations

import json
from pathlib import Path
import subprocess
import tempfile
import unittest
import contextlib
import io
from unittest.mock import patch

from pcb_agent.__main__ import main as cli_main
from pcb_agent.ipc.bom_cost_csv import parse_bom_cost_input_csv
from pcb_agent.ipc.launcher import analyze_offline_file, save_offline_report
from pcb_agent.ipc.launcher import offline_example_path


ROOT = Path(__file__).resolve().parents[1]
NODE_CSV_EXPORT = """
import { buildBomCostInputCsv } from './extension/iframe/bom-cost-input-csv.js';
let source = '';
for await (const chunk of process.stdin) source += chunk;
process.stdout.write(buildBomCostInputCsv(JSON.parse(source)));
"""


def native_csv(draft: dict) -> str:
    completed = subprocess.run(
        ["node", "--input-type=module", "-e", NODE_CSV_EXPORT],
        cwd=ROOT,
        input=json.dumps(draft, ensure_ascii=False),
        text=True,
        encoding="utf-8",
        capture_output=True,
        check=True,
    )
    return completed.stdout


def cost_draft(*, numeric_tier_price: bool = False) -> dict:
    tier_price = 0.15 if numeric_tier_price else "0.15"
    return {
        "order_quantity": 10,
        "currency": "CNY",
        "budget": {"currency": "CNY", "amount": "20.00"},
        "preferred_brands": ["Acme"],
        "lines": [{
            "reference": "U1",
            "original_part_number": "PART-ORIGINAL",
            "quantity_per_board": 1,
            "package": "QFN",
            "candidates": [
                {
                    "part_number": "PART-ORIGINAL",
                    "package": "QFN",
                    "electrical_compatible": True,
                    "package_compatible": True,
                    "temperature_ok": True,
                    "power_ok": True,
                    "manufacturing_ok": True,
                    "price": {"status": "observed", "currency": "CNY", "quantity": 1,
                              "unit_price": "0.25", "source": "quote-original", "updated_at": "2026-12-12"},
                    "price_tiers": [
                        {"status": "observed", "currency": "CNY", "quantity": 1, "unit_price": "0.25",
                         "source": "quote-original", "updated_at": "2026-12-12"},
                        {"status": "unknown", "currency": None, "quantity": None, "unit_price": None,
                         "source": None, "updated_at": None, "reason": "quote_unavailable"},
                    ],
                    "stock_quantity": 100,
                    "lead_time_days": 10,
                    "manufacturing_difficulty": 2,
                },
                {
                    "part_number": "PART-ECONOMIC",
                    "brand": "Acme",
                    "package": "QFN",
                    "electrical_compatible": True,
                    "package_compatible": True,
                    "temperature_ok": True,
                    "power_ok": True,
                    "manufacturing_ok": True,
                    "price": {"status": "observed", "currency": "CNY", "quantity": 1,
                              "unit_price": "0.20", "source": "quote-economic", "updated_at": "2026-12-12"},
                    "price_tiers": [
                        {"status": "observed", "currency": "CNY", "quantity": 1, "unit_price": "0.20",
                         "source": "quote-economic", "updated_at": "2026-12-12"},
                        {"status": "observed", "currency": "CNY", "quantity": 10, "unit_price": tier_price,
                         "source": "quote-economic-tier", "updated_at": "2026-12-12"},
                    ],
                    "stock_quantity": 500,
                    "lead_time_days": 3,
                    "manufacturing_difficulty": 1,
                },
                {
                    "part_number": "PART-UNKNOWN-COMPAT",
                    "package": "QFN",
                    "electrical_compatible": None,
                    "package_compatible": True,
                    "temperature_ok": True,
                    "power_ok": True,
                    "manufacturing_ok": True,
                    "price": {"status": "observed", "currency": "CNY", "quantity": 1,
                              "unit_price": "0.01", "source": "quote-unsafe", "updated_at": "2026-12-12"},
                    "price_tiers": [],
                    "stock_quantity": 1000,
                    "lead_time_days": 1,
                    "manufacturing_difficulty": 1,
                },
            ],
        }],
    }


class BomCostCsvPipelineTests(unittest.TestCase):
    def test_packaged_bom_csv_example_runs_as_builtin(self):
        example = offline_example_path("bom-cost-input.csv")
        self.assertIsNotNone(example)
        report = analyze_offline_file(example)
        self.assertEqual(report["status"], "complete")
        self.assertEqual(report["result"]["economic"]["items"][0]["selected_part_number"], "ECONOMIC-RES")
        self.assertFalse(report["eda_access"])
        self.assertEqual(report["design_writes"], 0)

    def test_native_csv_runs_cost_optimizer_without_mutating_input_and_reopened_report_recomputes(self):
        draft = cost_draft()
        csv_text = native_csv(draft)
        parsed = parse_bom_cost_input_csv(csv_text)

        unknown_candidate = parsed["lines"][0]["candidates"][2]
        self.assertIsNone(unknown_candidate["electrical_compatible"])
        unknown_tier = parsed["lines"][0]["candidates"][0]["price_tiers"][1]
        self.assertEqual(unknown_tier, {"status": "unknown", "reason": "quote_unavailable"})

        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            source = root / "native-cost-draft.csv"
            saved_report = root / "bom-cost-result.json"
            source.write_bytes(csv_text.encode("utf-8"))
            original_bytes = source.read_bytes()
            (root / "local").mkdir()

            report = analyze_offline_file(source)

            self.assertEqual(report["analysis"], "bom_cost_optimization")
            self.assertEqual(report["status"], "complete")
            self.assertFalse(report["eda_access"])
            self.assertEqual(report["design_writes"], 0)
            self.assertEqual(report["result"]["original"]["items"][0]["selected_part_number"], "PART-ORIGINAL")
            self.assertEqual(report["result"]["economic"]["items"][0]["selected_part_number"], "PART-ECONOMIC")
            self.assertEqual(report["result"]["economic"]["items"][0]["cost"]["unit_price"], "0.15")
            self.assertEqual(report["result"]["economic"]["total_cost"]["total"], "1.50")
            self.assertEqual(report["result"]["economic"]["items"][0]["quantity"], 10)
            self.assertNotEqual(report["result"]["economic"]["items"][0]["selected_part_number"],
                                "PART-UNKNOWN-COMPAT")
            self.assertEqual(source.read_bytes(), original_bytes)

            with patch("pcb_agent.__main__.Path.cwd", return_value=root), \
                    contextlib.redirect_stdout(io.StringIO()) as output:
                cli_status = cli_main([
                    "bom-cost", "--input", str(source), "--receipt", "local/cli-result.json",
                    "--csv-output", "local/cli-result.csv",
                ])
            self.assertEqual(cli_status, 0)
            self.assertEqual(json.loads(output.getvalue())["scenario_count"], 3)
            cli_receipt = json.loads((root / "local/cli-result.json").read_bytes())
            self.assertEqual(cli_receipt["result"], report["result"])
            self.assertIn("pcb-agent-bom-cost/1", (root / "local/cli-result.csv").read_text(encoding="utf-8-sig"))

            saved = dict(report)
            saved["result"] = {"stale": True}
            save_offline_report(saved_report, saved, input_path=source)
            reopened = analyze_offline_file(saved_report)

            self.assertEqual(source.read_bytes(), original_bytes)

        self.assertEqual(reopened["analysis"], "bom_cost_optimization")
        self.assertEqual(reopened["status"], "complete")
        self.assertTrue(reopened["report_reopened"])
        self.assertEqual(reopened["result"], report["result"])
        self.assertFalse(reopened["eda_access"])
        self.assertEqual(reopened["design_writes"], 0)

    def test_native_csv_rejects_json_numeric_unit_price_in_tier(self):
        csv_text = native_csv(cost_draft(numeric_tier_price=True))
        with self.assertRaises(ValueError):
            parse_bom_cost_input_csv(csv_text)


if __name__ == "__main__":
    unittest.main()
