"""Deterministic layout-to-route planning for an explicit empty rectangular board.

``run_autodesign(problem)`` accepts ``placement`` (the placement engine input),
``routing`` (``grid_pitch_mm``, ``layers``, ``rules``, and physical rectangular
``obstacles``), ``pads`` and two-or-more-terminal ``nets``. Pads declare ``id``,
``reference``, local ``x``/``y`` offsets from the unrotated component center,
``diameter_mm``, one copper ``layer`` and ``net_id`` (null means explicit NC).
Nets declare ``id``, two or more ``pad_ids``, ``allowed_layers`` and ``max_vias``.
Coordinates are millimeters, rotations are counterclockwise quarter turns.

Only circular SMD and explicitly plated circular THT pads on an empty board are
supported. Every candidate is checked against pad obstacles and then independently
checked as a complete multi-net result. A grid-model pass never certifies native
copper, DRC or DFM.
"""
from __future__ import annotations

from copy import deepcopy
from decimal import Decimal, InvalidOperation
from fractions import Fraction

from pcb_agent.core.placement_candidates import generate_placement_candidates
from pcb_agent.core.route_verifier import verify_route_candidate
from pcb_agent.core.routing import MAX_OBSTACLES, route_board


class AutodesignError(ValueError):
    """Stable input diagnostic without copying private design values."""


def _number(value, code="autodesign_number_invalid") -> Decimal:
    if isinstance(value, bool) or not isinstance(value, (str, int, Decimal)):
        raise AutodesignError(code)
    if isinstance(value, str) and len(value) > 128:
        raise AutodesignError(code)
    try:
        result = Decimal(value)
    except (InvalidOperation, ValueError):
        raise AutodesignError(code) from None
    parts = result.as_tuple()
    if (not result.is_finite() or abs(result) > Decimal("1e9") or
            not -180 <= parts.exponent <= 12 or len(parts.digits) > 90):
        raise AutodesignError(code)
    return result


def _identity(value) -> str:
    if not isinstance(value, str) or not value or len(value) > 128:
        raise AutodesignError("autodesign_identity_invalid")
    return value


def _layers(value, known: list[str]) -> list[str]:
    if (not isinstance(value, list) or not value or
            any(not isinstance(item, str) or item not in known for item in value) or
            len(set(value)) != len(value)):
        raise AutodesignError("autodesign_layers_invalid")
    return value


def _grid(value: Decimal, origin: Decimal, pitch: Decimal) -> int:
    cells = (value - origin) / pitch
    if cells != cells.to_integral_value():
        raise AutodesignError("autodesign_pad_off_grid")
    return int(cells)


def _rectangle(identity, bounds, layers, origin, pitch, width, height):
    x0, y0, x1, y1 = bounds
    low_x = _fraction_floor((Fraction(x0) - Fraction(origin[0])) / Fraction(pitch))
    low_y = _fraction_floor((Fraction(y0) - Fraction(origin[1])) / Fraction(pitch))
    high_x = _fraction_ceil((Fraction(x1) - Fraction(origin[0])) / Fraction(pitch))
    high_y = _fraction_ceil((Fraction(y1) - Fraction(origin[1])) / Fraction(pitch))
    if high_x < 0 or high_y < 0 or low_x >= width or low_y >= height:
        raise AutodesignError("autodesign_obstacle_outside_board")
    return {"id": identity, "min_x": max(0, low_x), "min_y": max(0, low_y),
            "max_x": min(width - 1, high_x), "max_y": min(height - 1, high_y),
            "layers": list(layers)}


def _fraction_floor(value: Fraction) -> int:
    return value.numerator // value.denominator


