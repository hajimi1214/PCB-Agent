"""Deterministic, EDA-independent PCB component placement candidates.

This first engine slice uses explicit rectangular component envelopes, a caller
selected board frame and a deterministic coarse-to-fine legalizer. It produces
candidate coordinates only: it does not edit an EDA document or certify DRC.
"""
from __future__ import annotations

from dataclasses import dataclass
from decimal import Decimal, InvalidOperation, ROUND_HALF_EVEN, localcontext
from fractions import Fraction
import hashlib
import json
from typing import Any, Iterable

from pcb_agent.core.geometry import UNITS


ALGORITHM = "pcb-agent-placement/1"
_MAX_COMPONENTS = 500
_MAX_GRID_CELLS = 50_000
_MAX_OUTER_VERTICES = 1024
_MAX_HOLE_RINGS = 32
_MAX_HOLE_VERTICES = 2048
_D = Decimal


class PlacementError(ValueError):
    """Stable, input-independent placement error code."""

    def __init__(self, code: str):
        self.code = code
        super().__init__(code)


def _decimal(value: Any, code: str = "placement_number_invalid") -> Decimal:
    if isinstance(value, bool) or not isinstance(value, (str, int, Decimal)):
        raise PlacementError(code)
    if isinstance(value, str) and len(value) > 128:
        raise PlacementError(code)
    try:
        result = value if isinstance(value, Decimal) else _D(str(value))
    except (InvalidOperation, ValueError):
        raise PlacementError(code) from None
    parts = result.as_tuple()
    if (not result.is_finite() or abs(result) > _D("1e9") or
            not -180 <= parts.exponent <= 12 or len(parts.digits) > 90):
        raise PlacementError(code)
    return result


def _text(value: Any, code: str = "placement_identity_invalid") -> str:
    if not isinstance(value, str) or not value or len(value) > 128:
        raise PlacementError(code)
    return value


_Point = tuple[Fraction, Fraction]
_Ring = tuple[_Point, ...]


@dataclass(frozen=True)
class _Outline:
    outer: _Ring
    holes: tuple[_Ring, ...]


def _cross(a: _Point, b: _Point, c: _Point) -> Fraction:
    return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])


def _on_segment(point: _Point, start: _Point, end: _Point) -> bool:
    return (_cross(start, end, point) == 0 and
            min(start[0], end[0]) <= point[0] <= max(start[0], end[0]) and
            min(start[1], end[1]) <= point[1] <= max(start[1], end[1]))


def _segments_intersect(a: _Point, b: _Point, c: _Point, d: _Point) -> bool:
    ab_c, ab_d = _cross(a, b, c), _cross(a, b, d)
    cd_a, cd_b = _cross(c, d, a), _cross(c, d, b)
    if ab_c * ab_d < 0 and cd_a * cd_b < 0:
        return True
    return ((ab_c == 0 and _on_segment(c, a, b)) or
            (ab_d == 0 and _on_segment(d, a, b)) or
            (cd_a == 0 and _on_segment(a, c, d)) or
            (cd_b == 0 and _on_segment(b, c, d)))


def _ring_edges(ring: _Ring):
    return zip(ring, ring[1:] + ring[:1])


def _point_in_ring(point: _Point, ring: _Ring) -> int:
    inside = False
    for start, end in _ring_edges(ring):
        if _on_segment(point, start, end):
            return 0
        if (start[1] > point[1]) != (end[1] > point[1]):
            crossing_x = start[0] + (point[1] - start[1]) * (end[0] - start[0]) / (end[1] - start[1])
            if crossing_x > point[0]:
                inside = not inside
    return 1 if inside else -1


def _ring_is_simple(ring: _Ring) -> bool:
    if len(ring) < 3 or len(set(ring)) != len(ring):
        return False
    if sum(start[0] * end[1] - end[0] * start[1] for start, end in _ring_edges(ring)) == 0:
        return False
    for index, current in enumerate(ring):
        previous, following = ring[index - 1], ring[(index + 1) % len(ring)]
        if (_cross(previous, current, following) == 0 and
                (previous[0] - current[0]) * (following[0] - current[0]) +
                (previous[1] - current[1]) * (following[1] - current[1]) > 0):
            return False
    edges = tuple(_ring_edges(ring))
    for first, (a, b) in enumerate(edges):
        for second in range(first + 1, len(edges)):
            if second == first + 1 or (first == 0 and second == len(edges) - 1):
                continue
            c, d = edges[second]
            if _segments_intersect(a, b, c, d):
                return False
    return True


