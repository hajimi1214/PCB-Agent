import contextlib
import copy
from datetime import datetime, timezone
import hashlib
import io
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

from pcb_agent.__main__ import main
from pcb_agent.adapters.lceda.connectivity import compare_native_connectivity
from pcb_agent.adapters.lceda.g0_capture import (
    CAPTURE_SCHEMA, COMPARISON_FIELDS, CaptureError, canonical_sha256,
    compare_capture, read_json_artifact, read_replay_reference,
    validate_comparison_input,
)


EXAMPLE = Path(__file__).resolve().parents[1] / "examples" / "valid-duplicate-pads.json"


class CaptureContractTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.workspace = Path(self.directory.name)
        self.local = self.workspace / "local"
        self.local.mkdir()
        self.input_path = self.local / "input.json"
        values = json.loads(EXAMPLE.read_bytes())
        for name in COMPARISON_FIELDS[:2]:
            values[name]["components"]["R1"]["props"]["Unique ID"] = "SYNTHETIC-UID-1"
        values["physical_components"][0]["unique_id"] = "SYNTHETIC-UID-1"
        for row in values["schematic_pins"]:
            row["unique_id"] = "SYNTHETIC-UID-1"
        self.input_path.write_text(json.dumps(values), encoding="utf-8")

    def write_manifest(self, *, origin="offline_replay", source_path=None):
        artifact = read_json_artifact(self.input_path)
        source = self.local / "source.json" if source_path is None else source_path
        source.write_bytes(self.input_path.read_bytes())
        raw = source.read_bytes()
        sources = {
            name: {"path": str(source), "sha256": hashlib.sha256(raw).hexdigest(),
                   "size": len(raw), "pointer": "/" + name}
            for name in COMPARISON_FIELDS
        }
        manifest = {"schema_version": CAPTURE_SCHEMA, "input_sha256": artifact.sha256,
                    "origin": origin, "observed_at": datetime.now(timezone.utc).isoformat(),
                    "client_version": "synthetic-test", "target": {"project_uuid": artifact.value["schematic_netlist"]["projectId"]},
                    "sources": sources}
        path = self.local / "manifest.json"
        path.write_text(json.dumps(manifest), encoding="utf-8")
        return path, source

    def compare_with_manifest(self, path, **options):
        return compare_capture(read_json_artifact(self.input_path), manifest=read_json_artifact(path),
                               workspace=self.workspace, **options)

    def test_source_hash_chain_and_full_comparison_preserve_scope(self):
        manifest_path, _ = self.write_manifest(origin="live_capture")
        receipt = self.compare_with_manifest(manifest_path)
        self.assertEqual(receipt["status"], "pass")
        self.assertEqual(receipt["result_sha256"], canonical_sha256(receipt["comparison"]))
        self.assertTrue(receipt["source_chain"]["artifact_chain_verified"])
        self.assertFalse(receipt["source_chain"]["live_execution_authenticated"])
        for key in ("fresh_eda_execution_verified", "native_save_verified", "independent_reopen_verified"):
            self.assertIs(receipt[key], False)
        self.assertEqual(set(receipt["source_chain"]["sources"]), set(COMPARISON_FIELDS))
        self.assertTrue(receipt["identity_checks"]["identity_verified"])

    def test_native_unique_id_mismatch_cannot_pass_old_ref_only_comparison(self):
        values = json.loads(self.input_path.read_bytes())
        values["pcb_netlist"]["components"]["R1"]["props"]["Unique ID"] = "OTHER-SYNTHETIC-UID"
        old_result = compare_native_connectivity(*(values[name] for name in COMPARISON_FIELDS))
        self.assertEqual(old_result["status"], "pass")
        with self.assertRaises(CaptureError) as raised:
            validate_comparison_input(values)
        self.assertEqual(raised.exception.code, "comparison_input_component_unique_id_mismatch")

    def test_declared_unresolved_symbol_is_a_binding_anomaly(self):
        values = json.loads(self.input_path.read_bytes())
        binding = values["library_bindings"][0]
        binding.update(symbol_uuid="12345678abcdef01", symbol_found=True)
        self.assertEqual(compare_native_connectivity(*(values[name] for name in COMPARISON_FIELDS))["status"], "pass")

        binding["symbol_found"] = False
        result = compare_native_connectivity(*(values[name] for name in COMPARISON_FIELDS))
        self.assertEqual(result["status"], "fail")
        anomaly = next(item for item in result["footprint_binding_anomalies"] if item["designator"] == "R1")
        self.assertIn("Declared Symbol library item did not resolve", anomaly["reasons"])

    def test_duplicate_pcb_native_designator_is_rejected_before_legacy_dict_fold(self):
        values = json.loads(self.input_path.read_bytes())
        values["pcb_netlist"]["components"]["SECOND-KEY"] = copy.deepcopy(values["pcb_netlist"]["components"]["R1"])
        values["pcb_netlist"]["components"]["SECOND-KEY"]["props"]["Unique ID"] = "SECOND-UID"
        old_result = compare_native_connectivity(*(values[name] for name in COMPARISON_FIELDS))
        self.assertEqual(old_result["status"], "pass")
        with self.assertRaises(CaptureError) as raised:
            validate_comparison_input(values)
        self.assertEqual(raised.exception.code, "comparison_input_duplicate_native_designator")

    def test_duplicate_unique_id_and_live_pad_identity_conflicts_are_rejected(self):
        original = json.loads(self.input_path.read_bytes())
        for side in COMPARISON_FIELDS[:2]:
            values = copy.deepcopy(original)
            duplicate = copy.deepcopy(values[side]["components"]["R1"])
            duplicate["props"]["Designator"] = "R2"
            values[side]["components"]["R2"] = duplicate
            with self.subTest(side=side), self.assertRaises(CaptureError) as raised:
                validate_comparison_input(values)
            self.assertEqual(raised.exception.code, "comparison_input_duplicate_native_unique_id")
        for updates, reason in (({"designator": "R1", "unique_id": "SECOND-UID"}, "comparison_input_duplicate_live_designator"),
                                ({"designator": "R2"}, "comparison_input_duplicate_live_unique_id")):
            values = copy.deepcopy(original)
            duplicate = {**values["physical_components"][0], "primitive_id": "SECOND-COMPONENT", **updates}
            values["physical_components"].append(duplicate)
            with self.subTest(updates=updates), self.assertRaises(CaptureError) as raised:
                validate_comparison_input(values)
            self.assertEqual(raised.exception.code, reason)
        for updates in ({"designator": "R2"}, {"unique_id": "OTHER-UID"}, {"component_id": "UNKNOWN-COMPONENT"}):
            values = copy.deepcopy(original)
            values["physical_pads"][0].update(updates)
            with self.subTest(updates=updates), self.assertRaises(CaptureError) as raised:
                validate_comparison_input(values)
            self.assertEqual(raised.exception.code, "comparison_input_pad_component_identity_mismatch")

    def test_partial_unique_ids_cannot_use_legacy_missing_id_compatibility(self):
        original = json.loads(self.input_path.read_bytes())
        for carrier in ("schematic_netlist", "pcb_netlist", "physical_components"):
            values = copy.deepcopy(original)
            if carrier == "physical_components":
                del values[carrier][0]["unique_id"]
            else:
                del values[carrier]["components"]["R1"]["props"]["Unique ID"]
            with self.subTest(carrier=carrier), self.assertRaises(CaptureError) as raised:
                validate_comparison_input(values)
            self.assertEqual(raised.exception.code, "comparison_input_component_unique_id_missing")

    def test_project_ids_and_manifest_target_must_all_match(self):
        values = json.loads(self.input_path.read_bytes())
        values["pcb_netlist"]["projectId"] = "OTHER-SYNTHETIC-PROJECT"
        with self.assertRaises(CaptureError) as raised:
            validate_comparison_input(values)
        self.assertEqual(raised.exception.code, "comparison_input_project_identity_mismatch")
        path, _ = self.write_manifest()
        manifest = json.loads(path.read_bytes())
        manifest["target"]["project_uuid"] = "OTHER-SYNTHETIC-PROJECT"
        path.write_text(json.dumps(manifest), encoding="utf-8")
        with self.assertRaises(CaptureError) as raised:
            self.compare_with_manifest(path)
        self.assertEqual(raised.exception.code, "capture_manifest_project_identity_mismatch")

    def test_old_examples_without_ids_are_explicitly_unverified_and_not_live_accepted(self):
        self.input_path.write_bytes(EXAMPLE.read_bytes())
        receipt = compare_capture(read_json_artifact(self.input_path))
        self.assertEqual(receipt["status"], "pass")
        self.assertFalse(receipt["identity_checks"]["identity_verified"])
        path, _ = self.write_manifest(origin="synthetic")
        self.assertFalse(self.compare_with_manifest(path)["identity_checks"]["identity_verified"])
        manifest = json.loads(path.read_bytes())
        manifest["origin"] = "offline_replay"
        path.write_text(json.dumps(manifest), encoding="utf-8")
        with self.assertRaises(CaptureError) as raised:
            self.compare_with_manifest(path)
        self.assertEqual(raised.exception.code, "comparison_input_component_unique_id_missing")

    def test_unidentified_page_tokens_are_preserved_but_cannot_supply_component_nc(self):
        values = json.loads(self.input_path.read_bytes())
        values["schematic_pins"].append({"designator": None, "unique_id": None, "number": "1", "no_connected": True})
        self.assertIs(validate_comparison_input(values), values)
        values["schematic_pins"][-2]["unique_id"] = "OTHER-UID"
        with self.assertRaises(CaptureError) as raised:
            validate_comparison_input(values)
        self.assertEqual(raised.exception.code, "comparison_input_schematic_pin_unique_id_mismatch")

    def test_modified_source_bytes_are_rejected_even_when_json_value_is_equal(self):
        path, source = self.write_manifest()
        source.write_bytes(source.read_bytes() + b"\n")
        with self.assertRaises(CaptureError) as raised:
            self.compare_with_manifest(path)
        self.assertEqual(raised.exception.code, "capture_source_digest_mismatch")

    def test_same_size_rehashed_source_must_still_match_normalized_input(self):
        path, source = self.write_manifest()
        altered = source.read_bytes().replace(b'"N1"', b'"N9"')
        source.write_bytes(altered)
        manifest = json.loads(path.read_bytes())
        for row in manifest["sources"].values():
            row["sha256"] = hashlib.sha256(altered).hexdigest()
            row["size"] = len(altered)
        path.write_text(json.dumps(manifest), encoding="utf-8")
        with self.assertRaises(CaptureError) as raised:
            self.compare_with_manifest(path)
        self.assertEqual(raised.exception.code, "capture_source_normalized_value_mismatch")

    def test_sources_outside_local_need_explicit_authorized_root(self):
        source_directory = self.workspace / "explicit-migration-source"
        source_directory.mkdir()
        path, _ = self.write_manifest(source_path=source_directory / "source.json")
        with self.assertRaises(CaptureError) as raised:
            self.compare_with_manifest(path)
        self.assertEqual(raised.exception.code, "capture_source_outside_authorized_roots")
        self.assertEqual(self.compare_with_manifest(path, source_roots=(source_directory,))["status"], "pass")

    def test_manifest_origin_and_timestamp_cannot_bypass_schema_checks(self):
        path, _ = self.write_manifest()
        original = json.loads(path.read_bytes())
        for key, invalid in (("origin", []), ("observed_at", "2026-12-07T12:00:00")):
            value = copy.deepcopy(original)
            value[key] = invalid
            path.write_text(json.dumps(value), encoding="utf-8")
            with self.subTest(key=key), self.assertRaises(CaptureError):
                self.compare_with_manifest(path)

    def test_input_and_expected_result_are_both_bound_to_reference_receipt(self):
        artifact = read_json_artifact(self.input_path)
        original = compare_capture(artifact)
        reference = self.local / "reference.json"
        for field in (None, "input_sha256", "expected_result_sha256"):
            value = {"input_sha256": artifact.sha256, "expected_result_sha256": original["result_sha256"]}
            if field is not None:
                value[field] = "0" * 64
            reference.write_text(json.dumps(value), encoding="utf-8")
            if field is None:
                replay = compare_capture(artifact, reference=read_replay_reference(reference))
                self.assertTrue(replay["expected_replay_matched"])
                self.assertEqual(replay["reference_receipt_sha256"], hashlib.sha256(reference.read_bytes()).hexdigest())
            else:
                with self.subTest(field=field), self.assertRaises(CaptureError):
                    compare_capture(artifact, reference=read_replay_reference(reference))

    def test_reference_receipt_array_is_rejected_without_attribute_error(self):
        reference = self.local / "reference.json"
        reference.write_text("[]", encoding="utf-8")
        with self.assertRaises(CaptureError) as raised:
            read_replay_reference(reference)
        self.assertEqual(raised.exception.code, "reference_receipt_shape_invalid")

    def test_ambiguous_nc_bindings_and_standalone_pad_identity_cannot_be_folded(self):
        original = json.loads(self.input_path.read_bytes())
        values = copy.deepcopy(original)
        values["schematic_pins"].append({**values["schematic_pins"][-1], "no_connected": False})
        with self.assertRaises(CaptureError) as raised:
            validate_comparison_input(values)
        self.assertEqual(raised.exception.code, "comparison_input_conflicting_nc_markers")
        values = copy.deepcopy(original)
        values["library_bindings"].append({**values["library_bindings"][0], "device_found": False})
        with self.assertRaises(CaptureError) as raised:
            validate_comparison_input(values)
        self.assertEqual(raised.exception.code, "comparison_input_conflicting_library_bindings")
        values = copy.deepcopy(original)
        values["physical_pads"][-1]["component_id"] = None
        values["physical_pads"][-1]["parent_component_id"] = None
        values["physical_pads"][-1]["primitive_id"] = values["physical_pads"][0]["primitive_id"]
        with self.assertRaises(CaptureError) as raised:
            validate_comparison_input(values)
        self.assertEqual(raised.exception.code, "comparison_input_duplicate_physical_identity")

    def test_non_string_net_and_missing_project_do_not_become_an_accepted_nc(self):
        values = json.loads(self.input_path.read_bytes())
        values["physical_pads"][-2]["net"] = ["invalid"]
        with self.assertRaises(CaptureError) as raised:
            validate_comparison_input(values)
        self.assertEqual(raised.exception.code, "comparison_input_pad_net_invalid")
        values = json.loads(self.input_path.read_bytes())
        del values["schematic_netlist"]["projectId"]
        del values["pcb_netlist"]["projectId"]
        with self.assertRaises(CaptureError) as raised:
            validate_comparison_input(values)
        self.assertEqual(raised.exception.code, "comparison_input_project_identity_missing")

    def test_exact_parsed_bytes_are_hashed_once(self):
        raw = b'{"value":1}'
        path = self.local / "once.json"
        path.write_bytes(raw)
        original_open = Path.open
        calls = []

        def count_open(candidate, *arguments, **keywords):
            calls.append(candidate)
            return original_open(candidate, *arguments, **keywords)

        with patch.object(Path, "open", count_open):
            artifact = read_json_artifact(path)
        self.assertEqual(calls, [path])
        self.assertEqual(artifact.value, {"value": 1})
        self.assertEqual(artifact.sha256, hashlib.sha256(raw).hexdigest())

    def test_compare_cli_preserves_full_private_result_and_uses_stable_errors(self):
        manifest, _ = self.write_manifest()
        with patch("pcb_agent.__main__.Path.cwd", return_value=self.workspace), contextlib.redirect_stdout(io.StringIO()) as output:
            status = main(["compare", "--input", str(self.input_path), "--receipt", "local/comparison.json",
                           "--capture-manifest", str(manifest)])
        self.assertEqual(status, 0)
        self.assertNotIn("designator", output.getvalue())
        result = json.loads((self.local / "comparison.json").read_bytes())
        self.assertIn("comparison", result)
        with patch("pcb_agent.__main__.Path.cwd", return_value=self.workspace), contextlib.redirect_stdout(io.StringIO()) as output:
            status = main(["compare", "--input", str(self.input_path), "--receipt", "local/wrong.json",
                           "--input-sha256", "0" * 64])
        self.assertEqual(status, 2)
        self.assertEqual(json.loads(output.getvalue())["reason_code"], "comparison_input_sha256_mismatch")
        failure = json.loads((self.local / "wrong.json").read_bytes())
        self.assertEqual(failure["reason_code"], "comparison_input_sha256_mismatch")
        self.assertEqual(failure["input_sha256"], hashlib.sha256(self.input_path.read_bytes()).hexdigest())

    def test_failing_result_is_deterministic_across_hash_seeds(self):
        values = json.loads(self.input_path.read_bytes())
        for row in values["physical_pads"]:
            if row["pad_number"] in {"1", "2"}:
                row["net"] = "WRONG"
        self.input_path.write_text(json.dumps(values), encoding="utf-8")
        code = ("from pathlib import Path; from pcb_agent.adapters.lceda.g0_capture import "
                "read_json_artifact,compare_capture; import sys; "
                "print(compare_capture(read_json_artifact(Path(sys.argv[1])))['result_sha256'])")
        hashes = []
        for seed in ("1", "2", "42"):
            result = subprocess.run([sys.executable, "-c", code, str(self.input_path)],
                                    env={**os.environ, "PYTHONHASHSEED": seed}, capture_output=True,
                                    check=True, timeout=20)
            hashes.append(result.stdout.strip())
        self.assertEqual(len(set(hashes)), 1)


if __name__ == "__main__":
    unittest.main()
