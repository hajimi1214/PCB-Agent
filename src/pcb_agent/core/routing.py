"""Deterministic grid router for explicit, bounded PCB routing inputs.

This module produces a routing candidate only. It is not a DRC engine and does
not write to an EDA project. All dimensions, layers, endpoints, and obstacles
must be supplied by the caller; the router does not infer missing board facts.
"""
from __future__ import annotations

from dataclasses import dataclass
from copy import deepcopy
from decimal import Decimal, ROUND_CEILING
from fractions import Fraction
from heapq import heappop, heappush
from itertools import count
from typing import Any

from pcb_agent.core.geometry import GeometryError, number


ALGORITHM = "pcb-agent-grid-astar-negotiated/1"
ROUTING_OBJECTIVE_PROFILE_PLANAR_COSTS = {"balanced": 1, "shorter_planar_path": 4}
_DIRECTIONS = (
    (1, 0, 10), (0, 1, 10), (-1, 0, 10), (0, -1, 10),
    (1, 1, 14), (-1, 1, 14), (-1, -1, 14), (1, -1, 14),
)
_MAX_CELLS = 250_000
_MAX_LAYERS = 16
_MAX_NETS = 128
_MAX_WAYPOINTS = 16
MAX_OBSTACLES = 20_000
_MAX_OBSTACLES = MAX_OBSTACLES
_MAX_ITERATIONS = 12


class RoutingError(ValueError):
    """Stable validation/search error code without copying private input."""


@dataclass(frozen=True)
class _Obstacle:
    obstacle_id: str
    min_x: int
    min_y: int
    max_x: int
    max_y: int
    layers: frozenset[str]
    net_id: str | None = None


@dataclass(frozen=True)
class _Net:
    net_id: str
    start: tuple[int, int]
    end: tuple[int, int]
    start_layers: frozenset[str]
    end_layers: frozenset[str]
    layers: tuple[str, ...]
    width: Decimal
    clearance: Decimal
    max_vias: int
    waypoints: tuple[tuple[int, int], ...] = ()
    via_diameter: Decimal | None = None
    via_clearance: Decimal | None = None
    via_drill: Decimal | None = None


def _mapping(value: Any, code: str) -> dict:
    if not isinstance(value, dict):
        raise RoutingError(code)
    return value


def _array(value: Any, code: str) -> list:
    if not isinstance(value, list):
        raise RoutingError(code)
    return value


def _text(value: Any, code: str) -> str:
    if not isinstance(value, str) or not value or len(value) > 128:
        raise RoutingError(code)
    return value


def _integer(value: Any, code: str, minimum: int = 0, maximum: int = 100_000) -> int:
    if isinstance(value, bool) or not isinstance(value, int) or not minimum <= value <= maximum:
        raise RoutingError(code)
    return value


def _decimal(value: Any, code: str, *, minimum: Decimal = Decimal(0), strict: bool = False) -> Decimal:
    try:
        result = number(value)
    except GeometryError:
        raise RoutingError(code) from None
    if result < minimum or (strict and result == minimum):
        raise RoutingError(code)
    return result


def _grid_radius(distance: Decimal, pitch: Decimal) -> int:
    """Round required clearance up to whole grid cells, conservatively."""
    if distance <= 0:
        return 0
    return int((distance / pitch).to_integral_value(rounding=ROUND_CEILING))


def _parse_point(value: Any, code: str, width: int, height: int) -> tuple[int, int]:
    point = _mapping(value, code)
    x = _integer(point.get("x"), code, maximum=width - 1)
    y = _integer(point.get("y"), code, maximum=height - 1)
    return x, y


def _parse_layers(value: Any, code: str, known: set[str]) -> frozenset[str]:
    names = _array(value, code)
    if not names or any(not isinstance(name, str) or name not in known for name in names):
        raise RoutingError(code)
    if len(set(names)) != len(names):
        raise RoutingError(code)
    return frozenset(names)


