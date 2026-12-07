"""Independently verify the narrow G0 Device file index evidence route.

The ZIP's device2.json proves exact project-index associations. Its .elibu is
opaque: this module does not replay library geometry, authenticate owners, or
turn the failed Device getter into a successful lookup.
"""
from __future__ import annotations

import base64
from dataclasses import dataclass
import hashlib
import io
import json
import math
from pathlib import Path
import re
import stat
from typing import Any
import zipfile
import zlib


INDEX_SCHEMA = "pcb-agent-device-file-index/1"
ROUTE = "device-file-index/1"
MAX_ARCHIVE_BYTES = 512 * 1024
MAX_ENTRY_BYTES = 2 * 1024 * 1024
MAX_TOTAL_BYTES = 4 * 1024 * 1024
_FIELDS = ("schematic_netlist", "pcb_netlist", "physical_components", "physical_pads",
           "schematic_pins", "library_bindings")
_TOKEN = object()


class DeviceFileEvidenceError(ValueError):
    """Stable, private-identity-free evidence failure."""

    def __init__(self, code: str):
        self.code = code
        super().__init__(code)


def _digest(value: Any) -> str:
    return hashlib.sha256(json.dumps(value, ensure_ascii=False, sort_keys=True,
                                    separators=(",", ":"), allow_nan=False).encode()).hexdigest()


@dataclass(frozen=True, init=False)
class VerifiedDeviceFileBindings:
    """Verifier-produced immutable proof, bound to all six comparison inputs."""

    input_digest: str
    associations: tuple[tuple[str, str, str, str], ...]
    archive_hashes: tuple[str, ...]

    def __init__(self, token, payload, associations, archive_hashes):
        if token is not _TOKEN:
            raise DeviceFileEvidenceError("device_file_unverified_proof")
        object.__setattr__(self, "input_digest", _digest([payload[name] for name in _FIELDS]))
        object.__setattr__(self, "associations", tuple(associations))
        object.__setattr__(self, "archive_hashes", tuple(archive_hashes))

    def matches(self, inputs) -> bool:
        return self.input_digest == _digest(list(inputs))

    def default_footprint(self, device: str, selected: str) -> str | None:
        return next((default for dev, fp, _symbol, default in self.associations
                     if (dev, fp) == (device, selected)), None)

    def summary(self) -> dict:
        return {"device_resolution_route": ROUTE, "device_file_index_resolution": "verified",
                "pair_count": len(self.associations), "archive_sha256": list(self.archive_hashes),
                "owner_identity_status": "unknown", "generic_pin_pad_map_status": "unknown",
                "library_log_resolution": "opaque", "live_execution_authenticated": False}


def _fail(code: str):
    raise DeviceFileEvidenceError(code)


def _strict_json(raw: bytes) -> Any:
    def unique(pairs):
        value = {}
        for key, child in pairs:
            if key in value:
                _fail("device_index_invalid")
            value[key] = child
        return value

    def nonfinite(_):
        _fail("device_index_invalid")

    try:
        value = json.loads(raw.decode("utf-8-sig"), object_pairs_hook=unique, parse_constant=nonfinite)
    except (UnicodeError, ValueError, RecursionError):
        _fail("device_index_invalid")
    stack, nodes = [(value, 0)], 0
    while stack:
        item, depth = stack.pop()
        nodes += 1
        if depth > 64 or nodes > 200_000 or isinstance(item, float) and not math.isfinite(item):
            _fail("device_index_invalid")
        if isinstance(item, dict):
            stack.extend((child, depth + 1) for child in item.values())
        elif isinstance(item, list):
            stack.extend((child, depth + 1) for child in item)
    return value


