"""Hash-bound, offline G0 captures and local audit receipts.

A verified byte chain proves which files were compared. It does not authenticate
an EDA execution, and a caller's origin label cannot turn a replay into a live
save/reopen acceptance. This module never invokes the editor.
"""
from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timezone
import hashlib
import json
import math
from pathlib import Path
import re
from typing import Any

from pcb_agent.adapters.lceda.connectivity import compare_native_connectivity
from pcb_agent.adapters.lceda.device_file_evidence import (
    DeviceFileEvidenceError, verify_device_file_evidence,
)


COMPARISON_FIELDS = (
    "schematic_netlist", "pcb_netlist", "physical_components", "physical_pads",
    "schematic_pins", "library_bindings",
)
CAPTURE_SCHEMA = "pcb-agent-g0-capture/1"
CAPTURE_FILE_SCHEMA = "pcb-agent-g0-capture/2"
COMPARISON_SCHEMA = "pcb-agent-g0-comparison/1"
MAX_INPUT_BYTES = 8 * 1024 * 1024
SHA256 = re.compile(r"[0-9a-f]{64}")


class CaptureError(ValueError):
    """A stable category which never contains private source data."""

    def __init__(self, code: str):
        self.code = code
        super().__init__(code)


@dataclass(frozen=True)
class JsonArtifact:
    value: Any
    sha256: str
    size: int


def canonical_sha256(value: Any) -> str:
    encoded = json.dumps(value, ensure_ascii=False, sort_keys=True,
                         separators=(",", ":"), allow_nan=False).encode("utf-8")
    return hashlib.sha256(encoded).hexdigest()