def _parse(payload: Any) -> tuple[dict, Decimal, tuple[str, ...], list[_Obstacle], list[_Net], dict]:
    root = _mapping(payload, "request_invalid")
    board = _mapping(root.get("board"), "board_required")
    width = _integer(board.get("width_cells"), "board_bounds_invalid", minimum=1, maximum=_MAX_CELLS)
    height = _integer(board.get("height_cells"), "board_bounds_invalid", minimum=1, maximum=_MAX_CELLS)
    if width * height > _MAX_CELLS:
        raise RoutingError("board_grid_too_large")
    pitch = _decimal(board.get("grid_pitch_mm"), "grid_pitch_invalid", strict=True)
    raw_layers = _array(board.get("layers"), "layers_required")
    if not raw_layers or len(raw_layers) > _MAX_LAYERS:
        raise RoutingError("layers_invalid")
    layers = tuple(_text(layer, "layers_invalid") for layer in raw_layers)
    if len(set(layers)) != len(layers):
        raise RoutingError("layers_invalid")
    known_layers = set(layers)

    rules = _mapping(root.get("rules"), "rules_required")
    default_width = _decimal(rules.get("trace_width_mm"), "trace_width_invalid", strict=True)
    default_clearance = _decimal(rules.get("clearance_mm"), "clearance_invalid")
    via_diameter = _decimal(rules.get("via_diameter_mm"), "via_diameter_invalid", strict=True)
    via_clearance = _decimal(rules.get("via_clearance_mm"), "via_clearance_invalid")
    raw_global_via_drill = rules.get("via_drill_mm")
    global_via_drill = (None if raw_global_via_drill is None else
                        _decimal(raw_global_via_drill, "via_drill_invalid", strict=True))
    if global_via_drill is not None and (global_via_drill <= 0 or global_via_drill >= via_diameter):
        raise RoutingError("via_drill_invalid")
    via_cost = _integer(rules.get("via_cost"), "via_cost_invalid", minimum=1, maximum=1_000_000)
    bend_cost = _integer(rules.get("bend_cost", 0), "bend_cost_invalid", maximum=1_000_000)
    congestion_cost = _integer(rules.get("congestion_cost", 100), "congestion_cost_invalid", minimum=1, maximum=1_000_000)
    planar_cost = _integer(rules.get("planar_cost", 1), "planar_cost_invalid", minimum=1, maximum=1_000_000)
    iterations = _integer(rules.get("negotiation_iterations", 4), "negotiation_iterations_invalid",
                          minimum=1, maximum=_MAX_ITERATIONS)
    max_expansions = _integer(rules.get("max_expansions_per_net", 50_000), "search_limit_invalid",
                               minimum=100, maximum=500_000)

    raw_obstacles = _array(root.get("obstacles"), "obstacles_required")
    if len(raw_obstacles) > _MAX_OBSTACLES:
        raise RoutingError("obstacle_count_exceeded")
    obstacles = []
    obstacle_ids = set()
    for raw in raw_obstacles:
        row = _mapping(raw, "obstacle_invalid")
        obstacle_id = _text(row.get("id"), "obstacle_id_invalid")
        if obstacle_id in obstacle_ids:
            raise RoutingError("obstacle_id_duplicate")
        obstacle_ids.add(obstacle_id)
        min_x = _integer(row.get("min_x"), "obstacle_bounds_invalid", maximum=width - 1)
        min_y = _integer(row.get("min_y"), "obstacle_bounds_invalid", maximum=height - 1)
        max_x = _integer(row.get("max_x"), "obstacle_bounds_invalid", maximum=width - 1)
        max_y = _integer(row.get("max_y"), "obstacle_bounds_invalid", maximum=height - 1)
        if min_x > max_x or min_y > max_y:
            raise RoutingError("obstacle_bounds_invalid")
        occupied_layers = _parse_layers(row.get("layers"), "obstacle_layers_invalid", known_layers)
        obstacle_net = row.get("net_id")
        if obstacle_net is not None:
            obstacle_net = _text(obstacle_net, "obstacle_net_invalid")
        obstacles.append(_Obstacle(obstacle_id, min_x, min_y, max_x, max_y, occupied_layers, obstacle_net))

    raw_nets = _array(root.get("nets"), "nets_required")
    if not raw_nets or len(raw_nets) > _MAX_NETS:
        raise RoutingError("net_count_invalid")
    nets = []
    net_ids = set()
    for raw in raw_nets:
        row = _mapping(raw, "net_invalid")
        net_id = _text(row.get("id"), "net_id_invalid")
        if net_id in net_ids:
            raise RoutingError("net_id_duplicate")
        net_ids.add(net_id)
        start = _mapping(row.get("start"), "endpoint_invalid")
        end = _mapping(row.get("end"), "endpoint_invalid")
        start_xy = _parse_point(start, "endpoint_invalid", width, height)
        end_xy = _parse_point(end, "endpoint_invalid", width, height)
        start_layers = _parse_layers(start.get("layers"), "endpoint_layers_invalid", known_layers)
        end_layers = _parse_layers(end.get("layers"), "endpoint_layers_invalid", known_layers)
        allowed = _parse_layers(row.get("allowed_layers"), "net_layers_invalid", known_layers)
        # Preserve declared board layer order for deterministic expansion.
        allowed_layers = tuple(layer for layer in layers if layer in allowed)
        if not (start_layers & set(allowed_layers)) or not (end_layers & set(allowed_layers)):
            raise RoutingError("endpoint_layer_not_allowed")
        trace_width = _decimal(row.get("trace_width_mm", default_width), "trace_width_invalid", strict=True)
        clearance = _decimal(row.get("clearance_mm", default_clearance), "clearance_invalid")
        net_via_diameter = _decimal(row.get("via_diameter_mm", via_diameter),
                                "via_diameter_invalid", strict=True)
        net_via_clearance = _decimal(row.get("via_clearance_mm", via_clearance),
                                 "via_clearance_invalid")
        raw_via_drill = row.get("via_drill_mm")
        if raw_via_drill is None:
            raw_via_drill = global_via_drill
        via_drill = None if raw_via_drill is None else _decimal(raw_via_drill, "via_drill_invalid", strict=True)
        if via_drill is not None and (via_drill <= 0 or via_drill >= net_via_diameter):
            raise RoutingError("via_drill_invalid")
        max_vias = _integer(row.get("max_vias", 4), "max_vias_invalid", maximum=32)
        raw_waypoints = _array(row.get("waypoints", []), "waypoints_invalid")
        if len(raw_waypoints) > _MAX_WAYPOINTS:
            raise RoutingError("waypoints_invalid")
        waypoints = tuple(_parse_point(point, "waypoints_invalid", width, height)
                          for point in raw_waypoints)
        if (len(set(waypoints)) != len(waypoints) or
                any(point == start_xy or point == end_xy for point in waypoints)):
            raise RoutingError("waypoints_invalid")
        nets.append(_Net(net_id, start_xy, end_xy, start_layers, end_layers, allowed_layers,
                         trace_width, clearance, max_vias, waypoints, net_via_diameter,
                         net_via_clearance, via_drill))

    return {"width": width, "height": height, "via_diameter": via_diameter,
            "via_clearance": via_clearance, "via_drill": global_via_drill}, pitch, layers, obstacles, nets, {
                "via_cost": via_cost, "bend_cost": bend_cost, "congestion_cost": congestion_cost,
                "planar_cost": planar_cost,
                "iterations": iterations, "max_expansions": max_expansions,
            }


