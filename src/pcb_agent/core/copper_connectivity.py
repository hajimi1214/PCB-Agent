"""Conservative, EDA-independent copper connectivity analysis for one PCB-IR Board.

Only evidence-backed shapes with exact layer and dimensional facts enter the
contact graph. Unsupported geometry and incomplete inventories stay unknown;
this module does not perform DRC or certify electrical behavior.
"""
from __future__ import annotations

from dataclasses import dataclass
from decimal import Decimal, InvalidOperation
from fractions import Fraction
import json
from typing import Any, Mapping

from pcb_agent.core.geometry import (
    Capsule, Circle, Frame, FrameGraph, GeometryError, LayerShape, Point, Polygon, bounds,
    PrecisionProfile, Segment, Transform, convert, geometry_relation,
)
from pcb_agent.core.model import EvidenceStatus
from pcb_agent.core.pcb_ir_v1 import (
    Board, BoardPrimitive, Component, Coverage, CoverageStatus, EvidenceRef, Fact, FrameKind,
    Geometry, Layer, Net, NetReference, PhysicalPad, Point2D, PrimitiveKind, Quantity,
    ShapeKind,
    _polygon_holes_fact,
)


_VALUE_STATUSES = (EvidenceStatus.OBSERVED, EvidenceStatus.DERIVED)
_PROFILE = PrecisionProfile(Decimal("0.000000000001"), Decimal(0), Decimal(0))
MAX_GRAPH_NODES = 20_000
MAX_NARROW_PHASE_CONTACTS = 200_000
MAX_BROAD_PHASE_COMPARISONS = 800_000
MAX_SELECTED_PAIRS = 256
MAX_ROUTE_ROWS = 20_000


class _UnknownGeometry(ValueError):
    def __init__(self, code: str):
        self.code = code
        super().__init__(code)


@dataclass(frozen=True)
class _Node:
    node_id: str
    kind: str
    net_id: str
    layers: frozenset[str]
    shape: Any | None
    source_status: str
    drill_center: Point | None = None
    drill_radius: Decimal | None = None
    reason: str | None = None
    scope_id: str | None = None


def _evidence_scope(reference: EvidenceRef) -> tuple[str, str, str, str]:
    return (reference.artifact_sha256, reference.capture_id, reference.adapter_id, reference.editor_version)


class _BoardContext:
    def __init__(self, board: Board):
        self.board = board
        self.frame_rows = {frame.frame_id: frame for frame in board.frames}
        self.root = self._board_frame()
        self.scopes = {_evidence_scope(ref) for ref in board.evidence_refs}
        self.graphs: dict[str, FrameGraph] = {}
        self.copper_layer_ids: set[str] = set()
        self.layer_names: dict[str, str | None] = {}
        self._read_layers()

    def _board_frame(self):
        roots = [frame for frame in self.board.frames
                 if frame.kind is FrameKind.BOARD and frame.parent_id is None]
        if len(roots) != 1:
            raise _UnknownGeometry("board_frame_not_unique")
        return roots[0]

    def value(self, fact: Any, code: str) -> Any:
        if not isinstance(fact, Fact) or fact.status not in _VALUE_STATUSES or fact.value is None:
            raise _UnknownGeometry(code)
        if not fact.evidence_refs or not any(_evidence_scope(ref) in self.scopes for ref in fact.evidence_refs):
            raise _UnknownGeometry("evidence_missing_or_unbound")
        return fact.value

    def references_bound(self, references: Any) -> bool:
        return (isinstance(references, tuple) and bool(references) and
                any(_evidence_scope(ref) in self.scopes for ref in references))

    def _read_layers(self) -> None:
        seen_layer_ids = set()
        for layer in self.board.layers:
            if not isinstance(layer, Layer) or not isinstance(layer.layer_id, str) or not layer.layer_id:
                raise _UnknownGeometry("layer_identity_invalid")
            if layer.layer_id in seen_layer_ids:
                raise _UnknownGeometry("duplicate_layer_id")
            seen_layer_ids.add(layer.layer_id)
            if not self.references_bound(layer.evidence_refs):
                raise _UnknownGeometry("layer_evidence_missing_or_unbound")
            copper = self.value(layer.copper, "layer_copper_status_unknown")
            name = None
            try:
                value = self.value(layer.name, "layer_name_unknown")
                if isinstance(value, str) and value:
                    name = value
            except _UnknownGeometry:
                pass
            if name is not None and name in self.layer_names.values():
                for existing_id, existing_name in tuple(self.layer_names.items()):
                    if existing_name == name:
                        self.layer_names[existing_id] = None
                name = None
            self.layer_names[layer.layer_id] = name
            if copper is True:
                self.copper_layer_ids.add(layer.layer_id)
            elif copper is not False:
                raise _UnknownGeometry("layer_copper_status_invalid")

    def graph_for(self, source_frame_id: str) -> FrameGraph:
        cached = self.graphs.get(source_frame_id)
        if cached is not None:
            return cached
        if len(self.frame_rows) != len(self.board.frames):
            raise _UnknownGeometry("duplicate_frame_id")
        chain = []
        visited = set()
        current_id = source_frame_id
        while current_id != self.root.frame_id:
            if current_id in visited:
                raise _UnknownGeometry("frame_cycle")
            visited.add(current_id)
            frame = self.frame_rows.get(current_id)
            if frame is None or frame.parent_id is None:
                raise _UnknownGeometry("frame_path_missing")
            chain.append(frame)
            current_id = frame.parent_id
        needed = [self.root, *chain]
        converted = []
        for frame in needed:
            handedness = self.value(frame.handedness, "frame_handedness_unknown")
            if handedness not in ("right", "left") and getattr(handedness, "value", None) not in ("right", "left"):
                raise _UnknownGeometry("frame_handedness_unknown")
            parent_id = frame.parent_id
            transform = None
            if parent_id is not None:
                parent = self.frame_rows.get(parent_id)
                affine = self.value(frame.to_parent, "frame_transform_unknown")
                if (parent is None or not isinstance(affine.matrix, tuple) or len(affine.matrix) != 4 or
                        affine.offset_x.unit != parent.unit or affine.offset_y.unit != parent.unit):
                    raise _UnknownGeometry("frame_transform_invalid")
                a, b, c, d = affine.matrix
                if (a * a + b * b != 1 or c * c + d * d != 1 or a * c + b * d != 0):
                    raise _UnknownGeometry("frame_transform_not_isometric")
                transform = Transform(a, b, c, d, affine.offset_x.value, affine.offset_y.value)
            converted.append(Frame(frame.frame_id, self.board.board_id, frame.unit.value, parent_id, transform))
        try:
            graph = FrameGraph(tuple(converted))
        except (GeometryError, KeyError, TypeError, ValueError):
            raise _UnknownGeometry("frame_graph_invalid") from None
        self.graphs[source_frame_id] = graph
        return graph

    def point_to_board(self, point: Point2D) -> Point:
        if not isinstance(point, Point2D) or point.x.unit != point.y.unit:
            raise _UnknownGeometry("point_unit_or_type_invalid")
        frame = self.frame_rows.get(point.frame_id)
        if frame is None or point.x.unit != frame.unit:
            raise _UnknownGeometry("point_frame_mismatch")
        try:
            transformed = self.graph_for(point.frame_id).transform_point(
                Point(point.x.value, point.y.value, point.frame_id, self.board.board_id, point.x.unit.value),
                self.root.frame_id,
            )
            return Point(
                convert(transformed.x, transformed.unit, "mm"),
                convert(transformed.y, transformed.unit, "mm"),
                self.root.frame_id, self.board.board_id, "mm",
                convert(transformed.error, transformed.unit, "mm"),
            )
        except (GeometryError, InvalidOperation, ValueError):
            raise _UnknownGeometry("frame_transform_failed") from None

    def layer_ids(self, fact: Any, *, allow_multiple: bool, code: str) -> frozenset[str]:
        raw = self.value(fact, code)
        if not isinstance(raw, tuple) or not raw or any(not isinstance(layer_id, str) for layer_id in raw):
            raise _UnknownGeometry(code)
        if len(set(raw)) != len(raw) or (not allow_multiple and len(raw) != 1):
            raise _UnknownGeometry(code)
        if any(layer_id not in self.layer_names or layer_id not in self.copper_layer_ids for layer_id in raw):
            raise _UnknownGeometry("copper_layer_reference_invalid")
        return frozenset(raw)


