"""Build the supported auto-design request from evidence-bearing PCB-IR."""
from __future__ import annotations

from decimal import Decimal, InvalidOperation, localcontext
from fractions import Fraction
from typing import Mapping, Sequence

from pcb_agent.core.model import EvidenceStatus
from pcb_agent.core.pcb_ir_v1 import (
    Board, CoverageStatus, Fact, FootprintDefinition, FrameKind, Handedness,
    LengthUnit, NetReference, Quantity, ShapeKind, Side, _decode, decode_ir,
)
from pcb_agent.core.placement_from_ir import FootprintEnvelope
from pcb_agent.core.topology_groups import derive_topology_clusters
from pcb_agent.core.routing_from_ir import (
    RoutingIrError, _entity_field_path, _graph_for_pad_frames, _routing_board_outline,
    _identity_scope, _point_to_board, _require_sources_bound_to_pad,
    build_routing_problem,
)
from pcb_agent.core.routing_retry import route_board_ir_with_grid_retries
from pcb_agent.core.design_constraints import extract_design_constraints


_USABLE = {EvidenceStatus.OBSERVED, EvidenceStatus.DERIVED}
_ROUTE_RULES = ("trace_width_mm", "clearance_mm", "via_diameter_mm", "via_clearance_mm")
_OPTIONAL_ROUTE_RULES = ("via_drill_mm",)


class AutodesignIrError(ValueError):
    """Stable fail-closed diagnostic for PCB-IR auto-design adaptation."""

    def __init__(self, code: str):
        super().__init__(code)
        self.code = code


def decode_autodesign_ir_request(value: dict) -> tuple[Board, dict, Decimal]:
    """Decode one explicit PCB-IR board and typed design facts from JSON."""
    if not isinstance(value, dict) or set(value) != {"pcb_ir", "board_id", "grid_pitch_mm", "rules"}:
        raise AutodesignIrError("autodesign_ir_request_invalid")
    if not isinstance(value["pcb_ir"], dict) or not isinstance(value["board_id"], str) or \
            not isinstance(value["grid_pitch_mm"], str) or not isinstance(value["rules"], dict):
        raise AutodesignIrError("autodesign_ir_request_invalid")
    try:
        import json

        ir = decode_ir(json.dumps(value["pcb_ir"], ensure_ascii=False, separators=(",", ":")))
    except (TypeError, ValueError, RecursionError):
        raise AutodesignIrError("autodesign_ir_document_invalid") from None
    matches = [board for board in ir.project.boards if board.board_id == value["board_id"]]
    if len(matches) != 1:
        raise AutodesignIrError("autodesign_ir_board_identity_ambiguous")
    raw_rules = value["rules"]
    required_keys = {"allowed_layers_by_net", "max_vias_by_net"}
    allowed_keys = (required_keys | set(_ROUTE_RULES) | {"edge_clearance_mm"} |
                    set(_OPTIONAL_ROUTE_RULES) | {"differential_pair_rules", "pad_kinds_by_id",
                                                  "allowed_rotations", "footprint_envelopes"})
    if not required_keys <= set(raw_rules) or not set(raw_rules) <= allowed_keys:
        raise AutodesignIrError("autodesign_ir_rules_invalid")
    try:
        rules = {key: _decode(Fact[Quantity], raw_rules[key]) for key in (
            *_ROUTE_RULES, "edge_clearance_mm") if key in raw_rules}
        rules.update({key: _decode(Fact[Quantity], raw_rules[key])
                      for key in _OPTIONAL_ROUTE_RULES if key in raw_rules})
        raw_envelopes = raw_rules.get("footprint_envelopes", {})
        if not isinstance(raw_envelopes, dict):
            raise ValueError("footprint_envelopes_invalid")
        envelopes = {}
        for footprint_id, item in raw_envelopes.items():
            if not isinstance(item, dict) or set(item) != {"width", "height"}:
                raise ValueError("footprint_envelope_invalid")
            envelopes[footprint_id] = FootprintEnvelope(
                footprint_id, _decode(Fact[Quantity], item["width"]), _decode(Fact[Quantity], item["height"]))
        raw_pad_kinds = raw_rules.get("pad_kinds_by_id", {})
        if not isinstance(raw_pad_kinds, dict):
            raise ValueError("pad_kinds_invalid")
        pad_kinds = {key: _decode(Fact[str], item) for key, item in raw_pad_kinds.items()}
        raw_rotations = raw_rules.get("allowed_rotations", {})
        if not isinstance(raw_rotations, dict):
            raise ValueError("allowed_rotations_invalid")
        for key in ("allowed_layers_by_net", "max_vias_by_net"):
            if not isinstance(raw_rules[key], dict):
                raise ValueError("design_policy_invalid")
        rules.update({"footprint_envelopes": envelopes,
                      "allowed_rotations": raw_rotations,
                      "pad_kinds_by_id": pad_kinds,
                      "allowed_layers_by_net": raw_rules["allowed_layers_by_net"],
                      "max_vias_by_net": raw_rules["max_vias_by_net"]})
        if "differential_pair_rules" in raw_rules:
            if not isinstance(raw_rules["differential_pair_rules"], dict):
                raise ValueError("differential_pair_rules_invalid")
            rules["differential_pair_rules"] = raw_rules["differential_pair_rules"]
        rules["_captured_footprint_definitions"] = {
            row.identity.native_id: row for row in ir.project.footprints
            if row.identity.adapter_id == matches[0].identity.adapter_id
        }
        return matches[0], rules, Decimal(value["grid_pitch_mm"])
    except (KeyError, TypeError, ValueError, InvalidOperation):
        raise AutodesignIrError("autodesign_ir_rules_invalid") from None


def _known(fact, code):
    if not isinstance(fact, Fact) or fact.status not in _USABLE or fact.value is None:
        raise AutodesignIrError(code)
    if not fact.evidence_refs:
        raise AutodesignIrError("autodesign_ir_evidence_missing")
    return fact.value


def _mm(quantity, code):
    if not isinstance(quantity, Quantity):
        raise AutodesignIrError(code)
    factors = {LengthUnit.MM: Decimal("1"), LengthUnit.MIL: Decimal("0.0254"),
               LengthUnit.UM: Decimal("0.001"), LengthUnit.INCH: Decimal("25.4")}
    try:
        value = Decimal(str(quantity.value)) * factors[quantity.unit]
    except (InvalidOperation, TypeError, KeyError):
        raise AutodesignIrError(code) from None
    if not value.is_finite():
        raise AutodesignIrError(code)
    return value