def _obstacle_cells(obstacles: list[_Obstacle], layer: str, radius: int,
                    width: int, height: int, net_id: str) -> set[tuple[int, int]]:
    blocked: set[tuple[int, int]] = set()
    for obstacle in obstacles:
        if layer not in obstacle.layers or obstacle.net_id == net_id:
            continue
        for y in range(max(0, obstacle.min_y-radius), min(height-1, obstacle.max_y+radius)+1):
            for x in range(max(0, obstacle.min_x-radius), min(width-1, obstacle.max_x+radius)+1):
                blocked.add((x, y))
    return blocked


def _octile(a: tuple[int, int], b: tuple[int, int]) -> int:
    dx, dy = abs(a[0]-b[0]), abs(a[1]-b[1])
    return 14 * min(dx, dy) + 10 * abs(dx-dy)


def _neighborhood_usage(usage: dict[tuple[int, int, str], list[tuple[str, Decimal]]], x: int, y: int,
                        layer: str, radius: int, candidate_radius: Decimal,
                        pitch: Decimal, owner: str) -> int:
    conflicts = set()
    for cy in range(y-radius, y+radius+1):
        for cx in range(x-radius, x+radius+1):
            dx, dy = Decimal(cx-x) * pitch, Decimal(cy-y) * pitch
            for previous_owner, previous_radius in usage.get((cx, cy, layer), ()):
                if previous_owner != owner and dx*dx+dy*dy < (candidate_radius+previous_radius)**2:
                    conflicts.add(previous_owner)
    return len(conflicts)


