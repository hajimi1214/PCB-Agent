"""Build deterministic placement candidates from typed, evidence-bearing PCB-IR.

Mechanical component envelopes are deliberately supplied as separate observed
footprint facts: PCB-IR currently captures physical pads but not package-body
outlines, and pad extents are not a safe substitute for component dimensions.
"""
from __future__ import annotations

from dataclasses import dataclass
from decimal import Decimal, InvalidOperation
from fractions import Fraction
from typing import Any, Mapping, Sequence

from pcb_agent.core.geometry import Frame, FrameGraph, GeometryError, Point, Transform
from pcb_agent.core.ir_geometry import ir_geometry_to_polygon
from pcb_agent.core.model import EvidenceStatus
from pcb_agent.core.placement import PlacementError, optimize_placement
from pcb_agent.core.pcb_ir_v1 import (
    AffineTransform2D, Board, CoordinateFrame, CoverageStatus, EvidenceRef, Fact, FrameKind, Geometry, LengthUnit,
    PcbProjectIRV1, Point2D,
    PrimitiveKind, Quantity, ShapeKind, validate_ir,
)


_USABLE = {EvidenceStatus.OBSERVED, EvidenceStatus.DERIVED}
_UNIT_NAMES = {
    LengthUnit.MM: "mm",
    LengthUnit.MIL: "mil",
    LengthUnit.UM: "um",
    LengthUnit.INCH: "inch",
}
_UNIT_TO_MM = {
    LengthUnit.MM: Decimal("1"),
    LengthUnit.MIL: Decimal("0.0254"),
    LengthUnit.UM: Decimal("0.001"),
    LengthUnit.INCH: Decimal("25.4"),
}


class IRPlacementError(ValueError):
    """Stable preflight error for malformed PCB-IR placement requests."""

    def __init__(self, code: str):
        self.code = code
        super().__init__(code)


@dataclass(frozen=True)
class FootprintEnvelope:
    """Observed package-body dimensions keyed to one exact footprint identity."""

    footprint_id: str
    width: Fact[Quantity]
    height: Fact[Quantity]


def _usable(fact: Any) -> bool:
    return (isinstance(fact, Fact) and fact.status in _USABLE and fact.value is not None
            and bool(fact.evidence_refs))


def _as_decimal(value: Any, code: str) -> Decimal:
    if isinstance(value, bool):
        raise IRPlacementError(code)
    try:
        result = value if isinstance(value, Decimal) else Decimal(str(value))
    except (InvalidOperation, ValueError, TypeError):
        raise IRPlacementError(code) from None
    if not result.is_finite():
        raise IRPlacementError(code)
    return result


def _length_value(value: Quantity, unit: LengthUnit) -> Decimal:
    if not isinstance(value, Quantity):
        raise IRPlacementError("placement_quantity_invalid")
    try:
        return value.value * _UNIT_TO_MM[value.unit] / _UNIT_TO_MM[unit]
    except (KeyError, TypeError):
        raise IRPlacementError("placement_coordinate_unit_unknown") from None


def _evidence_summary(
    facts: Sequence[Fact], additional_refs: Sequence[EvidenceRef] = (),
) -> list[dict[str, str]]:
    refs: dict[tuple[str, str, str], dict[str, str]] = {}
    evidence_refs = list(additional_refs)
    for fact in facts:
        if not isinstance(fact, Fact):
            continue
        evidence_refs.extend(fact.evidence_refs)
    for ref in evidence_refs:
        key = (ref.artifact_sha256, ref.field_path, ref.native_object_id or "")
        refs[key] = {"artifact_sha256": ref.artifact_sha256,
                     "field_path": ref.field_path,
                     "native_object_id": ref.native_object_id or ""}
    return [refs[key] for key in sorted(refs)]


def _point(point: Point2D, frame_id: str, unit: LengthUnit) -> tuple[Decimal, Decimal]:
    if not isinstance(point, Point2D) or point.frame_id != frame_id:
        raise IRPlacementError("placement_coordinate_frame_unknown")
    x = _length_value(point.x, unit)
    y = _length_value(point.y, unit)
    return _as_decimal(x, "placement_coordinate_invalid"), _as_decimal(y, "placement_coordinate_invalid")