def _parse_outline(board_value: dict, board: _Board) -> _Outline | None:
    if "outline" not in board_value:
        return None
    raw = board_value["outline"]
    if not isinstance(raw, dict):
        raise PlacementError("placement_outline_invalid")
    if raw.get("frame_id") != board.frame_id:
        raise PlacementError("placement_outline_frame_mismatch")
    if raw.get("unit") != board.unit:
        raise PlacementError("placement_outline_unit_mismatch")

    def parse_ring(value: Any, maximum: int) -> _Ring:
        if not isinstance(value, (list, tuple)) or not 3 <= len(value) <= maximum + 1:
            raise PlacementError("placement_outline_invalid")
        points = []
        for point in value:
            if not isinstance(point, (list, tuple)) or len(point) != 2:
                raise PlacementError("placement_outline_invalid")
            x = _decimal(point[0], "placement_outline_invalid")
            y = _decimal(point[1], "placement_outline_invalid")
            points.append((Fraction(x), Fraction(y)))
        if len(points) > 3 and points[0] == points[-1]:
            points.pop()
        ring = tuple(points)
        if len(ring) > maximum or not _ring_is_simple(ring):
            raise PlacementError("placement_outline_invalid")
        return ring

    outer = parse_ring(raw.get("outer"), _MAX_OUTER_VERTICES)
    raw_holes = raw.get("holes")
    if not isinstance(raw_holes, (list, tuple)) or len(raw_holes) > _MAX_HOLE_RINGS:
        raise PlacementError("placement_outline_invalid")
    holes = tuple(parse_ring(ring, _MAX_HOLE_VERTICES) for ring in raw_holes)
    if sum(map(len, holes)) > _MAX_HOLE_VERTICES:
        raise PlacementError("placement_outline_invalid")

    for index, hole in enumerate(holes):
        if _point_in_ring(hole[0], outer) != 1 or any(
                _segments_intersect(a, b, c, d)
                for a, b in _ring_edges(hole) for c, d in _ring_edges(outer)):
            raise PlacementError("placement_outline_invalid")
        for previous in holes[:index]:
            if (_point_in_ring(hole[0], previous) != -1 or
                    _point_in_ring(previous[0], hole) != -1 or any(
                        _segments_intersect(a, b, c, d)
                        for a, b in _ring_edges(hole) for c, d in _ring_edges(previous))):
                raise PlacementError("placement_outline_invalid")

    bounds = (Fraction(board.x), Fraction(board.y),
              Fraction(board.x) + Fraction(board.width), Fraction(board.y) + Fraction(board.height))
    outline_bounds = (min(point[0] for point in outer), min(point[1] for point in outer),
                      max(point[0] for point in outer), max(point[1] for point in outer))
    if bounds != outline_bounds:
        raise PlacementError("placement_outline_bounds_mismatch")
    return _Outline(outer, holes)


@dataclass(frozen=True)
class _Board:
    board_id: str
    frame_id: str
    unit: str
    x: Decimal
    y: Decimal
    width: Decimal
    height: Decimal
    pitch: Decimal
    clearance: Decimal
    edge_clearance: Decimal
    keepouts: tuple[tuple[Fraction, Fraction, Fraction, Fraction], ...]
    outline: _Outline | None


@dataclass(frozen=True)
class _Component:
    reference: str
    width: Decimal
    height: Decimal
    current_x: Decimal | None
    current_y: Decimal | None
    current_rotation: int | None
    locked: bool
    rotations: tuple[int, ...]
    functional_group: str | None


@dataclass(frozen=True)
class _Placed:
    x: Decimal
    y: Decimal
    rotation: int