def _route_net(net: _Net, board: dict, all_layers: tuple[str, ...], obstacles: list[_Obstacle], pitch: Decimal,
               via_cost: int, bend_cost: int,
               congestion_cost: int, usage: dict[tuple[int, int, str], list[tuple[str, Decimal]]],
               history: dict[tuple[int, int, str], int], max_expansions: int,
               planar_cost: int = 1) -> dict | None:
    width, height = board["width"], board["height"]
    track_radius = _grid_radius(net.width / 2 + net.clearance, pitch)
    via_radius = _grid_radius(net.via_diameter / 2 + net.via_clearance, pitch)
    track_blocked = {layer: _obstacle_cells(obstacles, layer, track_radius, width, height, net.net_id)
                     for layer in net.layers}
    via_blocked = {layer: _obstacle_cells(obstacles, layer, via_radius, width, height, net.net_id)
                   for layer in all_layers}
    usage_max_radius = {layer: max((radius for (_, _, used_layer), entries in usage.items()
                                   if used_layer == layer for _, radius in entries),
                                  default=Decimal(0)) for layer in all_layers}
    start_layers = [layer for layer in net.layers if layer in net.start_layers]
    end_layers = set(layer for layer in net.layers if layer in net.end_layers)
    if not start_layers or not end_layers:
        return None

    # State records the incoming direction to price bends and vias used to
    # enforce the net's explicit via budget.
    start_states = [(net.start[0], net.start[1], layer, -1, 0) for layer in start_layers]
    serial = count()
    open_heap = []
    best: dict[tuple[int, int, str, int, int], int] = {}
    parent: dict[tuple[int, int, str, int, int], tuple[int, int, str, int, int] | None] = {}

    def heuristic(x: int, y: int, layer: str) -> int:
        planar = _octile((x, y), net.end) * planar_cost
        if layer in end_layers:
            return planar
        return planar + via_cost

    for state in start_states:
        key = state
        x, y, layer, _, _ = state
        if (x, y) in track_blocked[layer]:
            continue
        best[key] = 0
        parent[key] = None
        heappush(open_heap, (heuristic(x, y, layer), 0, next(serial), key))

    goal = None
    expansions = 0
    while open_heap:
        _, cost, _, state = heappop(open_heap)
        if cost != best.get(state):
            continue
        expansions += 1
        if expansions > max_expansions:
            return {"_failure_reason": "search_limit_exceeded"}
        x, y, layer, direction, vias = state
        if (x, y) == net.end and layer in end_layers:
            goal = state
            break

        neighbors = []
        for direction_index, (dx, dy, move_cost) in enumerate(_DIRECTIONS):
            nx, ny = x + dx, y + dy
            if not (0 <= nx < width and 0 <= ny < height) or (nx, ny) in track_blocked[layer]:
                continue
            # Diagonal moves may not cut through the corner of a blocked cell.
            if dx and dy and ((x + dx, y) in track_blocked[layer] or (x, y + dy) in track_blocked[layer]):
                continue
            bend = bend_cost if direction >= 0 and direction != direction_index else 0
            neighbors.append(((nx, ny, layer, direction_index, vias), move_cost * planar_cost + bend, False))

        if vias < net.max_vias:
            for other_layer in net.layers:
                if other_layer == layer:
                    continue
                if any((x, y) in via_blocked[via_layer] for via_layer in all_layers):
                    continue
                neighbors.append(((x, y, other_layer, direction, vias + 1), via_cost, True))

        for next_state, step_cost, is_via in neighbors:
            nx, ny, next_layer, _, _ = next_state
            # Current use is negotiable, while history raises the cost of
            # repeatedly congested cells across rip-up/reroute passes.
            candidate_radius_mm = (net.via_diameter / 2 + net.via_clearance
                                   if is_via else net.width / 2 + net.clearance)
            max_previous_radius = usage_max_radius[next_layer]
            probe_radius = _grid_radius(candidate_radius_mm + max_previous_radius, pitch)
            congestion_count = _neighborhood_usage(usage, nx, ny, next_layer, probe_radius,
                                                   candidate_radius_mm, pitch, net.net_id)
            history_cost = sum(history.get((cx, cy, next_layer), 0)
                               for cy in range(ny-probe_radius, ny+probe_radius+1)
                               for cx in range(nx-probe_radius, nx+probe_radius+1))
            if is_via:
                for via_layer in all_layers:
                    previous_radius = usage_max_radius[via_layer]
                    via_probe = _grid_radius(candidate_radius_mm + previous_radius, pitch)
                    congestion_count += _neighborhood_usage(usage, x, y, via_layer, via_probe,
                                                            candidate_radius_mm, pitch, net.net_id)
                    history_cost += sum(history.get((cx, cy, via_layer), 0)
                                        for cy in range(y-via_probe, y+via_probe+1)
                                        for cx in range(x-via_probe, x+via_probe+1))
            congestion = congestion_count * congestion_cost + history_cost
            candidate = cost + step_cost + congestion
            if candidate >= best.get(next_state, 1 << 62):
                continue
            best[next_state] = candidate
            parent[next_state] = state
            heappush(open_heap, (candidate + heuristic(nx, ny, next_layer), candidate,
                                 next(serial), next_state))

    if goal is None:
        return None
    states = []
    cursor = goal
    while cursor is not None:
        states.append(cursor)
        cursor = parent[cursor]
    states.reverse()
    points = [{"x": state[0], "y": state[1], "layer": state[2]} for state in states]
    vias = []
    for previous, current in zip(states, states[1:]):
        if previous[2] != current[2]:
            vias.append({"x": current[0], "y": current[1],
                         "from_layer": previous[2], "to_layer": current[2]})
    planar_steps = sum(1 for a, b in zip(states, states[1:]) if a[:2] != b[:2])
    movement_cost = sum(14 if abs(a[0]-b[0]) == 1 and abs(a[1]-b[1]) == 1 else 10
                        for a, b in zip(states, states[1:]) if a[:2] != b[:2]) * planar_cost
    bends = sum(1 for a, b in zip(states, states[1:])
                if a[3] >= 0 and b[3] >= 0 and a[3] != b[3])
    via_penalty = len(vias) * via_cost
    bend_penalty = bends * bend_cost
    congestion_penalty = max(0, best[goal] - movement_cost - via_penalty - bend_penalty)
    diagonal_length = Decimal("1.4142135623730950488")
    physical_length = sum((diagonal_length if abs(a[0]-b[0]) == 1 and abs(a[1]-b[1]) == 1
                           else Decimal(1)) * pitch
                          for a, b in zip(states, states[1:]) if a[:2] != b[:2])
    occupied: set[tuple[int, int, str, Decimal]] = set()
    for point in points:
        occupied.add((point["x"], point["y"], point["layer"], net.width/2+net.clearance))
    for via in vias:
        for layer in all_layers:
            occupied.add((via["x"], via["y"], layer,
                          net.via_diameter/2+net.via_clearance))
    return {"net_id": net.net_id, "status": "routed", "path": points, "vias": vias,
            "via_diameter_mm": str(net.via_diameter), "via_clearance_mm": str(net.via_clearance),
            **({"via_drill_mm": str(net.via_drill)} if net.via_drill is not None else {}),
            "cost": {"movement_cost": movement_cost, "planar_cost": planar_cost,
                      "bend_count": bends,
                     "bend_penalty": bend_penalty, "via_penalty": via_penalty,
                     "negotiated_congestion_penalty": congestion_penalty,
                     "search_cost": best[goal], "grid_steps": planar_steps,
                     "length_mm_estimate": str(physical_length), "via_count": len(vias),
                     "search_expansions": expansions},
            "_usage_entries": occupied}


def _path_usage(route: dict) -> set[tuple[int, int, str, Decimal]]:
    return route["_usage_entries"]


