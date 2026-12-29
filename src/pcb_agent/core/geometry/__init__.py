"""Bounded Decimal geometry, independent of EDA APIs and design rules.

Identity, units and uncertainty are explicit. A bounding-box candidate is never
reported as a collision. Unsupported narrow-phase pairs return ``unknown``.
"""
from __future__ import annotations

from dataclasses import dataclass
from decimal import Decimal, InvalidOperation, ROUND_HALF_EVEN, localcontext
from functools import wraps
from fractions import Fraction
from typing import Any

D = Decimal
ALGORITHM = "decimal-basic-geometry/1"
UNITS = {"mm": D("1"), "m": D("1000"), "mil": D("0.0254"), "10mil": D("0.254"),
         "um": D("0.001"), "inch": D("25.4")}
PI = D("3.141592653589793238462643383279502884197169399375105820974944592307816406286")


class GeometryError(ValueError):
    """Stable error code, without private input or native identity in the text."""


def _fixed_precision(function):
    """Keep public predicates deterministic even in a caller's Decimal context."""
    @wraps(function)
    def wrapped(*args, **kwargs):
        with localcontext() as ctx:
            ctx.prec = 192
            ctx.rounding = ROUND_HALF_EVEN
            return function(*args, **kwargs)
    return wrapped


def number(value: Any) -> Decimal:
    # Serialized facts use decimal strings. Python callers may also use ints.
    if isinstance(value, bool) or not isinstance(value, (str, int, Decimal)):
        raise GeometryError("decimal_required")
    if isinstance(value, str) and len(value) > 96:
        raise GeometryError("number_out_of_range")
    try:
        result = D(value)
    except (InvalidOperation, ValueError):
        raise GeometryError("decimal_required") from None
    if (not result.is_finite() or abs(result) > D("1e12") or
            not -30 <= result.as_tuple().exponent <= 12 or len(result.as_tuple().digits) > 60):
        raise GeometryError("number_out_of_range")
    return result


def _internal_number(value: Any, error_code: str = "number_out_of_range") -> Decimal:
    """Bound derived Decimal facts while permitting the precision used internally."""
    if not isinstance(value, Decimal) or not value.is_finite():
        raise GeometryError(error_code)
    parts = value.as_tuple()
    if abs(value) > D("1e12") or not -180 <= parts.exponent <= 12 or len(parts.digits) > 90:
        raise GeometryError(error_code)
    return value


def convert(value: Decimal, source_unit: str, target_unit: str) -> Decimal:
    if source_unit not in UNITS or target_unit not in UNITS:
        raise GeometryError("length_unit_unsupported")
    if not isinstance(value, Decimal) or not value.is_finite() or abs(value) > D("1e12"):
        raise GeometryError("number_out_of_range")
    with localcontext() as ctx:
        ctx.prec = 60
        return value * UNITS[source_unit] / UNITS[target_unit]


@dataclass(frozen=True)
class PrecisionProfile:
    """All distances use the input frame's unit; quantum records input resolution.

    The predicates do not snap input geometry to a grid. ``uncertainty`` is an
    input error bound; tolerance is a comparison band, not a relaxed DRC rule.
    """
    quantum: Decimal
    tolerance: Decimal
    uncertainty: Decimal = D(0)

    def __post_init__(self):
        for key in ("quantum", "tolerance", "uncertainty"):
            object.__setattr__(self, key, number(getattr(self, key)))
        if self.quantum <= 0 or self.tolerance < 0 or self.uncertainty < 0:
            raise GeometryError("precision_profile_invalid")


@dataclass(frozen=True)
class Point:
    x: Decimal
    y: Decimal
    frame_id: str
    board_id: str
    unit: str
    error: Decimal = D(0)

    def __post_init__(self):
        object.__setattr__(self, "x", number(self.x))
        object.__setattr__(self, "y", number(self.y))
        object.__setattr__(self, "error", _internal_number(self.error, "coordinate_invalid"))
        if self.unit not in UNITS or not self.frame_id or not self.board_id or self.error < 0:
            raise GeometryError("coordinate_invalid")


def compatible(*points: Point):
    if not points:
        raise GeometryError("coordinate_required")
    first = points[0]
    for point in points[1:]:
        if point.board_id != first.board_id:
            raise GeometryError("cross_board_operation")
        if point.frame_id != first.frame_id:
            raise GeometryError("frame_transform_required")
        if point.unit != first.unit:
            raise GeometryError("unit_conversion_required")


@dataclass(frozen=True)
class Segment:
    start: Point
    end: Point

    def __post_init__(self):
        compatible(self.start, self.end)


@dataclass(frozen=True)
class Circle:
    center: Point
    radius: Decimal

    def __post_init__(self):
        object.__setattr__(self, "radius", number(self.radius))
        if self.radius <= 0:
            raise GeometryError("shape_degenerate")