def _fraction_decimal(value: Fraction) -> Decimal:
    numerator, denominator = value.numerator, value.denominator
    twos = fives = 0
    while denominator % 2 == 0:
        twos += 1
        denominator //= 2
    while denominator % 5 == 0:
        fives += 1
        denominator //= 5
    if denominator != 1:
        raise IRPlacementError("placement_coordinate_unit_unknown")
    scale = max(twos, fives)
    coefficient = numerator * (2 ** (scale - twos)) * (5 ** (scale - fives))
    digits = tuple(int(character) for character in str(abs(coefficient)))
    return Decimal((int(coefficient < 0), digits, -scale))


def _rectangle_from_geometry(geometry: Geometry, frame_id: str,
                             unit: LengthUnit) -> tuple[Decimal, Decimal, Decimal, Decimal]:
    """Return axis-aligned bounds only for an explicitly observed rectangle."""
    if geometry.frame_id != frame_id:
        raise IRPlacementError("placement_geometry_frame_unknown")

    if geometry.kind == ShapeKind.RECTANGLE and _usable(geometry.center) and \
            _usable(geometry.width) and _usable(geometry.height):
        center_x, center_y = _point(geometry.center.value, frame_id, unit)
        width = _length_value(geometry.width.value, unit)
        height = _length_value(geometry.height.value, unit)
        width = _as_decimal(width, "placement_geometry_dimensions_invalid")
        height = _as_decimal(height, "placement_geometry_dimensions_invalid")
        if width <= 0 or height <= 0:
            raise IRPlacementError("placement_geometry_dimensions_invalid")
        return center_x - width / 2, center_y - height / 2, center_x + width / 2, center_y + height / 2

    if geometry.kind != ShapeKind.POLYGON or not _usable(geometry.holes) or geometry.holes.value:
        raise IRPlacementError("placement_geometry_shape_unsupported")
    points = [_point(point, frame_id, unit) for point in geometry.points]
    if len(points) == 5 and points[0] == points[-1]:
        points.pop()
    if len(points) != 4 or len(set(points)) != 4:
        raise IRPlacementError("placement_rectangle_not_observed")
    edges = list(zip(points, points[1:] + points[:1]))
    if any((start[0] == end[0]) == (start[1] == end[1]) for start, end in edges):
        # Each edge must change exactly one axis; diagonal and zero-length edges fail.
        raise IRPlacementError("placement_rectangle_not_observed")
    xs = [point[0] for point in points]
    ys = [point[1] for point in points]
    x0, x1, y0, y1 = min(xs), max(xs), min(ys), max(ys)
    expected = {(x0, y0), (x0, y1), (x1, y0), (x1, y1)}
    if x0 >= x1 or y0 >= y1 or set(points) != expected:
        raise IRPlacementError("placement_rectangle_not_observed")
    return x0, y0, x1, y1


def _board_bounds(
    board: Board, frame_id: str, unit: LengthUnit,
) -> tuple[tuple[Decimal, Decimal, Decimal, Decimal], dict[str, Any] | None]:
    if board.coverage.get("primitives") is None or \
            board.coverage["primitives"].status != CoverageStatus.COMPLETE:
        raise IRPlacementError("placement_board_geometry_incomplete")
    outlines = [item for item in board.primitives if item.kind == PrimitiveKind.BOARD_OUTLINE]
    if len(outlines) != 1 or not _usable(outlines[0].geometry):
        raise IRPlacementError("placement_board_outline_unknown")
    geometry = outlines[0].geometry.value
    if geometry.frame_id != frame_id:
        raise IRPlacementError("placement_geometry_frame_unknown")
    if geometry.kind == ShapeKind.RECTANGLE:
        return _rectangle_from_geometry(geometry, frame_id, unit), None
    if geometry.kind != ShapeKind.POLYGON:
        raise IRPlacementError("placement_geometry_shape_unsupported")
    if not _usable(geometry.holes):
        raise IRPlacementError("placement_board_outline_unknown")
    try:
        ir_geometry_to_polygon(geometry, board.board_id)
    except GeometryError:
        raise IRPlacementError("placement_board_outline_invalid") from None

    def ring(points: tuple[Point2D, ...]) -> tuple[tuple[Decimal, Decimal], ...]:
        converted = tuple(_point(point, frame_id, unit) for point in points)
        if len(converted) > 1 and converted[0] == converted[-1]:
            converted = converted[:-1]
        return converted

    outer = ring(geometry.points)
    holes = tuple(ring(points) for points in geometry.holes.value)
    bounds = (min(point[0] for point in outer), min(point[1] for point in outer),
              max(point[0] for point in outer), max(point[1] for point in outer))
    if not holes:
        try:
            return _rectangle_from_geometry(geometry, frame_id, unit), None
        except IRPlacementError as exc:
            if exc.code != "placement_rectangle_not_observed":
                raise
    outline = {
        "frame_id": frame_id,
        "unit": _UNIT_NAMES[unit],
        "outer": [[str(x), str(y)] for x, y in outer],
        "holes": [[[str(x), str(y)] for x, y in hole] for hole in holes],
    }
    return bounds, outline