def _coverage_complete(board: Board, key: str) -> bool:
    coverage = board.coverage.get(key) if isinstance(board.coverage, Mapping) else None
    if not isinstance(coverage, Coverage) or coverage.status is not CoverageStatus.COMPLETE:
        return False
    return (coverage.expected is None or coverage.observed is None or
            coverage.expected == coverage.observed)


def _new_work_budget() -> dict[str, Any]:
    return {"broad": MAX_BROAD_PHASE_COMPARISONS,
            "narrow": MAX_NARROW_PHASE_CONTACTS,
            "exhausted": False, "invalid_bounds": False}


def _decimal(value: Any, code: str) -> Decimal:
    if isinstance(value, bool) or not isinstance(value, (str, int, Decimal)):
        raise _UnknownGeometry(code)
    try:
        result = value if isinstance(value, Decimal) else Decimal(str(value))
    except (InvalidOperation, ValueError):
        raise _UnknownGeometry(code) from None
    if not result.is_finite():
        raise _UnknownGeometry(code)
    return result


def _quantity_mm(context: _BoardContext, fact: Any, code: str, *, positive: bool = True) -> Decimal:
    quantity = context.value(fact, code)
    if not isinstance(quantity, Quantity):
        raise _UnknownGeometry(code)
    try:
        value = convert(quantity.value, quantity.unit.value, "mm")
    except (GeometryError, InvalidOperation, ValueError):
        raise _UnknownGeometry(code) from None
    if not value.is_finite() or (positive and value <= 0) or (not positive and value < 0):
        raise _UnknownGeometry(code)
    return value


def _net_id(context: _BoardContext, fact: Any, code: str) -> str | None:
    reference = context.value(fact, code)
    if not isinstance(reference, NetReference):
        raise _UnknownGeometry(code)
    if reference.net_id is not None and (not isinstance(reference.net_id, str) or not reference.net_id):
        raise _UnknownGeometry(code)
    return reference.net_id


def _no_hole(context: _BoardContext, pad: PhysicalPad) -> Decimal | None:
    plated = context.value(pad.plated, "pad_plating_unknown")
    payload = context.value(pad.shape.opaque_payload, "pad_hole_evidence_unknown")
    if not isinstance(payload, Mapping) or not isinstance(payload.get("native_hole_json"), str):
        raise _UnknownGeometry("pad_hole_evidence_unknown")
    try:
        native_hole = json.loads(payload["native_hole_json"], parse_float=Decimal)
    except (ValueError, TypeError, RecursionError):
        raise _UnknownGeometry("pad_hole_evidence_invalid") from None
    diameter_fact = pad.shape.hole_diameter
    if plated is False:
        if (native_hole is None and isinstance(diameter_fact, Fact) and
                diameter_fact.status is EvidenceStatus.UNKNOWN and
                "native_pad_hole_not_applicable" in diameter_fact.limitation_codes):
            return None
        raise _UnknownGeometry("nonplated_pad_hole_state_unsupported")
    if plated is not True or not isinstance(native_hole, list) or len(native_hole) != 2 or native_hole[0] != "ROUND":
        raise _UnknownGeometry("plated_pad_hole_geometry_unsupported")
    if payload.get("native_hole_unit", "mil") not in ("mil", "mm"):
        raise _UnknownGeometry("pad_hole_unit_unsupported")
    diameter_mm = _quantity_mm(context, diameter_fact, "pad_hole_diameter_unknown")
    raw_diameter = _decimal(native_hole[1], "pad_hole_diameter_invalid")
    try:
        expected_mm = raw_diameter * (Decimal("0.0254") if payload.get("native_hole_unit", "mil") == "mil" else Decimal(1))
    except InvalidOperation:
        raise _UnknownGeometry("pad_hole_diameter_invalid") from None
    if raw_diameter <= 0 or abs(expected_mm - diameter_mm) > Decimal("1e-12"):
        raise _UnknownGeometry("pad_hole_facts_conflict")
    for offset_fact, code in ((pad.raw_hole_offset_x, "pad_hole_offset_x_unknown"),
                              (pad.raw_hole_offset_y, "pad_hole_offset_y_unknown")):
        offset = _decimal(context.value(offset_fact, code), "pad_hole_offset_invalid")
        if offset != 0:
            raise _UnknownGeometry("pad_hole_offset_unsupported")
    return diameter_mm


def _rotate_quadrant(x: Decimal, y: Decimal, angle: Decimal) -> tuple[Decimal, Decimal]:
    normalized = angle % Decimal(360)
    if normalized == 0:
        return x, y
    if normalized == 90:
        return -y, x
    if normalized == 180:
        return -x, -y
    if normalized == 270:
        return y, -x
    raise _UnknownGeometry("pad_rotation_not_exactly_supported")


