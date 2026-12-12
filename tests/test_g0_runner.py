"""Synthetic contract checks; no EDA client is started by this module."""
from __future__ import annotations

import base64
import copy
import contextlib
import hashlib
import importlib.util
import io
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from pcb_agent.adapters.lceda.g0_runner import (
    G0RunnerError,
    _acceptance_status,
    _binding_provenance,
    _exact_library_pairs,
    _native_json,
    _validate_live_pins,
    capture_g0,
)


def synthetic_fixture():
    project, pcb, sch, page = (character * 32 for character in "abcd")
    target = {"project_uuid": project, "board_name": "synthetic-g0",
              "pcb_uuid": pcb, "schematic_uuid": sch, "page_uuid": page}
    components, live, pads, pins, bindings, library = {}, [], [], [], [], []
    for index in range(14):
        ref, primitive, uid = f"R{index+1}", f"COMP-{index}", f"UID-{index}"
        device, footprint, symbol = (f"{kind}{index%8:031x}" for kind in "def")
        native_pins = {}
        for number in range(1, 7):
            global_pin = index * 6 + number - 1
            net = f"NET-{global_pin%19}" if global_pin < 76 else ""
            native_pins[str(number)] = {"number": str(number), "net": net}
            pins.append({"designator": ref, "unique_id": uid, "component_id": primitive,
                         "primitive_id": f"PIN-{global_pin}", "number": str(number),
                         "no_connected": global_pin >= 76})
            pads.append({"component_id": primitive, "parent_component_id": primitive,
                         "primitive_id": f"PAD-{global_pin}", "pad_number": str(number),
                         "net": net, "pad_type": 0, "hole": None,
                         "metallization": False, "special_pad": None})
        components[f"native-key-{index}"] = {"props": {"Designator": ref,
            "Unique ID": uid, "Convert to PCB": "yes", "Device": device,
            "Footprint": footprint}, "pinInfoMap": native_pins}
        live.append({"designator": ref, "unique_id": uid, "primitive_id": primitive,
                     "device": {"uuid": {"uuid": device, "name": "synthetic"}, "libraryUuid": project},
                     "footprint": {"uuid": footprint, "libraryUuid": project},
                     "physical_pad_count": 7 if index < 12 else 6})
        if index < 12:
            pads.append({**pads[-6], "primitive_id": f"PAD-duplicate-{index}"})
        bindings.append({"designator": ref, "unique_id": uid, "device_uuid": device,
            "symbol_uuid": symbol, "footprint_uuid": footprint,
            "device_library_uuid": "1" * 32, "symbol_library_uuid": "2" * 32,
            "footprint_library_uuid": "3" * 32})
        if index < 8:
            library.append({"device_uuid": device, "footprint_uuid": footprint, "symbol_uuid": symbol,
                "device_found": True, "footprint_found": True, "symbol_found": True,
                "requested_footprint_is_device_bound": True, "device_library_uuid": None,
                "footprint_library_uuid": "4" * 32, "symbol_library_uuid": "4" * 32})
    # Page tokens remain in raw captures; they must not inflate board Pin counts.
    pins.extend({"designator": None, "unique_id": None, "number": "1", "no_connected": False,
                 "primitive_id": f"TOKEN-{index}"} for index in range(38))
    bindings.extend({"designator": None, "unique_id": None} for _ in range(39))
    netlist = {"projectId": project, "components": components}
    model = {"ok": True, "status": "observed", "project_uuid": project,
        "pcb_uuid": pcb, "schematic_uuid": sch, "board_name": target["board_name"],
        "editor_version": "synthetic-test", "source_document_sha256": "1" * 64,
        "component_count": 14, "physical_pad_count": 96,
        "snapshot": {"components": live, "pads": pads}}
    sch_pins = {"ok": True, "status": "observed", "project_uuid": project,
        "pcb_uuid": pcb, "schematic_uuid": sch, "page_uuid": page, "board_name": target["board_name"],
        "editor_version": "synthetic-test", "source_document_sha256": "2" * 64,
        "component_count": 53, "pin_count": 122, "explicit_no_connect_count": 8,
        "component_bindings": bindings, "pins": pins}
    return target, netlist, model, sch_pins, library


