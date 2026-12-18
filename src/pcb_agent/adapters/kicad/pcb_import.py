"""Bounded, read-only preview import for KiCad PCB S-expressions.

This module preserves only facts that are directly represented by the input
syntax. Its preview is a small file-coordinate illustration, not PCB-IR, DRC,
connectivity analysis, or evidence that an EDA application opened the file.
"""
from __future__ import annotations

from dataclasses import dataclass
from decimal import Decimal, InvalidOperation
import hashlib
from pathlib import Path
from typing import Iterator, TypeAlias


SCHEMA_VERSION = "pcb-agent-kicad-pcb-import/2"
MAX_INPUT_BYTES = 32 * 1024 * 1024
MAX_NODES = 250_000
MAX_DEPTH = 128
MAX_TOKEN_CHARS = 1_000_000
MAX_NUMBER_DIGITS = 128
MAX_ABS_EXPONENT = 4096

_Token: TypeAlias = tuple[str, str]
_Node: TypeAlias = _Token | list["_Node"]


class KicadPcbImportError(ValueError):
    """A safe, stable error for malformed or oversized KiCad input."""

    def __init__(self, code: str):
        self.code = code
        super().__init__(code)


def _tokens(source: str) -> Iterator[_Token]:
    index = 0
    length = len(source)
    while index < length:
        char = source[index]
        if char.isspace():
            index += 1
            continue
        if char == ";":
            newline = source.find("\n", index + 1)
            index = length if newline < 0 else newline + 1
            continue
        if char == "(":
            index += 1
            yield ("open", char)
            continue
        if char == ")":
            index += 1
            yield ("close", char)
            continue
        if char == '"':
            index += 1
            value: list[str] = []
            while index < length:
                char = source[index]
                index += 1
                if char == '"':
                    yield ("string", "".join(value))
                    break
                if char == "\\":
                    if index >= length:
                        raise KicadPcbImportError("sexpr_syntax_error")
                    # KiCad strings escape quotes and backslashes. Preserve the
                    # escaped character literally; this preview does not
                    # interpret text formatting or other string semantics.
                    value.append(source[index])
                    index += 1
                else:
                    value.append(char)
                if len(value) > MAX_TOKEN_CHARS:
                    raise KicadPcbImportError("sexpr_token_limit_exceeded")
            else:
                raise KicadPcbImportError("sexpr_syntax_error")
            continue

        start = index
        while index < length and not source[index].isspace() and source[index] not in "();":
            index += 1
        if index == start:
            raise KicadPcbImportError("sexpr_syntax_error")
        if index - start > MAX_TOKEN_CHARS:
            raise KicadPcbImportError("sexpr_token_limit_exceeded")
        yield ("atom", source[start:index])


@dataclass
class _Parser:
    source: str
    nodes_seen: int = 0

    def __post_init__(self) -> None:
        self._iterator = iter(_tokens(self.source))
        self._lookahead: _Token | None = None
        self._has_lookahead = False

    def _peek(self) -> _Token | None:
        if not self._has_lookahead:
            self._lookahead = next(self._iterator, None)
            self._has_lookahead = True
        return self._lookahead

    def _take(self) -> _Token | None:
        token = self._peek()
        self._lookahead = None
        self._has_lookahead = False
        return token

    def _count_node(self) -> None:
        self.nodes_seen += 1
        if self.nodes_seen > MAX_NODES:
            raise KicadPcbImportError("sexpr_node_limit_exceeded")

    def _value(self, depth: int) -> _Node:
        token = self._peek()
        if token is None:
            raise KicadPcbImportError("sexpr_syntax_error")
        if token[0] == "close":
            raise KicadPcbImportError("sexpr_syntax_error")
        if token[0] == "open":
            return self._list(depth)
        self._count_node()
        value = self._take()
        assert value is not None
        return value

    def _list(self, depth: int) -> list[_Node]:
        if depth > MAX_DEPTH:
            raise KicadPcbImportError("sexpr_depth_limit_exceeded")
        self._count_node()
        self._take()  # opening parenthesis
        result: list[_Node] = []
        while True:
            token = self._peek()
            if token is None:
                raise KicadPcbImportError("sexpr_syntax_error")
            if token[0] == "close":
                self._take()
                return result
            result.append(self._value(depth + 1))

    def parse(self) -> _Node:
        token = self._peek()
        if token is None or token[0] != "open":
            raise KicadPcbImportError("sexpr_root_invalid")
        root = self._list(1)
        if self._peek() is not None:
            raise KicadPcbImportError("sexpr_trailing_data")
        return root


