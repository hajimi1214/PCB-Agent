"""Build deterministic routing candidates from sufficiently observed PCB-IR.

The bridge is deliberately fail-closed: polygonal cutouts, holes and keepouts
are conservatively rasterized on the routing grid; Board-frame millimeter
circles and vias use a disk-grid supercover. Other circles, tracks, arcs and
copper regions use bounding-box obstacles. Arcs use a full-circle envelope
because sweep direction is unavailable. It never derives manufacturing rules
from defaults.
"""
from __future__ import annotations

import json
import hashlib
import re
from decimal import Decimal, InvalidOperation, ROUND_CEILING, ROUND_FLOOR, ROUND_HALF_UP, localcontext
from fractions import Fraction
from typing import Mapping

from pcb_agent.core.geometry import Frame, FrameGraph, GeometryError, Point, Transform, UNITS, convert, number
from pcb_agent.core.design_constraints import extract_design_constraints
from pcb_agent.core.copper_connectivity import analyze_routed_connectivity
from pcb_agent.core.ir_geometry import ir_geometry_to_polygon
from pcb_agent.core.model import EvidenceStatus
from pcb_agent.core.pcb_ir_v1 import (
    Board, CoordinateFrame, Fact, FrameKind, Geometry, LengthUnit, NativeIdentity, Net, NetMemberKind, NetReference,
    PhysicalPad, Point2D, PrimitiveKind, Quantity, ShapeKind, CoverageStatus, _decode, decode_ir,
)
from pcb_agent.core.routing import (
    ALGORITHM, ROUTING_OBJECTIVE_PROFILE_PLANAR_COSTS, RoutingError, route_board, route_differential_pair,
)
from pcb_agent.core.route_verifier import verify_route_candidate


_VALUE_STATUSES = (EvidenceStatus.OBSERVED, EvidenceStatus.DERIVED)
_ROUTE_RULES = ("trace_width_mm", "clearance_mm", "via_diameter_mm", "via_clearance_mm")


class RoutingIrError(ValueError):
    """Stable bridge error code without source PCB data in its text."""

    def __init__(self, code: str):
        self.code = code
        super().__init__(code)


def _validate_ratline_pair_specs(ratline_pairs):
    if ratline_pairs is None:
        return None
    if not isinstance(ratline_pairs, list):
        raise RoutingIrError("routing_ir_ratline_pairs_invalid")
    if not 1 <= len(ratline_pairs) <= 1000:
        raise RoutingIrError("routing_ir_ratline_pair_count_invalid")
    expected_keys = {"ratline_id", "net_name", "start_pad_id", "end_pad_id"}
    seen_ids = set()
    pairs = []
    for pair in ratline_pairs:
        if not isinstance(pair, Mapping) or set(pair) != expected_keys:
            raise RoutingIrError("routing_ir_ratline_pair_schema_invalid")
        if (not isinstance(pair["ratline_id"], str) or not pair["ratline_id"].strip() or
                not isinstance(pair["net_name"], str) or not pair["net_name"].strip() or
                not isinstance(pair["start_pad_id"], str) or not pair["start_pad_id"].strip() or
                not isinstance(pair["end_pad_id"], str) or not pair["end_pad_id"].strip()):
            raise RoutingIrError("routing_ir_ratline_pair_schema_invalid")
        if pair["ratline_id"] in seen_ids:
            raise RoutingIrError("routing_ir_ratline_id_duplicate")
        if pair["start_pad_id"] == pair["end_pad_id"]:
            raise RoutingIrError("routing_ir_ratline_endpoints_not_distinct")
        seen_ids.add(pair["ratline_id"])
        pairs.append(dict(pair))
    return pairs


