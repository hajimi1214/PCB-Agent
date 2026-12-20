"""Convert retained native declaration captures without opening an EDA session.

Capture-local document and net-name namespaces are deliberately distinct from
native document UUIDs. This conversion does not authenticate the input's origin.
"""
from __future__ import annotations

import json

from pcb_agent.adapters.lceda.g0_capture import (
    CaptureError, canonical_sha256, validate_comparison_input,
)
from pcb_agent.core.model import EvidenceStatus
from pcb_agent.core.pcb_ir_v1 import (
    AdapterVersion, Board, Component, Coverage, CoverageStatus, EvidenceRef,
    ExplicitNoConnect, Fact, NativeComponentAttributes, NativeIdentity, Net,
    NetMember, NetMemberKind, NetReference, PadShape, PcbProjectIRV1, PhysicalPad,
    Pin, Project, SchematicComponent, SchematicDocument, SchematicPage,
    UnassignedPad, build_ir,
)


ADAPTER_ID = "lceda-capture"


def _unknown(reason: str = "not_in_declaration_capture") -> Fact:
    return Fact(EvidenceStatus.UNKNOWN, limitation_codes=(reason,))


def _coverage(count: int, reason: str) -> Coverage:
    return Coverage(CoverageStatus.PARTIAL, observed=count, omitted_reason=reason)


def _unread(reason: str = "not_in_declaration_capture") -> Coverage:
    return Coverage(CoverageStatus.UNKNOWN, observed=0, omitted_reason=reason)


def _json(value: object) -> str:
    return json.dumps(value, ensure_ascii=False, sort_keys=True, allow_nan=False)