def read_local_reference(reference: Any, workspace: Path, *, maximum: int) -> bytes:
    """Reject redirects before resolving; hash and parse the same bounded read."""
    if (not isinstance(reference, dict) or set(reference) != {"path", "size", "sha256"}
            or not isinstance(reference.get("path"), str) or not 0 < len(reference["path"]) <= 4096
            or type(reference.get("size")) is not int or not 0 < reference["size"] <= maximum
            or not isinstance(reference.get("sha256"), str)
            or re.fullmatch(r"[0-9a-f]{64}", reference["sha256"]) is None):
        _fail("device_file_reference_changed")
    try:
        workspace = workspace.absolute()
        path = Path(reference["path"])
        path = path if path.is_absolute() else workspace / path
        # Check the lexical chain, including local/ and its ancestors. resolve()
        # alone would hide the very symlink/junction we must reject.
        for node in (path, *path.parents, workspace, *workspace.parents):
            if (node.is_symlink() or getattr(node, "is_junction", lambda: False)()
                    or getattr(node.lstat(), "st_file_attributes", 0) & 0x400):
                _fail("device_file_reference_changed")
        resolved = path.resolve(strict=True)
        if not resolved.is_relative_to((workspace / "local").resolve(strict=True)) or not resolved.is_file():
            _fail("device_file_reference_changed")
        with resolved.open("rb") as stream:
            raw = stream.read(maximum + 1)
    except (OSError, ValueError):
        _fail("device_file_reference_changed")
    if (len(raw) != reference["size"] or len(raw) > maximum
            or hashlib.sha256(raw).hexdigest() != reference["sha256"]):
        _fail("device_file_reference_changed")
    return raw


def _index(raw: bytes) -> dict:
    if not 0 < len(raw) <= MAX_ARCHIVE_BYTES:
        _fail("device_archive_limit_exceeded")
    try:
        with zipfile.ZipFile(io.BytesIO(raw)) as archive:
            entries = archive.infolist()
            if len(entries) != 2:
                _fail("device_archive_layout_unsupported")
            names, total, contents = set(), 0, {}
            for entry in entries:
                name, mode = entry.filename, entry.external_attr >> 16
                if (entry.orig_filename != name or not name or "/" in name or "\\" in name or ":" in name or ".." in name
                        or any(ord(char) < 32 or ord(char) == 127 for char in name)
                        or name.casefold() in names or entry.is_dir()
                        or entry.flag_bits & 1 or stat.S_IFMT(mode) not in (0, stat.S_IFREG)
                        or entry.compress_type not in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED)):
                    _fail("device_archive_layout_unsupported")
                names.add(name.casefold())
                total += entry.file_size
                if not 0 < entry.file_size <= MAX_ENTRY_BYTES or total > MAX_TOTAL_BYTES:
                    _fail("device_archive_limit_exceeded")
                with archive.open(entry) as stream:
                    data = stream.read(MAX_ENTRY_BYTES + 1)
                if len(data) != entry.file_size or len(data) > MAX_ENTRY_BYTES:
                    _fail("device_archive_limit_exceeded")
                contents[name] = data
            if ("device2.json" not in contents
                    or len([name for name in contents if name.endswith(".elibu")]) != 1):
                _fail("device_log_resolution_unsupported")
    except DeviceFileEvidenceError:
        raise
    except (zipfile.BadZipFile, OSError, RuntimeError, NotImplementedError, EOFError, ValueError, zlib.error):
        _fail("device_archive_layout_unsupported")
    value = _strict_json(contents["device2.json"])
    if not isinstance(value, dict) or set(value) != {"devices", "symbols", "footprints", "panelLibs"}:
        _fail("device_index_invalid")
    return value


def _object_id(value):
    if isinstance(value, str):
        return value
    if isinstance(value, dict):
        item = value.get("uuid")
        return item.get("uuid") if isinstance(item, dict) else item
    return None