def _pad_shape(context: _BoardContext, pad: PhysicalPad) -> tuple[Any, Point, Decimal | None]:
    position = context.value(pad.local_position, "pad_position_unknown")
    center = context.point_to_board(position)
    kind = context.value(pad.shape.kind, "pad_shape_unknown")
    if not isinstance(kind, ShapeKind):
        raise _UnknownGeometry("pad_shape_unknown")
    width = _quantity_mm(context, pad.shape.width, "pad_width_unknown")
    height = _quantity_mm(context, pad.shape.height, "pad_height_unknown")
    drill_diameter = _no_hole(context, pad)
    drill_radius = drill_diameter / 2 if drill_diameter is not None else None
    frame = context.frame_rows.get(position.frame_id)
    if frame is None:
        raise _UnknownGeometry("pad_frame_missing")
    local_width = convert(width, "mm", frame.unit.value)
    local_height = convert(height, "mm", frame.unit.value)

    if kind is ShapeKind.CIRCLE:
        if width != height:
            raise _UnknownGeometry("circular_pad_dimensions_conflict")
        shape: Any = Circle(center, width / 2)
    elif kind is ShapeKind.RECTANGLE:
        corner_radius = _quantity_mm(context, pad.shape.corner_radius, "pad_corner_radius_unknown", positive=False)
        if corner_radius != 0:
            raise _UnknownGeometry("rounded_rectangle_unsupported")
        angle = _decimal(context.value(pad.local_angle_degrees, "pad_angle_unknown"), "pad_angle_invalid")
        local_corners = []
        for x, y in ((-local_width / 2, -local_height / 2), (local_width / 2, -local_height / 2),
                     (local_width / 2, local_height / 2), (-local_width / 2, local_height / 2)):
            rotated_x, rotated_y = _rotate_quadrant(x, y, angle)
            local_corners.append(Point2D(
                Quantity(position.x.value + rotated_x, position.x.unit),
                Quantity(position.y.value + rotated_y, position.y.unit),
                position.frame_id,
            ))
        shape = Polygon(tuple(context.point_to_board(point) for point in local_corners))
    elif kind is ShapeKind.OVAL:
        if width == height:
            shape = Circle(center, width / 2)
        else:
            angle = _decimal(context.value(pad.local_angle_degrees, "pad_angle_unknown"), "pad_angle_invalid")
            if width > height:
                half_line = (width - height) / 2
                radius = height / 2
                endpoints = ((-half_line, Decimal(0)), (half_line, Decimal(0)))
            else:
                half_line = (height - width) / 2
                radius = width / 2
                endpoints = ((Decimal(0), -half_line), (Decimal(0), half_line))
            points = []
            for x_mm, y_mm in endpoints:
                x_local = convert(x_mm, "mm", position.x.unit.value)
                y_local = convert(y_mm, "mm", position.y.unit.value)
                rotated_x, rotated_y = _rotate_quadrant(x_local, y_local, angle)
                points.append(context.point_to_board(Point2D(
                    Quantity(position.x.value + rotated_x, position.x.unit),
                    Quantity(position.y.value + rotated_y, position.y.unit), position.frame_id,
                )))
            shape = Capsule(Segment(points[0], points[1]), radius)
    else:
        raise _UnknownGeometry("pad_shape_unsupported")

    if drill_radius is not None:
        if kind is not ShapeKind.CIRCLE or drill_radius >= width / 2:
            raise _UnknownGeometry("plated_pad_annulus_unsupported")
        if context.copper_layer_ids != set(pad.layer_ids.value):
            raise _UnknownGeometry("plated_pad_layer_span_incomplete")
    elif len(pad.layer_ids.value) != 1:
        raise _UnknownGeometry("nonplated_pad_layer_span_unsupported")
    return shape, center, drill_radius


def _observed_pad_nodes(context: _BoardContext, board: Board, net_ids: set[str]) -> tuple[list[_Node], dict[str, set[tuple[str, str]]], list[str]]:
    nodes: list[_Node] = []
    actual_members: dict[str, set[tuple[str, str]]] = {net_id: set() for net_id in net_ids}
    global_reasons: list[str] = []
    for component in board.components:
        if not isinstance(component, Component):
            global_reasons.append("component_record_invalid")
            continue
        if not context.references_bound(component.evidence_refs):
            global_reasons.append("component_evidence_missing_or_unbound")
        if not _coverage_complete_proxy(component.coverage.get("pads") if isinstance(component.coverage, Mapping) else None):
            global_reasons.append("component_pad_coverage_incomplete")
        for pad in component.pads:
            if not isinstance(pad, PhysicalPad):
                global_reasons.append("pad_record_invalid")
                continue
            node_id = f"pad:{component.component_id}:{pad.pad_id}"
            if not context.references_bound(pad.evidence_refs):
                global_reasons.append("pad_evidence_missing_or_unbound")
            try:
                net_id = _net_id(context, pad.net_id, "pad_net_unknown")
            except _UnknownGeometry as exc:
                global_reasons.append(exc.code)
                continue
            if net_id is None:
                continue
            if net_id not in net_ids:
                global_reasons.append("pad_net_reference_missing")
                continue
            actual_members[net_id].add((component.component_id, pad.pad_id))
            try:
                layers = context.layer_ids(pad.layer_ids, allow_multiple=True, code="pad_layers_unknown")
                shape, center, drill_radius = _pad_shape(context, pad)
                nodes.append(_Node(node_id, "pad", net_id, layers, shape, pad.net_id.status.value,
                                   center if drill_radius is not None else None, drill_radius))
            except _UnknownGeometry as exc:
                nodes.append(_Node(node_id, "pad", net_id, frozenset(), None,
                                   pad.net_id.status.value, reason=exc.code))
    if board.unassigned_pads is not None:
        for index, unassigned in enumerate(board.unassigned_pads):
            pad = unassigned.pad
            try:
                net_id = _net_id(context, pad.net_id, "unassigned_pad_net_unknown")
            except _UnknownGeometry as exc:
                global_reasons.append(exc.code)
                continue
            if net_id is None:
                continue
            if net_id not in net_ids:
                global_reasons.append("unassigned_pad_net_reference_missing")
                continue
            nodes.append(_Node(f"pad:unassigned:{pad.pad_id or index}", "pad", net_id,
                               frozenset(), None, pad.net_id.status.value,
                               reason="unassigned_pad_owner_unresolved"))
    return nodes, actual_members, global_reasons


def _coverage_complete_proxy(coverage: Any) -> bool:
    if not isinstance(coverage, Coverage) or coverage.status is not CoverageStatus.COMPLETE:
        return False
    return coverage.expected is None or coverage.observed is None or coverage.expected == coverage.observed


