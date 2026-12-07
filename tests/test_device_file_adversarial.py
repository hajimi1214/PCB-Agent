"""Independent attack contracts; synthetic evidence is not EDA acceptance."""
import copy
import hashlib
import io
import json
from pathlib import Path
import struct
import tempfile
import unittest
import zipfile

from pcb_agent.adapters.lceda.connectivity import compare_native_connectivity
from pcb_agent.adapters.lceda.device_file_evidence import DeviceFileEvidenceError
from pcb_agent.adapters.lceda.g0_capture import (
    CAPTURE_SCHEMA, COMPARISON_FIELDS, compare_capture, read_json_artifact,
)
import test_device_file_evidence as support


def _archive(index, *, compression=zipfile.ZIP_STORED):
    output = io.BytesIO()
    with zipfile.ZipFile(output, "w", compression=compression) as archive:
        archive.writestr("device2.json", json.dumps(index).encode())
        archive.writestr("payload.elibu", b"opaque-but-integrity-bound-library-bytes")
    return output.getvalue()


class DeviceFileAdversarialTests(unittest.TestCase):
    def setUp(self):
        # Reuse only the fixture helpers, without inheriting or rediscovering
        # the original TestCase's existing test methods.
        self.fixture = support.DeviceFileEvidenceTests()
        self.addCleanup(self.fixture.doCleanups)
        self.fixture.setUp()

    def _first_index(self):
        device = self.fixture.payload["library_bindings"][0]["device_uuid"]
        return self.fixture.runtime.indices[device]

    def test_opaque_library_crc_corruption_is_rejected_after_outer_rehash(self):
        raw = bytearray(_archive(self._first_index()))
        with zipfile.ZipFile(io.BytesIO(raw)) as archive:
            entry = archive.getinfo("payload.elibu")
        name_size, extra_size = struct.unpack_from("<HH", raw, entry.header_offset + 26)
        payload_offset = entry.header_offset + 30 + name_size + extra_size
        raw[payload_offset] ^= 1
        # All caller-controlled references and the action's Base64 now match
        # these corrupt bytes. ZIP integrity must still independently fail.
        self.fixture.rewrite_archive(bytes(raw))
        self.fixture.assert_rejected("device_archive_layout_unsupported")

    def test_encrypted_library_entry_is_rejected_after_outer_rehash(self):
        raw = bytearray(_archive(self._first_index()))
        with zipfile.ZipFile(io.BytesIO(raw)) as archive:
            entry = archive.getinfo("payload.elibu")
        struct.pack_into("<H", raw, entry.header_offset + 6, entry.flag_bits | 1)
        central = raw.find(b"PK\x01\x02")
        while central >= 0:
            name_size, extra_size, comment_size = struct.unpack_from("<HHH", raw, central + 28)
            name = bytes(raw[central + 46:central + 46 + name_size])
            if name == b"payload.elibu":
                flags = struct.unpack_from("<H", raw, central + 8)[0]
                struct.pack_into("<H", raw, central + 8, flags | 1)
                break
            central = raw.find(b"PK\x01\x02", central + 46 + name_size + extra_size + comment_size)
        else:
            self.fail("Synthetic archive lacks the expected central entry")
        self.fixture.rewrite_archive(bytes(raw))
        self.fixture.assert_rejected("device_archive_layout_unsupported")

    def test_bzip2_archive_is_rejected_even_when_its_crc_and_references_are_valid(self):
        self.fixture.rewrite_archive(_archive(self._first_index(), compression=zipfile.ZIP_BZIP2))
        self.fixture.assert_rejected("device_archive_layout_unsupported")

    def test_verified_proof_cannot_be_reused_after_any_comparison_input_changes(self):
        proof = self.fixture.verify()
        for field in COMPARISON_FIELDS:
            changed = copy.deepcopy(self.fixture.payload)
            if field in {"schematic_netlist", "pcb_netlist"}:
                changed[field]["projectId"] = "altered-synthetic-project"
            elif field == "physical_components":
                changed[field][0]["unique_id"] = "altered-synthetic-identity"
            elif field == "physical_pads":
                changed[field][0]["net"] = "altered-synthetic-net"
            elif field == "schematic_pins":
                changed[field][0]["no_connected"] = not changed[field][0]["no_connected"]
            else:
                changed[field][0]["device_found"] = True
            with self.subTest(input=field):
                with self.assertRaises(DeviceFileEvidenceError) as raised:
                    compare_native_connectivity(*(changed[name] for name in COMPARISON_FIELDS),
                                                verified_device_files=proof)
                self.assertEqual(raised.exception.code, "device_file_unverified_proof")


class CaptureV1CompatibilityTests(unittest.TestCase):
    # Result digests were independently computed using the connectivity.py
    # bytes from 046f6fa011c4e5ff96b6d1b66a025204286fba75, whose module SHA256 is
    # 600b3725d95b5833a096ad273b32344dfdc0aadc2beb16c2a6b1507f2811c87b.
    # Keep them fixed: introducing an explicit /2 route must not alter /1.
    def _compare(self, *, wrong_net=False):
        payload = json.loads((Path(__file__).resolve().parents[1]
                              / "examples" / "valid-duplicate-pads.json").read_bytes())
        if wrong_net:
            payload["physical_pads"][0]["net"] = "SYNTHETIC-WRONG-NET"
        with tempfile.TemporaryDirectory() as directory:
            workspace = Path(directory).resolve(strict=True)
            local = workspace / "local"
            local.mkdir()
            source = local / "input.json"
            source.write_text(json.dumps(payload), encoding="utf-8")
            raw = source.read_bytes()
            reference = {"path": str(source), "size": len(raw),
                         "sha256": hashlib.sha256(raw).hexdigest()}
            manifest = {"schema_version": CAPTURE_SCHEMA,
                "input_sha256": reference["sha256"], "origin": "synthetic",
                "observed_at": "2026-01-01T00:00:00+00:00", "client_version": "synthetic",
                "target": {"project_uuid": payload["schematic_netlist"]["projectId"]},
                "sources": {name: {**reference, "pointer": "/" + name} for name in COMPARISON_FIELDS}}
            manifest_path = local / "manifest.json"
            manifest_path.write_text(json.dumps(manifest), encoding="utf-8")
            return compare_capture(read_json_artifact(source),
                                   manifest=read_json_artifact(manifest_path), workspace=workspace)

    def test_original_pass_result_hash_is_unchanged_without_file_route(self):
        self.assertEqual(self._compare()["result_sha256"],
                         "100190a8c568328b423a773fb54028f88ac94f6ba185d734dfabb7fdf42c81cc")

    def test_original_net_mismatch_result_hash_is_unchanged_without_file_route(self):
        self.assertEqual(self._compare(wrong_net=True)["result_sha256"],
                         "d491e74c4f05984316166ccc2d4b50f122fb63edfe7367d50c51e5650761195e")