def _route_net_via_waypoints(net: _Net, board: dict, all_layers: tuple[str, ...],
                             obstacles: list[_Obstacle], pitch: Decimal, via_cost: int,
                             bend_cost: int, congestion_cost: int,
                             usage: dict[tuple[int, int, str], list[tuple[str, Decimal]]],
                             history: dict[tuple[int, int, str], int],
                             max_expansions: int, planar_cost: int = 1) -> dict:
    common_layers = [layer for layer in net.layers
                     if layer in net.start_layers and layer in net.end_layers]
    if not common_layers:
        return {"_failure_reason": "waypoint_route_unavailable"}

    targets = (net.start, *net.waypoints, net.end)
    candidates = []
    for layer_index, layer in enumerate(common_layers):
        segment_routes = []
        for start, end in zip(targets, targets[1:]):
            segment_net = _Net(net.net_id, start, end, frozenset({layer}), frozenset({layer}),
                               (layer,), net.width, net.clearance, 0, (), net.via_diameter,
                               net.via_clearance, net.via_drill)
            segment = _route_net(segment_net, board, all_layers, obstacles, pitch, via_cost,
                                 bend_cost, congestion_cost, usage, history, max_expansions, planar_cost)
            if (segment is None or segment.get("_failure_reason") or
                    segment["cost"]["via_count"] > 0):
                break
            segment_routes.append(segment)
        if len(segment_routes) != len(targets) - 1:
            continue

        path = []
        usage_entries = set()
        for segment in segment_routes:
            segment_path = segment["path"]
            if not segment_path or (path and path[-1] != segment_path[0]):
                path = []
                break
            path.extend(segment_path if not path else segment_path[1:])
            usage_entries.update(segment["_usage_entries"])
        if (not path or (path[0]["x"], path[0]["y"], path[0]["layer"]) !=
                (net.start[0], net.start[1], layer) or
                (path[-1]["x"], path[-1]["y"], path[-1]["layer"]) !=
                (net.end[0], net.end[1], layer)):
            continue

        directions = []
        movement_cost = 0
        diagonal_length = Decimal("1.4142135623730950488")
        length = Decimal(0)
        for previous, current in zip(path, path[1:]):
            dx, dy = current["x"] - previous["x"], current["y"] - previous["y"]
            if (current["layer"] != layer or not -1 <= dx <= 1 or not -1 <= dy <= 1 or
                    (dx == 0 and dy == 0)):
                directions = []
                break
            directions.append((dx, dy))
            diagonal = bool(dx and dy)
            movement_cost += (14 if diagonal else 10) * planar_cost
            length += (diagonal_length if diagonal else Decimal(1)) * pitch
        if not directions:
            continue

        bend_count = sum(previous != current for previous, current in zip(directions, directions[1:]))
        congestion_penalty = sum(route["cost"]["negotiated_congestion_penalty"]
                                 for route in segment_routes)
        total_vias = sum(route["cost"]["via_count"] for route in segment_routes)
        if total_vias > net.max_vias:
            continue
        route = {
            "net_id": net.net_id,
            "status": "routed",
            "path": path,
            "vias": [],
            "cost": {
                "movement_cost": movement_cost,
                "planar_cost": planar_cost,
                "bend_count": bend_count,
                "bend_penalty": bend_count * bend_cost,
                "via_penalty": 0,
                "negotiated_congestion_penalty": congestion_penalty,
                "search_cost": movement_cost + bend_count * bend_cost + congestion_penalty,
                "grid_steps": len(directions),
                "length_mm_estimate": str(length),
                "via_count": total_vias,
                "search_expansions": sum(route["cost"]["search_expansions"]
                                             for route in segment_routes),
            },
            "_usage_entries": usage_entries,
        }
        candidates.append((route, layer_index))

    if not candidates:
        return {"_failure_reason": "waypoint_route_unavailable"}
    return min(candidates, key=lambda candidate: (
        candidate[0]["cost"]["search_cost"],
        Decimal(candidate[0]["cost"]["length_mm_estimate"]),
        candidate[1],
    ))[0]


def _conflict_cells(routes: dict[str, dict], pitch: Decimal) -> tuple[set[tuple[int, int, str]], set[str]]:
    occupancy: dict[tuple[int, int, str], list[tuple[str, Decimal]]] = {}
    layer_max_radius: dict[str, Decimal] = {}
    conflicts = set()
    conflict_nets = set()
    for route in routes.values():
        for x, y, layer, radius in _path_usage(route):
            previous_radius = layer_max_radius.get(layer, Decimal(0))
            probe = _grid_radius(radius + previous_radius, pitch)
            for cy in range(y-probe, y+probe+1):
                for cx in range(x-probe, x+probe+1):
                    dx, dy = Decimal(cx-x)*pitch, Decimal(cy-y)*pitch
                    for owner, old_radius in occupancy.get((cx, cy, layer), ()):
                        if owner != route["net_id"] and dx*dx+dy*dy < (radius+old_radius)**2:
                            conflicts.add((x, y, layer))
                            conflicts.add((cx, cy, layer))
                            conflict_nets.add(owner)
                            conflict_nets.add(route["net_id"])
            occupancy.setdefault((x, y, layer), []).append((route["net_id"], radius))
            layer_max_radius[layer] = max(layer_max_radius.get(layer, Decimal(0)), radius)
    # Cell-centre occupancy cannot see two diagonal traces crossing inside a
    # cell. Flag both segments' endpoints so the next negotiated pass can steer
    # away from that crossing, and report both nets as conflicted.
    for (layer, *_bounds), segments in _same_cell_segments(routes).items():
        for index, (owner, a, b) in enumerate(segments):
            for other_owner, c, d in segments[index + 1:]:
                if owner == other_owner or not _segment_crosses(a, b, c, d):
                    continue
                conflicts.update(((a[0], a[1], layer), (b[0], b[1], layer),
                                  (c[0], c[1], layer), (d[0], d[1], layer)))
                conflict_nets.update((owner, other_owner))
    return conflicts, conflict_nets


