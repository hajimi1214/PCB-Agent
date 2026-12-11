"""One-way conversions from evidence-backed PCB-IR geometry to core shapes."""
from __future__ import annotations

from pcb_agent.core.geometry import Capsule, Circle, GeometryError, Point, Polygon, Segment
from pcb_agent.core.model import EvidenceStatus
from pcb_agent.core.pcb_ir_v1 import Geometry, Point2D, Quantity, ShapeKind, _polygon_holes_fact


def _point(point: Point2D, frame_id: str, board_id: str) -> Point:
    if point.frame_id != frame_id:
        raise GeometryError("frame_transform_required")
    if point.x.unit != point.y.unit:
        raise GeometryError("unit_conversion_required")
    return Point(point.x.value, point.y.value, frame_id, board_id, point.x.unit.value)


def _ring(points: tuple[Point2D, ...], frame_id: str, board_id: str) -> tuple[Point, ...]:
    ring = tuple(_point(point, frame_id, board_id) for point in points)
    # PCB-IR accepts an explicitly repeated closing vertex; geometry.Polygon stores open rings.
    if len(ring) > 1 and (ring[0].x, ring[0].y) == (ring[-1].x, ring[-1].y):
        ring = ring[:-1]
    return ring


def ir_geometry_to_polygon(geometry: Geometry, board_id: str) -> Polygon:
    """Convert a known PCB-IR polygon to the deterministic geometry core.

    Unknown or merely candidate hole inventories are rejected instead of
    silently turning the shape into a solid polygon.
    """
    if geometry.kind not in (ShapeKind.POLYGON, ShapeKind.COPPER_REGION):
        raise GeometryError("polygon_kind_required")
    if not isinstance(board_id, str) or not board_id:
        raise GeometryError("board_identity_required")
    holes = _polygon_holes_fact(geometry)
    if holes is None or holes.value is None or holes.status not in (EvidenceStatus.OBSERVED, EvidenceStatus.DERIVED):
        raise GeometryError("polygon_holes_unknown")
    if not isinstance(holes.value, tuple):
        raise GeometryError("polygon_holes_invalid")

    outer = _ring(geometry.points, geometry.frame_id, board_id)
    inner = tuple(_ring(ring, geometry.frame_id, board_id) for ring in holes.value)
    return Polygon(outer, inner)


def _known_fact_value(fact, field_name: str):
    if fact is None or fact.status not in (EvidenceStatus.OBSERVED, EvidenceStatus.DERIVED):
        raise GeometryError(f"geometry_{field_name}_unknown")
    if fact.value is None:
        raise GeometryError(f"geometry_{field_name}_missing")
    return fact.value


def _quantity(fact, field_name: str, unit: str) -> Quantity:
    value = _known_fact_value(fact, field_name)
    if not isinstance(value, Quantity) or value.value is None:
        raise GeometryError(f"geometry_{field_name}_invalid")
    if value.unit.value != unit:
        raise GeometryError("unit_conversion_required")
    if not value.value.is_finite() or value.value <= 0:
        raise GeometryError(f"geometry_{field_name}_invalid")
    return value


def ir_geometry_to_shape(geometry: Geometry, board_id: str) -> Polygon | Capsule | Circle:
    """Convert complete evidence-backed IR shapes to deterministic core geometry.

    Partial shapes remain useful in PCB-IR but are rejected here until every
    dimension needed by the selected narrow-phase shape is known.
    """
    if not isinstance(geometry, Geometry):
        raise GeometryError("geometry_required")
    if not isinstance(board_id, str) or not board_id:
        raise GeometryError("board_identity_required")
    if geometry.kind in (ShapeKind.POLYGON, ShapeKind.COPPER_REGION):
        return ir_geometry_to_polygon(geometry, board_id)
    if geometry.kind == ShapeKind.SEGMENT:
        if len(geometry.points) != 2:
            raise GeometryError("geometry_segment_points_invalid")
        start, end = (_point(point, geometry.frame_id, board_id) for point in geometry.points)
        if start.unit != end.unit:
            raise GeometryError("unit_conversion_required")
        width = _quantity(geometry.width, "width", start.unit)
        return Capsule(Segment(start, end), width.value / 2)
    if geometry.kind in (ShapeKind.CIRCLE, ShapeKind.VIA):
        center_fact = _known_fact_value(geometry.center, "center")
        if not isinstance(center_fact, Point2D):
            raise GeometryError("geometry_center_invalid")
        center = _point(center_fact, geometry.frame_id, board_id)
        radius = _quantity(geometry.radius, "radius", center.unit)
        return Circle(center, radius.value)
    if geometry.kind == ShapeKind.ARC:
        raise GeometryError("arc_geometry_unsupported")
    if geometry.kind == ShapeKind.UNKNOWN:
        raise GeometryError("geometry_kind_unknown")
    raise GeometryError("geometry_kind_unsupported")