def _obstacle_bounds_mm(
    geometry: Geometry, frame_id: str, board_id: str,
) -> tuple[Decimal, Decimal, Decimal, Decimal]:
    """Return a conservative millimeter AABB for supported internal obstacles."""
    if geometry.frame_id != frame_id:
        raise IRPlacementError("placement_geometry_frame_unknown")
    if geometry.kind == ShapeKind.RECTANGLE:
        return _rectangle_from_geometry(geometry, frame_id, LengthUnit.MM)
    if geometry.kind == ShapeKind.CIRCLE:
        if not _usable(geometry.center) or not _usable(geometry.radius):
            raise IRPlacementError("placement_internal_obstacle_unsupported")
        center_x, center_y = _point(geometry.center.value, frame_id, LengthUnit.MM)
        radius = _as_decimal(_length_value(geometry.radius.value, LengthUnit.MM),
                             "placement_geometry_dimensions_invalid")
        if radius <= 0:
            raise IRPlacementError("placement_geometry_dimensions_invalid")
        return center_x - radius, center_y - radius, center_x + radius, center_y + radius
    if geometry.kind == ShapeKind.POLYGON:
        try:
            ir_geometry_to_polygon(geometry, board_id)
        except GeometryError:
            raise IRPlacementError("placement_internal_obstacle_unsupported") from None
        points = [_point(point, frame_id, LengthUnit.MM) for point in geometry.points]
        if len(points) > 1 and points[0] == points[-1]:
            points.pop()
        if len(points) < 3:
            raise IRPlacementError("placement_internal_obstacle_unsupported")
        xs, ys = zip(*points)
        return min(xs), min(ys), max(xs), max(ys)
    raise IRPlacementError("placement_internal_obstacle_unsupported")


def _copper_frame_graph(
    board: Board, board_frame: CoordinateFrame, source_frame_id: str,
) -> tuple[FrameGraph, CoordinateFrame, tuple[EvidenceRef, ...]]:
    frames = {frame.frame_id: frame for frame in board.frames}
    if len(frames) != len(board.frames) or source_frame_id not in frames:
        raise IRPlacementError("placement_copper_frame_unknown")
    if not _usable(board_frame.handedness):
        raise IRPlacementError("placement_copper_frame_unknown")
    source_frame = frames[source_frame_id]
    if source_frame.unit not in _UNIT_TO_MM or board_frame.unit not in _UNIT_TO_MM:
        raise IRPlacementError("placement_copper_frame_unit_unknown")

    chain = []
    frame_evidence_refs = [*board_frame.evidence_refs, *board_frame.handedness.evidence_refs]
    visited = set()
    current = source_frame
    while current.frame_id != board_frame.frame_id:
        if current.frame_id in visited or current.parent_id is None:
            raise IRPlacementError("placement_copper_frame_transform_unknown")
        visited.add(current.frame_id)
        parent = frames.get(current.parent_id)
        if parent is None or not _usable(current.handedness) or not _usable(current.to_parent):
            raise IRPlacementError("placement_copper_frame_transform_unknown")
        transform = current.to_parent.value
        if not isinstance(transform, AffineTransform2D) or \
                transform.offset_x.unit != parent.unit or transform.offset_y.unit != parent.unit:
            raise IRPlacementError("placement_copper_frame_transform_invalid")
        chain.append((current, transform))
        frame_evidence_refs.extend(current.evidence_refs)
        frame_evidence_refs.extend(current.handedness.evidence_refs)
        frame_evidence_refs.extend(current.to_parent.evidence_refs)
        current = parent

    graph_frames = [Frame(board_frame.frame_id, board.board_id, board_frame.unit.value)]
    try:
        for child, transform in chain:
            graph_frames.append(Frame(
                child.frame_id, board.board_id, child.unit.value, child.parent_id,
                Transform(*transform.matrix, transform.offset_x.value, transform.offset_y.value),
            ))
        return FrameGraph(tuple(graph_frames)), source_frame, tuple(frame_evidence_refs)
    except GeometryError:
        raise IRPlacementError("placement_copper_frame_transform_invalid") from None