def _source_set(refs):
    return {(ref.artifact_sha256, ref.capture_id, ref.native_document.adapter_id,
             ref.native_document.document_type, ref.native_document.native_id) for ref in refs}


def _require_board_sources(board, facts, reference_groups, code, *, component=None, scoped_facts=()):
    board_sources = _source_set(board.evidence_refs)
    if len(board_sources) != 1 or any(source[2] != board.identity.adapter_id for source in board_sources):
        raise AutodesignIrError(code)
    component_scope = None
    if component is not None:
        if component.identity.adapter_id != board.identity.adapter_id or \
                component.identity.native_id != component.component_id:
            raise AutodesignIrError(code)
        component_sources = _source_set(component.evidence_refs)
        if component_sources != board_sources:
            raise AutodesignIrError(code)
        component_scope = _identity_scope(component.evidence_refs, "component", component.component_id, code)[0]
    for refs in reference_groups:
        if not refs or not _source_set(refs).issubset(board_sources):
            raise AutodesignIrError(code)
    for fact in facts:
        if not isinstance(fact, Fact):
            raise AutodesignIrError(code)
        if fact.status not in _USABLE or fact.value is None:
            continue
        if not fact.evidence_refs or not _source_set(fact.evidence_refs).issubset(board_sources):
            raise AutodesignIrError(code)
        for ref in fact.evidence_refs:
            if component is not None:
                if ref.native_object_id is not None and ref.native_object_id != component.component_id:
                    raise AutodesignIrError(code)
                structured = isinstance(ref.field_path, str) and ref.field_path.startswith((
                    "/details/", "/kicad_pcb/", "/components/"))
                if structured and not _entity_field_path(ref.field_path, "component", component.component_id):
                    raise AutodesignIrError(code)
                if _entity_field_path(ref.field_path, "component", component.component_id):
                    path = ref.field_path
                    if path.startswith("/details/components/"):
                        path = "/".join(path.split("/")[:4])
                    elif path.startswith("/components/"):
                        path = "/".join(path.split("/")[:3])
                    if path != component_scope:
                        raise AutodesignIrError(code)
    for fact in scoped_facts:
        if not isinstance(fact, Fact) or fact.status not in _USABLE or fact.value is None:
            continue
        if not fact.evidence_refs or any(
                (isinstance(ref.field_path, str) and
                 ref.field_path.startswith(("/details/", "/kicad_pcb/", "/components/")) and
                 not _entity_field_path(ref.field_path, "component", component.component_id)) or
                (ref.native_object_id is not None and ref.native_object_id != component.component_id)
                for ref in fact.evidence_refs):
            raise AutodesignIrError(code)


def _require_footprint_envelope_sources(board, footprint_id: str, facts, code: str) -> None:
    board_sources = _source_set(board.evidence_refs)
    if len(board_sources) != 1 or any(source[2] != board.identity.adapter_id for source in board_sources):
        raise AutodesignIrError(code)
    for fact in facts:
        if not isinstance(fact, Fact) or fact.status not in _USABLE or fact.value is None:
            continue
        if not fact.evidence_refs or not _source_set(fact.evidence_refs).issubset(board_sources):
            raise AutodesignIrError(code)
        for ref in fact.evidence_refs:
            if ref.native_object_id is not None and ref.native_object_id != footprint_id:
                raise AutodesignIrError(code)
            path = ref.field_path
            if isinstance(path, str) and path.startswith("/footprints/"):
                expected_prefix = f"/footprints/{footprint_id}/"
                if not path.startswith(expected_prefix):
                    raise AutodesignIrError(code)


def _rules_for_board(board: Board, rules: Mapping) -> dict:
    if not isinstance(rules, Mapping):
        raise AutodesignIrError("autodesign_ir_rules_required")
    route_rules = {key: value for key, value in rules.items()
                   if key in {*_ROUTE_RULES, "edge_clearance_mm", *_OPTIONAL_ROUTE_RULES}}
    report = extract_design_constraints(board)
    if board.constraints:
        if report.unresolved_constraints:
            raise AutodesignIrError("autodesign_ir_constraints_unresolved")
        captured_rules = report.routing_input_facts()
        for key in (*_ROUTE_RULES, "edge_clearance_mm"):
            captured = captured_rules.get(key)
            supplied = route_rules.get(key)
            if captured is None:
                continue
            if supplied is not None and (not isinstance(supplied, Fact) or supplied.status not in _USABLE or
                    supplied.value is None or _mm(supplied.value, "autodesign_ir_global_rule_invalid") !=
                    _mm(captured.value, "autodesign_ir_global_rule_invalid")):
                raise AutodesignIrError("autodesign_ir_captured_rule_override")
            route_rules[key] = captured
        for key in _OPTIONAL_ROUTE_RULES:
            captured = captured_rules.get(key)
            supplied = route_rules.get(key)
            if captured is None:
                continue
            if supplied is not None and (not isinstance(supplied, Fact) or supplied.status not in _USABLE or
                    supplied.value is None or _mm(supplied.value, "autodesign_ir_via_drill_invalid") !=
                    _mm(captured.value, "autodesign_ir_via_drill_invalid")):
                raise AutodesignIrError("autodesign_ir_captured_rule_override")
            route_rules[key] = captured
        for key in ("clearance_mm", "edge_clearance_mm"):
            fact = report.placement[key]
            if fact.status is not EvidenceStatus.OBSERVED or not fact.evidence_refs:
                raise AutodesignIrError("autodesign_ir_placement_rules_incomplete")
            supplied = route_rules.get(key)
            if supplied is None:
                raise AutodesignIrError("autodesign_ir_global_rules_incomplete")
            if not isinstance(supplied, Fact) or supplied.status not in _USABLE or supplied.value is None or \
                    _mm(supplied.value, "autodesign_ir_placement_rules_invalid") != Decimal(str(fact.value)):
                # The routing adapter below independently checks all four rule facts.
                raise AutodesignIrError("autodesign_ir_captured_rule_override")
    if any(key not in route_rules for key in (*_ROUTE_RULES, "edge_clearance_mm")):
        raise AutodesignIrError("autodesign_ir_global_rules_incomplete")
    values = {key: _mm(_known(route_rules[key], "autodesign_ir_global_rule_unknown"),
                       "autodesign_ir_global_rule_invalid") for key in (*_ROUTE_RULES, "edge_clearance_mm")}
    if values["trace_width_mm"] <= 0 or values["via_diameter_mm"] <= 0 or any(
            values[key] < 0 for key in ("clearance_mm", "via_clearance_mm", "edge_clearance_mm")):
        raise AutodesignIrError("autodesign_ir_global_rule_invalid")
    if "via_drill_mm" in route_rules:
        drill = route_rules["via_drill_mm"]
        if not isinstance(drill, Fact):
            raise AutodesignIrError("autodesign_ir_via_drill_invalid")
        if drill.status in _USABLE and drill.value is not None:
            board_sources = {(ref.artifact_sha256, ref.capture_id) for ref in board.evidence_refs}
            if not board_sources or not any(
                    (ref.artifact_sha256, ref.capture_id) in board_sources for ref in drill.evidence_refs):
                raise AutodesignIrError("autodesign_ir_via_drill_evidence_target_mismatch")
            drill_mm = _mm(_known(drill, "autodesign_ir_via_drill_unknown"),
                           "autodesign_ir_via_drill_invalid")
            if drill_mm <= 0 or drill_mm >= values["via_diameter_mm"]:
                raise AutodesignIrError("autodesign_ir_via_drill_invalid")
    return route_rules


