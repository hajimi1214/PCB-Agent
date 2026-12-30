"""Independent structural and continuous grid-clearance checks for routes.

This verifier does not reuse the router's A* state or occupancy calculation.
It checks a returned candidate against the same explicit grid request and
reports algorithmic evidence only; native DRC and copper connectivity remain
outside its scope.
"""
from __future__ import annotations

from decimal import Decimal
from fractions import Fraction
from math import ceil
from typing import Any


def _decimal(value: Any) -> Decimal | None:
    if isinstance(value, bool) or not isinstance(value, (str, int, Decimal)):
        return None
    try:
        result = Decimal(str(value))
    except Exception:
        return None
    return result if result.is_finite() else None


def _radius_cells(distance: Decimal | Fraction, pitch: Decimal) -> int:
    if distance <= 0:
        return 0
    return ceil(Fraction(distance) / Fraction(pitch))


def _point_segment_distance_squared(point: tuple[int, int], start: tuple[int, int],
                                    end: tuple[int, int]) -> Fraction:
    delta_x, delta_y = end[0] - start[0], end[1] - start[1]
    offset_x, offset_y = point[0] - start[0], point[1] - start[1]
    length_squared = delta_x * delta_x + delta_y * delta_y
    projection = offset_x * delta_x + offset_y * delta_y
    if length_squared == 0 or projection <= 0:
        return Fraction(offset_x * offset_x + offset_y * offset_y)
    if projection >= length_squared:
        return Fraction((point[0] - end[0]) ** 2 + (point[1] - end[1]) ** 2)
    return Fraction((offset_x * delta_y - offset_y * delta_x) ** 2, length_squared)


def _segment_distance_squared(start: tuple[int, int], end: tuple[int, int],
                              other_start: tuple[int, int], other_end: tuple[int, int]) -> Fraction:
    delta_x, delta_y = end[0] - start[0], end[1] - start[1]
    other_delta_x, other_delta_y = other_end[0] - other_start[0], other_end[1] - other_start[1]
    offset_x, offset_y = other_start[0] - start[0], other_start[1] - start[1]
    denominator = delta_x * other_delta_y - delta_y * other_delta_x
    if denominator:
        projection = Fraction(offset_x * other_delta_y - offset_y * other_delta_x, denominator)
        other_projection = Fraction(offset_x * delta_y - offset_y * delta_x, denominator)
        if 0 <= projection <= 1 and 0 <= other_projection <= 1:
            return Fraction(0)
    return min(_point_segment_distance_squared(start, other_start, other_end),
               _point_segment_distance_squared(end, other_start, other_end),
               _point_segment_distance_squared(other_start, start, end),
               _point_segment_distance_squared(other_end, start, end))


