"""Independent structural and conservative grid-clearance checks for routes.

This verifier does not reuse the router's A* state or occupancy calculation.
It checks a returned candidate against the same explicit grid request and
reports algorithmic evidence only; native DRC and copper connectivity remain
outside its scope.
"""
from __future__ import annotations

from decimal import Decimal, ROUND_CEILING
from typing import Any


def _decimal(value: Any) -> Decimal | None:
    if isinstance(value, bool) or not isinstance(value, (str, int, Decimal)):
        return None
    try:
        result = Decimal(str(value))
    except Exception:
        return None
    return result if result.is_finite() else None


def _radius_cells(distance: Decimal, pitch: Decimal) -> int:
    if distance <= 0:
        return 0
    return int((distance / pitch).to_integral_value(rounding=ROUND_CEILING))


def verify_route_candidate(request: dict, candidate: dict) -> dict:
    """Check route path integrity, layer/via use and conservative grid clearance.

    A ``pass`` means only that this independent verifier found no violation in
    the explicit grid model. It never means EDA DRC, electrical continuity, or
    manufacturing validation passed.
    """
    diagnostics: list[dict[str, str]] = []
    if not isinstance(request, dict) or not isinstance(candidate, dict):
        return {"status": "unknown", "diagnostics": [{"code": "input_object_required"}],
                "native_drc": "not_performed", "electrical_connectivity": "not_performed"}
    board, rules = request.get("board"), request.get("rules")
    if not isinstance(board, dict) or not isinstance(rules, dict):
        return {"status": "unknown", "diagnostics": [{"code": "board_and_rules_required"}],
                "native_drc": "not_performed", "electrical_connectivity": "not_performed"}
    width, height = board.get("width_cells"), board.get("height_cells")
    pitch = _decimal(board.get("grid_pitch_mm"))
    layers, raw_nets, raw_obstacles = board.get("layers"), request.get("nets"), request.get("obstacles")
    via_diameter = _decimal(rules.get("via_diameter_mm"))
    via_clearance = _decimal(rules.get("via_clearance_mm"))
    default_width = _decimal(rules.get("trace_width_mm"))
    default_clearance = _decimal(rules.get("clearance_mm"))
    if (type(width) is not int or type(height) is not int or width < 1 or height < 1 or
            pitch is None or pitch <= 0 or not isinstance(layers, list) or not layers or
            not isinstance(raw_nets, list) or not isinstance(raw_obstacles, list) or
            via_diameter is None or via_clearance is None or default_width is None or
            default_clearance is None):
        return {"status": "unknown", "diagnostics": [{"code": "verification_facts_incomplete"}],
                "native_drc": "not_performed", "electrical_connectivity": "not_performed"}

    source_nets = {row.get("id"): row for row in raw_nets if isinstance(row, dict) and isinstance(row.get("id"), str)}
    result_rows = candidate.get("routes")
    if not isinstance(result_rows, list) or len(source_nets) != len(raw_nets):
        return {"status": "unknown", "diagnostics": [{"code": "route_or_net_inventory_invalid"}],
                "native_drc": "not_performed", "electrical_connectivity": "not_performed"}

    obstacles: list[tuple[int, int, int, int, set[str]]] = []
    for row in raw_obstacles:
        if not isinstance(row, dict):
            diagnostics.append({"code": "obstacle_invalid"})
            continue
        try:
            x0, y0, x1, y1 = (row[key] for key in ("min_x", "min_y", "max_x", "max_y"))
            occupied = set(row["layers"])
        except (KeyError, TypeError):
            diagnostics.append({"code": "obstacle_invalid"})
            continue
        if any(type(item) is not int for item in (x0, y0, x1, y1)) or not occupied <= set(layers):
            diagnostics.append({"code": "obstacle_invalid"})
            continue
        obstacles.append((x0, y0, x1, y1, occupied))

    route_by_net: dict[str, dict] = {}
    unrouted = congested = 0
    for row in result_rows:
        if not isinstance(row, dict) or row.get("net_id") not in source_nets or row["net_id"] in route_by_net:
            diagnostics.append({"code": "route_identity_invalid"})
            continue
        route_by_net[row["net_id"]] = row
        state = row.get("status")
        if state == "unrouted":
            unrouted += 1
            continue
        if state == "congested":
            congested += 1
        elif state != "routed":
            diagnostics.append({"code": "route_status_invalid"})
            continue
        source = source_nets[row["net_id"]]
        path = row.get("path")
        allowed = source.get("allowed_layers")
        start, end = source.get("start"), source.get("end")
        if not isinstance(path, list) or not path or not isinstance(allowed, list) or \
                not isinstance(start, dict) or not isinstance(end, dict):
            diagnostics.append({"code": "route_path_or_endpoint_missing", "net_id": row["net_id"]})
            continue
        points = []
        for point in path:
            if (not isinstance(point, dict) or type(point.get("x")) is not int or
                    type(point.get("y")) is not int or point.get("layer") not in allowed or
                    not 0 <= point["x"] < width or not 0 <= point["y"] < height):
                diagnostics.append({"code": "route_point_invalid", "net_id": row["net_id"]})
                points = []
                break
            points.append((point["x"], point["y"], point["layer"]))
        if not points:
            continue
        if (points[0][0], points[0][1]) != (start.get("x"), start.get("y")) or \
                (points[-1][0], points[-1][1]) != (end.get("x"), end.get("y")) or \
                points[0][2] not in start.get("layers", []) or points[-1][2] not in end.get("layers", []):
            diagnostics.append({"code": "route_endpoint_mismatch", "net_id": row["net_id"]})
        actual_vias = []
        for previous, current in zip(points, points[1:]):
            dx, dy = current[0] - previous[0], current[1] - previous[1]
            if previous[2] == current[2]:
                if (dx == 0 and dy == 0) or abs(dx) > 1 or abs(dy) > 1:
                    diagnostics.append({"code": "route_step_invalid", "net_id": row["net_id"]})
                    break
            elif dx != 0 or dy != 0 or previous[2] not in allowed or current[2] not in allowed:
                diagnostics.append({"code": "route_layer_transition_invalid", "net_id": row["net_id"]})
                break
            else:
                actual_vias.append({"x": current[0], "y": current[1],
                                    "from_layer": previous[2], "to_layer": current[2]})
        via_limit = source.get("max_vias", 4)
        reported_vias = row.get("vias")
        if (type(via_limit) is not int or len(actual_vias) > via_limit or
                reported_vias != actual_vias):
            diagnostics.append({"code": "route_via_budget_or_inventory_invalid", "net_id": row["net_id"]})

        trace_width = _decimal(source.get("trace_width_mm", default_width))
        clearance = _decimal(source.get("clearance_mm", default_clearance))
        if trace_width is None or clearance is None or trace_width <= 0 or clearance < 0:
            diagnostics.append({"code": "route_rule_value_invalid", "net_id": row["net_id"]})
            continue
        radius = _radius_cells(trace_width / 2 + clearance, pitch)
        for x, y, layer in points:
            if any(layer in obstacle_layers and
                   min_x - radius <= x <= max_x + radius and min_y - radius <= y <= max_y + radius
                   for min_x, min_y, max_x, max_y, obstacle_layers in obstacles):
                diagnostics.append({"code": "route_obstacle_clearance_violation", "net_id": row["net_id"]})
                break
        for previous, current in zip(points, points[1:]):
            if previous[2] == current[2] and previous[0] != current[0] and previous[1] != current[1]:
                for cx, cy in ((previous[0], current[1]), (current[0], previous[1])):
                    if any(previous[2] in obstacle_layers and
                           min_x - radius <= cx <= max_x + radius and min_y - radius <= cy <= max_y + radius
                           for min_x, min_y, max_x, max_y, obstacle_layers in obstacles):
                        diagnostics.append({"code": "route_diagonal_corner_cut", "net_id": row["net_id"]})
                        break

    if set(route_by_net) != set(source_nets):
        diagnostics.append({"code": "route_coverage_incomplete"})
    # Verify obstacle and inter-net spacing using a local grid neighborhood.
    occupied: dict[tuple[int, int, str], list[tuple[str, Decimal]]] = {}
    for net_id, row in route_by_net.items():
        if row.get("status") not in {"routed", "congested"} or not isinstance(row.get("path"), list):
            continue
        source = source_nets[net_id]
        trace_width = _decimal(source.get("trace_width_mm", default_width))
        clearance = _decimal(source.get("clearance_mm", default_clearance))
        if trace_width is None or clearance is None:
            continue
        trace_radius_mm = trace_width / 2 + clearance
        via_radius_mm = via_diameter / 2 + via_clearance
        via_rows = row.get("vias") if isinstance(row.get("vias"), list) else []
        occupied_points = [(point, trace_radius_mm) for point in row["path"] if isinstance(point, dict)]
        for via in via_rows:
            if not isinstance(via, dict):
                continue
            for via_layer in (via.get("from_layer"), via.get("to_layer")):
                occupied_points.append(({"x": via.get("x"), "y": via.get("y"), "layer": via_layer},
                                        via_radius_mm))
        for point, radius_mm in occupied_points:
            if not isinstance(point, dict) or type(point.get("x")) is not int or type(point.get("y")) is not int:
                continue
            x, y, layer = point["x"], point["y"], point.get("layer")
            radius = _radius_cells(radius_mm, pitch)
            if any(layer in obstacle_layers and
                   min_x - radius <= x <= max_x + radius and min_y - radius <= y <= max_y + radius
                   for min_x, min_y, max_x, max_y, obstacle_layers in obstacles):
                diagnostics.append({"code": "route_obstacle_clearance_violation", "net_id": net_id})
            probe = _radius_cells(radius_mm * 2, pitch)
            violation = False
            for cy in range(y - probe, y + probe + 1):
                for cx in range(x - probe, x + probe + 1):
                    for owner, other_radius in occupied.get((cx, cy, layer), ()):
                        dx, dy = Decimal(cx - x) * pitch, Decimal(cy - y) * pitch
                        if owner != net_id and dx * dx + dy * dy < (radius_mm + other_radius) ** 2:
                            diagnostics.append({"code": "route_net_clearance_violation", "net_id": net_id})
                            violation = True
                            break
                    if violation:
                        break
                if violation:
                    break
            occupied.setdefault((x, y, layer), []).append((net_id, radius_mm))

    if diagnostics:
        status = "fail"
    elif unrouted or congested:
        status = "partial"
    else:
        status = "pass"
    return {
        "status": status,
        "diagnostics": diagnostics,
        "checked_route_count": len(route_by_net),
        "routed_count": len(result_rows) - unrouted - congested,
        "unrouted_count": unrouted,
        "congested_count": congested,
        "native_drc": "not_performed",
        "electrical_connectivity": "not_performed",
        "manufacturing_validation": "not_performed",
    }