def _fraction_ceil(value: Fraction) -> int:
    return -((-value.numerator) // value.denominator)


def _prepare(problem: dict):
    if not isinstance(problem, dict) or not isinstance(problem.get("placement"), dict):
        raise AutodesignError("autodesign_placement_required")
    placement = deepcopy(problem["placement"])
    board = placement.get("board")
    routing = problem.get("routing")
    if not isinstance(board, dict) or board.get("unit") != "mm":
        raise AutodesignError("autodesign_board_mm_required")
    if not isinstance(routing, dict) or not isinstance(routing.get("rules"), dict):
        raise AutodesignError("autodesign_routing_required")
    if routing.get("existing_copper") != "empty":
        raise AutodesignError("autodesign_empty_copper_required")
    layers = routing.get("layers")
    if (not isinstance(layers, list) or not 1 <= len(layers) <= 16 or
            any(not isinstance(item, str) or not item for item in layers) or
            len(set(layers)) != len(layers)):
        raise AutodesignError("autodesign_layers_invalid")
    pitch = _number(routing.get("grid_pitch_mm"))
    if pitch <= 0:
        raise AutodesignError("autodesign_grid_pitch_invalid")
    origin = (_number(board.get("x")), _number(board.get("y")))
    physical_width, physical_height = _number(board.get("width")), _number(board.get("height"))
    if physical_width <= 0 or physical_height <= 0:
        raise AutodesignError("autodesign_board_invalid")
    width = Fraction(physical_width) // Fraction(pitch) + 1
    height = Fraction(physical_height) // Fraction(pitch) + 1
    if width * height > 250_000:
        raise AutodesignError("autodesign_grid_too_large")
    if "clearance" not in placement or "edge_clearance" not in placement:
        raise AutodesignError("autodesign_placement_clearances_required")
    edge = _number(routing["rules"].get("edge_clearance_mm"))
    edge_fraction = Fraction(edge)
    width_fraction, height_fraction = Fraction(physical_width), Fraction(physical_height)
    if edge_fraction < 0 or edge_fraction * 2 >= min(width_fraction, height_fraction):
        raise AutodesignError("autodesign_edge_clearance_invalid")
    via_drill = routing["rules"].get("via_drill_mm")
    if via_drill is not None:
        via_drill = _number(via_drill, "autodesign_via_drill_invalid")
        via_diameter = _number(routing["rules"].get("via_diameter_mm"),
                               "autodesign_via_drill_invalid")
        if via_drill <= 0 or via_drill >= via_diameter:
            raise AutodesignError("autodesign_via_drill_invalid")
    raw_components = placement.get("components")
    if not isinstance(raw_components, list) or not raw_components:
        raise AutodesignError("autodesign_components_required")
    components = {}
    for row in raw_components:
        if not isinstance(row, dict) or not isinstance(row.get("pose"), dict):
            raise AutodesignError("autodesign_current_pose_required")
        reference = _identity(row.get("reference"))
        if reference in components:
            raise AutodesignError("autodesign_component_duplicate")
        if "rotation" not in row["pose"] or "locked" not in row:
            raise AutodesignError("autodesign_pose_and_lock_required")
        components[reference] = row
    raw_pads, raw_nets = problem.get("pads"), problem.get("nets")
    if not isinstance(raw_pads, list) or not raw_pads or not isinstance(raw_nets, list) or not raw_nets:
        raise AutodesignError("autodesign_pad_and_net_inventory_required")
    pads = {}
    for row in raw_pads:
        pad_kind = row.get("kind") if isinstance(row, dict) else None
        if (not isinstance(row, dict) or row.get("shape") != "circle" or
                not isinstance(pad_kind, str) or pad_kind not in {"smd", "tht"}):
            raise AutodesignError("autodesign_circular_smd_pad_required")
        identity, reference = _identity(row.get("id")), _identity(row.get("reference"))
        if identity in pads or reference not in components:
            raise AutodesignError("autodesign_pad_identity_invalid")
        if pad_kind == "smd":
            if row.get("layer") not in layers:
                raise AutodesignError("autodesign_pad_identity_invalid")
            routing_layers = [row["layer"]]
        else:
            if "layer" in row or row.get("plated") is not True:
                raise AutodesignError("autodesign_tht_pad_plating_or_layers_invalid")
            routing_layers = _layers(row.get("layers"), layers)
            if set(routing_layers) != set(layers):
                raise AutodesignError("autodesign_tht_pad_layer_span_incomplete")
        diameter = _number(row.get("diameter_mm"))
        local_x, local_y = _number(row.get("x")), _number(row.get("y"))
        if pad_kind == "tht":
            hole_diameter = _number(row.get("hole_diameter_mm"),
                                    "autodesign_tht_hole_diameter_invalid")
            if hole_diameter <= 0 or hole_diameter >= diameter:
                raise AutodesignError("autodesign_tht_hole_diameter_invalid")
        owner = components[reference]
        if (diameter <= 0 or abs(local_x) + diameter / 2 > _number(owner.get("width")) / 2 or
                abs(local_y) + diameter / 2 > _number(owner.get("height")) / 2):
            raise AutodesignError("autodesign_pad_outside_component_envelope")
        if "net_id" not in row or (row["net_id"] is not None and not isinstance(row["net_id"], str)):
            raise AutodesignError("autodesign_pad_net_unknown")
        pads[identity] = {**row, "kind": pad_kind, "_routing_layers": routing_layers}
    nets, net_ids, used_pads, placement_nets = [], set(), set(), []
    for row in raw_nets:
        if not isinstance(row, dict):
            raise AutodesignError("autodesign_net_invalid")
        identity, endpoints = _identity(row.get("id")), row.get("pad_ids")
        if identity in net_ids:
            raise AutodesignError("autodesign_net_duplicate")
        net_ids.add(identity)
        if (not isinstance(endpoints, list) or len(endpoints) < 2 or
                any(not isinstance(item, str) for item in endpoints) or
                len(set(endpoints)) != len(endpoints) or any(item not in pads for item in endpoints)):
            raise AutodesignError("autodesign_net_terminal_inventory_invalid")
        if any(item in used_pads or pads[item]["net_id"] != identity for item in endpoints):
            raise AutodesignError("autodesign_pad_net_conflict")
        used_pads.update(endpoints)
        _layers(row.get("allowed_layers"), layers)
        if type(row.get("max_vias")) is not int or not 0 <= row["max_vias"] <= 32:
            raise AutodesignError("autodesign_via_budget_required")
        references = sorted({pads[item]["reference"] for item in endpoints})
        if len(references) >= 2:
            placement_nets.append({"name": identity, "components": references})
        nets.append(row)
    if any(row["net_id"] is not None and identity not in used_pads for identity, row in pads.items()):
        raise AutodesignError("autodesign_net_inventory_incomplete")
    if {row["reference"] for row in pads.values()} != set(components):
        raise AutodesignError("autodesign_component_pad_inventory_incomplete")
    placement["nets"] = placement_nets
    obstacles = []
    raw_obstacles = routing.get("obstacles")
    if not isinstance(raw_obstacles, list):
        raise AutodesignError("autodesign_obstacles_required")
    for index, row in enumerate(raw_obstacles + placement.get("keepouts", [])):
        if not isinstance(row, dict):
            raise AutodesignError("autodesign_obstacle_invalid")
        physical_bounds = row.get("bounds_mm")
        if physical_bounds is not None:
            if not isinstance(physical_bounds, dict):
                raise AutodesignError("autodesign_obstacle_invalid")
            bounds = tuple(_number(physical_bounds.get(key))
                           for key in ("min_x", "min_y", "max_x", "max_y"))
            if bounds[0] >= bounds[2] or bounds[1] >= bounds[3]:
                raise AutodesignError("autodesign_obstacle_invalid")
        else:
            x, y = _number(row.get("x")), _number(row.get("y"))
            w, h = _number(row.get("width")), _number(row.get("height"))
            if w <= 0 or h <= 0:
                raise AutodesignError("autodesign_obstacle_invalid")
            bounds = (x, y, Fraction(x) + Fraction(w), Fraction(y) + Fraction(h))
        occupied = _layers(row.get("layers", layers), layers)
        obstacles.append(_rectangle(f"keepout:{index}", bounds, occupied,
                                    origin, pitch, width, height))
    # Boundary strips retain an explicit copper-to-edge margin. Router dilation
    # adds trace/via radii and their own clearances conservatively.
    x, y = Fraction(origin[0]), Fraction(origin[1])
    for index, bounds in enumerate(((x, y, x + edge_fraction, y + height_fraction),
                                    (x + width_fraction - edge_fraction, y,
                                     x + width_fraction, y + height_fraction),
                                    (x, y, x + width_fraction, y + edge_fraction),
                                    (x, y + height_fraction - edge_fraction,
                                     x + width_fraction, y + height_fraction))):
        obstacles.append(_rectangle(f"board-edge:{index}", bounds, layers, origin, pitch, width, height))
    request = {"board": {"width_cells": width, "height_cells": height,
                         "grid_pitch_mm": str(pitch), "layers": list(layers)},
               "rules": deepcopy(routing["rules"]), "obstacles": obstacles}
    return placement, pads, nets, origin, pitch, request


def _transformed_pads(pads, placement, origin, pitch, request):
    poses = {row["reference"]: row for row in placement["placements"]}
    transformed, obstacles = {}, {}
    for identity, pad in pads.items():
        pose = poses[pad["reference"]]
        x, y = _number(pad["x"]), _number(pad["y"])
        rotation = pose["rotation_degrees"]
        x, y = {0: (x, y), 90: (-y, x), 180: (-x, -y), 270: (y, -x)}[rotation]
        x += _number(pose["center"]["x"])
        y += _number(pose["center"]["y"])
        radius = _number(pad["diameter_mm"]) / 2
        board = request["board"]
        transformed[identity] = {
            "id": identity, "reference": pad["reference"],
            "x_mm": str(x), "y_mm": str(y),
            "net_id": pad["net_id"], "diameter_mm": pad["diameter_mm"],
            "x": _grid(x, origin[0], pitch), "y": _grid(y, origin[1], pitch),
            **({"layer": pad["layer"]} if pad["kind"] == "smd" else {
                "kind": "tht", "layers": list(pad["_routing_layers"]),
                "plated": True, "hole_diameter_mm": pad["hole_diameter_mm"],
            }),
        }
        obstacles[identity] = _rectangle(f"pad:{identity}", (x - radius, y - radius, x + radius, y + radius),
                                          pad["_routing_layers"], origin, pitch,
                                          board["width_cells"], board["height_cells"])
    return transformed, obstacles


def _endpoint_layers(pad):
    if "layers" in pad:
        return pad["layers"]
    return [pad["layer"]]


def _minimum_spanning_branches(pad_ids, pads):
    """Build a stable pad-to-pad tree using Manhattan distance on the solver grid."""
    identifiers = sorted(pad_ids)
    connected = {identifiers[0]}
    remaining = set(identifiers[1:])
    branches = []
    while remaining:
        _, first, second = min(
            (abs(pads[left]["x"] - pads[right]["x"]) + abs(pads[left]["y"] - pads[right]["y"]),
             left, right)
            for left in connected for right in remaining
        )
        branches.append((first, second))
        connected.add(second)
        remaining.remove(second)
    return branches


def _branch_obstacles(route, logical_net_id, branch_key, all_layers):
    """Return compact, layer-aware obstacles for a routed branch.

    Collinear path steps are represented by one bounding rectangle and through
    vias block every copper layer. IDs use only the bounded internal branch key,
    never the caller's potentially long logical net ID.
    """
    points = route["path"]
    obstacles = []
    run_start = run_end = None
    run_direction = None
    run_layer = None

    def flush_run():
        nonlocal run_start, run_end, run_direction, run_layer
        if run_start is not None:
            index = len(obstacles)
            obstacles.append((logical_net_id, {
                "id": f"route:{branch_key}:s:{index}",
                "min_x": min(run_start["x"], run_end["x"]),
                "max_x": max(run_start["x"], run_end["x"]),
                "min_y": min(run_start["y"], run_end["y"]),
                "max_y": max(run_start["y"], run_end["y"]),
                "layers": [run_layer],
            }))
        run_start = run_end = run_direction = run_layer = None

    for first, second in zip(points, points[1:]):
        if first["layer"] != second["layer"]:
            flush_run()
            index = len(obstacles)
            obstacles.append((logical_net_id, {
                "id": f"route:{branch_key}:v:{index}",
                "min_x": first["x"], "max_x": first["x"],
                "min_y": first["y"], "max_y": first["y"],
                "layers": list(all_layers),
            }))
            continue
        direction = (second["x"] - first["x"], second["y"] - first["y"])
        if run_start is None:
            run_start, run_end, run_direction, run_layer = first, second, direction, first["layer"]
        elif direction == run_direction and first["layer"] == run_layer:
            run_end = second
        else:
            flush_run()
            run_start, run_end, run_direction, run_layer = first, second, direction, first["layer"]
    flush_run()
    return obstacles


def _verify_terminal_trees(nets, routes):
    checks = []
    for net in nets:
        pad_ids = sorted(net["pad_ids"])
        adjacency = {pad_id: set() for pad_id in pad_ids}
        branch_count = 0
        for route in routes:
            if route["net_id"] != net["id"] or route["status"] != "routed":
                continue
            first, second = route["branch_pad_ids"]
            adjacency[first].add(second)
            adjacency[second].add(first)
            branch_count += 1
        reached = {pad_ids[0]}
        frontier = [pad_ids[0]]
        while frontier:
            for neighbor in adjacency[frontier.pop()]:
                if neighbor not in reached:
                    reached.add(neighbor)
                    frontier.append(neighbor)
        connected = branch_count == len(pad_ids) - 1 and reached == set(pad_ids)
        checks.append({"net_id": net["id"], "status": "pass" if connected else "partial",
                       "terminal_count": len(pad_ids), "routed_branch_count": branch_count,
                       "required_branch_count": len(pad_ids) - 1})
    return checks


def _route_layout(pads, nets, request, pad_obstacles):
    if all(len(row["pad_ids"]) == 2 for row in nets):
        stable_nets = sorted(nets, key=lambda item: item["id"])
        constrained_nets = sorted(nets, key=lambda item: (
            len(item["allowed_layers"]), item["max_vias"],
            -sum(abs(pads[item["pad_ids"][0]][axis] - pads[item["pad_ids"][1]][axis])
                 for axis in ("x", "y")), item["id"]))
        order_specs = [("stable_net_id", stable_nets), ("constraint_first", constrained_nets)]
        if len(nets) <= 12:
            longest_nets = sorted(nets, key=lambda item: (
                -sum(abs(pads[item["pad_ids"][0]][axis] - pads[item["pad_ids"][1]][axis])
                     for axis in ("x", "y")), item["id"]))
            order_specs.append(("longest_first", longest_nets))

        attempts = []
        candidates = []
        route_cache = {}
        for order_name, ordered_nets in order_specs:
            net_ids = tuple(row["id"] for row in ordered_nets)
            if net_ids not in route_cache:
                route_cache[net_ids] = _route_layout_two_terminal(
                    pads, ordered_nets, request, pad_obstacles, routing_order=order_name)
            result = deepcopy(route_cache[net_ids])
            result["routing_order"] = order_name
            result["net_ids"] = list(net_ids)
            candidates.append(result)
            verification = result["independent_verification"]
            summary = result["summary"]
            attempts.append({
                "order": order_name,
                "net_ids": list(result["net_ids"]),
                "status": verification["status"],
                "eligible": result["eligible"],
                "routed_nets": summary["routed_nets"],
                "via_count": summary["via_count"],
                "length_mm_estimate": summary["length_mm_estimate"],
            })

        passing_index = min(
            (index for index, result in enumerate(attempts)
             if result["eligible"] and result["status"] == "pass"),
            key=lambda index: (attempts[index]["via_count"],
                               Decimal(attempts[index]["length_mm_estimate"]), index),
            default=None,
        )
        for index, attempt in enumerate(attempts):
            attempt["selected"] = index == passing_index
        chosen_index = 0 if passing_index is None else passing_index
        chosen = candidates[chosen_index]
        chosen["routing_order_trials"] = attempts
        chosen["selected_routing_order"] = (
            None if passing_index is None else attempts[passing_index]["order"])
        chosen["routing_selection_status"] = (
            "no_independently_verified_candidate" if passing_index is None else "verified_candidate_selected")
        return chosen
    return _route_layout_terminal_trees(pads, nets, request, pad_obstacles)


def _route_layout_two_terminal(pads, nets, request, pad_obstacles, routing_order="stable_net_id"):
    source_nets = []
    for row in nets:
        endpoints = [pads[identity] for identity in row["pad_ids"]]
        source_nets.append({"id": row["id"], "start": {"x": endpoints[0]["x"], "y": endpoints[0]["y"],
                                                   "layers": _endpoint_layers(endpoints[0])},
                            "end": {"x": endpoints[1]["x"], "y": endpoints[1]["y"],
                                    "layers": _endpoint_layers(endpoints[1])},
                            "allowed_layers": list(row["allowed_layers"]), "max_vias": row["max_vias"]})
    routes, checks, routed_obstacles = [], [], []
    terminals_by_net = {row["id"]: set(row["pad_ids"]) for row in nets}
    obstacle_limit_exceeded = False
    for index, net in enumerate(source_nets):
        obstacles = [*request["obstacles"],
                     *(obstacle for owner, obstacle in routed_obstacles if owner != net["id"]),
                     *(obstacle for identity, obstacle in pad_obstacles.items()
                       if identity not in terminals_by_net[net["id"]])]
        if len(obstacles) > MAX_OBSTACLES:
            obstacle_limit_exceeded = True
            route = {"net_id": net["id"], "status": "unrouted", "path": [], "vias": [], "cost": None}
            check = {"status": "fail", "diagnostics": [{
                "code": "routing_obstacle_limit_exceeded", "observed": len(obstacles),
                "limit": MAX_OBSTACLES,
            }]}
        else:
            payload = {**request, "obstacles": obstacles, "nets": [net]}
            result = route_board(payload)
            check = verify_route_candidate(payload, result)
            route = result["routes"][0]
        checks.append(check)
        routes.append(route)
        if check["status"] == "pass" and route["status"] == "routed":
            routed_obstacles.extend(
                _branch_obstacles(route, net["id"], f"autodesign-net-{index}",
                                  request["board"]["layers"]))
    combined = {"routes": routes}
    if obstacle_limit_exceeded:
        verification = {
            "status": "fail",
            "diagnostics": [diagnostic for check in checks
                            for diagnostic in check.get("diagnostics", [])],
            "checked_route_count": len(routes),
            "routed_count": sum(route["status"] == "routed" for route in routes),
            "unrouted_count": sum(route["status"] == "unrouted" for route in routes),
            "congested_count": sum(route["status"] == "congested" for route in routes),
            "native_drc": "not_performed",
            "electrical_connectivity": "not_performed",
            "manufacturing_validation": "not_performed",
        }
    else:
        verification = verify_route_candidate({**request, "nets": source_nets}, combined)
    eligible = verification["status"] == "pass" and all(check["status"] == "pass" for check in checks)
    return {"routes": routes, "independent_verification": verification,
            "pad_obstacle_verification": checks, "eligible": eligible,
            "summary": {"total_nets": len(routes), "routed_nets": sum(row["status"] == "routed" for row in routes),
                        "via_count": sum(len(row["vias"]) for row in routes),
                        "length_mm_estimate": str(sum((Decimal(row["cost"]["length_mm_estimate"])
                                                       for row in routes if row["cost"]), Decimal(0))),
                        "bend_count": sum((row.get("cost") or {}).get("bend_count", 0)
                                              for row in routes),
                        "negotiated_congestion_penalty": sum(
                            (row.get("cost") or {}).get("negotiated_congestion_penalty", 0)
                            for row in routes)}}


def _terminal_tree_route_orders(branch_specs, nets_by_id):
    stable = sorted(branch_specs, key=lambda item: item["internal_index"])

    def distance(branch):
        start, end = branch["start"], branch["end"]
        return abs(start["x"] - end["x"]) + abs(start["y"] - end["y"])

    def layer_change(branch):
        return int(branch["start"]["layers"] != branch["end"]["layers"])

    constraint_first = sorted(stable, key=lambda item: (
        -layer_change(item), len(item["allowed_layers"]),
        nets_by_id[item["logical_net_id"]]["max_vias"], -distance(item), item["internal_index"]))
    orders = [("stable_internal_index", stable), ("constraint_first", constraint_first)]
    if len(branch_specs) <= 8:
        orders.append(("longest_first", sorted(
            stable, key=lambda item: (-distance(item), item["internal_index"]))))

    result = []
    seen = set()
    for name, order in orders:
        indices = tuple(item["internal_index"] for item in order)
        if indices not in seen:
            result.append((name, indices))
            seen.add(indices)
    return result


def _route_terminal_tree_attempt(pads, nets_by_id, branch_specs, order_indices, request, pad_obstacles):
    routes, checks, routed_obstacles = [], [], []
    via_count_by_net = {net_id: 0 for net_id in nets_by_id}
    branches_by_index = {row["internal_index"]: row for row in branch_specs}
    if (len(order_indices) != len(branch_specs) or len(branches_by_index) != len(branch_specs)
            or set(order_indices) != branches_by_index.keys()):
        raise AutodesignError("autodesign_branch_order_invalid")
    grid_routes = []
    for execution_index, branch_index in enumerate(order_indices):
        branch = branches_by_index[branch_index]
        logical_id = branch["logical_net_id"]
        logical_net = nets_by_id[logical_id]
        remaining_vias = max(0, logical_net["max_vias"] - via_count_by_net[logical_id])
        branch_net = {key: value for key, value in branch.items()
                      if key not in {"internal_index", "logical_net_id", "branch_index", "branch_pad_ids"}}
        branch_net["max_vias"] = remaining_vias
        obstacles = [
            *request["obstacles"],
            *(obstacle for owner, obstacle in routed_obstacles if owner != logical_id),
            *(obstacle for identity, obstacle in pad_obstacles.items()
              if pads[identity]["net_id"] != logical_id),
        ]
        if len(obstacles) > MAX_OBSTACLES:
            route = {"net_id": branch_net["id"], "status": "unrouted", "path": [], "vias": [], "cost": None}
            check = {"status": "fail", "diagnostics": [{
                "code": "routing_obstacle_limit_exceeded", "observed": len(obstacles),
                "limit": MAX_OBSTACLES,
            }]}
        else:
            payload = {**request, "obstacles": obstacles, "nets": [branch_net]}
            result = route_board(payload)
            check = verify_route_candidate(payload, result)
            route = dict(result["routes"][0])
        grid_routes.append(route)
        route = {**route, "net_id": logical_id, "branch_index": branch["branch_index"],
                 "branch_pad_ids": list(branch["branch_pad_ids"])}
        routes.append(route)
        generated_vias = len(route.get("vias", []))
        via_count_by_net[logical_id] += generated_vias
        branch_diagnostics = [{**diagnostic, "net_id": logical_id}
                              for diagnostic in check.get("diagnostics", [])]
        if via_count_by_net[logical_id] > logical_net["max_vias"]:
            branch_diagnostics.append({"code": "logical_net_via_budget_exceeded",
                                       "net_id": logical_id,
                                       "observed": via_count_by_net[logical_id],
                                       "limit": logical_net["max_vias"]})
            check["status"] = "fail"
        checks.append({"net_id": logical_id, "branch_index": branch["branch_index"],
                       "status": check["status"], "diagnostics": branch_diagnostics,
                       "execution_index": execution_index})
        if check["status"] == "pass" and route["status"] == "routed":
            routed_obstacles.extend(
                _branch_obstacles(route, logical_id, branch["id"],
                                  request["board"]["layers"]))

    owners = {branch["id"]: branch["logical_net_id"] for branch in branch_specs}
    combined = verify_route_candidate({**request, "nets": branch_specs}, {"routes": grid_routes},
                                      branch_owners=owners)
    nets = list(nets_by_id.values())
    terminal_trees = _verify_terminal_trees(nets, routes)
    branch_statuses = [row["status"] for row in routes]
    verification_statuses = [combined["status"], *(item["status"] for item in checks)]
    diagnostics = [diagnostic for item in checks for diagnostic in item["diagnostics"]]
    for diagnostic in combined["diagnostics"]:
        if diagnostic.get("net_id") in owners:
            diagnostic = {**diagnostic, "net_id": owners[diagnostic["net_id"]]}
        diagnostics.append(diagnostic)
    diagnostics.extend({"code": "logical_net_terminal_tree_incomplete", "net_id": row["net_id"]}
                       for row in terminal_trees if row["status"] != "pass")
    if "fail" in verification_statuses:
        verification_status = "fail"
    elif "unknown" in verification_statuses:
        verification_status = "unknown"
    elif all(status == "pass" for status in verification_statuses) and all(
            item == "routed" for item in branch_statuses) and all(
            row["status"] == "pass" for row in terminal_trees) and not diagnostics:
        verification_status = "pass"
    else:
        verification_status = "partial"

    routed_branches = sum(row["status"] == "routed" for row in routes)
    verification = {
        "status": verification_status,
        "combined_grid_status": combined["status"],
        "diagnostics": diagnostics,
        "checked_route_count": len(routes),
        "routed_count": routed_branches,
        "unrouted_count": sum(row["status"] == "unrouted" for row in routes),
        "congested_count": sum(row["status"] == "congested" for row in routes),
        "logical_terminal_tree": "pass" if all(row["status"] == "pass" for row in terminal_trees) else "partial",
        "native_drc": "not_performed",
        "electrical_connectivity": "not_performed",
        "manufacturing_validation": "not_performed",
    }
    return {
        "routes": routes,
        "independent_verification": verification,
        "pad_obstacle_verification": checks,
        "terminal_tree_verification": terminal_trees,
        "eligible": verification_status == "pass",
        "branch_indices": list(order_indices),
        "summary": {
            "total_nets": len(nets),
            "routed_nets": sum(row["status"] == "pass" for row in terminal_trees),
            "total_branches": len(branch_specs),
            "routed_branches": routed_branches,
            "via_count": sum(len(row.get("vias", [])) for row in routes),
            "length_mm_estimate": str(sum((Decimal(row["cost"]["length_mm_estimate"])
                                             for row in routes if row.get("cost")), Decimal(0))),
            "bend_count": sum((row.get("cost") or {}).get("bend_count", 0)
                                  for row in routes),
            "negotiated_congestion_penalty": sum(
                (row.get("cost") or {}).get("negotiated_congestion_penalty", 0)
                for row in routes),
        },
    }


def _route_layout_terminal_trees(pads, nets, request, pad_obstacles):
    branch_specs = []
    internal_index = 0
    for logical_net in sorted(nets, key=lambda item: item["id"]):
        for branch_index, (first_id, second_id) in enumerate(
                _minimum_spanning_branches(logical_net["pad_ids"], pads)):
            first, second = pads[first_id], pads[second_id]
            branch_specs.append({
                "id": f"autodesign-branch-{internal_index}",
                "internal_index": internal_index,
                "logical_net_id": logical_net["id"],
                "branch_index": branch_index,
                "branch_pad_ids": [first_id, second_id],
                "start": {"x": first["x"], "y": first["y"],
                            "layers": _endpoint_layers(first)},
                "end": {"x": second["x"], "y": second["y"],
                          "layers": _endpoint_layers(second)},
                "allowed_layers": list(logical_net["allowed_layers"]),
                "max_vias": logical_net["max_vias"],
            })
            internal_index += 1

    nets_by_id = {row["id"]: row for row in nets}
    attempts = []
    candidates = []
    cache = {}
    for order_name, order_indices in _terminal_tree_route_orders(branch_specs, nets_by_id):
        if order_indices not in cache:
            cache[order_indices] = _route_terminal_tree_attempt(
                pads, nets_by_id, branch_specs, order_indices, request, pad_obstacles)
        result = deepcopy(cache[order_indices])
        result["routing_order"] = order_name
        candidates.append(result)
        verification = result["independent_verification"]
        summary = result["summary"]
        attempts.append({
            "order": order_name,
            "branch_indices": list(order_indices),
            "status": verification["status"],
            "eligible": result["eligible"],
            "independent_verification": deepcopy(verification),
            "pad_obstacle_verification": deepcopy(result["pad_obstacle_verification"]),
            "terminal_tree_verification": deepcopy(result["terminal_tree_verification"]),
            "routed_branches": summary["routed_branches"],
            "via_count": summary["via_count"],
            "length_mm_estimate": summary["length_mm_estimate"],
        })

    passing_index = min(
        (index for index, result in enumerate(attempts)
         if result["eligible"] and result["status"] == "pass"),
        key=lambda index: (attempts[index]["via_count"],
                           Decimal(attempts[index]["length_mm_estimate"]), index),
        default=None,
    )
    for index, attempt in enumerate(attempts):
        attempt["selected"] = index == passing_index
    chosen_index = 0 if passing_index is None else passing_index
    chosen = candidates[chosen_index]
    chosen["routing_order_trials"] = attempts
    chosen["selected_routing_order"] = (
        None if passing_index is None else attempts[passing_index]["order"])
    chosen["routing_selection_status"] = (
        "no_independently_verified_candidate" if passing_index is None else "verified_candidate_selected")
    return chosen


def _track_vector(start: dict, end: dict) -> tuple[Decimal, Decimal] | None:
    """Return a finite track vector, or None when endpoint geometry is unknown."""
    if not isinstance(start, dict) or not isinstance(end, dict):
        return None
    try:
        x1, y1 = Decimal(str(start["x"])), Decimal(str(start["y"]))
        x2, y2 = Decimal(str(end["x"])), Decimal(str(end["y"]))
    except (KeyError, InvalidOperation, TypeError, ValueError):
        return None
    if not all(value.is_finite() for value in (x1, y1, x2, y2)):
        return None
    return x2 - x1, y2 - y1


def _can_merge_track_segments(first: dict, second: dict) -> bool:
    """Prove exact continuity and a shared forward line before compression."""
    if first.get("type") != "track.create" or second.get("type") != "track.create":
        return False
    if first.get("end_mm") != second.get("start_mm"):
        return False
    if {key: value for key, value in first.items() if key not in {"start_mm", "end_mm"}} != \
            {key: value for key, value in second.items() if key not in {"start_mm", "end_mm"}}:
        return False
    first_vector = _track_vector(first.get("start_mm"), first.get("end_mm"))
    second_vector = _track_vector(second.get("start_mm"), second.get("end_mm"))
    if first_vector is None or second_vector is None:
        return False
    dx1, dy1 = first_vector
    dx2, dy2 = second_vector
    # A zero-length or reversing segment is not safe to absorb into its neighbor.
    return dx1 * dy2 - dy1 * dx2 == 0 and dx1 * dx2 + dy1 * dy2 > 0


def _compress_track_operations(operations: list[dict]) -> list[dict]:
    """Merge adjacent, forward-collinear tracks without changing copper geometry.

    Non-track operations (including vias), bends, gaps, and metadata differences
    remain untouched. Callers scope each list to one route branch.
    """
    compressed: list[dict] = []
    for operation in operations:
        if compressed and _can_merge_track_segments(compressed[-1], operation):
            merged = dict(compressed[-1])
            merged["end_mm"] = operation["end_mm"]
            compressed[-1] = merged
        else:
            compressed.append(dict(operation))
    return compressed


def _operations(placement, routing, origin, pitch, rules):
    operations = [{"type": "component.pose", "reference": row["reference"], "center": row["center"],
                   "rotation_degrees": row["rotation_degrees"]}
                  for row in placement["placements"] if not row["locked"]]
    for route in routing["routes"]:
        route_operations = []
        for first, second in zip(route["path"], route["path"][1:]):
            start = {"x": str(origin[0] + first["x"] * pitch), "y": str(origin[1] + first["y"] * pitch)}
            end = {"x": str(origin[0] + second["x"] * pitch), "y": str(origin[1] + second["y"] * pitch)}
            if first["layer"] == second["layer"]:
                route_operations.append({"type": "track.create", "net_id": route["net_id"],
                                         "layer": first["layer"], "start_mm": start, "end_mm": end,
                                         "width_mm": rules["trace_width_mm"]})
            else:
                route_operations.append({"type": "via.candidate", "net_id": route["net_id"],
                                         "center_mm": start, "from_layer": first["layer"],
                                         "to_layer": second["layer"],
                                         "via_type": "through",
                                         "diameter_mm": rules["via_diameter_mm"],
                                         "drill_mm": rules.get("via_drill_mm")})
        operations.extend(_compress_track_operations(route_operations))
    return operations


def _objective_values(candidate: dict) -> dict[str, Decimal]:
    routing = candidate["routing"]["summary"]
    placement = candidate["placement_objectives"]
    return {
        "via_count": Decimal(routing["via_count"]),
        "route_length_mm": Decimal(routing["length_mm_estimate"]),
        "route_bend_count": Decimal(routing.get("bend_count", 0)),
        "negotiated_congestion_penalty": Decimal(routing.get("negotiated_congestion_penalty", 0)),
        "hpwl": Decimal(placement["hpwl"]),
        "functional_group_spread": Decimal(placement["functional_group_spread"]),
        "movement_from_current": Decimal(placement["movement_from_current"]),
        "placement_spread": Decimal(placement["placement_spread"]),
    }


def _pareto_minimax_regrets(objective_values: dict[str, dict[str, Decimal]],
                            candidate_ids: list[str]) -> tuple[dict[str, dict[str, Decimal]], dict[str, dict[str, Decimal]]]:
    objectives = tuple(next(iter(objective_values.values()))) if objective_values else ()
    ranges = {name: (min(objective_values[identity][name] for identity in candidate_ids),
                     max(objective_values[identity][name] for identity in candidate_ids))
              for name in objectives}
    regrets = {}
    for identity in candidate_ids:
        regrets[identity] = {}
        for name, (best, worst) in ranges.items():
            span = worst - best
            regrets[identity][name] = (objective_values[identity][name] - best) / span if span else Decimal(0)
    return ranges, regrets


def _dominates(left: dict[str, Decimal], right: dict[str, Decimal]) -> bool:
    """Return true when every design objective is no worse and one is better."""
    return all(left[name] <= right[name] for name in left) and any(
        left[name] < right[name] for name in left
    )


def run_autodesign(problem: dict) -> dict:
    """Place components, transform their pads, route and select a grid-legal plan.

    Geometric facts are caller-supplied, not authenticated EDA observations.
    Operations are data-only candidates. Missing via drills and native mapping
    deliberately keep this result non-executable by any real EDA adapter.
    """
    placement_problem, pads, nets, origin, pitch, request = _prepare(problem)
    placements = generate_placement_candidates(placement_problem)
    candidates = []
    for row in placements["candidates"]:
        try:
            transformed, obstacles = _transformed_pads(pads, row["candidate"], origin, pitch, request)
        except AutodesignError as error:
            if str(error) != "autodesign_pad_off_grid":
                raise
            candidates.append({"placement_candidate_id": row["candidate_id"], "eligible": False,
                               "reason": "autodesign_pad_off_grid", "pareto_optimal": False})
            continue
        routed = _route_layout(transformed, nets, request, obstacles)
        candidates.append({"placement_candidate_id": row["candidate_id"], "eligible": routed["eligible"],
                           "placement": row["candidate"], "placement_objectives": row["raw_objectives"],
                           "pads": list(transformed.values()), "routing": routed, "pareto_optimal": False})
    eligible = [row for row in candidates if row["eligible"]]
    objective_values = {row["placement_candidate_id"]: _objective_values(row) for row in eligible}
    pareto = [row for row in eligible if not any(
        other["placement_candidate_id"] != row["placement_candidate_id"] and
        _dominates(objective_values[other["placement_candidate_id"]],
                   objective_values[row["placement_candidate_id"]])
        for other in eligible
    )]
    pareto_ids = {row["placement_candidate_id"] for row in pareto}
    for row in eligible:
        row["pareto_optimal"] = row["placement_candidate_id"] in pareto_ids
    frontier_ids = sorted(pareto_ids)
    objective_ranges, objective_regrets = _pareto_minimax_regrets(objective_values, frontier_ids)

    def selection_key(identity: str):
        regrets = objective_regrets[identity]
        return (max(regrets.values(), default=Decimal(0)), sum(regrets.values(), Decimal(0)), identity)

    ranked_frontier_ids = sorted(frontier_ids, key=selection_key)
    selected_id = ranked_frontier_ids[0] if ranked_frontier_ids else None
    selected_row = next((row for row in eligible if row["placement_candidate_id"] == selected_id), None)
    selected = deepcopy(selected_row) if selected_row is not None else None
    if selected is not None:
        selected["operations"] = _operations(selected["placement"], selected["routing"], origin, pitch, request["rules"])
    chosen = ({"layout_candidate_id": selected["placement_candidate_id"],
               "routing_status": "routed" if selected["routing"]["summary"]["routed_nets"] ==
               selected["routing"]["summary"]["total_nets"] else "partial",
               "independent_verification_status": selected["routing"]["independent_verification"]["status"]}
              if selected is not None else None)
    selection = {
        "policy": "pareto_minimax_normalized_regret/1",
        "objectives": list(next(iter(objective_values.values())).keys()) if objective_values else [],
        "objective_ranges": {name: {"best": str(bounds[0]), "worst": str(bounds[1])}
                              for name, bounds in objective_ranges.items()},
        "ranked_frontier": [{
            "candidate_id": identity,
            "max_normalized_regret": str(max(objective_regrets[identity].values(), default=Decimal(0))),
            "sum_normalized_regret": str(sum(objective_regrets[identity].values(), Decimal(0))),
            "normalized_regrets": {name: str(value) for name, value in objective_regrets[identity].items()},
        } for identity in ranked_frontier_ids],
        "selected_candidate_id": selected_id,
    }
    return {"schema": "pcb-agent-autodesign/1", "status": "candidate" if selected else "infeasible",
            "candidate_only": True, "candidate_count": len(candidates), "eligible_candidate_count": len(eligible),
            "chosen": chosen, "selected": selected, "candidates": candidates,
            "pareto_candidate_ids": [row["placement_candidate_id"] for row in candidates
                                     if row["placement_candidate_id"] in pareto_ids],
            "selection": selection,
            "eda_access": False, "design_writes": 0,
            "eda_written": False, "drc_verified": False, "manufacturing_verified": False,
            "limitations": ["Explicit empty rectangular mm board and circular single-layer SMD pads only.",
                            "Multi-terminal nets use deterministic Manhattan spanning-tree branches; this is a grid candidate, not a native connection proof.",
                            "Quarter-turns are counterclockwise around component centers; mirrored components are unsupported.",
                            "Routing uses conservative pad rectangles and bounded order trials; it may reject routable boards.",
                            "Grid checks do not prove native DRC, connected copper, stackup, via drilling or manufacturing.",
                            "Typed operations are candidates without host identity binding or native object mapping; they are not executable."]}