class SyntheticRuntime:
    """Minimal fixed-action return source for runner orchestration contracts."""
    def __init__(self, workspace: Path):
        # Match the production runtime's canonical workspace on Windows too,
        # where tempfile may return an 8.3 alias for the user profile path.
        self.workspace = workspace.resolve(strict=True)
        self.directory = self.workspace / "local" / "capture"
        self.directory.mkdir(parents=True)
        self.target, self.native, self.model, self.pins, self.libraries = synthetic_fixture()
        self.requests = []

    def persist(self, name, value):
        path = self.directory / name
        raw = (json.dumps(value, sort_keys=True, ensure_ascii=False, indent=2) + "\n").encode()
        with path.open("xb") as stream:
            stream.write(raw)
        return {"path": str(path), "size": len(raw), "sha256": hashlib.sha256(raw).hexdigest()}

    def invoke(self, name, _session, arguments):
        self.requests.append((name, copy.deepcopy(arguments)))
        if name in {"open_project_pcb", "open_project_schematic_page"}:
            return {"ok": True, "status": "observed", **self.target}
        if name == "capture_pcb_live_model":
            return copy.deepcopy(self.model)
        if name == "capture_schematic_live_pins":
            return copy.deepcopy(self.pins)
        if name == "capture_native_netlist":
            pcb = arguments["expected_document_uuid"] == self.target["pcb_uuid"]
            raw = json.dumps(self.native).encode()
            return {"ok": True, "status": "observed", "kind": "pcb" if pcb else "schematic",
                "project_uuid": self.target["project_uuid"], "document_uuid": arguments["expected_document_uuid"],
                "source_document_sha256": ("1" if pcb else "2") * 64, "editor_version": "synthetic-test",
                "native_netlist": {"bytes": len(raw), "sha256": hashlib.sha256(raw).hexdigest(),
                                   "bytes_base64": base64.b64encode(raw).decode()}}
        if name == "verify_component_library_bindings":
            return {"ok": True, "status": "observed", "project_uuid": self.target["project_uuid"],
                    "pcb_uuid": self.target["pcb_uuid"], "editor_version": "synthetic-test",
                    "resolved_pairs": copy.deepcopy(self.libraries)}
        raise AssertionError("Unexpected action")