def _validate_ratline_capture(pairs, capture, expected_capture_sha256):
    if pairs is None:
        if capture is not None:
            raise RoutingIrError("routing_ir_ratline_capture_invalid")
        return None
    if not isinstance(capture, Mapping) or set(capture) != {"pcb_capture_sha256", "pair_set_sha256"}:
        raise RoutingIrError("routing_ir_ratline_capture_invalid")
    if (not isinstance(expected_capture_sha256, str) or
            re.fullmatch(r"[0-9a-f]{64}", expected_capture_sha256) is None):
        raise RoutingIrError("routing_ir_ratline_capture_binding_missing")
    if capture["pcb_capture_sha256"] != expected_capture_sha256:
        raise RoutingIrError("routing_ir_ratline_capture_binding_mismatch")
    pair_set_sha256 = capture["pair_set_sha256"]
    if not isinstance(pair_set_sha256, str) or re.fullmatch(r"[0-9a-f]{64}", pair_set_sha256) is None:
        raise RoutingIrError("routing_ir_ratline_capture_digest_invalid")
    canonical_pairs = json.dumps(pairs, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    expected_pair_sha256 = hashlib.sha256(canonical_pairs.encode("utf-8")).hexdigest()
    if pair_set_sha256 != expected_pair_sha256:
        raise RoutingIrError("routing_ir_ratline_capture_digest_mismatch")
    return {"pcb_capture_sha256": expected_capture_sha256, "pair_set_sha256": pair_set_sha256}


def _reject_unsupported_differential_pairs(board: Board, *, allow_nonempty: bool = False) -> None:
    pairs = board.differential_pairs
    coverage = board.coverage.get("differential_pairs")
    if (pairs is None or coverage is None or coverage.status is not CoverageStatus.COMPLETE or
            coverage.expected != len(pairs) or coverage.observed != len(pairs)):
        raise RoutingIrError("routing_ir_differential_pair_inventory_incomplete")
    if pairs and not allow_nonempty:
        raise RoutingIrError("routing_ir_differential_pair_unsupported")
    for component in board.components:
        for pin in component.pins:
            differential_class = pin.differential_pair_class
            if (isinstance(differential_class, Fact) and
                    differential_class.status in _VALUE_STATUSES and
                    isinstance(differential_class.value, str) and differential_class.value.strip()):
                raise RoutingIrError("routing_ir_differential_pair_unsupported")


def decode_routing_ir_request(value: dict) -> tuple[Board, dict, Decimal]:
    if (not isinstance(value, dict) or
            set(value) not in ({"pcb_ir", "board_id", "grid_pitch_mm", "rules"},
                               {"pcb_ir", "board_id", "grid_pitch_mm", "rules", "differential_pair_rules"}) or
            not isinstance(value.get("pcb_ir"), dict) or
            not isinstance(value.get("board_id"), str) or
            not isinstance(value.get("grid_pitch_mm"), str) or
            not isinstance(value.get("rules"), dict)):
        raise RoutingIrError("routing_ir_request_invalid")
    try:
        ir = decode_ir(json.dumps(value["pcb_ir"], ensure_ascii=False, separators=(",", ":")))
    except (TypeError, ValueError, RecursionError):
        raise RoutingIrError("routing_ir_document_invalid") from None
    matching_boards = [board for board in ir.project.boards if board.board_id == value["board_id"]]
    if len(matching_boards) != 1:
        raise RoutingIrError("routing_ir_board_identity_ambiguous")
    raw_rules = value["rules"]
    if set(raw_rules) - {*_ROUTE_RULES, "via_drill_mm"}:
        raise RoutingIrError("routing_ir_rules_invalid")
    try:
        rules = {key: _decode(Fact[Quantity], item) for key, item in raw_rules.items()}
        grid_pitch = Decimal(value["grid_pitch_mm"])
        if not grid_pitch.is_finite() or grid_pitch <= 0:
            raise ValueError("grid_pitch_invalid")
    except (KeyError, TypeError, ValueError, ArithmeticError, InvalidOperation, RecursionError):
        raise RoutingIrError("routing_ir_rules_invalid") from None
    return matching_boards[0], rules, grid_pitch


def _known(fact: Fact, code: str):
    if fact.status not in _VALUE_STATUSES or fact.value is None:
        raise RoutingIrError(code)
    if not fact.evidence_refs:
        raise RoutingIrError("routing_ir_evidence_missing")
    return fact.value


def _evidence_sources(refs):
    return {(ref.artifact_sha256, ref.capture_id, ref.native_document.adapter_id,
             ref.native_document.document_type, ref.native_document.native_id) for ref in refs}


def _entity_field_path(path: str, entity_type: str, entity_id: str) -> bool:
    if not isinstance(path, str):
        return False
    if entity_type == "pad":
        patterns = (rf"^/details/pads/(\d+)(?:/.*)?$",
                    rf"^/kicad_pcb/forms/(\d+)/pad\[(\d+)\](?:/.*)?$",
                    rf"^/pads/{re.escape(entity_id)}(?:/.*)?$")
        if path.startswith("/details/pads/"):
            return re.fullmatch(patterns[0], path) is not None
        if path.startswith("/kicad_pcb/forms/"):
            return re.fullmatch(patterns[1], path) is not None
        return re.fullmatch(patterns[2], path) is not None
    if entity_type == "component":
        if path.startswith("/details/components/"):
            return re.fullmatch(r"^/details/components/(\d+)(?:/.*)?$", path) is not None
        return re.fullmatch(rf"^/components/{re.escape(entity_id)}(?:/.*)?$", path) is not None
    return False


def _identity_scope(refs, entity_type: str, entity_id: str, code: str) -> tuple[str, ...]:
    if not refs:
        raise RoutingIrError(code)
    scopes = set()
    for ref in refs:
        path = ref.field_path
        if entity_type == "pad" and isinstance(path, str) and path.endswith("/primitiveId"):
            path = path.removesuffix("/primitiveId")
        if not _entity_field_path(path, entity_type, entity_id):
            raise RoutingIrError(code)
        if ref.native_object_id is not None and ref.native_object_id != entity_id:
            raise RoutingIrError(code)
        if entity_type == "pad" and path.startswith("/details/pads/"):
            path = "/".join(path.split("/")[:4])
        elif entity_type == "component" and path.startswith("/details/components/"):
            path = "/".join(path.split("/")[:4])
        scopes.add(path)
    if len(scopes) != 1:
        raise RoutingIrError(code)
    return tuple(scopes)


def _require_sources_bound_to_pad(pad: PhysicalPad, facts, code: str) -> None:
    identity_sources = _evidence_sources(pad.evidence_refs)
    if len(identity_sources) != 1:
        raise RoutingIrError(code)
    scope = _identity_scope(pad.evidence_refs, "pad", pad.pad_id, code)[0]
    for fact in facts:
        if not isinstance(fact, Fact):
            raise RoutingIrError(code)
        if fact.status not in _VALUE_STATUSES:
            continue
        if not fact.evidence_refs:
            raise RoutingIrError(code)
        sources = _evidence_sources(fact.evidence_refs)
        if not sources or not sources.issubset(identity_sources):
            raise RoutingIrError(code)
        structured_refs = [ref for ref in fact.evidence_refs
                           if isinstance(ref.field_path, str) and
                           ref.field_path.startswith(("/details/", "/kicad_pcb/", "/pads/"))]
        direct_refs = [ref for ref in structured_refs
                       if _entity_field_path(ref.field_path, "pad", pad.pad_id)]
        if structured_refs and not direct_refs:
            raise RoutingIrError(code)
        for ref in fact.evidence_refs:
            if ref.native_object_id is not None and ref.native_object_id != pad.pad_id:
                raise RoutingIrError(code)
            if _entity_field_path(ref.field_path, "pad", pad.pad_id):
                path = ref.field_path
                if path.startswith("/details/pads/"):
                    path = "/".join(path.split("/")[:4])
                elif path.startswith("/kicad_pcb/forms/"):
                    match = re.match(r"^(/kicad_pcb/forms/\d+/pad\[\d+\])", path)
                    path = match.group(1) if match else ""
                elif path.startswith("/pads/"):
                    path = "/".join(path.split("/")[:3])
                if path != scope:
                    raise RoutingIrError(code)
            elif structured_refs:
                raise RoutingIrError(code)


def _require_pad_field_evidence(pad: PhysicalPad, fact: Fact, field_names, code: str) -> None:
    matched = False
    for ref in fact.evidence_refs:
        path = ref.field_path
        if not _entity_field_path(path, "pad", pad.pad_id):
            continue
        field_name = path.rsplit("/", 1)[-1]
        if field_name not in field_names:
            raise RoutingIrError(code)
        matched = True
    if not matched:
        raise RoutingIrError(code)


def _require_pad_candidate_provenance(board: Board, pad: PhysicalPad, frames, board_frame: CoordinateFrame) -> None:
    identity_sources = _evidence_sources(pad.evidence_refs)
    board_sources = _evidence_sources(board.evidence_refs)
    if (len(identity_sources) != 1 or len(board_sources) != 1 or
            identity_sources != board_sources or
            any(source[2] != board.identity.adapter_id for source in identity_sources)):
        raise RoutingIrError("routing_ir_pad_evidence_target_mismatch")
    consumed_facts = [pad.local_position, pad.layer_ids, pad.shape.kind, pad.shape.width,
                      pad.shape.height, pad.plated, pad.shape.opaque_payload]
    consumed_facts.append(pad.net_id)
    if (pad.shape.hole_diameter is not None and
            pad.shape.hole_diameter.status in _VALUE_STATUSES and
            pad.shape.hole_diameter.value is not None):
        consumed_facts.append(pad.shape.hole_diameter)
    for hole_offset in (pad.raw_hole_offset_x, pad.raw_hole_offset_y):
        if hole_offset is not None:
            consumed_facts.append(hole_offset)
    position = _known(pad.local_position, "routing_ir_pad_position_unknown")
    if not board_frame.evidence_refs:
        raise RoutingIrError("routing_ir_pad_evidence_target_mismatch")
    board_frame_sources = _evidence_sources(board_frame.evidence_refs)
    if not board_frame_sources or not board_frame_sources.issubset(identity_sources):
        raise RoutingIrError("routing_ir_pad_evidence_target_mismatch")
    frame_facts = [board_frame.handedness]
    for frame in _frame_chain(position.frame_id, frames, board_frame.frame_id):
        if not frame.evidence_refs:
            raise RoutingIrError("routing_ir_pad_evidence_target_mismatch")
        frame_sources = _evidence_sources(frame.evidence_refs)
        if not frame_sources or not frame_sources.issubset(identity_sources):
            raise RoutingIrError("routing_ir_pad_evidence_target_mismatch")
        frame_facts.extend((frame.handedness, frame.to_parent))
    for fact in frame_facts:
        if fact is None or fact.status not in _VALUE_STATUSES or fact.value is None:
            continue
        fact_sources = _evidence_sources(fact.evidence_refs)
        if not fact_sources or not fact_sources.issubset(board_sources):
            raise RoutingIrError("routing_ir_pad_evidence_target_mismatch")
    _require_sources_bound_to_pad(pad, consumed_facts, "routing_ir_pad_evidence_target_mismatch")


def _require_supported_pad_attachment(pad: PhysicalPad, *, allow_annular_terminal: bool) -> Decimal | None:
    plated = _known(pad.plated, "routing_ir_pad_plating_unknown")
    if plated is True and not allow_annular_terminal:
        raise RoutingIrError("routing_ir_plated_pad_attachment_unsupported")
    if plated not in (True, False):
        raise RoutingIrError("routing_ir_pad_plating_unknown")
    payload = pad.shape.opaque_payload
    if not isinstance(payload, Fact) or payload.status not in _VALUE_STATUSES or \
            not isinstance(payload.value, Mapping):
        raise RoutingIrError("routing_ir_pad_hole_state_unknown")
    native_hole_json = payload.value.get("native_hole_json")
    if not isinstance(native_hole_json, str) or len(native_hole_json) > 8192:
        raise RoutingIrError("routing_ir_pad_hole_state_unknown")
    native_hole_unit = payload.value.get("native_hole_unit", "mil")
    if native_hole_unit not in {"mil", "mm"}:
        raise RoutingIrError("routing_ir_pad_hole_state_unknown")
    pad_targets = _evidence_sources(pad.evidence_refs)
    plated_targets = {(ref.artifact_sha256, ref.capture_id, ref.native_document.adapter_id,
                       ref.native_document.document_type, ref.native_document.native_id)
                      for ref in pad.plated.evidence_refs}
    payload_targets = {(ref.artifact_sha256, ref.capture_id, ref.native_document.adapter_id,
                        ref.native_document.document_type, ref.native_document.native_id)
                       for ref in payload.evidence_refs}
    if not pad_targets or not pad_targets.intersection(plated_targets):
        raise RoutingIrError("routing_ir_pad_plating_evidence_target_mismatch")
    if not pad_targets.intersection(payload_targets):
        raise RoutingIrError("routing_ir_pad_hole_evidence_target_mismatch")
    try:
        native_hole = json.loads(native_hole_json)
    except (TypeError, ValueError, RecursionError):
        raise RoutingIrError("routing_ir_pad_hole_state_unknown") from None
    hole_diameter = pad.shape.hole_diameter
    typed_hole_present = (hole_diameter is not None and
                          hole_diameter.status in _VALUE_STATUSES and
                          hole_diameter.value is not None)
    typed_non_round = (hole_diameter is not None and
                       "native_pad_hole_is_not_a_round_drill" in hole_diameter.limitation_codes)
    if native_hole is None:
        if plated is True:
            raise RoutingIrError("routing_ir_plated_pad_without_hole")
        if plated is False:
            if (hole_diameter is not None and hole_diameter.status is EvidenceStatus.UNKNOWN and
                    "native_pad_hole_not_applicable" in hole_diameter.limitation_codes):
                return None
            if (typed_hole_present or typed_non_round or
                    (hole_diameter is not None and
                     hole_diameter.status is EvidenceStatus.CONFLICT)):
                raise RoutingIrError("routing_ir_pad_hole_facts_conflict")
            raise RoutingIrError("routing_ir_pad_hole_diameter_unknown")
        if typed_hole_present or typed_non_round:
            raise RoutingIrError("routing_ir_pad_hole_facts_conflict")
        return None
    if not isinstance(native_hole, list) or len(native_hole) != 2 or native_hole[0] != "ROUND":
        raise RoutingIrError("routing_ir_pad_hole_geometry_unsupported")
    if (plated is True and
            (pad.shape.kind.status not in _VALUE_STATUSES or
             pad.shape.kind.value is not ShapeKind.CIRCLE)):
        raise RoutingIrError("routing_ir_pad_hole_geometry_unsupported")
    if not typed_hole_present:
        raise RoutingIrError("routing_ir_pad_hole_diameter_unknown")
    _require_pad_field_evidence(
        pad, hole_diameter, {"hole", "hole_diameter", "drill"},
        "routing_ir_pad_hole_diameter_evidence_invalid",
    )
    hole_targets = {(ref.artifact_sha256, ref.capture_id, ref.native_document.adapter_id,
                     ref.native_document.document_type, ref.native_document.native_id)
                    for ref in hole_diameter.evidence_refs}
    if not pad_targets.intersection(hole_targets):
        raise RoutingIrError("routing_ir_pad_hole_evidence_target_mismatch")
    raw_diameter = native_hole[1]
    try:
        raw_diameter_mil = Decimal(str(raw_diameter))
        typed_diameter_mm = _quantity_mm(hole_diameter, "routing_ir_pad_hole_diameter_unknown")
    except (ArithmeticError, InvalidOperation, ValueError):
        raise RoutingIrError("routing_ir_pad_hole_diameter_invalid") from None
    if (isinstance(raw_diameter, bool) or not raw_diameter_mil.is_finite() or
            raw_diameter_mil <= 0 or typed_diameter_mm <= 0):
        raise RoutingIrError("routing_ir_pad_hole_diameter_invalid")
    expected_diameter_mm = (raw_diameter_mil * Decimal("0.0254")
                            if native_hole_unit == "mil" else raw_diameter_mil)
    if abs(expected_diameter_mm - typed_diameter_mm) > Decimal("1e-12"):
        raise RoutingIrError("routing_ir_pad_hole_facts_conflict")
    for axis, offset in (("x", pad.raw_hole_offset_x), ("y", pad.raw_hole_offset_y)):
        code = f"routing_ir_pad_hole_offset_{axis}_unknown"
        if offset is None:
            raise RoutingIrError(code)
        value = _known(offset, code)
        _require_pad_field_evidence(
            pad, offset,
            {f"hole_offset_{axis}", f"raw_hole_offset_{axis}", f"holeOffset{axis.upper()}"},
            f"routing_ir_pad_hole_offset_{axis}_evidence_invalid",
        )
        if isinstance(value, bool):
            raise RoutingIrError("routing_ir_pad_hole_offset_invalid")
        try:
            offset_value = Decimal(str(value))
        except (ArithmeticError, InvalidOperation, ValueError):
            raise RoutingIrError("routing_ir_pad_hole_offset_invalid") from None
        if not offset_value.is_finite():
            raise RoutingIrError("routing_ir_pad_hole_offset_invalid")
        if offset_value != 0:
            raise RoutingIrError("routing_ir_pad_hole_offset_unsupported")
    return typed_diameter_mm


def _require_unconnected_npth(pad: PhysicalPad) -> None:
    net_fact = pad.net_id
    if (net_fact.status not in _VALUE_STATUSES or
            not isinstance(net_fact.value, NetReference) or net_fact.value.net_id is not None):
        raise RoutingIrError("routing_ir_npth_pad_net_unsupported")
    _require_pad_field_evidence(
        pad, net_fact, {"net", "net_id"}, "routing_ir_npth_pad_net_evidence_invalid",
    )
    _require_sources_bound_to_pad(pad, (net_fact,), "routing_ir_npth_pad_net_evidence_invalid")


def _physical_net_members(board: Board, net: Net, pad_by_key: Mapping[str, dict]) -> list:
    physical_members = [row for row in net.members if row.kind == NetMemberKind.PHYSICAL_PAD]
    logical_members = [row for row in net.members if row.kind == NetMemberKind.LOGICAL_PIN]
    if len(physical_members) + len(logical_members) != len(net.members):
        raise RoutingIrError("routing_ir_net_member_kind_unsupported")
    if not logical_members:
        return physical_members

    binding_coverage = board.coverage.get("bindings")
    if (binding_coverage is None or binding_coverage.status.value != "complete" or
            binding_coverage.expected != len(board.bindings) or
            binding_coverage.observed != len(board.bindings)):
        raise RoutingIrError("routing_ir_binding_coverage_incomplete")
    physical_member_ids = {row.terminal_id for row in physical_members}
    components = {row.component_id: row for row in board.components}
    pins = {(component.component_id, pin.pin_id): pin
            for component in board.components for pin in component.pins}
    pads = {pad.pad_id: (component, pad)
            for component in board.components for pad in component.pads}
    logical_keys = [(row.component_id, row.terminal_id) for row in logical_members]
    if len(logical_keys) != len(set(logical_keys)):
        raise RoutingIrError("routing_ir_net_member_identity_ambiguous")

    for member in logical_members:
        if not member.evidence_refs:
            raise RoutingIrError("routing_ir_net_member_evidence_missing")
        component = components.get(member.component_id)
        pin = pins.get((member.component_id, member.terminal_id))
        if component is None or pin is None:
            raise RoutingIrError("routing_ir_logical_pin_identity_incomplete")
        pin_net = _known(pin.net_id, "routing_ir_logical_pin_net_unknown")
        if not isinstance(pin_net, NetReference) or pin_net.net_id != net.net_id:
            raise RoutingIrError("routing_ir_logical_pin_net_conflict")
        if pin.explicit_no_connect.status in _VALUE_STATUSES and pin.explicit_no_connect.value is True:
            raise RoutingIrError("routing_ir_logical_pin_no_connect")
        schematic_component_id = _known(
            component.schematic_component_id, "routing_ir_logical_pin_identity_incomplete",
        )
        if not isinstance(schematic_component_id, str) or not schematic_component_id:
            raise RoutingIrError("routing_ir_logical_pin_identity_incomplete")

        bindings = [row for row in board.bindings
                    if row.board_component_id == member.component_id and
                    row.board_pin_id == member.terminal_id]
        if not bindings:
            raise RoutingIrError("routing_ir_logical_pin_binding_missing")
        bound_pad_ids = set()
        for binding in bindings:
            if (binding.schematic_document_id not in board.schematic_document_ids or
                    binding.schematic_component_id != schematic_component_id or
                    not binding.evidence_refs):
                raise RoutingIrError("routing_ir_logical_pin_binding_invalid")
            method = _known(binding.method, "routing_ir_logical_pin_binding_invalid")
            if (not isinstance(method, str) or not method.strip() or
                    not binding.method.evidence_refs):
                raise RoutingIrError("routing_ir_logical_pin_binding_invalid")
            endpoint = pad_by_key.get(binding.physical_pad_id)
            bound_pad_row = pads.get(binding.physical_pad_id)
            if (endpoint is None or endpoint["component_id"] != member.component_id or
                    endpoint["net_id"] != net.net_id or
                    binding.physical_pad_id not in physical_member_ids or
                    bound_pad_row is None or bound_pad_row[0].component_id != member.component_id):
                raise RoutingIrError("routing_ir_logical_pin_pad_membership_conflict")
            bound_pad = bound_pad_row[1]
            anchor_sources = (
                _evidence_sources(board.evidence_refs) | _evidence_sources(net.evidence_refs) |
                _evidence_sources(member.evidence_refs) | _evidence_sources(component.evidence_refs) |
                _evidence_sources(component.schematic_component_id.evidence_refs) |
                _evidence_sources(pin.evidence_refs) | _evidence_sources(pin.net_id.evidence_refs) |
                _evidence_sources(pin.explicit_no_connect.evidence_refs) |
                _evidence_sources(bound_pad.evidence_refs) | _evidence_sources(bound_pad.net_id.evidence_refs)
            )
            if (not anchor_sources or
                    not _evidence_sources(binding.evidence_refs).issubset(anchor_sources) or
                    not _evidence_sources(binding.method.evidence_refs).issubset(anchor_sources)):
                raise RoutingIrError("routing_ir_logical_pin_binding_evidence_target_mismatch")
            bound_pad_ids.add(binding.physical_pad_id)
        if not bound_pad_ids:
            raise RoutingIrError("routing_ir_logical_pin_binding_missing")
    return physical_members


def _require_ratline_net_name_source(board: Board, net: Net, expected_capture_sha256: str) -> None:
    document = board.pcb_document
    if (document.status not in _VALUE_STATUSES or not isinstance(document.value, NativeIdentity) or
            document.value.document_type != "pcb" or not document.value.native_id):
        raise RoutingIrError("routing_ir_ratline_capture_source_mismatch")
    board_sources = _evidence_sources(board.evidence_refs)
    name_sources = _evidence_sources(net.name.evidence_refs)
    document_sources = _evidence_sources(document.evidence_refs)
    if (len(board_sources) != 1 or name_sources != board_sources or
            document_sources != board_sources):
        raise RoutingIrError("routing_ir_ratline_capture_source_mismatch")
    source = next(iter(board_sources))
    if (source[0] != expected_capture_sha256 or not source[1] or
            source[2] != document.value.adapter_id or source[3] != "pcb" or
            source[4] != document.value.native_id):
        raise RoutingIrError("routing_ir_ratline_capture_source_mismatch")
    if (not isinstance(net.identity, NativeIdentity) or
            net.identity.adapter_id != board.identity.adapter_id or
            net.identity.document_type != "pcb_net_name"):
        raise RoutingIrError("routing_ir_ratline_net_identity_invalid")
    for ref in (*board.evidence_refs, *document.evidence_refs):
        if ref.adapter_id != board.identity.adapter_id or ref.native_document != document.value:
            raise RoutingIrError("routing_ir_ratline_capture_source_mismatch")
    for ref in net.name.evidence_refs:
        if (ref.adapter_id != board.identity.adapter_id or ref.native_document != document.value or
                re.fullmatch(r"/details/nets/\d+/name", ref.field_path or "") is None):
            raise RoutingIrError("routing_ir_ratline_capture_source_mismatch")


def _resolve_ratline_pairs(board: Board, pad_rows, pair_specs: list[dict],
                           expected_capture_sha256: str) -> list[dict]:
    pads_by_id = {}
    for component_id, pad in pad_rows:
        pads_by_id.setdefault(pad.pad_id, []).append((component_id, pad))

    resolved = []
    for pair in pair_specs:
        matching_nets = [net for net in board.nets
                         if net.name.status == EvidenceStatus.OBSERVED and
                         isinstance(net.name.value, str) and net.name.value.strip() and
                         net.name.value == pair["net_name"]]
        if not matching_nets:
            raise RoutingIrError("routing_ir_ratline_net_not_observed")
        if len(matching_nets) != 1:
            raise RoutingIrError("routing_ir_ratline_net_name_ambiguous")
        net = matching_nets[0]
        if not net.name.evidence_refs:
            raise RoutingIrError("routing_ir_ratline_net_name_evidence_missing")
        _require_ratline_net_name_source(board, net, expected_capture_sha256)
        if not isinstance(net.net_id, str) or not net.net_id.strip():
            raise RoutingIrError("routing_ir_ratline_net_identity_invalid")
        if sum(candidate.net_id == net.net_id for candidate in board.nets) != 1:
            raise RoutingIrError("routing_ir_ratline_net_identity_ambiguous")

        for pad_id in (pair["start_pad_id"], pair["end_pad_id"]):
            matching_pads = pads_by_id.get(pad_id, ())
            if not matching_pads:
                raise RoutingIrError("routing_ir_ratline_pad_missing")
            if len(matching_pads) != 1:
                raise RoutingIrError("routing_ir_ratline_pad_identity_ambiguous")

        for pad_id in (pair["start_pad_id"], pair["end_pad_id"]):
            _, pad = pads_by_id[pad_id][0]
            if (pad.net_id.status not in _VALUE_STATUSES or
                    not isinstance(pad.net_id.value, NetReference) or
                    pad.net_id.value.net_id != net.net_id):
                raise RoutingIrError("routing_ir_ratline_pad_net_mismatch")
        resolved.append({"pair": pair, "net": net})
    return resolved


def _resolve_tscircuit_trace_hint_bundle(board: Board, bundle, expected_bundle_sha256: str | None,
                                         expected_capture_sha256: str | None, pair_specs, problem: dict,
                                         board_frame_id: str, bounds: Mapping[str, str]) -> dict[str, dict]:
    if not isinstance(bundle, Mapping) or not isinstance(expected_bundle_sha256, str) or \
            re.fullmatch(r"[0-9a-f]{64}", expected_bundle_sha256) is None:
        raise RoutingIrError("routing_ir_trace_hint_bundle_identity_invalid")
    try:
        canonical = json.dumps(bundle, ensure_ascii=False, sort_keys=True, separators=(",", ":"),
                               allow_nan=False).encode("utf-8")
    except (TypeError, ValueError, OverflowError):
        raise RoutingIrError("routing_ir_trace_hint_bundle_invalid") from None
    if len(canonical) > 1_000_000:
        raise RoutingIrError("routing_ir_trace_hint_bundle_limit_exceeded")
    bundle_sha256 = hashlib.sha256(canonical).hexdigest()
    if bundle_sha256 != expected_bundle_sha256:
        raise RoutingIrError("routing_ir_trace_hint_bundle_digest_mismatch")
    expected_keys = {"schema", "board_id", "pcb_capture_sha256", "coordinate_unit", "coordinate_transform",
                     "hints", "port_crosswalk"}
    if set(bundle) != expected_keys or bundle.get("schema") != "tscircuit-pcb-trace-hint-bundle/1" or \
            bundle.get("board_id") != board.board_id or not isinstance(expected_capture_sha256, str) or \
            bundle.get("pcb_capture_sha256") != expected_capture_sha256 or pair_specs is None:
        raise RoutingIrError("routing_ir_trace_hint_bundle_target_mismatch")
    hints = bundle.get("hints")
    crosswalk = bundle.get("port_crosswalk")
    if not isinstance(hints, list) or not 1 <= len(hints) <= 128 or \
            not isinstance(crosswalk, list) or not 1 <= len(crosswalk) <= 256:
        raise RoutingIrError("routing_ir_trace_hint_bundle_count_invalid")
    unit = bundle.get("coordinate_unit")
    if not isinstance(unit, str) or unit not in {"m", "mm", "mil", "um", "inch"}:
        raise RoutingIrError("routing_ir_trace_hint_coordinate_unit_invalid")
    transform = bundle.get("coordinate_transform")
    if not isinstance(transform, Mapping) or set(transform) != {"board_frame_id", "matrix", "offset_mm"} or \
            transform.get("board_frame_id") != board_frame_id:
        raise RoutingIrError("routing_ir_trace_hint_coordinate_transform_invalid")
    matrix = transform.get("matrix")
    offset = transform.get("offset_mm")
    if not isinstance(matrix, list) or len(matrix) != 4 or not isinstance(offset, Mapping) or \
            set(offset) != {"x", "y"}:
        raise RoutingIrError("routing_ir_trace_hint_coordinate_transform_invalid")
    try:
        a, b, c, d = (number(value) for value in matrix)
        offset_x, offset_y = number(offset["x"]), number(offset["y"])
    except (GeometryError, KeyError, TypeError, ValueError):
        raise RoutingIrError("routing_ir_trace_hint_coordinate_transform_invalid") from None
    if a * d - b * c == 0:
        raise RoutingIrError("routing_ir_trace_hint_coordinate_transform_invalid")

    component_by_id = {component.component_id: component for component in board.components}
    if len(component_by_id) != len(board.components):
        raise RoutingIrError("routing_ir_trace_hint_component_identity_ambiguous")
    pad_by_id = {}
    for component in board.components:
        for pad in component.pads:
            pad_by_id.setdefault(pad.pad_id, []).append((component.component_id, pad))
    if board.unassigned_pads:
        for row in board.unassigned_pads:
            pad_by_id.setdefault(row.pad.pad_id, []).append((None, row.pad))
    crosswalk_by_port = {}
    crosswalk_targets = set()
    for row in crosswalk:
        if not isinstance(row, Mapping) or set(row) != {"pcb_component_id", "pcb_port_id", "ir_component_id", "ir_pad_id"}:
            raise RoutingIrError("routing_ir_trace_hint_crosswalk_invalid")
        key = (row["pcb_component_id"], row["pcb_port_id"])
        target_key = (row["ir_component_id"], row["ir_pad_id"])
        if any(not isinstance(value, str) or not value or len(value) > 256 for value in (*key, *target_key)):
            raise RoutingIrError("routing_ir_trace_hint_crosswalk_invalid")
        if key in crosswalk_by_port or target_key in crosswalk_targets:
            raise RoutingIrError("routing_ir_trace_hint_crosswalk_invalid")
        pad_rows = pad_by_id.get(row["ir_pad_id"], ())
        if len(pad_rows) != 1 or pad_rows[0][0] != row["ir_component_id"] or \
                row["ir_component_id"] not in component_by_id:
            raise RoutingIrError("routing_ir_trace_hint_crosswalk_pad_mismatch")
        crosswalk_by_port[key] = row
        crosswalk_targets.add(target_key)

    pairs_by_id = {pair.get("ratline_id"): pair for pair in pair_specs
                   if isinstance(pair, Mapping) and isinstance(pair.get("ratline_id"), str)}
    route_spec_by_pair = {row.get("ratline_id"): row for row in problem.get("nets", ())
                          if isinstance(row, Mapping) and isinstance(row.get("ratline_id"), str)}
    if len(pairs_by_id) != len(pair_specs) or len(route_spec_by_pair) != len(pairs_by_id):
        raise RoutingIrError("routing_ir_trace_hint_pair_identity_ambiguous")
    origin_x, origin_y = number(bounds.get("min_x")), number(bounds.get("min_y"))
    pitch = number(problem.get("board", {}).get("grid_pitch_mm"))
    hint_by_pair = {}
    hint_ids = set()
    for hint in hints:
        if not isinstance(hint, Mapping) or set(hint) != {"type", "pcb_trace_hint_id", "pcb_port_id",
                                                            "pcb_component_id", "route"} or \
                hint.get("type") != "pcb_trace_hint":
            raise RoutingIrError("routing_ir_trace_hint_record_unsupported")
        hint_id = hint.get("pcb_trace_hint_id")
        key = (hint.get("pcb_component_id"), hint.get("pcb_port_id"))
        route = hint.get("route")
        if not isinstance(hint_id, str) or not hint_id or len(hint_id) > 256 or hint_id in hint_ids or \
                any(not isinstance(value, str) or not value or len(value) > 256 for value in key) or \
                not isinstance(route, list) or not 1 <= len(route) <= 16:
            raise RoutingIrError("routing_ir_trace_hint_record_invalid")
        hint_ids.add(hint_id)
        mapped = crosswalk_by_port.get(key)
        if mapped is None:
            raise RoutingIrError("routing_ir_trace_hint_port_crosswalk_missing")
        pad_id = mapped["ir_pad_id"]
        matching_pairs = [(pair_id, pair) for pair_id, pair in pairs_by_id.items()
                          if pad_id in {pair.get("start_pad_id"), pair.get("end_pad_id")}]
        if len(matching_pairs) != 1:
            raise RoutingIrError("routing_ir_trace_hint_pad_pair_ambiguous")
        pair_id, pair = matching_pairs[0]
        net_rows = [net for net in board.nets if net.name.status == EvidenceStatus.OBSERVED and
                    net.name.value == pair.get("net_name")]
        pad = pad_by_id[pad_id][0][1]
        if len(net_rows) != 1 or pad.net_id.status not in _VALUE_STATUSES or \
                not isinstance(pad.net_id.value, NetReference) or pad.net_id.value.net_id != net_rows[0].net_id:
            raise RoutingIrError("routing_ir_trace_hint_pad_net_mismatch")
        if pair_id in hint_by_pair:
            raise RoutingIrError("routing_ir_trace_hint_pair_duplicate")
        mapped_points = []
        for point in route:
            if not isinstance(point, Mapping) or not {"x", "y"}.issubset(point) or \
                    set(point).difference({"x", "y", "via"}) or point.get("via", False) is not False:
                raise RoutingIrError("routing_ir_trace_hint_route_point_unsupported")
            try:
                x = convert(number(point["x"]), unit, "mm")
                y = convert(number(point["y"]), unit, "mm")
            except (GeometryError, KeyError, TypeError, ValueError):
                raise RoutingIrError("routing_ir_trace_hint_route_point_invalid") from None
            board_x, board_y = a * x + b * y + offset_x, c * x + d * y + offset_y
            if board_x < number(bounds.get("min_x")) or board_x > number(bounds.get("max_x")) or \
                    board_y < number(bounds.get("min_y")) or board_y > number(bounds.get("max_y")):
                raise RoutingIrError("routing_ir_trace_hint_point_outside_board")
            grid_x = int(((board_x - origin_x) / pitch).to_integral_value(rounding=ROUND_HALF_UP))
            grid_y = int(((board_y - origin_y) / pitch).to_integral_value(rounding=ROUND_HALF_UP))
            if not (0 <= grid_x < problem["board"]["width_cells"] and
                    0 <= grid_y < problem["board"]["height_cells"]):
                raise RoutingIrError("routing_ir_trace_hint_point_outside_grid")
            mapped_points.append({"x": grid_x, "y": grid_y})
        if len({(row["x"], row["y"]) for row in mapped_points}) != len(mapped_points):
            raise RoutingIrError("routing_ir_trace_hint_waypoint_duplicate")
        route_spec = route_spec_by_pair[pair_id]
        anchor_is_start = pad_id == pair.get("start_pad_id")
        start, end = route_spec["start"], route_spec["end"]
        endpoints = {(start["x"], start["y"]), (end["x"], end["y"])}
        if any((row["x"], row["y"]) in endpoints for row in mapped_points):
            raise RoutingIrError("routing_ir_trace_hint_waypoint_is_endpoint")
        if not anchor_is_start:
            mapped_points.reverse()
        hint_by_pair[pair_id] = {"trace_hint_id": hint_id, "waypoints": mapped_points}
    return hint_by_pair


def _frame_chain(frame_id: str, frames: Mapping[str, CoordinateFrame], board_frame_id: str):
    chain = []
    current_id = frame_id
    visited = set()
    while current_id != board_frame_id:
        if current_id in visited:
            raise RoutingIrError("routing_ir_frame_cycle")
        visited.add(current_id)
        frame = frames.get(current_id)
        if frame is None or frame.parent_id is None or frame.parent_id not in frames:
            raise RoutingIrError("routing_ir_frame_path_missing")
        _known(frame.handedness, "routing_ir_frame_handedness_unknown")
        if frame.to_parent is None:
            raise RoutingIrError("routing_ir_frame_transform_unknown")
        transform = _known(frame.to_parent, "routing_ir_frame_transform_unknown")
        if transform.offset_x.unit != frames[frame.parent_id].unit or \
                transform.offset_y.unit != frames[frame.parent_id].unit:
            raise RoutingIrError("routing_ir_frame_transform_unit_mismatch")
        chain.append(frame)
        current_id = frame.parent_id
    return chain


def _graph_for_pad_frames(board: Board, pad_rows: tuple[tuple[str, PhysicalPad], ...],
                          board_frame: CoordinateFrame, extra_points=()):
    frames = {frame.frame_id: frame for frame in board.frames}
    if len(frames) != len(board.frames):
        raise RoutingIrError("routing_ir_duplicate_frame")
    required = {board_frame.frame_id: board_frame}
    _known(board_frame.handedness, "routing_ir_board_handedness_unknown")
    for _, pad in pad_rows:
        position = _known(pad.local_position, "routing_ir_pad_position_unknown")
        chain = _frame_chain(position.frame_id, frames, board_frame.frame_id)
        for frame in chain:
            required[frame.frame_id] = frame
    for point in extra_points:
        chain = _frame_chain(point.frame_id, frames, board_frame.frame_id)
        for frame in chain:
            required[frame.frame_id] = frame

    converted = []
    for frame in required.values():
        parent_id = frame.parent_id if frame.frame_id != board_frame.frame_id else None
        transform = None
        if parent_id is not None:
            raw = _known(frame.to_parent, "routing_ir_frame_transform_unknown")
            a, b, c, d = raw.matrix
            transform = Transform(a, b, c, d, raw.offset_x.value, raw.offset_y.value)
        converted.append(Frame(frame.frame_id, board.board_id, frame.unit.value, parent_id, transform))
    try:
        return FrameGraph(tuple(converted)), frames
    except (GeometryError, KeyError):
        raise RoutingIrError("routing_ir_frame_graph_invalid") from None


def _point_to_board(point, framegraph: FrameGraph, board: Board, board_frame: CoordinateFrame,
                    *, include_error: bool = False, input_error: Decimal = Decimal(0)):
    try:
        transformed = framegraph.transform_point(
            Point(point.x.value, point.y.value, point.frame_id, board.board_id,
                  point.x.unit.value, input_error),
            board_frame.frame_id,
        )
    except GeometryError:
        raise RoutingIrError("routing_ir_pad_frame_transform_failed") from None
    x = convert(transformed.x, transformed.unit, "mm")
    y = convert(transformed.y, transformed.unit, "mm")
    if include_error:
        return x, y, convert(transformed.error, transformed.unit, "mm")
    return x, y


def _transformed_circle_bounds(center: Point2D, radius: Fraction, framegraph: FrameGraph,
                               board: Board, board_frame: CoordinateFrame):
    if center.x.unit != center.y.unit:
        raise RoutingIrError("routing_ir_pad_hole_frame_mismatch")
    bounds = []
    for x, y in ((Fraction(center.x.value) - radius, Fraction(center.y.value) - radius),
                 (Fraction(center.x.value) - radius, Fraction(center.y.value) + radius),
                 (Fraction(center.x.value) + radius, Fraction(center.y.value) - radius),
                 (Fraction(center.x.value) + radius, Fraction(center.y.value) + radius)):
        local_x, error_x = _decimal_with_error(x)
        local_y, error_y = _decimal_with_error(y)
        corner = Point2D(Quantity(local_x, center.x.unit), Quantity(local_y, center.y.unit),
                         center.frame_id)
        bounds.append(_point_to_board(
            corner, framegraph, board, board_frame, include_error=True,
            input_error=max(error_x, error_y),
        ))
    return (
        min(Fraction(x) - Fraction(error) for x, _, error in bounds),
        min(Fraction(y) - Fraction(error) for _, y, error in bounds),
        max(Fraction(x) + Fraction(error) for x, _, error in bounds),
        max(Fraction(y) + Fraction(error) for _, y, error in bounds),
    )


def _routing_board_outline(board: Board, framegraph: FrameGraph, board_frame: CoordinateFrame):
    outlines = [row for row in board.primitives if row.kind == PrimitiveKind.BOARD_OUTLINE]
    if len(outlines) != 1:
        raise RoutingIrError("routing_ir_outline_identity_ambiguous")
    outline = outlines[0]
    if outline.geometry.status not in _VALUE_STATUSES or outline.geometry.value is None:
        raise RoutingIrError("routing_ir_outline_geometry_unknown")
    board_sources = _evidence_sources(board.evidence_refs)
    outline_sources = _evidence_sources(outline.evidence_refs)
    geometry_sources = _evidence_sources(outline.geometry.evidence_refs)
    if (not board_sources or outline_sources != board_sources or geometry_sources != board_sources):
        raise RoutingIrError("routing_ir_outline_evidence_target_mismatch")
    geometry = outline.geometry.value
    if geometry.kind != ShapeKind.POLYGON or geometry.frame_id != board_frame.frame_id:
        raise RoutingIrError("routing_ir_polygon_outline_required")
    if geometry.holes is None:
        raise RoutingIrError("routing_ir_outline_holes_unknown")
    holes_fact = _known(geometry.holes, "routing_ir_outline_holes_unknown")
    if _evidence_sources(geometry.holes.evidence_refs) != board_sources:
        raise RoutingIrError("routing_ir_outline_evidence_target_mismatch")
    if not isinstance(holes_fact, tuple):
        raise RoutingIrError("routing_ir_outline_holes_unknown")
    if len(geometry.points) + sum(len(ring) for ring in holes_fact) > 4096:
        raise RoutingIrError("routing_ir_outline_vertex_limit_exceeded")
    try:
        ir_geometry_to_polygon(geometry, board.board_id)
    except GeometryError:
        raise RoutingIrError("routing_ir_polygon_outline_invalid") from None
    transformed_rings = []
    error_margin = Fraction(0)
    for source_ring in (geometry.points, *holes_fact):
        transformed = []
        for point in source_ring:
            if point.frame_id != geometry.frame_id:
                raise RoutingIrError("routing_ir_outline_frame_mismatch")
            x, y, error = _point_to_board(point, framegraph, board, board_frame, include_error=True)
            transformed.append((Fraction(x), Fraction(y)))
            error_margin = max(error_margin, Fraction(error))
        if len(transformed) > 3 and transformed[-1] == transformed[0]:
            transformed.pop()
        if len(transformed) < 3 or len(set(transformed)) != len(transformed):
            raise RoutingIrError("routing_ir_polygon_outline_invalid")
        transformed_rings.append(tuple(transformed))
    ring, hole_rings = transformed_rings[0], tuple(transformed_rings[1:])
    area_twice = sum(
        ring[index][0] * ring[(index + 1) % len(ring)][1] -
        ring[(index + 1) % len(ring)][0] * ring[index][1]
        for index in range(len(ring))
    )
    if area_twice == 0:
        raise RoutingIrError("routing_ir_polygon_outline_invalid")
    min_x, max_x = min(point[0] for point in ring), max(point[0] for point in ring)
    min_y, max_y = min(point[1] for point in ring), max(point[1] for point in ring)
    if min_x >= max_x or min_y >= max_y:
        raise RoutingIrError("routing_ir_polygon_outline_invalid")
    corners = {(min_x, min_y), (min_x, max_y), (max_x, min_y), (max_x, max_y)}
    rectangular = not hole_rings and len(ring) == 4 and set(ring) == corners
    return ring, hole_rings, (min_x, min_y, max_x, max_y), rectangular, error_margin


def _rule_values(rules: Mapping[str, Fact], board: Board) -> tuple[dict, dict]:
    if not isinstance(rules, Mapping) or any(key not in rules for key in _ROUTE_RULES):
        raise RoutingIrError("routing_ir_global_rules_incomplete")
    values, evidence = {}, {}
    board_sources = {(ref.artifact_sha256, ref.capture_id) for ref in board.evidence_refs}
    if not board_sources:
        raise RoutingIrError("routing_ir_board_evidence_missing")
    for name in _ROUTE_RULES:
        fact = rules[name]
        if not isinstance(fact, Fact):
            raise RoutingIrError("routing_ir_global_rules_incomplete")
        value = _known(fact, "routing_ir_global_rule_unknown")
        if not any((ref.artifact_sha256, ref.capture_id) in board_sources for ref in fact.evidence_refs):
            raise RoutingIrError("routing_ir_global_rule_evidence_target_mismatch")
        if not isinstance(value, Quantity):
            raise RoutingIrError("routing_ir_global_rule_unit_required")
        try:
            millimeters = convert(value.value, value.unit.value, "mm")
        except GeometryError:
            raise RoutingIrError("routing_ir_global_rule_unit_unsupported") from None
        if name in ("trace_width_mm", "via_diameter_mm") and millimeters <= 0:
            raise RoutingIrError("routing_ir_global_rule_value_invalid")
        if name in ("clearance_mm", "via_clearance_mm") and millimeters < 0:
            raise RoutingIrError("routing_ir_global_rule_value_invalid")
        values[name] = str(millimeters)
        evidence[name] = [ref.field_path for ref in fact.evidence_refs]
    edge_fact = rules.get("edge_clearance_mm")
    if edge_fact is not None:
        edge_value = _known(edge_fact, "routing_ir_edge_clearance_unknown")
        if not any((ref.artifact_sha256, ref.capture_id) in board_sources for ref in edge_fact.evidence_refs):
            raise RoutingIrError("routing_ir_edge_clearance_evidence_target_mismatch")
        if not isinstance(edge_value, Quantity):
            raise RoutingIrError("routing_ir_edge_clearance_unit_required")
        try:
            edge_clearance = convert(edge_value.value, edge_value.unit.value, "mm")
        except GeometryError:
            raise RoutingIrError("routing_ir_edge_clearance_unit_unsupported") from None
        if edge_clearance < 0:
            raise RoutingIrError("routing_ir_edge_clearance_invalid")
        values["edge_clearance_mm"] = str(edge_clearance)
        # The grid router has separate track and via radii; both must include
        # the applicable board-edge rule.
        values["clearance_mm"] = str(max(Decimal(values["clearance_mm"]), edge_clearance))
        values["via_clearance_mm"] = str(max(Decimal(values["via_clearance_mm"]), edge_clearance))
        evidence["edge_clearance_mm"] = [ref.field_path for ref in edge_fact.evidence_refs]
    via_drill_fact = rules.get("via_drill_mm")
    if via_drill_fact is not None:
        via_drill = _known(via_drill_fact, "routing_ir_via_drill_unknown")
        if not any((ref.artifact_sha256, ref.capture_id) in board_sources
                   for ref in via_drill_fact.evidence_refs):
            raise RoutingIrError("routing_ir_via_drill_evidence_target_mismatch")
        if not isinstance(via_drill, Quantity):
            raise RoutingIrError("routing_ir_via_drill_unit_required")
        try:
            via_drill_mm = convert(via_drill.value, via_drill.unit.value, "mm")
        except GeometryError:
            raise RoutingIrError("routing_ir_via_drill_unit_unsupported") from None
        if via_drill_mm <= 0 or via_drill_mm >= Decimal(values["via_diameter_mm"]):
            raise RoutingIrError("routing_ir_via_drill_value_invalid")
        values["via_drill_mm"] = str(via_drill_mm)
        evidence["via_drill_mm"] = [ref.field_path for ref in via_drill_fact.evidence_refs]
    minimum_width_fact = rules.get("minimum_trace_width_mm")
    if minimum_width_fact is not None:
        minimum_width = _known(minimum_width_fact, "routing_ir_minimum_trace_width_unknown")
        if not any((ref.artifact_sha256, ref.capture_id) in board_sources
                   for ref in minimum_width_fact.evidence_refs):
            raise RoutingIrError("routing_ir_minimum_trace_width_evidence_target_mismatch")
        if not isinstance(minimum_width, Quantity):
            raise RoutingIrError("routing_ir_minimum_trace_width_unit_required")
        try:
            minimum_width_mm = convert(minimum_width.value, minimum_width.unit.value, "mm")
        except GeometryError:
            raise RoutingIrError("routing_ir_minimum_trace_width_unit_unsupported") from None
        if minimum_width_mm <= 0:
            raise RoutingIrError("routing_ir_minimum_trace_width_invalid")
        values["minimum_trace_width_mm"] = str(minimum_width_mm)
        evidence["minimum_trace_width_mm"] = [ref.field_path for ref in minimum_width_fact.evidence_refs]
    return values, evidence


def _grid_index(position: Decimal, origin: Decimal, pitch: Decimal, *, exact: bool = False) -> int:
    cells = (Fraction(position) - Fraction(origin)) / Fraction(pitch)
    if exact and cells.denominator != 1:
        raise RoutingIrError("routing_ir_endpoint_off_grid")
    return cells.numerator if exact else cells.numerator // cells.denominator


def _cell_bounds(minimum: Decimal | Fraction, maximum: Decimal | Fraction,
                 origin: Decimal, pitch: Decimal) -> tuple[int, int]:
    low_cells = (Fraction(minimum) - Fraction(origin)) / Fraction(pitch)
    high_cells = (Fraction(maximum) - Fraction(origin)) / Fraction(pitch)
    low = low_cells.numerator // low_cells.denominator
    high = -((-high_cells.numerator) // high_cells.denominator)
    return low, high


def _point_on_segment(point, start, end) -> bool:
    px, py = point
    x0, y0 = start
    x1, y1 = end
    return ((x1 - x0) * (py - y0) == (y1 - y0) * (px - x0) and
            min(x0, x1) <= px <= max(x0, x1) and min(y0, y1) <= py <= max(y0, y1))


def _inside_ring(point, ring) -> bool:
    px, py = point
    inside = False
    previous = ring[-1]
    for current in ring:
        x0, y0 = previous
        x1, y1 = current
        if (y0 > py) != (y1 > py):
            crossing_x = x0 + (py - y0) * (x1 - x0) / (y1 - y0)
            if crossing_x > px:
                inside = not inside
        previous = current
    return inside


def _inside_polygon_region(point, outer_ring, hole_rings) -> bool:
    rings = (outer_ring, *hole_rings)
    if any(_point_on_segment(point, start, ring[(index + 1) % len(ring)])
           for ring in rings for index, start in enumerate(ring)):
        return True
    return _inside_ring(point, outer_ring) and not any(_inside_ring(point, ring) for ring in hole_rings)


def _segment_intersects_box(start, end, box) -> bool:
    x0, y0 = start
    x1, y1 = end
    min_x, min_y, max_x, max_y = box
    lower, upper = Fraction(0), Fraction(1)
    for origin, delta, minimum, maximum in (
            (x0, x1 - x0, min_x, max_x), (y0, y1 - y0, min_y, max_y)):
        if delta == 0:
            if origin < minimum or origin > maximum:
                return False
            continue
        first, second = (minimum - origin) / delta, (maximum - origin) / delta
        if first > second:
            first, second = second, first
        lower = max(lower, first)
        upper = min(upper, second)
        if lower > upper:
            return False
    return True


def _polygon_cells(outer_ring, hole_rings, *, origin_x: Decimal, origin_y: Decimal,
                   pitch: Decimal, width_cells: int, height_cells: int,
                   error_margin: Fraction = Fraction(0)) -> tuple[tuple[int, int], ...]:
    rings = (outer_ring, *hole_rings)
    if (not outer_ring or len(outer_ring) < 3 or any(len(ring) < 3 for ring in rings) or
            any(not isinstance(value, Fraction) for ring in rings for point in ring for value in point) or
            pitch <= 0 or error_margin < 0 or width_cells < 1 or height_cells < 1 or
            width_cells * height_cells > 250_000):
        raise RoutingIrError("routing_ir_polygon_grid_invalid")
    if sum(len(ring) for ring in rings) > 8192:
        raise RoutingIrError("routing_ir_polygon_vertex_limit_exceeded")
    min_x = min(point[0] for point in outer_ring)
    max_x = max(point[0] for point in outer_ring)
    min_y = min(point[1] for point in outer_ring)
    max_y = max(point[1] for point in outer_ring)
    pitch_fraction = Fraction(pitch)
    half_cell = pitch_fraction / 2 + error_margin
    origin_x_fraction, origin_y_fraction = Fraction(origin_x), Fraction(origin_y)

    def ceil_fraction(value: Fraction) -> int:
        return -((-value.numerator) // value.denominator)

    min_cell_x = max(0, ceil_fraction((min_x - half_cell - origin_x_fraction) / pitch_fraction))
    max_x_cell = (max_x + half_cell - origin_x_fraction) / pitch_fraction
    max_cell_x = min(width_cells - 1, max_x_cell.numerator // max_x_cell.denominator)
    min_cell_y = max(0, ceil_fraction((min_y - half_cell - origin_y_fraction) / pitch_fraction))
    max_y_cell = (max_y + half_cell - origin_y_fraction) / pitch_fraction
    max_cell_y = min(height_cells - 1, max_y_cell.numerator // max_y_cell.denominator)
    if min_cell_x > max_cell_x or min_cell_y > max_cell_y:
        return ()
    candidate_count = (max_cell_x - min_cell_x + 1) * (max_cell_y - min_cell_y + 1)
    if candidate_count * sum(len(ring) for ring in rings) > 2_000_000:
        raise RoutingIrError("routing_ir_polygon_raster_complexity_exceeded")

    blocked = []
    for cell_y in range(min_cell_y, max_cell_y + 1):
        center_y = origin_y_fraction + cell_y * pitch_fraction
        for cell_x in range(min_cell_x, max_cell_x + 1):
            center_x = origin_x_fraction + cell_x * pitch_fraction
            box = (center_x - half_cell, center_y - half_cell,
                   center_x + half_cell, center_y + half_cell)
            intersects = _inside_polygon_region((center_x, center_y), outer_ring, hole_rings)
            if not intersects:
                intersects = any(
                    _segment_intersects_box(start, ring[(index + 1) % len(ring)], box)
                    for ring in rings for index, start in enumerate(ring)
                )
            if intersects:
                blocked.append((cell_x, cell_y))
    return tuple(blocked)


def _circle_cells(center_x: Decimal, center_y: Decimal, radius: Fraction, *,
                  origin_x: Decimal, origin_y: Decimal, pitch: Decimal,
                  width_cells: int, height_cells: int,
                  error_margin: Fraction = Fraction(0)) -> tuple[tuple[int, int], ...]:
    if (not center_x.is_finite() or not center_y.is_finite() or radius <= 0 or
            pitch <= 0 or error_margin < 0 or width_cells < 1 or height_cells < 1 or
            width_cells * height_cells > 250_000):
        raise RoutingIrError("routing_ir_circle_grid_invalid")
    pitch_fraction = Fraction(pitch)
    center_x_fraction, center_y_fraction = Fraction(center_x), Fraction(center_y)
    expanded_radius = radius + error_margin
    half_cell = pitch_fraction / 2
    min_x, max_x = center_x_fraction - expanded_radius, center_x_fraction + expanded_radius
    min_y, max_y = center_y_fraction - expanded_radius, center_y_fraction + expanded_radius
    origin_x_fraction, origin_y_fraction = Fraction(origin_x), Fraction(origin_y)

    def ceil_fraction(value: Fraction) -> int:
        return -((-value.numerator) // value.denominator)

    min_cell_x = max(0, ceil_fraction((min_x - half_cell - origin_x_fraction) / pitch_fraction))
    max_x_cell = (max_x + half_cell - origin_x_fraction) / pitch_fraction
    max_cell_x = min(width_cells - 1, max_x_cell.numerator // max_x_cell.denominator)
    min_cell_y = max(0, ceil_fraction((min_y - half_cell - origin_y_fraction) / pitch_fraction))
    max_y_cell = (max_y + half_cell - origin_y_fraction) / pitch_fraction
    max_cell_y = min(height_cells - 1, max_y_cell.numerator // max_y_cell.denominator)
    if min_cell_x > max_cell_x or min_cell_y > max_cell_y:
        return ()
    if (max_cell_x - min_cell_x + 1) * (max_cell_y - min_cell_y + 1) > 250_000:
        raise RoutingIrError("routing_ir_circle_raster_complexity_exceeded")

    blocked = []
    radius_squared = expanded_radius * expanded_radius
    for cell_y in range(min_cell_y, max_cell_y + 1):
        center_y_cell = origin_y_fraction + cell_y * pitch_fraction
        low_y, high_y = center_y_cell - half_cell, center_y_cell + half_cell
        delta_y = max(low_y - center_y_fraction, Fraction(0), center_y_fraction - high_y)
        for cell_x in range(min_cell_x, max_cell_x + 1):
            center_x_cell = origin_x_fraction + cell_x * pitch_fraction
            low_x, high_x = center_x_cell - half_cell, center_x_cell + half_cell
            delta_x = max(low_x - center_x_fraction, Fraction(0), center_x_fraction - high_x)
            if delta_x * delta_x + delta_y * delta_y <= radius_squared:
                blocked.append((cell_x, cell_y))
    return tuple(blocked)


def _point_segment_distance_squared(point, start, end) -> Fraction:
    px, py = point
    x0, y0 = start
    x1, y1 = end
    dx, dy = x1 - x0, y1 - y0
    length_squared = dx * dx + dy * dy
    if length_squared == 0:
        return (px - x0) ** 2 + (py - y0) ** 2
    ratio = ((px - x0) * dx + (py - y0) * dy) / length_squared
    ratio = min(Fraction(1), max(Fraction(0), ratio))
    closest_x, closest_y = x0 + ratio * dx, y0 + ratio * dy
    return (px - closest_x) ** 2 + (py - closest_y) ** 2


def _capsule_cells(start, end, radius: Fraction, *, origin_x: Decimal, origin_y: Decimal,
                   pitch: Decimal, width_cells: int, height_cells: int,
                   error_margin: Fraction = Fraction(0)) -> tuple[tuple[int, int], ...]:
    if (any(not isinstance(value, Fraction) for point in (start, end) for value in point) or
            radius <= 0 or error_margin < 0 or pitch <= 0 or width_cells < 1 or height_cells < 1 or
            width_cells * height_cells > 250_000):
        raise RoutingIrError("routing_ir_track_grid_invalid")
    radius += error_margin
    pitch_fraction = Fraction(pitch)
    half_cell = pitch_fraction / 2
    origin_x_fraction, origin_y_fraction = Fraction(origin_x), Fraction(origin_y)
    min_x = min(start[0], end[0]) - radius
    max_x = max(start[0], end[0]) + radius
    min_y = min(start[1], end[1]) - radius
    max_y = max(start[1], end[1]) + radius

    def ceil_fraction(value: Fraction) -> int:
        return -((-value.numerator) // value.denominator)

    min_cell_x = max(0, ceil_fraction((min_x - half_cell - origin_x_fraction) / pitch_fraction))
    max_x_cell = (max_x + half_cell - origin_x_fraction) / pitch_fraction
    max_cell_x = min(width_cells - 1, max_x_cell.numerator // max_x_cell.denominator)
    min_cell_y = max(0, ceil_fraction((min_y - half_cell - origin_y_fraction) / pitch_fraction))
    max_y_cell = (max_y + half_cell - origin_y_fraction) / pitch_fraction
    max_cell_y = min(height_cells - 1, max_y_cell.numerator // max_y_cell.denominator)
    if min_cell_x > max_cell_x or min_cell_y > max_cell_y:
        return ()
    candidate_count = (max_cell_x - min_cell_x + 1) * (max_cell_y - min_cell_y + 1)
    if candidate_count > 250_000:
        raise RoutingIrError("routing_ir_track_raster_complexity_exceeded")

    radius_squared = radius * radius
    blocked = []
    for cell_y in range(min_cell_y, max_cell_y + 1):
        center_y = origin_y_fraction + cell_y * pitch_fraction
        for cell_x in range(min_cell_x, max_cell_x + 1):
            center_x = origin_x_fraction + cell_x * pitch_fraction
            box = (center_x - half_cell, center_y - half_cell,
                   center_x + half_cell, center_y + half_cell)
            if _segment_intersects_box(start, end, box):
                blocked.append((cell_x, cell_y))
                continue
            min_box_x, min_box_y, max_box_x, max_box_y = box
            endpoint_distance = min(
                max(min_box_x - px, Fraction(0), px - max_box_x) ** 2 +
                max(min_box_y - py, Fraction(0), py - max_box_y) ** 2
                for px, py in (start, end)
            )
            if endpoint_distance <= radius_squared:
                blocked.append((cell_x, cell_y))
                continue
            corners = ((min_box_x, min_box_y), (min_box_x, max_box_y),
                       (max_box_x, min_box_y), (max_box_x, max_box_y))
            if any(_point_segment_distance_squared(corner, start, end) <= radius_squared
                   for corner in corners):
                blocked.append((cell_x, cell_y))
    return tuple(blocked)


def _strictly_inside_ring(point, ring) -> bool:
    return (not any(_point_on_segment(point, start, ring[(index + 1) % len(ring)])
                    for index, start in enumerate(ring)) and _inside_ring(point, ring))


def _polygon_interior_cells(ring, *, origin_x: Decimal, origin_y: Decimal, pitch: Decimal,
                            width_cells: int, height_cells: int,
                            error_margin: Fraction = Fraction(0)) -> tuple[tuple[int, int], ...]:
    if (len(ring) < 3 or any(not isinstance(value, Fraction) for point in ring for value in point) or
            pitch <= 0 or error_margin < 0 or width_cells < 1 or height_cells < 1 or
            width_cells * height_cells > 250_000):
        raise RoutingIrError("routing_ir_outline_grid_invalid")
    if len(ring) > 8192:
        raise RoutingIrError("routing_ir_outline_vertex_limit_exceeded")
    min_x, max_x = min(point[0] for point in ring), max(point[0] for point in ring)
    min_y, max_y = min(point[1] for point in ring), max(point[1] for point in ring)
    pitch_fraction = Fraction(pitch)
    half_cell = pitch_fraction / 2 + error_margin
    origin_x_fraction, origin_y_fraction = Fraction(origin_x), Fraction(origin_y)

    def ceil_fraction(value: Fraction) -> int:
        return -((-value.numerator) // value.denominator)

    min_cell_x = max(0, ceil_fraction((min_x + half_cell - origin_x_fraction) / pitch_fraction))
    max_x_cell = (max_x - half_cell - origin_x_fraction) / pitch_fraction
    max_cell_x = min(width_cells - 1, max_x_cell.numerator // max_x_cell.denominator)
    min_cell_y = max(0, ceil_fraction((min_y + half_cell - origin_y_fraction) / pitch_fraction))
    max_y_cell = (max_y - half_cell - origin_y_fraction) / pitch_fraction
    max_cell_y = min(height_cells - 1, max_y_cell.numerator // max_y_cell.denominator)
    if min_cell_x > max_cell_x or min_cell_y > max_cell_y:
        return ()
    candidate_count = (max_cell_x - min_cell_x + 1) * (max_cell_y - min_cell_y + 1)
    if candidate_count * len(ring) > 2_000_000:
        raise RoutingIrError("routing_ir_outline_raster_complexity_exceeded")

    interior = []
    for cell_y in range(min_cell_y, max_cell_y + 1):
        center_y = origin_y_fraction + cell_y * pitch_fraction
        for cell_x in range(min_cell_x, max_cell_x + 1):
            center_x = origin_x_fraction + cell_x * pitch_fraction
            box = (center_x - half_cell, center_y - half_cell,
                   center_x + half_cell, center_y + half_cell)
            corners = ((box[0], box[1]), (box[0], box[3]), (box[2], box[1]), (box[2], box[3]))
            if not all(_strictly_inside_ring(corner, ring) for corner in corners):
                continue
            if any(_segment_intersects_box(start, ring[(index + 1) % len(ring)], box)
                   for index, start in enumerate(ring)):
                continue
            interior.append((cell_x, cell_y))
    return tuple(interior)


def _cell_rectangles(cells: tuple[tuple[int, int], ...]) -> list[tuple[int, int, int, int]]:
    rows = {}
    for x, y in cells:
        rows.setdefault(y, []).append(x)
    active = {}
    rectangles = []
    for y in sorted(rows):
        xs = sorted(set(rows[y]))
        runs = []
        if xs:
            start = previous = xs[0]
            for x in xs[1:]:
                if x != previous + 1:
                    runs.append((start, previous))
                    start = x
                previous = x
            runs.append((start, previous))
        next_active = {}
        for run in runs:
            if run in active and active[run][3] + 1 == y:
                next_active[run] = (run[0], active[run][1], run[1], y)
            else:
                next_active[run] = (run[0], y, run[1], y)
        for run, rectangle in active.items():
            if run not in next_active:
                rectangles.append(rectangle)
        active = next_active
    rectangles.extend(active.values())
    return sorted(rectangles, key=lambda item: (item[1], item[0], item[3], item[2]))


def _transformed_polygon_cells(geometry: Geometry, *, graph: FrameGraph, board: Board,
                               board_frame: CoordinateFrame, origin_x: Decimal, origin_y: Decimal,
                               pitch: Decimal, width_cells: int, height_cells: int,
                               holes_error_code: str) -> tuple[tuple[tuple[int, int], ...], tuple[Fraction, ...]]:
    if geometry.holes is None:
        raise RoutingIrError(holes_error_code)
    holes = _known(geometry.holes, holes_error_code)
    if not isinstance(holes, tuple):
        raise RoutingIrError(holes_error_code)
    rings = (geometry.points, *holes)
    transformed = []
    error_margin = Fraction(0)
    for ring in rings:
        mapped = []
        for point in ring:
            if point.frame_id != geometry.frame_id:
                raise RoutingIrError("routing_ir_polygon_frame_mismatch")
            x, y, error = _point_to_board(point, graph, board, board_frame, include_error=True)
            mapped.append((Fraction(x), Fraction(y)))
            error_margin = max(error_margin, Fraction(error))
        transformed.append(tuple(mapped))
    outer = transformed[0]
    min_x = min(point[0] for point in outer)
    min_y = min(point[1] for point in outer)
    max_x = max(point[0] for point in outer)
    max_y = max(point[1] for point in outer)
    cells = _polygon_cells(
        outer, tuple(transformed[1:]), origin_x=origin_x, origin_y=origin_y,
        pitch=pitch, width_cells=width_cells, height_cells=height_cells,
        error_margin=error_margin,
    )
    return cells, (min_x - error_margin, min_y - error_margin,
                   max_x + error_margin, max_y + error_margin)


def _outward_decimal(value: Fraction, *, lower: bool) -> Decimal:
    rounding = ROUND_FLOOR if lower else ROUND_CEILING
    with localcontext() as context:
        context.prec = 60
        context.rounding = rounding
        return (Decimal(value.numerator) / Decimal(value.denominator)).quantize(Decimal("1e-30"))


def _decimal_with_error(value: Fraction) -> tuple[Decimal, Decimal]:
    with localcontext() as context:
        context.prec = 60
        approximation = (Decimal(value.numerator) / Decimal(value.denominator)).quantize(Decimal("1e-30"))
    error = _outward_decimal(abs(Fraction(approximation) - value), lower=False)
    return approximation, error


def _quantity_mm(fact: Fact, code: str) -> Decimal:
    value = _known(fact, code)
    if not isinstance(value, Quantity):
        raise RoutingIrError(code)
    try:
        return convert(value.value, value.unit.value, "mm")
    except GeometryError:
        raise RoutingIrError("routing_ir_pad_dimension_unit_unsupported") from None


def _quantity_fraction_in_unit(fact: Fact, target_unit: str, code: str) -> Fraction:
    value = _known(fact, code)
    if not isinstance(value, Quantity):
        raise RoutingIrError(code)
    try:
        return Fraction(value.value) * Fraction(UNITS[value.unit.value]) / Fraction(UNITS[target_unit])
    except (KeyError, TypeError, ValueError, ZeroDivisionError):
        raise RoutingIrError(code) from None


def build_routing_problem(board: Board, *, grid_pitch_mm: str | Decimal,
                          rules: Mapping[str, Fact] | None,
                          include_multi_terminal_nets: bool = False,
                          allow_annular_pad_terminals: bool = False,
                          ratline_pairs: list[dict] | None = None,
                          ratline_capture: Mapping | None = None,
                          expected_capture_sha256: str | None = None,
                          differential_pair_rules: Mapping[str, Mapping] | None = None) -> tuple[dict, dict]:
    """Return `(problem, provenance)` for the strict, supported PCB-IR subset.

    `include_multi_terminal_nets` exposes complete physical-pad membership as
    a separate inventory for auto-design adapters. It never changes the
    single-path ``nets`` contract consumed by ``route_board_ir``. `rules` may provide observed/derived Quantity facts for trace width,
    copper clearance, via diameter and via clearance. When PCB-IR includes
    native constraints, all four values are extracted from that exact board
    and caller overrides are rejected. The grid pitch is an explicit
    solver-resolution choice, not an EDA manufacturing rule. ratline_pairs
    restricts routing to validated, observed Pad endpoint pairs and does not
    assert whole-net completion or connectivity to existing copper.
    """
    if not isinstance(board, Board):
        raise RoutingIrError("routing_ir_board_required")
    _reject_unsupported_differential_pairs(board, allow_nonempty=True)
    differential_pairs = board.differential_pairs or ()
    if differential_pairs:
        pair_ids = {pair.pair_id for pair in differential_pairs}
        if (len(differential_pairs) > 64 or not isinstance(differential_pair_rules, Mapping) or
                set(differential_pair_rules) != pair_ids):
            raise RoutingIrError("routing_ir_differential_pair_rules_required")
        pair_specs = []
        for pair in differential_pairs:
            rule = differential_pair_rules.get(pair.pair_id)
            if (not isinstance(rule, Mapping) or set(rule) != {"pair_spacing_mm", "pair_spacing_tolerance_mm"} or
                    any(not isinstance(rule[key], str) or len(rule[key]) > 128
                        for key in ("pair_spacing_mm", "pair_spacing_tolerance_mm"))):
                raise RoutingIrError("routing_ir_differential_pair_rules_invalid")
            try:
                spacing = Decimal(str(rule["pair_spacing_mm"]))
                tolerance = Decimal(str(rule["pair_spacing_tolerance_mm"]))
            except (InvalidOperation, ValueError, TypeError):
                raise RoutingIrError("routing_ir_differential_pair_rules_invalid") from None
            if not spacing.is_finite() or not tolerance.is_finite() or spacing <= 0 or tolerance < 0 or tolerance >= spacing:
                raise RoutingIrError("routing_ir_differential_pair_rules_invalid")
            positive = pair.positive_net_id.value if pair.positive_net_id.status in _VALUE_STATUSES else None
            negative = pair.negative_net_id.value if pair.negative_net_id.status in _VALUE_STATUSES else None
            if (not isinstance(positive, NetReference) or not isinstance(negative, NetReference) or
                    not positive.net_id or not negative.net_id or positive.net_id == negative.net_id):
                raise RoutingIrError("routing_ir_differential_pair_net_invalid")
            pair_specs.append({
                "pair_id": pair.pair_id, "positive_net_id": positive.net_id,
                "negative_net_id": negative.net_id, "pair_spacing_mm": str(spacing),
                "pair_spacing_tolerance_mm": str(tolerance),
            })
    else:
        if differential_pair_rules not in (None, {}):
            raise RoutingIrError("routing_ir_differential_pair_rules_invalid")
        pair_specs = []
    ratline_specs = _validate_ratline_pair_specs(ratline_pairs)
    ratline_capture_provenance = _validate_ratline_capture(
        ratline_specs, ratline_capture, expected_capture_sha256,
    )
    if type(include_multi_terminal_nets) is not bool:
        raise RoutingIrError("routing_ir_multi_terminal_option_invalid")
    if type(allow_annular_pad_terminals) is not bool:
        raise RoutingIrError("routing_ir_annular_pad_terminal_option_invalid")
    primitive_ids = [row.primitive_id for row in board.primitives]
    if len(primitive_ids) != len(set(primitive_ids)):
        raise RoutingIrError("routing_ir_primitive_identity_ambiguous")
    for key in ("primitives", "layers", "components", "nets", "pads", "constraints"):
        coverage = board.coverage.get(key)
        if coverage is None:
            raise RoutingIrError(f"routing_ir_{key}_coverage_incomplete")
        if coverage.status.value != "complete":
            if key == "primitives":
                if coverage.omitted_reason == "other_board_primitive_categories_not_enumerated":
                    raise RoutingIrError("routing_ir_primitive_categories_unenumerated")
                if coverage.omitted_reason == "some_supported_primitive_inventory_or_identity_is_incomplete":
                    raise RoutingIrError("routing_ir_primitive_inventory_or_identity_incomplete")
                if coverage.omitted_reason == "primitive_inventory_api_unavailable":
                    raise RoutingIrError("routing_ir_primitive_inventory_api_unavailable")
                if coverage.omitted_reason == "primitive_inventory_unreadable":
                    raise RoutingIrError("routing_ir_primitive_inventory_unreadable")
                if coverage.omitted_reason == "primitive_inventory_or_identity_reconciliation_incomplete":
                    raise RoutingIrError("routing_ir_primitive_inventory_identity_reconciliation_incomplete")
            raise RoutingIrError(f"routing_ir_{key}_coverage_incomplete")
    constraint_report = extract_design_constraints(board)
    if board.constraints:
        if not constraint_report.routing_ready:
            raise RoutingIrError("routing_ir_global_rules_incomplete")
        if constraint_report.unresolved_constraints:
            raise RoutingIrError("routing_ir_design_constraints_unresolved")
        extracted_rules = constraint_report.routing_input_facts()
        if rules is None or not rules:
            rules = extracted_rules
        else:
            for name in (*_ROUTE_RULES,
                         *(("edge_clearance_mm",) if "edge_clearance_mm" in extracted_rules else ()),
                         *(("minimum_trace_width_mm",) if "minimum_trace_width_mm" in extracted_rules else ())):
                supplied, extracted = rules.get(name), extracted_rules.get(name)
                if (not isinstance(supplied, Fact) or extracted is None or
                        supplied.value != extracted.value or
                        not set(extracted.evidence_refs).issubset(set(supplied.evidence_refs))):
                    raise RoutingIrError("routing_ir_captured_rules_override_rejected")
            extracted_via_drill = extracted_rules.get("via_drill_mm")
            if extracted_via_drill is not None:
                supplied_via_drill = rules.get("via_drill_mm")
                if supplied_via_drill is None:
                    rules = {**rules, "via_drill_mm": extracted_via_drill}
                elif (not isinstance(supplied_via_drill, Fact) or
                      supplied_via_drill.value != extracted_via_drill.value or
                      not set(extracted_via_drill.evidence_refs).issubset(set(supplied_via_drill.evidence_refs))):
                    raise RoutingIrError("routing_ir_captured_rules_override_rejected")
    if rules is None:
        raise RoutingIrError("routing_ir_global_rules_incomplete")
    rule_values, rule_evidence = _rule_values(rules, board)
    net_route_rule_values_by_id = {}
    if board.constraints:
        board_sources = {(ref.artifact_sha256, ref.capture_id) for ref in board.evidence_refs}
        for net in board.nets:
            net_rules = {}
            for name in ("trace_width_mm", "clearance_mm", "via_diameter_mm",
                         "via_clearance_mm", "via_drill_mm", "minimum_trace_width_mm"):
                fact = constraint_report.routing_input_facts_for_net(net.net_id).get(name)
                if fact is None:
                    continue
                value = _known(fact, "routing_ir_global_rule_unknown")
                if not any((ref.artifact_sha256, ref.capture_id) in board_sources for ref in fact.evidence_refs):
                    raise RoutingIrError("routing_ir_global_rule_evidence_target_mismatch")
                if not isinstance(value, Quantity):
                    raise RoutingIrError("routing_ir_global_rule_unit_required")
                try:
                    rule_mm = convert(value.value, value.unit.value, "mm")
                except GeometryError:
                    raise RoutingIrError("routing_ir_global_rule_unit_unsupported") from None
                if ((name in ("trace_width_mm", "via_diameter_mm") and rule_mm <= 0) or
                        (name in ("clearance_mm", "via_clearance_mm") and rule_mm < 0)):
                    raise RoutingIrError("routing_ir_global_rule_value_invalid")
                if name in ("clearance_mm", "via_clearance_mm"):
                    rule_mm = max(rule_mm, Decimal(rule_values.get("edge_clearance_mm", "0")))
                if name == "via_drill_mm":
                    diameter = Decimal(net_rules.get("via_diameter_mm", rule_values["via_diameter_mm"]))
                    if rule_mm <= 0 or rule_mm >= diameter:
                        raise RoutingIrError("routing_ir_via_drill_value_invalid")
                net_rules[name] = str(rule_mm)
            if net_rules:
                net_route_rule_values_by_id[net.net_id] = net_rules
    for net in board.nets:
        net_rules = net_route_rule_values_by_id.setdefault(net.net_id, {})
        minimum_width = net_rules.get("minimum_trace_width_mm", rule_values.get("minimum_trace_width_mm"))
        if minimum_width is not None:
            requested_width = Decimal(net_rules.get("trace_width_mm", rule_values["trace_width_mm"]))
            minimum_width = Decimal(minimum_width)
            net_rules["minimum_trace_width_mm"] = str(minimum_width)
            net_rules["trace_width_requested_mm"] = str(requested_width)
            net_rules["trace_width_mm"] = str(max(requested_width, minimum_width))
            net_rules["trace_width_selection"] = ("raised_to_captured_minimum"
                if requested_width < minimum_width else "within_captured_minimum")
        if net_rules:
            net_route_rule_values_by_id[net.net_id] = net_rules
    board_frames = [frame for frame in board.frames if frame.kind == FrameKind.BOARD]
    if len(board_frames) != 1:
        raise RoutingIrError("routing_ir_board_frame_ambiguous")
    board_frame = board_frames[0]
    if board_frame.unit not in (LengthUnit.MM, LengthUnit.MIL, LengthUnit.UM, LengthUnit.INCH):
        raise RoutingIrError("routing_ir_board_frame_unit_unsupported")

    layer_name_by_id = {}
    known_non_copper_layer_ids = set()
    active_layers = []
    for layer in board.layers:
        name = _known(layer.name, "routing_ir_layer_name_unknown")
        copper = _known(layer.copper, "routing_ir_layer_copper_state_unknown")
        enabled = _known(layer.enabled, "routing_ir_layer_enabled_state_unknown")
        if not isinstance(name, str) or not name:
            raise RoutingIrError("routing_ir_layer_name_invalid")
        if layer.layer_id in layer_name_by_id or name in active_layers:
            raise RoutingIrError("routing_ir_layer_identity_ambiguous")
        if copper is False:
            known_non_copper_layer_ids.add(layer.layer_id)
        if copper is True and enabled is True:
            layer_name_by_id[layer.layer_id] = name
            active_layers.append(name)
    if not active_layers:
        raise RoutingIrError("routing_ir_active_copper_layers_missing")

    pad_rows = tuple((component.component_id, pad) for component in board.components for pad in component.pads)
    if board.unassigned_pads:
        pad_rows += tuple((f"unassigned:{row.pad.pad_id}", row.pad) for row in board.unassigned_pads)
    pad_coverage = board.coverage["pads"]
    if ((ratline_specs is not None and pad_coverage.status.value != "complete") or
            pad_coverage.expected != len(pad_rows) or pad_coverage.observed != len(pad_rows)):
        raise RoutingIrError("routing_ir_pad_inventory_incomplete")
    if ratline_specs is None:
        component_pad_coverage_incomplete = any(
            component.coverage.get("pads") is None or
            component.coverage["pads"].status.value != "complete" for component in board.components
        )
    else:
        component_pad_coverage_incomplete = any(
            component.coverage.get("pads") is None or
            component.coverage["pads"].status.value not in {"complete", "partial"} or
            component.coverage["pads"].expected != len(component.pads) or
            component.coverage["pads"].observed != len(component.pads)
            for component in board.components
        )
    if component_pad_coverage_incomplete:
        raise RoutingIrError("routing_ir_component_pad_coverage_incomplete")
    resolved_ratline_pairs = (
        _resolve_ratline_pairs(board, pad_rows, ratline_specs, expected_capture_sha256)
        if ratline_specs is not None else None
    )
    supported_region_kinds = {PrimitiveKind.BOARD_OUTLINE, PrimitiveKind.CUTOUT,
                              PrimitiveKind.HOLE, PrimitiveKind.KEEPOUT,
                              PrimitiveKind.TRACK, PrimitiveKind.ARC, PrimitiveKind.VIA,
                              PrimitiveKind.COPPER_REGION}
    region_geometries = {}
    def only_non_copper_layers(primitive):
        layer_fact = primitive.layer_ids
        return (layer_fact.status in _VALUE_STATUSES and isinstance(layer_fact.value, tuple) and
                bool(layer_fact.value) and all(layer_id in known_non_copper_layer_ids
                                               for layer_id in layer_fact.value))

    unsupported_primitives = [row for row in board.primitives
                              if row.kind not in supported_region_kinds and not only_non_copper_layers(row)]
    if unsupported_primitives:
        kinds = sorted({row.kind.value for row in unsupported_primitives})
        if len(kinds) == 1:
            native_kind_codes = {
                "Attribute": "attribute", "Dimension": "dimension", "Fill": "fill",
                "Image": "image", "Object": "object", "Polyline": "polyline",
                "Region": "region", "String": "string",
            }
            native_kinds = {native_kind_codes[row.native_kind] for row in unsupported_primitives
                            if row.kind == PrimitiveKind.OTHER and row.native_kind in native_kind_codes}
            if len(native_kinds) == 1:
                raise RoutingIrError(f"routing_ir_primitive_{next(iter(native_kinds))}_unsupported")
            raise RoutingIrError(f"routing_ir_primitive_{kinds[0]}_unsupported")
        raise RoutingIrError("routing_ir_multiple_primitive_kinds_unsupported")
    extra_points = []
    existing_tracks = {}
    for primitive in board.primitives:
        if primitive.kind == PrimitiveKind.TRACK:
            raw_layers = _known(primitive.layer_ids, "routing_ir_track_layers_unknown")
            if isinstance(raw_layers, tuple) and raw_layers and all(
                    layer_id in known_non_copper_layer_ids for layer_id in raw_layers):
                continue
            geometry = _known(primitive.geometry, "routing_ir_track_geometry_unknown")
            if geometry.kind != ShapeKind.SEGMENT or len(geometry.points) != 2:
                raise RoutingIrError("routing_ir_track_geometry_unsupported")
            if geometry.width is None:
                raise RoutingIrError("routing_ir_track_width_unknown")
            if not isinstance(raw_layers, tuple) or not raw_layers or any(
                    layer_id not in layer_name_by_id for layer_id in raw_layers):
                raise RoutingIrError("routing_ir_track_layer_unknown")
            frame = next((item for item in board.frames if item.frame_id == geometry.frame_id), None)
            if frame is None:
                raise RoutingIrError("routing_ir_track_frame_unknown")
            width = _quantity_fraction_in_unit(geometry.width, frame.unit.value,
                                               "routing_ir_track_width_unknown")
            if width <= 0:
                raise RoutingIrError("routing_ir_track_width_invalid")
            first, second = geometry.points
            if (first.frame_id != geometry.frame_id or second.frame_id != geometry.frame_id or
                    first.x.unit != first.y.unit or second.x.unit != second.y.unit or
                    first.x.unit != frame.unit or second.x.unit != frame.unit):
                raise RoutingIrError("routing_ir_track_frame_mismatch")
            net_id = None
            if primitive.net_id.status in _VALUE_STATUSES and isinstance(primitive.net_id.value, NetReference):
                net_id = primitive.net_id.value.net_id
            elif primitive.net_id.status in _VALUE_STATUSES and primitive.net_id.value is not None:
                raise RoutingIrError("routing_ir_track_net_invalid")
            existing_tracks[primitive.primitive_id] = {
                "geometry": geometry,
                "layers": [layer_name_by_id[layer_id] for layer_id in raw_layers],
                "net_id": net_id,
                "half_width": width / 2,
                "unit": frame.unit,
            }
            extra_points.extend(geometry.points)
            region_geometries[primitive.primitive_id] = geometry
            continue
        if primitive.kind == PrimitiveKind.VIA:
            geometry = _known(primitive.geometry, "routing_ir_via_geometry_unknown")
            if geometry.kind not in {ShapeKind.VIA, ShapeKind.CIRCLE}:
                raise RoutingIrError("routing_ir_via_geometry_unsupported")
            center = _known(geometry.center, "routing_ir_via_center_unknown")
            if center.frame_id != geometry.frame_id or center.x.unit != center.y.unit:
                raise RoutingIrError("routing_ir_via_frame_mismatch")
            radius = _quantity_fraction_in_unit(geometry.radius, center.x.unit.value,
                                                "routing_ir_via_radius_unknown")
            if radius <= 0:
                raise RoutingIrError("routing_ir_via_radius_invalid")
            via_net = None
            if primitive.net_id.status in _VALUE_STATUSES and isinstance(primitive.net_id.value, NetReference):
                via_net = primitive.net_id.value.net_id
            elif primitive.net_id.status in _VALUE_STATUSES and primitive.net_id.value is not None:
                raise RoutingIrError("routing_ir_via_net_invalid")
            existing_tracks[primitive.primitive_id] = {
                "geometry": geometry, "layers": active_layers, "net_id": via_net,
                "radius": radius, "is_via": True,
            }
            region_geometries[primitive.primitive_id] = geometry
            extra_points.append(center)
            continue
        if primitive.kind == PrimitiveKind.ARC:
            raw_layers = _known(primitive.layer_ids, "routing_ir_arc_layers_unknown")
            if isinstance(raw_layers, tuple) and raw_layers and all(
                    layer_id in known_non_copper_layer_ids for layer_id in raw_layers):
                continue
            geometry = _known(primitive.geometry, "routing_ir_arc_geometry_unknown")
            if geometry.kind != ShapeKind.ARC or len(geometry.points) != 2:
                raise RoutingIrError("routing_ir_arc_geometry_unsupported")
            if geometry.width is None:
                raise RoutingIrError("routing_ir_arc_width_unknown")
            center = _known(geometry.center, "routing_ir_arc_center_unknown")
            if center.frame_id != geometry.frame_id or center.x.unit != center.y.unit:
                raise RoutingIrError("routing_ir_arc_frame_mismatch")
            frame = next((item for item in board.frames if item.frame_id == geometry.frame_id), None)
            if frame is None or center.x.unit != frame.unit or any(
                    point.frame_id != geometry.frame_id or point.x.unit != frame.unit or point.y.unit != frame.unit
                    for point in geometry.points):
                raise RoutingIrError("routing_ir_arc_frame_mismatch")
            radius = _quantity_fraction_in_unit(geometry.radius, center.x.unit.value,
                                                "routing_ir_arc_radius_unknown")
            width = _quantity_fraction_in_unit(geometry.width, frame.unit.value,
                                               "routing_ir_arc_width_unknown")
            if radius <= 0 or width <= 0:
                raise RoutingIrError("routing_ir_arc_dimensions_invalid")
            if not isinstance(raw_layers, tuple) or not raw_layers or any(
                    layer_id not in layer_name_by_id for layer_id in raw_layers):
                raise RoutingIrError("routing_ir_arc_layer_unknown")
            arc_net = None
            if primitive.net_id.status in _VALUE_STATUSES and isinstance(primitive.net_id.value, NetReference):
                arc_net = primitive.net_id.value.net_id
            elif primitive.net_id.status in _VALUE_STATUSES and primitive.net_id.value is not None:
                raise RoutingIrError("routing_ir_arc_net_invalid")
            existing_tracks[primitive.primitive_id] = {
                "geometry": geometry, "layers": [layer_name_by_id[layer_id] for layer_id in raw_layers],
                "net_id": arc_net, "radius": radius, "half_width": width / 2,
                "is_arc": True,
            }
            extra_points.extend((*geometry.points, center))
            region_geometries[primitive.primitive_id] = geometry
            continue
        if primitive.kind == PrimitiveKind.COPPER_REGION:
            geometry = _known(primitive.geometry, "routing_ir_copper_region_geometry_unknown")
            if geometry.kind not in {ShapeKind.POLYGON, ShapeKind.COPPER_REGION} or len(geometry.points) < 3:
                raise RoutingIrError("routing_ir_copper_region_outer_boundary_unsupported")
            raw_layers = _known(primitive.layer_ids, "routing_ir_copper_region_layers_unknown")
            if not isinstance(raw_layers, tuple) or not raw_layers or any(
                    layer_id not in layer_name_by_id for layer_id in raw_layers):
                raise RoutingIrError("routing_ir_copper_region_layer_unknown")
            if any(point.frame_id != geometry.frame_id for point in geometry.points):
                raise RoutingIrError("routing_ir_copper_region_frame_mismatch")
            copper_net = None
            if primitive.net_id.status in _VALUE_STATUSES and isinstance(primitive.net_id.value, NetReference):
                copper_net = primitive.net_id.value.net_id
            elif primitive.net_id.status in _VALUE_STATUSES and primitive.net_id.value is not None:
                raise RoutingIrError("routing_ir_copper_region_net_invalid")
            existing_tracks[primitive.primitive_id] = {
                "geometry": geometry,
                "layers": [layer_name_by_id[layer_id] for layer_id in raw_layers],
                "net_id": copper_net,
            }
            extra_points.extend(geometry.points)
            region_geometries[primitive.primitive_id] = geometry
            continue
        if primitive.kind not in {PrimitiveKind.CUTOUT, PrimitiveKind.HOLE, PrimitiveKind.KEEPOUT}:
            continue
        is_hole = primitive.kind == PrimitiveKind.HOLE
        is_keepout = primitive.kind == PrimitiveKind.KEEPOUT
        holes_error_code = ("routing_ir_keepout_holes_unknown" if is_keepout else
                            "routing_ir_hole_holes_unknown" if is_hole else
                            "routing_ir_cutout_holes_unknown")
        geometry = _known(primitive.geometry,
                          "routing_ir_hole_geometry_unknown" if is_hole else
                          "routing_ir_keepout_geometry_unknown" if is_keepout else
                          "routing_ir_cutout_geometry_unknown")
        if geometry.kind == ShapeKind.POLYGON and len(geometry.points) >= 3:
            if geometry.holes is None:
                raise RoutingIrError(holes_error_code)
            holes = _known(geometry.holes, holes_error_code)
            if not isinstance(holes, tuple):
                raise RoutingIrError(holes_error_code)
            if any(not isinstance(ring, tuple) for ring in holes):
                raise RoutingIrError(holes_error_code)
            extra_points.extend((*geometry.points, *(point for ring in holes for point in ring)))
        elif geometry.kind == ShapeKind.CIRCLE:
            center = _known(geometry.center, "routing_ir_physical_region_center_unknown")
            if center.frame_id != geometry.frame_id:
                raise RoutingIrError("routing_ir_physical_region_frame_mismatch")
            radius_local = _quantity_fraction_in_unit(
                geometry.radius, center.x.unit.value, "routing_ir_physical_region_radius_unknown",
            )
            if radius_local <= 0:
                raise RoutingIrError("routing_ir_physical_region_radius_invalid")
            extra_points.append(center)
        else:
            raise RoutingIrError("routing_ir_physical_region_geometry_unsupported")
        region_geometries[primitive.primitive_id] = geometry
    graph, frames = _graph_for_pad_frames(board, pad_rows, board_frame, extra_points)
    outline_ring, outline_holes, outline_bounds, outline_rectangular, outline_error = _routing_board_outline(
        board, graph, board_frame,
    )
    min_x, min_y, max_x, max_y = outline_bounds
    try:
        pitch = number(grid_pitch_mm)
    except GeometryError:
        raise RoutingIrError("routing_ir_grid_pitch_invalid") from None
    if pitch <= 0:
        raise RoutingIrError("routing_ir_grid_pitch_invalid")
    width_cells = (Fraction(max_x) - Fraction(min_x)) // Fraction(pitch) + 1
    height_cells = (Fraction(max_y) - Fraction(min_y)) // Fraction(pitch) + 1
    if width_cells < 3 or height_cells < 3:
        raise RoutingIrError("routing_ir_board_grid_too_small")
    layers = list(active_layers)

    region_obstacles = []
    physical_obstacles = []
    outline_obstacle_count = 0
    if not outline_rectangular:
        if width_cells * height_cells > 250_000:
            raise RoutingIrError("routing_ir_board_grid_too_large")
        outline_interior = set(_polygon_interior_cells(
            outline_ring, origin_x=min_x, origin_y=min_y, pitch=pitch,
            width_cells=width_cells, height_cells=height_cells,
            error_margin=outline_error,
        ))
        for hole_ring in outline_holes:
            hole_cells = _polygon_cells(
                hole_ring, (), origin_x=min_x, origin_y=min_y, pitch=pitch,
                width_cells=width_cells, height_cells=height_cells,
                error_margin=outline_error,
            )
            outline_interior.difference_update(hole_cells)
        if not outline_interior:
            raise RoutingIrError("routing_ir_board_grid_too_coarse")
        outside_cells = tuple(
            (x, y) for y in range(height_cells) for x in range(width_cells)
            if (x, y) not in outline_interior
        )
        outline_rectangles = _cell_rectangles(outside_cells)
        if len(outline_rectangles) > 20_000:
            raise RoutingIrError("routing_ir_outline_obstacle_limit_exceeded")
        for index, (low_x, low_y, high_x, high_y) in enumerate(outline_rectangles):
            obstacle_id = ("board-outline:outside" if len(outline_rectangles) == 1 else
                           f"board-outline:outside-{index + 1}")
            region_obstacles.append({
                "id": obstacle_id, "min_x": low_x, "min_y": low_y,
                "max_x": high_x, "max_y": high_y, "layers": layers,
            })
        outline_obstacle_count = len(outline_rectangles)
    for primitive in board.primitives:
        geometry = region_geometries.get(primitive.primitive_id)
        if geometry is None:
            continue
        grid_rectangles = None
        if primitive.kind == PrimitiveKind.TRACK:
            track = existing_tracks[primitive.primitive_id]
            region_layers = track["layers"]
            obstacle_net_id = track["net_id"]
            if (geometry.frame_id == board_frame.frame_id and track["unit"] == LengthUnit.MM and
                    all(point.x.unit == LengthUnit.MM and point.y.unit == LengthUnit.MM
                        for point in geometry.points)):
                endpoints = [_point_to_board(point, graph, board, board_frame, include_error=True)
                             for point in geometry.points]
                start = (Fraction(endpoints[0][0]), Fraction(endpoints[0][1]))
                end = (Fraction(endpoints[1][0]), Fraction(endpoints[1][1]))
                track_error = max(Fraction(point[2]) for point in endpoints)
                track_radius = track["half_width"]
                grid_rectangles = _cell_rectangles(_capsule_cells(
                    start, end, track_radius, origin_x=min_x, origin_y=min_y,
                    pitch=pitch, width_cells=width_cells, height_cells=height_cells,
                    error_margin=track_error,
                ))
                region_min_x = min(start[0], end[0]) - track_radius - track_error
                region_min_y = min(start[1], end[1]) - track_radius - track_error
                region_max_x = max(start[0], end[0]) + track_radius + track_error
                region_max_y = max(start[1], end[1]) + track_radius + track_error
                source_geometry = "segment_capsule_grid_supercover"
            else:
                geometry_points = []
                for point in geometry.points:
                    for offset_x in (-track["half_width"], track["half_width"]):
                        for offset_y in (-track["half_width"], track["half_width"]):
                            x, error_x = _decimal_with_error(Fraction(point.x.value) + offset_x)
                            y, error_y = _decimal_with_error(Fraction(point.y.value) + offset_y)
                            corner = Point2D(Quantity(x, point.x.unit), Quantity(y, point.y.unit), point.frame_id)
                            geometry_points.append(_point_to_board(
                                corner, graph, board, board_frame, include_error=True,
                                input_error=max(error_x, error_y),
                            ))
                region_min_x = min(Fraction(x) - Fraction(error) for x, _, error in geometry_points)
                region_min_y = min(Fraction(y) - Fraction(error) for _, y, error in geometry_points)
                region_max_x = max(Fraction(x) + Fraction(error) for x, _, error in geometry_points)
                region_max_y = max(Fraction(y) + Fraction(error) for _, y, error in geometry_points)
                source_geometry = "segment_width_aabb"
        elif primitive.kind == PrimitiveKind.VIA:
            via = existing_tracks[primitive.primitive_id]
            center = _known(geometry.center, "routing_ir_via_center_unknown")
            region_layers = via["layers"]
            obstacle_net_id = via["net_id"]
            if (geometry.frame_id == board_frame.frame_id and
                    center.x.unit == LengthUnit.MM and center.y.unit == LengthUnit.MM and
                    geometry.radius.value.unit == LengthUnit.MM):
                center_x, center_y, center_error = _point_to_board(
                    center, graph, board, board_frame, include_error=True,
                )
                circle_error = Fraction(center_error)
                radius = _quantity_fraction_in_unit(
                    geometry.radius, LengthUnit.MM.value, "routing_ir_via_radius_unknown",
                )
                circle_cells = _circle_cells(
                    center_x, center_y, radius, origin_x=min_x, origin_y=min_y,
                    pitch=pitch, width_cells=width_cells, height_cells=height_cells,
                    error_margin=circle_error,
                )
                grid_rectangles = _cell_rectangles(circle_cells)
                region_min_x = Fraction(center_x) - radius - circle_error
                region_min_y = Fraction(center_y) - radius - circle_error
                region_max_x = Fraction(center_x) + radius + circle_error
                region_max_y = Fraction(center_y) + radius + circle_error
                source_geometry = "via_disk_grid_supercover_all_copper_layers"
            else:
                radius = via["radius"]
                local_bounds = (
                    (Fraction(center.x.value) - radius, Fraction(center.y.value) - radius),
                    (Fraction(center.x.value) - radius, Fraction(center.y.value) + radius),
                    (Fraction(center.x.value) + radius, Fraction(center.y.value) - radius),
                    (Fraction(center.x.value) + radius, Fraction(center.y.value) + radius),
                )
                board_bounds = []
                for x, y in local_bounds:
                    local_x, error_x = _decimal_with_error(x)
                    local_y, error_y = _decimal_with_error(y)
                    corner = Point2D(Quantity(local_x, center.x.unit), Quantity(local_y, center.y.unit),
                                     center.frame_id)
                    board_bounds.append(_point_to_board(
                        corner, graph, board, board_frame, include_error=True,
                        input_error=max(error_x, error_y),
                    ))
                region_min_x = min(Fraction(x) - Fraction(error) for x, _, error in board_bounds)
                region_min_y = min(Fraction(y) - Fraction(error) for _, y, error in board_bounds)
                region_max_x = max(Fraction(x) + Fraction(error) for x, _, error in board_bounds)
                region_max_y = max(Fraction(y) + Fraction(error) for _, y, error in board_bounds)
                source_geometry = "via_circle_aabb_all_copper_layers"
        elif primitive.kind == PrimitiveKind.ARC:
            arc = existing_tracks[primitive.primitive_id]
            center = _known(geometry.center, "routing_ir_arc_center_unknown")
            radius = arc["radius"] + arc["half_width"]
            local_bounds = (
                (Fraction(center.x.value) - radius, Fraction(center.y.value) - radius),
                (Fraction(center.x.value) - radius, Fraction(center.y.value) + radius),
                (Fraction(center.x.value) + radius, Fraction(center.y.value) - radius),
                (Fraction(center.x.value) + radius, Fraction(center.y.value) + radius),
            )
            board_bounds = []
            for x, y in local_bounds:
                local_x, error_x = _decimal_with_error(x)
                local_y, error_y = _decimal_with_error(y)
                corner = Point2D(Quantity(local_x, center.x.unit), Quantity(local_y, center.y.unit),
                                 center.frame_id)
                board_bounds.append(_point_to_board(
                    corner, graph, board, board_frame, include_error=True,
                    input_error=max(error_x, error_y),
                ))
            region_min_x = min(Fraction(x) - Fraction(error) for x, _, error in board_bounds)
            region_min_y = min(Fraction(y) - Fraction(error) for _, y, error in board_bounds)
            region_max_x = max(Fraction(x) + Fraction(error) for x, _, error in board_bounds)
            region_max_y = max(Fraction(y) + Fraction(error) for _, y, error in board_bounds)
            source_geometry = "arc_full_circle_width_aabb_conservative"
            region_layers = arc["layers"]
            obstacle_net_id = arc["net_id"]
        elif primitive.kind == PrimitiveKind.COPPER_REGION:
            copper = existing_tracks[primitive.primitive_id]
            holes_fact = geometry.holes
            if holes_fact is not None and not isinstance(holes_fact, Fact):
                raise RoutingIrError("routing_ir_copper_region_holes_unknown")
            if isinstance(holes_fact, Fact) and holes_fact.status in _VALUE_STATUSES:
                polygon_cells, polygon_bounds = _transformed_polygon_cells(
                    geometry, graph=graph, board=board, board_frame=board_frame,
                    origin_x=min_x, origin_y=min_y, pitch=pitch,
                    width_cells=width_cells, height_cells=height_cells,
                    holes_error_code="routing_ir_copper_region_holes_unknown",
                )
                grid_rectangles = _cell_rectangles(polygon_cells)
                region_min_x, region_min_y, region_max_x, region_max_y = polygon_bounds
                source_geometry = "copper_region_polygon_supercover"
            else:
                board_points = [_point_to_board(point, graph, board, board_frame, include_error=True)
                                for point in geometry.points]
                region_min_x = min(Fraction(x) - Fraction(error) for x, _, error in board_points)
                region_min_y = min(Fraction(y) - Fraction(error) for _, y, error in board_points)
                region_max_x = max(Fraction(x) + Fraction(error) for x, _, error in board_points)
                region_max_y = max(Fraction(y) + Fraction(error) for _, y, error in board_points)
                source_geometry = "copper_region_outer_aabb_conservative"
            region_layers = copper["layers"]
            obstacle_net_id = copper["net_id"]
        else:
            obstacle_net_id = None
            region_layers = layers
        is_hole = primitive.kind == PrimitiveKind.HOLE
        if primitive.kind == PrimitiveKind.KEEPOUT:
            raw_layers = _known(primitive.layer_ids, "routing_ir_keepout_layers_unknown")
            if not isinstance(raw_layers, tuple) or not raw_layers:
                raise RoutingIrError("routing_ir_keepout_layers_unknown")
            if any(layer_id not in layer_name_by_id for layer_id in raw_layers):
                raise RoutingIrError("routing_ir_keepout_layer_unknown")
            region_layers = [layer_name_by_id[layer_id] for layer_id in raw_layers]
        if primitive.kind in {PrimitiveKind.TRACK, PrimitiveKind.VIA, PrimitiveKind.ARC,
                              PrimitiveKind.COPPER_REGION}:
            pass
        elif geometry.kind == ShapeKind.CIRCLE:
            center = _known(geometry.center, "routing_ir_physical_region_center_unknown")
            if center.x.unit != center.y.unit or center.frame_id != geometry.frame_id:
                raise RoutingIrError("routing_ir_physical_region_frame_mismatch")
            radius_local = _quantity_fraction_in_unit(
                geometry.radius, center.x.unit.value, "routing_ir_physical_region_radius_unknown",
            )
            if radius_local <= 0:
                raise RoutingIrError("routing_ir_physical_region_radius_invalid")
            if (geometry.frame_id == board_frame.frame_id and
                    center.x.unit == LengthUnit.MM and center.y.unit == LengthUnit.MM and
                    geometry.radius.value.unit == LengthUnit.MM):
                center_x, center_y, center_error = _point_to_board(
                    center, graph, board, board_frame, include_error=True,
                )
                circle_error = Fraction(center_error)
                circle_radius = _quantity_fraction_in_unit(
                    geometry.radius, LengthUnit.MM.value, "routing_ir_physical_region_radius_unknown",
                )
                circle_cells = _circle_cells(
                    center_x, center_y, circle_radius, origin_x=min_x, origin_y=min_y,
                    pitch=pitch, width_cells=width_cells, height_cells=height_cells,
                    error_margin=circle_error,
                )
                grid_rectangles = _cell_rectangles(circle_cells)
                region_min_x = Fraction(center_x) - circle_radius - circle_error
                region_min_y = Fraction(center_y) - circle_radius - circle_error
                region_max_x = Fraction(center_x) + circle_radius + circle_error
                region_max_y = Fraction(center_y) + circle_radius + circle_error
                source_geometry = "circle_supercover_grid_cells"
            else:
                local_bounds = (
                    (Fraction(center.x.value) - radius_local, Fraction(center.y.value) - radius_local),
                    (Fraction(center.x.value) - radius_local, Fraction(center.y.value) + radius_local),
                    (Fraction(center.x.value) + radius_local, Fraction(center.y.value) - radius_local),
                    (Fraction(center.x.value) + radius_local, Fraction(center.y.value) + radius_local),
                )
                board_bounds = []
                for x, y in local_bounds:
                    local_x, error_x = _decimal_with_error(x)
                    local_y, error_y = _decimal_with_error(y)
                    corner = Point2D(Quantity(local_x, center.x.unit), Quantity(local_y, center.y.unit),
                                     center.frame_id)
                    board_bounds.append(_point_to_board(
                        corner, graph, board, board_frame, include_error=True,
                        input_error=max(error_x, error_y),
                    ))
                region_min_x = min(Fraction(x) - Fraction(error) for x, _, error in board_bounds)
                region_min_y = min(Fraction(y) - Fraction(error) for _, y, error in board_bounds)
                region_max_x = max(Fraction(x) + Fraction(error) for x, _, error in board_bounds)
                region_max_y = max(Fraction(y) + Fraction(error) for _, y, error in board_bounds)
                source_geometry = "circle_aabb"
        else:
            polygon_cells, polygon_bounds = _transformed_polygon_cells(
                geometry, graph=graph, board=board, board_frame=board_frame,
                origin_x=min_x, origin_y=min_y, pitch=pitch,
                width_cells=width_cells, height_cells=height_cells,
                holes_error_code=("routing_ir_keepout_holes_unknown"
                                  if primitive.kind == PrimitiveKind.KEEPOUT else
                                  "routing_ir_hole_holes_unknown"
                                  if primitive.kind == PrimitiveKind.HOLE else
                                  "routing_ir_cutout_holes_unknown"),
            )
            grid_rectangles = _cell_rectangles(polygon_cells)
            region_min_x, region_min_y, region_max_x, region_max_y = polygon_bounds
            source_geometry = "polygon_supercover_grid_cells"
        if (region_min_x < Fraction(min_x) or region_min_y < Fraction(min_y) or
                region_max_x > Fraction(max_x) or region_max_y > Fraction(max_y) or
                region_min_x == region_max_x or region_min_y == region_max_y):
            raise RoutingIrError("routing_ir_physical_region_bounds_invalid")
        low_x, high_x = _cell_bounds(region_min_x, region_max_x, min_x, pitch)
        low_y, high_y = _cell_bounds(region_min_y, region_max_y, min_y, pitch)
        if low_x < 0 or low_y < 0 or high_x >= width_cells or high_y >= height_cells:
            raise RoutingIrError("routing_ir_physical_region_grid_bounds_invalid")
        base_obstacle_id = (f"existing-track:{primitive.primitive_id}" if primitive.kind == PrimitiveKind.TRACK else
                            f"existing-via:{primitive.primitive_id}" if primitive.kind == PrimitiveKind.VIA else
                            f"existing-arc:{primitive.primitive_id}" if primitive.kind == PrimitiveKind.ARC else
                            f"existing-copper-region:{primitive.primitive_id}"
                            if primitive.kind == PrimitiveKind.COPPER_REGION else
                            f"physical-region:{primitive.primitive_id}")
        if grid_rectangles is None:
            obstacle_rectangles = [(low_x, low_y, high_x, high_y)]
        else:
            if not grid_rectangles:
                raise RoutingIrError("routing_ir_physical_region_raster_empty")
            if len(grid_rectangles) > 20_000:
                raise RoutingIrError("routing_ir_physical_region_obstacle_limit_exceeded")
            obstacle_rectangles = grid_rectangles
        for index, (obstacle_min_x, obstacle_min_y, obstacle_max_x, obstacle_max_y) in enumerate(
                obstacle_rectangles):
            obstacle_id = (base_obstacle_id if len(obstacle_rectangles) == 1 else
                           f"{base_obstacle_id}:region-{index + 1}")
            region_obstacles.append({
                "id": obstacle_id,
                "min_x": obstacle_min_x, "min_y": obstacle_min_y,
                "max_x": obstacle_max_x, "max_y": obstacle_max_y,
                "layers": region_layers,
                **({"net_id": obstacle_net_id} if obstacle_net_id is not None else {}),
            })
        physical_min_x = _outward_decimal(region_min_x, lower=True)
        physical_min_y = _outward_decimal(region_min_y, lower=True)
        physical_max_x = _outward_decimal(region_max_x, lower=False)
        physical_max_y = _outward_decimal(region_max_y, lower=False)
        physical_obstacles.append({
            "id": primitive.primitive_id, "kind": primitive.kind.value,
            "x": str(physical_min_x), "y": str(physical_min_y),
            "x_max": str(physical_max_x), "y_max": str(physical_max_y),
            "width": str(_outward_decimal(Fraction(physical_max_x) - Fraction(physical_min_x), lower=False)),
            "height": str(_outward_decimal(Fraction(physical_max_y) - Fraction(physical_min_y), lower=False)),
            "source_geometry": source_geometry,
            "layers": list(region_layers),
            **({"net_id": obstacle_net_id} if obstacle_net_id is not None else {}),
        })

    pad_by_key = {}
    pad_obstacles = {}
    for component_id, pad in pad_rows:
        if pad.pad_id in pad_by_key:
            raise RoutingIrError("routing_ir_pad_identity_ambiguous")
        _require_pad_candidate_provenance(board, pad, frames, board_frame)
        drill_diameter_mm = _require_supported_pad_attachment(
            pad, allow_annular_terminal=allow_annular_pad_terminals or ratline_specs is not None,
        )
        position = _known(pad.local_position, "routing_ir_pad_position_unknown")
        x, y = _point_to_board(position, graph, board, board_frame)
        cell_x = _grid_index(x, min_x, pitch, exact=True)
        cell_y = _grid_index(y, min_y, pitch, exact=True)
        pad_layers_raw = _known(pad.layer_ids, "routing_ir_pad_layers_unknown")
        pad_layers = [layer_name_by_id[layer_id] for layer_id in pad_layers_raw if layer_id in layer_name_by_id]
        if not pad_layers:
            raise RoutingIrError("routing_ir_pad_active_copper_layer_missing")
        if (ratline_specs is not None and pad.plated.status in _VALUE_STATUSES and
                pad.plated.value is True and
                (len(pad_layers) != len(set(pad_layers)) or set(pad_layers) != set(layers))):
            raise RoutingIrError("routing_ir_ratline_plated_pad_layer_span_incomplete")
        kind = _known(pad.shape.kind, "routing_ir_pad_shape_unknown")
        if kind not in (ShapeKind.RECTANGLE, ShapeKind.CIRCLE, ShapeKind.OVAL, ShapeKind.ELLIPSE):
            raise RoutingIrError("routing_ir_pad_shape_unsupported")
        pad_width = _quantity_mm(pad.shape.width, "routing_ir_pad_dimensions_unknown")
        pad_height = _quantity_mm(pad.shape.height, "routing_ir_pad_dimensions_unknown")
        if pad_width <= 0 or pad_height <= 0:
            raise RoutingIrError("routing_ir_pad_dimensions_invalid")
        # A circumscribed square blocks every orientation of these pad shapes.
        radius = ((pad_width/2)**2 + (pad_height/2)**2).sqrt()
        low_x, high_x = _cell_bounds(x-radius, x+radius, min_x, pitch)
        low_y, high_y = _cell_bounds(y-radius, y+radius, min_y, pitch)
        if low_x < 0 or low_y < 0 or high_x >= width_cells or high_y >= height_cells:
            raise RoutingIrError("routing_ir_pad_outside_grid")
        net_fact = pad.net_id
        pad_net_id = None
        if net_fact.status in _VALUE_STATUSES and net_fact.value is not None:
            pad_net_id = net_fact.value.net_id
        pad_by_key[pad.pad_id] = {
            "component_id": component_id, "pad_id": pad.pad_id,
            "x": cell_x, "y": cell_y, "layers": pad_layers,
            "net_id": pad_net_id,
        }
        pad_obstacles[pad.pad_id] = {
            "id": f"pad:{pad.pad_id}", "min_x": low_x, "min_y": low_y,
            "max_x": high_x, "max_y": high_y, "layers": pad_layers,
        }
        if drill_diameter_mm is not None and _known(
                pad.plated, "routing_ir_pad_plating_unknown") is False:
            _require_unconnected_npth(pad)
            hole_radius = _quantity_fraction_in_unit(
                pad.shape.hole_diameter, position.x.unit.value,
                "routing_ir_pad_hole_diameter_unknown",
            ) / 2
            if hole_radius <= 0:
                raise RoutingIrError("routing_ir_pad_hole_diameter_invalid")
            hole_min_x, hole_min_y, hole_max_x, hole_max_y = _transformed_circle_bounds(
                position, hole_radius, graph, board, board_frame,
            )
            if (hole_min_x < Fraction(min_x) or hole_min_y < Fraction(min_y) or
                    hole_max_x > Fraction(max_x) or hole_max_y > Fraction(max_y) or
                    hole_min_x == hole_max_x or hole_min_y == hole_max_y):
                raise RoutingIrError("routing_ir_physical_region_bounds_invalid")
            hole_low_x, hole_high_x = _cell_bounds(hole_min_x, hole_max_x, min_x, pitch)
            hole_low_y, hole_high_y = _cell_bounds(hole_min_y, hole_max_y, min_y, pitch)
            if (hole_low_x < 0 or hole_low_y < 0 or hole_high_x >= width_cells or
                    hole_high_y >= height_cells):
                raise RoutingIrError("routing_ir_physical_region_grid_bounds_invalid")
            region_obstacles.append({
                "id": f"physical-pad-hole:{pad.pad_id}",
                "min_x": hole_low_x, "min_y": hole_low_y,
                "max_x": hole_high_x, "max_y": hole_high_y,
                "layers": layers,
            })
            physical_min_x = _outward_decimal(hole_min_x, lower=True)
            physical_min_y = _outward_decimal(hole_min_y, lower=True)
            physical_max_x = _outward_decimal(hole_max_x, lower=False)
            physical_max_y = _outward_decimal(hole_max_y, lower=False)
            physical_obstacles.append({
                "id": pad.pad_id, "kind": "physical_pad_hole",
                "x": str(physical_min_x), "y": str(physical_min_y),
                "x_max": str(physical_max_x), "y_max": str(physical_max_y),
                "width": str(_outward_decimal(
                    Fraction(physical_max_x) - Fraction(physical_min_x), lower=False,
                )),
                "height": str(_outward_decimal(
                    Fraction(physical_max_y) - Fraction(physical_min_y), lower=False,
                )),
                "source_geometry": "pad_round_hole_aabb_all_copper_layers",
                "layers": list(layers),
            })

    supported_nets = []
    multi_terminal_nets = []
    omitted_nets = []
    if resolved_ratline_pairs is not None:
        for resolved in resolved_ratline_pairs:
            pair = resolved["pair"]
            net = resolved["net"]
            start = pad_by_key[pair["start_pad_id"]]
            end = pad_by_key[pair["end_pad_id"]]
            supported_nets.append({
                "id": net.net_id,
                "start": {"x": start["x"], "y": start["y"], "layers": start["layers"]},
                "end": {"x": end["x"], "y": end["y"], "layers": end["layers"]},
                "allowed_layers": layers,
                "terminal_pad_ids": [pair["start_pad_id"], pair["end_pad_id"]],
                "ratline_id": pair["ratline_id"],
                "start_pad_id": pair["start_pad_id"],
                "end_pad_id": pair["end_pad_id"],
            })
    else:
        for net in board.nets:
            if (net.member_coverage.status.value != "complete" or
                    net.member_coverage.expected != len(net.members) or
                    net.member_coverage.observed != len(net.members)):
                raise RoutingIrError("routing_ir_net_membership_incomplete")
            members = _physical_net_members(board, net, pad_by_key)
            if len(members) < 2:
                omitted_nets.append({"net_id": net.net_id, "reason": "fewer_than_two_physical_pads"})
                continue
            if len(members) != 2:
                if not include_multi_terminal_nets:
                    omitted_nets.append({"net_id": net.net_id, "reason": "multi_terminal_net_unsupported"})
                    continue
                terminal_ids = [row.terminal_id for row in members]
                if len(set(terminal_ids)) != len(terminal_ids):
                    raise RoutingIrError("routing_ir_net_member_identity_ambiguous")
                try:
                    endpoints = [pad_by_key[pad_id] for pad_id in terminal_ids]
                except KeyError:
                    raise RoutingIrError("routing_ir_net_pad_binding_missing") from None
                for member, endpoint in zip(members, endpoints):
                    if endpoint["component_id"] != member.component_id:
                        raise RoutingIrError("routing_ir_net_pad_owner_mismatch")
                    if endpoint["net_id"] != net.net_id:
                        raise RoutingIrError("routing_ir_net_pad_membership_conflict")
                multi_terminal_row = {"id": net.net_id, "terminal_pad_ids": terminal_ids,
                                      "allowed_layers": list(layers)}
                multi_terminal_row.update(net_route_rule_values_by_id.get(net.net_id, {}))
                multi_terminal_nets.append(multi_terminal_row)
                continue
            if len({row.terminal_id for row in members}) != len(members):
                raise RoutingIrError("routing_ir_net_member_identity_ambiguous")
            try:
                endpoints = [pad_by_key[row.terminal_id] for row in members]
            except KeyError:
                raise RoutingIrError("routing_ir_net_pad_binding_missing") from None
            for member, endpoint in zip(members, endpoints):
                if endpoint["component_id"] != member.component_id:
                    raise RoutingIrError("routing_ir_net_pad_owner_mismatch")
                if endpoint["net_id"] != net.net_id:
                    raise RoutingIrError("routing_ir_net_pad_membership_conflict")
            supported_net = {
                "id": net.net_id,
                "start": {"x": endpoints[0]["x"], "y": endpoints[0]["y"], "layers": endpoints[0]["layers"]},
                "end": {"x": endpoints[1]["x"], "y": endpoints[1]["y"], "layers": endpoints[1]["layers"]},
                "allowed_layers": layers,
                "terminal_pad_ids": [endpoints[0]["pad_id"], endpoints[1]["pad_id"]],
            }
            supported_net.update(net_route_rule_values_by_id.get(net.net_id, {}))
            supported_nets.append(supported_net)
    if not supported_nets and not multi_terminal_nets:
        raise RoutingIrError("routing_ir_no_supported_two_terminal_nets")

    obstacles = [
        {"id": "board-edge-left", "min_x": 0, "min_y": 0, "max_x": 0, "max_y": height_cells-1, "layers": layers},
        {"id": "board-edge-right", "min_x": width_cells-1, "min_y": 0, "max_x": width_cells-1, "max_y": height_cells-1, "layers": layers},
        {"id": "board-edge-top", "min_x": 0, "min_y": 0, "max_x": width_cells-1, "max_y": 0, "layers": layers},
        {"id": "board-edge-bottom", "min_x": 0, "min_y": height_cells-1, "max_x": width_cells-1, "max_y": height_cells-1, "layers": layers},
        *region_obstacles,
    ]
    routable_net_ids = {row["id"] for row in supported_nets}
    if include_multi_terminal_nets:
        routable_net_ids.update(row["id"] for row in multi_terminal_nets)
    unresolved_track_nets = set()
    for obstacle in obstacles:
        if obstacle.get("net_id") is not None and obstacle["net_id"] not in routable_net_ids:
            unresolved_track_nets.add(obstacle["id"])
            obstacle.pop("net_id")
    problem = {
        "board": {"width_cells": width_cells, "height_cells": height_cells,
                  "grid_pitch_mm": str(pitch), "layers": layers},
        "rules": {**rule_values, "via_cost": 40, "bend_cost": 2, "congestion_cost": 500,
                  "negotiation_iterations": 4},
        "obstacles": obstacles,
        "nets": supported_nets,
    }
    if pair_specs:
        problem["differential_pairs"] = pair_specs
    if include_multi_terminal_nets:
        problem["multi_terminal_nets"] = multi_terminal_nets
    limitations = []
    if omitted_nets:
        limitations.append("multi_terminal_nets_omitted")
    if resolved_ratline_pairs is not None:
        limitations.append("ratline_pair_mode_routes_only_selected_observed_endpoints")
        limitations.append("plated_ratline_endpoints_require_verified_round_drill_and_complete_active_copper_layer_span")
    if not outline_rectangular:
        limitations.append("nonrectangular_board_outline_conservatively_grid_constrained")
    if any("aabb" in row.get("source_geometry", "") for row in physical_obstacles):
        limitations.append("physical_regions_blocked_by_conservative_aabb")
    if any(row["kind"] == PrimitiveKind.KEEPOUT.value and
           "aabb" in row.get("source_geometry", "") for row in physical_obstacles):
        limitations.append("keepouts_blocked_by_conservative_aabb")
    if existing_tracks:
        if any(row.get("source_geometry") == "segment_width_aabb" for row in physical_obstacles):
            limitations.append("existing_tracks_blocked_by_conservative_width_aabb")
        if any(row.get("source_geometry") == "via_disk_grid_supercover_all_copper_layers"
               for row in physical_obstacles):
            limitations.append("existing_vias_blocked_by_disk_grid_supercover_all_copper_layers")
        if any(row.get("source_geometry") == "via_circle_aabb_all_copper_layers"
               for row in physical_obstacles):
            limitations.append("existing_vias_blocked_by_conservative_all_layer_aabb")
        if any(row.get("is_arc") for row in existing_tracks.values()):
            limitations.append("existing_arcs_blocked_by_full_circle_width_aabb")
        if any(row["kind"] == PrimitiveKind.COPPER_REGION.value and
               row["source_geometry"] == "copper_region_outer_aabb_conservative"
               for row in physical_obstacles):
            limitations.append("existing_copper_regions_blocked_by_outer_aabb")
    if unresolved_track_nets:
        limitations.append("existing_track_net_owner_unroutable_blocks_all_nets")
    provenance = {"board_id": board.board_id, "board_frame_id": board_frame.frame_id,
        "board_outline": {
            "source_geometry": ("rectangular_outline_bounds" if outline_rectangular else
                                "polygon_interior_grid_cells_with_holes_conservative"
                                if outline_holes else
                                "polygon_interior_grid_cells_conservative"),
            "hole_ring_count": len(outline_holes),
            "grid_obstacle_count": outline_obstacle_count,
            "bounds_mm": {"min_x": str(min_x), "min_y": str(min_y),
                          "max_x": str(max_x), "max_y": str(max_y)},
        },
        "rule_evidence": rule_evidence, "grid_pitch_is_solver_resolution": True,
        "pad_obstacles": pad_obstacles,
        "physical_obstacles": physical_obstacles,
        "omitted_nets": omitted_nets,
        "known_limitations": limitations}
    if resolved_ratline_pairs is not None:
        provenance["routing_scope"] = "native_ratline_pairs"
        provenance["ratline_capture"] = ratline_capture_provenance
        provenance["ratline_pairs"] = [
            {
                "ratline_id": item["pair"]["ratline_id"],
                "net_name": item["pair"]["net_name"],
                "net_id": item["net"].net_id,
                "start_pad_id": item["pair"]["start_pad_id"],
                "end_pad_id": item["pair"]["end_pad_id"],
            }
            for item in resolved_ratline_pairs
        ]
    return problem, provenance


def _route_candidate_operations(routes, problem: dict, provenance: dict) -> tuple[dict, list[dict]]:
    bounds = provenance["board_outline"]["bounds_mm"]
    origin_x = Fraction(Decimal(bounds["min_x"]))
    origin_y = Fraction(Decimal(bounds["min_y"]))
    pitch = Fraction(Decimal(problem["board"]["grid_pitch_mm"]))

    def point_mm(point):
        return {
            "x": str(_outward_decimal(origin_x + pitch * point["x"], lower=False)),
            "y": str(_outward_decimal(origin_y + pitch * point["y"], lower=False)),
        }

    transform = {
        "frame_id": provenance["board_frame_id"],
        "origin_mm": {"x": bounds["min_x"], "y": bounds["min_y"]},
        "pitch_mm": problem["board"]["grid_pitch_mm"],
        "coordinate_status": "board_frame_grid_cell_centers",
    }
    operations = []
    via_diameter = problem["rules"]["via_diameter_mm"]
    via_drill = problem["rules"].get("via_drill_mm")
    for route in routes:
        if route.get("status") != "routed":
            continue
        path = route.get("path", ())
        for start, end in zip(path, path[1:]):
            if start["layer"] != end["layer"] or (start["x"], start["y"]) == (end["x"], end["y"]):
                continue
            operations.append({
                "type": "track.create", "net_id": route["net_id"], "layer": start["layer"],
                "start_mm": point_mm(start), "end_mm": point_mm(end),
                "width_mm": route.get("trace_width_mm", problem["rules"]["trace_width_mm"]),
            })
        for via in route.get("vias", ()):
            operation = {
                "type": "via.candidate", "net_id": route["net_id"],
                "center_mm": point_mm(via), "from_layer": via["from_layer"],
                "to_layer": via["to_layer"], "via_type": "through",
                "diameter_mm": route.get("via_diameter_mm", via_diameter),
                "drill_mm": route.get("via_drill_mm", via_drill),
            }
            operations.append(operation)
    return transform, operations


def _differential_pair_quality(pair: Mapping, routes: list[dict]) -> dict:
    summary = {
        "pair_id": pair.get("pair_id"),
        "status": "unknown",
        "scope": "software_grid_estimate_only",
        "length_skew_mm_estimate": None,
        "via_count_per_leg": None,
        "bend_count_per_leg": None,
    }
    if not isinstance(routes, list) or len(routes) != 2 or any(not isinstance(route, dict) for route in routes):
        return summary
    expected_nets = {pair.get("positive_net_id"), pair.get("negative_net_id")}
    if (len(expected_nets) != 2 or
            {route.get("net_id") for route in routes} != expected_nets):
        return summary
    if any(route.get("status") == "unrouted" for route in routes):
        summary["status"] = "not_routed"
        return summary
    if any(route.get("status") != "routed" for route in routes):
        return summary
    costs = [route.get("cost") for route in routes]
    if any(not isinstance(cost, dict) for cost in costs):
        return summary
    via_counts = [cost.get("via_count") for cost in costs]
    bend_counts = [cost.get("bend_count") for cost in costs]
    raw_lengths = [cost.get("length_mm_estimate") for cost in costs]
    if (any(isinstance(value, bool) or not isinstance(value, int) or value < 0 for value in via_counts) or
            any(isinstance(value, bool) or not isinstance(value, int) or value < 0 for value in bend_counts) or
            any(not isinstance(value, str) for value in raw_lengths)):
        return summary
    try:
        lengths = [Decimal(value) for value in raw_lengths]
    except (InvalidOperation, ValueError):
        return summary
    if any(not value.is_finite() or value < 0 for value in lengths):
        return summary
    if via_counts[0] != via_counts[1] or bend_counts[0] != bend_counts[1]:
        return summary
    summary.update({
        "status": "observed",
        "length_skew_mm_estimate": format(abs(lengths[0] - lengths[1]).normalize(), "f"),
        "via_count_per_leg": via_counts[0],
        "bend_count_per_leg": bend_counts[0],
    })
    return summary


def route_board_ir(board: Board, *, grid_pitch_mm: str | Decimal,
                   rules: Mapping[str, Fact] | None = None,
                   ratline_pairs: list[dict] | None = None,
                   ratline_capture: Mapping | None = None,
                   expected_capture_sha256: str | None = None,
                   differential_pair_rules: Mapping[str, Mapping] | None = None,
                   trace_hint_bundle: Mapping | None = None,
                   expected_trace_hint_bundle_sha256: str | None = None,
                   objective_profile: str = "balanced") -> dict:
    """Route the supported PCB-IR subset; report partial/unsupported nets."""
    if not isinstance(objective_profile, str) or objective_profile not in ROUTING_OBJECTIVE_PROFILE_PLANAR_COSTS:
        raise RoutingIrError("routing_ir_objective_profile_invalid")
    problem, provenance = build_routing_problem(
        board, grid_pitch_mm=grid_pitch_mm, rules=rules, ratline_pairs=ratline_pairs,
        ratline_capture=ratline_capture, expected_capture_sha256=expected_capture_sha256,
        differential_pair_rules=differential_pair_rules,
    )
    planar_cost = ROUTING_OBJECTIVE_PROFILE_PLANAR_COSTS[objective_profile]
    problem["rules"]["planar_cost"] = planar_cost
    if trace_hint_bundle is None and expected_trace_hint_bundle_sha256 is not None:
        raise RoutingIrError("routing_ir_trace_hint_bundle_identity_invalid")
    trace_hints_by_pair = {} if trace_hint_bundle is None else _resolve_tscircuit_trace_hint_bundle(
        board, trace_hint_bundle, expected_trace_hint_bundle_sha256, expected_capture_sha256, ratline_pairs,
        problem, provenance["board_frame_id"], provenance["board_outline"]["bounds_mm"],
    )
    rows = []
    grid_checks = []
    route_specs = [dict(row) for row in problem["nets"]]
    route_nets = problem.pop("nets")
    pad_obstacles = provenance.pop("pad_obstacles")
    ratline_pair_provenance = provenance.pop("ratline_pairs", None)
    ratline_capture_provenance = provenance.pop("ratline_capture", None)
    routed_obstacles = []
    pair_specs = problem.get("differential_pairs", [])
    if pair_specs and ratline_pair_provenance is not None:
        raise RoutingIrError("routing_ir_differential_pair_ratline_mode_unsupported")
    pair_owner_by_net = {net_id: pair["pair_id"] for pair in pair_specs
                         for net_id in (pair["positive_net_id"], pair["negative_net_id"])}
    route_spec_by_net = {row["id"]: row for row in route_nets}
    pair_terminal_ids = {}
    differential_pair_quality = []
    for pair in pair_specs:
        positive = route_spec_by_net.get(pair["positive_net_id"])
        negative = route_spec_by_net.get(pair["negative_net_id"])
        if (not isinstance(positive, dict) or not isinstance(negative, dict) or
                len(positive.get("terminal_pad_ids", ())) != 2 or
                len(negative.get("terminal_pad_ids", ())) != 2):
            raise RoutingIrError("routing_ir_differential_pair_two_terminal_support_required")
        pair_terminal_ids[pair["pair_id"]] = set(positive["terminal_pad_ids"] + negative["terminal_pad_ids"])
    processed_pairs = set()
    for row in sorted(route_nets, key=lambda item: (item["id"], item.get("ratline_id", ""))):
        current_pair = pair_owner_by_net.get(row["id"])
        if current_pair:
            if current_pair in processed_pairs:
                continue
            processed_pairs.add(current_pair)
            pair = next(item for item in pair_specs if item["pair_id"] == current_pair)
            positive = route_spec_by_net[pair["positive_net_id"]]
            negative = route_spec_by_net[pair["negative_net_id"]]
            terminals = pair_terminal_ids[current_pair]
            net_obstacles = list(problem["obstacles"])
            for obstacle in routed_obstacles:
                if obstacle.get("_differential_pair_id") == current_pair:
                    continue
                net_obstacles.append({key: value for key, value in obstacle.items()
                                      if key != "_differential_pair_id"})
            net_obstacles.extend(obstacle for pad_id, obstacle in pad_obstacles.items()
                                 if pad_id not in terminals)
            pair_payload = {**{key: value for key, value in problem.items()
                               if key != "differential_pairs"},
                            "obstacles": net_obstacles, "nets": [positive, negative]}
            try:
                pair_result = route_differential_pair(
                    pair_payload, pair_id=current_pair,
                    positive_net_id=pair["positive_net_id"], negative_net_id=pair["negative_net_id"],
                    pair_spacing_mm=pair["pair_spacing_mm"],
                    pair_spacing_tolerance_mm=pair["pair_spacing_tolerance_mm"],
                )
            except RoutingError as error:
                raise RoutingIrError("routing_ir_" + str(error)) from None
            pair_routes = pair_result["routes"]
            differential_pair_quality.append(_differential_pair_quality(pair, pair_routes))
            for pair_route in pair_routes:
                single_payload = {**pair_payload, "nets": [
                    positive if pair_route["net_id"] == positive["id"] else negative,
                ]}
                single_check = verify_route_candidate(
                    single_payload, {"routes": [pair_route]},
                )
                grid_checks.append(single_check)
                rows.append({**pair_route, "differential_pair_id": current_pair,
                             **{key: route_spec_by_net[pair_route["net_id"]][key]
                                for key in ("trace_width_mm", "clearance_mm", "via_diameter_mm",
                                            "via_clearance_mm", "via_drill_mm", "minimum_trace_width_mm",
                                            "trace_width_requested_mm", "trace_width_selection")
                                if key in route_spec_by_net[pair_route["net_id"]]},
                             "independent_grid_verification": single_check["status"]})
                if pair_route["status"] == "routed":
                    for index, point in enumerate(pair_route["path"]):
                        routed_obstacles.append({
                            "id": f"routed:{current_pair}:{pair_route['net_id']}:{index}",
                            "min_x": point["x"], "min_y": point["y"],
                            "max_x": point["x"], "max_y": point["y"],
                            "layers": [point["layer"]],
                            "_differential_pair_id": current_pair,
                        })
                    for via_index, via in enumerate(pair_route.get("vias", ())):
                        for layer in problem["board"]["layers"]:
                            routed_obstacles.append({
                                "id": f"routed:{current_pair}:{pair_route['net_id']}:via:{via_index}:{layer}",
                                "min_x": via["x"], "min_y": via["y"],
                                "max_x": via["x"], "max_y": via["y"],
                                "layers": [layer],
                                "_differential_pair_id": current_pair,
                            })
            continue
        pair_metadata = {
            key: row.pop(key)
            for key in ("ratline_id", "start_pad_id", "end_pad_id")
            if key in row
        }
        terminal_ids = set(row.pop("terminal_pad_ids"))
        net_obstacles = [*problem["obstacles"]]
        for obstacle in routed_obstacles:
            obstacle_pair = obstacle.get("_differential_pair_id")
            if current_pair and obstacle_pair == current_pair:
                continue
            net_obstacles.append({key: value for key, value in obstacle.items()
                                  if key != "_differential_pair_id"})
        for pad_id, obstacle in pad_obstacles.items():
            if pad_id in terminal_ids:
                continue
            net_obstacles.append(obstacle)
        payload = {**{key: value for key, value in problem.items() if key != "differential_pairs"},
                   "obstacles": net_obstacles, "nets": [row]}
        trace_hint = trace_hints_by_pair.get(pair_metadata.get("ratline_id"))
        trace_hint_status = None
        if trace_hint:
            hinted_payload = {**payload, "nets": [{**row, "waypoints": trace_hint["waypoints"]}]}
            hinted_result = route_board(hinted_payload)
            hinted_check = verify_route_candidate(hinted_payload, hinted_result)
            hinted_route = hinted_result.get("routes", [{}])[0]
            if hinted_route.get("status") == "routed" and hinted_check.get("status") == "pass":
                result = hinted_result
                payload = hinted_payload
                trace_hint_status = "applied"
            else:
                result = route_board(payload)
                trace_hint_status = "baseline_fallback"
        else:
            result = route_board(payload)
        grid_check = verify_route_candidate(payload, result)
        grid_checks.append(grid_check)
        route = result["routes"][0]
        rows.append({**route, **pair_metadata,
                     **{key: row[key] for key in ("trace_width_mm", "clearance_mm", "via_diameter_mm",
                                                  "via_clearance_mm", "via_drill_mm", "minimum_trace_width_mm",
                                                  "trace_width_requested_mm", "trace_width_selection") if key in row},
                     "independent_grid_verification": grid_check["status"],
                     **({"trace_hint": {"id": trace_hint["trace_hint_id"], "status": trace_hint_status}}
                        if trace_hint else {})})
        if route["status"] == "routed":
            # Keep prior route centers blocked for later nets; router clearance
            # dilation expands these cells according to the hard route rules.
            path = route["path"]
            for index, point in enumerate(path):
                obstacle_id = f"routed:{row['id']}:{index}"
                if pair_metadata:
                    obstacle_id += f":{pair_metadata['ratline_id']}"
                # Separate pairs on one net may share a declared pad endpoint.
                routed_obstacles.append({
                    "id": obstacle_id, "min_x": point["x"], "min_y": point["y"],
                    "max_x": point["x"], "max_y": point["y"], "layers": [point["layer"]],
                    **({"net_id": row["id"]} if pair_metadata else {}),
                    **({"_differential_pair_id": current_pair} if current_pair else {}),
                })
    if pair_specs and ratline_pair_provenance is None:
        branch_owners = {row["net_id"]: row["net_id"] for row in rows}
        for spec in pair_specs:
            branch_owners[spec["positive_net_id"]] = spec["pair_id"]
            branch_owners[spec["negative_net_id"]] = spec["pair_id"]
        joint = verify_route_candidate(
            {**problem, "nets": route_specs}, {"routes": rows},
            branch_owners=branch_owners,
        )
        grid_checks.append(joint)
    verification_status = ("fail" if any(item["status"] == "fail" for item in grid_checks) else
                           "partial" if any(item["status"] != "pass" for item in grid_checks) else "pass")
    grid_transform, candidate_operations = _route_candidate_operations(rows, problem, provenance)
    via_operations = [operation for operation in candidate_operations if operation.get("type") == "via.candidate"]
    unknown_via_drills = sum(1 for operation in via_operations
                             if not isinstance(operation.get("drill_mm"), str) or not operation["drill_mm"])
    via_geometry_status = ("not_required" if not via_operations else
                           "unknown" if unknown_via_drills else "complete")
    complete = (ratline_pair_provenance is None and not provenance["omitted_nets"] and
                all(row["status"] == "routed" for row in rows) and
                verification_status == "pass" and unknown_via_drills == 0)
    limitations = provenance["known_limitations"] + [
        "Observed tracks, arcs, vias and copper regions are included as conservative obstacles; missing geometry or layer facts fail closed, and unresolved net ownership may block all nets.",
        "Same-net obstacle overlap is permitted for candidate routing, but copper connectivity to prior track geometry is not independently proven.",
        "Candidate operations use Board-frame grid-cell centers and require native net/layer crosswalk plus user authorization before any writeback.",
        "Native DRC, electrical connectivity, and manufacturing checks are required before any use.",
    ]
    if unknown_via_drills:
        limitations.append("Via candidates without an observed drill diameter are incomplete and cannot be treated as writeback-ready.")
    result = {
        "schema": "pcb-agent-routing-ir/1",
        "status": "candidate" if complete else "partial_candidate",
        "candidate_only": True, "drc_verified": False, "eda_written": False,
        "constraint_coverage": (
            {
                "status": board.coverage["constraints"].status.value,
                "expected": board.coverage["constraints"].expected,
                "observed": board.coverage["constraints"].observed,
                "omitted_reason": board.coverage["constraints"].omitted_reason,
            }
            if board.coverage.get("constraints") is not None else
            {"status": "unknown", "expected": None, "observed": None,
             "omitted_reason": "constraint_coverage_unavailable"}
        ),
        "board": {"board_id": board.board_id, **problem["board"]},
        "routes": rows, "omitted_nets": provenance["omitted_nets"],
        "grid_transform": grid_transform, "candidate_operations": candidate_operations,
        "via_geometry": {"status": via_geometry_status, "candidate_count": len(via_operations),
                         "unknown_drill_count": unknown_via_drills},
        "independent_grid_verification": verification_status,
        "rule_evidence": provenance["rule_evidence"],
        "routing_algorithm": ALGORITHM,
        "routing_objective": {"profile": objective_profile, "planar_cost": planar_cost},
        "routing_scope": "native_ratline_pairs" if ratline_pair_provenance is not None else "native_supported_nets",
        "limitations": limitations,
    }
    if ratline_pair_provenance is not None:
        result["ratline_pair_provenance"] = ratline_pair_provenance
        result["ratline_pair_count"] = len(ratline_pair_provenance)
        result["ratline_capture_provenance"] = ratline_capture_provenance
        copper_connectivity = analyze_routed_connectivity(
            board, rows, candidate_operations,
            selected_pairs=[{key: row[key] for key in ("ratline_id", "net_id", "start_pad_id", "end_pad_id")}
                            for row in ratline_pair_provenance],
            grid_transform=grid_transform,
        )
        pair_rows = copper_connectivity.get("selected_pairs")
        pair_rows = pair_rows if isinstance(pair_rows, list) else []
        pair_status = ("unknown" if len(pair_rows) != len(ratline_pair_provenance) or
                       not pair_rows or any(not isinstance(pair, dict) or
                                            pair.get("status") not in {"pass", "fail"} for pair in pair_rows) else
                       "fail" if any(pair["status"] == "fail" for pair in pair_rows) else "pass")
        result["copper_connectivity_verification"] = {
            "schema": "pcb-agent-selected-pair-copper-verification/1",
            "status": pair_status,
            "scope": "selected_ratline_endpoint_pairs_only",
            "checked_pair_count": len(pair_rows),
            "expected_pair_count": len(ratline_pair_provenance),
            "pairs": pair_rows,
            "native_drc": "not_performed",
            "whole_net_connectivity": "not_proven",
            "eda_access": False,
            "design_writes": 0,
        }
        result["limitations"].append(
            "whole-net member coverage outside the selected endpoints remains unclaimed. Selected ratline endpoint pairs receive a separate exact-geometry, same-net copper contact check; only supported complete checks may pass retry selection. This is scoped to the named endpoint pairs and candidate route, not whole-Net connectivity, native DRC, electrical sign-off, or manufacturing verification."
        )
    else:
        copper_connectivity = analyze_routed_connectivity(
            board, rows, candidate_operations, grid_transform=grid_transform,
        )
        copper_status = copper_connectivity.get("candidate_status")
        net_rows = copper_connectivity.get("nets")
        net_rows = net_rows if isinstance(net_rows, list) else []
        expected_net_count = len(board.nets)
        checked_net_count = len(net_rows)
        if (checked_net_count != expected_net_count or not net_rows or
                any(not isinstance(net, dict) or net.get("status") != "pass" for net in net_rows) or
                copper_status != "pass"):
            copper_status = "unknown" if copper_status not in {"fail", "unknown"} else copper_status
        result["copper_connectivity_verification"] = {
            "schema": "pcb-agent-board-copper-verification/1",
            "status": copper_status if copper_status in {"pass", "fail", "unknown"} else "unknown",
            "scope": "all_captured_board_nets",
            "checked_net_count": checked_net_count,
            "expected_net_count": expected_net_count,
            "per_net": net_rows,
            "uncovered_reasons": copper_connectivity.get("uncovered_reasons", []),
            "native_drc": "not_performed",
            "eda_access": False,
            "design_writes": 0,
        }
        result["limitations"].append(
            "Full-board routing retry selection additionally requires exact supported Pad/Track/Via copper contact connectivity for every captured Net. This remains an offline PCB-IR software check, not native DRC, whole-board copper fill semantics, saved EDA readback, electrical sign-off, or manufacturing verification."
        )
    if pair_specs and ratline_pair_provenance is None:
        pair_check = grid_checks[-1]
        result["differential_pair_verification"] = {
            "status": "pass" if pair_check["status"] == "pass" else "fail",
            "pair_count": len(pair_specs),
            "pairs": differential_pair_quality,
            "diagnostics": [row for row in pair_check.get("diagnostics", [])
                            if str(row.get("code", "")).startswith("differential_pair_")],
            "scope": "software_grid_centerline_spacing_only",
            "native_impedance_drc": "not_performed",
        }
        result["limitations"].append(
            "Differential legs share one translated path search and are retained only when the joint continuous grid verifier proves the supplied centerline spacing; impedance and native differential DRC remain unverified."
        )
    if trace_hints_by_pair:
        applied = sum(row.get("trace_hint", {}).get("status") == "applied" for row in rows)
        result["trace_hint_usage"] = {
            "schema": "pcb-agent-tscircuit-trace-hints/1",
            "status": "applied" if applied else "baseline_fallback",
            "provider": "tscircuit-circuit-json-pcb-trace-hint",
            "bundle_sha256": expected_trace_hint_bundle_sha256,
            "hint_count": len(trace_hints_by_pair),
            "applied_count": applied,
            "fallback_count": len(trace_hints_by_pair) - applied,
            "soft_waypoints_only": True,
        }
        result["limitations"].append(
            "tscircuit trace hints are optional soft waypoints; unsupported via/layer/width directives are rejected, and every selected route remains subject to PCB-Agent's independent grid verifier."
        )
    return result
