"""One-way conversions from evidence-backed PCB-IR geometry to core shapes."""
from __future__ import annotations

from pcb_agent.core.geometry import GeometryError, Point, Polygon
from pcb_agent.core.model import EvidenceStatus
from pcb_agent.core.pcb_ir_v1 import Geometry, Point2D, ShapeKind, _polygon_holes_fact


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
