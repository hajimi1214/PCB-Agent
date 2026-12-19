"""Convert the supported KiCad PCB file subset to typed PCB-IR V1 facts."""
from __future__ import annotations

from decimal import Decimal, InvalidOperation
import hashlib
import json
from typing import Any

from pcb_agent.adapters.kicad.pcb_import import parse_kicad_pcb
from pcb_agent.core.model import EvidenceStatus
from pcb_agent.core.pcb_ir_v1 import (
    AdapterVersion, Board, BoardPrimitive, Component, Constraint, CoordinateFrame,
    Coverage, CoverageStatus, EvidenceRef, Fact, FrameKind, Geometry, Handedness,
    Layer, LengthUnit, Net, NetMember, NetMemberKind, NetReference, NativeIdentity,
    PadShape, PcbProjectIRV1, PhysicalPad, Point2D, PrimitiveKind, Project, Quantity,
    ShapeKind, UnassignedPad, build_ir,
)


ADAPTER_ID = "kicad-pcb-import"
_SHAPES = {
    "rect": ShapeKind.RECTANGLE,
    "circle": ShapeKind.CIRCLE,
    "oval": ShapeKind.OVAL,
}


def _unknown(reason: str) -> Fact[Any]:
    return Fact(EvidenceStatus.UNKNOWN, limitation_codes=(reason,))


def _partial(observed: int, reason: str, expected: int | None = None) -> Coverage:
    return Coverage(CoverageStatus.PARTIAL, expected=expected, observed=observed, omitted_reason=reason)


def _decimal(value: object) -> Decimal | None:
    if not isinstance(value, str):
        return None
    try:
        parsed = Decimal(value)
    except InvalidOperation:
        return None
    return parsed if parsed.is_finite() else None


def _source_form_index(row: dict, key: str) -> int:
    value = row.get(key)
    if not isinstance(value, int) or isinstance(value, bool) or value < 0:
        raise ValueError("kicad_source_form_index_missing")
    return value


def _form_path(index: int, field: str | None = None) -> str:
    path = f"/kicad_pcb/forms/{index}"
    return path if field is None else f"{path}/{field}"


def _pad_path(row: dict, field: str | None = None) -> str:
    footprint_index = _source_form_index(row, "source_footprint_form_index")
    pad_index = _source_form_index(row, "source_pad_index")
    path = f"{_form_path(footprint_index)}/pad[{pad_index}]"
    return path if field is None else f"{path}/{field}"


