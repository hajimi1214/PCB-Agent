"""Reproducible read-only capture and comparison for the fixed G0 target."""
from __future__ import annotations

from datetime import datetime, timezone
import base64
import copy
import hashlib
import json
import os
from pathlib import Path
import re
from typing import Any

from pcb_agent.adapters.lceda.g0_capture import (
    CAPTURE_SCHEMA,
    CAPTURE_FILE_SCHEMA,
    COMPARISON_FIELDS,
    CaptureError,
    compare_capture,
    read_json_artifact,
)
from pcb_agent.adapters.lceda.device_file_evidence import (
    DeviceFileEvidenceError, INDEX_SCHEMA, MAX_ARCHIVE_BYTES,
    VerifiedDeviceFileBindings, verify_device_file_evidence,
)


_TARGET_FIELDS = {"project_uuid", "board_name", "pcb_uuid", "schematic_uuid", "page_uuid"}
_UUID = re.compile(r"[0-9a-fA-F]{8,64}")
_PREFIX = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,64}")
_EXPECTED = {"components": 14, "pins": 84, "pads": 96, "nets": 19, "no_connects": 8}


class G0RunnerError(ValueError):
    """Safe stable failure category for the read-only G0 runner."""

    def __init__(self, code: str):
        self.code = code
        super().__init__(code)


def _write_once(path: Path, data: bytes) -> dict[str, Any]:
    """Write evidence beneath the runtime's private local directory once."""
    _reject_linked(path)
    try:
        with path.open("xb") as stream:
            stream.write(data)
            stream.flush()
            os.fsync(stream.fileno())
    except FileExistsError:
        raise G0RunnerError("g0_evidence_already_exists") from None
    except OSError:
        raise G0RunnerError("g0_evidence_write_failed") from None
    return {"path": str(path), "size": len(data), "sha256": hashlib.sha256(data).hexdigest()}


def _reject_linked(path: Path) -> None:
    for node in (path, *path.parents):
        if node.is_symlink() or getattr(node, "is_junction", lambda: False)():
            raise G0RunnerError("g0_evidence_path_linked")
        try:
            if getattr(node.lstat(), "st_file_attributes", 0) & 0x400:
                raise G0RunnerError("g0_evidence_path_linked")
        except FileNotFoundError:
            pass


def _json_bytes(value: Any) -> bytes:
    try:
        return (json.dumps(value, ensure_ascii=False, allow_nan=False,
                           sort_keys=True, indent=2) + "\n").encode("utf-8")
    except (TypeError, ValueError, OverflowError):
        raise G0RunnerError("g0_action_json_invalid") from None


def _capture_name(prefix: str, name: str) -> str:
    if not isinstance(prefix, str) or not _PREFIX.fullmatch(prefix):
        raise G0RunnerError("g0_evidence_prefix_invalid")
    return f"{prefix}-{name}"


def _persist_action(runtime: Any, prefix: str, name: str, value: dict) -> dict:
    try:
        return runtime.persist(_capture_name(prefix, name) + ".action.json", value)
    except Exception as exc:
        code = getattr(exc, "code", None)
        raise G0RunnerError(code if isinstance(code, str) else "g0_action_evidence_write_failed") from None


def _invoke(runtime: Any, prefix: str, name: str, session: str, arguments: dict,
            evidence_name: str) -> tuple[dict, dict]:
    try:
        value = runtime.invoke(name, session, arguments)
    except Exception as exc:
        code = getattr(exc, "code", None)
        raise G0RunnerError(code if isinstance(code, str) else "g0_fixed_action_failed") from None
    statuses = {"device_file_observed"} if name == "inspect_device_file" else {"observed", "ok"}
    if not isinstance(value, dict) or value.get("ok") is not True or value.get("status") not in statuses:
        raise G0RunnerError("g0_fixed_action_business_result_unconfirmed")
    ref = _persist_action(runtime, prefix, evidence_name, value)
    return value, ref


def _target(value: Any) -> dict[str, str]:
    if (not isinstance(value, dict) or set(value) != _TARGET_FIELDS
            or any(not isinstance(value.get(key), str) or not value[key] for key in _TARGET_FIELDS)
            or any(not _UUID.fullmatch(value[key]) for key in _TARGET_FIELDS - {"board_name"})
            or len(value["board_name"]) > 256):
        raise G0RunnerError("g0_target_identity_invalid")
    return dict(value)