@dataclass(frozen=True)
class AABB:
    lower: Point
    upper: Point

    def __post_init__(self):
        compatible(self.lower, self.upper)
        if self.lower.x > self.upper.x or self.lower.y > self.upper.y:
            raise GeometryError("bounds_invalid")


@dataclass(frozen=True)
class Polygon:
    outer: tuple[Point, ...]
    holes: tuple[tuple[Point, ...], ...] = ()

    @_fixed_precision
    def __post_init__(self):
        if len(self.outer) < 3 or len(self.outer) > 1024 or sum(map(len, self.holes)) > 2048:
            raise GeometryError("polygon_size_invalid")
        compatible(*self.outer, *(p for ring in self.holes for p in ring))
        for ring in (self.outer, *self.holes):
            if len(ring) < 3 or len(set((p.x, p.y) for p in ring)) != len(ring):
                raise GeometryError("shape_degenerate")
            if sum(a.x*b.y-b.x*a.y for a, b in zip(ring, ring[1:] + ring[:1])) == 0:
                raise GeometryError("shape_degenerate")
            edges = tuple(Segment(a, b) for a, b in zip(ring, ring[1:] + ring[:1]))
            for i, a in enumerate(edges):
                for j in range(i + 1, len(edges)):
                    if j in (i + 1, len(edges) - 1 if i == 0 else -1):
                        continue
                    if _segments_intersect(a, edges[j]):
                        raise GeometryError("polygon_self_intersection")
        outer_edges = _edges(self.outer)
        for i, hole in enumerate(self.holes):
            if not _inside_ring(hole[0], self.outer) or any(
                _segments_intersect(a, b) for a in _edges(hole) for b in outer_edges
            ):
                raise GeometryError("polygon_hole_invalid")
            for previous in self.holes[:i]:
                if (_inside_ring(hole[0], previous) or _inside_ring(previous[0], hole) or any(
                    _segments_intersect(a, b) for a in _edges(hole) for b in _edges(previous)
                )):
                    raise GeometryError("polygon_hole_invalid")


@_fixed_precision
def polygon_area(polygon: Polygon) -> Decimal:
    """Return the exact nominal filled area in the polygon's squared unit.

    The validated rings are already simple and non-overlapping. Nonzero point
    error bounds are rejected because this scalar result has no uncertainty field.
    """
    if not isinstance(polygon, Polygon):
        raise GeometryError("polygon_required")
    rings = (polygon.outer, *polygon.holes)
    if any(point.error != 0 for ring in rings for point in ring):
        raise GeometryError("coordinate_uncertainty_unresolved")

    def twice_signed_area(ring: tuple[Point, ...]) -> Decimal:
        return sum(a.x * b.y - b.x * a.y for a, b in zip(ring, ring[1:] + ring[:1]))

    outer_area_twice = abs(twice_signed_area(polygon.outer))
    holes_area_twice = sum(abs(twice_signed_area(ring)) for ring in polygon.holes)
    return (outer_area_twice - holes_area_twice) / D(2)


@dataclass(frozen=True)
class Capsule:
    centerline: Segment
    radius: Decimal

    def __post_init__(self):
        object.__setattr__(self, "radius", number(self.radius))
        if self.radius <= 0:
            raise GeometryError("shape_degenerate")


@dataclass(frozen=True)
class Arc:
    center: Point
    radius: Decimal
    start_degrees: Decimal
    sweep_degrees: Decimal
    width: Decimal = D(0)

    def __post_init__(self):
        object.__setattr__(self, "radius", number(self.radius))
        object.__setattr__(self, "start_degrees", number(self.start_degrees))
        object.__setattr__(self, "sweep_degrees", number(self.sweep_degrees))
        object.__setattr__(self, "width", number(self.width))
        if self.radius <= 0 or not 0 < abs(self.sweep_degrees) <= 360 or self.width < 0:
            raise GeometryError("arc_invalid")


@dataclass(frozen=True)
class LayerShape:
    """Track/via/region geometry with explicit occupied physical layers."""
    shape: Any
    layers: frozenset[str]

    def __post_init__(self):
        if not self.layers or any(not isinstance(layer, str) or not layer for layer in self.layers):
            raise GeometryError("layers_required")


@dataclass(frozen=True)
class Relation:
    relation: str
    reason: str | None = None
    algorithm: str = ALGORITHM


def sin_cos(degrees: Decimal) -> tuple[Decimal, Decimal, Decimal]:
    """Versioned Taylor implementation; return sin, cos, absolute error bound."""
    number(degrees)
    with localcontext() as ctx:
        ctx.prec = 60
        ctx.rounding = ROUND_HALF_EVEN
        normalized = degrees % D(360)
        if normalized < 0:
            normalized += 360
        cardinal = {D(0): (D(0), D(1)), D(90): (D(1), D(0)),
                    D(180): (D(0), D(-1)), D(270): (D(-1), D(0))}
        if normalized in cardinal:
            return (*cardinal[normalized], D(0))
        if normalized > 180:
            normalized -= 360
        x = normalized * PI / 180
        sine = sine_term = x
        cosine = cosine_term = D(1)
        for k in range(1, 100):
            sine_term *= -x*x / D((2*k)*(2*k+1))
            cosine_term *= -x*x / D((2*k-1)*(2*k))
            sine += sine_term
            cosine += cosine_term
            if max(abs(sine_term), abs(cosine_term)) < D("1e-55"):
                return +sine, +cosine, D("1e-50")
    raise GeometryError("rotation_precision_unresolved")