def _observed_primitive_nodes(context: _BoardContext, board: Board, net_ids: set[str]) -> tuple[list[_Node], list[str]]:
    nodes: list[_Node] = []
    global_reasons: list[str] = []
    for primitive in board.primitives:
        if not isinstance(primitive, BoardPrimitive):
            global_reasons.append("primitive_record_invalid")
            continue
        if primitive.kind not in (PrimitiveKind.TRACK, PrimitiveKind.VIA, PrimitiveKind.ARC,
                                  PrimitiveKind.COPPER_REGION, PrimitiveKind.OTHER):
            continue
        if not context.references_bound(primitive.evidence_refs):
            global_reasons.append("primitive_evidence_missing_or_unbound")
        try:
            net_id = _net_id(context, primitive.net_id, "primitive_net_unknown")
        except _UnknownGeometry as exc:
            global_reasons.append(exc.code)
            continue
        if net_id is None:
            global_reasons.append("unassigned_copper_primitive_present")
            continue
        if net_id not in net_ids:
            global_reasons.append("primitive_net_reference_missing")
            continue
        node_id = f"primitive:{primitive.primitive_id}"
        try:
            if primitive.kind is PrimitiveKind.TRACK:
                geometry = context.value(primitive.geometry, "track_geometry_unknown")
                if not isinstance(geometry, Geometry) or geometry.kind is not ShapeKind.SEGMENT or len(geometry.points) != 2:
                    raise _UnknownGeometry("track_geometry_unsupported")
                if any(point.frame_id != geometry.frame_id for point in geometry.points):
                    raise _UnknownGeometry("track_frame_mismatch")
                width = _quantity_mm(context, geometry.width, "track_width_unknown")
                first, second = (context.point_to_board(point) for point in geometry.points)
                if first.frame_id != second.frame_id or first.unit != second.unit:
                    raise _UnknownGeometry("track_frame_mismatch")
                layers = context.layer_ids(primitive.layer_ids, allow_multiple=False, code="track_layer_unknown")
                nodes.append(_Node(node_id, "track", net_id, layers,
                                   Capsule(Segment(first, second), width / 2), primitive.net_id.status.value))
            elif primitive.kind is PrimitiveKind.COPPER_REGION:
                if primitive.native_kind != "Poured":
                    raise _UnknownGeometry("copper_region_fill_semantics_unknown")
                geometry = context.value(primitive.geometry, "copper_region_geometry_unknown")
                if not isinstance(geometry, Geometry) or geometry.kind is not ShapeKind.COPPER_REGION:
                    raise _UnknownGeometry("copper_region_geometry_unsupported")
                holes = _polygon_holes_fact(geometry)
                if holes is None:
                    raise _UnknownGeometry("copper_region_holes_unknown")
                hole_rings = context.value(holes, "copper_region_holes_unknown")
                if not isinstance(hole_rings, tuple):
                    raise _UnknownGeometry("copper_region_holes_invalid")

                def board_ring(points: Any, code: str) -> tuple[Point, ...]:
                    if not isinstance(points, tuple) or len(points) < 3:
                        raise _UnknownGeometry(code)
                    if any(not isinstance(point, Point2D) or point.frame_id != geometry.frame_id
                           for point in points):
                        raise _UnknownGeometry("copper_region_point_frame_mismatch")
                    ring = tuple(context.point_to_board(point) for point in points)
                    if len(ring) > 1 and (ring[0].x, ring[0].y) == (ring[-1].x, ring[-1].y):
                        ring = ring[:-1]
                    if len(ring) < 3:
                        raise _UnknownGeometry(code)
                    return ring

                try:
                    shape = Polygon(board_ring(geometry.points, "copper_region_geometry_invalid"),
                                    tuple(board_ring(ring, "copper_region_hole_invalid")
                                          for ring in hole_rings))
                except GeometryError:
                    raise _UnknownGeometry("copper_region_geometry_invalid") from None
                layers = context.layer_ids(primitive.layer_ids, allow_multiple=False,
                                           code="copper_region_layer_unknown")
                nodes.append(_Node(node_id, "copper_region", net_id, layers, shape,
                                   primitive.net_id.status.value))
            elif primitive.kind is PrimitiveKind.VIA:
                layers = context.layer_ids(primitive.layer_ids, allow_multiple=True, code="via_layer_span_unknown")
                nodes.append(_Node(node_id, "via", net_id, layers, None, primitive.net_id.status.value,
                                   reason="via_drill_not_typed_in_pcb_ir"))
            else:
                nodes.append(_Node(node_id, primitive.kind.value, net_id, frozenset(), None,
                                   primitive.net_id.status.value, reason="copper_primitive_geometry_unsupported"))
        except _UnknownGeometry as exc:
            nodes.append(_Node(node_id, primitive.kind.value, net_id, frozenset(), None,
                               primitive.net_id.status.value, reason=exc.code))
    return nodes, global_reasons


def _candidate_layer_id(context: _BoardContext, name: Any) -> str:
    if not isinstance(name, str) or not name:
        raise _UnknownGeometry("candidate_layer_invalid")
    matches = [layer_id for layer_id, layer_name in context.layer_names.items() if layer_name == name]
    if len(matches) != 1 or matches[0] not in context.copper_layer_ids:
        raise _UnknownGeometry("candidate_layer_unresolved")
    return matches[0]


def _candidate_point(context: _BoardContext, raw: Any) -> Point:
    if not isinstance(raw, Mapping):
        raise _UnknownGeometry("candidate_point_invalid")
    x = _decimal(raw.get("x"), "candidate_point_invalid")
    y = _decimal(raw.get("y"), "candidate_point_invalid")
    return Point(x, y, context.root.frame_id, context.board.board_id, "mm")


def _candidate_nodes(context: _BoardContext, operations: Any, net_ids: set[str]) -> tuple[list[_Node], dict[str, list[str]], list[str]]:
    nodes: list[_Node] = []
    reasons: dict[str, list[str]] = {net_id: [] for net_id in net_ids}
    global_reasons: list[str] = []
    if not isinstance(operations, (tuple, list)):
        return nodes, reasons, ["candidate_operation_inventory_invalid"]
    for index, operation in enumerate(operations):
        node_id = f"candidate:{index:06d}"
        if not isinstance(operation, Mapping):
            global_reasons.append("candidate_operation_invalid")
            continue
        net_id = operation.get("net_id")
        if not isinstance(net_id, str) or not net_id:
            global_reasons.append("candidate_net_invalid")
            continue
        if net_id not in net_ids:
            global_reasons.append("candidate_net_reference_missing")
            continue
        scope_id = operation.get("ratline_id")
        if scope_id is not None and (not isinstance(scope_id, str) or not scope_id):
            scope_id = None
            reasons[net_id].append("candidate_ratline_id_invalid")
        try:
            operation_type = operation.get("type")
            if operation_type == "track.create":
                layer_id = _candidate_layer_id(context, operation.get("layer"))
                start, end = (_candidate_point(context, operation.get(key)) for key in ("start_mm", "end_mm"))
                width = _decimal(operation.get("width_mm"), "candidate_track_width_invalid")
                if width <= 0 or (start.x, start.y) == (end.x, end.y):
                    raise _UnknownGeometry("candidate_track_geometry_invalid")
                nodes.append(_Node(node_id, "track", net_id, frozenset((layer_id,)),
                                   Capsule(Segment(start, end), width / 2), "derived", scope_id=scope_id))
            elif operation_type == "via.candidate":
                if operation.get("via_type") != "through":
                    raise _UnknownGeometry("candidate_via_type_unsupported")
                from_layer = _candidate_layer_id(context, operation.get("from_layer"))
                to_layer = _candidate_layer_id(context, operation.get("to_layer"))
                if from_layer == to_layer:
                    raise _UnknownGeometry("candidate_via_span_invalid")
                diameter = _decimal(operation.get("diameter_mm"), "candidate_via_diameter_invalid")
                drill = _decimal(operation.get("drill_mm"), "candidate_via_drill_unknown")
                if diameter <= 0 or drill <= 0 or drill >= diameter:
                    raise _UnknownGeometry("candidate_via_dimensions_invalid")
                center = _candidate_point(context, operation.get("center_mm"))
                nodes.append(_Node(node_id, "via", net_id, frozenset(context.copper_layer_ids),
                                   Circle(center, diameter / 2), "derived", center, drill / 2,
                                   scope_id=scope_id))
            else:
                raise _UnknownGeometry("candidate_operation_type_unsupported")
        except _UnknownGeometry as exc:
            nodes.append(_Node(node_id, str(operation.get("type", "unknown")), net_id, frozenset(),
                               None, "derived", reason=exc.code, scope_id=scope_id))
            reasons[net_id].append(exc.code)
    return nodes, reasons, global_reasons