def _inventory(payload: dict, target: dict) -> tuple[dict, list]:
    live, schematic, pcb = payload["physical_components"], {}, {}
    for name, output in (("schematic_netlist", schematic), ("pcb_netlist", pcb)):
        if payload[name].get("projectId") != target.get("project_uuid"):
            _fail("device_file_action_target_mismatch")
        for component in payload[name]["components"].values():
            props = component.get("props", {})
            convert = props.get("Convert to PCB")
            if convert is False or isinstance(convert, str) and convert.strip().casefold() in {"no", "false", "0"}:
                continue
            reference = props.get("Designator")
            if not isinstance(reference, str) or not reference or reference in output:
                _fail("device_file_component_bindings_mismatch")
            output[reference] = props
    if len(live) != 14 or len(schematic) != 14 or set(schematic) != set(pcb):
        _fail("device_file_component_bindings_mismatch")
    expected, bindings, references, ids, unique_ids = {}, [], set(), set(), set()
    for row in live:
        ref, primitive = row.get("designator"), row.get("primitive_id")
        if ref not in schematic or ref in references or not isinstance(primitive, str) or not primitive or primitive in ids:
            _fail("device_file_component_bindings_mismatch")
        references.add(ref)
        ids.add(primitive)
        source, native = schematic[ref], pcb[ref]
        device, selected, symbol = source.get("Device"), source.get("Footprint"), source.get("Symbol")
        if any(not isinstance(value, str) or not value for value in (device, selected, symbol)):
            _fail("device_index_symbol_mismatch")
        if (native.get("Device") != device or native.get("Footprint") != selected
                or _object_id(row.get("device")) != device or _object_id(row.get("footprint")) != selected
                or not source.get("Unique ID") or source["Unique ID"] != native.get("Unique ID")
                or source["Unique ID"] != row.get("unique_id")):
            _fail("device_file_component_bindings_mismatch")
        if not isinstance(source["Unique ID"], str) or source["Unique ID"] in unique_ids:
            _fail("device_file_component_bindings_mismatch")
        unique_ids.add(source["Unique ID"])
        if any(not isinstance(row.get(field), dict)
               or row[field].get("libraryUuid") != target.get("project_uuid")
               for field in ("device", "footprint")):
            _fail("device_file_component_bindings_mismatch")
        pair = (device, selected)
        if pair in expected and expected[pair] != symbol:
            _fail("device_index_symbol_mismatch")
        expected[pair] = symbol
        bindings.append([primitive, device])
    if len(expected) != 8:
        _fail("device_file_pair_inventory_mismatch")
    # JavaScript relational string comparison sorts UTF-16 code units.
    bindings.sort(key=lambda row: row[0].encode("utf-16-be", errors="surrogatepass"))
    return expected, bindings


def _getter(row: dict, kind: str, expected: str, selector: str):
    attempts = row.get(kind + "_lookup_attempts")
    if row.get(kind + "_found") is not True or not isinstance(attempts, list):
        _fail("device_file_getter_identity_unconfirmed")
    if not any(isinstance(item, dict) and item.get("found") is True
               and item.get("uuid_matches_requested") is True and item.get("returned_uuid") == expected
               and item.get("requested_library_uuid") in {"project", selector} for item in attempts):
        _fail("device_file_getter_identity_unconfirmed")