def _component_pose(component, frame_id: str):
    pose = _known(component.pose, "autodesign_ir_component_pose_unknown")
    if (pose.position.frame_id != frame_id or pose.angle_convention != "counterclockwise_from_x" or
            pose.side.status not in _USABLE or pose.side.value is not Side.TOP or
            pose.mirrored_x.status not in _USABLE or pose.mirrored_x.value is not False):
        raise AutodesignIrError("autodesign_ir_component_pose_unsupported")
    angle = Decimal(str(pose.angle_degrees))
    if not angle.is_finite() or angle not in {Decimal(0), Decimal(90), Decimal(180), Decimal(270)}:
        raise AutodesignIrError("autodesign_ir_component_rotation_unsupported")
    return pose, angle, _mm(pose.position.x, "autodesign_ir_component_pose_invalid"), \
        _mm(pose.position.y, "autodesign_ir_component_pose_invalid")


def build_autodesign_problem(board: Board, rules: Mapping, grid_pitch_mm: str | Decimal) -> dict:
    """Construct ``run_autodesign`` input without deriving missing hard facts.

    In addition to canonical routing rule facts, ``rules`` must provide explicit
    optional ``footprint_envelopes``, ``allowed_rotations`` and ``pad_kinds_by_id``,
    ``allowed_layers_by_net`` and ``max_vias_by_net`` mappings. Pad kinds are
    retained as input facts because the PCB-IR shape alone cannot certify SMD.
    Supported non-circular SMD shapes use a circumscribed-circle routing
    envelope; their source shape and measured dimensions stay attached as
    provenance and are not presented as exact native geometry.
    """
    if not isinstance(board, Board):
        raise AutodesignIrError("autodesign_ir_board_required")
    if not isinstance(rules, Mapping):
        raise AutodesignIrError("autodesign_ir_rules_required")
    pairs = board.differential_pairs
    pair_coverage = board.coverage.get("differential_pairs")
    if (pairs is None or pair_coverage is None or pair_coverage.status is not CoverageStatus.COMPLETE or
            pair_coverage.expected != len(pairs) or pair_coverage.observed != len(pairs)):
        raise AutodesignIrError("autodesign_ir_differential_pair_inventory_incomplete")
    differential_pair_rules = rules.get("differential_pair_rules")
    for component in board.components:
        for pin in component.pins:
            pair_class = getattr(pin, "differential_pair_class", None)
            if (isinstance(pair_class, Fact) and pair_class.status in _USABLE and
                    isinstance(pair_class.value, str) and pair_class.value.strip()):
                raise AutodesignIrError("autodesign_ir_differential_pair_unsupported")
    for key in ("frames", "components", "nets", "layers", "primitives", "pads", "constraints"):
        coverage = board.coverage.get(key)
        if coverage is None or coverage.status is not CoverageStatus.COMPLETE:
            if key == "primitives" and coverage is not None:
                primitive_reasons = {
                    "other_board_primitive_categories_not_enumerated": "primitive_categories_unenumerated",
                    "some_supported_primitive_inventory_or_identity_is_incomplete":
                        "primitive_inventory_or_identity_incomplete",
                    "primitive_inventory_api_unavailable": "primitive_inventory_api_unavailable",
                    "primitive_inventory_unreadable": "primitive_inventory_unreadable",
                    "primitive_inventory_or_identity_reconciliation_incomplete":
                        "primitive_inventory_identity_reconciliation_incomplete",
                }
                diagnostic = primitive_reasons.get(coverage.omitted_reason)
                if diagnostic:
                    raise AutodesignIrError(f"autodesign_ir_{diagnostic}")
            raise AutodesignIrError(f"autodesign_ir_{key}_coverage_incomplete")
    supplied_rules = _rules_for_board(board, rules)
    envelopes = rules.get("footprint_envelopes")
    rotations = rules.get("allowed_rotations", {})
    pad_kinds = rules.get("pad_kinds_by_id", {})
    layers_by_net = rules.get("allowed_layers_by_net")
    vias_by_net = rules.get("max_vias_by_net")
    if not all(isinstance(value, Mapping) for value in (rotations, pad_kinds, layers_by_net, vias_by_net)) or \
            (envelopes is not None and not isinstance(envelopes, Mapping)):
        raise AutodesignIrError("autodesign_ir_explicit_design_facts_required")
    envelope_by_identity = dict(envelopes or {})
    footprint_definitions = rules.get("_captured_footprint_definitions", {})
    if not isinstance(footprint_definitions, Mapping):
        footprint_definitions = {}
    for footprint_id, definition in footprint_definitions.items():
        if not isinstance(definition, FootprintDefinition) or definition.identity.adapter_id != board.identity.adapter_id:
            continue
        if footprint_id in envelope_by_identity:
            continue
        bounds = definition.full_bbox
        if not isinstance(bounds, Fact) or bounds.status not in _USABLE or not isinstance(bounds.value, Mapping):
            continue
        quantities = [bounds.value.get(key) for key in ("minX", "minY", "maxX", "maxY")]
        if any(not isinstance(item, Quantity) or item.unit not in {LengthUnit.MM, LengthUnit.MIL,
                LengthUnit.UM, LengthUnit.INCH} for item in quantities) or not bounds.evidence_refs:
            continue
        coordinates = [_mm(item, "autodesign_ir_component_envelope_invalid") for item in quantities]
        width = max(abs(coordinates[0]), abs(coordinates[2])) * 2
        height = max(abs(coordinates[1]), abs(coordinates[3])) * 2
        if width <= 0 or height <= 0:
            continue
        width_fact = Fact(EvidenceStatus.DERIVED, Quantity(width, LengthUnit.MM), bounds.evidence_refs,
                          ("footprint_full_bbox_symmetric_anchor_envelope",))
        height_fact = Fact(EvidenceStatus.DERIVED, Quantity(height, LengthUnit.MM), bounds.evidence_refs,
                           ("footprint_full_bbox_symmetric_anchor_envelope",))
        envelope_by_identity[footprint_id] = FootprintEnvelope(footprint_id, width_fact, height_fact)
    envelopes = envelope_by_identity

    board_frames = [frame for frame in board.frames if frame.kind is FrameKind.BOARD]
    if len(board_frames) != 1:
        raise AutodesignIrError("autodesign_ir_board_frame_ambiguous")
    frame = board_frames[0]
    if frame.unit not in (LengthUnit.MM, LengthUnit.MIL, LengthUnit.UM, LengthUnit.INCH) or \
            _known(frame.handedness, "autodesign_ir_board_handedness_unknown") is not Handedness.RIGHT:
        raise AutodesignIrError("autodesign_ir_board_frame_unsupported")
    components = {}
    placements = []
    for component in board.components:
        reference = _known(component.reference, "autodesign_ir_component_reference_unknown")
        footprint = _known(component.footprint_identity, "autodesign_ir_footprint_identity_unknown")
        if (component.identity.adapter_id != board.identity.adapter_id or
                component.identity.native_id != component.component_id or
                footprint.adapter_id != board.identity.adapter_id):
            raise AutodesignIrError("autodesign_ir_component_identity_invalid")
        envelope = envelopes.get(footprint.native_id)
        if not isinstance(envelope, FootprintEnvelope) or envelope.footprint_id != footprint.native_id:
            raise AutodesignIrError("autodesign_ir_component_envelope_unknown")
        width = _mm(_known(envelope.width, "autodesign_ir_component_envelope_unknown"),
                    "autodesign_ir_component_envelope_invalid")
        height = _mm(_known(envelope.height, "autodesign_ir_component_envelope_unknown"),
                     "autodesign_ir_component_envelope_invalid")
        _require_footprint_envelope_sources(
            board, envelope.footprint_id, (envelope.width, envelope.height),
            "autodesign_ir_component_envelope_evidence_target_mismatch",
        )
        if width <= 0 or height <= 0 or reference in components:
            raise AutodesignIrError("autodesign_ir_component_identity_or_envelope_invalid")
        pose, angle, x, y = _component_pose(component, frame.frame_id)
        lock_known = (component.locked.status in _USABLE and component.fixed.status in _USABLE and
                      component.locked.value is not None and component.fixed.value is not None)
        locked = (component.locked.value is True or component.fixed.value is True) if lock_known else True
        _require_board_sources(
            board, (component.reference, component.footprint_identity, component.pose, pose.side,
                    pose.mirrored_x, component.locked, component.fixed),
            (component.evidence_refs,), "autodesign_ir_component_evidence_target_mismatch",
            component=component, scoped_facts=(component.reference, component.pose, pose.side,
                                               pose.mirrored_x, component.locked, component.fixed))
        allowed = [int(angle)] if locked else rotations.get(reference, [int(angle)])
        if (not isinstance(allowed, Sequence) or isinstance(allowed, (str, bytes)) or not allowed or
                any(type(item) is not int or item not in (0, 90, 180, 270) for item in allowed)):
            raise AutodesignIrError("autodesign_ir_allowed_rotations_unknown")
        components[component.component_id] = {"reference": reference, "pose": pose,
                                                "width": width, "height": height,
                                                "rotation": int(angle), "locked": locked}
        placements.append({"reference": reference, "width": str(width), "height": str(height),
                           "pose": {"x": str(x), "y": str(y), "rotation": int(angle)},
                           "locked": locked, "allowed_rotations": list(allowed)})

    pad_rows = tuple((component.component_id, pad) for component in board.components for pad in component.pads)
    try:
        graph, _ = _graph_for_pad_frames(board, pad_rows, frame)
        _outline_ring, _outline_holes, outline_bounds, _outline_rectangular, _outline_error = _routing_board_outline(
            board, graph, frame,
        )
        with localcontext() as context:
            context.prec = 192
            x0, y0, x1, y1 = tuple(
                Decimal(value.numerator) / Decimal(value.denominator) for value in outline_bounds
            )
    except RoutingIrError as error:
        raise AutodesignIrError("autodesign_ir_" + error.code.removeprefix("routing_ir_")) from None
    pitch = Decimal(str(grid_pitch_mm))
    if not pitch.is_finite() or pitch <= 0:
        raise AutodesignIrError("autodesign_ir_grid_pitch_invalid")
    for component in board.components:
        for pad in component.pads:
            kind_fact = pad_kinds.get(pad.pad_id)
            if (isinstance(kind_fact, Fact) and kind_fact.status in _USABLE and
                    isinstance(kind_fact.value, str) and kind_fact.value in {"tht", "pth", "npth"} and
                    (not isinstance(pad.layer_ids, Fact) or pad.layer_ids.status not in _USABLE or
                     pad.layer_ids.value is None)):
                raise AutodesignIrError(
                    "autodesign_ir_pad_layer_span_unknown" if kind_fact.value == "npth" else
                    "autodesign_ir_tht_pad_layer_span_unknown",
                )
    try:
        route_problem, provenance = build_routing_problem(
            board, grid_pitch_mm=pitch, rules=supplied_rules, include_multi_terminal_nets=True,
            allow_annular_pad_terminals=True, differential_pair_rules=differential_pair_rules,
        )
    except RoutingIrError as error:
        raise AutodesignIrError("autodesign_ir_" + error.code.removeprefix("routing_ir_")) from None
    via_drill = supplied_rules.get("via_drill_mm")
    if via_drill is not None and via_drill.status in _USABLE and via_drill.value is not None:
        route_problem["rules"]["via_drill_mm"] = str(_mm(
            _known(via_drill, "autodesign_ir_via_drill_unknown"), "autodesign_ir_via_drill_invalid"))
    else:
        route_problem["rules"]["via_drill_mm"] = None
    active_layers = route_problem["board"]["layers"]
    layer_name = {}
    for layer in board.layers:
        if layer.copper.status in _USABLE and layer.copper.value is True and layer.enabled.status in _USABLE and layer.enabled.value is True:
            layer_name[layer.layer_id] = _known(layer.name, "autodesign_ir_layer_name_unknown")

    placement_clearance = _mm(_known(supplied_rules["clearance_mm"], "autodesign_ir_placement_rules_incomplete"),
                              "autodesign_ir_placement_rules_invalid")
    edge_clearance = _mm(_known(supplied_rules["edge_clearance_mm"], "autodesign_ir_placement_rules_incomplete"),
                         "autodesign_ir_placement_rules_invalid")
    board_outline_keepouts = []
    board_outline_grid_obstacles = []
    physical_polygon_keepouts = []
    physical_polygon_grid_obstacles = []
    if not _outline_rectangular:
        outline_rows = [row for row in route_problem["obstacles"]
                        if isinstance(row.get("id"), str) and
                        row["id"].startswith("board-outline:outside")]
        if not outline_rows or len(outline_rows) > 10_000:
            raise AutodesignIrError("autodesign_ir_outline_obstacle_limit_exceeded")
        board_outline_grid_obstacles = [{
            "id": row["id"], "min_x": row["min_x"], "min_y": row["min_y"],
            "max_x": row["max_x"], "max_y": row["max_y"],
            "layers": list(active_layers), "preview_kind": "keepout", "preview_hidden": True,
        } for row in outline_rows]
        with localcontext() as context:
            context.prec = 192
            cell_margin = pitch / 2 + edge_clearance
            for row in outline_rows:
                bounds = tuple(row.get(key) for key in ("min_x", "min_y", "max_x", "max_y"))
                if any(type(value) is not int for value in bounds):
                    raise AutodesignIrError("autodesign_ir_outline_obstacle_invalid")
                min_x, min_y, max_x, max_y = bounds
                board_outline_keepouts.append({
                    "bounds_mm": {
                        "min_x": str(x0 + pitch * min_x - cell_margin),
                        "min_y": str(y0 + pitch * min_y - cell_margin),
                        "max_x": str(x0 + pitch * max_x + cell_margin),
                        "max_y": str(y0 + pitch * max_y + cell_margin),
                    },
                    "layers": list(active_layers),
                    "preview_kind": "keepout",
                    "placement_only": True,
                    "preview_hidden": True,
                })

    for physical in provenance["physical_obstacles"]:
        if physical.get("source_geometry") not in {
                "polygon_supercover_grid_cells", "circle_supercover_grid_cells"}:
            continue
        base_id = f"physical-region:{physical['id']}"
        grid_rows = [row for row in route_problem["obstacles"]
                     if row.get("id") == base_id or
                     isinstance(row.get("id"), str) and row["id"].startswith(base_id + ":region-")]
        if not grid_rows or len(grid_rows) > 20_000:
            raise AutodesignIrError("autodesign_ir_polygon_obstacle_inventory_invalid")
        obstacle_kind = physical.get("kind")
        preview_kind = obstacle_kind if obstacle_kind in {"cutout", "hole", "keepout"} else "keepout"
        for row in grid_rows:
            bounds = tuple(row.get(key) for key in ("min_x", "min_y", "max_x", "max_y"))
            layers = row.get("layers")
            if (any(type(value) is not int for value in bounds) or
                    not isinstance(layers, list) or not layers or
                    any(layer not in active_layers for layer in layers)):
                raise AutodesignIrError("autodesign_ir_polygon_obstacle_invalid")
            min_x, min_y, max_x, max_y = bounds
            physical_polygon_grid_obstacles.append({
                "id": row["id"], "min_x": min_x, "min_y": min_y,
                "max_x": max_x, "max_y": max_y, "layers": list(layers),
                "preview_kind": preview_kind, "preview_hidden": True,
            })
            physical_polygon_keepouts.append({
                "bounds_mm": {
                    "min_x": str(x0 + pitch * min_x),
                    "min_y": str(y0 + pitch * min_y),
                    "max_x": str(x0 + pitch * (max_x + 1)),
                    "max_y": str(y0 + pitch * (max_y + 1)),
                },
                "layers": list(layers), "preview_kind": preview_kind,
                "placement_only": True,
            })

    npth_obstacle_ids = {row["id"] for row in provenance["physical_obstacles"]
                         if row.get("kind") == "physical_pad_hole"}
    plated_hole_ids = {pad.pad_id for component in board.components for pad in component.pads
                        if isinstance(pad.plated, Fact) and pad.plated.status in _USABLE and
                        pad.plated.value is True}
    surface_pad_ids = {pad.pad_id for component in board.components for pad in component.pads
                       if isinstance(pad.plated, Fact) and pad.plated.status in _USABLE and
                       pad.plated.value is False and
                       isinstance(pad.shape.hole_diameter, Fact) and
                       "native_pad_hole_not_applicable" in pad.shape.hole_diameter.limitation_codes and
                       isinstance(pad.net_id, Fact) and pad.net_id.status in _USABLE and
                       isinstance(pad.net_id.value, NetReference) and pad.net_id.value.net_id is not None and
                       isinstance(pad.layer_ids, Fact) and pad.layer_ids.status in _USABLE and
                       isinstance(pad.layer_ids.value, tuple) and len(pad.layer_ids.value) == 1 and
                       pad.layer_ids.value[0] in layer_name}
    pad_facts = {}
    component_by_id = {component.component_id: component for component in board.components}
    for component in board.components:
        owner = components[component.component_id]
        for pad in component.pads:
            position = _known(pad.local_position, "autodesign_ir_pad_position_unknown")
            local_frame = next((item for item in board.frames if item.frame_id == position.frame_id), None)
            if (local_frame is None or local_frame.kind is not FrameKind.FOOTPRINT_LOCAL or
                    local_frame.parent_id != frame.frame_id or local_frame.to_parent is None):
                raise AutodesignIrError("autodesign_ir_pad_frame_unsupported")
            transform = _known(local_frame.to_parent, "autodesign_ir_pad_frame_transform_unknown")
            angle = owner["rotation"]
            expected_matrix = {0: (Decimal(1), Decimal(0), Decimal(0), Decimal(1)),
                               90: (Decimal(0), Decimal(1), Decimal(-1), Decimal(0)),
                               180: (Decimal(-1), Decimal(0), Decimal(0), Decimal(-1)),
                               270: (Decimal(0), Decimal(-1), Decimal(1), Decimal(0))}[angle]
            if transform.matrix != expected_matrix or _mm(transform.offset_x, "autodesign_ir_pad_frame_transform_invalid") != \
                    _mm(owner["pose"].position.x, "autodesign_ir_component_pose_invalid") or \
                    _mm(transform.offset_y, "autodesign_ir_pad_frame_transform_invalid") != \
                    _mm(owner["pose"].position.y, "autodesign_ir_component_pose_invalid"):
                raise AutodesignIrError("autodesign_ir_pad_frame_component_pose_mismatch")
            kind = _known(pad.shape.kind, "autodesign_ir_pad_shape_unknown")
            width = _mm(_known(pad.shape.width, "autodesign_ir_pad_dimension_unknown"),
                        "autodesign_ir_pad_dimension_invalid")
            height = _mm(_known(pad.shape.height, "autodesign_ir_pad_dimension_unknown"),
                         "autodesign_ir_pad_dimension_invalid")
            pad_kind_fact = pad_kinds.get(pad.pad_id)
            if isinstance(pad_kind_fact, Fact) and pad_kind_fact.status is EvidenceStatus.CONFLICT:
                raise AutodesignIrError("autodesign_ir_pad_kind_conflict")
            missing_pad_kind = (pad_kind_fact is None or
                                isinstance(pad_kind_fact, Fact) and
                                pad_kind_fact.status is EvidenceStatus.UNKNOWN and
                                pad_kind_fact.value is None)
            derived_npth = pad.pad_id in npth_obstacle_ids and missing_pad_kind
            derived_tht = pad.pad_id in plated_hole_ids and missing_pad_kind
            derived_smd = pad.pad_id in surface_pad_ids and missing_pad_kind
            pad_kind = ("npth" if derived_npth else "tht" if derived_tht else
                        "smd" if derived_smd else
                        _known(pad_kind_fact, "autodesign_ir_pad_kind_unknown"))
            if not isinstance(pad_kind, str):
                raise AutodesignIrError("autodesign_ir_pad_kind_unknown")
            if not (derived_npth or derived_tht or derived_smd):
                try:
                    _require_sources_bound_to_pad(
                        pad, (pad_kind_fact,), "autodesign_ir_pad_kind_evidence_target_mismatch")
                except RoutingIrError:
                    raise AutodesignIrError("autodesign_ir_pad_kind_evidence_target_mismatch")
            owner_component = component_by_id[component.component_id]
            footprint_identity = _known(owner_component.footprint_identity,
                                        "autodesign_ir_footprint_identity_unknown")
            pad_sources = _source_set(pad.evidence_refs)
            is_tht_pad = pad_kind in {"tht", "pth"}
            is_npth_pad = pad_kind == "npth"
            if ((pad.pad_id in npth_obstacle_ids) != is_npth_pad or
                    (pad.pad_id in plated_hole_ids) != is_tht_pad or
                    (pad.pad_id in surface_pad_ids) != (pad_kind == "smd")):
                raise AutodesignIrError("autodesign_ir_pad_kind_hole_conflict")
            if (kind not in {ShapeKind.CIRCLE, ShapeKind.RECTANGLE, ShapeKind.OVAL, ShapeKind.ELLIPSE} or
                    width <= 0 or height <= 0 or
                    (kind is ShapeKind.CIRCLE and width != height)):
                raise AutodesignIrError("autodesign_ir_pad_shape_unsupported")
            if (is_tht_pad or is_npth_pad) and (not isinstance(pad.layer_ids, Fact) or
                               pad.layer_ids.status not in _USABLE or pad.layer_ids.value is None):
                raise AutodesignIrError("autodesign_ir_pad_layer_span_unknown")
            layer_ids = _known(pad.layer_ids, "autodesign_ir_pad_layers_unknown")
            if (not isinstance(layer_ids, tuple) or not layer_ids or
                    len(set(layer_ids)) != len(layer_ids) or
                    any(not isinstance(layer_id, str) or layer_id not in layer_name for layer_id in layer_ids)):
                raise AutodesignIrError("autodesign_ir_tht_pad_layer_span_incomplete" if is_tht_pad else
                                        "autodesign_ir_pad_layer_identity_incomplete")
            if pad_kind == "smd":
                if _known(pad.plated, "autodesign_ir_pad_plating_unknown") is not False:
                    raise AutodesignIrError("autodesign_ir_nonplated_smd_pad_required")
                if len(layer_ids) != 1:
                    raise AutodesignIrError("autodesign_ir_single_active_pad_layer_required")
                pad_layer_names = [layer_name[layer_ids[0]]]
            elif is_tht_pad:
                if kind is not ShapeKind.CIRCLE:
                    raise AutodesignIrError("autodesign_ir_tht_pad_shape_unsupported")
                if _known(pad.plated, "autodesign_ir_pad_plating_unknown") is not True:
                    raise AutodesignIrError("autodesign_ir_tht_pad_must_be_plated")
                hole_fact = pad.shape.hole_diameter
                try:
                    _require_sources_bound_to_pad(
                        pad, (hole_fact, pad.raw_hole_offset_x, pad.raw_hole_offset_y),
                        "autodesign_ir_pad_hole_evidence_target_mismatch")
                except RoutingIrError as error:
                    raise AutodesignIrError(error.code.replace("routing_ir_", "autodesign_ir_", 1)) from None
                hole_diameter = _mm(_known(hole_fact, "autodesign_ir_pad_hole_diameter_unknown"),
                                    "autodesign_ir_pad_hole_diameter_invalid")
                if not _source_set(hole_fact.evidence_refs).issubset(pad_sources):
                    raise AutodesignIrError("autodesign_ir_pad_hole_evidence_target_mismatch")
                if hole_diameter <= 0 or hole_diameter >= width or hole_diameter >= height:
                    raise AutodesignIrError("autodesign_ir_pad_hole_diameter_invalid")
                hole_offsets = []
                for offset_fact, field_name in (
                    (pad.raw_hole_offset_x, "autodesign_ir_pad_hole_offset_x_unknown"),
                    (pad.raw_hole_offset_y, "autodesign_ir_pad_hole_offset_y_unknown"),
                ):
                    offset = _known(offset_fact, field_name)
                    if not _source_set(offset_fact.evidence_refs).issubset(pad_sources):
                        raise AutodesignIrError("autodesign_ir_pad_hole_offset_evidence_target_mismatch")
                    if not isinstance(offset, Decimal) or not offset.is_finite():
                        raise AutodesignIrError("autodesign_ir_pad_hole_offset_invalid")
                    if offset != 0:
                        raise AutodesignIrError("autodesign_ir_pad_hole_offset_unsupported")
                    hole_offsets.append(offset)
                if set(layer_ids) != set(layer_name):
                    raise AutodesignIrError("autodesign_ir_tht_pad_layer_span_incomplete")
                pad_layer_names = [layer_name[layer_id] for layer_id in layer_ids]
            elif is_npth_pad:
                if _known(pad.plated, "autodesign_ir_pad_plating_unknown") is not False:
                    raise AutodesignIrError("autodesign_ir_npth_pad_must_be_unplated")
                hole_fact = pad.shape.hole_diameter
                hole_diameter = _mm(
                    _known(hole_fact, "autodesign_ir_pad_hole_diameter_unknown"),
                    "autodesign_ir_pad_hole_diameter_invalid",
                )
                if not _source_set(hole_fact.evidence_refs).issubset(pad_sources):
                    raise AutodesignIrError("autodesign_ir_pad_hole_evidence_target_mismatch")
                hole_offsets = []
                for axis, offset_fact in (("x", pad.raw_hole_offset_x),
                                          ("y", pad.raw_hole_offset_y)):
                    offset = _known(
                        offset_fact, f"autodesign_ir_pad_hole_offset_{axis}_unknown",
                    )
                    if not _source_set(offset_fact.evidence_refs).issubset(pad_sources):
                        raise AutodesignIrError("autodesign_ir_pad_hole_offset_evidence_target_mismatch")
                    if not isinstance(offset, Decimal) or not offset.is_finite() or offset != 0:
                        raise AutodesignIrError("autodesign_ir_pad_hole_offset_unsupported")
                    hole_offsets.append(offset)
                pad_layer_names = list(active_layers)
                envelope_diameter = hole_diameter
            else:
                raise AutodesignIrError("autodesign_ir_pad_kind_unsupported")
            pad_net = _known(pad.net_id, "autodesign_ir_pad_net_unknown")
            if not isinstance(pad_net, NetReference):
                raise AutodesignIrError("autodesign_ir_pad_net_unknown")
            if is_npth_pad and pad_net.net_id is not None:
                raise AutodesignIrError("autodesign_ir_npth_pad_net_unsupported")
            # The axis-aligned obstacle model accepts only circles. For a
            # measured rectangle/oval/ellipse, the circumscribed circle keeps
            # every point of the pad inside the routing obstacle, even after a
            # quarter-turn component transform. Decimal.next_plus makes the
            # rounded square root conservative when it is not exactly finite.
            envelope_diameter = width if kind is ShapeKind.CIRCLE else \
                (width * width + height * height).sqrt().next_plus()
            if is_npth_pad:
                envelope_diameter = hole_diameter
            # IR footprint frames are kept separate from component poses; require
            # the observed frame transform and pose to agree before reusing offsets.
            pad_fact = {"id": pad.pad_id, "reference": owner["reference"],
                        "kind": "npth" if is_npth_pad else "smd" if pad_kind == "smd" else "tht",
                        "shape": "circle",
                        "x": str(_mm(position.x, "autodesign_ir_pad_position_invalid")),
                        "y": str(_mm(position.y, "autodesign_ir_pad_position_invalid")),
                        "diameter_mm": str(envelope_diameter),
                        "source_shape": kind.value,
                        "routing_envelope": {"kind": "native_round_hole" if is_npth_pad else
                                             "native_circle" if kind is ShapeKind.CIRCLE else
                                             "circumscribed_circle",
                                             "source_width_mm": str(width),
                                             "source_height_mm": str(height)},
                        "net_id": pad_net.net_id}
            if pad_kind == "smd":
                pad_fact["layer"] = pad_layer_names[0]
            elif is_tht_pad:
                pad_fact.update({
                    "layers": pad_layer_names,
                    "layer_span_basis": "observed_complete_copper_layer_inventory",
                    "plated": True,
                    "hole_diameter_mm": str(hole_diameter),
                    "hole_offset_x_mm": str(hole_offsets[0]),
                    "hole_offset_y_mm": str(hole_offsets[1]),
                })
            else:
                pad_fact.update({
                    "layers": pad_layer_names,
                    "layer_span_basis": "observed_active_copper_layer_inventory",
                    "plated": False,
                    "hole_diameter_mm": str(hole_diameter),
                    "hole_offset_x_mm": str(hole_offsets[0]),
                    "hole_offset_y_mm": str(hole_offsets[1]),
                })
            pad_facts[pad.pad_id] = pad_fact

    nets = []
    route_sources = [*route_problem["nets"], *route_problem.get("multi_terminal_nets", [])]
    for source in route_sources:
        net_id = source["id"]
        pad_ids = source["terminal_pad_ids"]
        allowed = layers_by_net.get(net_id)
        max_vias = vias_by_net.get(net_id)
        if (not isinstance(allowed, Sequence) or isinstance(allowed, (str, bytes)) or not allowed or
                any(layer not in active_layers for layer in allowed) or type(max_vias) is not int or
                not 0 <= max_vias <= 32):
            raise AutodesignIrError("autodesign_ir_net_routing_policy_unknown")
        nets.append({"id": net_id, "pad_ids": list(pad_ids),
                     "allowed_layers": list(allowed), "max_vias": max_vias,
                     **{key: source[key] for key in ("trace_width_mm", "clearance_mm", "via_diameter_mm",
                                                     "via_clearance_mm", "via_drill_mm") if key in source}})
    if provenance["omitted_nets"]:
        raise AutodesignIrError("autodesign_ir_net_topology_unsupported")
    used_pads = {pad_id for net in nets for pad_id in net["pad_ids"]}
    if (any(row["net_id"] is not None and row["id"] not in used_pads for row in pad_facts.values()) or
            any(pad_id not in pad_facts for pad_id in used_pads)):
        raise AutodesignIrError("autodesign_ir_net_inventory_incomplete")
    pad_references = {row["id"]: row["reference"] for row in pad_facts.values()}
    topology_nets = []
    for net in nets:
        member_references = sorted({pad_references[pad_id] for pad_id in net["pad_ids"]})
        if len(member_references) > 1:
            topology_nets.append({
                "components": member_references,
                "weight": str(Decimal(1) / Decimal(len(member_references) - 1)),
            })
    topology_clusters = derive_topology_clusters(
        topology_nets, basis="observed_pcb_ir_net_membership",
    )
    topology_grouping = {
        "algorithm": topology_clusters["algorithm"],
        "status": topology_clusters["status"],
        "basis": topology_clusters["basis"],
        "cluster_count": len(topology_clusters["groups"]),
        "semantic_function_inferred": False,
    }

    with localcontext() as context:
        context.prec = 192
        board_width, board_height = x1 - x0, y1 - y0
    moving_npth_ids = {identity for identity, row in pad_facts.items() if row["kind"] == "npth"}
    unassigned_pad_keepouts = []
    for unassigned in board.unassigned_pads or ():
        pad = unassigned.pad
        net_fact = pad.net_id
        if (net_fact.status not in _USABLE or not isinstance(net_fact.value, NetReference)):
            raise AutodesignIrError("autodesign_ir_unassigned_pad_net_unknown")
        if net_fact.value.net_id is not None:
            raise AutodesignIrError("autodesign_ir_unassigned_pad_net_unsupported")
        obstacle = provenance["pad_obstacles"].get(pad.pad_id)
        if not isinstance(obstacle, Mapping):
            raise AutodesignIrError("autodesign_ir_unassigned_pad_obstacle_missing")
        cell_bounds = tuple(obstacle.get(key) for key in ("min_x", "min_y", "max_x", "max_y"))
        obstacle_layers = obstacle.get("layers")
        if (any(type(value) is not int for value in cell_bounds) or
                not isinstance(obstacle_layers, list) or not obstacle_layers or
                any(not isinstance(layer, str) for layer in obstacle_layers)):
            raise AutodesignIrError("autodesign_ir_unassigned_pad_obstacle_invalid")
        min_x, min_y, max_x, max_y = cell_bounds
        unassigned_pad_keepouts.append({
            "bounds_mm": {
                "min_x": str(x0 + pitch * min_x),
                "min_y": str(y0 + pitch * min_y),
                "max_x": str(x0 + pitch * (max_x + 1)),
                "max_y": str(y0 + pitch * (max_y + 1)),
            },
            "layers": obstacle_layers,
            "preview_kind": "unassigned_pad",
        })
    keepouts = [{
        "bounds_mm": {"min_x": row["x"], "min_y": row["y"],
                       "max_x": row["x_max"], "max_y": row["y_max"]},
        "layers": row.get("layers", active_layers),
        "preview_kind": "physical_pad_hole" if row.get("kind") == "physical_pad_hole"
        else row.get("kind") if row.get("kind") in {"cutout", "hole", "keepout"} else "keepout",
    } for row in provenance["physical_obstacles"]
        if (not (row.get("kind") == "physical_pad_hole" and row["id"] in moving_npth_ids) and
            row.get("source_geometry") not in {
                "polygon_supercover_grid_cells", "circle_supercover_grid_cells"})]
    keepouts.extend(board_outline_keepouts)
    keepouts.extend(physical_polygon_keepouts)
    keepouts.extend(unassigned_pad_keepouts)
    if len(keepouts) > 10_000:
        raise AutodesignIrError("autodesign_ir_placement_obstacle_limit_exceeded")
    if len(board_outline_grid_obstacles) + len(physical_polygon_grid_obstacles) > 20_000:
        raise AutodesignIrError("autodesign_ir_routing_obstacle_limit_exceeded")
    with localcontext() as context:
        context.prec = 96
        def outline_coordinates(ring):
            return [[
                str(Decimal(point[0].numerator) / Decimal(point[0].denominator)),
                str(Decimal(point[1].numerator) / Decimal(point[1].denominator)),
            ] for point in ring]

        outline_points_mm = outline_coordinates(_outline_ring)
        outline_holes_mm = [outline_coordinates(ring) for ring in _outline_holes]
    return {
        "placement": {"board": {"board_id": board.identity.native_id, "frame_id": frame.frame_id,
                                  "unit": "mm", "x": str(x0), "y": str(y0),
                                  "width": str(board_width), "height": str(board_height),
                                  "outline_points_mm": outline_points_mm,
                                  "outline_holes_mm": outline_holes_mm},
                      "grid_pitch": str(pitch), "clearance": str(placement_clearance),
                      "edge_clearance": str(edge_clearance), "components": placements,
                      "nets": [], "keepouts": keepouts,
                      "functional_groups": topology_clusters["groups"],
                      "topology_grouping": topology_grouping},
        "routing": {"grid_pitch_mm": str(pitch), "layers": active_layers,
                    "existing_copper": "present" if any(
                        primitive.kind.value in {"track", "arc", "via", "copper_region"}
                        for primitive in board.primitives) else "empty",
                    "rules": {**route_problem["rules"], "edge_clearance_mm": str(edge_clearance)},
                    "differential_pairs": route_problem.get("differential_pairs", []),
                    "obstacles": [],
                    "grid_obstacles": [*board_outline_grid_obstacles, *physical_polygon_grid_obstacles]},
        "pads": list(pad_facts.values()), "nets": nets,
    }