class G0RunnerTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.runtime = SyntheticRuntime(Path(directory.name))

    def test_project_namespace_selector_preserves_distinct_source_library_and_unknown_owner(self):
        rt = self.runtime
        pairs, source = _exact_library_pairs(rt.target, rt.model, rt.pins, rt.native, rt.native)
        self.assertEqual(len(pairs), 8)
        self.assertTrue(all(pair["device_library_uuid"] == "project" for pair in pairs))
        self.assertTrue(all(pair["footprint_library_uuid"] == "project" for pair in pairs))
        provenance = _binding_provenance(source, {"resolved_pairs": rt.libraries})
        self.assertTrue(all(row["source_device_library_uuid"] == "1" * 32 for row in provenance))
        self.assertTrue(all(row["pcb_device_instance_namespace"] == rt.target["project_uuid"] for row in provenance))
        self.assertTrue(all(row["returned_actual_device_owner"] is None for row in provenance))
        self.assertTrue(all(row["returned_actual_footprint_owner"] == "4" * 32 for row in provenance))
        self.assertTrue(all(row["owner_authentication"] == "unknown" for row in provenance))

    def test_unconfirmed_pcb_namespace_cannot_be_replaced_by_source_owner(self):
        rt = self.runtime
        rt.model["snapshot"]["components"][0]["device"]["libraryUuid"] = "1" * 32
        with self.assertRaises(G0RunnerError) as raised:
            _exact_library_pairs(rt.target, rt.model, rt.pins, rt.native, rt.native)
        self.assertEqual(raised.exception.code, "g0_project_instance_namespace_unconfirmed")

    def test_resolved_symbol_uuid_must_match_even_when_found_is_true(self):
        rt = self.runtime
        _, source = _exact_library_pairs(rt.target, rt.model, rt.pins, rt.native, rt.native)
        rows = copy.deepcopy(rt.libraries)
        rows[0]["symbol_uuid"] = "0" * 32
        self.assertTrue(rows[0]["symbol_found"])
        with self.assertRaises(G0RunnerError) as raised:
            _binding_provenance(source, {"resolved_pairs": rows})
        self.assertEqual(raised.exception.code, "g0_resolved_symbol_uuid_mismatch")

    def test_resolved_pair_inventory_rejects_duplicates_missing_and_unrequested_pairs(self):
        rt = self.runtime
        _, source = _exact_library_pairs(rt.target, rt.model, rt.pins, rt.native, rt.native)
        cases = (
            ([*rt.libraries, copy.deepcopy(rt.libraries[0])], "g0_duplicate_resolved_library_pair"),
            (rt.libraries[:-1], "g0_resolved_library_pair_inventory_mismatch"),
            ([*rt.libraries, {**rt.libraries[0], "device_uuid": "0" * 32}],
             "g0_resolved_library_pair_inventory_mismatch"),
        )
        for rows, code in cases:
            with self.subTest(code=code), self.assertRaises(G0RunnerError) as raised:
                _binding_provenance(source, {"resolved_pairs": rows})
            self.assertEqual(raised.exception.code, code)

    def test_malformed_resolved_pair_cannot_escape_as_an_untyped_exception(self):
        rt = self.runtime
        _, source = _exact_library_pairs(rt.target, rt.model, rt.pins, rt.native, rt.native)
        for row in (None, [], {"device_uuid": {}, "footprint_uuid": "0" * 32}):
            with self.subTest(row=row), self.assertRaises(G0RunnerError) as raised:
                _binding_provenance(source, {"resolved_pairs": [row]})
            self.assertEqual(raised.exception.code, "g0_library_resolution_result_invalid")

    def test_failed_device_getter_is_not_converted_into_success(self):
        rt = self.runtime
        _, source = _exact_library_pairs(rt.target, rt.model, rt.pins, rt.native, rt.native)
        rows = copy.deepcopy(rt.libraries)
        rows[0].update(device_found=False, device_lookup_errors=[{"name": "Error", "code": None}])
        preserved = copy.deepcopy(rows)
        with self.assertRaises(G0RunnerError) as raised:
            _binding_provenance(source, {"resolved_pairs": rows})
        self.assertEqual(raised.exception.code, "g0_exact_library_item_not_resolved")
        self.assertEqual(rows, preserved)

    def test_exact_item_uuid_difference_is_rejected_before_library_lookup(self):
        rt = self.runtime
        rt.pins["component_bindings"][0]["device_uuid"] = "0" * 32
        with self.assertRaises(G0RunnerError) as raised:
            _exact_library_pairs(rt.target, rt.model, rt.pins, rt.native, rt.native)
        self.assertEqual(raised.exception.code, "g0_source_live_library_item_uuid_mismatch")

    def test_duplicate_designators_are_not_folded_away_in_lookup_preparation(self):
        rt = self.runtime
        for where in ("live", "source"):
            model, pins = copy.deepcopy(rt.model), copy.deepcopy(rt.pins)
            if where == "live":
                model["snapshot"]["components"].append(copy.deepcopy(model["snapshot"]["components"][0]))
            else:
                pins["component_bindings"].append(copy.deepcopy(pins["component_bindings"][0]))
            with self.subTest(where=where), self.assertRaises(G0RunnerError) as raised:
                _exact_library_pairs(rt.target, model, pins, rt.native, rt.native)
            self.assertIn(raised.exception.code, {"g0_duplicate_live_designator", "g0_duplicate_schematic_designator"})

    def test_native_bytes_are_length_and_hash_verified_before_json_comparison(self):
        rt = self.runtime
        native = rt.invoke("capture_native_netlist", "SYNTHETIC-SESSION", {"expected_document_uuid": rt.target["pcb_uuid"]})
        for change in ({"sha256": "0" * 64}, {"bytes": native["native_netlist"]["bytes"] + 1},
                       {"bytes_base64": "!not-base64!"}):
            value = copy.deepcopy(native)
            value["native_netlist"].update(change)
            with self.subTest(change=tuple(change)), self.assertRaises(G0RunnerError):
                _native_json(value, expected_kind="pcb", target=rt.target, expected_document=rt.target["pcb_uuid"],
                             runtime=rt, prefix="bad", evidence_name="native")
        self.assertFalse((rt.directory / "bad-native.json").exists())

    def test_g0_fixed_counts_are_required_even_when_declaration_comparison_passes(self):
        counts = {"expected_board_components": 14, "schematic_pin_entries": 84,
                  "live_physical_pads": 96, "explicit_no_connect_pins": 8}
        comparison = {"status": "pass", "identity_checks": {"identity_verified": True}}
        self.assertEqual(_acceptance_status(counts, 19, 8, comparison)[0], "pass")
        for key, value in (("expected_board_components", 13), ("schematic_pin_entries", 83),
                           ("live_physical_pads", 95), ("explicit_no_connect_pins", 7)):
            with self.subTest(key=key):
                self.assertEqual(_acceptance_status({**counts, key: value}, 19, 8, comparison)[0], "fail")
        self.assertEqual(_acceptance_status(counts, 18, 8, comparison)[0], "fail")
        self.assertEqual(_acceptance_status(counts, 19, 7, comparison)[0], "fail")
        self.assertEqual(_acceptance_status(counts, 19, 8, {"status": "fail", "identity_checks": {"identity_verified": True}})[0], "fail")
        self.assertEqual(
            _acceptance_status({"expected_board_components": 2, "schematic_pin_entries": 6,
                                "live_physical_pads": 5, "explicit_no_connect_pins": 1},
                               2, 1, comparison, strict_counts=False)[0], "pass",
        )

    def test_all_board_live_pins_match_native_component_pin_numbers_and_unique_ids(self):
        target, native, _model, pins, _libraries = synthetic_fixture()
        refs = {row["designator"] for row in pins["component_bindings"] if row.get("designator")}
        page_rows = pins["pins"]
        self.assertEqual(_validate_live_pins(native, page_rows, refs), 8)
        with self.assertRaises(G0RunnerError) as missing:
            _validate_live_pins(native, page_rows[:-39], refs)
        self.assertEqual(missing.exception.code, "g0_live_pin_inventory_mismatch")
        duplicated = [*page_rows, copy.deepcopy(page_rows[0])]
        with self.assertRaises(G0RunnerError) as duplicate:
            _validate_live_pins(native, duplicated, refs)
        self.assertEqual(duplicate.exception.code, "g0_live_pin_inventory_mismatch")
        nc_with_net = copy.deepcopy(page_rows)
        first_nc = next(row for row in nc_with_net if row.get("no_connected") is True)
        next(component for component in native["components"].values()
             if component["props"]["Designator"] == first_nc["designator"])["pinInfoMap"][first_nc["number"]]["net"] = "NET-0"
        with self.assertRaises(G0RunnerError) as nc:
            _validate_live_pins(native, nc_with_net, refs)
        self.assertEqual(nc.exception.code, "g0_explicit_nc_has_declared_net")

    def test_capture_orchestration_preserves_tokens_duplicate_pads_and_safe_summary(self):
        rt = self.runtime
        result = capture_g0(rt, "SYNTHETIC-SESSION", rt.target)
        self.assertEqual(result["status"], "pass")
        self.assertEqual(result["counts"], {"components": 14, "pins": 84, "pads": 96, "nets": 19, "no_connects": 8})
        self.assertFalse(result["library_owner_authenticated"])
        self.assertFalse(result["native_save_verified"])
        self.assertFalse(result["independent_reopen_verified"])
        self.assertTrue(result["source_chain_verified"])
        self.assertNotIn(rt.target["project_uuid"], json.dumps(result))
        self.assertNotIn("SYNTHETIC-SESSION", json.dumps(result))
        payload = json.loads((rt.directory / "capture-comparison-input.json").read_text())
        self.assertEqual(len(payload["physical_pads"]), 96)
        self.assertEqual(len(payload["schematic_pins"]), 122)
        self.assertEqual(sum(pin["no_connected"] is True for pin in payload["schematic_pins"]), 8)
        actions = [name for name, _ in rt.requests]
        self.assertEqual(actions.count("open_project_pcb"), 2)
        self.assertEqual(actions.count("capture_native_netlist"), 2)
        self.assertEqual(actions[-1], "verify_component_library_bindings")
        before = {p.name: hashlib.sha256(p.read_bytes()).hexdigest() for p in rt.directory.iterdir()}
        with self.assertRaises(G0RunnerError):
            capture_g0(rt, "SYNTHETIC-SESSION", rt.target)
        self.assertEqual(before, {p.name: hashlib.sha256(p.read_bytes()).hexdigest() for p in rt.directory.iterdir()})

    def test_non_strict_capture_preserves_explicit_unresolved_library_getter(self):
        rt = self.runtime
        lookup_errors = [{"name": "Error", "code": None}]
        rt.libraries[0].update(device_found=False, device_lookup_errors=lookup_errors)

        result = capture_g0(rt, "SYNTHETIC-SESSION", rt.target, strict_counts=False)

        self.assertEqual(result["status"], "fail")
        self.assertEqual(result["comparison_status"], "fail")
        self.assertEqual(result["counts"], {
            "components": 14, "pins": 84, "pads": 96, "nets": 19, "no_connects": 8,
        })
        self.assertEqual(result["unresolved_library_getters"], {
            "device": 2, "footprint": 0, "symbol": 0,
        })
        receipt = json.loads(Path(result["receipt"]["path"]).read_text())
        payload = json.loads(Path(receipt["evidence"]["comparison_input"]["path"]).read_text())
        unresolved_binding = next(row for row in payload["library_bindings"]
                                 if row["device_uuid"] == rt.libraries[0]["device_uuid"])
        self.assertIs(unresolved_binding["device_found"], False)
        self.assertEqual(unresolved_binding["device_lookup_errors"], lookup_errors)
        comparison = json.loads(Path(receipt["evidence"]["comparison_receipt"]["path"]).read_text())
        self.assertTrue(any(row["designator"] == "R1"
                            for row in comparison["comparison"]["footprint_binding_anomalies"]))
        provenance = json.loads(Path(receipt["evidence"]["library_provenance"]["path"]).read_text())
        unresolved_provenance = next(row for row in provenance["rows"]
                                     if row["device_uuid"] == rt.libraries[0]["device_uuid"])
        self.assertEqual(unresolved_provenance["library_record_authentication"], "unknown")
        self.assertEqual(unresolved_provenance["library_resolution_status"], "unresolved")
        self.assertEqual(unresolved_provenance["unresolved_getters"], ["device"])

        with tempfile.TemporaryDirectory() as directory:
            strict_runtime = SyntheticRuntime(Path(directory))
            strict_runtime.libraries[0].update(device_found=False, device_lookup_errors=lookup_errors)
            with self.assertRaises(G0RunnerError) as raised:
                capture_g0(strict_runtime, "SYNTHETIC-SESSION", strict_runtime.target)
        self.assertEqual(raised.exception.code, "g0_exact_library_item_not_resolved")

        with tempfile.TemporaryDirectory() as directory:
            symbol_runtime = SyntheticRuntime(Path(directory))
            symbol_runtime.libraries[0].update(symbol_found=False, symbol_lookup_errors=[])
            symbol_result = capture_g0(symbol_runtime, "SYNTHETIC-SESSION",
                                       symbol_runtime.target, strict_counts=False)
            self.assertEqual(symbol_result["status"], "fail")
            self.assertEqual(symbol_result["comparison_status"], "fail")
            self.assertEqual(symbol_result["unresolved_library_getters"], {
                "device": 0, "footprint": 0, "symbol": 2,
            })
            symbol_receipt = json.loads(Path(symbol_result["receipt"]["path"]).read_text())
            symbol_payload = json.loads(Path(symbol_receipt["evidence"]["comparison_input"]["path"]).read_text())
            unresolved_symbol = next(row for row in symbol_payload["library_bindings"]
                                     if row["device_uuid"] == symbol_runtime.libraries[0]["device_uuid"])
            self.assertIs(unresolved_symbol["symbol_found"], False)
            self.assertEqual(unresolved_symbol["symbol_uuid"], symbol_runtime.libraries[0]["symbol_uuid"])
            self.assertEqual(unresolved_symbol["symbol_lookup_errors"], [])
            symbol_comparison = json.loads(Path(symbol_receipt["evidence"]["comparison_receipt"]["path"]).read_text())
            self.assertTrue(any(row["designator"] == "R1"
                                for row in symbol_comparison["comparison"]["footprint_binding_anomalies"]))
            symbol_provenance = json.loads(Path(symbol_receipt["evidence"]["library_provenance"]["path"]).read_text())
            unresolved_symbol_provenance = next(row for row in symbol_provenance["rows"]
                                                if row["device_uuid"] == symbol_runtime.libraries[0]["device_uuid"])
            self.assertEqual(unresolved_symbol_provenance["library_resolution_status"], "unresolved")
            self.assertEqual(unresolved_symbol_provenance["unresolved_getters"], ["symbol"])

        with tempfile.TemporaryDirectory() as directory:
            strict_symbol_runtime = SyntheticRuntime(Path(directory))
            strict_symbol_runtime.libraries[0].update(symbol_found=False, symbol_lookup_errors=[])
            with self.assertRaises(G0RunnerError) as raised:
                capture_g0(strict_symbol_runtime, "SYNTHETIC-SESSION", strict_symbol_runtime.target)
        self.assertEqual(raised.exception.code, "g0_exact_symbol_item_not_resolved")

    def test_changed_capture_source_hash_stops_mixed_snapshot(self):
        rt = self.runtime
        rt.pins["source_document_sha256"] = "f" * 64
        with self.assertRaises(G0RunnerError) as raised:
            capture_g0(rt, "SYNTHETIC-SESSION", rt.target)
        self.assertEqual(raised.exception.code, "g0_capture_identity_or_source_hash_mismatch")
        self.assertFalse(any(name == "verify_component_library_bindings" for name, _ in rt.requests))

    def test_duplicate_native_designators_are_rejected_before_library_lookup(self):
        rt = self.runtime
        value = copy.deepcopy(next(iter(rt.native["components"].values())))
        rt.native["components"]["different-native-key"] = value
        with self.assertRaises(G0RunnerError) as raised:
            _exact_library_pairs(rt.target, rt.model, rt.pins, rt.native, rt.native)
        self.assertEqual(raised.exception.code, "g0_duplicate_native_designator")

    def test_cli_rejects_external_target_and_existing_output_without_dispatch(self):
        spec = importlib.util.spec_from_file_location("g0_runner_cli", Path(__file__).resolve().parents[1] / "tools/run_g0_regression.py")
        tool = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(tool)
        workspace = self.runtime.workspace
        target = workspace / "target.json"
        target.write_text(json.dumps(self.runtime.target))
        arguments = ["--executable", "unused.exe", "--session", "SYNTHETIC-SESSION",
                     "--target", str(target), "--output", str(workspace / "local/new-output")]
        out = io.StringIO()
        with patch.object(tool, "_workspace", return_value=workspace), contextlib.redirect_stdout(out):
            self.assertEqual(tool.main(arguments), 2)
        self.assertEqual(json.loads(out.getvalue())["reason_code"], "target_must_be_under_local")
        self.assertFalse((workspace / "local/new-output").exists())
        safe_target = workspace / "local/target.json"
        safe_target.write_bytes(target.read_bytes())
        arguments[5] = str(safe_target)
        arguments[7] = str(self.runtime.directory)
        out = io.StringIO()
        with patch.object(tool, "_workspace", return_value=workspace), contextlib.redirect_stdout(out):
            self.assertEqual(tool.main(arguments), 2)
        self.assertEqual(json.loads(out.getvalue())["reason_code"], "output_directory_must_be_new")


if __name__ == "__main__":
    unittest.main()