@dataclass(frozen=True)
class Transform:
    a: Decimal = D(1)
    b: Decimal = D(0)
    c: Decimal = D(0)
    d: Decimal = D(1)
    tx: Decimal = D(0)
    ty: Decimal = D(0)
    error: Decimal = D(0)

    def __post_init__(self):
        for key in ("a", "b", "c", "d", "tx", "ty", "error"):
            # Derived coefficients may have finer precision than input facts,
            # but unbounded Decimal exponents can still exhaust arithmetic.
            object.__setattr__(self, key, _internal_number(getattr(self, key), "transform_invalid"))
        with localcontext() as ctx:
            ctx.prec = 90
            determinant = self.a*self.d-self.b*self.c
        if determinant == 0 or self.error < 0:
            raise GeometryError("transform_singular")

    @classmethod
    def pose(cls, x: Decimal, y: Decimal, degrees: Decimal, mirror_x: bool = False):
        sine, cosine, error = sin_cos(degrees)
        mirror = D(-1) if mirror_x else D(1)
        with localcontext() as ctx:
            ctx.prec = 60
            return cls(cosine*mirror, sine*mirror, -sine, cosine, number(x), number(y), error)

    def inverse(self):
        with localcontext() as ctx:
            ctx.prec = 60
            det = self.a*self.d-self.b*self.c
            # Ill-conditioned transforms require a separate interval solver.
            if abs(det) < D("1e-20"):
                raise GeometryError("inverse_precision_unresolved")
            a, b, c, d = self.d/det, -self.b/det, -self.c/det, self.a/det
            norm = max(abs(self.a)+abs(self.c), abs(self.b)+abs(self.d))
            # Matrix inverse perturbation bound. Reject intervals which can
            # include a singular transform instead of assuming invertibility.
            inverse_norm = max(abs(a)+abs(c), abs(b)+abs(d))
            perturbation = 2*self.error*inverse_norm
            if perturbation >= D("0.5"):
                raise GeometryError("inverse_precision_unresolved")
            error = (4*self.error*(1+norm)*inverse_norm**2
                     * (1+abs(self.tx)+abs(self.ty)) + D("1e-45")) if self.error else D(0)
            return Transform(a, b, c, d, -a*self.tx-c*self.ty, -b*self.tx-d*self.ty, error)

    def apply(self, point: Point, target_frame: str, target_unit: str) -> Point:
        with localcontext() as ctx:
            ctx.prec = 60
            x, y = convert(point.x, point.unit, target_unit), convert(point.y, point.unit, target_unit)
            inherited = convert(point.error, point.unit, target_unit)
            err = (max(abs(self.a)+abs(self.c), abs(self.b)+abs(self.d))*inherited
                   + self.error*(abs(x)+abs(y)+1))
            # Public coordinates are bounded to 30 fractional digits; rounding
            # is explicit and contributes to the output uncertainty.
            rx, ry = self.a*x+self.c*y+self.tx, self.b*x+self.d*y+self.ty
            q = D("1e-30")
            ctx.rounding = ROUND_HALF_EVEN
            ox, oy = rx.quantize(q), ry.quantize(q)
            return Point(ox, oy, target_frame, point.board_id, target_unit,
                         max(err+abs(rx-ox), err+abs(ry-oy)))


def rotated_rectangle(center: Point, width: Decimal, height: Decimal, degrees: Decimal,
                      mirror_x: bool = False) -> Polygon:
    """Footprint-local rectangle transformed with an explicit pose convention."""
    width, height = number(width), number(height)
    if width <= 0 or height <= 0:
        raise GeometryError("shape_degenerate")
    transform = Transform.pose(center.x, center.y, degrees, mirror_x)
    with localcontext() as ctx:
        ctx.prec = 60
        vertices = tuple(transform.apply(Point(x, y, center.frame_id, center.board_id, center.unit, center.error),
                                         center.frame_id, center.unit)
                         for x, y in ((-width/2,-height/2),(width/2,-height/2),
                                      (width/2,height/2),(-width/2,height/2)))
        return Polygon(vertices)


@dataclass(frozen=True)
class Frame:
    frame_id: str
    board_id: str
    unit: str
    parent_id: str | None = None
    to_parent: Transform | None = None