def _tag(node: _Node) -> str | None:
    if isinstance(node, list) and node and isinstance(node[0], tuple) and node[0][0] == "atom":
        return node[0][1]
    return None


def _forms(node: list[_Node], tag: str) -> list[list[_Node]]:
    return [child for child in node[1:] if isinstance(child, list) and _tag(child) == tag]


def _scalar(node: _Node) -> str | None:
    if isinstance(node, tuple) and node[0] in {"atom", "string"}:
        return node[1]
    return None


def _field(node: list[_Node], tag: str) -> list[_Node] | None:
    matches = _forms(node, tag)
    return matches[0] if len(matches) == 1 else None


def _decimal(value: _Node) -> Decimal | None:
    if not isinstance(value, tuple) or value[0] != "atom":
        return None
    try:
        result = Decimal(value[1])
    except InvalidOperation:
        return None
    parts = result.as_tuple()
    if (not result.is_finite() or len(parts.digits) > MAX_NUMBER_DIGITS or
            abs(parts.exponent) > MAX_ABS_EXPONENT):
        return None
    return result


def _decimal_text(value: Decimal) -> str:
    if value == 0:
        return "0"
    # Avoid Decimal.normalize(), which can round values using the active
    # decimal context when the source has more significant digits.
    text = format(value, "f")
    if "." in text:
        text = text.rstrip("0").rstrip(".")
    if len(text) > 8192:
        raise KicadPcbImportError("numeric_value_limit_exceeded")
    return text


def _point(field: list[_Node] | None, *, allow_angle: bool = False) -> tuple[Decimal, Decimal] | None:
    if field is None:
        return None
    values = field[1:]
    valid_lengths = {2, 3} if allow_angle else {2}
    if len(values) not in valid_lengths:
        return None
    x, y = _decimal(values[0]), _decimal(values[1])
    if x is None or y is None:
        return None
    return x, y


def _layer(node: list[_Node] | None) -> str | None:
    if node is None or len(node) != 2:
        return None
    return _scalar(node[1])


def _inventory(count: int | None, reason: str | None = None) -> dict:
    result = {"count": count, "unknown": count is None}
    if reason is not None:
        result["reason"] = reason
    return result


def _reference(footprint: list[_Node]) -> str | None:
    properties: list[str] = []
    for prop in _forms(footprint, "property"):
        if len(prop) >= 3 and _scalar(prop[1]) == "Reference":
            value = prop[2]
            if isinstance(value, tuple) and value[0] == "string":
                properties.append(value[1])
    if properties:
        return properties[0] if len(properties) == 1 else None

    text_refs: list[str] = []
    for text in _forms(footprint, "fp_text"):
        if len(text) >= 3 and _scalar(text[1]) == "reference":
            value = text[2]
            if isinstance(value, tuple) and value[0] == "string":
                text_refs.append(value[1])
    return text_refs[0] if len(text_refs) == 1 else None


def _outline_inventory(forms: list[list[_Node]]) -> tuple[int | None, str | None]:
    known_lines = 0
    unsupported = False
    found_edge_cuts = False
    geometry_tags = {"gr_line", "gr_rect", "gr_arc", "gr_circle", "gr_poly", "gr_curve", "gr_bbox", "segment", "arc"}
    for form in forms:
        tag = _tag(form)
        if tag not in geometry_tags:
            continue
        layer = _layer(_field(form, "layer"))
        if layer is None:
            unsupported = True
            continue
        if layer != "Edge.Cuts":
            continue
        found_edge_cuts = True
        if tag in {"gr_line", "segment"}:
            if _point(_field(form, "start")) is None or _point(_field(form, "end")) is None:
                unsupported = True
            else:
                known_lines += 1
        else:
            unsupported = True
    if unsupported:
        return None, "unsupported_edge_cuts_primitive"
    if not found_edge_cuts:
        return None, "edge_cuts_not_found"
    return known_lines, None