def _rotation(value: Any) -> int:
    result = _decimal(value, "placement_rotation_invalid")
    if result != result.to_integral_value() or int(result) not in (0, 90, 180, 270):
        raise PlacementError("placement_rotation_invalid")
    return int(result)


def _parse_problem(problem: dict) -> tuple[_Board, list[_Component], list[tuple[str, tuple[str, ...], Decimal]], dict]:
    if not isinstance(problem, dict):
        raise PlacementError("placement_problem_invalid")
    board_value = problem.get("board")
    if not isinstance(board_value, dict):
        raise PlacementError("placement_board_required")
    unit = board_value.get("unit")
    if unit not in {"mm", "mil", "inch", "um"}:
        raise PlacementError("placement_unit_unsupported")
    board = _Board(
        board_id=_text(board_value.get("board_id"), "placement_board_id_invalid"),
        frame_id=_text(board_value.get("frame_id"), "placement_frame_id_invalid"),
        unit=unit,
        x=_decimal(board_value.get("x"), "placement_board_bounds_invalid"),
        y=_decimal(board_value.get("y"), "placement_board_bounds_invalid"),
        width=_decimal(board_value.get("width"), "placement_board_bounds_invalid"),
        height=_decimal(board_value.get("height"), "placement_board_bounds_invalid"),
        pitch=_decimal(problem.get("grid_pitch"), "placement_grid_pitch_required"),
        clearance=_decimal(problem.get("clearance", "0"), "placement_clearance_invalid"),
        edge_clearance=_decimal(problem.get("edge_clearance", "0"), "placement_clearance_invalid"),
        keepouts=(),
        outline=None,
    )
    if (board.width <= 0 or board.height <= 0 or board.pitch <= 0 or board.clearance < 0 or
            board.edge_clearance < 0):
        raise PlacementError("placement_board_bounds_invalid")
    nx = int(board.width / board.pitch) + 1
    ny = int(board.height / board.pitch) + 1
    if nx * ny > _MAX_GRID_CELLS:
        raise PlacementError("placement_search_space_too_large")
    raw_keepouts = problem.get("keepouts", [])
    if not isinstance(raw_keepouts, list) or len(raw_keepouts) > 10_000:
        raise PlacementError("placement_keepouts_invalid")
    keepouts = []
    for keepout in raw_keepouts:
        if not isinstance(keepout, dict):
            raise PlacementError("placement_keepout_invalid")
        bounds = keepout.get("bounds_mm")
        if bounds is not None:
            if not isinstance(bounds, dict):
                raise PlacementError("placement_keepout_invalid")
            x0 = _decimal(bounds.get("min_x"), "placement_keepout_invalid")
            y0 = _decimal(bounds.get("min_y"), "placement_keepout_invalid")
            x1 = _decimal(bounds.get("max_x"), "placement_keepout_invalid")
            y1 = _decimal(bounds.get("max_y"), "placement_keepout_invalid")
            if x1 <= x0 or y1 <= y0:
                raise PlacementError("placement_keepout_invalid")
            scale = Fraction(UNITS["mm"]) / Fraction(UNITS[board.unit])
            keepouts.append(tuple(Fraction(value) * scale for value in (x0, y0, x1, y1)))
        else:
            x = _decimal(keepout.get("x"), "placement_keepout_invalid")
            y = _decimal(keepout.get("y"), "placement_keepout_invalid")
            width = _decimal(keepout.get("width"), "placement_keepout_invalid")
            height = _decimal(keepout.get("height"), "placement_keepout_invalid")
            if width <= 0 or height <= 0:
                raise PlacementError("placement_keepout_invalid")
            keepouts.append((Fraction(x), Fraction(y), Fraction(x) + Fraction(width),
                             Fraction(y) + Fraction(height)))
    outline = _parse_outline(board_value, board)
    board = _Board(board.board_id, board.frame_id, board.unit, board.x, board.y,
                   board.width, board.height, board.pitch, board.clearance,
                   board.edge_clearance, tuple(keepouts), outline)

    raw_components = problem.get("components")
    if not isinstance(raw_components, list) or not raw_components or len(raw_components) > _MAX_COMPONENTS:
        raise PlacementError("placement_components_invalid")
    components: list[_Component] = []
    seen: set[str] = set()
    for raw in raw_components:
        if not isinstance(raw, dict):
            raise PlacementError("placement_component_invalid")
        reference = _text(raw.get("reference"), "placement_component_reference_invalid")
        if reference in seen:
            raise PlacementError("placement_component_reference_duplicate")
        seen.add(reference)
        width = _decimal(raw.get("width"), "placement_component_dimensions_required")
        height = _decimal(raw.get("height"), "placement_component_dimensions_required")
        if width <= 0 or height <= 0:
            raise PlacementError("placement_component_dimensions_invalid")
        pose = raw.get("pose")
        if pose is not None and not isinstance(pose, dict):
            raise PlacementError("placement_pose_invalid")
        if raw.get("mirror_x") is True or (pose and pose.get("mirror_x") is True):
            raise PlacementError("placement_mirror_unsupported")
        if pose is not None and ("x" not in pose or "y" not in pose):
            raise PlacementError("placement_pose_invalid")
        current_x = _decimal(pose["x"], "placement_pose_invalid") if pose is not None else None
        current_y = _decimal(pose["y"], "placement_pose_invalid") if pose is not None else None
        current_rotation = _rotation(pose.get("rotation", 0)) if pose is not None else None
        allowed = raw.get("allowed_rotations", [0, 90, 180, 270])
        if not isinstance(allowed, list) or not allowed:
            raise PlacementError("placement_rotations_invalid")
        rotations = tuple(sorted(set(_rotation(value) for value in allowed)))
        if current_rotation is not None and current_rotation not in rotations:
            raise PlacementError("placement_rotation_not_allowed")
        locked = raw.get("locked", False)
        if type(locked) is not bool or (locked and pose is None):
            raise PlacementError("placement_locked_pose_required")
        group = raw.get("functional_group")
        if group is not None:
            group = _text(group, "placement_group_invalid")
        components.append(_Component(reference, width, height, current_x, current_y,
                                     current_rotation, locked, rotations, group))
    components.sort(key=lambda item: item.reference)

    nets = []
    raw_nets = problem.get("nets", [])
    if not isinstance(raw_nets, list):
        raise PlacementError("placement_nets_invalid")
    for index, net in enumerate(raw_nets):
        if not isinstance(net, dict) or not isinstance(net.get("components"), list):
            raise PlacementError("placement_net_invalid")
        members = tuple(sorted(set(_text(ref, "placement_net_member_invalid") for ref in net["components"])))
        if len(members) < 2 or any(ref not in seen for ref in members):
            raise PlacementError("placement_net_members_invalid")
        weight = _decimal(net.get("weight", "1"), "placement_net_weight_invalid")
        if weight <= 0:
            raise PlacementError("placement_net_weight_invalid")
        nets.append((_text(net.get("name", f"net-{index}"), "placement_net_name_invalid"), members, weight))

    raw_groups = problem.get("functional_groups", [])
    if not isinstance(raw_groups, list):
        raise PlacementError("placement_groups_invalid")
    group_edges: list[tuple[str, tuple[str, ...], Decimal]] = []
    for index, group in enumerate(raw_groups):
        if not isinstance(group, dict) or not isinstance(group.get("components"), list):
            raise PlacementError("placement_group_invalid")
        members = tuple(sorted(set(_text(ref, "placement_group_member_invalid") for ref in group["components"])))
        if len(members) < 2 or any(ref not in seen for ref in members):
            raise PlacementError("placement_group_members_invalid")
        weight = _decimal(group.get("weight", "1"), "placement_group_weight_invalid")
        if weight <= 0:
            raise PlacementError("placement_group_weight_invalid")
        group_edges.append((_text(group.get("name", f"group-{index}"), "placement_group_name_invalid"), members, weight))
    for component in components:
        if component.functional_group:
            members = tuple(item.reference for item in components if item.functional_group == component.functional_group)
            if len(members) >= 2 and not any(set(edge[1]) == set(members) for edge in group_edges):
                group_edges.append((component.functional_group, members, _D("1")))

    options = problem.get("objectives", {})
    if not isinstance(options, dict):
        raise PlacementError("placement_objectives_invalid")
    return board, components, nets, {"groups": group_edges, "weights": options}