def _local_copper_point(point: Point2D, frame: CoordinateFrame) -> tuple[Decimal, Decimal]:
    if not isinstance(point, Point2D) or point.frame_id != frame.frame_id or \
            point.x.unit != frame.unit or point.y.unit != frame.unit:
        raise IRPlacementError("placement_copper_geometry_frame_mismatch")
    return (_as_decimal(point.x.value, "placement_copper_geometry_invalid"),
            _as_decimal(point.y.value, "placement_copper_geometry_invalid"))


def _local_copper_bounds(
    primitive: Any, geometry: Geometry, frame: CoordinateFrame,
) -> tuple[Decimal, Decimal, Decimal, Decimal]:
    if primitive.kind == PrimitiveKind.TRACK:
        if geometry.kind != ShapeKind.SEGMENT or len(geometry.points) != 2 or not _usable(geometry.width):
            raise IRPlacementError("placement_copper_geometry_unsupported")
        width = _as_decimal(_length_value(geometry.width.value, frame.unit),
                            "placement_copper_geometry_invalid")
        if width <= 0:
            raise IRPlacementError("placement_copper_geometry_invalid")
        points = [_local_copper_point(point, frame) for point in geometry.points]
        half_width = width / 2
        return (min(point[0] for point in points) - half_width,
                min(point[1] for point in points) - half_width,
                max(point[0] for point in points) + half_width,
                max(point[1] for point in points) + half_width)

    if primitive.kind == PrimitiveKind.ARC:
        if geometry.kind != ShapeKind.ARC or len(geometry.points) != 2 or \
                not _usable(geometry.center) or not _usable(geometry.radius) or not _usable(geometry.width):
            raise IRPlacementError("placement_copper_geometry_unsupported")
        center_x, center_y = _local_copper_point(geometry.center.value, frame)
        radius = _as_decimal(_length_value(geometry.radius.value, frame.unit),
                             "placement_copper_geometry_invalid")
        width = _as_decimal(_length_value(geometry.width.value, frame.unit),
                            "placement_copper_geometry_invalid")
        if radius <= 0 or width <= 0:
            raise IRPlacementError("placement_copper_geometry_invalid")
        extent = radius + width / 2
        for point in geometry.points:
            _local_copper_point(point, frame)
        return center_x - extent, center_y - extent, center_x + extent, center_y + extent

    if primitive.kind == PrimitiveKind.VIA:
        if geometry.kind not in {ShapeKind.VIA, ShapeKind.CIRCLE} or \
                not _usable(geometry.center) or not _usable(geometry.radius):
            raise IRPlacementError("placement_copper_geometry_unsupported")
        center_x, center_y = _local_copper_point(geometry.center.value, frame)
        radius = _as_decimal(_length_value(geometry.radius.value, frame.unit),
                             "placement_copper_geometry_invalid")
        if radius <= 0:
            raise IRPlacementError("placement_copper_geometry_invalid")
        return center_x - radius, center_y - radius, center_x + radius, center_y + radius

    if primitive.kind == PrimitiveKind.COPPER_REGION:
        if geometry.kind not in {ShapeKind.POLYGON, ShapeKind.COPPER_REGION} or len(geometry.points) < 3:
            raise IRPlacementError("placement_copper_geometry_unsupported")
        points = [_local_copper_point(point, frame) for point in geometry.points]
        x0 = min(point[0] for point in points)
        y0 = min(point[1] for point in points)
        x1 = max(point[0] for point in points)
        y1 = max(point[1] for point in points)
        if x0 >= x1 or y0 >= y1:
            raise IRPlacementError("placement_copper_geometry_invalid")
        return x0, y0, x1, y1

    raise IRPlacementError("placement_copper_geometry_unsupported")