def _net_code(node: _Node | None) -> int | None:
    if not isinstance(node, tuple) or node[0] != "atom":
        return None
    value = _scalar(node) if node is not None else None
    if value is None or not value.isascii() or not value.isdigit() or len(value) > 20:
        return None
    return int(value)


def _net_name(node: _Node | None) -> str | None:
    return node[1] if isinstance(node, tuple) and node[0] == "string" else None


def _declared_net_inventory(forms: list[list[_Node]], footprints: list[list[_Node]],
                            segments: list[list[_Node]], arcs: list[list[_Node]],
                            vias: list[list[_Node]], zones: list[list[_Node]],
                            source_form_indexes: dict[int, int]) -> list[dict]:
    declarations: dict[int, list[str]] = {}
    declaration_indexes: dict[int, list[int]] = {}
    invalid_codes: set[int] = set()
    invalid_declaration = False
    for form in forms:
        if _tag(form) != "net":
            continue
        code = _net_code(form[1]) if len(form) > 1 else None
        name = _scalar(form[2]) if len(form) == 3 else None
        if code is None or name is None:
            invalid_declaration = True
            if code is not None:
                invalid_codes.add(code)
            continue
        declarations.setdefault(code, []).append(name)
        declaration_indexes.setdefault(code, []).append(source_form_indexes[id(form)])

    objects: list[tuple[list[_Node], str | None, str]] = []
    for footprint in footprints:
        footprint_index = source_form_indexes[id(footprint)]
        objects.extend((pad, "pad_count", f"/kicad_pcb/forms/{footprint_index}/pad[{index}]/net/1")
                       for index, pad in enumerate(_forms(footprint, "pad")))
    objects.extend((segment, "track_segment_count", f"/kicad_pcb/forms/{source_form_indexes[id(segment)]}/net/1")
                   for segment in segments)
    objects.extend((arc, "track_arc_count", f"/kicad_pcb/forms/{source_form_indexes[id(arc)]}/net/1")
                   for arc in arcs)
    objects.extend((via, "via_count", f"/kicad_pcb/forms/{source_form_indexes[id(via)]}/net/1")
                   for via in vias)
    objects.extend((zone, None, f"/kicad_pcb/forms/{source_form_indexes[id(zone)]}/net/1") for zone in zones)

    # KiCad 10 uses name-only `(net "NAME")` references instead of a numeric table.
    name_sources: dict[str, str] = {}
    for obj, _counter, source_path in objects:
        net_forms = _forms(obj, "net")
        if len(net_forms) == 1 and len(net_forms[0]) == 2:
            name = _net_name(net_forms[0][1])
            if name:
                name_sources.setdefault(name, source_path)

    for code, names in declarations.items():
        if len(names) != 1:
            invalid_codes.add(code)

    counts = {
        code: {"pad_count": 0, "track_segment_count": 0, "track_arc_count": 0, "via_count": 0}
        for code, names in declarations.items() if len(names) == 1 and code not in invalid_codes
    }
    unknown_codes: set[int] = set()
    unknown_assignment_counts = {
        "pad_count": 0, "track_segment_count": 0, "track_arc_count": 0, "via_count": 0,
    }
    for name in name_sources:
        counts[name] = {"pad_count": 0, "track_segment_count": 0, "track_arc_count": 0, "via_count": 0}

    for obj, counter, _source_path in objects:
        net_forms = _forms(obj, "net")
        if len(net_forms) != 1 or len(net_forms[0]) not in {2, 3}:
            if counter is not None:
                unknown_assignment_counts[counter] += 1
            continue
        net_form = net_forms[0]
        code = _net_code(net_form[1])
        inline_name = _scalar(net_form[2]) if len(net_form) == 3 else None
        if code is None and len(net_form) == 2:
            name = _net_name(net_form[1])
            if name in counts:
                if counter is not None:
                    counts[name][counter] += 1
            elif counter is not None:
                unknown_assignment_counts[counter] += 1
            continue
        if code is None or (len(net_form) == 3 and inline_name is None):
            if counter is not None:
                unknown_assignment_counts[counter] += 1
            continue
        names = declarations.get(code)
        if names is None:
            unknown_codes.add(code)
            continue
        if len(names) != 1 or code in invalid_codes:
            invalid_codes.add(code)
            counts.pop(code, None)
            continue
        if inline_name is not None and inline_name != names[0]:
            invalid_codes.add(code)
            counts.pop(code, None)
            continue
        if code in counts and counter is not None:
            counts[code][counter] += 1

    rows: list[dict] = []
    for code in sorted(code for code in counts if isinstance(code, int)):
        rows.append({
            "net_code": str(code), "declared_name": declarations[code][0], "status": "observed",
            "source_form_index": declaration_indexes[code][0],
            **counts[code],
        })
    for name in sorted(name_sources):
        rows.append({
            "net_code": None, "native_id": f"name:{name}", "declared_name": name, "status": "observed",
            "source_path": name_sources[name], **counts[name],
        })
    for code in sorted(invalid_codes | (unknown_codes - declarations.keys())):
        rows.append({
            "net_code": str(code), "declared_name": None, "status": "unknown",
            "pad_count": None, "track_segment_count": None, "track_arc_count": None, "via_count": None,
        })
    if invalid_declaration or any(unknown_assignment_counts.values()):
        unknown_counts = unknown_assignment_counts if any(unknown_assignment_counts.values()) else {
            "pad_count": None, "track_segment_count": None, "track_arc_count": None, "via_count": None,
        }
        rows.append({
            "net_code": None, "declared_name": None, "status": "unknown",
            **unknown_counts,
        })
    return rows