def _insert_usage(route: dict, usage: dict[tuple[int, int, str], list[tuple[str, Decimal]]], delta: int) -> None:
    for x, y, layer, radius in _path_usage(route):
        cell = (x, y, layer)
        if delta > 0:
            usage.setdefault(cell, []).append((route["net_id"], radius))
        else:
            remaining = [(owner, old_radius) for owner, old_radius in usage.get(cell, ())
                         if owner != route["net_id"] or old_radius != radius]
            if remaining:
                usage[cell] = remaining
            else:
                usage.pop(cell, None)


def _segment_crosses(a: tuple[int, int], b: tuple[int, int],
                     c: tuple[int, int], d: tuple[int, int]) -> bool:
    """Return whether two one-cell grid segments share any point.

    A route's path is made of unit horizontal, vertical, or diagonal moves.
    Point occupancy catches shared grid vertices, but two opposite diagonal
    moves can cross at the centre of a cell without sharing a sampled point.
    Keep this predicate integer-only so the conflict decision does not depend
    on a floating-point tolerance.
    """
    def orientation(p: tuple[int, int], q: tuple[int, int], r: tuple[int, int]) -> int:
        cross = (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0])
        return (cross > 0) - (cross < 0)

    def on_segment(p: tuple[int, int], q: tuple[int, int], r: tuple[int, int]) -> bool:
        return (min(p[0], r[0]) <= q[0] <= max(p[0], r[0]) and
                min(p[1], r[1]) <= q[1] <= max(p[1], r[1]))

    first = (orientation(a, b, c), orientation(a, b, d))
    second = (orientation(c, d, a), orientation(c, d, b))
    if first[0] * first[1] < 0 and second[0] * second[1] < 0:
        return True
    return ((first[0] == 0 and on_segment(a, c, b)) or
            (first[1] == 0 and on_segment(a, d, b)) or
            (second[0] == 0 and on_segment(c, a, d)) or
            (second[1] == 0 and on_segment(c, b, d)))


def _same_cell_segments(routes: dict[str, dict]) -> dict[tuple[str, int, int, int, int], list[tuple[str, tuple[int, int], tuple[int, int]]]]:
    """Index unit path segments by their inclusive grid-cell bounding box."""
    bins: dict[tuple[str, int, int, int, int], list[tuple[str, tuple[int, int], tuple[int, int]]]] = {}
    for route in routes.values():
        path = route.get("path", ())
        for previous, current in zip(path, path[1:]):
            if previous.get("layer") != current.get("layer"):
                continue
            a = (previous["x"], previous["y"])
            b = (current["x"], current["y"])
            key = (previous["layer"], min(a[0], b[0]), min(a[1], b[1]),
                   max(a[0], b[0]), max(a[1], b[1]))
            bins.setdefault(key, []).append((route["net_id"], a, b))
    return bins


def _route_length(route: dict) -> int:
    return route["cost"]["grid_steps"] + route["cost"]["via_count"] * 100