class FrameGraph:
    def __init__(self, frames: tuple[Frame, ...]):
        self.frames = {f.frame_id: f for f in frames}
        if len(self.frames) != len(frames):
            raise GeometryError("duplicate_frame")
        for frame in frames:
            if not frame.frame_id or not frame.board_id or frame.unit not in UNITS:
                raise GeometryError("frame_invalid")
            if (frame.parent_id is None) != (frame.to_parent is None):
                raise GeometryError("frame_transform_missing")
            visited = set()
            current = frame
            while current.parent_id is not None:
                if current.frame_id in visited:
                    raise GeometryError("frame_cycle")
                visited.add(current.frame_id)
                parent = self.frames.get(current.parent_id)
                if parent is None:
                    raise GeometryError("frame_parent_missing")
                if parent.board_id != current.board_id:
                    raise GeometryError("cross_board_operation")
                current = parent

    def transform_point(self, point: Point, target_frame: str) -> Point:
        source, target = self.frames.get(point.frame_id), self.frames.get(target_frame)
        if source is None or target is None:
            raise GeometryError("frame_missing")
        if source.board_id != point.board_id or target.board_id != point.board_id:
            raise GeometryError("cross_board_operation")
        if source.unit != point.unit:
            raise GeometryError("unit_conversion_required")
        source_chain = []
        current = source
        while True:
            source_chain.append(current.frame_id)
            if current.parent_id is None:
                break
            current = self.frames[current.parent_id]
        target_chain = []
        current = target
        while current.frame_id not in source_chain:
            target_chain.append(current)
            if current.parent_id is None:
                raise GeometryError("frames_disconnected")
            current = self.frames[current.parent_id]
        common = current.frame_id
        result = point
        while result.frame_id != common:
            child = self.frames[result.frame_id]
            parent = self.frames[child.parent_id]
            result = child.to_parent.apply(result, parent.frame_id, parent.unit)
        for child in reversed(target_chain):
            # Offset is in parent units. Invert there, then convert to child.
            parent = self.frames[child.parent_id]
            result = child.to_parent.inverse().apply(result, child.frame_id, parent.unit)
            with localcontext() as ctx:
                ctx.prec = 60
                ctx.rounding = ROUND_HALF_EVEN
                x, y = convert(result.x, parent.unit, child.unit), convert(result.y, parent.unit, child.unit)
                q = D("1e-30")
                rounded_x, rounded_y = x.quantize(q), y.quantize(q)
                error = convert(result.error,parent.unit,child.unit) + max(abs(x-rounded_x),abs(y-rounded_y))
                result = Point(rounded_x, rounded_y, child.frame_id, child.board_id, child.unit,error)
        return result


def _edges(ring):
    return tuple(Segment(a, b) for a, b in zip(ring, ring[1:] + ring[:1]))


def _cross(a: Point, b: Point, c: Point):
    # Decimal arithmetic is context-rounded. Fraction(Decimal) preserves the
    # exact finite decimal inputs, including near-collinear determinants whose
    # significant digits can be lost by a fixed Decimal precision.
    ax, ay = Fraction(a.x), Fraction(a.y)
    bx, by = Fraction(b.x), Fraction(b.y)
    cx, cy = Fraction(c.x), Fraction(c.y)
    return (bx-ax)*(cy-ay)-(by-ay)*(cx-ax)


def _on_segment(point, segment):
    return (_cross(segment.start, segment.end, point) == 0
            and min(segment.start.x, segment.end.x) <= point.x <= max(segment.start.x, segment.end.x)
            and min(segment.start.y, segment.end.y) <= point.y <= max(segment.start.y, segment.end.y))


def _segments_intersect(a, b):
    signs = (_cross(a.start, a.end, b.start), _cross(a.start, a.end, b.end),
             _cross(b.start, b.end, a.start), _cross(b.start, b.end, a.end))
    if signs[0]*signs[1] < 0 and signs[2]*signs[3] < 0:
        return True
    return any(_on_segment(point, segment) for point, segment in (
        (a.start, b), (a.end, b), (b.start, a), (b.end, a)))


def _inside_ring(point, ring):
    inside = False
    px, py = Fraction(point.x), Fraction(point.y)
    for edge in _edges(ring):
        a, b = edge.start, edge.end
        if _on_segment(point, edge):
            return True
        if (a.y > point.y) != (b.y > point.y):
            ax, ay = Fraction(a.x), Fraction(a.y)
            bx, by = Fraction(b.x), Fraction(b.y)
            crossing = ax+(py-ay)*(bx-ax)/(by-ay)
            if crossing > px:
                inside = not inside
    return inside


def _point_segment_distance(point, segment):
    dx, dy = segment.end.x-segment.start.x, segment.end.y-segment.start.y
    if dx == dy == 0:
        return ((point.x-segment.start.x)**2+(point.y-segment.start.y)**2).sqrt()
    t = max(D(0), min(D(1), ((point.x-segment.start.x)*dx+(point.y-segment.start.y)*dy)/(dx*dx+dy*dy)))
    return ((point.x-segment.start.x-t*dx)**2+(point.y-segment.start.y-t*dy)**2).sqrt()