def _copper_bounds_mm(
    bounds: tuple[Decimal, Decimal, Decimal, Decimal], graph: FrameGraph,
    board: Board, source_frame: CoordinateFrame, board_frame: CoordinateFrame,
) -> tuple[Decimal, Decimal, Decimal, Decimal]:
    x0, y0, x1, y1 = bounds
    transformed = []
    for x, y in ((x0, y0), (x0, y1), (x1, y0), (x1, y1)):
        try:
            point = graph.transform_point(
                Point(x, y, source_frame.frame_id, board.board_id, source_frame.unit.value),
                board_frame.frame_id,
            )
        except GeometryError:
            raise IRPlacementError("placement_copper_frame_transform_invalid") from None
        board_x = _length_value(Quantity(point.x, board_frame.unit), LengthUnit.MM)
        board_y = _length_value(Quantity(point.y, board_frame.unit), LengthUnit.MM)
        error = _length_value(Quantity(point.error, board_frame.unit), LengthUnit.MM)
        transformed.append((board_x, board_y, error))
    return (min(x - error for x, _, error in transformed),
            min(y - error for _, y, error in transformed),
            max(x + error for x, _, error in transformed),
            max(y + error for _, y, error in transformed))


def _primitive_has_copper_layer(board: Board, primitive: Any) -> bool:
    layer_ids = primitive.layer_ids
    if not _usable(layer_ids) or not isinstance(layer_ids.value, tuple) or not layer_ids.value:
        raise IRPlacementError("placement_copper_layer_unknown")
    layers_by_id: dict[str, list[Any]] = {}
    for layer in board.layers:
        layers_by_id.setdefault(layer.layer_id, []).append(layer)
    has_copper = False
    for layer_id in layer_ids.value:
        matches = layers_by_id.get(layer_id, [])
        if len(matches) != 1 or not _usable(matches[0].copper) or type(matches[0].copper.value) is not bool:
            raise IRPlacementError("placement_copper_layer_unknown")
        has_copper = has_copper or matches[0].copper.value
    return has_copper


def _keepouts(
    board: Board, board_frame: CoordinateFrame, unit: LengthUnit,
) -> tuple[list[dict[str, Any]], tuple[EvidenceRef, ...]]:
    frame_id = board_frame.frame_id
    values: list[dict[str, Any]] = []
    copper_kinds = {PrimitiveKind.TRACK, PrimitiveKind.ARC, PrimitiveKind.VIA, PrimitiveKind.COPPER_REGION}
    frame_graphs: dict[str, tuple[FrameGraph, CoordinateFrame, tuple[EvidenceRef, ...]]] = {}
    frame_evidence_refs: list[EvidenceRef] = []
    for primitive in board.primitives:
        if primitive.kind in copper_kinds:
            if not _primitive_has_copper_layer(board, primitive):
                continue
            if not _usable(primitive.geometry):
                raise IRPlacementError("placement_copper_geometry_unknown")
            geometry = primitive.geometry.value
            graph_and_frame = frame_graphs.get(geometry.frame_id)
            if graph_and_frame is None:
                graph_and_frame = _copper_frame_graph(board, board_frame, geometry.frame_id)
                frame_graphs[geometry.frame_id] = graph_and_frame
            graph, source_frame, used_frame_evidence_refs = graph_and_frame
            frame_evidence_refs.extend(used_frame_evidence_refs)
            local_bounds = _local_copper_bounds(primitive, geometry, source_frame)
            bounds_mm = _copper_bounds_mm(local_bounds, graph, board, source_frame, board_frame)
            values.append({"bounds_mm": {"min_x": str(bounds_mm[0]), "min_y": str(bounds_mm[1]),
                                             "max_x": str(bounds_mm[2]), "max_y": str(bounds_mm[3])}})
            continue
        if primitive.kind in {PrimitiveKind.CUTOUT, PrimitiveKind.HOLE, PrimitiveKind.KEEPOUT}:
            if not _usable(primitive.geometry):
                raise IRPlacementError(
                    "placement_keepout_unknown" if primitive.kind == PrimitiveKind.KEEPOUT else
                    "placement_internal_obstacle_unsupported",
                )
            geometry = primitive.geometry.value
            graph_and_frame = frame_graphs.get(geometry.frame_id)
            if graph_and_frame is None:
                graph_and_frame = _copper_frame_graph(board, board_frame, geometry.frame_id)
                frame_graphs[geometry.frame_id] = graph_and_frame
            graph, source_frame, used_frame_evidence_refs = graph_and_frame
            frame_evidence_refs.extend(used_frame_evidence_refs)
            local_mm = _obstacle_bounds_mm(geometry, source_frame.frame_id, board.board_id)
            local_bounds = tuple(
                _length_value(Quantity(value, LengthUnit.MM), source_frame.unit) for value in local_mm
            )
            bounds_mm = _copper_bounds_mm(local_bounds, graph, board, source_frame, board_frame)
            values.append({"bounds_mm": {"min_x": str(bounds_mm[0]), "min_y": str(bounds_mm[1]),
                                             "max_x": str(bounds_mm[2]), "max_y": str(bounds_mm[3])}})
            continue
        if primitive.kind == PrimitiveKind.MECHANICAL_BOUNDARY:
            raise IRPlacementError("placement_internal_obstacle_unsupported")
    return values, tuple(frame_evidence_refs)