def _unique_object(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise CaptureError("capture_duplicate_json_key")
        result[key] = value
    return result


def _reject_constant(_value):
    raise CaptureError("capture_nonfinite_json_number")


def read_json_artifact(path: Path, *, max_bytes: int = MAX_INPUT_BYTES) -> JsonArtifact:
    """Parse and hash exactly one bounded read; never hash a later reread."""
    try:
        with path.open("rb") as stream:
            raw = stream.read(max_bytes + 1)
    except OSError:
        raise CaptureError("capture_artifact_unreadable") from None
    if not 0 < len(raw) <= max_bytes:
        raise CaptureError("capture_artifact_size_invalid")
    try:
        value = json.loads(raw.decode("utf-8-sig"), object_pairs_hook=_unique_object,
                           parse_constant=_reject_constant)
    except (UnicodeError, ValueError, RecursionError) as exc:
        if isinstance(exc, CaptureError):
            raise
        raise CaptureError("capture_artifact_invalid_json") from None
    stack, nodes = [(value, 0)], 0
    while stack:
        item, depth = stack.pop()
        nodes += 1
        if depth > 64 or nodes > 200_000:
            raise CaptureError("capture_json_structure_limit_exceeded")
        if isinstance(item, float) and not math.isfinite(item):
            raise CaptureError("capture_nonfinite_json_number")
        if isinstance(item, dict):
            stack.extend((child, depth + 1) for child in item.values())
        elif isinstance(item, list):
            stack.extend((child, depth + 1) for child in item)
    return JsonArtifact(value=value, sha256=hashlib.sha256(raw).hexdigest(), size=len(raw))


def _component_identity_gate(payload: dict, *, require_unique_ids: bool = False) -> dict:
    """Reject ambiguous native/live identity before the legacy ref-based compare.

    Old synthetic examples have no Unique ID fields at all. They remain usable
    as declaration examples, with an explicitly unverified identity result.
    Partial IDs and all non-synthetic manifests must satisfy the full gate.
    """
    if payload["schematic_netlist"]["projectId"] != payload["pcb_netlist"]["projectId"]:
        raise CaptureError("comparison_input_project_identity_mismatch")
    native_by_ref, all_unique_ids = {}, []
    for name in COMPARISON_FIELDS[:2]:
        references, seen_ids = {}, set()
        for component in payload[name]["components"].values():
            props = component.get("props")
            if not isinstance(props, dict):
                raise CaptureError("comparison_input_native_properties_invalid")
            reference, unique_id = props.get("Designator"), props.get("Unique ID")
            if not isinstance(reference, str) or not reference:
                raise CaptureError("comparison_input_native_designator_missing")
            if reference in references:
                raise CaptureError("comparison_input_duplicate_native_designator")
            if unique_id is not None and (not isinstance(unique_id, str) or not unique_id):
                raise CaptureError("comparison_input_native_unique_id_invalid")
            if unique_id is not None and unique_id in seen_ids:
                raise CaptureError("comparison_input_duplicate_native_unique_id")
            references[reference] = (unique_id, props)
            if unique_id is not None:
                seen_ids.add(unique_id)
            all_unique_ids.append(unique_id)
        native_by_ref[name] = references

    live_by_ref, live_by_primitive, live_ids = {}, {}, set()
    for row in payload["physical_components"]:
        reference, unique_id = row.get("designator"), row.get("unique_id")
        if not isinstance(reference, str) or not reference:
            raise CaptureError("comparison_input_live_designator_missing")
        if reference in live_by_ref:
            raise CaptureError("comparison_input_duplicate_live_designator")
        if unique_id is not None and (not isinstance(unique_id, str) or not unique_id):
            raise CaptureError("comparison_input_live_unique_id_invalid")
        if unique_id is not None and unique_id in live_ids:
            raise CaptureError("comparison_input_duplicate_live_unique_id")
        live_by_ref[reference] = unique_id
        live_by_primitive[row["primitive_id"]] = row
        if unique_id is not None:
            live_ids.add(unique_id)
        all_unique_ids.append(unique_id)

    complete = bool(all_unique_ids) and all(value is not None for value in all_unique_ids)
    if (require_unique_ids or any(value is not None for value in all_unique_ids)) and not complete:
        raise CaptureError("comparison_input_component_unique_id_missing")

    schematic = native_by_ref["schematic_netlist"]
    pcb = native_by_ref["pcb_netlist"]
    expected = {}
    for reference, identity in schematic.items():
        conversion = identity[1].get("Convert to PCB")
        excluded = conversion is False or (isinstance(conversion, str)
                                           and conversion.strip().casefold() in {"no", "false", "0"})
        if not excluded:
            expected[reference] = identity[0]
    if set(expected) != set(pcb) or set(expected) != set(live_by_ref):
        raise CaptureError("comparison_input_component_identity_inventory_mismatch")
    for reference, unique_id in expected.items():
        if unique_id != pcb[reference][0] or unique_id != live_by_ref[reference]:
            raise CaptureError("comparison_input_component_unique_id_mismatch")

    for row in payload["physical_pads"]:
        parent = row.get("component_id")
        owner = live_by_primitive.get(parent)
        if parent is None:
            if row.get("designator") is not None or row.get("unique_id") is not None:
                raise CaptureError("comparison_input_unbound_pad_component_identity")
            continue
        if owner is None or row.get("parent_component_id") not in (None, parent):
            raise CaptureError("comparison_input_pad_component_identity_mismatch")
        if ((row.get("designator") is not None and row["designator"] != owner["designator"])
                or (row.get("unique_id") is not None and row["unique_id"] != owner.get("unique_id"))):
            raise CaptureError("comparison_input_pad_component_identity_mismatch")

    for row in payload["schematic_pins"]:
        reference, unique_id = row.get("designator"), row.get("unique_id")
        # Native page captures include power symbols and explicit NC graphics.
        # They have neither board designator nor Unique ID; retain those rows.
        if reference is None and unique_id is None:
            continue
        if reference not in schematic:
            raise CaptureError("comparison_input_schematic_pin_component_unknown")
        expected_id = schematic[reference][0]
        if unique_id != expected_id:
            raise CaptureError("comparison_input_schematic_pin_unique_id_mismatch")

    return {"project_ids_equal": True, "component_inventory_equal": True,
            "unique_ids_complete": complete, "identity_verified": complete,
            "scope": "native SCH/PCB and live component identity; page tokens retained separately"}


def validate_comparison_input(payload: Any) -> dict:
    if (not isinstance(payload, dict) or any(name not in payload for name in COMPARISON_FIELDS)
            or any(not isinstance(payload[name], dict) for name in COMPARISON_FIELDS[:2])
            or any(not isinstance(payload[name], list) for name in COMPARISON_FIELDS[2:])):
        raise CaptureError("comparison_input_shape_invalid")
    limits = {"physical_components": 4096, "physical_pads": 65536,
              "schematic_pins": 65536, "library_bindings": 32768}
    for name, maximum in limits.items():
        if len(payload[name]) > maximum or any(not isinstance(row, dict) for row in payload[name]):
            raise CaptureError("comparison_input_inventory_invalid")
    for name in COMPARISON_FIELDS[:2]:
        netlist = payload[name]
        components = netlist.get("components")
        if (not isinstance(components, dict) or len(components) > 4096
                or any(not isinstance(row, dict) for row in components.values())):
            raise CaptureError("comparison_input_component_map_invalid")
        if not isinstance(netlist.get("projectId"), str) or not netlist["projectId"]:
            raise CaptureError("comparison_input_project_identity_missing")
        for component in components.values():
            pins = component.get("pinInfoMap")
            rows = pins.values() if isinstance(pins, dict) else pins if isinstance(pins, list) else None
            if rows is None or any(not isinstance(row, dict) for row in rows):
                raise CaptureError("comparison_input_native_pins_invalid")
            rows = pins.values() if isinstance(pins, dict) else pins
            if any(row.get("net") is not None and not isinstance(row["net"], str) for row in rows):
                raise CaptureError("comparison_input_native_net_invalid")
    # These fields become dictionary keys inside the migrated comparator. Reject
    # containers before they could escape as TypeError or collapse identities.
    for name in ("physical_components", "physical_pads"):
        identities = set()
        for row in payload[name]:
            identity = row.get("primitive_id")
            if not isinstance(identity, str) or not identity:
                raise CaptureError("comparison_input_physical_identity_missing")
            if identity in identities:
                raise CaptureError("comparison_input_duplicate_physical_identity")
            identities.add(identity)
    for row in payload["physical_pads"]:
        if any(row.get(name) is not None and not isinstance(row[name], str)
               for name in ("component_id", "parent_component_id", "designator", "pad_number", "primitive_id")):
            raise CaptureError("comparison_input_pad_identity_invalid")
        if row.get("net") is not None and not isinstance(row["net"], str):
            raise CaptureError("comparison_input_pad_net_invalid")
    seen_bindings = {}
    for row in payload["library_bindings"]:
        if any(row.get(name) is not None and not isinstance(row[name], str)
               for name in ("device_uuid", "footprint_uuid")):
            raise CaptureError("comparison_input_binding_identity_invalid")
        pair = (row.get("device_uuid"), row.get("footprint_uuid"))
        digest = canonical_sha256(row)
        if pair in seen_bindings and seen_bindings[pair] != digest:
            raise CaptureError("comparison_input_conflicting_library_bindings")
        seen_bindings[pair] = digest
    seen_nc = {}
    for row in payload["schematic_pins"]:
        reference, number = row.get("designator"), row.get("number")
        if ((reference is not None and not isinstance(reference, str))
                or not isinstance(number, str)):
            raise CaptureError("comparison_input_schematic_pin_identity_invalid")
        marker = row.get("no_connected")
        if marker is not None and type(marker) is not bool:
            raise CaptureError("comparison_input_nc_marker_invalid")
        if reference is None:
            continue
        pair = (reference, number)
        if pair in seen_nc and seen_nc[pair] is not marker:
            raise CaptureError("comparison_input_conflicting_nc_markers")
        seen_nc[pair] = marker
    _component_identity_gate(payload)
    return payload


def _hash(value: Any) -> str:
    if not isinstance(value, str) or SHA256.fullmatch(value) is None:
        raise CaptureError("capture_sha256_invalid")
    return value


def read_replay_reference(path: Path) -> JsonArtifact:
    reference = read_json_artifact(path, max_bytes=2 * 1024 * 1024)
    if not isinstance(reference.value, dict):
        raise CaptureError("reference_receipt_shape_invalid")
    for name in ("input_sha256", "expected_result_sha256"):
        _hash(reference.value.get(name))
    return reference


def _select_pointer(value: Any, pointer: str) -> Any:
    """Select a fixed JSON value using RFC 6901, without code evaluation."""
    if not isinstance(pointer, str) or len(pointer) > 4096 or (pointer and not pointer.startswith("/")):
        raise CaptureError("capture_source_pointer_invalid")
    if not pointer:
        return value
    for part in pointer[1:].split("/"):
        if re.search(r"~(?![01])", part):
            raise CaptureError("capture_source_pointer_invalid")
        key = part.replace("~1", "/").replace("~0", "~")
        if isinstance(value, dict) and key in value:
            value = value[key]
        elif isinstance(value, list) and re.fullmatch(r"0|[1-9][0-9]*", key):
            index = int(key)
            if index >= len(value):
                raise CaptureError("capture_source_pointer_missing")
            value = value[index]
        else:
            raise CaptureError("capture_source_pointer_missing")
    return value


def verify_capture_manifest(
    manifest: JsonArtifact,
    input_artifact: JsonArtifact,
    *,
    workspace: Path,
    source_roots: tuple[Path, ...] = (),
) -> dict:
    """Recompute every source's bytes/hash and extracted normalized input.

    Relative source paths are relative to the invoking workspace. Default reads
    remain under its local/; additional roots must be explicitly supplied by the
    caller for an authorized read-only migration source.
    """
    validate_comparison_input(input_artifact.value)
    value = manifest.value
    if not isinstance(value, dict) or value.get("schema_version") not in {CAPTURE_SCHEMA, CAPTURE_FILE_SCHEMA}:
        raise CaptureError("capture_manifest_schema_invalid")
    if _hash(value.get("input_sha256")) != input_artifact.sha256:
        raise CaptureError("capture_manifest_input_mismatch")
    origin = value.get("origin")
    if not isinstance(origin, str) or origin not in {"synthetic", "offline_replay", "live_capture"}:
        raise CaptureError("capture_manifest_origin_invalid")
    version = value.get("client_version")
    if not isinstance(version, str) or not 0 < len(version) <= 128 or any(ord(c) < 32 for c in version):
        raise CaptureError("capture_manifest_version_invalid")
    observed_at = value.get("observed_at")
    try:
        stamp = datetime.fromisoformat(observed_at) if isinstance(observed_at, str) else None
    except ValueError:
        stamp = None
    if stamp is None or stamp.tzinfo is None or stamp.utcoffset() is None:
        raise CaptureError("capture_manifest_timestamp_invalid")
    target = value.get("target")
    if (not isinstance(target, dict) or not target or len(target) > 32
            or any(not isinstance(item, str) or not 0 < len(item) <= 4096 for item in target.values())):
        raise CaptureError("capture_manifest_target_invalid")
    if not target.get("project_uuid"):
        raise CaptureError("capture_manifest_project_identity_missing")
    if target["project_uuid"] != input_artifact.value["schematic_netlist"]["projectId"]:
        raise CaptureError("capture_manifest_project_identity_mismatch")
    identities = _component_identity_gate(input_artifact.value, require_unique_ids=origin != "synthetic")
    sources = value.get("sources")
    if not isinstance(sources, dict) or set(sources) != set(COMPARISON_FIELDS):
        raise CaptureError("capture_manifest_sources_invalid")
    workspace = workspace.resolve(strict=True)
    default_root = workspace / "local"
    if default_root.resolve() != default_root:
        raise CaptureError("capture_default_source_root_redirected")
    try:
        roots = (default_root, *(Path(root).resolve(strict=True) for root in source_roots))
    except (OSError, ValueError):
        raise CaptureError("capture_authorized_source_root_invalid") from None
    checked, cache = {}, {}
    for name in COMPARISON_FIELDS:
        source = sources[name]
        if not isinstance(source, dict):
            raise CaptureError("capture_source_reference_invalid")
        expected_sha = _hash(source.get("sha256"))
        size = source.get("size")
        if type(size) is not int or not 0 < size <= MAX_INPUT_BYTES:
            raise CaptureError("capture_source_size_invalid")
        path_text = source.get("path")
        if not isinstance(path_text, str) or not path_text or len(path_text) > 4096:
            raise CaptureError("capture_source_path_invalid")
        try:
            path = Path(path_text)
            path = (workspace / path).resolve(strict=True) if not path.is_absolute() else path.resolve(strict=True)
        except (OSError, ValueError):
            raise CaptureError("capture_source_path_invalid") from None
        if not any(path.is_relative_to(root) for root in roots):
            raise CaptureError("capture_source_outside_authorized_roots")
        if path not in cache:
            cache[path] = read_json_artifact(path)
        artifact = cache[path]
        if artifact.sha256 != expected_sha or artifact.size != size:
            raise CaptureError("capture_source_digest_mismatch")
        pointer = source.get("pointer", "")
        selected = _select_pointer(artifact.value, pointer)
        if canonical_sha256(selected) != canonical_sha256(input_artifact.value[name]):
            raise CaptureError("capture_source_normalized_value_mismatch")
        checked[name] = {"sha256": artifact.sha256, "size": artifact.size, "pointer": pointer}
    return {"manifest_sha256": manifest.sha256, "manifest_size": manifest.size,
            "origin_claim": origin, "client_version_claim": version,
            "observed_at_claim": observed_at, "target_canonical_sha256": canonical_sha256(target),
            "sources": checked, "artifact_chain_verified": True, "identity_checks": identities,
            "live_execution_authenticated": False}


def compare_capture(
    input_artifact: JsonArtifact,
    *,
    reference: JsonArtifact | None = None,
    manifest: JsonArtifact | None = None,
    workspace: Path | None = None,
    source_roots: tuple[Path, ...] = (),
) -> dict:
    payload = validate_comparison_input(input_artifact.value)
    identities = _component_identity_gate(payload)
    source_chain = None
    if manifest is not None:
        source_chain = verify_capture_manifest(manifest, input_artifact,
                                               workspace=workspace or Path.cwd(), source_roots=source_roots)
    file_mode = manifest is not None and manifest.value.get("schema_version") == CAPTURE_FILE_SCHEMA
    has_files = any("device_file_evidence" in row for row in payload["library_bindings"])
    if has_files and not file_mode:
        raise CaptureError("device_file_capture_schema_required")
    proof = None
    if file_mode:
        try:
            proof = verify_device_file_evidence(payload=payload, target=manifest.value["target"],
                library_observation_reference=manifest.value.get("library_observation_reference"),
                workspace=workspace or Path.cwd())
        except DeviceFileEvidenceError as exc:
            raise CaptureError(exc.code) from None
        source_chain["device_file_evidence"] = proof.summary()
    result = compare_native_connectivity(*(payload[name] for name in COMPARISON_FIELDS),
                                         verified_device_files=proof)
    result_hash = canonical_sha256(result)
    reference_match = None
    if reference is not None:
        if not isinstance(reference.value, dict):
            raise CaptureError("reference_receipt_shape_invalid")
        reference_match = (_hash(reference.value.get("input_sha256")) == input_artifact.sha256
                           and _hash(reference.value.get("expected_result_sha256")) == result_hash)
        if not reference_match:
            raise CaptureError("reference_replay_mismatch")
    return {"schema_version": COMPARISON_SCHEMA, "input_sha256": input_artifact.sha256,
            "input_size": input_artifact.size, "result_sha256": result_hash,
            "status": result["status"], "counts": result["counts"], "comparison": result,
            "identity_checks": identities,
            "source_chain": source_chain,
            "reference_receipt_sha256": reference.sha256 if reference else None,
            "expected_replay_matched": reference_match,
            "verification_scope": "offline native declaration comparison of the exact captured bytes",
            "fresh_eda_execution_verified": False, "native_save_verified": False,
            "independent_reopen_verified": False, "design_writes": 0}


def cli_audit_receipt(*, operation: str, query: dict, executable: str,
                      started_at: str, response: dict | None, reason_code: str | None = None,
                      exit_code: int | None = None) -> dict:
    """Record a parsed CLI envelope without claiming raw stdout preservation."""
    return {"schema_version": "pcb-agent-readonly-cli-audit/1", "operation": operation,
            "query": query, "executable": executable, "started_at": started_at,
            "finished_at": datetime.now(timezone.utc).isoformat(), "exit_code": exit_code,
            "reason_code": reason_code, "envelope": response,
            "envelope_canonical_sha256": canonical_sha256(response) if response is not None else None,
            "raw_transport_bytes_preserved": False, "design_writes": 0}
