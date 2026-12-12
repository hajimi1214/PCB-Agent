"""JLCEDA native declaration comparison migrated from the pinned source.

Scope: native components, logical pins, physical pads, nets, NC, and selected
library identities. This is not generic package-owner or copper verification.
"""
from __future__ import annotations

from collections import Counter, defaultdict
import re
from typing import Any

from pcb_agent.adapters.lceda.device_file_evidence import (
    DeviceFileEvidenceError, VerifiedDeviceFileBindings,
)


def _props(component: dict[str, Any]) -> dict[str, Any]:
    value = component.get("props")
    return value if isinstance(value, dict) else {}

def _ref(component_key: str, component: dict[str, Any]) -> str | None:
    value = _props(component).get("Designator")
    if isinstance(value, str) and value:
        return value
    return component_key if isinstance(component_key, str) and component_key else None

def _native_components(netlist: dict[str, Any]) -> list[tuple[str, dict[str, Any]]]:
    components = netlist.get("components")
    if not isinstance(components, dict):
        raise ValueError("Native netlist has no component map")
    rows = []
    for key, component in components.items():
        if not isinstance(component, dict):
            raise ValueError("Native netlist component record is malformed")
        reference = _ref(key, component)
        if not reference:
            raise ValueError("Native netlist component has no designator")
        rows.append((reference, component))
    return rows

def _pin_rows(component: dict[str, Any]) -> list[tuple[str, str | None]]:
    value = component.get("pinInfoMap")
    if isinstance(value, dict):
        entries = value.items()
    elif isinstance(value, list):
        entries = enumerate(value)
    else:
        raise ValueError("Native component has no pinInfoMap")
    rows = []
    for key, item in entries:
        if not isinstance(item, dict):
            raise ValueError("Native pin record is malformed")
        number = item.get("number")
        if not isinstance(number, str) or not number:
            number = str(key) if key is not None else ""
        net = item.get("net")
        rows.append((number, net if isinstance(net, str) and net else None))
    return rows

def _convert_to_pcb(component: dict[str, Any]) -> bool | None:
    value = _props(component).get("Convert to PCB")
    if value is True or isinstance(value, str) and value.strip().casefold() in {"yes", "true", "1"}:
        return True
    if value is False or isinstance(value, str) and value.strip().casefold() in {"no", "false", "0"}:
        return False
    return None

def _binding_id(component: dict[str, Any], key: str) -> str | None:
    value = _props(component).get(key)
    return value if isinstance(value, str) and value else None

def _object_id(value: Any) -> str | None:
    if not isinstance(value, dict):
        return None
    identity = value.get("uuid")
    if isinstance(identity, str):
        return identity
    if isinstance(identity, dict) and isinstance(identity.get("uuid"), str):
        return identity["uuid"]
    return None

def _empty_result() -> dict[str, Any]:
    return {
        "missing_components": [],
        "extra_components": [],
        "missing_pads": [],
        "extra_pads": [],
        "unexplained_extra_pads": [],
        "net_mismatches": [],
        "unexplained_nc": [],
        "footprint_binding_anomalies": [],
        "footprint_binding_overrides": [],
        "native_netlist_physical_pad_mismatches": [],
        "duplicate_physical_pad_numbers": [],
        "mechanical_pads": [],
        "special_pads": [],
        "excluded_schematic_components": [],
        "diagnostics": [],
    }