def _native_json(value: dict, *, expected_kind: str, target: dict[str, str], expected_document: str,
                 runtime: Any, prefix: str, evidence_name: str) -> tuple[dict, dict]:
    record = value.get("native_netlist")
    if (value.get("kind") != expected_kind or value.get("project_uuid") != target["project_uuid"]
            or value.get("document_uuid") != expected_document or not isinstance(record, dict)):
        raise G0RunnerError("g0_native_netlist_identity_mismatch")
    encoded, expected_hash, expected_size = record.get("bytes_base64"), record.get("sha256"), record.get("bytes")
    if (not isinstance(encoded, str) or not isinstance(expected_hash, str)
            or not re.fullmatch(r"[0-9a-f]{64}", expected_hash)
            or type(expected_size) is not int or not 0 < expected_size <= 4 * 1024 * 1024):
        raise G0RunnerError("g0_native_netlist_declaration_invalid")
    try:
        raw = base64.b64decode(encoded, validate=True)
    except (ValueError, base64.binascii.Error):
        raise G0RunnerError("g0_native_netlist_base64_invalid") from None
    if len(raw) != expected_size or hashlib.sha256(raw).hexdigest() != expected_hash:
        raise G0RunnerError("g0_native_netlist_hash_mismatch")
    artifact = runtime.directory / (_capture_name(prefix, evidence_name) + ".json")
    artifact_ref = _write_once(artifact, raw)
    try:
        parsed = read_json_artifact(artifact)
    except CaptureError as exc:
        raise G0RunnerError(exc.code) from None
    return parsed.value, artifact_ref


def _nonempty_nets(netlist: dict) -> set[str]:
    nets = set()
    for component in netlist["components"].values():
        pins = component["pinInfoMap"]
        rows = pins.values() if isinstance(pins, dict) else pins
        for row in rows:
            net = row.get("net")
            if isinstance(net, str) and net:
                nets.add(net)
    return nets


def _object_uuid(value: Any) -> str | None:
    if not isinstance(value, dict):
        return value if isinstance(value, str) else None
    value = value.get("uuid")
    if isinstance(value, dict):
        value = value.get("uuid")
    return value if isinstance(value, str) and value else None