def _inside_drill(shape: Any, center: Point, radius: Decimal) -> bool:
    radius_fraction = Fraction(radius)
    center_x, center_y = Fraction(center.x), Fraction(center.y)

    def distance_squared(point: Point) -> Fraction:
        return (Fraction(point.x) - center_x) ** 2 + (Fraction(point.y) - center_y) ** 2

    if isinstance(shape, Circle):
        if radius <= shape.radius:
            return False
        remaining = Fraction(radius - shape.radius)
        return distance_squared(shape.center) < remaining ** 2
    if isinstance(shape, Capsule):
        if radius <= shape.radius:
            return False
        remaining = Fraction(radius - shape.radius)
        return max(distance_squared(shape.centerline.start), distance_squared(shape.centerline.end)) < remaining ** 2
    if isinstance(shape, Polygon):
        return max(distance_squared(point) for point in shape.outer) < radius_fraction ** 2
    return False


def _contact(first: _Node, second: _Node) -> str:
    if first.layers.isdisjoint(second.layers):
        return "disjoint"
    if first.shape is None or second.shape is None:
        return "unknown"
    try:
        relation = geometry_relation(
            LayerShape(first.shape, first.layers), LayerShape(second.shape, second.layers), _PROFILE,
        )
    except GeometryError:
        return "unknown"
    if relation.relation == "disjoint":
        return "disjoint"
    if relation.relation == "unknown":
        return "unknown"
    if first.drill_radius is None and second.drill_radius is None:
        return relation.relation
    if first.drill_radius is not None and second.drill_radius is not None:
        if (isinstance(first.shape, Circle) and isinstance(second.shape, Circle) and
                first.drill_center is not None and second.drill_center is not None and
                (first.drill_center.x, first.drill_center.y) == (second.drill_center.x, second.drill_center.y)):
            if max(first.drill_radius, second.drill_radius) <= min(first.shape.radius, second.shape.radius):
                return "intersects"
            return "disjoint"
        return "unknown"
    annulus, solid = (first, second) if first.drill_radius is not None else (second, first)
    if annulus.drill_center is None or annulus.drill_radius is None:
        return "unknown"
    return "disjoint" if _inside_drill(solid.shape, annulus.drill_center, annulus.drill_radius) else relation.relation


def _broadphase_pairs(nodes: list[_Node], budget: dict[str, Any]) -> list[tuple[int, int]] | None:
    by_layer: dict[str, list[tuple[int, Decimal, Decimal, Decimal, Decimal]]] = {}
    invalid_bounds = False
    for index, node in enumerate(nodes):
        if node.shape is None:
            continue
        try:
            box = bounds(node.shape)
        except GeometryError:
            invalid_bounds = True
            continue
        for layer_id in node.layers:
            by_layer.setdefault(layer_id, []).append(
                (index, box.lower.x, box.upper.x, box.lower.y, box.upper.y),
            )
    if invalid_bounds:
        budget["invalid_bounds"] = True

    pairs: set[tuple[int, int]] = set()
    for layer_rows in by_layer.values():
        active: list[tuple[int, Decimal, Decimal, Decimal, Decimal]] = []
        for current in sorted(layer_rows, key=lambda row: (row[1], row[0])):
            retained = []
            for row in active:
                budget["broad"] -= 1
                if budget["broad"] < 0:
                    budget["exhausted"] = True
                    return None
                if row[2] >= current[1]:
                    retained.append(row)
            active = retained
            for previous in active:
                budget["broad"] -= 1
                if budget["broad"] < 0:
                    budget["exhausted"] = True
                    return None
                if previous[4] >= current[3] and current[4] >= previous[3]:
                    pairs.add((min(previous[0], current[0]), max(previous[0], current[0])))
                    if len(pairs) > MAX_NARROW_PHASE_CONTACTS:
                        budget["exhausted"] = True
                        return None
            active.append(current)
    return sorted(pairs)


def _graph_result(nodes: list[_Node], net_id: str, reasons: list[str], *, has_pad_member: bool,
                  work_budget: dict[str, Any] | None = None) -> dict:
    net_nodes = sorted((node for node in nodes if node.net_id == net_id), key=lambda node: node.node_id)
    parent = {node.node_id: node.node_id for node in net_nodes}

    def root(node_id: str) -> str:
        while parent[node_id] != node_id:
            parent[node_id] = parent[parent[node_id]]
            node_id = parent[node_id]
        return node_id

    edges = []
    unresolved = list(reasons)
    for node in net_nodes:
        if node.reason is not None:
            unresolved.append(node.reason)
    work_budget = work_budget if work_budget is not None else {
        "broad": MAX_BROAD_PHASE_COMPARISONS,
        "narrow": MAX_NARROW_PHASE_CONTACTS,
        "exhausted": False,
        "invalid_bounds": False,
    }
    if work_budget["exhausted"]:
        unresolved.append("connectivity_contact_limit_exceeded")
    else:
        candidate_pairs = _broadphase_pairs(net_nodes, work_budget)
        if candidate_pairs is None:
            unresolved.append("connectivity_contact_limit_exceeded")
        else:
            for first_index, second_index in candidate_pairs:
                if work_budget["narrow"] <= 0:
                    work_budget["exhausted"] = True
                    unresolved.append("connectivity_contact_limit_exceeded")
                    break
                work_budget["narrow"] -= 1
                first, second = net_nodes[first_index], net_nodes[second_index]
                contact = _contact(first, second)
                if contact == "unknown":
                    unresolved.append("geometry_contact_unknown")
                elif contact != "disjoint":
                    first_root, second_root = root(first.node_id), root(second.node_id)
                    if first_root != second_root:
                        parent[second_root] = first_root
                    edges.append((first.node_id, second.node_id))
    if work_budget.get("invalid_bounds"):
        unresolved.append("geometry_bounds_unknown")
    if not has_pad_member:
        unresolved.append("physical_pad_members_missing")
    canonical_ids = _node_identity_aliases(net_nodes)
    groups: dict[str, list[str]] = {}
    for node in net_nodes:
        groups.setdefault(root(node.node_id), []).append(canonical_ids[node.node_id])
    components = sorted((sorted(group) for group in groups.values()), key=lambda group: group[0])
    unique_reasons = sorted(set(unresolved))
    status = "unknown" if unique_reasons else ("pass" if len(components) <= 1 else "fail")
    return {
        "status": status,
        "components": components,
        "edges": [list(edge) for edge in sorted(edges)],
        "uncovered_reasons": unique_reasons,
    }