def verify_device_file_evidence(*, payload: dict, target: dict,
                                library_observation_reference: dict,
                                workspace: Path) -> VerifiedDeviceFileBindings:
    """Recompute exact pairs, original getter facts, actions and raw archives."""
    expected, bindings = _inventory(payload, target)
    binding_hash = hashlib.sha256(json.dumps(bindings, ensure_ascii=False, separators=(",", ":")).encode()).hexdigest()
    observation = _strict_json(read_local_reference(library_observation_reference, workspace,
                                                   maximum=8 * 1024 * 1024))
    if (not isinstance(observation, dict) or observation.get("ok") is not True
            or observation.get("status") not in {"observed", "ok"}
            or observation.get("read_only") is not True
            or observation.get("project_uuid") != target.get("project_uuid")
            or observation.get("pcb_uuid") != target.get("pcb_uuid")):
        _fail("device_file_action_target_mismatch")
    selector = observation.get("project_library_uuid")
    if not isinstance(selector, str) or re.fullmatch(r"[A-Za-z0-9_-]{1,128}", selector) is None:
        _fail("device_file_project_selector_unconfirmed")
    rows = payload["library_bindings"]
    raw_rows = observation.get("resolved_pairs")
    original_rows = [{key: value for key, value in row.items() if key != "device_file_evidence"}
                     for row in rows]
    if (not isinstance(raw_rows, list) or len(rows) != 8 or len(raw_rows) != 8
            or _digest(original_rows) != _digest(raw_rows)):
        _fail("device_file_original_observation_mismatch")
    seen, associations, hashes = set(), [], []
    for row in rows:
        pair = (row.get("device_uuid"), row.get("footprint_uuid"))
        if any(not isinstance(value, str) or not value for value in pair):
            _fail("device_file_pair_inventory_mismatch")
        if pair not in expected or pair in seen:
            _fail("device_file_pair_inventory_mismatch")
        seen.add(pair)
        device, selected = pair
        symbol = expected[pair]
        if row.get("symbol_uuid") != symbol:
            _fail("device_index_symbol_mismatch")
        _getter(row, "symbol", symbol, selector)
        _getter(row, "footprint", selected, selector)
        evidence = row.get("device_file_evidence")
        if (not isinstance(evidence, dict) or set(evidence) != {"schema_version", "action_reference", "archive_reference"}
                or evidence.get("schema_version") != INDEX_SCHEMA):
            _fail("device_file_pair_inventory_mismatch")
        action = _strict_json(read_local_reference(evidence["action_reference"], workspace,
                                                  maximum=2 * 1024 * 1024))
        if not isinstance(action, dict):
            _fail("device_file_action_target_mismatch")
        required = {"ok": True, "status": "device_file_observed", "stage": "complete",
                    "file_read_dispatched": True, "read_only": True, "design_geometry_mutated": False,
                    "device_api_get_not_tested": True, "device_file_identity_parsed": False,
                    "owner_authenticated": False, "device_uuid": device, "requested_file_type": "elibz2",
                    "project_library_uuid": selector}
        required.update({key: target.get(key) for key in ("project_uuid", "pcb_uuid", "schematic_uuid", "board_name")})
        if any(type(action.get(key)) is not type(value) or action.get(key) != value for key, value in required.items()):
            _fail("device_file_action_target_mismatch")
        if (type(action.get("component_count")) is not int or action["component_count"] != 14
                or type(action.get("matching_component_count")) is not int
                or action["matching_component_count"] != sum(item[1] == device for item in bindings)
                or action.get("component_device_bindings_sha256") != binding_hash):
            _fail("device_file_component_bindings_mismatch")
        archive_raw = read_local_reference(evidence["archive_reference"], workspace, maximum=MAX_ARCHIVE_BYTES)
        file = action.get("device_file")
        if (not isinstance(file, dict) or file.get("file_type") != "elibz2"
                or not isinstance(file.get("bytes_base64"), str)
                or len(file["bytes_base64"]) > ((MAX_ARCHIVE_BYTES + 2) // 3) * 4):
            _fail("device_file_reference_changed")
        try:
            decoded = base64.b64decode(file["bytes_base64"], validate=True)
        except (ValueError, base64.binascii.Error):
            _fail("device_file_reference_changed")
        digest = hashlib.sha256(archive_raw).hexdigest()
        if (decoded != archive_raw or type(file.get("bytes")) is not int or file["bytes"] != len(archive_raw)
                or file.get("sha256") != digest):
            _fail("device_file_reference_changed")
        index = _index(archive_raw)
        devices = index.get("devices")
        if not isinstance(devices, dict) or set(devices) != {device} or not isinstance(devices[device], dict):
            _fail("device_index_identity_mismatch")
        record = devices[device]
        if record.get("uuid") != device:
            _fail("device_index_identity_mismatch")
        if record.get("path") != target["project_uuid"]:
            _fail("device_index_project_mismatch")
        attributes = record.get("attributes")
        if not isinstance(attributes, dict) or attributes.get("Symbol") != symbol:
            _fail("device_index_symbol_mismatch")
        default = attributes.get("Footprint")
        if not isinstance(default, str) or not default:
            _fail("device_index_default_footprint_invalid")
        for field, identity, kind in (("symbols", symbol, 2), ("footprints", default, 4)):
            mapping = index.get(field)
            if (not isinstance(mapping, dict) or set(mapping) != {identity} or not isinstance(mapping[identity], dict)
                    or mapping[identity].get("uuid") != identity
                    or mapping[identity].get("path") != target["project_uuid"]
                    or type(mapping[identity].get("docType")) is not int or mapping[identity]["docType"] != kind):
                _fail("device_index_default_footprint_invalid")
        if index.get("panelLibs") != {}:
            _fail("device_index_invalid")
        associations.append((device, selected, symbol, default))
        hashes.append(digest)
    if seen != set(expected):
        _fail("device_file_pair_inventory_mismatch")
    return VerifiedDeviceFileBindings(_TOKEN, payload, associations, hashes)