def _exact_library_pairs(target: dict[str, str], pcb_model: dict, sch_pins: dict,
                         sch_native: dict, pcb_native: dict) -> tuple[list[dict], list[dict]]:
    if (pcb_model.get("project_uuid") != target["project_uuid"]
            or pcb_model.get("pcb_uuid") != target["pcb_uuid"]
            or pcb_model.get("schematic_uuid") != target["schematic_uuid"]):
        raise G0RunnerError("g0_pcb_model_identity_mismatch")
    pcb_components = pcb_model.get("snapshot", {}).get("components")
    source_bindings = sch_pins.get("component_bindings")
    if not isinstance(pcb_components, list) or not isinstance(source_bindings, list):
        raise G0RunnerError("g0_component_bindings_shape_invalid")
    by_ref = {}
    for component in pcb_components:
        ref = component.get("designator")
        if not isinstance(ref, str) or not ref or ref in by_ref:
            raise G0RunnerError("g0_duplicate_live_designator")
        by_ref[ref] = component
    source_by_ref = {}
    for binding in source_bindings:
        ref = binding.get("designator")
        if not isinstance(ref, str) or not ref or ref not in by_ref:
            continue  # page-local power/NC tokens do not own PCB components
        if ref in source_by_ref:
            raise G0RunnerError("g0_duplicate_schematic_designator")
        source_by_ref[ref] = binding
    if set(by_ref) != set(source_by_ref):
        raise G0RunnerError("g0_live_source_component_inventory_mismatch")

    native_by_designator = {"schematic": {}, "pcb": {}}
    for label, netlist in (("schematic", sch_native), ("pcb", pcb_native)):
        for component in netlist.get("components", {}).values():
            ref = component.get("props", {}).get("Designator")
            if not isinstance(ref, str) or not ref:
                continue
            if ref in native_by_designator[label]:
                raise G0RunnerError("g0_duplicate_native_designator")
            native_by_designator[label][ref] = component

    pairs, provenance, pair_keys = [], [], {}
    for ref in sorted(by_ref):
        live, source = by_ref[ref], source_by_ref[ref]
        device_uuid = _object_uuid(live.get("device"))
        footprint_uuid = _object_uuid(live.get("footprint"))
        if (not device_uuid or not footprint_uuid or device_uuid != source.get("device_uuid")
                or footprint_uuid != source.get("footprint_uuid")):
            raise G0RunnerError("g0_source_live_library_item_uuid_mismatch")
        native_schematic = native_by_designator["schematic"].get(ref)
        native_pcb = native_by_designator["pcb"].get(ref)
        if (not native_schematic or not native_pcb or
                _object_uuid(native_schematic.get("props", {}).get("Device")) != device_uuid or
                _object_uuid(native_pcb.get("props", {}).get("Device")) != device_uuid or
                _object_uuid(native_schematic.get("props", {}).get("Footprint")) != footprint_uuid or
                _object_uuid(native_pcb.get("props", {}).get("Footprint")) != footprint_uuid):
            raise G0RunnerError("g0_native_live_library_item_uuid_mismatch")
        device_namespace = live.get("device", {}).get("libraryUuid") if isinstance(live.get("device"), dict) else None
        footprint_namespace = live.get("footprint", {}).get("libraryUuid") if isinstance(live.get("footprint"), dict) else None
        if device_namespace != target["project_uuid"] or footprint_namespace != target["project_uuid"]:
            raise G0RunnerError("g0_project_instance_namespace_unconfirmed")
        symbol_uuid = source.get("symbol_uuid")
        pair = {"device_uuid": device_uuid, "footprint_uuid": footprint_uuid,
                "device_library_uuid": "project", "footprint_library_uuid": "project"}
        if symbol_uuid:
            pair.update(symbol_uuid=symbol_uuid, symbol_library_uuid="project")
        key = (device_uuid, footprint_uuid)
        if key in pair_keys and pair_keys[key] != symbol_uuid:
            raise G0RunnerError("g0_conflicting_symbol_for_library_pair")
        if key not in pair_keys:
            pair_keys[key] = symbol_uuid
            pairs.append(pair)
        provenance.append({"designator": ref, "unique_id": source.get("unique_id"),
            "device_uuid": device_uuid, "footprint_uuid": footprint_uuid, "symbol_uuid": symbol_uuid,
            "source_device_library_uuid": source.get("device_library_uuid"),
            "source_symbol_library_uuid": source.get("symbol_library_uuid"),
            "source_footprint_library_uuid": source.get("footprint_library_uuid"),
            "source_property_library_ids": source.get("property_library_ids"),
            "pcb_device_instance_namespace": device_namespace,
            "pcb_footprint_instance_namespace": footprint_namespace,
            "lookup_selector": "project", "returned_actual_device_owner": None,
            "returned_actual_symbol_owner": None, "returned_actual_footprint_owner": None,
            "owner_authentication": "unknown"})
    return pairs, provenance


