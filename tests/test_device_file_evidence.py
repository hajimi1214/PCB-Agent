"""Synthetic attack and integration contracts; these are not EDA acceptance."""
import base64
import copy
import hashlib
import io
import json
from pathlib import Path
import stat
import tempfile
import unittest
import zipfile

from pcb_agent.adapters.lceda.connectivity import compare_native_connectivity
from pcb_agent.adapters.lceda.device_file_evidence import (
    DeviceFileEvidenceError, INDEX_SCHEMA, VerifiedDeviceFileBindings,
    verify_device_file_evidence,
)
from pcb_agent.adapters.lceda.g0_capture import (
    CAPTURE_FILE_SCHEMA, COMPARISON_FIELDS, CaptureError, compare_capture, read_json_artifact,
)
from pcb_agent.adapters.lceda.g0_runner import G0RunnerError, capture_g0
from test_g0_runner import SyntheticRuntime


def device_index(project, device, symbol, default):
    return {"devices": {device: {"uuid": device, "path": project,
                                "attributes": {"Symbol": symbol, "Footprint": default}}},
            "symbols": {symbol: {"uuid": symbol, "path": project, "docType": 2}},
            "footprints": {default: {"uuid": default, "path": project, "docType": 4}},
            "panelLibs": {}}


def device_archive(index=None, *, entries=None):
    output = io.BytesIO()
    with zipfile.ZipFile(output, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        for name, value in entries if entries is not None else (
                ("device2.json", json.dumps(index).encode()), ("payload.elibu", b"opaque library bytes")):
            archive.writestr(name, value)
    return output.getvalue()


class DeviceFileRuntime(SyntheticRuntime):
    def __init__(self, workspace):
        super().__init__(workspace)
        for component in self.native["components"].values():
            index = int(component["props"]["Designator"][1:]) - 1
            component["props"]["Symbol"] = f"f{index % 8:031x}"
        self.indices = {}
        self.archives = {}
        for index, row in enumerate(self.libraries):
            row.update(device_found=False, device_lookup_errors=[{"name": "Error", "code": None}],
                       device_lookup_attempts=[{"requested_library_uuid": "project", "found": False,
                                                "error": {"name": "Error", "code": None}}],
                       device_primary_footprint_uuid=None, requested_footprint_is_device_bound=None)
            for kind in ("symbol", "footprint"):
                row[kind + "_lookup_attempts"] = [{"requested_library_uuid": "project", "found": True,
                    "uuid_matches_requested": True, "returned_uuid": row[kind + "_uuid"],
                    "owner_matches_requested": None}]
            default = row["footprint_uuid"] if index < 3 else f"9{index:031x}"
            self.indices[row["device_uuid"]] = device_index(self.target["project_uuid"], row["device_uuid"],
                                                          row["symbol_uuid"], default)
            self.archives[row["device_uuid"]] = device_archive(self.indices[row["device_uuid"]])

    def invoke(self, name, session, arguments):
        if name == "inspect_device_file":
            self.requests.append((name, copy.deepcopy(arguments)))
            device = arguments["device_uuid"]
            raw = self.archives[device]
            bindings = [[row["primitive_id"], row["device"]["uuid"]["uuid"]]
                        for row in self.model["snapshot"]["components"]]
            bindings.sort(key=lambda row: row[0].encode("utf-16-be"))
            return {"ok": True, "status": "device_file_observed", "stage": "complete", "read_only": True,
                    "design_geometry_mutated": False, "device_api_get_not_tested": True,
                    "device_file_identity_parsed": False, "owner_authenticated": False,
                    "file_read_dispatched": True,
                    **{key: self.target[key] for key in ("project_uuid", "pcb_uuid", "schematic_uuid", "board_name")},
                    "device_uuid": device, "project_library_uuid": "project", "requested_file_type": "elibz2",
                    "component_count": 14, "matching_component_count": sum(row[1] == device for row in bindings),
                    "component_device_bindings_sha256": hashlib.sha256(json.dumps(
                        bindings, ensure_ascii=False, separators=(",", ":")).encode()).hexdigest(),
                    "device_file": {"file_type": "elibz2", "bytes": len(raw),
                                    "sha256": hashlib.sha256(raw).hexdigest(),
                                    "bytes_base64": base64.b64encode(raw).decode()}}
        value = super().invoke(name, session, arguments)
        if name == "verify_component_library_bindings":
            value.update(project_library_uuid="project", read_only=True)
        return value


class DeviceFileEvidenceTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.workspace = Path(directory.name).resolve(strict=True)
        self.runtime = DeviceFileRuntime(self.workspace)
        runtime = self.runtime
        self.payload = {"schematic_netlist": copy.deepcopy(runtime.native),
            "pcb_netlist": copy.deepcopy(runtime.native),
            "physical_components": copy.deepcopy(runtime.model["snapshot"]["components"]),
            "physical_pads": copy.deepcopy(runtime.model["snapshot"]["pads"]),
            "schematic_pins": copy.deepcopy(runtime.pins["pins"]),
            "library_bindings": copy.deepcopy(runtime.libraries)}
        self.original = runtime.invoke("verify_component_library_bindings", "SYNTHETIC-SESSION", {})
        self.original_ref = self.write("raw-library.json", self.original)
        for index, row in enumerate(self.payload["library_bindings"]):
            action = runtime.invoke("inspect_device_file", "SYNTHETIC-SESSION", {"device_uuid": row["device_uuid"]})
            row["device_file_evidence"] = {"schema_version": INDEX_SCHEMA,
                "action_reference": self.write(f"action-{index}.json", action),
                "archive_reference": self.write(f"archive-{index}.elibz2", runtime.archives[row["device_uuid"]])}

    def write(self, name, value):
        raw = value if isinstance(value, bytes) else json.dumps(value).encode()
        path = self.workspace / "local" / name
        path.write_bytes(raw)
        return {"path": str(path), "size": len(raw), "sha256": hashlib.sha256(raw).hexdigest()}

    def verify(self):
        return verify_device_file_evidence(payload=self.payload, target=self.runtime.target,
            library_observation_reference=self.original_ref, workspace=self.workspace)

    def evidence(self, index=0):
        return self.payload["library_bindings"][index]["device_file_evidence"]

    def rewrite_action(self, change, index=0):
        evidence = self.evidence(index)
        action = json.loads(Path(evidence["action_reference"]["path"]).read_bytes())
        change(action)
        evidence["action_reference"] = self.write(f"action-{index}.json", action)

    def rewrite_archive(self, raw, index=0):
        self.evidence(index)["archive_reference"] = self.write(f"archive-{index}.elibz2", raw)
        self.rewrite_action(lambda action: action["device_file"].update(
            bytes=len(raw), sha256=hashlib.sha256(raw).hexdigest(), bytes_base64=base64.b64encode(raw).decode()), index)

    def assert_rejected(self, code=None):
        with self.assertRaises(DeviceFileEvidenceError) as raised:
            self.verify()
        if code:
            self.assertEqual(raised.exception.code, code)

    def test_exact_file_index_proof_preserves_getter_failure_and_historical_overrides(self):
        proof = self.verify()
        self.assertIs(type(proof), VerifiedDeviceFileBindings)
        result = compare_native_connectivity(*(self.payload[name] for name in COMPARISON_FIELDS),
                                             verified_device_files=proof)
        self.assertEqual(result["status"], "pass")
        self.assertTrue(all(row["device_found"] is False for row in self.payload["library_bindings"]))
        self.assertEqual(len({row["device_uuid"] for row in result["footprint_binding_overrides"]}), 5)
        self.assertEqual(proof.summary()["owner_identity_status"], "unknown")
        self.assertFalse(proof.summary()["live_execution_authenticated"])
        self.assertEqual(compare_native_connectivity(*(self.payload[name] for name in COMPARISON_FIELDS))["status"], "fail")

    def test_raw_archive_hash_change_is_detected(self):
        Path(self.evidence()["archive_reference"]["path"]).write_bytes(b"tampered")
        self.assert_rejected("device_file_reference_changed")

    def test_raw_action_and_original_getter_hash_change_are_detected(self):
        for ref in (self.evidence()["action_reference"], self.original_ref):
            original = Path(ref["path"]).read_bytes()
            Path(ref["path"]).write_bytes(original + b" ")
            self.assert_rejected("device_file_reference_changed")
            Path(ref["path"]).write_bytes(original)

    def test_project_library_selector_must_be_observed_and_match_file_action(self):
        self.rewrite_action(lambda row: row.update(project_library_uuid="system"))
        self.assert_rejected("device_file_action_target_mismatch")
        self.rewrite_action(lambda row: row.update(project_library_uuid="project"))
        self.original.pop("project_library_uuid")
        self.original_ref = self.write("raw-library.json", self.original)
        self.assert_rejected("device_file_project_selector_unconfirmed")

    def test_self_reported_verified_flag_is_not_an_evidence_reference(self):
        self.evidence()["verified"] = True
        self.assert_rejected("device_file_pair_inventory_mismatch")

    def test_action_bytes_rehashed_with_wrong_target_are_rejected(self):
        self.rewrite_action(lambda row: row.update(project_uuid="0" * 32))
        self.assert_rejected("device_file_action_target_mismatch")

    def test_action_must_preserve_all_read_only_and_scope_flags(self):
        for field in ("read_only", "file_read_dispatched", "device_api_get_not_tested"):
            with self.subTest(field=field):
                self.rewrite_action(lambda row: row.update({field: False}))
                self.assert_rejected("device_file_action_target_mismatch")
                self.rewrite_action(lambda row: row.update({field: True}))

    def test_base64_must_equal_bound_archive_even_after_rehashing_action(self):
        self.rewrite_action(lambda row: row["device_file"].update(bytes_base64=base64.b64encode(b"other").decode()))
        self.assert_rejected("device_file_reference_changed")

    def test_component_digest_and_counts_are_independently_recomputed(self):
        self.rewrite_action(lambda row: row.update(component_device_bindings_sha256="0" * 64))
        self.assert_rejected("device_file_component_bindings_mismatch")

    def test_original_getter_observation_cannot_be_rewritten_in_derived_rows(self):
        self.payload["library_bindings"][0]["device_found"] = True
        self.assert_rejected("device_file_original_observation_mismatch")

    def test_original_getter_types_are_preserved_even_when_python_equality_matches(self):
        self.payload["library_bindings"][0]["device_found"] = 0
        self.assert_rejected("device_file_original_observation_mismatch")

    def test_symbol_and_selected_footprint_require_exact_returned_uuid(self):
        for kind in ("symbol", "footprint"):
            with self.subTest(kind=kind):
                old = self.original["resolved_pairs"][0][kind + "_lookup_attempts"][0]["returned_uuid"]
                self.original["resolved_pairs"][0][kind + "_lookup_attempts"][0]["returned_uuid"] = "0" * 32
                self.payload["library_bindings"][0][kind + "_lookup_attempts"][0]["returned_uuid"] = "0" * 32
                self.original_ref = self.write("raw-library.json", self.original)
                self.assert_rejected("device_file_getter_identity_unconfirmed")
                self.original["resolved_pairs"][0][kind + "_lookup_attempts"][0]["returned_uuid"] = old
                self.payload["library_bindings"][0][kind + "_lookup_attempts"][0]["returned_uuid"] = old

    def test_symbol_is_derived_from_schematic_not_binding_claim(self):
        first = next(iter(self.payload["schematic_netlist"]["components"].values()))
        first["props"]["Symbol"] = "0" * 32
        self.assert_rejected("device_index_symbol_mismatch")

    def test_device_key_uuid_project_and_symbol_are_checked_against_native_facts(self):
        device = self.payload["library_bindings"][0]["device_uuid"]
        for field, value, code in (("uuid", "0" * 32, "device_index_identity_mismatch"),
                                   ("path", "0" * 32, "device_index_project_mismatch"),
                                   ("Symbol", "0" * 32, "device_index_symbol_mismatch")):
            index = copy.deepcopy(self.runtime.indices[device])
            target = index["devices"][device]
            (target["attributes"] if field == "Symbol" else target)[field] = value
            self.rewrite_archive(device_archive(index))
            with self.subTest(field=field):
                self.assert_rejected(code)

    def test_default_footprint_requires_exact_record_and_type(self):
        device = self.payload["library_bindings"][0]["device_uuid"]
        index = copy.deepcopy(self.runtime.indices[device])
        next(iter(index["footprints"].values()))["docType"] = True
        self.rewrite_archive(device_archive(index))
        self.assert_rejected("device_index_default_footprint_invalid")

    def test_missing_duplicate_and_extra_pairs_are_rejected(self):
        rows = copy.deepcopy(self.payload["library_bindings"])
        for changed in (rows[:-1], [*rows, rows[0]], [*rows[:-1], rows[0]]):
            self.payload["library_bindings"] = changed
            self.assert_rejected()

    def test_undeclared_footprint_override_fails_source_pcb_live_equality(self):
        self.payload["physical_components"][0]["footprint"]["uuid"] = "0" * 32
        self.assert_rejected("device_file_component_bindings_mismatch")

    def test_spoofed_flags_and_proof_reuse_do_not_satisfy_comparator(self):
        with self.assertRaises(DeviceFileEvidenceError):
            compare_native_connectivity(*(self.payload[name] for name in COMPARISON_FIELDS),
                                        verified_device_files={"verified": True})
        proof = self.verify()
        self.payload["physical_pads"][0]["net"] = "ALTERED"
        with self.assertRaises(DeviceFileEvidenceError):
            compare_native_connectivity(*(self.payload[name] for name in COMPARISON_FIELDS), verified_device_files=proof)
        with self.assertRaises(DeviceFileEvidenceError):
            VerifiedDeviceFileBindings(None, self.payload, [], [])

    def test_duplicate_json_keys_and_log_only_resolution_are_rejected(self):
        self.rewrite_archive(device_archive(entries=[("device2.json", b'{"devices":{},"devices":{}}'),
                                                      ("payload.elibu", b"opaque")]))
        self.assert_rejected("device_index_invalid")
        self.rewrite_archive(device_archive(entries=[("log.json", b"{}"), ("payload.elibu", b"DEVICE records")]))
        self.assert_rejected("device_log_resolution_unsupported")

    def test_nonfinite_and_deep_json_are_rejected(self):
        for data in (b'{"devices":NaN}', b'[' * 66 + b'0' + b']' * 66):
            self.rewrite_archive(device_archive(entries=[("device2.json", data), ("payload.elibu", b"opaque")]))
            self.assert_rejected("device_index_invalid")

    def test_zip_paths_casefold_duplicates_symlink_and_bomb_are_rejected(self):
        for name in ("../device2.json", "nested/device2.json", "C:device2.json", "bad\\device2.json"):
            self.rewrite_archive(device_archive(entries=[(name, b"{}"), ("payload.elibu", b"opaque")]))
            with self.subTest(name=name):
                self.assert_rejected("device_archive_layout_unsupported")
        self.rewrite_archive(device_archive(entries=[("x.elibu", b"a"), ("X.ELIBU", b"b")]))
        self.assert_rejected("device_archive_layout_unsupported")
        symlink = zipfile.ZipInfo("payload.elibu")
        symlink.create_system = 3
        symlink.external_attr = (stat.S_IFLNK | 0o777) << 16
        self.rewrite_archive(device_archive(entries=[("device2.json", b"{}"), (symlink, b"target")]))
        self.assert_rejected("device_archive_layout_unsupported")
        self.rewrite_archive(device_archive(entries=[("device2.json", b"{}"), ("payload.elibu", b"0" * (2 * 1024 * 1024 + 1))]))
        self.assert_rejected("device_archive_limit_exceeded")

    def test_local_reference_cannot_escape_local(self):
        raw = Path(self.evidence()["archive_reference"]["path"]).read_bytes()
        outside = self.workspace / "outside.elibz2"
        outside.write_bytes(raw)
        self.evidence()["archive_reference"]["path"] = str(outside)
        self.assert_rejected("device_file_reference_changed")

    def test_capture_requires_explicit_v2_manifest_and_recomputes_raw_evidence(self):
        input_ref = self.write("input.json", self.payload)
        with self.assertRaises(CaptureError) as raised:
            compare_capture(read_json_artifact(Path(input_ref["path"])), workspace=self.workspace)
        self.assertEqual(raised.exception.code, "device_file_capture_schema_required")
        manifest = {"schema_version": CAPTURE_FILE_SCHEMA, "origin": "synthetic", "client_version": "synthetic",
            "observed_at": "2026-01-01T00:00:00+00:00", "target": self.runtime.target,
            "input_sha256": input_ref["sha256"], "library_observation_reference": self.original_ref,
            "sources": {name: {**input_ref, "pointer": "/" + name} for name in COMPARISON_FIELDS}}
        manifest_ref = self.write("manifest.json", manifest)
        receipt = compare_capture(read_json_artifact(Path(input_ref["path"])),
            manifest=read_json_artifact(Path(manifest_ref["path"])), workspace=self.workspace)
        self.assertEqual(receipt["status"], "pass")
        self.assertFalse(receipt["native_save_verified"])
        self.rewrite_action(lambda row: row.update(device_uuid="0" * 32))
        # Rehash derived source and manifest too: the exact action still cannot
        # claim a different target Device under a valid source-byte chain.
        input_ref = self.write("input.json", self.payload)
        manifest["input_sha256"] = input_ref["sha256"]
        manifest["sources"] = {name: {**input_ref, "pointer": "/" + name} for name in COMPARISON_FIELDS}
        manifest_ref = self.write("manifest.json", manifest)
        with self.assertRaises(CaptureError) as raised:
            compare_capture(read_json_artifact(Path(input_ref["path"])),
                manifest=read_json_artifact(Path(manifest_ref["path"])), workspace=self.workspace)
        self.assertEqual(raised.exception.code, "device_file_action_target_mismatch")

    def test_runner_explicit_file_route_captures_eight_archives_and_preserves_failures(self):
        rt = self.runtime
        result = capture_g0(rt, "SYNTHETIC-SESSION", rt.target, "new", device_file_index=True)
        self.assertEqual(result["status"], "pass")
        self.assertEqual(result["counts"], {"components": 14, "pins": 84, "pads": 96, "nets": 19, "no_connects": 8})
        self.assertFalse(result["native_save_verified"])
        self.assertFalse(result["independent_reopen_verified"])
        self.assertEqual(sum(name == "inspect_device_file" for name, _ in rt.requests), 16)
        manifest = json.loads((rt.directory / "new-capture-manifest.json").read_bytes())
        self.assertEqual(manifest["schema_version"], CAPTURE_FILE_SCHEMA)
        raw = json.loads(Path(manifest["library_observation_reference"]["path"]).read_bytes())
        self.assertTrue(all(row["device_found"] is False and "device_file_evidence" not in row for row in raw["resolved_pairs"]))

    def test_runner_default_route_keeps_failed_getter_a_failure(self):
        with self.assertRaises(G0RunnerError) as raised:
            capture_g0(self.runtime, "SYNTHETIC-SESSION", self.runtime.target, "old")
        self.assertEqual(raised.exception.code, "g0_exact_library_item_not_resolved")