def _preview_declared_net(obj: list[_Node], declarations: dict[str, dict]) -> dict:
    net_forms = _forms(obj, "net")
    if len(net_forms) != 1 or len(net_forms[0]) not in {2, 3}:
        return {"code": None, "name": None, "status": "unknown", "reason": "net_assignment_missing_or_ambiguous"}
    form = net_forms[0]
    code = _net_code(form[1])
    inline_name = _scalar(form[2]) if len(form) == 3 else None
    if code is None and len(form) == 2:
        name = _net_name(form[1])
        native_id = f"name:{name}" if isinstance(name, str) and name else None
        declaration = declarations.get(native_id) if native_id else None
        if declaration is not None and declaration.get("status") == "observed":
            return {"code": None, "native_id": native_id, "name": name, "status": "observed"}
        return {"code": None, "name": None, "status": "unknown", "reason": "net_name_declaration_missing"}
    if code is None or (len(form) == 3 and inline_name is None):
        return {"code": None, "name": None, "status": "unknown", "reason": "net_assignment_invalid"}
    code_text = str(code)
    declaration = declarations.get(code_text)
    if declaration is None or declaration.get("status") != "observed":
        return {"code": code_text, "name": None, "status": "unknown", "reason": "net_declaration_missing_or_conflicting"}
    name = declaration.get("declared_name")
    if not isinstance(name, str) or (inline_name is not None and inline_name != name):
        return {"code": code_text, "name": None, "status": "unknown", "reason": "net_name_conflicts_with_declaration"}
    if code == 0:
        if name == "":
            return {"code": code_text, "name": name, "status": "unconnected"}
        return {"code": code_text, "name": None, "status": "unknown", "reason": "net_code_zero_has_nonempty_name"}
    return {"code": code_text, "name": name, "status": "observed"}