def route_differential_pair(payload: dict, *, pair_id: str, positive_net_id: str,
                            negative_net_id: str, pair_spacing_mm: str | int | Decimal,
                            pair_spacing_tolerance_mm: str | int | Decimal = "0") -> dict:
    """Route a translated two-leg pair using one shared path search.

    This bounded implementation requires a constant endpoint vector and
    common allowed copper layers. Both legs share every planar move and layer
    transition, so vias are emitted as synchronized pairs under the stricter
    of the two via budgets. It never reports full native differential DRC.
    """
    board, pitch, all_layers, obstacles, nets, costs = _parse(payload)
    if any(net.waypoints for net in nets):
        raise RoutingError("waypoints_not_supported_for_differential_pair")
    if (not isinstance(pair_id, str) or not pair_id or
            not isinstance(positive_net_id, str) or not isinstance(negative_net_id, str) or
            positive_net_id == negative_net_id):
        raise RoutingError("differential_pair_spec_invalid")
    try:
        spacing = number(pair_spacing_mm)
        tolerance = number(pair_spacing_tolerance_mm)
    except GeometryError:
        raise RoutingError("differential_pair_spacing_invalid") from None
    if spacing <= 0 or tolerance < 0 or tolerance >= spacing:
        raise RoutingError("differential_pair_spacing_invalid")
    by_id = {net.net_id: net for net in nets}
    positive, negative = by_id.get(positive_net_id), by_id.get(negative_net_id)
    if positive is None or negative is None:
        raise RoutingError("differential_pair_net_missing")

    def aligned(negative_start, negative_end):
        return ((negative_start[0] - positive.start[0], negative_start[1] - positive.start[1]) ==
                (negative_end[0] - positive.end[0], negative_end[1] - positive.end[1]))

    swapped = False
    if not aligned(negative.start, negative.end):
        if aligned(negative.end, negative.start):
            swapped = True
        else:
            raise RoutingError("differential_pair_endpoint_alignment_unsupported")
    negative_start = negative.end if swapped else negative.start
    negative_end = negative.start if swapped else negative.end
    dx, dy = negative_start[0] - positive.start[0], negative_start[1] - positive.start[1]
    actual_squared = Fraction(dx * dx + dy * dy) * Fraction(pitch) ** 2
    low = max(Fraction(0), Fraction(spacing) - Fraction(tolerance))
    high = Fraction(spacing) + Fraction(tolerance)
    if actual_squared < low ** 2 or actual_squared > high ** 2:
        raise RoutingError("differential_pair_endpoint_spacing_mismatch")
    common_layers = tuple(layer for layer in positive.layers if layer in negative.layers)
    common_start_layers = frozenset(layer for layer in common_layers
                                    if layer in positive.start_layers and layer in negative.start_layers)
    common_end_layers = frozenset(layer for layer in common_layers
                                  if layer in positive.end_layers and layer in negative.end_layers)
    if not common_layers or not common_start_layers or not common_end_layers:
        raise RoutingError("differential_pair_common_layer_unavailable")
    min_x, max_x = max(0, -dx), min(board["width"] - 1, board["width"] - 1 - dx)
    min_y, max_y = max(0, -dy), min(board["height"] - 1, board["height"] - 1 - dy)
    if min_x > max_x or min_y > max_y:
        raise RoutingError("differential_pair_translation_outside_board")
    if low < Fraction(positive.width / 2 + positive.clearance + negative.width / 2 + negative.clearance):
        raise RoutingError("differential_pair_spacing_below_trace_clearance")

    transformed_obstacles = []
    for obstacle in obstacles:
        for offset_x, offset_y, suffix in ((0, 0, "positive"), (-dx, -dy, "negative")):
            x0 = max(min_x, obstacle.min_x + offset_x)
            x1 = min(max_x, obstacle.max_x + offset_x)
            y0 = max(min_y, obstacle.min_y + offset_y)
            y1 = min(max_y, obstacle.max_y + offset_y)
            if x0 > x1 or y0 > y1:
                continue
            obstacle_net_id = (positive_net_id if obstacle.net_id in {positive_net_id, negative_net_id}
                               else obstacle.net_id)
            transformed_obstacles.append(_Obstacle(
                obstacle.obstacle_id + ":" + suffix, x0 - min_x, y0 - min_y,
                x1 - min_x, y1 - min_y, obstacle.layers, obstacle_net_id,
            ))
            if len(transformed_obstacles) > _MAX_OBSTACLES:
                raise RoutingError("differential_pair_obstacle_limit_exceeded")
    shifted_positive = _Net(
        positive.net_id, (positive.start[0] - min_x, positive.start[1] - min_y),
        (positive.end[0] - min_x, positive.end[1] - min_y),
        common_start_layers, common_end_layers, common_layers,
        max(positive.width, negative.width), max(positive.clearance, negative.clearance),
        min(positive.max_vias, negative.max_vias), (),
        max(positive.via_diameter, negative.via_diameter),
        max(positive.via_clearance, negative.via_clearance), None,
    )
    route = _route_net(shifted_positive, {"width": max_x - min_x + 1,
                                          "height": max_y - min_y + 1,
                                          "via_diameter": board["via_diameter"],
                                          "via_clearance": board["via_clearance"]},
                       all_layers, transformed_obstacles, pitch, costs["via_cost"],
                       costs["bend_cost"], costs["congestion_cost"], {}, {},
                       costs["max_expansions"], costs["planar_cost"])
    if route is None or route.get("_failure_reason"):
        return {"status": "unrouted", "pair_id": pair_id,
                "routes": [{"net_id": positive_net_id, "status": "unrouted", "path": [], "vias": []},
                           {"net_id": negative_net_id, "status": "unrouted", "path": [], "vias": []}]}

    def expand(path, vias, shift_x, shift_y, identity, reverse=False):
        translated = [{**point, "x": point["x"] + min_x + shift_x,
                       "y": point["y"] + min_y + shift_y} for point in path]
        translated_vias = []
        ordered_vias = list(reversed(vias)) if reverse else list(vias)
        for via in ordered_vias:
            translated_vias.append({
                **via,
                "x": via["x"] + min_x + shift_x,
                "y": via["y"] + min_y + shift_y,
                **({"from_layer": via["to_layer"], "to_layer": via["from_layer"]}
                   if reverse else {}),
            })
        return {key: value for key, value in {
            "net_id": identity, "status": "routed", "path": translated, "vias": translated_vias,
            "via_diameter_mm": str(by_id[identity].via_diameter),
            "via_clearance_mm": str(by_id[identity].via_clearance),
            **({"via_drill_mm": str(by_id[identity].via_drill)}
               if by_id[identity].via_drill is not None else {}),
            "cost": deepcopy(route["cost"]),
            "_usage_entries": {(point["x"], point["y"], point["layer"],
                                positive.width / 2 + positive.clearance) for point in translated},
        }.items() if key != "_usage_entries"}

    first = expand(route["path"], route["vias"], 0, 0, positive_net_id)
    negative_path = list(reversed(route["path"])) if swapped else route["path"]
    second = expand(negative_path, route["vias"], dx, dy, negative_net_id, reverse=swapped)
    return {"status": "routed", "pair_id": pair_id, "routes": [first, second],
            "spacing_mm": str(spacing), "translated_common_path": True, "swapped_negative_endpoint_order": swapped}