def _dimensions(component: _Component, rotation: int) -> tuple[Decimal, Decimal]:
    return (component.height, component.width) if rotation in (90, 270) else (component.width, component.height)


def _box(component: _Component, placed: _Placed, clearance: Decimal = Decimal(0)) -> tuple[Decimal, Decimal, Decimal, Decimal]:
    width, height = _dimensions(component, placed.rotation)
    return (placed.x - width / 2 - clearance, placed.y - height / 2 - clearance,
            placed.x + width / 2 + clearance, placed.y + height / 2 + clearance)


def _inside(board: _Board, component: _Component, placed: _Placed) -> bool:
    width, height = _dimensions(component, placed.rotation)
    clearance = Fraction(board.edge_clearance)
    half_width, half_height = Fraction(width) / 2, Fraction(height) / 2
    box = (Fraction(placed.x) - half_width, Fraction(placed.y) - half_height,
           Fraction(placed.x) + half_width, Fraction(placed.y) + half_height)
    if board.outline is not None:
        expanded_box = (box[0] - clearance, box[1] - clearance,
                        box[2] + clearance, box[3] + clearance)
        return _box_inside_outline(expanded_box, board.outline)
    return (box[0] >= Fraction(board.x) + clearance and
            box[1] >= Fraction(board.y) + clearance and
            box[2] <= Fraction(board.x) + Fraction(board.width) - clearance and
            box[3] <= Fraction(board.y) + Fraction(board.height) - clearance)