def _binding_provenance(base: list[dict], resolved: dict,
                        verified_device_files: VerifiedDeviceFileBindings | None = None,
                        *, allow_unresolved: bool = False) -> list[dict]:
    if verified_device_files is not None and type(verified_device_files) is not VerifiedDeviceFileBindings:
        raise G0RunnerError("device_file_unverified_proof")
    rows = resolved.get("resolved_pairs")
    if not isinstance(rows, list):
        raise G0RunnerError("g0_library_resolution_result_invalid")
    expected_pairs = {(row["device_uuid"], row["footprint_uuid"]) for row in base}
    by_pair = {}
    for row in rows:
        if (not isinstance(row, dict)
                or not isinstance(row.get("device_uuid"), str)
                or not isinstance(row.get("footprint_uuid"), str)):
            raise G0RunnerError("g0_library_resolution_result_invalid")
        key = (row["device_uuid"], row["footprint_uuid"])
        if key in by_pair:
            raise G0RunnerError("g0_duplicate_resolved_library_pair")
        by_pair[key] = row
    if set(by_pair) != expected_pairs:
        raise G0RunnerError("g0_resolved_library_pair_inventory_mismatch")
    result = []
    for row in base:
        resolved_row = by_pair.get((row["device_uuid"], row["footprint_uuid"]))
        if not resolved_row:
            raise G0RunnerError("g0_exact_library_item_not_resolved")
        file_default = (verified_device_files.default_footprint(row["device_uuid"], row["footprint_uuid"])
                        if verified_device_files else None)
        device_unresolved = resolved_row.get("device_found") is not True and not file_default
        footprint_unresolved = resolved_row.get("footprint_found") is not True
        symbol_unresolved = bool(row["symbol_uuid"] and resolved_row.get("symbol_found") is not True)
        if row["symbol_uuid"] and resolved_row.get("symbol_uuid") != row["symbol_uuid"]:
            raise G0RunnerError("g0_resolved_symbol_uuid_mismatch")
        unresolved_getters = []
        if device_unresolved:
            if not (allow_unresolved and "device_found" in resolved_row
                    and (resolved_row["device_found"] is False or resolved_row["device_found"] is None)):
                raise G0RunnerError("g0_exact_library_item_not_resolved")
            unresolved_getters.append("device")
        if footprint_unresolved:
            if not (allow_unresolved and "footprint_found" in resolved_row
                    and (resolved_row["footprint_found"] is False or resolved_row["footprint_found"] is None)):
                raise G0RunnerError("g0_exact_library_item_not_resolved")
            unresolved_getters.append("footprint")
        if symbol_unresolved:
            if not (allow_unresolved and "symbol_found" in resolved_row
                    and (resolved_row["symbol_found"] is False or resolved_row["symbol_found"] is None)):
                raise G0RunnerError("g0_exact_symbol_item_not_resolved")
            unresolved_getters.append("symbol")
        result.append({**row,
            "returned_actual_device_owner": resolved_row.get("device_library_uuid"),
            "returned_actual_symbol_owner": resolved_row.get("symbol_library_uuid"),
            "returned_actual_footprint_owner": resolved_row.get("footprint_library_uuid"),
            "device_uuid_matches": resolved_row.get("device_uuid") == row["device_uuid"],
            "footprint_uuid_matches": resolved_row.get("footprint_uuid") == row["footprint_uuid"],
            "symbol_uuid_matches": (not row["symbol_uuid"] or resolved_row.get("symbol_uuid") == row["symbol_uuid"]),
            "library_record_authentication": ("unknown" if unresolved_getters
                                              else "exact-uuid-resolved-in-project-namespace"),
            "owner_authentication": "unknown"})
        if unresolved_getters:
            result[-1].update(library_resolution_status="unresolved",
                unresolved_getters=unresolved_getters)
        if file_default:
            result[-1].update(device_resolution_route="device-file-index/1",
                device_getter_resolution="resolved" if resolved_row.get("device_found") is True else "failed",
                device_file_index_resolution="verified", device_default_footprint_uuid=file_default,
                library_record_authentication="exact-device-file-index-and-symbol-footprint-getters",
                generic_pin_pad_map_status="unknown")
    return result


def _net_count(schematic: dict, pcb: dict, target: dict[str, str]) -> int:
    if schematic.get("projectId") != target["project_uuid"] or pcb.get("projectId") != target["project_uuid"]:
        raise G0RunnerError("g0_native_project_identity_mismatch")
    expected = {component.get("props", {}).get("Designator") for component in schematic["components"].values()
                if str(component.get("props", {}).get("Convert to PCB")).strip().casefold() not in ("no", "false", "0")}
    actual = {component.get("props", {}).get("Designator") for component in pcb["components"].values()}
    if not expected or expected != actual:
        raise G0RunnerError("g0_native_board_component_inventory_mismatch")
    sch_nets, pcb_nets = _nonempty_nets(schematic), _nonempty_nets(pcb)
    if sch_nets != pcb_nets:
        raise G0RunnerError("g0_native_net_name_inventory_mismatch")
    return len(sch_nets)