def _segment_distance(a: Segment, b: Segment) -> Decimal:
    """Exact topology first, then the minimum endpoint-to-segment distance."""
    if _segments_intersect(a, b):
        return D(0)
    return min(_point_segment_distance(a.start, b), _point_segment_distance(a.end, b),
               _point_segment_distance(b.start, a), _point_segment_distance(b.end, a))


def _ring_relation(a: Polygon, b: Polygon, band: Decimal) -> Relation:
    a_edges = tuple(edge for ring in (a.outer, *a.holes) for edge in _edges(ring))
    b_edges = tuple(edge for ring in (b.outer, *b.holes) for edge in _edges(ring))
    if any(_segments_intersect(x, y) for x in a_edges for y in b_edges):
        if band:
            return Relation("unknown", "tolerance_unresolved")
        return Relation("intersects")
    # A bounding-box overlap only identifies candidates. Near boundaries must
    # remain unknown inside the comparison band; containment/disjoint claims
    # require actual clearance from both polygon boundaries.
    if band and min(_segment_distance(x, y) for x in a_edges for y in b_edges) <= band:
        return Relation("unknown", "tolerance_unresolved")
    def in_filled_region(point: Point, polygon: Polygon) -> bool:
        return (_inside_ring(point, polygon.outer)
                and not any(_inside_ring(point, hole) for hole in polygon.holes))

    def fill_contains(container: Polygon, candidate: Polygon) -> bool:
        # With disjoint boundaries, one outer-boundary sample establishes the
        # candidate's shell side. A container hole wholly covered by candidate
        # fill is the remaining way the apparent containment can be false.
        if not in_filled_region(candidate.outer[0], container):
            return False
        for hole in container.holes:
            sample = hole[0]
            if _inside_ring(sample, candidate.outer) and not any(
                _inside_ring(sample, candidate_hole) for candidate_hole in candidate.holes
            ):
                return False
        return True

    a_in_b = fill_contains(b, a)
    b_in_a = fill_contains(a, b)
    if a_in_b or b_in_a:
        return Relation("contains")
    if in_filled_region(a.outer[0], b) or in_filled_region(b.outer[0], a):
        return Relation("intersects")
    return Relation("disjoint")


def _circle_polygon(circle: Circle, polygon: Polygon, band: Decimal) -> Relation:
    rings = (polygon.outer, *polygon.holes)
    distances = tuple(_point_segment_distance(circle.center, edge)
                      for ring in rings for edge in _edges(ring))
    nearest = min(distances)
    radial = nearest-circle.radius
    inside_outer = _inside_ring(circle.center, polygon.outer)
    inside_hole = any(_inside_ring(circle.center, hole) for hole in polygon.holes)
    inside_filled = inside_outer and not inside_hole
    # The closed disk is convex, so checking every outer-ring vertex proves
    # the entire polygon shell is inside it. Strict containment mirrors the
    # existing circle/circle predicate; boundary uncertainty stays explicit.
    farthest_squared = max(
        (point.x-circle.center.x)**2 + (point.y-circle.center.y)**2
        for point in polygon.outer
    )
    with localcontext() as ctx:
        ctx.prec = 192
        farthest = farthest_squared.sqrt()
    enclosing_gap = circle.radius-farthest
    if enclosing_gap > band:
        return Relation("contains")
    if abs(enclosing_gap) <= band:
        return Relation("unknown", "tolerance_unresolved") if band else Relation("touching")
    if abs(radial) <= band:
        return Relation("unknown", "tolerance_unresolved") if band else Relation("touching")
    if inside_filled and radial > 0:
        return Relation("contains")
    if inside_hole and radial > 0:
        return Relation("disjoint")
    if not inside_outer and radial > 0:
        return Relation("disjoint")
    return Relation("intersects")


def _capsule_polygon(capsule: Capsule, polygon: Polygon, band: Decimal) -> Relation:
    """Compare a swept track capsule with a filled polygon, including holes."""
    centerline = capsule.centerline
    edges = tuple(edge for ring in (polygon.outer, *polygon.holes) for edge in _edges(ring))

    # The capsule is convex, so containing the outer ring's vertices proves it
    # contains the complete polygon shell, even when its centerline crosses it.
    farthest = max(_point_segment_distance(point, centerline) for point in polygon.outer)
    polygon_clearance = capsule.radius-farthest
    if polygon_clearance > band:
        return Relation("contains")
    if abs(polygon_clearance) <= band:
        return Relation("unknown", "tolerance_unresolved") if band else Relation("touching")

    if any(_segments_intersect(centerline, edge) for edge in edges):
        return Relation("unknown", "tolerance_unresolved") if band else Relation("intersects")

    clearance = min(_segment_distance(centerline, edge) for edge in edges)-capsule.radius
    if abs(clearance) <= band:
        return Relation("unknown", "tolerance_unresolved") if band else Relation("touching")

    midpoint = p_midpoint(centerline)
    centerline_in_fill = (_inside_ring(midpoint, polygon.outer)
                          and not any(_inside_ring(midpoint, hole) for hole in polygon.holes))
    if clearance > band:
        return Relation("contains" if centerline_in_fill else "disjoint")

    return Relation("intersects")