def _point_in_box(point: _Point, box: tuple[Fraction, Fraction, Fraction, Fraction]) -> bool:
    return box[0] <= point[0] <= box[2] and box[1] <= point[1] <= box[3]


def _segment_enters_box(start: _Point, end: _Point,
                        box: tuple[Fraction, Fraction, Fraction, Fraction]) -> bool:
    def interval(origin: Fraction, delta: Fraction, lower: Fraction, upper: Fraction):
        if delta == 0:
            return (Fraction(-1), Fraction(2)) if lower < origin < upper else None
        first, second = (lower - origin) / delta, (upper - origin) / delta
        return min(first, second), max(first, second)

    x_interval = interval(start[0], end[0] - start[0], box[0], box[2])
    y_interval = interval(start[1], end[1] - start[1], box[1], box[3])
    if x_interval is None or y_interval is None:
        return False
    return max(Fraction(0), x_interval[0], y_interval[0]) < min(
        Fraction(1), x_interval[1], y_interval[1])


def _segment_touches_box(start: _Point, end: _Point,
                         box: tuple[Fraction, Fraction, Fraction, Fraction]) -> bool:
    if _point_in_box(start, box) or _point_in_box(end, box):
        return True
    corners = ((box[0], box[1]), (box[2], box[1]),
               (box[2], box[3]), (box[0], box[3]))
    return any(_segments_intersect(start, end, corners[index], corners[(index + 1) % 4])
               for index in range(4))


def _box_inside_outline(box: tuple[Fraction, Fraction, Fraction, Fraction], outline: _Outline) -> bool:
    corners = ((box[0], box[1]), (box[2], box[1]),
               (box[2], box[3]), (box[0], box[3]))
    center = ((box[0] + box[2]) / 2, (box[1] + box[3]) / 2)
    if (_point_in_ring(center, outline.outer) != 1 or
            any(_point_in_ring(point, outline.outer) < 0 for point in corners)):
        return False
    # Corner containment alone misses a concave boundary that crosses the box interior.
    if any(_segment_enters_box(start, end, box) for start, end in _ring_edges(outline.outer)):
        return False
    for hole in outline.holes:
        if any(_point_in_ring(point, hole) >= 0 for point in corners):
            return False
        if any(_point_in_box(point, box) for point in hole):
            return False
        if any(_segment_touches_box(start, end, box) for start, end in _ring_edges(hole)):
            return False
    return True