def _placement_source_facts(board: Board) -> list[Fact]:
    facts: list[Fact] = []
    copper_kinds = {PrimitiveKind.TRACK, PrimitiveKind.ARC, PrimitiveKind.VIA, PrimitiveKind.COPPER_REGION}
    obstacle_kinds = {PrimitiveKind.HOLE, PrimitiveKind.CUTOUT, PrimitiveKind.KEEPOUT}
    for primitive in board.primitives:
        if primitive.kind == PrimitiveKind.BOARD_OUTLINE or primitive.kind in obstacle_kinds:
            geometry_fact = primitive.geometry
        elif primitive.kind in copper_kinds:
            if isinstance(primitive.layer_ids, Fact):
                facts.append(primitive.layer_ids)
            if not _primitive_has_copper_layer(board, primitive):
                continue
            geometry_fact = primitive.geometry
        else:
            continue
        if isinstance(geometry_fact, Fact):
            facts.append(geometry_fact)
            geometry = geometry_fact.value
            holes_fact = getattr(geometry, "holes", None)
            if isinstance(holes_fact, Fact):
                facts.append(holes_fact)
    return facts


def _nets(board: Board, references: Mapping[str, str]) -> tuple[list[dict[str, Any]], list[dict[str, str]]]:
    derived: list[dict[str, Any]] = []
    skipped: list[dict[str, str]] = []
    for net in sorted(board.nets, key=lambda item: item.net_id):
        if net.member_coverage.status != CoverageStatus.COMPLETE:
            skipped.append({"net_id": net.net_id, "reason": "net_member_coverage_incomplete"})
            continue
        component_ids = {member.component_id for member in net.members}
        if any(component_id not in references for component_id in component_ids):
            skipped.append({"net_id": net.net_id, "reason": "net_component_reference_unknown"})
            continue
        refs = sorted({references[component_id] for component_id in component_ids})
        if len(refs) < 2:
            continue
        name = net.name.value if _usable(net.name) else net.net_id
        derived.append({"name": name, "components": refs,
                        "weight": str(Decimal(1) / Decimal(len(refs) - 1))})
    return derived, skipped


def _preflight_constraints(board: Board) -> list[str]:
    """Refuse to optimize when captured hard rules are not represented by the engine."""
    blocking = []
    for constraint in board.constraints:
        kind = constraint.kind.value if _usable(constraint.kind) else None
        if kind is not None and getattr(kind, "value", None) in {
                "clearance", "width", "via", "copper", "manufacturing", "mechanical"}:
            blocking.append(constraint.constraint_id)
    return blocking


def _blocked(ir: PcbProjectIRV1, board_id: str, code: str,
             unresolved: list[dict[str, str]] | None = None) -> dict[str, Any]:
    return {
        "schema": "pcb-agent-ir-placement/1",
        "status": "blocked",
        "reason_code": code,
        "input_ir_sha256": ir.payload_sha256,
        "board_id": board_id,
        "unresolved": unresolved or [],
        "candidate": None,
        "input_project_identity_authenticated": False,
        "eda_written": False,
        "drc_verified": False,
        "manufacturing_verified": False,
        "design_writes": 0,
    }