def _validate_live_pins(schematic: dict, page_pins: list[dict], board_refs: set[str]) -> int:
    expected = {}
    for component in schematic["components"].values():
        props = component.get("props", {})
        ref = props.get("Designator")
        convert = str(props.get("Convert to PCB")).strip().casefold()
        if ref not in board_refs or convert in {"no", "false", "0"}:
            continue
        pin_map = component.get("pinInfoMap")
        rows = pin_map.values() if isinstance(pin_map, dict) else pin_map
        for row in rows:
            number = row.get("number")
            if not isinstance(number, str) or not number:
                raise G0RunnerError("g0_native_pin_number_invalid")
            key = (ref, number)
            if key in expected:
                raise G0RunnerError("g0_duplicate_native_pin")
            expected[key] = row
    observed = {}
    for row in page_pins:
        ref, number = row.get("designator"), row.get("number")
        if ref not in board_refs:
            continue
        if not isinstance(number, str) or not number:
            raise G0RunnerError("g0_live_pin_number_invalid")
        key = (ref, number)
        if key not in expected or key in observed:
            raise G0RunnerError("g0_live_pin_inventory_mismatch")
        native_unique = next((item.get("props", {}).get("Unique ID")
                              for item in schematic["components"].values()
                              if item.get("props", {}).get("Designator") == ref), None)
        if row.get("unique_id") != native_unique:
            raise G0RunnerError("g0_live_pin_component_identity_mismatch")
        if row.get("no_connected") is True and expected[key].get("net") not in (None, ""):
            raise G0RunnerError("g0_explicit_nc_has_declared_net")
        observed[key] = row
    if set(observed) != set(expected):
        raise G0RunnerError("g0_live_pin_inventory_mismatch")
    return sum(row.get("no_connected") is True for row in observed.values())


def _acceptance_status(counts: dict, net_count: int, no_connect_count: int,
                       comparison: dict, *, strict_counts: bool = True) -> tuple[str, dict[str, int]]:
    observed = {"components": counts.get("expected_board_components"),
        "pins": counts.get("schematic_pin_entries"), "pads": counts.get("live_physical_pads"),
        "nets": net_count, "no_connects": no_connect_count}
    if strict_counts and (observed != _EXPECTED or
                          counts.get("explicit_no_connect_pins") != _EXPECTED["no_connects"]):
        return "fail", observed
    if comparison.get("status") == "pass" and comparison.get("identity_checks", {}).get("identity_verified") is True:
        return "pass", observed
    return "fail", observed