def _points(shape):
    if isinstance(shape, Point):
        return (shape,)
    if isinstance(shape, Segment):
        return (shape.start, shape.end)
    if isinstance(shape, Circle) or isinstance(shape, Arc):
        return (shape.center,)
    if isinstance(shape, AABB):
        return (shape.lower, shape.upper)
    if isinstance(shape, Polygon):
        return (*shape.outer, *(p for ring in shape.holes for p in ring))
    if isinstance(shape, Capsule):
        return _points(shape.centerline)
    raise GeometryError("shape_unsupported")


@_fixed_precision
def bounds(shape) -> AABB:
    if isinstance(shape, LayerShape):
        shape = shape.shape
    if isinstance(shape, AABB):
        return shape
    points = _points(shape)
    radius = D(0)
    if isinstance(shape, (Circle, Capsule)):
        radius = shape.radius
    if isinstance(shape, Arc):
        # Conservative complete-circle bounds, explicitly broad-phase only.
        radius = shape.radius+shape.width/2
    first = points[0]
    args = (first.frame_id, first.board_id, first.unit, max(p.error for p in points))
    return AABB(Point(min(p.x for p in points)-radius, min(p.y for p in points)-radius, *args),
                Point(max(p.x for p in points)+radius, max(p.y for p in points)+radius, *args))


def _gap_relation(gap, band):
    if gap == 0 and band == 0:
        return Relation("touching")
    if abs(gap) <= band:
        return Relation("unknown", "tolerance_unresolved")
    return Relation("disjoint" if gap > 0 else "intersects")


@_fixed_precision
def point_in_polygon(point: Point, polygon: Polygon, profile: PrecisionProfile) -> Relation:
    compatible(point, *polygon.outer)
    with localcontext() as ctx:
        ctx.prec = 192
        band = profile.tolerance+2*profile.uncertainty+point.error+max(p.error for p in _points(polygon))
        distance = min(_point_segment_distance(point, edge) for ring in (polygon.outer, *polygon.holes) for edge in _edges(ring))
        if distance == 0 and band == 0:
            return Relation("touching")
        if distance <= band:
            return Relation("unknown", "tolerance_unresolved")
        inside = _inside_ring(point, polygon.outer) and not any(_inside_ring(point, h) for h in polygon.holes)
        return Relation("contains" if inside else "disjoint")