def parse_kicad_pcb_to_ir(source: bytes, *, editor_version: str = "unknown") -> PcbProjectIRV1:
    """Build an explicitly partial EDA-independent model from the same source bytes.

    The file hash supplies local identities, not an authenticated project ID.
    Unsupported transforms, schematic data, connectivity and rules stay unknown.
    """
    report = parse_kicad_pcb(source)
    digest = hashlib.sha256(source).hexdigest()
    if not isinstance(editor_version, str) or not editor_version:
        raise ValueError("kicad_editor_version_required")
    preview = report.get("preview")
    if not isinstance(preview, dict):
        raise ValueError("kicad_preview_required")
    unit_name = preview.get("unit")
    if unit_name != "mm":
        raise ValueError("kicad_preview_unit_unsupported")

    source_identity = NativeIdentity(ADAPTER_ID, "pcb_file", f"sha256:{digest}")
    project_identity = NativeIdentity(ADAPTER_ID, "project_file", f"sha256:{digest}")
    board_identity = NativeIdentity(ADAPTER_ID, "board_file", f"sha256:{digest}")
    project_id = f"kicad-project:{digest[:16]}"
    board_id = f"kicad-board:{digest[:16]}"
    board_frame_id = f"{board_id}:board"
    capture_id = f"kicad-file:{digest}"

    def evidence(path: str, native_object_id: str | None = None) -> EvidenceRef:
        return EvidenceRef(digest, ADAPTER_ID, editor_version, capture_id, source_identity, path,
                           native_object_id)

    root_evidence = evidence("/kicad_pcb")

    def observed(value: Any, path: str, native_object_id: str | None = None) -> Fact[Any]:
        return Fact(EvidenceStatus.OBSERVED, value, (evidence(path, native_object_id),))

    def scalar_count(section: str) -> int | None:
        inventory = report.get("inventory")
        entry = inventory.get(section) if isinstance(inventory, dict) else None
        count = entry.get("count") if isinstance(entry, dict) else None
        return count if isinstance(count, int) and not isinstance(count, bool) and count >= 0 else None

    def rows(key: str) -> list[dict]:
        value = preview.get(key)
        return [row for row in value if isinstance(row, dict)] if isinstance(value, list) else []

    footprints = rows("footprints")
    pads = rows("pads")
    segments = rows("segments")
    vias = rows("vias")
    outlines = rows("outlines")
    board_frame = CoordinateFrame(
        board_frame_id, FrameKind.BOARD, LengthUnit.MM, _unknown("board_axis_handedness_not_normalized"),
        evidence_refs=(root_evidence,),
    )

    # Layer names are retained in an adapter namespace; this does not claim a
    # crosswalk to another editor's layer IDs or describe physical stackup.
    layer_names: set[str] = set()
    layer_paths: dict[str, list[str]] = {}
    for pad in pads:
        if isinstance(pad.get("layers"), list):
            for index, value in enumerate(pad["layers"]):
                if isinstance(value, str) and value and "*" not in value:
                    layer_names.add(value)
                    layer_paths.setdefault(value, []).append(_pad_path(pad, f"layers/{index}"))
    for segment in segments:
        name = segment.get("layer")
        if isinstance(name, str) and name:
            layer_names.add(name)
            layer_paths.setdefault(name, []).append(
                _form_path(_source_form_index(segment, "source_form_index"), "layer"))
    for via in vias:
        if isinstance(via.get("layers"), list):
            for index, value in enumerate(via["layers"]):
                if isinstance(value, str) and value and "*" not in value:
                    layer_names.add(value)
                    layer_paths.setdefault(value, []).append(
                        _form_path(_source_form_index(via, "source_form_index"), f"layers/{index}"))
    if outlines:
        layer_names.add("Edge.Cuts")
        for outline in outlines:
            layer_paths.setdefault("Edge.Cuts", []).append(
                _form_path(_source_form_index(outline, "source_form_index"), "layer"))
    layer_ids = {name: f"kicad-layer:{name}" for name in sorted(layer_names)}
    layers = tuple(Layer(
        layer_ids[name], observed(name, layer_paths[name][0]),
        _unknown("layer_kind_not_mapped"), _unknown("layer_copper_semantics_not_mapped"),
        _unknown("layer_enabled_state_not_captured"), observed(board_frame_id, "/kicad_pcb"),
        tuple(evidence(path) for path in layer_paths[name]),
    ) for name in sorted(layer_names))

    component_specs: list[tuple[str, dict, str, int]] = []
    component_by_source_form: dict[int, str] = {}
    frames: list[CoordinateFrame] = [board_frame]
    for index, footprint in enumerate(footprints):
        source_index = _source_form_index(footprint, "source_form_index")
        component_id = f"{board_id}:footprint:{source_index}"
        frame_id = f"{component_id}:local"
        component_by_source_form[source_index] = component_id
        component_specs.append((component_id, footprint, frame_id, source_index))
        frames.append(CoordinateFrame(
            frame_id, FrameKind.FOOTPRINT_LOCAL, LengthUnit.MM,
            _unknown("footprint_local_handedness_not_normalized"), board_frame_id,
            _unknown("footprint_pose_transform_not_computed"),
            (evidence(_form_path(source_index)),),
        ))

    net_rows = preview.get("net_inventory")
    net_rows = [row for row in net_rows if isinstance(row, dict)] if isinstance(net_rows, list) else []
    net_by_code: dict[str, tuple[str, str, str, str]] = {}
    for row in net_rows:
        code, native_id, name = row.get("net_code"), row.get("native_id"), row.get("declared_name")
        identity = code if isinstance(code, str) and code != "0" else native_id
        if row.get("status") != "observed" or not isinstance(identity, str) or not isinstance(name, str):
            continue
        net_id = f"kicad-net:{identity}"
        net_path = row.get("source_path") if isinstance(row.get("source_path"), str) else \
            _form_path(_source_form_index(row, "source_form_index"))
        net_by_code[identity] = (net_id, name, net_path, code if isinstance(code, str) else "")

    pads_by_component: dict[str, list[PhysicalPad]] = {row[0]: [] for row in component_specs}
    unassigned_pads = []
    net_members: dict[str, list[NetMember]] = {row[0]: [] for row in net_by_code.values()}
    for index, row in enumerate(pads):
        source_footprint_index = _source_form_index(row, "source_footprint_form_index")
        source_pad_index = _source_form_index(row, "source_pad_index")
        source_path = _pad_path(row)
        pad_id = f"{board_id}:pad:{source_footprint_index}:{source_pad_index}"
        reference = row.get("reference")
        owner = component_by_source_form.get(source_footprint_index)
        frame_id = next((spec[2] for spec in component_specs if spec[0] == owner), None)
        if frame_id is None:
            frame_id = f"{board_id}:unassigned-pad:{source_footprint_index}:{source_pad_index}:local"
            frames.append(CoordinateFrame(
                frame_id, FrameKind.FOOTPRINT_LOCAL, LengthUnit.MM,
                _unknown("unassigned_footprint_frame_handedness_unknown"), board_frame_id,
                _unknown("unassigned_footprint_pose_unavailable"),
                (evidence(source_path),),
            ))

        at = row.get("at") if isinstance(row.get("at"), dict) else None
        x, y = (_decimal(at.get("x")), _decimal(at.get("y"))) if at is not None else (None, None)
        local_position = observed(Point2D(Quantity(x, LengthUnit.MM), Quantity(y, LengthUnit.MM), frame_id),
                                 f"{source_path}/at") if x is not None and y is not None \
            else _unknown("pad_local_position_missing_or_invalid")

        size = row.get("size") if isinstance(row.get("size"), dict) else None
        width = _decimal(size.get("x")) if size else None
        height = _decimal(size.get("y")) if size else None
        shape_name = row.get("shape") if isinstance(row.get("shape"), str) else None
        shape_kind = _SHAPES.get(shape_name) if shape_name else None
        pad_type = row.get("type")
        is_smd = pad_type == "smd"
        drill = row.get("drill") if isinstance(row.get("drill"), dict) else None
        round_drill = (pad_type in {"thru_hole", "np_thru_hole"} and drill is not None and drill.get("kind") == "ROUND" and
                       isinstance(drill.get("diameter"), str) and drill.get("unit") == "mm")
        if pad_type in {"thru_hole", "np_thru_hole"} and round_drill:
            hole_diameter = observed(
                Quantity(Decimal(drill["diameter"]), LengthUnit.MM),
                f"{source_path}/drill",
            )
        elif is_smd:
            hole_diameter = _unknown("native_pad_hole_not_applicable")
        elif row.get("drill_reason"):
            hole_diameter = _unknown(row["drill_reason"])
        else:
            hole_diameter = _unknown("pad_hole_diameter_not_observed")
        if round_drill:
            native_hole_json = json.dumps(["ROUND", drill["diameter"]], separators=(",", ":"))
            native_hole_unit = "mm"
        elif is_smd:
            native_hole_json = "null"
            native_hole_unit = None
        else:
            native_hole_json = json.dumps(drill, sort_keys=True, separators=(",", ":")) if drill else "null"
            native_hole_unit = None
        shape = PadShape(
            observed(shape_kind, f"{source_path}/shape") if shape_kind is not None
            else observed(ShapeKind.UNKNOWN, f"{source_path}/shape"),
            observed(Quantity(width, LengthUnit.MM), f"{source_path}/size/x")
            if width is not None else _unknown("pad_width_not_observed"),
            observed(Quantity(height, LengthUnit.MM), f"{source_path}/size/y")
            if height is not None else _unknown("pad_height_not_observed"),
            _unknown("pad_corner_radius_not_captured"),
            hole_diameter,
            observed({"native_hole_json": native_hole_json,
                      **({"native_hole_unit": native_hole_unit} if native_hole_unit else {}),
                      "source_shape": shape_name, "source_pad_type": row.get("type")},
                     source_path),
        )

        declared_net = row.get("declared_net") if isinstance(row.get("declared_net"), dict) else {}
        net_code, net_name = declared_net.get("code"), declared_net.get("name")
        net_identity = declared_net.get("native_id") or net_code
        if declared_net.get("status") == "observed" and net_code == "0" and net_name == "":
            net_fact = observed(NetReference(None), f"{source_path}/net")
        elif net_identity in net_by_code and net_by_code[net_identity][1] == net_name \
                and declared_net.get("status") == "observed":
            net_fact = observed(NetReference(net_by_code[net_identity][0]),
                                f"{source_path}/net")
        else:
            net_fact = _unknown("pad_net_unknown_or_declaration_conflict")

        raw_layers = row.get("layers")
        if isinstance(raw_layers, list) and raw_layers and all(isinstance(name, str) and name in layer_ids
                                                               for name in raw_layers):
            layer_fact = observed(tuple(layer_ids[name] for name in raw_layers),
                                  f"{source_path}/layers")
        else:
            layer_fact = _unknown("pad_layer_selector_missing_or_not_crosswalked")

        if pad_type == "thru_hole":
            plated = observed(True, f"{source_path}/type")
        elif pad_type == "np_thru_hole":
            plated = observed(False, f"{source_path}/type")
        elif pad_type == "smd":
            plated = observed(False, f"{source_path}/type")
        else:
            plated = _unknown("pad_plating_not_explicit_for_type")
        centered_hole_offset_x = centered_hole_offset_y = None
        if pad_type in {"thru_hole", "np_thru_hole"} and round_drill:
            centered_hole_offset_x = Fact(
                EvidenceStatus.DERIVED, Decimal(0),
                (evidence(f"{source_path}/hole_offset_x", pad_id),),
                ("kicad_round_drill_form_is_centered",),
            )
            centered_hole_offset_y = Fact(
                EvidenceStatus.DERIVED, Decimal(0),
                (evidence(f"{source_path}/hole_offset_y", pad_id),),
                ("kicad_round_drill_form_is_centered",),
            )
        pad = PhysicalPad(
            pad_id,
            observed(row["number"], f"{source_path}/number")
            if isinstance(row.get("number"), str) else _unknown("pad_number_not_observed"),
            local_position, _unknown("pad_angle_convention_not_confirmed"),
            _unknown("pad_mirroring_not_normalized"), shape, net_fact, layer_fact, plated,
            (evidence(source_path, pad_id),),
            raw_hole_offset_x=centered_hole_offset_x,
            raw_hole_offset_y=centered_hole_offset_y,
            native_pose_json=observed(json.dumps({"at": at, "angle": row.get("angle"),
                                                  "position_frame": "footprint_local",
                                                  "source_shape": shape_name}, sort_keys=True),
                                      source_path),
        )
        if owner is not None:
            pads_by_component[owner].append(pad)
            if net_fact.value is not None and net_fact.value.net_id in net_members:
                net_members[net_fact.value.net_id].append(NetMember(
                    NetMemberKind.PHYSICAL_PAD, owner, pad_id,
                    (evidence(f"{source_path}/net", pad_id),),
                ))
        else:
            owner_fact = observed(reference, _form_path(source_footprint_index)) \
                if isinstance(reference, str) else _unknown("pad_owner_reference_missing")
            unassigned_pads.append(UnassignedPad(
                pad, owner_fact, _unknown("footprint_instance_not_in_component_preview")))

    components: list[Component] = []
    for component_id, footprint, frame_id, source_index in component_specs:
        reference = footprint.get("reference")
        pose = {key: footprint.get(key) for key in ("at", "angle", "side")}
        source_path = _form_path(source_index)
        components.append(Component(
            component_id, NativeIdentity(ADAPTER_ID, "footprint_instance", f"{digest}:{source_index}"),
            observed(reference, source_path)
            if isinstance(reference, str) else _unknown("footprint_reference_not_observed"),
            _unknown("schematic_component_identity_not_in_pcb_file"),
            _unknown("symbol_definition_not_in_pcb_file"), _unknown("device_definition_not_in_pcb_file"),
            _unknown("footprint_library_identity_not_resolved"), _unknown("component_pose_not_normalized"),
            _unknown("component_lock_state_not_captured"), _unknown("component_fixed_state_not_captured"),
            (), tuple(pads_by_component[component_id]),
            {"pins": Coverage(CoverageStatus.UNKNOWN, observed=0, omitted_reason="logical_pins_not_in_pcb_file"),
             "pads": _partial(len(pads_by_component[component_id]), "ambiguous_or_missing_footprint_ownership")},
            (evidence(source_path),),
            native_pose_json=observed(json.dumps(pose, sort_keys=True), source_path),
        ))

    nets = tuple(Net(
        net_id, NativeIdentity(ADAPTER_ID, "net_code" if code else "net_name", code or identity),
        observed(name, f"{source_path}/name"),
        tuple(net_members[net_id]),
        _partial(len(net_members[net_id]), "membership_is_source_declared_pad_only_no_copper_connectivity"),
        (evidence(source_path),),
    ) for identity, (net_id, name, source_path, code) in sorted(
        net_by_code.items(), key=lambda item: (0, int(item[0])) if item[1][3] else (1, item[0])))

    primitives: list[BoardPrimitive] = []

    def board_point(point: object) -> Point2D | None:
        if not isinstance(point, dict):
            return None
        x, y = _decimal(point.get("x")), _decimal(point.get("y"))
        if x is None or y is None:
            return None
        return Point2D(Quantity(x, LengthUnit.MM), Quantity(y, LengthUnit.MM), board_frame_id)

    def primitive_net(row: dict, source_path: str) -> Fact[NetReference]:
        declaration = row.get("declared_net") if isinstance(row.get("declared_net"), dict) else {}
        code, name, status = declaration.get("code"), declaration.get("name"), declaration.get("status")
        if status == "unconnected" and code == "0" and name == "":
            return observed(NetReference(None), f"{source_path}/net")
        identity = declaration.get("native_id") or code
        if status == "observed" and isinstance(identity, str) and isinstance(name, str) \
                and identity in net_by_code and net_by_code[identity][1] == name:
            return observed(NetReference(net_by_code[identity][0]), f"{source_path}/net")
        return _unknown(declaration.get("reason") if isinstance(declaration.get("reason"), str)
                        else "primitive_net_unknown_or_declaration_conflict")

    def add_segment(row: dict, kind: PrimitiveKind, source_path: str, index: int, layer_name: str) -> None:
        start, end = board_point(row.get("start")), board_point(row.get("end"))
        if start is None or end is None or layer_name not in layer_ids:
            return
        primitive_id = f"{board_id}:{kind.value}:{index}"
        width = _decimal(row.get("width"))
        geometry = Geometry(ShapeKind.SEGMENT, board_frame_id, (start, end),
                            width=observed(Quantity(width, LengthUnit.MM), source_path + "/width")
                            if width is not None and width > 0 else _unknown("segment_width_missing_or_invalid"))
        net_fact = primitive_net(row, source_path) if kind == PrimitiveKind.TRACK \
            else _unknown("board_outline_has_no_net_assignment")
        primitives.append(BoardPrimitive(
            primitive_id, kind, observed(geometry, source_path), observed((layer_ids[layer_name],), source_path + "/layer"),
            net_fact, (evidence(source_path, primitive_id),),
        ))

    for row in segments:
        layer_name = row.get("layer")
        if isinstance(layer_name, str):
            source_index = _source_form_index(row, "source_form_index")
            add_segment(row, PrimitiveKind.TRACK, _form_path(source_index), source_index, layer_name)
    for row in outlines:
        source_index = _source_form_index(row, "source_form_index")
        add_segment(row, PrimitiveKind.BOARD_OUTLINE, _form_path(source_index), source_index, "Edge.Cuts")
    for row in vias:
        source_index = _source_form_index(row, "source_form_index")
        source_path = _form_path(source_index)
        center = board_point(row.get("center"))
        diameter = _decimal(row.get("diameter"))
        if center is None or diameter is None or diameter <= 0:
            continue
        raw_layers = row.get("layers")
        if isinstance(raw_layers, list) and raw_layers and all(isinstance(name, str) and name in layer_ids
                                                               for name in raw_layers):
            via_layers = observed(tuple(layer_ids[name] for name in raw_layers), f"{source_path}/layers")
        else:
            via_layers = _unknown("via_layers_missing_or_wildcard")
        primitive_id = f"{board_id}:via:{source_index}"
        geometry = Geometry(ShapeKind.VIA, board_frame_id, center=observed(center, f"{source_path}/at"),
                            radius=Fact(EvidenceStatus.DERIVED,
                                        Quantity(diameter / 2, LengthUnit.MM),
                                        (evidence(f"{source_path}/size"),)))
        primitives.append(BoardPrimitive(
            primitive_id, PrimitiveKind.VIA, observed(geometry, source_path), via_layers,
            primitive_net(row, source_path),
            (evidence(source_path, primitive_id),),
            native_geometry_json=observed(json.dumps({
                "diameter": row["diameter"], "drill": row.get("drill"), "unit": "mm",
                "drill_status": "observed" if row.get("drill") is not None else "unknown",
            }, sort_keys=True), source_path),
        ))

    pad_count = scalar_count("pads")
    net_count = scalar_count("nets")
    footprint_count = scalar_count("footprints")
    board = Board(
        board_id, board_identity, observed(source_identity, "/kicad_pcb"), (), tuple(frames),
        tuple(components), nets, layers, (), tuple(primitives), (), (), (),
        {
            "frames": _partial(len(frames), "local_transforms_or_omitted_frames_unavailable"),
            "components": _partial(len(components), "footprint_subset_with_observed_reference_and_position", footprint_count),
            "nets": _partial(len(nets), "unconnected_unknown_or_conflicting_net_declarations_not_mapped", net_count),
            "layers": _partial(len(layers), "used_layer_names_only_not_full_layer_inventory"),
            "stackup": Coverage(CoverageStatus.UNKNOWN, observed=0, omitted_reason="physical_stackup_not_in_import_subset"),
            "primitives": _partial(len(primitives), "only_supported_lines_and_vias_are_mapped"),
            "bindings": Coverage(CoverageStatus.UNKNOWN, observed=0, omitted_reason="schematic_pin_pad_binding_not_in_pcb_file"),
            "no_connects": Coverage(CoverageStatus.UNKNOWN, observed=0, omitted_reason="schematic_no_connects_not_in_pcb_file"),
            "constraints": Coverage(CoverageStatus.UNKNOWN, observed=0, omitted_reason="design_rules_not_imported"),
            "pads": Coverage(CoverageStatus.COMPLETE, expected=pad_count, observed=len(pads))
            if pad_count == len(pads) else _partial(len(pads), "pad_count_mismatch_or_unknown", pad_count),
        },
        (root_evidence,), unassigned_pads=tuple(unassigned_pads),
    )
    project = Project(
        project_id, project_identity, _unknown("project_title_not_present_in_pcb_file"), (board,), (), (), (), (),
        {
            "boards": _partial(1, "single_pcb_file_not_project_board_inventory"),
            "schematics": Coverage(CoverageStatus.UNKNOWN, observed=0, omitted_reason="schematic_not_in_pcb_file"),
            "symbols": Coverage(CoverageStatus.UNKNOWN, observed=0, omitted_reason="symbol_libraries_not_imported"),
            "devices": Coverage(CoverageStatus.UNKNOWN, observed=0, omitted_reason="device_libraries_not_imported"),
            "footprints": Coverage(CoverageStatus.UNKNOWN, observed=0, omitted_reason="footprint_definitions_not_imported"),
        },
        (root_evidence,),
    )
    return build_ir(project, AdapterVersion(ADAPTER_ID, editor_version))