def capture_g0(runtime: Any, session: str, target: dict[str, str],
               evidence_name_prefix: str = "capture", *, device_file_index: bool = False,
               strict_counts: bool = True) -> dict[str, Any]:
    """Capture the linked native project and compare all six exact G0 inputs.

    The caller supplies a task-owned, already-open session and a target loaded
    from a private local identity file. All native operations are read-only,
    although opening linked documents changes editor focus.
    """
    target = _target(target)
    if type(device_file_index) is not bool:
        raise G0RunnerError("g0_device_file_mode_invalid")
    if type(strict_counts) is not bool:
        raise G0RunnerError("g0_count_mode_invalid")
    if not isinstance(session, str) or not re.fullmatch(r"[A-Za-z0-9_-]{8,128}", session):
        raise G0RunnerError("g0_session_identity_invalid")
    if not isinstance(getattr(runtime, "directory", None), Path):
        raise G0RunnerError("g0_runtime_evidence_directory_invalid")
    prefix = evidence_name_prefix
    if not isinstance(prefix, str) or not _PREFIX.fullmatch(prefix):
        raise G0RunnerError("g0_evidence_prefix_invalid")
    directory = runtime.directory.resolve(strict=True)
    workspace = runtime.workspace.resolve(strict=True)
    _reject_linked(runtime.directory)
    if not directory.is_relative_to(workspace / "local"):
        raise G0RunnerError("g0_evidence_directory_outside_local")
    if any(directory.glob(prefix + "-*")):
        raise G0RunnerError("g0_evidence_prefix_already_exists")

    action_refs = {}
    def action(name, args, evidence_name=None):
        evidence_name = evidence_name or name
        value, ref = _invoke(runtime, prefix, name, session, args, evidence_name)
        action_refs[evidence_name] = ref
        return value

    project, board, pcb, schematic, page = (target[key] for key in
        ("project_uuid", "board_name", "pcb_uuid", "schematic_uuid", "page_uuid"))
    pcb_open = action("open_project_pcb", {"expected_project_uuid": project, "pcb_uuid": pcb})
    if (pcb_open.get("project_uuid") != project or pcb_open.get("pcb_uuid") != pcb
            or pcb_open.get("board_name") != board):
        raise G0RunnerError("g0_pcb_focus_identity_unconfirmed")
    pcb_model = action("capture_pcb_live_model", {"expected_project_uuid": project,
        "expected_document_uuid": pcb, "pcb_uuid": pcb})
    pcb_native_obs = action("capture_native_netlist", {"expected_project_uuid": project,
        "expected_document_uuid": pcb, "pcb_uuid": pcb}, "capture_pcb_native_netlist")
    pcb_native, pcb_native_ref = _native_json(pcb_native_obs, expected_kind="pcb", target=target,
        expected_document=pcb, runtime=runtime, prefix=prefix, evidence_name="pcb-native")

    sch_open = action("open_project_schematic_page", {"expected_project_uuid": project,
        "board_name": board, "pcb_uuid": pcb, "schematic_uuid": schematic, "page_uuid": page})
    if (sch_open.get("project_uuid") != project or sch_open.get("pcb_uuid") != pcb
            or sch_open.get("board_name") != board or sch_open.get("schematic_uuid") != schematic
            or sch_open.get("page_uuid") != page):
        raise G0RunnerError("g0_schematic_focus_identity_unconfirmed")
    sch_pins = action("capture_schematic_live_pins", {"expected_project_uuid": project,
        "expected_document_uuid": page, "pcb_uuid": pcb, "board_name": board,
        "schematic_uuid": schematic, "page_uuid": page})
    sch_native_obs = action("capture_native_netlist", {"expected_project_uuid": project,
        "expected_document_uuid": page, "pcb_uuid": pcb}, "capture_schematic_native_netlist")
    sch_native, sch_native_ref = _native_json(sch_native_obs, expected_kind="schematic", target=target,
        expected_document=page, runtime=runtime, prefix=prefix, evidence_name="schematic-native")
    restore = action("open_project_pcb", {"expected_project_uuid": project, "pcb_uuid": pcb}, "restore_project_pcb")
    if (restore.get("project_uuid") != project or restore.get("pcb_uuid") != pcb
            or restore.get("board_name") != board):
        raise G0RunnerError("g0_pcb_restore_identity_unconfirmed")

    hashes = [pcb_model.get("source_document_sha256"), pcb_native_obs.get("source_document_sha256"),
              sch_pins.get("source_document_sha256"), sch_native_obs.get("source_document_sha256")]
    if (pcb_model.get("pcb_uuid") != pcb or pcb_model.get("schematic_uuid") != schematic
            or not isinstance(pcb_model.get("editor_version"), str) or not pcb_model.get("editor_version")
            or not all(isinstance(value, str) and re.fullmatch(r"[0-9a-f]{64}", value) for value in hashes)
            or pcb_model.get("editor_version") != pcb_native_obs.get("editor_version")
            or pcb_native_obs.get("source_document_sha256") != pcb_model.get("source_document_sha256")
            or sch_pins.get("pcb_uuid") != pcb or sch_pins.get("schematic_uuid") != schematic
            or sch_pins.get("page_uuid") != page or sch_pins.get("board_name") != board
            or sch_pins.get("editor_version") != sch_native_obs.get("editor_version")
            or sch_native_obs.get("source_document_sha256") != sch_pins.get("source_document_sha256")
            or pcb_model.get("editor_version") != sch_pins.get("editor_version")):
        raise G0RunnerError("g0_capture_identity_or_source_hash_mismatch")

    pairs, provenance = _exact_library_pairs(target, pcb_model, sch_pins, sch_native, pcb_native)
    resolved = action("verify_component_library_bindings", {"expected_project_uuid": project,
        "expected_document_uuid": pcb, "pcb_uuid": pcb, "pairs": pairs})
    if (resolved.get("project_uuid") != project or resolved.get("pcb_uuid") != pcb
            or resolved.get("editor_version") != pcb_model["editor_version"]):
        raise G0RunnerError("g0_library_capture_identity_unconfirmed")
    if device_file_index:
        # Keep the failed getter action intact. Only the derived comparison rows
        # acquire explicit byte references to the separate file evidence route.
        resolved = copy.deepcopy(resolved)
        for index, row in enumerate(resolved.get("resolved_pairs", []), 1):
            observed = action("inspect_device_file", {"expected_project_uuid": project,
                "expected_document_uuid": pcb, "pcb_uuid": pcb, "device_uuid": row.get("device_uuid")},
                f"device-file-{index}")
            file = observed.get("device_file")
            if (not isinstance(file, dict) or not isinstance(file.get("bytes_base64"), str)
                    or len(file["bytes_base64"]) > ((MAX_ARCHIVE_BYTES + 2) // 3) * 4):
                raise G0RunnerError("device_file_reference_changed")
            try:
                raw = base64.b64decode(file["bytes_base64"], validate=True)
            except (ValueError, base64.binascii.Error):
                raise G0RunnerError("device_file_reference_changed") from None
            if (not 0 < len(raw) <= MAX_ARCHIVE_BYTES or type(file.get("bytes")) is not int
                    or file["bytes"] != len(raw) or file.get("sha256") != hashlib.sha256(raw).hexdigest()):
                raise G0RunnerError("device_file_reference_changed")
            archive_ref = _write_once(runtime.directory / (_capture_name(prefix, f"device-file-{index}") + ".elibz2"), raw)
            row["device_file_evidence"] = {"schema_version": INDEX_SCHEMA,
                "action_reference": action_refs[f"device-file-{index}"], "archive_reference": archive_ref}

    payload = {
        "schematic_netlist": sch_native, "pcb_netlist": pcb_native,
        "physical_components": pcb_model["snapshot"]["components"],
        "physical_pads": pcb_model["snapshot"]["pads"], "schematic_pins": sch_pins["pins"],
        "library_bindings": resolved["resolved_pairs"],
    }
    proof = None
    if device_file_index:
        try:
            proof = verify_device_file_evidence(payload=payload, target=target,
                library_observation_reference=action_refs["verify_component_library_bindings"], workspace=workspace)
        except DeviceFileEvidenceError as exc:
            raise G0RunnerError(exc.code) from None
    provenance = _binding_provenance(provenance, resolved, proof,
                                     allow_unresolved=not strict_counts)

    # Preserve complete action outputs in the private, immutable evidence area.
    pcb_model_path = runtime.directory / (_capture_name(prefix, "pcb-live-model") + ".json")
    pcb_model_ref = _write_once(pcb_model_path, _json_bytes(pcb_model))
    sch_pins_path = runtime.directory / (_capture_name(prefix, "schematic-live-pins") + ".json")
    sch_pins_ref = _write_once(sch_pins_path, _json_bytes(sch_pins))
    resolved_path = runtime.directory / (_capture_name(prefix, "library-bindings") + ".json")
    resolved_ref = _write_once(resolved_path, _json_bytes(resolved))
    provenance_path = runtime.directory / (_capture_name(prefix, "library-provenance") + ".json")
    provenance_ref = _write_once(provenance_path, _json_bytes({
        "schema_version": "pcb-agent-library-provenance/1", "rows": provenance,
        "scope": "exact UUID item resolution in the PCB instance project namespace",
        "owner_authentication": "unknown",
        "limitations": ["SCH source library UUID and PCB project instance namespace are preserved separately.",
                        "This result does not establish library ownership or a complete Device Pin-to-Footprint Pad crosswalk."]}))

    input_path = runtime.directory / (_capture_name(prefix, "comparison-input") + ".json")
    input_ref = _write_once(input_path, _json_bytes(payload))
    source_paths = {
        "schematic_netlist": (sch_native_ref["path"], ""),
        "pcb_netlist": (pcb_native_ref["path"], ""),
        "physical_components": (pcb_model_ref["path"], "/snapshot/components"),
        "physical_pads": (pcb_model_ref["path"], "/snapshot/pads"),
        "schematic_pins": (sch_pins_ref["path"], "/pins"),
        "library_bindings": (resolved_ref["path"], "/resolved_pairs"),
    }
    source_refs = {}
    for field in COMPARISON_FIELDS:
        path = Path(source_paths[field][0])
        raw = path.read_bytes()
        source_refs[field] = {"path": str(path), "size": len(raw),
            "sha256": hashlib.sha256(raw).hexdigest(), "pointer": source_paths[field][1]}
    target_ref = {**target, "session_id": session, "editor_version": pcb_model["editor_version"]}
    observed_at = datetime.now(timezone.utc).isoformat()
    manifest = {"schema_version": CAPTURE_FILE_SCHEMA if device_file_index else CAPTURE_SCHEMA, "input_sha256": input_ref["sha256"],
        "origin": "live_capture", "observed_at": observed_at,
        "client_version": pcb_model["editor_version"], "target": target_ref, "sources": source_refs}
    if device_file_index:
        manifest["library_observation_reference"] = action_refs["verify_component_library_bindings"]
    manifest_path = runtime.directory / (_capture_name(prefix, "capture-manifest") + ".json")
    manifest_ref = _write_once(manifest_path, _json_bytes(manifest))
    try:
        comparison = compare_capture(read_json_artifact(input_path), manifest=read_json_artifact(manifest_path),
                                     workspace=workspace)
    except CaptureError as exc:
        raise G0RunnerError(exc.code) from None

    counts = comparison["counts"]
    pin_rows = [pin for pin in sch_pins["pins"] if pin.get("designator") in
                {component.get("designator") for component in pcb_model["snapshot"]["components"]}]
    board_refs = {component.get("designator") for component in pcb_model["snapshot"]["components"]}
    live_nc_count = _validate_live_pins(sch_native, sch_pins["pins"], board_refs)
    acceptance, observed = _acceptance_status(
        counts, _net_count(sch_native, pcb_native, target), live_nc_count, comparison,
        strict_counts=strict_counts,
    )

    receipt = {"schema_version": "pcb-agent-g0-live-capture/1", "status": acceptance,
        "comparison_status": comparison["status"], "editor_version": pcb_model["editor_version"],
        "counts": observed, "declared_comparison_counts": counts,
        "identity_verified": comparison["identity_checks"]["identity_verified"],
        "library_owner_authenticated": False,
        "capture_result_sha256": comparison["result_sha256"], "comparison_sha256": comparison["result_sha256"],
        "input_sha256": comparison["input_sha256"],
        "source_chain_verified": comparison["source_chain"]["artifact_chain_verified"],
        "live_execution_authenticated_by_hash_chain": False,
        "design_writes": 0, "design_geometry_mutated": False,
        "native_save_verified": False, "independent_reopen_verified": False,
        "evidence": {"pcb_model": pcb_model_ref, "pcb_native_netlist": pcb_native_ref,
            "schematic_pins": sch_pins_ref, "schematic_native_netlist": sch_native_ref,
            "library_resolution": resolved_ref, "library_provenance": provenance_ref,
            "comparison_input": input_ref, "capture_manifest": manifest_ref,
            "comparison_receipt": None, "actions": action_refs},
        "limitations": ["Read-only G0 declaration capture; document opening changes EDA focus.",
            "Exact project-namespace library item resolution does not authenticate source-library ownership.",
            "No native save or independent session reopen has been performed by this capture runner.",
            "Copper connectivity, DRC, manufacturing and functional behavior are outside this comparison."]}
    if proof is not None:
        receipt["device_file_evidence"] = proof.summary()
    comparison_path = runtime.directory / (_capture_name(prefix, "comparison") + ".json")
    comparison_ref = _write_once(comparison_path, _json_bytes(comparison))
    receipt["evidence"]["comparison_receipt"] = comparison_ref
    receipt_path = runtime.directory / (_capture_name(prefix, "receipt") + ".json")
    receipt_ref = _write_once(receipt_path, _json_bytes(receipt))
    # Return only a safe summary; target IDs and raw object lists stay in local/.
    unresolved_library_getters = {
        getter: sum(getter in row.get("unresolved_getters", []) for row in provenance)
        for getter in ("device", "footprint", "symbol")
    }
    summary = {"status": acceptance, "comparison_status": comparison["status"],
        "editor_version": receipt["editor_version"], "counts": observed,
        "unresolved_library_getters": unresolved_library_getters,
        "identity_verified": receipt["identity_verified"],
        "library_owner_authenticated": False, "capture_result_sha256": comparison["result_sha256"],
        "input_sha256": comparison["input_sha256"], "source_chain_verified": True,
        "native_save_verified": False, "independent_reopen_verified": False,
        "receipt": receipt_ref, "design_writes": 0}
    if proof is not None:
        summary["device_resolution_route"] = "device-file-index/1"
        summary["device_file_index_resolution"] = "verified"
    return summary