def _node_identity_aliases(nodes: list[_Node]) -> dict[str, str]:
    counts: dict[str, int] = {}
    for node in nodes:
        counts[node.node_id] = counts.get(node.node_id, 0) + 1
    aliases = {}
    for node in nodes:
        alias = node.node_id
        if counts[node.node_id] > 1 and node.node_id.startswith("pad:"):
            alias = f"pad:{node.node_id.rsplit(':', 1)[-1]}"
        if counts[node.node_id] > 1 and node.node_id.startswith("candidate:"):
            alias = f"{node.node_id}@{node.scope_id or 'unscoped'}"
        aliases[node.node_id] = alias
    return aliases


def _selected_pair_results(board: Board, net_rows: Mapping[str, Net], nodes: list[_Node],
                           selected_pairs: Any, candidate_reasons: Mapping[str, list[str]],
                           net_reasons: Mapping[str, list[str]], global_reasons: list[str], *, route_rows: Any,
                           row_reasons: Mapping[str, list[str]]) -> tuple[list[dict], list[str]]:
    if not isinstance(selected_pairs, (tuple, list)):
        return [], ["selected_pair_inventory_invalid"]
    if len(selected_pairs) > MAX_SELECTED_PAIRS:
        return [], ["selected_pair_limit_exceeded"]
    pad_by_id: dict[str, list[_Node]] = {}
    for node in nodes:
        if node.kind == "pad":
            pad_by_id.setdefault(node.node_id.rsplit(":", 1)[-1], []).append(node)
    if not isinstance(route_rows, (tuple, list)):
        return [], ["route_row_inventory_invalid"]
    routes_by_id: dict[str, list[Mapping[str, Any]]] = {}
    for route in route_rows:
        if isinstance(route, Mapping) and isinstance(route.get("ratline_id"), str):
            routes_by_id.setdefault(route["ratline_id"], []).append(route)
    rows = []
    seen_ids: set[str] = set()
    selected_global_reasons: list[str] = []
    selected_work = _new_work_budget()
    for pair in selected_pairs:
        if not isinstance(pair, Mapping):
            rows.append({"ratline_id": None, "status": "unknown",
                         "scope": "selected_ratline_pair",
                         "uncovered_reasons": ["selected_pair_record_invalid"]})
            continue
        ratline_id = pair.get("ratline_id")
        net_id = pair.get("net_id")
        start_pad_id = pair.get("start_pad_id")
        end_pad_id = pair.get("end_pad_id")
        reasons: list[str] = []
        if (not isinstance(ratline_id, str) or not ratline_id or ratline_id in seen_ids or
                not isinstance(net_id, str) or not net_id or
                not isinstance(start_pad_id, str) or not start_pad_id or
                not isinstance(end_pad_id, str) or not end_pad_id or start_pad_id == end_pad_id):
            rows.append({"ratline_id": ratline_id if isinstance(ratline_id, str) else None,
                         "status": "unknown", "scope": "selected_ratline_pair",
                         "uncovered_reasons": ["selected_pair_identity_invalid_or_duplicate"]})
            continue
        seen_ids.add(ratline_id)
        matching_routes = routes_by_id.get(ratline_id, ())
        if len(matching_routes) != 1:
            reasons.append("selected_pair_route_row_missing_or_ambiguous")
        else:
            route = matching_routes[0]
            if any(route.get(key) != expected for key, expected in (
                    ("net_id", net_id), ("start_pad_id", start_pad_id), ("end_pad_id", end_pad_id))):
                reasons.append("selected_pair_route_identity_mismatch")
            if route.get("status") != "routed":
                reasons.append("selected_pair_route_not_routed")
            reasons.extend(row_reasons.get(ratline_id, ()))
        if net_id not in net_rows:
            reasons.append("selected_pair_net_missing")
        pair_nodes: list[_Node] = []
        endpoints = []
        for pad_id in (start_pad_id, end_pad_id):
            matches = [node for node in pad_by_id.get(pad_id, ()) if node.net_id == net_id]
            if len(matches) != 1:
                reasons.append("selected_pair_pad_missing_or_ambiguous")
                continue
            endpoints.append(matches[0])
        candidates = [node for node in nodes if node.kind != "pad" and node.net_id == net_id
                      and node.source_status == "derived" and node.scope_id == ratline_id]
        if not candidates:
            reasons.append("selected_pair_candidate_geometry_missing")
        observed_copper = [node for node in nodes if node.kind != "pad" and node.net_id == net_id
                           and node.source_status in (EvidenceStatus.OBSERVED.value, EvidenceStatus.DERIVED.value)
                           and not node.node_id.startswith("candidate:")]
        pair_nodes = endpoints + observed_copper + candidates
        if any(node.shape is None for node in pair_nodes):
            reasons.extend(node.reason or "selected_pair_geometry_unknown"
                           for node in pair_nodes if node.shape is None)
        relevant_global = [reason for reason in global_reasons
                           if reason != "nets_coverage_incomplete"]
        reasons.extend(relevant_global)
        if selected_work["exhausted"]:
            reasons.append("connectivity_contact_limit_exceeded")
        graph = _graph_result(
            pair_nodes, net_id, reasons, has_pad_member=len(endpoints) == 2,
            work_budget=selected_work,
        )
        components = graph["components"]
        scoped_candidate_ids = {node.node_id for node in candidates}
        endpoint_ids = {node.node_id for node in endpoints}
        candidate_used = any(
            endpoint_ids.issubset(set(group)) and bool(scoped_candidate_ids.intersection(group))
            for group in components
        )
        connected = len(endpoints) == 2 and any(
            endpoints[0].node_id in group and endpoints[1].node_id in group and
            bool(scoped_candidate_ids.intersection(group)) for group in components
        )
        status = ("unknown" if graph["uncovered_reasons"] else
                  "pass" if connected else "fail")
        rows.append({
            "ratline_id": ratline_id,
            "net_id": net_id,
            "start_pad_id": start_pad_id,
            "end_pad_id": end_pad_id,
            "status": status,
            "scope": "selected_ratline_pair",
            "endpoint_connected": connected,
            "candidate_route_used": candidate_used,
            "components": components,
            "uncovered_reasons": graph["uncovered_reasons"],
        })
    return rows, selected_global_reasons


def _broad_boxes_overlap(first_shape: Any, second_shape: Any) -> bool:
    if first_shape is None or second_shape is None:
        return False
    try:
        first, second = bounds(first_shape), bounds(second_shape)
    except GeometryError:
        return False
    return not (first.upper.x < second.lower.x or second.upper.x < first.lower.x or
                first.upper.y < second.lower.y or second.upper.y < first.lower.y)


