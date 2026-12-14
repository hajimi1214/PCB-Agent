from __future__ import annotations

import contextlib
import io
import json
from dataclasses import replace
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from pcb_agent.__main__ import main
from pcb_agent.core.pcb_ir_v1 import AdapterVersion, NativeIdentity, _canonical, build_ir, to_dict
from tests.test_autodesign_from_ir import ir_board_and_rules, observed
from tests.test_pcb_ir_v1 import project_fixture


def _request() -> dict:
    board, facts = ir_board_and_rules()
    pcb_document = NativeIdentity("lceda", "pcb", "pcb-document-1")
    board = replace(board, pcb_document=observed(pcb_document, "/board/pcb_document"))
    ir = build_ir(replace(project_fixture(), boards=(board,)),
                  AdapterVersion("lceda", "4.1.126", "4.1.126", "1.6.31"))
    rules = {key: _canonical(value) for key, value in facts.items()
             if key in {"trace_width_mm", "clearance_mm", "via_diameter_mm", "via_clearance_mm",
                        "edge_clearance_mm"}}
    rules.update({
        "footprint_envelopes": {identity: {"width": _canonical(envelope.width),
                                             "height": _canonical(envelope.height)}
                                 for identity, envelope in facts["footprint_envelopes"].items()},
        "allowed_rotations": facts["allowed_rotations"],
        "pad_kinds_by_id": {key: _canonical(value) for key, value in facts["pad_kinds_by_id"].items()},
        "allowed_layers_by_net": facts["allowed_layers_by_net"],
        "max_vias_by_net": facts["max_vias_by_net"],
    })
    return {"pcb_ir": to_dict(ir), "board_id": board.board_id,
            "grid_pitch_mm": "0.25", "rules": rules}


class AutodesignIrCliTests(unittest.TestCase):
    def test_typed_ir_cli_produces_verified_candidate_receipt(self):
        request = _request()
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            input_path = root / "request.json"
            input_path.write_text(json.dumps(request), encoding="utf-8")
            with patch("pcb_agent.__main__.Path.cwd", return_value=root), \
                    contextlib.redirect_stdout(io.StringIO()) as output:
                status = main(["autodesign-ir", "--input", str(input_path),
                               "--receipt", "local/autodesign-ir.json"])
            summary = json.loads(output.getvalue())
            receipt = json.loads((root / "local/autodesign-ir.json").read_text(encoding="utf-8"))

        self.assertEqual(status, 0)
        self.assertEqual(summary["routing_status"], "routed")
        self.assertEqual(summary["independent_verification_status"], "pass")
        selected = receipt["result"]["selected"]
        self.assertEqual(summary["eligible_candidate_count"], receipt["result"]["eligible_candidate_count"])
        self.assertEqual(summary["pareto_candidate_count"], len(receipt["result"]["pareto_candidate_ids"]))
        self.assertEqual(summary["chosen_route_length_mm_estimate"],
                         selected["routing"]["summary"]["length_mm_estimate"])
        self.assertEqual(summary["chosen_via_count"], selected["routing"]["summary"]["via_count"])
        self.assertEqual(summary["chosen_placement_objectives"], selected["placement_objectives"])
        self.assertFalse(receipt["eda_access"])
        self.assertEqual(receipt["design_writes"], 0)
        self.assertEqual(receipt["result"]["chosen"]["independent_verification_status"], "pass")


if __name__ == "__main__":
    unittest.main()