@_fixed_precision
def geometry_relation(a, b, profile: PrecisionProfile) -> Relation:
    if isinstance(a, LayerShape) or isinstance(b, LayerShape):
        if not isinstance(a, LayerShape) or not isinstance(b, LayerShape):
            raise GeometryError("layers_required")
        compatible(*_points(a.shape), *_points(b.shape))
        if a.layers.isdisjoint(b.layers):
            return Relation("disjoint", "different_physical_layers")
        return geometry_relation(a.shape, b.shape, profile)
    compatible(*_points(a), *_points(b))
    with localcontext() as ctx:
        ctx.prec = 192
        band = profile.tolerance+2*profile.uncertainty+max(p.error for p in _points(a))+max(p.error for p in _points(b))
        aa, bb = bounds(a), bounds(b)
        gap = max(bb.lower.x-aa.upper.x, aa.lower.x-bb.upper.x,
                  bb.lower.y-aa.upper.y, aa.lower.y-bb.upper.y)
        if gap > band:
            return Relation("disjoint")
        if isinstance(a, Point) and isinstance(b, Polygon):
            return point_in_polygon(a, b, profile)
        if isinstance(b, Point) and isinstance(a, Polygon):
            return point_in_polygon(b, a, profile)
        if isinstance(a, Polygon) and isinstance(b, Polygon):
            return _ring_relation(a, b, band)
        if isinstance(a, Segment) and isinstance(b, Polygon):
            edges = tuple(edge for ring in (b.outer, *b.holes) for edge in _edges(ring))
            if any(_segments_intersect(a, edge) for edge in edges):
                return Relation("unknown", "tolerance_unresolved") if band else Relation("intersects")
            if band and min(_segment_distance(a, edge) for edge in edges) <= band:
                return Relation("unknown", "tolerance_unresolved")
            middle = p_midpoint(a)
            contained = _inside_ring(middle, b.outer) and not any(_inside_ring(middle, h) for h in b.holes)
            if contained:
                return Relation("contains")
            return Relation("disjoint")
        if isinstance(b, Segment) and isinstance(a, Polygon):
            return geometry_relation(b, a, profile)
        if isinstance(a, Circle) and isinstance(b, Polygon):
            return _circle_polygon(a, b, band)
        if isinstance(b, Circle) and isinstance(a, Polygon):
            return _circle_polygon(b, a, band)
        if isinstance(a, Capsule) and isinstance(b, Polygon):
            return _capsule_polygon(a, b, band)
        if isinstance(b, Capsule) and isinstance(a, Polygon):
            return _capsule_polygon(b, a, band)
        if isinstance(a, Circle) and isinstance(b, Circle):
            distance = ((a.center.x-b.center.x)**2+(a.center.y-b.center.y)**2).sqrt()
            # Check both circle boundaries.  The external gap handles
            # disjoint/externally tangent circles; the internal gap handles
            # strict containment and internal tangency.  Treating every
            # negative external gap as an intersection loses the internal
            # tangent boundary (d + r_small == r_large).
            external = _gap_relation(distance-a.radius-b.radius, band)
            if external.relation != "intersects":
                return external
            inner_gap = distance + min(a.radius, b.radius) - max(a.radius, b.radius)
            if band:
                if abs(inner_gap) <= band:
                    return Relation("unknown", "tolerance_unresolved")
                return Relation("contains") if inner_gap < -band else Relation("intersects")
            if inner_gap < 0:
                return Relation("contains")
            if inner_gap == 0:
                # Coincident equal circles overlap over their full area; a
                # nonzero center distance is required for internal tangency.
                if distance == 0 and a.radius == b.radius:
                    return Relation("intersects")
                return Relation("touching")
            return Relation("intersects")
        if isinstance(a, Segment) and isinstance(b, Segment):
            if _segments_intersect(a, b):
                if band:
                    return Relation("unknown", "tolerance_unresolved")
                proper = (_cross(a.start,a.end,b.start)*_cross(a.start,a.end,b.end) < 0
                          and _cross(b.start,b.end,a.start)*_cross(b.start,b.end,a.end) < 0)
                return Relation("intersects" if proper else "touching")
            distance = min(_point_segment_distance(p, edge) for p, edge in (
                (a.start,b),(a.end,b),(b.start,a),(b.end,a)))
            return _gap_relation(distance, band)
        if isinstance(a, Segment) and isinstance(b, Capsule):
            distance = _segment_distance(a, b.centerline)
            return _gap_relation(distance-b.radius, band)
        if isinstance(b, Segment) and isinstance(a, Capsule):
            return geometry_relation(b, a, profile)
        if isinstance(a, Capsule) and isinstance(b, Capsule):
            distance = _segment_distance(a.centerline, b.centerline)
            return _gap_relation(distance-a.radius-b.radius, band)
        if isinstance(a, AABB) and isinstance(b, AABB):
            return _gap_relation(gap, band)
        if isinstance(a, Capsule) and isinstance(b, Circle):
            return _gap_relation(_point_segment_distance(b.center,a.centerline)-a.radius-b.radius, band)
        if isinstance(b, Capsule) and isinstance(a, Circle):
            return geometry_relation(b, a, profile)
        if isinstance(a, Point) and isinstance(b, Circle):
            distance = ((a.x-b.center.x)**2+(a.y-b.center.y)**2).sqrt()-b.radius
            result = _gap_relation(distance, band)
            return Relation("contains") if result.relation == "intersects" else result
        if isinstance(b, Point) and isinstance(a, Circle):
            return geometry_relation(b, a, profile)
        if isinstance(a, Segment) and isinstance(b, Circle):
            gap = _point_segment_distance(b.center, a)-b.radius
            return _gap_relation(gap, band)
        if isinstance(b, Segment) and isinstance(a, Circle):
            return geometry_relation(b, a, profile)
        return Relation("unknown", "narrow_phase_unsupported")


def p_midpoint(segment: Segment) -> Point:
    with localcontext() as ctx:
        ctx.prec = 192
        return Point((segment.start.x+segment.end.x)/2, (segment.start.y+segment.end.y)/2,
                     segment.start.frame_id, segment.start.board_id, segment.start.unit,
                     max(segment.start.error,segment.end.error))