def optimize_ir_placement(
    ir: PcbProjectIRV1,
    board_id: str,
    footprint_envelopes: Mapping[str, FootprintEnvelope],
    *,
    grid_pitch: str | int | Decimal,
    clearance: str | int | Decimal,
    edge_clearance: str | int | Decimal,
    allowed_rotations: Mapping[str, Sequence[int]],
    improvement_passes: int = 3,
) -> dict[str, Any]:
    """Create a placement candidate from one typed PCB-IR board.

    ``footprint_envelopes`` must contain observed/derived mechanical body
    dimensions, keyed by the exact native footprint ID. Pad dimensions are not
    used as a body-size proxy. Rotation options and clearances are explicit
    caller inputs; they are not inferred from absent manufacturing rules.
    """
    if not isinstance(ir, PcbProjectIRV1) or not isinstance(board_id, str) or not board_id:
        raise IRPlacementError("placement_ir_input_invalid")
    if not isinstance(footprint_envelopes, Mapping) or not isinstance(allowed_rotations, Mapping):
        raise IRPlacementError("placement_input_facts_invalid")
    errors = [item.code for item in validate_ir(ir) if item.level.value == "error"]
    if errors:
        return _blocked(ir, board_id, "placement_ir_invalid",
                        [{"reason_code": code} for code in sorted(set(errors))])
    matching = [item for item in ir.project.boards if item.board_id == board_id]
    if len(matching) != 1:
        return _blocked(ir, board_id, "placement_board_identity_ambiguous")
    board = matching[0]
    frames = [item for item in board.frames if item.kind == FrameKind.BOARD]
    if len(frames) != 1:
        return _blocked(ir, board_id, "placement_board_frame_unknown")
    frame = frames[0]
    unit = frame.unit
    frame_id = frame.frame_id
    try:
        (x0, y0, x1, y1), board_outline = _board_bounds(board, frame_id, unit)
        keepouts, frame_evidence_refs = _keepouts(board, frame, unit)
    except IRPlacementError as exc:
        return _blocked(ir, board_id, exc.code)

    unmapped_rules = _preflight_constraints(board)
    if unmapped_rules:
        return _blocked(ir, board_id, "placement_captured_hard_rules_not_mapped",
                        [{"constraint_id": item} for item in unmapped_rules])

    components = []
    ref_by_component_id: dict[str, str] = {}
    evidence_facts = _placement_source_facts(board)
    unresolved: list[dict[str, str]] = []
    references_seen: set[str] = set()
    unit_name = _UNIT_NAMES[unit]
    for component in board.components:
        reference = component.reference.value if _usable(component.reference) else None
        footprint = component.footprint_identity.value if _usable(component.footprint_identity) else None
        envelope = footprint_envelopes.get(footprint.native_id) if footprint is not None else None
        problems: list[str] = []
        if reference is None:
            problems.append("component_reference_unknown")
        elif reference in references_seen:
            problems.append("component_reference_duplicate")
        if footprint is None:
            problems.append("component_footprint_identity_unknown")
        elif not isinstance(envelope, FootprintEnvelope) or envelope.footprint_id != footprint.native_id:
            problems.append("component_footprint_envelope_missing")

        if not isinstance(envelope, FootprintEnvelope) or \
                envelope.footprint_id != footprint.native_id or \
                not _usable(envelope.width) or not _usable(envelope.height):
            problems.append("component_envelope_unknown")

        pose_fact = component.pose
        if not _usable(pose_fact):
            problems.append("component_pose_unknown")
            pose = None
        else:
            pose = pose_fact.value
            if pose.position.frame_id != frame_id:
                problems.append("component_pose_frame_mismatch")
            if pose.angle_convention != "counterclockwise_from_x":
                problems.append("component_angle_convention_unsupported")
            if pose.mirrored_x.status not in _USABLE or pose.mirrored_x.value is not False:
                problems.append("component_mirror_unknown_or_unsupported")
            if pose.side.status not in _USABLE or pose.side.value is None:
                problems.append("component_side_unknown")
        if reference is None or footprint is None or not isinstance(envelope, FootprintEnvelope) or pose is None:
            if problems:
                unresolved.extend({"component_id": component.component_id, "reason_code": code}
                                  for code in sorted(set(problems)))
            continue
        if problems:
            unresolved.extend({"component_id": component.component_id, "reason_code": code}
                              for code in sorted(set(problems)))
            continue

        try:
            current_x, current_y = _point(pose.position, frame_id, unit)
            width = _length_value(envelope.width.value, unit)
            height = _length_value(envelope.height.value, unit)
            current_rotation = _as_decimal(pose.angle_degrees, "placement_rotation_invalid")
            width = _as_decimal(width, "placement_envelope_invalid")
            height = _as_decimal(height, "placement_envelope_invalid")
        except (IRPlacementError, ValueError):
            unresolved.append({"component_id": component.component_id,
                               "reason_code": "component_pose_or_envelope_invalid"})
            continue
        if width <= 0 or height <= 0 or current_rotation not in map(Decimal, (0, 90, 180, 270)):
            unresolved.append({"component_id": component.component_id,
                               "reason_code": "component_pose_or_envelope_invalid"})
            continue

        rotation_options = allowed_rotations.get(reference)
        if not isinstance(rotation_options, Sequence) or isinstance(rotation_options, (str, bytes)) or not rotation_options:
            unresolved.append({"component_id": component.component_id,
                               "reason_code": "component_rotation_options_unknown"})
            continue
        # Unknown lock/fixed state freezes the observed pose instead of granting movement.
        lock_known = _usable(component.locked) and _usable(component.fixed)
        locked = (component.locked.value is True or component.fixed.value is True) if lock_known else True
        if locked:
            rotation_options = [int(current_rotation)]
        components.append({
            "reference": reference,
            "width": str(width),
            "height": str(height),
            "pose": {"x": str(current_x), "y": str(current_y),
                     "rotation": int(current_rotation)},
            "locked": locked,
            "allowed_rotations": list(rotation_options),
        })
        references_seen.add(reference)
        ref_by_component_id[component.component_id] = reference
        evidence_facts.extend([component.reference, component.footprint_identity, component.pose,
                               envelope.width, envelope.height])

    if unresolved:
        return _blocked(ir, board_id, "placement_component_facts_incomplete", unresolved)
    if not components:
        return _blocked(ir, board_id, "placement_components_unknown")
    nets, skipped_nets = _nets(board, ref_by_component_id)
    try:
        problem = {
            "board": {"board_id": board.board_id, "frame_id": frame_id, "unit": unit_name,
                      "x": str(x0), "y": str(y0),
                      "width": str(_fraction_decimal(Fraction(x1) - Fraction(x0))),
                      "height": str(_fraction_decimal(Fraction(y1) - Fraction(y0))),
                      **({"outline": board_outline} if board_outline is not None else {})},
            "grid_pitch": str(_as_decimal(grid_pitch, "placement_grid_pitch_invalid")),
            "clearance": str(_as_decimal(clearance, "placement_clearance_invalid")),
            "edge_clearance": str(_as_decimal(edge_clearance, "placement_edge_clearance_invalid")),
            "keepouts": keepouts,
            "components": components,
            "nets": nets,
            "improvement_passes": improvement_passes,
        }
        candidate = optimize_placement(problem)
    except (PlacementError, IRPlacementError) as exc:
        return _blocked(ir, board_id, getattr(exc, "code", "placement_input_invalid"))

    return {
        "schema": "pcb-agent-ir-placement/1",
        "status": candidate["status"],
        "reason_code": None if candidate["feasible"] else candidate.get("reason"),
        "input_ir_sha256": ir.payload_sha256,
        "board_id": board.board_id,
        "frame_id": frame_id,
        "source_evidence": _evidence_summary(evidence_facts, frame_evidence_refs),
        "skipped_nets": skipped_nets,
        "limitations": [
            "候选覆盖已观测矩形或完整 Polygon 板框及矩形 keepout；不执行 EDA 写入、原生 DRC 或制造验证。",
            "器件外形来自 footprint_envelopes 的独立观测证据，不以焊盘尺寸推算封装本体。",
            "clearance、edge_clearance、grid_pitch 和允许旋转由调用方明确提供，不代表已读取嘉立创设计规则。",
            "已观测且受支持的 HOLE/CUTOUT 与铜层 TRACK/ARC/VIA/COPPER_REGION 以保守 AABB 禁布；未知图层或几何 fail-closed。",
        ],
        "candidate": candidate,
        "input_project_identity_authenticated": False,
        "eda_written": False,
        "drc_verified": False,
        "manufacturing_verified": False,
        "design_writes": 0,
    }