def parse_kicad_pcb(data: bytes) -> dict:
    """Parse bounded KiCad PCB bytes into an explicitly partial preview.

    Only native S-expression fields are used. The returned frame is the file's
    declared board coordinate frame; no transforms, pad poses, or connectivity
    conclusions are inferred.
    """
    if not isinstance(data, bytes):
        raise KicadPcbImportError("input_type_invalid")
    if len(data) > MAX_INPUT_BYTES:
        raise KicadPcbImportError("input_size_limit_exceeded")
    digest = hashlib.sha256(data).hexdigest()
    try:
        source = data.decode("utf-8-sig", errors="strict")
    except UnicodeDecodeError:
        raise KicadPcbImportError("input_encoding_invalid") from None

    root = _Parser(source).parse()
    if not isinstance(root, list) or not root or _tag(root) != "kicad_pcb":
        raise KicadPcbImportError("sexpr_root_invalid")
    forms = [child for child in root[1:] if isinstance(child, list)]
    source_form_indexes = {id(form): index for index, form in enumerate(forms)}

    footprints = [form for form in forms if _tag(form) == "footprint"]
    pads_count = sum(len(_forms(footprint, "pad")) for footprint in footprints)
    net_count = len([form for form in forms if _tag(form) == "net"])
    track_forms = [form for form in forms if _tag(form) in {"segment", "arc"}]
    segment_forms = [form for form in forms if _tag(form) == "segment"]
    arc_forms = [form for form in forms if _tag(form) == "arc"]
    via_forms = [form for form in forms if _tag(form) == "via"]
    zone_forms = [form for form in forms if _tag(form) == "zone"]
    outline_count, outline_reason = _outline_inventory(forms)

    limitations: list[str] = [
        "preview_is_an_illustrative_file_derived_subset_not_eda_validation",
        "no_pcb_ir_drc_connectivity_or_net_membership_claims",
        "primitive_net_assignments_are_source_declared_not_geometric_connectivity",
        "source_path_is_intentionally_omitted",
        "pad_geometry_is_footprint_local_not_transformed_to_board_coordinates",
        "pad_shape_is_recorded_but_not_rendered",
        "bounds_cover_preview_centers_and_endpoints_only_not_object_extents",
    ]

    preview_segments: list[dict] = []
    preview_outlines: list[dict] = []
    preview_vias: list[dict] = []
    preview_footprints: list[dict] = []
    preview_pads: list[dict] = []
    bound_points: list[tuple[Decimal, Decimal]] = []
    net_inventory = _declared_net_inventory(
        forms, footprints, segment_forms, arc_forms, via_forms, zone_forms, source_form_indexes,
    )
    net_count = len(net_inventory)
    declarations_by_code = {
        row["net_code"]: row for row in net_inventory
        if isinstance(row.get("net_code"), str)
    }
    declarations_by_code.update({
        row["native_id"]: row for row in net_inventory if isinstance(row.get("native_id"), str)
    })

    for form in forms:
        if _tag(form) not in {"gr_line", "segment"} or _layer(_field(form, "layer")) != "Edge.Cuts":
            continue
        start = _point(_field(form, "start"))
        end = _point(_field(form, "end"))
        if start is None or end is None:
            continue
        preview_outlines.append({
            "source_form_index": source_form_indexes[id(form)],
            "start": {"x": _decimal_text(start[0]), "y": _decimal_text(start[1])},
            "end": {"x": _decimal_text(end[0]), "y": _decimal_text(end[1])},
        })
        bound_points.extend((start, end))

    for segment in segment_forms:
        layer = _layer(_field(segment, "layer"))
        if layer not in {"F.Cu", "B.Cu"}:
            if layer is None:
                limitations.append("track_segment_with_unknown_layer_omitted")
            else:
                limitations.append("non_front_back_track_segment_omitted")
            continue
        start = _point(_field(segment, "start"))
        end = _point(_field(segment, "end"))
        if start is None or end is None:
            limitations.append("track_segment_with_unknown_coordinates_omitted")
            continue
        widths = _forms(segment, "width")
        width = _decimal(widths[0][1]) if len(widths) == 1 and len(widths[0]) == 2 else None
        preview_segments.append({
            "source_form_index": source_form_indexes[id(segment)],
            "start": {"x": _decimal_text(start[0]), "y": _decimal_text(start[1])},
            "end": {"x": _decimal_text(end[0]), "y": _decimal_text(end[1])},
            "layer": layer,
            "width": _decimal_text(width) if width is not None and width > 0 else None,
            "declared_net": _preview_declared_net(segment, declarations_by_code),
        })
        bound_points.extend((start, end))
    if any(_tag(track) == "arc" for track in track_forms):
        limitations.append("track_arcs_are_counted_but_not_previewed")

    for via in via_forms:
        at = _point(_field(via, "at"))
        size_field = _field(via, "size")
        diameter = _decimal(size_field[1]) if size_field is not None and len(size_field) == 2 else None
        layers_field = _field(via, "layers")
        layers = None if layers_field is None else [_scalar(value) for value in layers_field[1:]]
        if at is None or diameter is None or not layers or any(layer is None for layer in layers):
            limitations.append("via_with_incomplete_native_fields_omitted")
            continue
        center = {"x": _decimal_text(at[0]), "y": _decimal_text(at[1])}
        drills = _forms(via, "drill")
        drill = _decimal(drills[0][1]) if len(drills) == 1 and len(drills[0]) == 2 else None
        preview_vias.append({
            "source_form_index": source_form_indexes[id(via)],
            "center": center,
            "diameter": _decimal_text(diameter),
            "drill": _decimal_text(drill) if drill is not None and drill > 0 else None,
            "layers": layers,
            "declared_net": _preview_declared_net(via, declarations_by_code),
        })
        bound_points.append(at)

    for footprint in footprints:
        footprint_index = source_form_indexes[id(footprint)]
        reference = _reference(footprint)
        for pad_index, pad in enumerate(_forms(footprint, "pad")):
            number = _scalar(pad[1]) if len(pad) > 1 else None
            pad_type = _scalar(pad[2]) if len(pad) > 2 else None
            shape = _scalar(pad[3]) if len(pad) > 3 else None
            at_field = _field(pad, "at")
            at = _point(at_field, allow_angle=True)
            angle = None
            if at_field is not None and len(at_field) == 4:
                angle_value = _decimal(at_field[3])
                angle = _decimal_text(angle_value) if angle_value is not None else None
            size_field = _field(pad, "size")
            size = _point(size_field)
            drill_forms = _forms(pad, "drill")
            drill = None
            drill_reason = None
            if pad_type not in {"thru_hole", "np_thru_hole"} and drill_forms:
                drill_reason = "smd_pad_drill_conflict" if pad_type == "smd" else "pad_drill_not_applicable"
            elif len(drill_forms) == 1 and len(drill_forms[0]) >= 2:
                drill_form = drill_forms[0]
                if len(drill_form) == 2:
                    diameter = _decimal(drill_form[1])
                    if diameter is not None and diameter > 0:
                        drill = {"kind": "ROUND", "diameter": _decimal_text(diameter), "unit": "mm"}
                    else:
                        drill_reason = "pad_round_drill_invalid"
                elif len(drill_form) == 4 and _scalar(drill_form[1]) == "oval":
                    drill_reason = "pad_oval_drill_unsupported"
                else:
                    drill_reason = "pad_drill_geometry_unsupported"
            elif drill_forms:
                drill_reason = "pad_drill_geometry_unsupported"
            layers_field = _field(pad, "layers")
            layers = None if layers_field is None else [_scalar(value) for value in layers_field[1:]]
            net_field = _field(pad, "net")
            net_code = _scalar(net_field[1]) if net_field is not None and len(net_field) > 1 else None
            net_name = _scalar(net_field[2]) if net_field is not None and len(net_field) > 2 else None
            native_id = f"name:{net_code}" if net_field is not None and len(net_field) == 2 and \
                _net_name(net_field[1]) is not None else None
            net_known = (net_code is not None and net_name is not None) or native_id is not None
            net = {
                "code": net_code if native_id is None else None,
                **({"native_id": native_id} if native_id is not None else {}),
                "name": net_name if native_id is None else net_code,
                "status": "observed" if net_known else "unknown",
                "reason": None if net_known else "pad_net_field_missing_or_incomplete",
            }
            geometry_known = at is not None and size is not None and pad_type is not None and shape is not None
            preview_pad = {
                "source_footprint_form_index": footprint_index,
                "source_pad_index": pad_index,
                "reference": reference,
                "number": number,
                "type": pad_type,
                "shape": shape,
                "position_frame": "footprint_local",
                "at": None if at is None else {"x": _decimal_text(at[0]), "y": _decimal_text(at[1])},
                "angle": angle,
                "size": None if size is None else {"x": _decimal_text(size[0]), "y": _decimal_text(size[1])},
                "layers": layers,
                "declared_net": net,
                "geometry_status": "observed" if geometry_known else "unknown",
                "reason": None if geometry_known else "pad_local_geometry_incomplete",
            }
            if drill_forms:
                preview_pad["drill"] = drill
                preview_pad["drill_reason"] = drill_reason
            preview_pads.append(preview_pad)

        at_field = _field(footprint, "at")
        at = _point(at_field, allow_angle=True)
        if at is None or reference is None:
            limitations.append("footprint_with_unknown_reference_or_position_omitted")
            continue
        angle: str | None = None
        if at_field is not None and len(at_field) == 4:
            angle_value = _decimal(at_field[3])
            if angle_value is not None:
                angle = _decimal_text(angle_value)
            else:
                limitations.append("footprint_angle_unknown")
        else:
            limitations.append("footprint_angle_missing")
        layer = _layer(_field(footprint, "layer"))
        side = "front" if layer == "F.Cu" else "back" if layer == "B.Cu" else None
        if side is None:
            limitations.append("footprint_side_unknown")
        preview_footprints.append({
            "source_form_index": footprint_index,
            "reference": reference,
            "at": {"x": _decimal_text(at[0]), "y": _decimal_text(at[1])},
            "angle": angle,
            "side": side,
        })
        bound_points.append(at)

    if zone_forms:
        limitations.append("zones_are_counted_but_their_geometry_is_not_previewed")
    if outline_reason:
        limitations.append("board_outline_segments_unknown_due_to_unsupported_edge_cuts_geometry")

    bounds = None
    if bound_points:
        xs, ys = [point[0] for point in bound_points], [point[1] for point in bound_points]
        bounds = {
            "min_x": _decimal_text(min(xs)),
            "min_y": _decimal_text(min(ys)),
            "max_x": _decimal_text(max(xs)),
            "max_y": _decimal_text(max(ys)),
        }

    # Keep the returned limitation list stable and concise when multiple
    # objects share the same unsupported condition.
    limitations = list(dict.fromkeys(limitations))
    return {
        "schema_version": SCHEMA_VERSION,
        "status": "partial",
        "format": "kicad_pcb_sexpr",
        "source_sha256": digest,
        "eda_access": False,
        "design_writes": 0,
        "source_path": None,
        "inventory": {
            "footprints": _inventory(len(footprints)),
            "pads": _inventory(pads_count),
            "nets": _inventory(net_count),
            "tracks": _inventory(len(track_forms)),
            "vias": _inventory(len(via_forms)),
            "zones": _inventory(len(zone_forms)),
            "board_outline_segments": _inventory(outline_count, outline_reason),
        },
        "preview": {
            "unit": "mm",
            "frame_id": "kicad-board",
            "bounds": bounds,
            "outlines": preview_outlines,
            "segments": preview_segments,
            "vias": preview_vias,
            "footprints": preview_footprints,
            "pads": preview_pads,
            "net_inventory": net_inventory,
        },
        "limitations": limitations,
    }


def read_kicad_pcb_file(path: str | Path) -> dict:
    """Read a user-selected local file with a byte cap and omit its path."""
    try:
        with Path(path).open("rb") as source_file:
            data = source_file.read(MAX_INPUT_BYTES + 1)
    except (OSError, TypeError, ValueError):
        raise KicadPcbImportError("source_read_failed") from None
    if len(data) > MAX_INPUT_BYTES:
        raise KicadPcbImportError("input_size_limit_exceeded")
    return parse_kicad_pcb(data)