def _overlap(a: tuple[Decimal | Fraction, Decimal | Fraction, Decimal | Fraction, Decimal | Fraction],
             b: tuple[Decimal | Fraction, Decimal | Fraction, Decimal | Fraction, Decimal | Fraction]) -> bool:
    return a[0] < b[2] and b[0] < a[2] and a[1] < b[3] and b[1] < a[3]


def _legal(board: _Board, components: dict[str, _Component], placed: dict[str, _Placed]) -> bool:
    refs = sorted(placed)
    for ref in refs:
        if not _inside(board, components[ref], placed[ref]):
            return False
    expanded = {ref: _box(components[ref], placed[ref], board.clearance / 2) for ref in refs}
    if any(_overlap(expanded[ref], keepout) for ref in refs for keepout in board.keepouts):
        return False
    for index, ref in enumerate(refs):
        for other in refs[index + 1:]:
            if _overlap(expanded[ref], expanded[other]):
                return False
    return True


def _rounded_grid(value: Decimal, origin: Decimal, pitch: Decimal) -> Decimal:
    units = ((value - origin) / pitch).to_integral_value(rounding=ROUND_HALF_EVEN)
    return origin + units * pitch


def _candidate_points(board: _Board, component: _Component, rotation: int) -> Iterable[tuple[Decimal, Decimal]]:
    width, height = _dimensions(component, rotation)
    half_w, half_h = width / 2, height / 2
    min_x = board.x + half_w
    max_x = board.x + board.width - half_w
    min_y = board.y + half_h
    max_y = board.y + board.height - half_h
    if min_x > max_x or min_y > max_y:
        return
    x_start = _rounded_grid(min_x, board.x, board.pitch)
    y_start = _rounded_grid(min_y, board.y, board.pitch)
    x = x_start
    while x <= max_x:
        y = y_start
        while y <= max_y:
            yield x, y
            y += board.pitch
        x += board.pitch


def _centroid(members: Iterable[str], placed: dict[str, _Placed]) -> tuple[Decimal, Decimal] | None:
    values = [placed[ref] for ref in members if ref in placed]
    if not values:
        return None
    return sum((item.x for item in values), Decimal(0)) / len(values), sum((item.y for item in values), Decimal(0)) / len(values)


def _score(board: _Board, components: dict[str, _Component], placed: dict[str, _Placed],
           nets: list[tuple[str, tuple[str, ...], Decimal]], groups: list[tuple[str, tuple[str, ...], Decimal]],
           weights: dict) -> tuple[dict[str, Decimal], dict[str, Decimal]]:
    wire = Decimal(0)
    raw_wire = Decimal(0)
    for _name, members, weight in nets:
        points = [placed[ref] for ref in members]
        if len(points) > 1:
            hpwl = ((max(p.x for p in points) - min(p.x for p in points)) +
                    (max(p.y for p in points) - min(p.y for p in points)))
            wire += weight * hpwl
            raw_wire += hpwl
    group_spread = Decimal(0)
    raw_group_spread = Decimal(0)
    for _name, members, weight in groups:
        points = [placed[ref] for ref in members]
        if len(points) > 1:
            cx = sum((p.x for p in points), Decimal(0)) / len(points)
            cy = sum((p.y for p in points), Decimal(0)) / len(points)
            spread = sum((abs(p.x - cx) + abs(p.y - cy) for p in points), Decimal(0))
            group_spread += weight * spread
            raw_group_spread += spread
    movement = Decimal(0)
    for ref, item in components.items():
        if item.current_x is not None and item.current_y is not None:
            movement += abs(placed[ref].x - item.current_x) + abs(placed[ref].y - item.current_y)
    xs = [placed[ref].x for ref in placed]
    ys = [placed[ref].y for ref in placed]
    spread = ((max(xs) - min(xs)) + (max(ys) - min(ys))) if xs else Decimal(0)
    configured = weights
    objectives = {
        "weighted_hpwl": _decimal(configured.get("net_weight", "1")) * wire,
        "functional_group_spread": _decimal(configured.get("group_weight", "1")) * group_spread,
        "movement_from_current": _decimal(configured.get("movement_weight", "0.05")) * movement,
        "placement_spread": _decimal(configured.get("spread_weight", "0.1")) * spread,
    }
    unweighted_metrics = {
        "hpwl": raw_wire,
        "functional_group_spread": raw_group_spread,
        "movement_from_current": movement,
        "placement_spread": spread,
    }
    return objectives, unweighted_metrics