def evaluate_geometry(payload: dict) -> dict:
    """Bounded JSON entry point for the kernel's pure computation handler.

    Decimal strings are mandatory. This API never reads files or EDA state.
    """
    if not isinstance(payload, dict):
        raise GeometryError("geometry_request_invalid")
    operation = payload.get("operation")
    if not isinstance(operation, str):
        raise GeometryError("geometry_operation_unsupported")
    request_fields = {
        "relation": {"operation", "context", "precision", "a", "b"},
        "area": {"operation", "context", "polygon"},
        "point_distance": {"operation", "context", "precision", "points"},
    }.get(operation)
    if request_fields is None:
        raise GeometryError("geometry_operation_unsupported")
    if set(payload) != request_fields:
        raise GeometryError("geometry_request_invalid")
    context = payload["context"]
    if not isinstance(context, dict) or set(context) != {"board_id", "frame_id", "unit"}:
        raise GeometryError("geometry_context_invalid")
    if any(not isinstance(v, str) or not 0 < len(v) <= 128 for v in context.values()):
        raise GeometryError("geometry_context_invalid")

    def point(value):
        if not isinstance(value, list) or len(value) != 2:
            raise GeometryError("point_invalid")
        return Point(number(value[0]),number(value[1]),context["frame_id"],context["board_id"],context["unit"])

    if operation == "area":
        value = payload["polygon"]
        if not isinstance(value, dict) or set(value) != {"kind", "outer", "holes"} or value.get("kind") != "polygon":
            raise GeometryError("polygon_kind_required")
        if not isinstance(value["outer"], list) or not isinstance(value["holes"], list) or len(value["holes"]) > 32:
            raise GeometryError("polygon_size_invalid")
        if len(value["outer"]) > 1024 or any(not isinstance(hole, list) or len(hole) > 1024 for hole in value["holes"]):
            raise GeometryError("polygon_size_invalid")
        polygon = Polygon(tuple(map(point, value["outer"])),
                          tuple(tuple(map(point, hole)) for hole in value["holes"]))
        area = polygon_area(polygon)
        return {"area": format(area, "f"), "area_unit": f"{context['unit']}^2",
                "algorithm": ALGORITHM, "scope": "geometry_only_not_drc"}

    precision = payload["precision"]
    if not isinstance(precision, dict) or set(precision) != {"quantum", "tolerance", "uncertainty"}:
        raise GeometryError("precision_profile_invalid")
    profile = PrecisionProfile(*(number(precision[k]) for k in ("quantum", "tolerance", "uncertainty")))

    if operation == "point_distance":
        points = payload["points"]
        if not isinstance(points, list) or len(points) != 2:
            raise GeometryError("two_points_required")
        if profile.uncertainty != 0:
            raise GeometryError("coordinate_uncertainty_unresolved")
        start, end = (point(value) for value in points)
        with localcontext() as ctx:
            ctx.prec = 192
            ctx.rounding = ROUND_HALF_EVEN
            dx = end.x - start.x
            dy = end.y - start.y
            distance = (dx * dx + dy * dy).sqrt()
        return {
            "distance": format(distance, "f"),
            "distance_unit": context["unit"],
            "algorithm": ALGORITHM,
            "precision_significant_digits": 192,
            "scope": "geometry_measurement_not_drc_or_clearance",
        }

    def shape(value, *, allow_layer_shape=True):
        if not isinstance(value, dict):
            raise GeometryError("shape_invalid")
        kind = value.get("kind")
        keys = {
            "point":{"kind","point"}, "circle":{"kind","center","radius"},
            "segment":{"kind","start","end"}, "aabb":{"kind","lower","upper"},
            "polygon":{"kind","outer","holes"},
            "capsule":{"kind","start","end","radius"},
            "arc":{"kind","center","radius","start_degrees","sweep_degrees","width"},
            "layer_shape":{"kind","shape","layers"},
        }
        if kind not in keys or set(value) != keys[kind] or (kind == "layer_shape" and not allow_layer_shape):
            raise GeometryError("shape_invalid")
        if kind == "point":
            return point(value["point"])
        if kind == "circle":
            return Circle(point(value["center"]),number(value["radius"]))
        if kind == "segment":
            return Segment(point(value["start"]),point(value["end"]))
        if kind == "capsule":
            return Capsule(Segment(point(value["start"]),point(value["end"])),number(value["radius"]))
        if kind == "arc":
            return Arc(point(value["center"]),number(value["radius"]),number(value["start_degrees"]),
                       number(value["sweep_degrees"]),number(value["width"]))
        if kind == "layer_shape":
            layers = value["layers"]
            if (not isinstance(layers,list) or not layers or len(layers) > 32 or
                    any(not isinstance(layer,str) or not layer for layer in layers) or
                    len(layers) != len(set(layers))):
                raise GeometryError("layers_required")
            return LayerShape(shape(value["shape"],allow_layer_shape=False),frozenset(layers))
        if kind == "aabb":
            return AABB(point(value["lower"]),point(value["upper"]))
        if not isinstance(value["outer"],list) or not isinstance(value["holes"],list) or len(value["holes"]) > 32:
            raise GeometryError("polygon_size_invalid")
        if len(value["outer"]) > 1024 or any(not isinstance(h,list) or len(h) > 1024 for h in value["holes"]):
            raise GeometryError("polygon_size_invalid")
        return Polygon(tuple(map(point,value["outer"])),tuple(tuple(map(point,h)) for h in value["holes"]))

    with localcontext() as ctx:
        ctx.prec = 192
        result = geometry_relation(shape(payload["a"]),shape(payload["b"]),profile)
    return {"relation":result.relation,"reason":result.reason,"algorithm":result.algorithm,
            "scope":"geometry_only_not_drc", "input_quantum":str(profile.quantum)}