def compare_native_connectivity(
    schematic_netlist: dict[str, Any],
    pcb_netlist: dict[str, Any],
    physical_components: list[dict[str, Any]],
    physical_pads: list[dict[str, Any]],
    schematic_pins: list[dict[str, Any]],
    library_bindings: list[dict[str, Any]],
    *,
    verified_device_files: VerifiedDeviceFileBindings | None = None,
) -> dict[str, Any]:
    """Compare native component, pin, pad, net, and exact library identity records."""
    if verified_device_files is not None:
        if (type(verified_device_files) is not VerifiedDeviceFileBindings
                or not verified_device_files.matches((schematic_netlist, pcb_netlist,
                    physical_components, physical_pads, schematic_pins, library_bindings))):
            raise DeviceFileEvidenceError("device_file_unverified_proof")
    result = _empty_result()
    if schematic_netlist.get("projectId") != pcb_netlist.get("projectId"):
        result["diagnostics"].append("Schematic and PCB netlists belong to different projects")

    schematic_rows = _native_components(schematic_netlist)
    pcb_rows = _native_components(pcb_netlist)
    schematic_by_ref: dict[str, list[dict[str, Any]]] = defaultdict(list)
    pcb_by_ref: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for reference, component in schematic_rows:
        schematic_by_ref[reference].append(component)
    for reference, component in pcb_rows:
        pcb_by_ref[reference].append(component)

    expected: dict[str, dict[str, Any]] = {}
    for reference, components in schematic_by_ref.items():
        if len(components) != 1:
            result["diagnostics"].append(f"Duplicate schematic designator: {reference}")
            continue
        component = components[0]
        convert = _convert_to_pcb(component)
        if convert is False:
            result["excluded_schematic_components"].append(reference)
            continue
        if convert is None:
            result["diagnostics"].append(f"Schematic PCB-conversion property is unknown: {reference}")
        device_uuid = _binding_id(component, "Device")
        footprint_uuid = _binding_id(component, "Footprint")
        if not device_uuid or not footprint_uuid:
            result["footprint_binding_anomalies"].append({
                "designator": reference,
                "reason": "Schematic component has no exact Device or Footprint UUID",
            })
        expected[reference] = {
            "device_uuid": device_uuid,
            "footprint_uuid": footprint_uuid,
            "pins": _pin_rows(component),
        }

    actual_refs = set(pcb_by_ref)
    physical_by_ref: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for component in physical_components:
        reference = component.get("designator")
        if not isinstance(reference, str) or not reference:
            result["diagnostics"].append("Live PCB component has no designator")
            continue
        physical_by_ref[reference].append(component)
    live_refs = set(physical_by_ref)
    result["missing_components"] = sorted(set(expected) - live_refs)
    result["extra_components"] = sorted((actual_refs | live_refs) - set(expected))
    for reference, components in physical_by_ref.items():
        if len(components) != 1:
            result["diagnostics"].append(f"Duplicate live PCB designator: {reference}")

    bindings_by_pair = {
        (item.get("device_uuid"), item.get("footprint_uuid")): item
        for item in library_bindings
        if isinstance(item, dict)
    }
    component_by_id: dict[str, str] = {}
    for reference, items in physical_by_ref.items():
        for item in items:
            primitive_id = item.get("primitive_id")
            if isinstance(primitive_id, str) and primitive_id:
                if primitive_id in component_by_id:
                    result["diagnostics"].append("Duplicate live PCB component primitive ID")
                component_by_id[primitive_id] = reference
            if reference not in expected:
                continue
            expected_component = expected[reference]
            actual_device = _object_id(item.get("device"))
            actual_footprint = _object_id(item.get("footprint"))
            netlist_component = pcb_by_ref.get(reference, [{}])[0]
            netlist_device = _binding_id(netlist_component, "Device")
            netlist_footprint = _binding_id(netlist_component, "Footprint")
            reasons = []
            if actual_device != expected_component["device_uuid"] or netlist_device != expected_component["device_uuid"]:
                reasons.append("Device UUID differs from the schematic")
            if actual_footprint != expected_component["footprint_uuid"] or netlist_footprint != expected_component["footprint_uuid"]:
                reasons.append("Footprint UUID differs from the schematic")
            binding = bindings_by_pair.get((expected_component["device_uuid"], expected_component["footprint_uuid"]))
            file_default = (verified_device_files.default_footprint(expected_component["device_uuid"],
                            expected_component["footprint_uuid"]) if verified_device_files else None)
            if not binding or (binding.get("device_found") is not True and not file_default) or binding.get("footprint_found") is not True:
                reasons.append("Exact Device or Footprint library item did not resolve")
            elif (file_default is not None and file_default != expected_component["footprint_uuid"]
                  or file_default is None and binding.get("requested_footprint_is_device_bound") is not True):
                associated = binding.get("associated_footprints")
                primary = file_default or binding.get("device_primary_footprint_uuid")
                if not primary and isinstance(associated, list):
                    primary_item = next((item for item in associated if isinstance(item, dict) and item.get("isPrimary") is True), None)
                    primary = primary_item.get("uuid") if primary_item else None
                result["footprint_binding_overrides"].append({
                    "designator": reference,
                    "device_uuid": expected_component["device_uuid"],
                    "device_primary_footprint_uuid": primary,
                    "selected_footprint_uuid": expected_component["footprint_uuid"],
                    "source_explicitly_selects_footprint": True,
                    "pcb_netlist_and_live_component_match_source": not reasons,
                    "explanation": ("The exact Footprint UUID is explicitly stored on the schematic component and matches the PCB-native and live component instances. It differs from the verified Device file index default association."
                                    if file_default else "The exact Footprint UUID is explicitly stored on the schematic component and matches the PCB-native and live component instances. It differs from the legacy Device primary-footprint association exposed by this Pro 4.1.100 API."),
                })
            symbol_uuid = binding.get("symbol_uuid") if binding else None
            if (isinstance(symbol_uuid, str) and re.fullmatch(r"[0-9a-f]{8,64}", symbol_uuid, re.IGNORECASE)
                    and binding.get("symbol_found") is not True):
                reasons.append("Declared Symbol library item did not resolve")
            if reasons:
                result["footprint_binding_anomalies"].append({"designator": reference, "reasons": reasons})

    schematic_nc: dict[tuple[str, str], bool | None] = {}
    for pin in schematic_pins:
        reference, number = pin.get("designator"), pin.get("number")
        if isinstance(reference, str) and isinstance(number, str) and number:
            schematic_nc[(reference, number)] = pin.get("no_connected") if isinstance(pin.get("no_connected"), bool) else None

    schematic_nets = {net for item in expected.values() for _, net in item["pins"] if net}

    expected_nets: dict[tuple[str, str], set[str | None]] = defaultdict(set)
    for reference, item in expected.items():
        for number, net in item["pins"]:
            expected_nets[(reference, number)].add(net)

    physical_by_key: dict[tuple[str, str], list[dict[str, Any]]] = defaultdict(list)
    pad_primitive_ids: set[str] = set()
    for pad in physical_pads:
        component_id = pad.get("component_id")
        reference = pad.get("designator") or component_by_id.get(component_id)
        number = pad.get("pad_number")
        if component_id is None and reference is None and isinstance(number, str):
            hole = pad.get("hole")
            net = pad.get("net") if isinstance(pad.get("net"), str) and pad.get("net") else None
            mechanical = hole not in (None, False, "") and pad.get("metallization") is False and net is None
            standalone_special = pad.get("special_pad") not in (None, [], "") and net is None
            marked_test_pad = pad.get("pad_type") in (1, 2, "TEST", "MARK_POINT") and net in schematic_nets
            row = {
                "designator": None, "unique_id": None, "pad_number": number,
                "physical_pad_id": pad.get("primitive_id"), "net": net,
                "pad_type": pad.get("pad_type"), "hole": hole,
                "metallization": pad.get("metallization"), "special_pad": pad.get("special_pad"),
                "standalone": True,
            }
            result["extra_pads"].append(row)
            if not (mechanical or standalone_special or marked_test_pad):
                result["unexplained_extra_pads"].append(row)
            if mechanical:
                result["mechanical_pads"].append(row)
            if standalone_special or marked_test_pad:
                result["special_pads"].append(row)
            continue
        if not isinstance(reference, str) or not isinstance(number, str):
            result["diagnostics"].append("Live physical pad has no component designator or pad number")
            continue
        if pad.get("parent_component_id") not in (None, component_id):
            result["diagnostics"].append("Physical pad parent component ID does not match its component")
        primitive_id = pad.get("primitive_id")
        if isinstance(primitive_id, str):
            if primitive_id in pad_primitive_ids:
                result["diagnostics"].append("Duplicate live physical pad primitive ID")
            pad_primitive_ids.add(primitive_id)
        physical_by_key[(reference, number)].append(pad)
        hole = pad.get("hole")
        metallization = pad.get("metallization")
        if hole not in (None, False, "") and metallization is False:
            result["mechanical_pads"].append({
                "designator": reference, "pad_number": number, "primitive_id": primitive_id,
                "hole": hole, "metallization": metallization,
            })
        if pad.get("special_pad") not in (None, [], "") or pad.get("pad_type") not in (None, 0, "NORMAL", "PAD"):
            result["special_pads"].append({
                "designator": reference, "pad_number": number, "primitive_id": primitive_id,
                "pad_type": pad.get("pad_type"), "special_pad": pad.get("special_pad"),
            })

    for key, rows in physical_by_key.items():
        if len(rows) > 1:
            result["duplicate_physical_pad_numbers"].append({
                "designator": key[0], "pad_number": key[1], "count": len(rows),
                "primitive_ids": [row.get("primitive_id") for row in rows],
            })

    for (reference, number), nets in expected_nets.items():
        pads = physical_by_key.get((reference, number), [])
        if not pads:
            result["missing_pads"].append({"designator": reference, "pin_number": number})
            continue
        if len(nets) != 1:
            result["diagnostics"].append(f"Schematic pin number has conflicting native nets: {reference}/{number}")
            continue
        expected_net = next(iter(nets))
        for pad in pads:
            actual_net = pad.get("net") if isinstance(pad.get("net"), str) and pad.get("net") else None
            if actual_net != expected_net:
                result["net_mismatches"].append({
                    "designator": reference, "pin_number": number,
                    "physical_pad_id": pad.get("primitive_id"),
                    "schematic_net": expected_net, "pcb_net": actual_net,
                })
        if expected_net is None:
            no_connect = schematic_nc.get((reference, number))
            if no_connect is not True:
                result["unexplained_nc"].append({
                    "designator": reference, "pin_number": number,
                    "reason": "Native schematic pin has no net and no explicit No-Connect marker was read",
                })

    for (reference, number), pads in physical_by_key.items():
        if (reference, number) not in expected_nets:
            for pad in pads:
                row = {
                    "designator": reference, "pad_number": number,
                    "physical_pad_id": pad.get("primitive_id"),
                    "pad_type": pad.get("pad_type"), "hole": pad.get("hole"),
                    "metallization": pad.get("metallization"), "special_pad": pad.get("special_pad"),
                    "net": pad.get("net"),
                }
                result["extra_pads"].append(row)
                hole_without_net = pad.get("hole") not in (None, False, "") and pad.get("metallization") is False and not pad.get("net")
                special_without_net = pad.get("special_pad") not in (None, [], "") and not pad.get("net")
                special_on_declared_net = pad.get("pad_type") in (1, 2, "TEST", "MARK_POINT") and pad.get("net") in schematic_nets
                if not (hole_without_net or special_without_net or special_on_declared_net):
                    result["unexplained_extra_pads"].append(row)

    native_pcb_net: dict[tuple[str, str], set[str | None]] = defaultdict(set)
    for reference, component in pcb_rows:
        for number, net in _pin_rows(component):
            native_pcb_net[(reference, number)].add(net)
    for key in sorted(set(native_pcb_net) | set(physical_by_key)):
        declared = native_pcb_net.get(key, set())
        physical_rows = physical_by_key.get(key, [])
        physical_nets = {pad.get("net") if isinstance(pad.get("net"), str) and pad.get("net") else None
                         for pad in physical_rows}
        if key not in native_pcb_net and key not in expected_nets and physical_rows:
            explained_mechanical = all(pad.get("hole") not in (None, False, "") and
                                       pad.get("metallization") is False and not pad.get("net")
                                       for pad in physical_rows)
            explained_special = all(pad.get("special_pad") not in (None, [], "") and not pad.get("net")
                                    for pad in physical_rows)
            if explained_mechanical or explained_special:
                continue
        if len(declared) != 1 or len(physical_nets) != 1 or declared != physical_nets:
            result["native_netlist_physical_pad_mismatches"].append({
                "designator": key[0], "pad_number": key[1],
                "native_netlist_nets": sorted(str(value) for value in declared),
                "physical_pad_nets": sorted(str(value) for value in physical_nets),
                "physical_pad_count": len(physical_by_key.get(key, [])),
            })

    result["counts"] = {
        "schematic_component_entries": len(schematic_rows),
        "expected_board_components": len(expected),
        "native_pcb_component_entries": len(pcb_rows),
        "live_pcb_components": len(physical_components),
        "schematic_pin_entries": sum(len(item["pins"]) for item in expected.values()),
        "live_physical_pads": len(physical_pads),
        "explicit_no_connect_pins": sum(value is True for value in schematic_nc.values()),
        "unconnected_schematic_pins": sum(net is None for item in expected.values() for _, net in item["pins"]),
    }
    failures = (
        "missing_components", "extra_components", "missing_pads", "net_mismatches",
        "unexplained_nc", "unexplained_extra_pads", "footprint_binding_anomalies",
        "native_netlist_physical_pad_mismatches", "diagnostics",
    )
    result["status"] = "pass" if not any(result[key] for key in failures) else "fail"
    result["comparison_key"] = "(designator, schematic pin number, native net) matched against every live physical pad instance"
    result["limitations"] = [
        "Copper geometry connectivity, DRC, manufacturing, and functional behavior are outside this declaration comparison.",
        "The native footprint document source was unavailable in the tested Pro 4.1.100 project library. Physical pad rows are preserved from the live PCB API.",
    ]
    if verified_device_files is not None:
        result["device_file_evidence"] = verified_device_files.summary()
    return result