def _total(score: dict[str, Decimal]) -> Decimal:
    return sum(score.values(), Decimal(0))


def _candidate_key(board: _Board, components: dict[str, _Component], placed: dict[str, _Placed],
                   nets, groups, weights) -> tuple[Decimal, tuple]:
    score, _ = _score(board, components, placed, nets, groups, weights)
    signature = tuple((ref, placed[ref].x, placed[ref].y, placed[ref].rotation) for ref in sorted(placed))
    return _total(score), signature


def _initial_layout(board: _Board, components: list[_Component], nets, groups, weights) -> dict[str, _Placed] | None:
    by_ref = {item.reference: item for item in components}
    placed: dict[str, _Placed] = {}
    for item in components:
        if item.locked:
            candidate = _Placed(item.current_x, item.current_y, item.current_rotation)
            if not _inside(board, item, candidate):
                raise PlacementError("placement_locked_component_out_of_bounds")
            placed[item.reference] = candidate
    if not _legal(board, by_ref, placed):
        raise PlacementError("placement_locked_components_overlap")

    net_map = {item.reference: [] for item in components}
    group_map = {item.reference: [] for item in components}
    for _name, members, weight in nets:
        for ref in members:
            net_map[ref].append((members, weight))
    for _name, members, weight in groups:
        for ref in members:
            group_map[ref].append((members, weight))

    movable = [item for item in components if not item.locked]
    movable.sort(key=lambda item: (-len(net_map[item.reference]) - len(group_map[item.reference]),
                                   -(item.width * item.height), item.reference))
    for item in movable:
        best = None
        best_key = None
        for rotation in item.rotations:
            for x, y in _candidate_points(board, item, rotation):
                candidate = _Placed(x, y, rotation)
                trial = {**placed, item.reference: candidate}
                if not _legal(board, by_ref, trial):
                    continue
                affinity = Decimal(0)
                for members, weight in net_map[item.reference]:
                    center = _centroid(members, trial)
                    if center and any(ref in placed for ref in members):
                        affinity += weight * (abs(x - center[0]) + abs(y - center[1]))
                for members, weight in group_map[item.reference]:
                    center = _centroid(members, trial)
                    if center and any(ref in placed for ref in members):
                        affinity += weight * (abs(x - center[0]) + abs(y - center[1]))
                if item.current_x is not None and item.current_y is not None:
                    affinity += _D("0.05") * (abs(x - item.current_x) + abs(y - item.current_y))
                affinity += (abs(x - board.x - board.width / 2) + abs(y - board.y - board.height / 2)) * _D("0.01")
                key = (affinity, rotation, x, y)
                if best_key is None or key < best_key:
                    best_key, best = key, candidate
        if best is None:
            return None
        placed[item.reference] = best
    return placed


def _improve(board: _Board, components: list[_Component], initial: dict[str, _Placed], nets, groups,
             weights: dict, passes: int) -> dict[str, _Placed]:
    by_ref = {item.reference: item for item in components}
    movable = [item for item in components if not item.locked]
    current = dict(initial)
    best = dict(current)
    best_key = _candidate_key(board, by_ref, best, nets, groups, weights)
    # Deterministic coordinate descent. Every accepted state is hard-legal;
    # no weighted objective can trade away containment or non-overlap.
    for _ in range(passes):
        changed = False
        for item in movable:
            before = current[item.reference]
            local_best = before
            local_key = _candidate_key(board, by_ref, current, nets, groups, weights)
            probes = [(before.x + board.pitch, before.y, before.rotation),
                      (before.x - board.pitch, before.y, before.rotation),
                      (before.x, before.y + board.pitch, before.rotation),
                      (before.x, before.y - board.pitch, before.rotation)]
            probes.extend((before.x, before.y, angle) for angle in item.rotations if angle != before.rotation)
            for x, y, rotation in probes:
                candidate = _Placed(x, y, rotation)
                trial = {**current, item.reference: candidate}
                if not _legal(board, by_ref, trial):
                    continue
                key = _candidate_key(board, by_ref, trial, nets, groups, weights)
                if key < local_key:
                    local_key, local_best = key, candidate
            if local_best != before:
                current[item.reference] = local_best
                changed = True
        if not changed:
            break
        candidate_key = _candidate_key(board, by_ref, current, nets, groups, weights)
        if candidate_key < best_key:
            best, best_key = dict(current), candidate_key
    return best