def _verify_differential_pairs(request: dict, route_by_net: dict[str, dict],
                               diagnostics: list[dict[str, str]]) -> int:
    pairs = request.get("differential_pairs")
    if pairs is None:
        return 0
    if not isinstance(pairs, list):
        diagnostics.append({"code": "differential_pair_inventory_invalid"})
        return 0
    board = request.get("board")
    pitch = _decimal(board.get("grid_pitch_mm")) if isinstance(board, dict) else None
    if pitch is None or pitch <= 0:
        diagnostics.append({"code": "differential_pair_grid_pitch_invalid"})
        return len(pairs)
    for pair in pairs:
        if not isinstance(pair, dict):
            diagnostics.append({"code": "differential_pair_spec_invalid"})
            continue
        pair_id = pair.get("pair_id")
        positive_id = pair.get("positive_net_id")
        negative_id = pair.get("negative_net_id")
        spacing = _decimal(pair.get("pair_spacing_mm"))
        tolerance = _decimal(pair.get("pair_spacing_tolerance_mm"))
        if (not isinstance(pair_id, str) or not pair_id or
                not isinstance(positive_id, str) or not isinstance(negative_id, str) or
                positive_id == negative_id or spacing is None or spacing <= 0 or
                tolerance is None or tolerance < 0):
            diagnostics.append({"code": "differential_pair_spec_invalid", "pair_id": str(pair_id)})
            continue
        positive = route_by_net.get(positive_id)
        negative = route_by_net.get(negative_id)
        if (not isinstance(positive, dict) or not isinstance(negative, dict) or
                positive.get("status") != "routed" or negative.get("status") != "routed"):
            diagnostics.append({"code": "differential_pair_route_missing", "pair_id": pair_id})
            continue
        positive_path, negative_path = positive.get("path"), negative.get("path")
        if (not isinstance(positive_path, list) or not isinstance(negative_path, list) or
                len(positive_path) != len(negative_path) or not positive_path):
            diagnostics.append({"code": "differential_pair_path_alignment_invalid", "pair_id": pair_id})
            continue
        positive_vias = positive.get("vias")
        negative_vias = negative.get("vias")
        if not isinstance(positive_vias, list) or not isinstance(negative_vias, list):
            diagnostics.append({"code": "differential_pair_via_alignment_invalid", "pair_id": pair_id})
            continue
        valid = True
        minimum = Fraction(max(Decimal(0), spacing - tolerance))
        maximum = Fraction(spacing + tolerance)
        pitch_fraction = Fraction(pitch)
        def sampled_spacing_valid(rail):
            return all(
                isinstance(left, dict) and isinstance(right, dict) and
                left.get("layer") == right.get("layer") and
                type(left.get("x")) is int and type(left.get("y")) is int and
                type(right.get("x")) is int and type(right.get("y")) is int and
                minimum ** 2 <= ((left["x"] - right["x"]) ** 2 +
                                 (left["y"] - right["y"]) ** 2) * pitch_fraction ** 2 <= maximum ** 2
                for left, right in zip(positive_path, rail)
            )
        reversed_negative_path = list(reversed(negative_path))
        if not sampled_spacing_valid(negative_path) and sampled_spacing_valid(reversed_negative_path):
            negative_path = reversed_negative_path
            negative_vias = [{**via, "from_layer": via.get("to_layer"),
                              "to_layer": via.get("from_layer")}
                             for via in reversed(negative_vias)]
        if len(positive_vias) != len(negative_vias):
            diagnostics.append({"code": "differential_pair_via_alignment_invalid", "pair_id": pair_id})
            continue
        for positive_via, negative_via in zip(positive_vias, negative_vias):
            if (not isinstance(positive_via, dict) or not isinstance(negative_via, dict) or
                    type(positive_via.get("x")) is not int or type(positive_via.get("y")) is not int or
                    type(negative_via.get("x")) is not int or type(negative_via.get("y")) is not int or
                    positive_via.get("from_layer") != negative_via.get("from_layer") or
                    positive_via.get("to_layer") != negative_via.get("to_layer") or
                    not (minimum ** 2 <= ((positive_via["x"] - negative_via["x"]) ** 2 +
                                          (positive_via["y"] - negative_via["y"]) ** 2) *
                         pitch_fraction ** 2 <= maximum ** 2)):
                valid = False
                break
        for left, right in zip(positive_path, negative_path):
            if (not isinstance(left, dict) or not isinstance(right, dict) or
                    left.get("layer") != right.get("layer") or
                    type(left.get("x")) is not int or type(left.get("y")) is not int or
                    type(right.get("x")) is not int or type(right.get("y")) is not int):
                valid = False
                break
            distance_squared_mm = ((left["x"] - right["x"]) ** 2 +
                                   (left["y"] - right["y"]) ** 2) * pitch_fraction ** 2
            if distance_squared_mm < minimum ** 2 or distance_squared_mm > maximum ** 2:
                valid = False
                break
        if valid:
            for left_start, left_end, right_start, right_end in zip(
                    positive_path, positive_path[1:], negative_path, negative_path[1:]):
                if left_start.get("layer") != right_start.get("layer"):
                    valid = False
                    break
                if (left_start.get("layer") != left_end.get("layer") or
                        right_start.get("layer") != right_end.get("layer")):
                    synchronized_via = (
                        left_start.get("layer") == right_start.get("layer") and
                        left_end.get("layer") == right_end.get("layer") and
                        left_start.get("x") == left_end.get("x") and
                        left_start.get("y") == left_end.get("y") and
                        right_start.get("x") == right_end.get("x") and
                        right_start.get("y") == right_end.get("y")
                    )
                    if not synchronized_via:
                        valid = False
                    continue
                relative_start = (left_start["x"] - right_start["x"],
                                  left_start["y"] - right_start["y"])
                relative_end = (left_end["x"] - right_end["x"],
                                left_end["y"] - right_end["y"])
                minimum_distance_squared = _point_segment_distance_squared(
                    (0, 0), relative_start, relative_end,
                ) * pitch_fraction ** 2
                maximum_distance_squared = max(
                    Fraction(relative_start[0] ** 2 + relative_start[1] ** 2),
                    Fraction(relative_end[0] ** 2 + relative_end[1] ** 2),
                ) * pitch_fraction ** 2
                if minimum_distance_squared < minimum ** 2 or maximum_distance_squared > maximum ** 2:
                    valid = False
                    break
        if not valid:
            diagnostics.append({"code": "differential_pair_spacing_violation", "pair_id": pair_id})
    return len(pairs)