def capture_payload_to_ir(payload: dict, *, editor_version: str = "unknown") -> PcbProjectIRV1:
    """Retain captured declarations, independent pads, and explicit NC facts.

    Coverage describes these retained records, not an authenticated complete
    project. Geometry, library ownership and Pin-to-Pad bindings stay unknown.
    """
    payload = validate_comparison_input(payload)
    if not isinstance(editor_version, str) or not editor_version:
        raise CaptureError("capture_ir_editor_version_invalid")
    try:
        digest = canonical_sha256(payload)
    except (ValueError, TypeError, OverflowError):
        raise CaptureError("capture_ir_json_invalid") from None

    project_native_id = payload["schematic_netlist"]["projectId"]
    project_id = f"project:{project_native_id}"
    board_id = f"capture-board:{project_native_id}"
    schematic_id = f"capture-schematic:{project_native_id}"
    page_id = f"capture-page:{project_native_id}"

    def identity(kind, value):
        return NativeIdentity(ADAPTER_ID, kind, value)

    source_identity = identity("canonical_declaration_capture", digest)

    def evidence(path, native_object_id=None):
        return EvidenceRef(digest, ADAPTER_ID, editor_version,
                           f"canonical-capture:{digest}", source_identity,
                           path, native_object_id)

    root_evidence = evidence("/")

    def observed(value, path, native_object_id=None):
        return Fact(EvidenceStatus.OBSERVED, value, (evidence(path, native_object_id),))

    def derived(value, path, reason):
        return Fact(EvidenceStatus.DERIVED, value, (evidence(path),), (reason,))

    def attributes(raw, path):
        return NativeComponentAttributes(
            name=_unknown(), manufacturer=_unknown(), manufacturer_id=_unknown(),
            model=_unknown(), supplier=_unknown(), supplier_id=_unknown(),
            other_properties_json=observed(_json(raw), path),
        )

    def pointer(value):
        return str(value).replace("~", "~0").replace("/", "~1")

    net_names = set()
    for name in ("schematic_netlist", "pcb_netlist"):
        for row in payload[name]["components"].values():
            pin_map = row["pinInfoMap"]
            for pin in pin_map.values() if isinstance(pin_map, dict) else pin_map:
                if pin.get("net"):
                    net_names.add(pin["net"])
    net_names.update(row["net"] for row in payload["physical_pads"] if row.get("net"))
    net_ids = {name: f"net-name:{name}" for name in sorted(net_names)}

    def net_fact(row, path):
        if "net" not in row:
            return _unknown("net_not_returned")
        return observed(NetReference(net_ids.get(row["net"]) if row["net"] else None), path + "/net")

    native_schematic = payload["schematic_netlist"]["components"]
    live_pin_rows = {}
    for index, row in enumerate(payload["schematic_pins"]):
        reference = row.get("designator")
        if reference is not None:
            live_pin_rows.setdefault((reference, row["number"]), []).append((index, row))

    markers = []
    schematic_components = []
    schematic_by_uid = {}
    for key, row in native_schematic.items():
        component_id = f"sch-component:{key}"
        path = f"/schematic_netlist/components/{pointer(key)}"
        reference = row["props"]["Designator"]
        pins = []
        pin_map = row["pinInfoMap"]
        pin_rows = pin_map.items() if isinstance(pin_map, dict) else enumerate(pin_map)
        for pin_key, pin_row in pin_rows:
            pin_path = path + f"/pinInfoMap/{pointer(pin_key)}"
            pin_id = f"{component_id}:pin:{pin_key}"
            number = pin_row.get("number")
            logical_number = observed(number, pin_path + "/number") if isinstance(number, str) else _unknown("pin_number_not_returned")
            differential_class = pin_row.get("pinDifferentialPairClass")
            differential_pair_class = (
                observed(differential_class, pin_path + "/pinDifferentialPairClass")
                if isinstance(differential_class, str) and differential_class.strip()
                else _unknown("differential_pair_class_not_observed")
            )
            matches = live_pin_rows.get((reference, number), ())
            nc_rows = [(i, item) for i, item in matches if type(item.get("no_connected")) is bool]
            nc = _unknown("explicit_nc_not_observed")
            if len(matches) == 1 and len(nc_rows) == 1:
                index, live = nc_rows[0]
                nc = observed(live["no_connected"], f"/schematic_pins/{index}/no_connected", live.get("primitive_id"))
            elif matches:
                nc = _unknown("explicit_nc_pin_identity_ambiguous")
            pin = Pin(pin_id, logical_number, _unknown(), net_fact(pin_row, pin_path), nc,
                      (evidence(pin_path),), differential_pair_class)
            pins.append(pin)
            if nc.value is True:
                markers.append(ExplicitNoConnect(f"nc:{pin_id}", schematic_id, component_id,
                                                pin_id, nc.evidence_refs))
        component = SchematicComponent(
            component_id, identity("schematic_netlist_component_key", str(key)),
            observed(reference, path + "/props/Designator"), _unknown("library_definition_not_captured"),
            _unknown("library_definition_not_captured"), _unknown("coordinate_frame_not_captured"),
            tuple(pins), {"pins": _coverage(len(pins), "native_netlist_pin_entries_only")},
            (evidence(path),), attributes(row, path),
        )
        schematic_components.append(component)
        uid = row["props"].get("Unique ID")
        if uid:
            schematic_by_uid[uid] = component_id

    component_rows = {row["primitive_id"]: (index, row)
                      for index, row in enumerate(payload["physical_components"])}
    pads_by_owner = {owner: [] for owner in component_rows}
    unassigned = []
    member_rows = {name: [] for name in net_names}
    for index, row in enumerate(payload["physical_pads"]):
        path = f"/physical_pads/{index}"
        shape_source = {key: row[key] for key in ("pad_shape", "hole", "special_pad") if key in row}
        shape = PadShape(
            _unknown("native_pad_geometry_not_interpreted"), _unknown("geometry_unit_not_captured"),
            _unknown("geometry_unit_not_captured"), _unknown(), _unknown("geometry_unit_not_captured"),
            observed({"native_json": _json(shape_source)}, path) if shape_source else _unknown(),
        )
        pad = PhysicalPad(
            row["primitive_id"],
            observed(row["pad_number"], path + "/pad_number") if row.get("pad_number") is not None else _unknown("pad_number_not_returned"),
            _unknown("pad_coordinate_frame_not_captured"), _unknown(), _unknown(), shape,
            net_fact(row, path), _unknown("layer_inventory_not_captured"),
            observed(row["metallization"], path + "/metallization") if type(row.get("metallization")) is bool else _unknown(),
            (evidence(path, row["primitive_id"]),),
            native_pad_type=observed(row["pad_type"], path + "/pad_type") if type(row.get("pad_type")) is int else _unknown(),
            native_pose_json=observed(_json(row), path),
        )
        owner = row.get("component_id")
        if owner in pads_by_owner:
            pads_by_owner[owner].append(pad)
            if row.get("net"):
                member_rows[row["net"]].append(NetMember(
                    NetMemberKind.PHYSICAL_PAD, owner, pad.pad_id, (evidence(path + "/net"),),
                ))
        else:
            parent = row.get("parent_component_id")
            unassigned.append(UnassignedPad(
                pad, observed(parent, path + "/parent_component_id") if parent else _unknown("pad_parent_not_returned"),
                _unknown("pad_owner_not_resolved"),
            ))

    pcb_by_uid = {row["props"]["Unique ID"]: (key, row)
                  for key, row in payload["pcb_netlist"]["components"].items()
                  if row["props"].get("Unique ID")}
    components = []
    for owner, (index, row) in component_rows.items():
        path = f"/physical_components/{index}"
        uid = row.get("unique_id")
        schematic_component_id = schematic_by_uid.get(uid) if uid else None
        pins = []
        native_pcb = pcb_by_uid.get(uid) if uid else None
        if native_pcb:
            key, native_row = native_pcb
            pin_map = native_row["pinInfoMap"]
            pin_rows = pin_map.items() if isinstance(pin_map, dict) else enumerate(pin_map)
            for pin_key, pin_row in pin_rows:
                pin_path = f"/pcb_netlist/components/{pointer(key)}/pinInfoMap/{pointer(pin_key)}"
                pin_id = f"pcb-component:{owner}:pin:{pin_key}"
                number = pin_row.get("number")
                differential_class = pin_row.get("pinDifferentialPairClass")
                differential_pair_class = (
                    observed(differential_class, pin_path + "/pinDifferentialPairClass")
                    if isinstance(differential_class, str) and differential_class.strip()
                    else _unknown("differential_pair_class_not_observed")
                )
                pin = Pin(pin_id, observed(number, pin_path + "/number") if isinstance(number, str) else _unknown(),
                          _unknown(), net_fact(pin_row, pin_path), _unknown("pcb_netlist_does_not_declare_explicit_nc"),
                          (evidence(pin_path),), differential_pair_class)
                pins.append(pin)
                if pin_row.get("net"):
                    member_rows[pin_row["net"]].append(NetMember(
                        NetMemberKind.LOGICAL_PIN, owner, pin_id, (evidence(pin_path + "/net"),),
                    ))
        components.append(Component(
            owner, identity("pcb_component", owner), observed(row["designator"], path + "/designator"),
            derived(schematic_component_id, path + "/unique_id", "exact_native_unique_id_match")
            if schematic_component_id else _unknown("component_crosswalk_unique_id_unavailable"),
            _unknown("library_definition_not_captured"), _unknown("library_definition_not_captured"),
            _unknown("library_definition_not_captured"), _unknown("coordinate_frame_not_captured"),
            _unknown(), _unknown(), tuple(pins), tuple(pads_by_owner[owner]),
            {"pins": _coverage(len(pins), "native_netlist_pin_entries_only") if native_pcb else _unread("component_crosswalk_unique_id_unavailable"),
             "pads": _coverage(len(pads_by_owner[owner]), "captured_physical_pad_rows_only")},
            (evidence(path, owner),), native_pose_json=observed(_json(row), path),
            native_attributes=attributes(row, path),
        ))

    nets = tuple(Net(
        net_ids[name], identity("capture_net_name", name),
        derived(name, "/", "net_name_collected_from_declared_terminals"), tuple(member_rows[name]),
        _coverage(len(member_rows[name]), "declared_terminal_members_only_no_copper_connectivity"),
        (root_evidence,),
    ) for name in sorted(net_names))
    page = SchematicPage(
        page_id, identity("capture_local_page", page_id), _unknown("native_page_identity_not_captured"),
        tuple(schematic_components), {"components": _coverage(len(schematic_components), "native_netlist_components_only_page_tokens_retained_in_source")},
        (root_evidence,),
    )
    schematic = SchematicDocument(
        schematic_id, identity("capture_local_schematic", schematic_id), (page,),
        {"pages": _coverage(1, "native_page_inventory_not_captured")}, (root_evidence,),
    )
    board_coverage = {key: _unread() for key in ("frames", "layers", "stackup", "primitives", "constraints")}
    board_coverage.update(
        components=_coverage(len(components), "captured_board_components_only"),
        pads=_coverage(len(payload["physical_pads"]), "captured_physical_pad_rows_only"),
        nets=_coverage(len(nets), "net_names_collected_from_declared_terminals_only"),
        bindings=_unread("pin_pad_crosswalk_not_proven"),
        no_connects=_coverage(len(markers), "captured_schematic_pin_nc_markers_only"),
        differential_pairs=Coverage(CoverageStatus.UNKNOWN, omitted_reason="differential_pair_inventory_not_in_capture_payload"),
    )
    board = Board(
        board_id, identity("capture_local_board", board_id), _unknown("native_pcb_document_identity_not_captured"),
        (schematic_id,), (), tuple(components), nets, (), (), (), (), tuple(markers), (),
        board_coverage, (root_evidence,), unassigned_pads=tuple(unassigned), differential_pairs=(),
    )
    project = Project(
        project_id, identity("project", project_native_id), _unknown("project_title_not_captured"),
        (board,), (schematic,), (), (), (),
        {"boards": _coverage(1, "single_capture_not_full_project_inventory"),
         "schematics": _coverage(1, "single_capture_not_full_project_inventory"),
         "symbols": _unread("library_definitions_not_captured"),
         "devices": _unread("library_definitions_not_captured"),
         "footprints": _unread("library_definitions_not_captured")}, (root_evidence,),
    )
    return build_ir(project, AdapterVersion(ADAPTER_ID, editor_version))