def optimize_placement(problem: dict) -> dict:
    """Generate one deterministic legal placement candidate from explicit facts.

    Input coordinates are component centers in the declared board frame/unit.
    Required input: ``board`` bounds, ``grid_pitch``, component ``width`` and
    ``height``. Optional net membership and functional groups guide closeness;
    existing poses influence movement cost and locked poses remain unchanged.
    Optional ``board.outline`` is an exact board-frame outer ring plus a
    complete hole list; the whole envelope and edge-clearance expansion must
    remain within it. Optional ``keepouts`` are explicit board-frame rectangles with
    lower-left x/y and dimensions; ``bounds_mm`` keepouts are converted to the
    declared board unit. ``clearance`` is applied around components, while
    ``edge_clearance`` is applied to the rectangular or polygonal board boundary.
    """
    with localcontext() as context:
        context.prec = 48
        context.rounding = ROUND_HALF_EVEN
        board, components, nets, extras = _parse_problem(problem)
        weights = extras["weights"]
        passes = problem.get("improvement_passes", 3)
        if type(passes) is not int or not 0 <= passes <= 12:
            raise PlacementError("placement_improvement_passes_invalid")
        initial = _initial_layout(board, components, nets, extras["groups"], weights)
        if initial is None:
            return {
                "algorithm": ALGORITHM, "status": "infeasible", "feasible": False,
                "reason": "no_legal_position", "board_id": board.board_id,
                "frame_id": board.frame_id, "unit": board.unit, "placements": [],
                "eda_written": False, "drc_verified": False,
                "manufacturing_verified": False,
            }
        by_ref = {item.reference: item for item in components}
        result = _improve(board, components, initial, nets, extras["groups"], weights, passes)
        if not _legal(board, by_ref, result):
            raise PlacementError("placement_internal_legality_failure")
        score, unweighted_metrics = _score(board, by_ref, result, nets, extras["groups"], weights)
        placements = []
        for ref in sorted(result):
            item, pose = by_ref[ref], result[ref]
            width, height = _dimensions(item, pose.rotation)
            placements.append({
                "reference": ref,
                "center": {"x": str(pose.x), "y": str(pose.y), "frame_id": board.frame_id, "unit": board.unit},
                "rotation_degrees": pose.rotation,
                "envelope": {"width": str(width), "height": str(height), "unit": board.unit},
                "locked": item.locked,
            })
        canonical = json.dumps(placements, sort_keys=True, separators=(",", ":"))
        return {
            "algorithm": ALGORITHM,
            "status": "candidate",
            "feasible": True,
            "candidate_id": hashlib.sha256(canonical.encode("utf-8")).hexdigest(),
            "board_id": board.board_id,
            "frame_id": board.frame_id,
            "unit": board.unit,
            "placements": placements,
            "objective": {key: str(value) for key, value in score.items()},
            "objective_total": str(_total(score)),
            "unweighted_metrics": {"unit": board.unit,
                                   **{key: str(value) for key, value in unweighted_metrics.items()}},
            "diagnostics": ["输入包络为调用方提供的矩形，不代表真实封装铜/阻焊/机械外形。",
                            "硬约束检查矩形或完整 Polygon 板框边距、显式矩形 keepout 和器件包络间距；不检查焊盘、铜、其他规则区域或制造规则。"],
            "eda_written": False,
            "drc_verified": False,
            "manufacturing_verified": False,
        }