def verify_route_candidate(request: dict, candidate: dict, *, branch_owners: dict[str, str] | None = None) -> dict:
    """Check route path integrity, layer/via use and conservative grid clearance.

    Only the planner supplies branch owners, from the original tree specs.
    Each branch still requires an independent route identity and endpoints.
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
    default_via_drill = _decimal(rules.get("via_drill_mm"))
    default_width = _decimal(rules.get("trace_width_mm"))
    default_clearance = _decimal(rules.get("clearance_mm"))
    raw_default_via_drill = rules.get("via_drill_mm")
    if (raw_default_via_drill is not None and
            (default_via_drill is None or via_diameter is None or default_via_drill <= 0 or
             default_via_drill >= via_diameter)):
        return {"status": "unknown", "diagnostics": [{"code": "verification_facts_incomplete"}],
                "native_drc": "not_performed", "electrical_connectivity": "not_performed"}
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
    if branch_owners is not None and (
            not isinstance(branch_owners, dict) or branch_owners.keys() != source_nets.keys() or
            any(not isinstance(owner, str) or not owner for owner in branch_owners.values())):
        return {"status": "unknown", "diagnostics": [{"code": "route_branch_owners_invalid"}],
                "native_drc": "not_performed", "electrical_connectivity": "not_performed"}

    obstacles: list[tuple[int, int, int, int, set[str], str, str | None]] = []
    for obstacle_index, row in enumerate(raw_obstacles):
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
        obstacle_id = row.get("id")
        if not isinstance(obstacle_id, str) or not obstacle_id:
            obstacle_id = f"obstacle-{obstacle_index}"
        obstacle_net = row.get("net_id")
        if obstacle_net is not None and (not isinstance(obstacle_net, str) or not obstacle_net):
            diagnostics.append({"code": "obstacle_invalid"})
            continue
        obstacles.append((x0, y0, x1, y1, occupied, obstacle_id, obstacle_net))

    route_by_net: dict[str, dict] = {}
    features: list[tuple[str, str, str, tuple[int, int], tuple[int, int], Fraction]] = []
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
        logical_id = row["net_id"] if branch_owners is None else branch_owners[row["net_id"]]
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
        valid_steps = True
        for previous, current in zip(points, points[1:]):
            dx, dy = current[0] - previous[0], current[1] - previous[1]
            if previous[2] == current[2]:
                if (dx == 0 and dy == 0) or abs(dx) > 1 or abs(dy) > 1:
                    diagnostics.append({"code": "route_step_invalid", "net_id": row["net_id"]})
                    valid_steps = False
                    break
            elif dx != 0 or dy != 0 or previous[2] not in allowed or current[2] not in allowed:
                diagnostics.append({"code": "route_layer_transition_invalid", "net_id": row["net_id"]})
                valid_steps = False
                break
            else:
                actual_vias.append({"x": current[0], "y": current[1],
                                    "from_layer": previous[2], "to_layer": current[2]})
        via_limit = source.get("max_vias", 4)
        reported_vias = row.get("vias")
        if (type(via_limit) is not int or len(actual_vias) > via_limit or
                reported_vias != actual_vias):
            diagnostics.append({"code": "route_via_budget_or_inventory_invalid", "net_id": row["net_id"]})
        if not valid_steps:
            continue

        trace_width = _decimal(source.get("trace_width_mm", default_width))
        clearance = _decimal(source.get("clearance_mm", default_clearance))
        net_via_diameter = _decimal(source.get("via_diameter_mm", via_diameter))
        net_via_clearance = _decimal(source.get("via_clearance_mm", via_clearance))
        raw_via_drill = source.get("via_drill_mm")
        net_via_drill = (default_via_drill if raw_via_drill is None else _decimal(raw_via_drill))
        if (trace_width is None or clearance is None or trace_width <= 0 or clearance < 0 or
                net_via_diameter is None or net_via_diameter <= 0 or
                net_via_clearance is None or net_via_clearance < 0 or
                net_via_drill is not None and (net_via_drill <= 0 or net_via_drill >= net_via_diameter)):
            diagnostics.append({"code": "route_rule_value_invalid", "net_id": row["net_id"]})
            continue
        for key, expected in (("via_diameter_mm", net_via_diameter),
                              ("via_clearance_mm", net_via_clearance),
                              ("via_drill_mm", net_via_drill)):
            if key in row and ((expected is None and row[key] is not None) or
                               (expected is not None and _decimal(row[key]) != expected)):
                diagnostics.append({"code": "route_rule_metadata_mismatch", "net_id": row["net_id"]})
                break
        trace_radius_mm = Fraction(trace_width) / 2 + Fraction(clearance)
        radius = _radius_cells(trace_radius_mm, pitch)
        for x, y, layer in points:
            obstacle = next((obstacle_id for min_x, min_y, max_x, max_y, obstacle_layers, obstacle_id, obstacle_net in obstacles
                             if obstacle_net != logical_id and layer in obstacle_layers and
                             min_x - radius <= x <= max_x + radius and
                             min_y - radius <= y <= max_y + radius), None)
            if obstacle is not None:
                diagnostics.append({"code": "route_obstacle_clearance_violation",
                                    "net_id": row["net_id"], "obstacle_id": obstacle})
                break
        covered_points = set()
        for previous, current in zip(points, points[1:]):
            if previous[2] == current[2]:
                features.append((row["net_id"], logical_id, previous[2], previous[:2], current[:2],
                                 trace_radius_mm))
                covered_points.update((previous, current))
            if previous[2] == current[2] and previous[0] != current[0] and previous[1] != current[1]:
                for cx, cy in ((previous[0], current[1]), (current[0], previous[1])):
                    obstacle = next((obstacle_id for min_x, min_y, max_x, max_y, obstacle_layers, obstacle_id, obstacle_net in obstacles
                                     if obstacle_net != logical_id and previous[2] in obstacle_layers and
                                     min_x - radius <= cx <= max_x + radius and
                                     min_y - radius <= cy <= max_y + radius), None)
                    if obstacle is not None:
                        diagnostics.append({"code": "route_diagonal_corner_cut",
                                            "net_id": row["net_id"], "obstacle_id": obstacle})
                        break
        for point in points:
            if point not in covered_points:
                features.append((row["net_id"], logical_id, point[2], point[:2], point[:2], trace_radius_mm))
                covered_points.add(point)
        via_radius_mm = Fraction(net_via_diameter) / 2 + Fraction(net_via_clearance)
        via_radius_cells = _radius_cells(via_radius_mm, pitch)
        for via in actual_vias:
            center = (via["x"], via["y"])
            for layer in layers:
                features.append((row["net_id"], logical_id, layer, center, center, via_radius_mm))
                obstacle = next((obstacle_id for min_x, min_y, max_x, max_y, obstacle_layers, obstacle_id, obstacle_net in obstacles
                                 if obstacle_net != logical_id and layer in obstacle_layers and
                                 min_x - via_radius_cells <= center[0] <= max_x + via_radius_cells and
                                 min_y - via_radius_cells <= center[1] <= max_y + via_radius_cells), None)
                if obstacle is not None:
                    diagnostics.append({"code": "route_obstacle_clearance_violation",
                                        "net_id": row["net_id"], "obstacle_id": obstacle})

    if set(route_by_net) != set(source_nets):
        diagnostics.append({"code": "route_coverage_incomplete"})
    occupied: dict[tuple[int, int, str], list[int]] = {}
    occupied_cells_by_layer: dict[str, set[tuple[int, int]]] = {}
    max_radius_by_layer: dict[str, Fraction] = {}
    for feature_index, (net_id, logical_id, layer, start, end, radius_mm) in enumerate(features):
        min_x, max_x = min(start[0], end[0]), max(start[0], end[0])
        min_y, max_y = min(start[1], end[1]), max(start[1], end[1])
        previous_radius = max_radius_by_layer.get(layer, Fraction(0))
        probe = _radius_cells(radius_mm + previous_radius, pitch)
        query_min_x, query_max_x = max(0, min_x - probe), min(width - 1, max_x + probe)
        query_min_y, query_max_y = max(0, min_y - probe), min(height - 1, max_y + probe)
        neighbors = set()
        layer_cells = occupied_cells_by_layer.get(layer)
        if layer_cells and query_min_x <= query_max_x and query_min_y <= query_max_y:
            query_width = query_max_x - query_min_x + 1
            query_height = query_max_y - query_min_y + 1
            if query_width * query_height <= len(layer_cells):
                for cell_y in range(query_min_y, query_max_y + 1):
                    for cell_x in range(query_min_x, query_max_x + 1):
                        neighbors.update(occupied.get((cell_x, cell_y, layer), ()))
            else:
                for cell_x, cell_y in layer_cells:
                    if query_min_x <= cell_x <= query_max_x and query_min_y <= cell_y <= query_max_y:
                        neighbors.update(occupied[(cell_x, cell_y, layer)])
        for other_index in sorted(neighbors):
            _, owner, _, other_start, other_end, other_radius = features[other_index]
            if owner == logical_id:
                continue
            distance_squared = _segment_distance_squared(start, end, other_start, other_end)
            required_distance = (radius_mm + other_radius) / Fraction(pitch)
            if distance_squared < required_distance ** 2:
                diagonal_crossing = (distance_squared == 0 and start[0] != end[0] and start[1] != end[1] and
                                     other_start[0] != other_end[0] and other_start[1] != other_end[1])
                code = "route_diagonal_crossing" if diagonal_crossing else "route_net_clearance_violation"
                diagnostics.append({"code": code, "net_id": net_id})
                break
        for cell_y in range(min_y, max_y + 1):
            for cell_x in range(min_x, max_x + 1):
                occupied.setdefault((cell_x, cell_y, layer), []).append(feature_index)
                occupied_cells_by_layer.setdefault(layer, set()).add((cell_x, cell_y))
        max_radius_by_layer[layer] = max(previous_radius, radius_mm)

    differential_pair_count = _verify_differential_pairs(request, route_by_net, diagnostics)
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
        "differential_pair_count": differential_pair_count,
        "native_drc": "not_performed",
        "electrical_connectivity": "not_performed",
        "manufacturing_validation": "not_performed",
    }