def _annotate_candidate_scopes(route_rows: Any, operations: Any, grid_transform: Any) -> tuple[Any, dict[str, list[str]]]:
    row_reasons: dict[str, list[str]] = {}
    if not isinstance(route_rows, (tuple, list)) or not isinstance(operations, (tuple, list)):
        return operations, row_reasons
    if not isinstance(grid_transform, Mapping):
        for route in route_rows:
            if isinstance(route, Mapping) and isinstance(route.get("ratline_id"), str):
                row_reasons.setdefault(route["ratline_id"], []).append("route_grid_transform_missing")
        return operations, row_reasons
    origin = grid_transform.get("origin_mm")
    pitch = _decimal(grid_transform.get("pitch_mm"), "route_grid_transform_invalid")
    if (not isinstance(origin, Mapping) or grid_transform.get("coordinate_status") !=
            "board_frame_grid_cell_centers"):
        for route in route_rows:
            if isinstance(route, Mapping) and isinstance(route.get("ratline_id"), str):
                row_reasons.setdefault(route["ratline_id"], []).append("route_grid_transform_invalid")
        return operations, row_reasons
    origin_x = _decimal(origin.get("x"), "route_grid_transform_invalid")
    origin_y = _decimal(origin.get("y"), "route_grid_transform_invalid")
    if pitch <= 0:
        for route in route_rows:
            if isinstance(route, Mapping) and isinstance(route.get("ratline_id"), str):
                row_reasons.setdefault(route["ratline_id"], []).append("route_grid_transform_invalid")
        return operations, row_reasons

    def point_mm(raw: Any) -> dict[str, str]:
        if not isinstance(raw, Mapping) or type(raw.get("x")) is not int or type(raw.get("y")) is not int:
            raise _UnknownGeometry("route_grid_point_invalid")
        return {"x": str(origin_x + pitch * raw["x"]),
                "y": str(origin_y + pitch * raw["y"]) }

    def operation_matches(actual: Any, expected: Mapping[str, Any]) -> bool:
        if not isinstance(actual, Mapping):
            return False
        for key, expected_value in expected.items():
            actual_value = actual.get(key)
            if key in {"start_mm", "end_mm", "center_mm"}:
                if not isinstance(actual_value, Mapping) or not isinstance(expected_value, Mapping):
                    return False
                try:
                    if any(_decimal(actual_value.get(axis), "route_candidate_operation_invalid") !=
                           _decimal(expected_value.get(axis), "route_candidate_operation_invalid")
                           for axis in ("x", "y")):
                        return False
                except _UnknownGeometry:
                    return False
            elif actual_value != expected_value:
                return False
        return True

    annotated = [dict(operation) if isinstance(operation, Mapping) else operation for operation in operations]
    cursor = 0
    used = set()
    for route in route_rows:
        if not isinstance(route, Mapping) or not isinstance(route.get("ratline_id"), str):
            continue
        ratline_id = route["ratline_id"]
        if route.get("status") != "routed":
            continue
        path = route.get("path")
        vias = route.get("vias")
        expected: list[dict[str, Any]] = []
        if not isinstance(path, (tuple, list)) or not isinstance(vias, (tuple, list)):
            row_reasons.setdefault(ratline_id, []).append("route_path_or_vias_missing")
            continue
        try:
            for start, end in zip(path, path[1:]):
                if not isinstance(start, Mapping) or not isinstance(end, Mapping):
                    raise _UnknownGeometry("route_path_invalid")
                if start.get("layer") != end.get("layer"):
                    continue
                start_mm, end_mm = point_mm(start), point_mm(end)
                if start_mm == end_mm:
                    continue
                expected.append({"type": "track.create", "net_id": route.get("net_id"),
                                 "layer": start.get("layer"), "start_mm": start_mm, "end_mm": end_mm})
            for via in vias:
                if not isinstance(via, Mapping):
                    raise _UnknownGeometry("route_via_invalid")
                expected.append({"type": "via.candidate", "net_id": route.get("net_id"),
                                 "center_mm": point_mm(via), "from_layer": via.get("from_layer"),
                                 "to_layer": via.get("to_layer")})
        except _UnknownGeometry as exc:
            row_reasons.setdefault(ratline_id, []).append(exc.code)
            continue
        for expected_row in expected:
            match_index = cursor if cursor < len(annotated) else None
            if (match_index is None or match_index in used or
                    not operation_matches(annotated[match_index], expected_row)):
                row_reasons.setdefault(ratline_id, []).append("route_candidate_operation_mismatch")
                if match_index is not None:
                    cursor += 1
                continue
            annotated[match_index]["ratline_id"] = ratline_id
            used.add(match_index)
            cursor = match_index + 1
    return annotated, row_reasons


def _overall_status(rows: list[dict], global_reasons: list[str]) -> str:
    if any(row["status"] == "fail" for row in rows):
        return "fail"
    if global_reasons or not rows or any(row["status"] == "unknown" for row in rows):
        return "unknown"
    return "pass"