def route_locked_board_from_ir(
    board: Board, rules: Mapping[str, Fact], grid_pitch_mm_candidates: Sequence[str | int | Decimal],
    ratline_pairs: list[dict], ratline_capture: Mapping, expected_capture_sha256: str,
) -> dict:
    """Route captured native ratlines without moving components or replacing copper.

    This route-only path requires an explicitly observed locked state for every
    component, and delegates complete primitive/Pad/Net validation and
    bounded fresh-state attempts to the existing PCB-IR route retry pipeline.
    """
    if not isinstance(board, Board) or not board.components:
        raise AutodesignIrError("autodesign_incremental_board_invalid")
    for component in board.components:
        if (not isinstance(component.locked, Fact) or component.locked.status not in _USABLE or
                component.locked.value is not True):
            raise AutodesignIrError("autodesign_incremental_component_not_locked")
        component_scope = _identity_scope(
            component.evidence_refs, "component", component.component_id,
            "autodesign_incremental_component_evidence_target_mismatch",
        )[0]
        lock_field_path = f"{component_scope}/primitiveLock"
        if (len(component.locked.evidence_refs) != 1 or
                component.locked.evidence_refs[0].field_path != lock_field_path):
            raise AutodesignIrError("autodesign_incremental_component_evidence_target_mismatch")
        _require_board_sources(
            board, (component.locked, component.pose), (component.evidence_refs,),
            "autodesign_incremental_component_evidence_target_mismatch",
            component=component, scoped_facts=(component.locked, component.pose),
        )
    try:
        result = route_board_ir_with_grid_retries(
            board, grid_pitch_mm_candidates=grid_pitch_mm_candidates, rules=rules,
            ratline_pairs=ratline_pairs, ratline_capture=ratline_capture,
            expected_capture_sha256=expected_capture_sha256,
        )
    except RoutingIrError as error:
        raise AutodesignIrError("autodesign_incremental_" +
                                error.code.removeprefix("routing_ir_")) from None
    result["incremental_mode"] = "locked_native_ratline_routing"
    result["existing_geometry_policy"] = "preserve_and_block"
    result["locked_component_count"] = len(board.components)
    result["eda_access"] = False
    result["design_writes"] = 0
    result["eda_written"] = False
    result["drc_verified"] = False
    result["manufacturing_verified"] = False
    return result