def route_board(payload: dict) -> dict:
    """Route explicit grid nets with A* and bounded negotiated congestion.

    Obstacles are inclusive grid-cell rectangles on explicit copper layers.
    Board dimensions are grid-cell counts and endpoints are integer cell
    coordinates. The declared pitch converts trace/via clearances into a
    conservative cell dilation. Results are candidate centerlines only; native
    EDA DRC, copper connectivity and manufacturing checks remain required.
    """
    board, pitch, _layers, obstacles, nets, costs = _parse(payload)
    # Route the least flexible nets first. A net limited to one copper layer or
    # with a tight via budget has fewer ways to recover after a flexible net
    # occupies a shared corridor. Distance remains a secondary priority so long
    # paths establish congestion early; ID keeps the order reproducible.
    route_order = sorted(nets, key=lambda net: (
        len(net.layers), net.max_vias,
        -(abs(net.start[0]-net.end[0]) + abs(net.start[1]-net.end[1])),
        net.net_id))
    history: dict[tuple[int, int, str], int] = {}
    best_routes: dict[str, dict] = {}
    best_overflow: set[tuple[int, int, str]] | None = None
    best_conflict_nets: set[str] = set()
    iterations_used = 0
    failure_reasons: dict[str, str] = {}

    for iteration in range(costs["iterations"]):
        iterations_used = iteration + 1
        usage: dict[tuple[int, int, str], list[tuple[str, Decimal]]] = {}
        current_routes: dict[str, dict] = {}
        for net in route_order:
            if net.waypoints:
                route = _route_net_via_waypoints(
                    net, board, _layers, obstacles, pitch, costs["via_cost"],
                    costs["bend_cost"], costs["congestion_cost"], usage, history,
                    costs["max_expansions"], costs["planar_cost"],
                )
            else:
                route = _route_net(net, board, _layers, obstacles, pitch, costs["via_cost"],
                                   costs["bend_cost"], costs["congestion_cost"], usage, history,
                                   costs["max_expansions"], costs["planar_cost"])
            if route is not None and route.get("_failure_reason"):
                failure_reasons[net.net_id] = route["_failure_reason"]
            elif route is not None:
                current_routes[net.net_id] = route
                _insert_usage(route, usage, 1)

        conflicts, conflict_nets = _conflict_cells(current_routes, pitch)
        routed_count = len(current_routes)
        best_count = len(best_routes)
        current_clean_count = routed_count-len(conflict_nets)
        best_clean_count = best_count-len(best_conflict_nets)
        if (current_clean_count > best_clean_count or
                (current_clean_count == best_clean_count and routed_count > best_count) or
                (routed_count == best_count and (best_overflow is None or len(conflicts) < len(best_overflow))) or
                (routed_count == best_count and best_overflow is not None and len(conflicts) == len(best_overflow)
                 and sum(map(_route_length, current_routes.values())) < sum(map(_route_length, best_routes.values())))):
            best_routes = current_routes
            best_overflow = conflicts
            best_conflict_nets = conflict_nets
        if not conflicts:
            best_routes, best_overflow = current_routes, conflicts
            best_conflict_nets = conflict_nets
            break
        # Negotiated congestion: all nets are ripped up on the next pass and
        # cells used by multiple nets become progressively more expensive.
        for cell in conflicts:
            history[cell] = history.get(cell, 0) + costs["congestion_cost"] * (iteration + 1)

    best_routes = best_routes or {}
    overflow = best_overflow or set()
    net_results = []
    for net in sorted(nets, key=lambda item: item.net_id):
        route = best_routes.get(net.net_id)
        if route is not None:
            row = {key: value for key, value in route.items() if not key.startswith("_")}
            if net.net_id in best_conflict_nets:
                row["status"] = "congested"
                row["reason"] = "negotiation_did_not_remove_clearance_conflicts"
            net_results.append(row)
        else:
            net_results.append({
                "net_id": net.net_id, "status": "unrouted", "path": [], "vias": [],
                "cost": None, "reason": failure_reasons.get(net.net_id, "no_grid_path_within_constraints"),
            })
    conflict_rows = [{"x": x, "y": y, "layer": layer} for x, y, layer in sorted(overflow)]
    routed = sum(row["status"] == "routed" for row in net_results)
    congested = sum(row["status"] == "congested" for row in net_results)
    return {
        "algorithm": ALGORITHM,
        "status": "candidate",
        "candidate_only": True,
        "drc_verified": False,
        "eda_written": False,
        "board": {"width_cells": board["width"], "height_cells": board["height"],
                  "grid_pitch_mm": str(pitch)},
        "summary": {"total_nets": len(nets), "routed_nets": routed,
                    "congested_nets": congested, "unrouted_nets": len(nets) - routed - congested,
                    "congestion_cells": len(conflict_rows),
                    "negotiation_iterations": iterations_used},
        "routes": net_results,
        "congestion": conflict_rows,
        "limitations": [
            "Grid centerlines and rectangular obstacle approximations are candidates, not native copper geometry.",
            "No DRC, connected-copper, annular-ring, thermal, impedance, or manufacturing validation was performed.",
            "Grid snapping is bounded by the caller's explicit pitch and endpoint cells.",
        ],
    }