def analyze_copper_connectivity(board: Board, candidate_operations: Any = None,
                                selected_pairs: Any = None, *, route_rows: Any = None,
                                grid_transform: Any = None) -> dict:
    """Return a conservative per-Net contact graph for a single PCB-IR Board.

    ``candidate_operations`` accepts the Board-frame-mm ``track.create`` and
    ``via.candidate`` records produced by ``routing_from_ir``. Each accepted
    operation is a separate derived node; it never replaces or merges observed
    objects. A through-via candidate requires typed outer diameter and drill.
    """
    if not isinstance(board, Board):
        return {"status": "unknown", "observed_status": "unknown", "nets": [],
                "uncovered_reasons": ["board_ir_required"], "native_drc": "not_performed",
                "eda_calls": 0, "design_writes": 0}
    raw_operation_count = len(candidate_operations) if isinstance(candidate_operations, (list, tuple)) else 0
    raw_primitive_count = len(board.primitives) if isinstance(board.primitives, tuple) else MAX_GRAPH_NODES + 1
    raw_component_count = len(board.components) if isinstance(board.components, tuple) else MAX_GRAPH_NODES + 1
    raw_net_count = len(board.nets) if isinstance(board.nets, tuple) else MAX_GRAPH_NODES + 1
    raw_route_count = len(route_rows) if isinstance(route_rows, (tuple, list)) else 0
    raw_pad_count = sum(len(component.pads) for component in board.components
                        if isinstance(component, Component) and isinstance(component.pads, tuple))
    if (raw_primitive_count + raw_component_count + raw_net_count + raw_pad_count +
            raw_operation_count + raw_route_count > MAX_GRAPH_NODES):
        return {"algorithm": "pcb-ir-copper-contact/1",
                "scope": "selected_ratline_pairs" if selected_pairs is not None else
                "single_board_same_net_same_layer_geometry",
                "status": "unknown", "observed_status": "unknown",
                "candidate_status": "unknown" if candidate_operations is not None else None,
                "candidate_operations_included": candidate_operations is not None,
                "nets": [], "selected_pairs": [], "nodes": [],
                "uncovered_reasons": ["connectivity_node_limit_exceeded"],
                "native_drc": "not_performed", "eda_calls": 0, "design_writes": 0}
    global_reasons = []
    for key in ("layers", "components", "pads", "nets", "primitives"):
        if not _coverage_complete(board, key):
            global_reasons.append(f"{key}_coverage_incomplete")
    try:
        context = _BoardContext(board)
    except _UnknownGeometry as exc:
        context = None
        global_reasons.append(exc.code)
    net_rows: dict[str, Net] = {}
    for net in board.nets:
        if not isinstance(net, Net) or not isinstance(net.net_id, str) or not net.net_id or net.net_id in net_rows:
            global_reasons.append("net_identity_invalid_or_duplicate")
            continue
        net_rows[net.net_id] = net
    net_ids = set(net_rows)
    observed_nodes: list[_Node] = []
    actual_members: dict[str, set[tuple[str, str]]] = {net_id: set() for net_id in net_ids}
    if context is not None:
        pad_nodes, actual_members, pad_reasons = _observed_pad_nodes(context, board, net_ids)
        primitive_nodes, primitive_reasons = _observed_primitive_nodes(context, board, net_ids)
        observed_nodes.extend(pad_nodes)
        observed_nodes.extend(primitive_nodes)
        global_reasons.extend(pad_reasons)
        global_reasons.extend(primitive_reasons)
    net_reasons: dict[str, list[str]] = {net_id: [] for net_id in net_ids}
    pad_member_counts: dict[str, int] = {}
    for net_id, net in net_rows.items():
        if not _coverage_complete_proxy(net.member_coverage):
            net_reasons[net_id].append("net_member_coverage_incomplete")
        expected_members = {(member.component_id, member.terminal_id) for member in net.members
                            if getattr(member.kind, "value", member.kind) == "physical_pad"}
        pad_member_counts[net_id] = len(expected_members)
        if expected_members != actual_members.get(net_id, set()):
            net_reasons[net_id].append("physical_pad_membership_mismatch")
    observed_work_budget = _new_work_budget()
    observed_graphs = {
        net_id: _graph_result(observed_nodes, net_id, net_reasons[net_id] + global_reasons,
                              has_pad_member=pad_member_counts.get(net_id, 0) > 0,
                              work_budget=observed_work_budget)
        for net_id in sorted(net_ids)
    }
    observed_rows = [{"net_id": net_id, **observed_graphs[net_id]} for net_id in sorted(net_ids)]
    observed_status = _overall_status(observed_rows, global_reasons)

    candidate_included = candidate_operations is not None
    row_reasons: dict[str, list[str]] = {}
    effective_operations = candidate_operations
    if selected_pairs is not None:
        if route_rows is None:
            row_reasons = {pair.get("ratline_id"): ["route_row_inventory_missing"]
                           for pair in selected_pairs if isinstance(pair, Mapping) and
                           isinstance(pair.get("ratline_id"), str)}
        else:
            effective_operations, row_reasons = _annotate_candidate_scopes(
                route_rows, candidate_operations, grid_transform,
            )
    candidate_nodes: list[_Node] = []
    candidate_reasons: dict[str, list[str]] = {net_id: [] for net_id in net_ids}
    candidate_global_reasons: list[str] = []
    if candidate_included:
        if context is None:
            candidate_global_reasons.append("candidate_board_context_unavailable")
        else:
            candidate_nodes, candidate_reasons, candidate_global_reasons = _candidate_nodes(
                context, effective_operations, net_ids,
            )
    combined_nodes = observed_nodes + candidate_nodes
    combined_global = global_reasons + candidate_global_reasons
    combined_rows = []
    combined_work_budget = _new_work_budget()
    for net_id in sorted(net_ids):
        baseline = observed_graphs[net_id]
        combined = _graph_result(
            combined_nodes, net_id, net_reasons[net_id] + global_reasons + candidate_reasons[net_id] + candidate_global_reasons,
            has_pad_member=pad_member_counts.get(net_id, 0) > 0,
            work_budget=combined_work_budget,
        )
        combined_rows.append({
            "net_id": net_id,
            "status": combined["status"],
            "observed_status": baseline["status"],
            "components": combined["components"],
            "observed_components": baseline["components"],
            "edges": combined["edges"],
            "observed_edges": baseline["edges"],
            "uncovered_reasons": combined["uncovered_reasons"],
        })
    selected_rows = None
    selected_global_reasons = []
    if selected_pairs is not None:
        selected_rows, selected_global_reasons = _selected_pair_results(
            board, net_rows, combined_nodes, selected_pairs, candidate_reasons, net_reasons,
            combined_global, route_rows=route_rows, row_reasons=row_reasons,
        )
        status = ("unknown" if selected_global_reasons or not selected_rows or
                  any(row["status"] == "unknown" for row in selected_rows) else
                  "fail" if any(row["status"] == "fail" for row in selected_rows) else "pass")
        candidate_status = status
    else:
        status = _overall_status(combined_rows, combined_global)
        candidate_status = status if candidate_included else None
    return {
        "algorithm": "pcb-ir-copper-contact/1",
        "scope": "selected_ratline_pairs" if selected_pairs is not None else
                  "single_board_same_net_same_layer_geometry",
        "status": status,
        "observed_status": observed_status,
        "candidate_status": candidate_status,
        "candidate_operations_included": candidate_included,
        "nets": combined_rows,
        "selected_pairs": selected_rows,
        "selected_pair_scope": "endpoint_connectivity_only" if selected_pairs is not None else None,
        "nodes": [
            {"node_id": node.node_id, "kind": node.kind, "net_id": node.net_id,
             "layers": sorted(node.layers), "source_status": node.source_status,
             **({"uncovered_reason": node.reason} if node.reason else {})}
            for node in sorted(combined_nodes, key=lambda item: item.node_id)
        ],
        "uncovered_reasons": sorted(set((selected_global_reasons if selected_pairs is not None else
                                             global_reasons + candidate_global_reasons))),
        "native_drc": "not_performed",
        "eda_calls": 0,
        "design_writes": 0,
    }


def analyze_routed_connectivity(board: Board, route_rows: Any, candidate_operations: Any, *,
                                grid_transform: Any, selected_pairs: Any = None) -> dict:
    """Analyze a routing result, optionally scoped to selected ratline Pad pairs.

    Route rows contain ``net_id``, ``path``, ``vias`` and, for selected-pair
    analysis, ``ratline_id``, ``start_pad_id`` and ``end_pad_id``. Candidate
    operations use Board-frame millimeters and are bound back to route rows by
    their exact segment/via coordinates and layer metadata.
    """
    return analyze_copper_connectivity(
        board, candidate_operations, selected_pairs,
        route_rows=route_rows, grid_transform=grid_transform,
    )
