"""Deterministic layout-to-route planning for an explicit empty rectangular board.

``run_autodesign(problem)`` accepts ``placement`` (the placement engine input),
``routing`` (``grid_pitch_mm``, ``layers``, ``rules``, and physical rectangular
``obstacles``), ``pads`` and two-terminal ``nets``. Pads declare ``id``,
``reference``, local ``x``/``y`` offsets from the unrotated component center,
``diameter_mm``, one copper ``layer`` and ``net_id`` (null means explicit NC).
Nets declare ``id``, two ``pad_ids``, ``allowed_layers`` and ``max_vias``.
Coordinates are millimeters, rotations are counterclockwise quarter turns.

Only circular SMD copper pads and an empty board are supported. Every candidate
is checked against pad obstacles and then independently checked as a complete
multi-net result. A grid-model pass never certifies native copper, DRC or DFM.
"""
from __future__ import annotations

from copy import deepcopy
from decimal import Decimal, InvalidOperation, ROUND_CEILING, ROUND_FLOOR

from pcb_agent.core.placement_candidates import generate_placement_candidates
from pcb_agent.core.route_verifier import verify_route_candidate
from pcb_agent.core.routing import route_board


class AutodesignError(ValueError):
    """Stable input diagnostic without copying private design values."""


def _number(value, code="autodesign_number_invalid") -> Decimal:
    if isinstance(value, bool) or not isinstance(value, (str, int, Decimal)):
        raise AutodesignError(code)
    try:
        result = Decimal(value)
    except (InvalidOperation, ValueError):
        raise AutodesignError(code) from None
    if not result.is_finite() or abs(result) > Decimal("1e9"):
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
    low_x = int(((x0 - origin[0]) / pitch).to_integral_value(rounding=ROUND_FLOOR))
    low_y = int(((y0 - origin[1]) / pitch).to_integral_value(rounding=ROUND_FLOOR))
    high_x = int(((x1 - origin[0]) / pitch).to_integral_value(rounding=ROUND_CEILING))
    high_y = int(((y1 - origin[1]) / pitch).to_integral_value(rounding=ROUND_CEILING))
    if high_x < 0 or high_y < 0 or low_x >= width or low_y >= height:
        raise AutodesignError("autodesign_obstacle_outside_board")
    return {"id": identity, "min_x": max(0, low_x), "min_y": max(0, low_y),
            "max_x": min(width - 1, high_x), "max_y": min(height - 1, high_y),
            "layers": list(layers)}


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
    width = int((physical_width / pitch).to_integral_value(rounding=ROUND_FLOOR)) + 1
    height = int((physical_height / pitch).to_integral_value(rounding=ROUND_FLOOR)) + 1
    if width * height > 250_000:
        raise AutodesignError("autodesign_grid_too_large")
    if "clearance" not in placement or "edge_clearance" not in placement:
        raise AutodesignError("autodesign_placement_clearances_required")
    edge = _number(routing["rules"].get("edge_clearance_mm"))
    if edge < 0 or edge * 2 >= min(physical_width, physical_height):
        raise AutodesignError("autodesign_edge_clearance_invalid")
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
        if not isinstance(row, dict) or row.get("shape") != "circle" or row.get("kind") != "smd":
            raise AutodesignError("autodesign_circular_smd_pad_required")
        identity, reference = _identity(row.get("id")), _identity(row.get("reference"))
        if identity in pads or reference not in components or row.get("layer") not in layers:
            raise AutodesignError("autodesign_pad_identity_invalid")
        diameter = _number(row.get("diameter_mm"))
        local_x, local_y = _number(row.get("x")), _number(row.get("y"))
        owner = components[reference]
        if (diameter <= 0 or abs(local_x) + diameter / 2 > _number(owner.get("width")) / 2 or
                abs(local_y) + diameter / 2 > _number(owner.get("height")) / 2):
            raise AutodesignError("autodesign_pad_outside_component_envelope")
        if "net_id" not in row or (row["net_id"] is not None and not isinstance(row["net_id"], str)):
            raise AutodesignError("autodesign_pad_net_unknown")
        pads[identity] = row
    nets, net_ids, used_pads, placement_nets = [], set(), set(), []
    for row in raw_nets:
        if not isinstance(row, dict):
            raise AutodesignError("autodesign_net_invalid")
        identity, endpoints = _identity(row.get("id")), row.get("pad_ids")
        if identity in net_ids:
            raise AutodesignError("autodesign_net_duplicate")
        net_ids.add(identity)
        if (not isinstance(endpoints, list) or len(endpoints) != 2 or
                any(not isinstance(item, str) or item not in pads for item in endpoints) or
                endpoints[0] == endpoints[1]):
            raise AutodesignError("autodesign_two_terminal_net_required")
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
        x, y = _number(row.get("x")), _number(row.get("y"))
        w, h = _number(row.get("width")), _number(row.get("height"))
        if w <= 0 or h <= 0:
            raise AutodesignError("autodesign_obstacle_invalid")
        occupied = _layers(row.get("layers", layers), layers)
        obstacles.append(_rectangle(f"keepout:{index}", (x, y, x + w, y + h), occupied,
                                    origin, pitch, width, height))
    # Boundary strips retain an explicit copper-to-edge margin. Router dilation
    # adds trace/via radii and their own clearances conservatively.
    x, y = origin
    for index, bounds in enumerate(((x, y, x + edge, y + physical_height),
                                    (x + physical_width - edge, y, x + physical_width, y + physical_height),
                                    (x, y, x + physical_width, y + edge),
                                    (x, y + physical_height - edge, x + physical_width, y + physical_height))):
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
        transformed[identity] = {"id": identity, "reference": pad["reference"],
                                 "x_mm": str(x), "y_mm": str(y), "layer": pad["layer"],
                                 "net_id": pad["net_id"], "diameter_mm": pad["diameter_mm"],
                                 "x": _grid(x, origin[0], pitch), "y": _grid(y, origin[1], pitch)}
        obstacles[identity] = _rectangle(f"pad:{identity}", (x - radius, y - radius, x + radius, y + radius),
                                          [pad["layer"]], origin, pitch, board["width_cells"], board["height_cells"])
    return transformed, obstacles


def _route_layout(pads, nets, request, pad_obstacles):
    source_nets = []
    for row in sorted(nets, key=lambda item: item["id"]):
        endpoints = [pads[identity] for identity in row["pad_ids"]]
        source_nets.append({"id": row["id"], "start": {"x": endpoints[0]["x"], "y": endpoints[0]["y"],
                                                   "layers": [endpoints[0]["layer"]]},
                            "end": {"x": endpoints[1]["x"], "y": endpoints[1]["y"],
                                    "layers": [endpoints[1]["layer"]]},
                            "allowed_layers": list(row["allowed_layers"]), "max_vias": row["max_vias"]})
    routes, checks, routed_obstacles = [], [], []
    terminals_by_net = {row["id"]: set(row["pad_ids"]) for row in nets}
    for net in source_nets:
        obstacles = [*request["obstacles"], *routed_obstacles,
                     *(obstacle for identity, obstacle in pad_obstacles.items()
                       if identity not in terminals_by_net[net["id"]])]
        payload = {**request, "obstacles": obstacles, "nets": [net]}
        result = route_board(payload)
        check = verify_route_candidate(payload, result)
        checks.append(check)
        route = result["routes"][0]
        routes.append(route)
        if check["status"] == "pass":
            for index, point in enumerate(route["path"]):
                routed_obstacles.append({"id": f"route:{net['id']}:{index}",
                                         "min_x": point["x"], "max_x": point["x"],
                                         "min_y": point["y"], "max_y": point["y"], "layers": [point["layer"]]})
    combined = {"routes": routes}
    verification = verify_route_candidate({**request, "nets": source_nets}, combined)
    eligible = verification["status"] == "pass" and all(check["status"] == "pass" for check in checks)
    return {"routes": routes, "independent_verification": verification,
            "pad_obstacle_verification": checks, "eligible": eligible,
            "summary": {"total_nets": len(routes), "routed_nets": sum(row["status"] == "routed" for row in routes),
                        "via_count": sum(len(row["vias"]) for row in routes),
                        "length_mm_estimate": str(sum((Decimal(row["cost"]["length_mm_estimate"])
                                                       for row in routes if row["cost"]), Decimal(0)))}}


def _operations(placement, routing, origin, pitch, rules):
    operations = [{"type": "component.pose", "reference": row["reference"], "center": row["center"],
                   "rotation_degrees": row["rotation_degrees"]}
                  for row in placement["placements"] if not row["locked"]]
    for route in routing["routes"]:
        for first, second in zip(route["path"], route["path"][1:]):
            start = {"x": str(origin[0] + first["x"] * pitch), "y": str(origin[1] + first["y"] * pitch)}
            end = {"x": str(origin[0] + second["x"] * pitch), "y": str(origin[1] + second["y"] * pitch)}
            if first["layer"] == second["layer"]:
                operations.append({"type": "track.create", "net_id": route["net_id"], "layer": first["layer"],
                                   "start_mm": start, "end_mm": end, "width_mm": rules["trace_width_mm"]})
            else:
                operations.append({"type": "via.candidate", "net_id": route["net_id"], "center_mm": start,
                                   "from_layer": first["layer"], "to_layer": second["layer"],
                                   "diameter_mm": rules["via_diameter_mm"], "drill_mm": None})
    return operations


def _objective_values(candidate: dict) -> dict[str, Decimal]:
    routing = candidate["routing"]["summary"]
    placement = candidate["placement_objectives"]
    return {
        "via_count": Decimal(routing["via_count"]),
        "route_length_mm": Decimal(routing["length_mm_estimate"]),
        "hpwl": Decimal(placement["hpwl"]),
        "functional_group_spread": Decimal(placement["functional_group_spread"]),
        "movement_from_current": Decimal(placement["movement_from_current"]),
        "placement_spread": Decimal(placement["placement_spread"]),
    }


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
    # Hard-validator failures never enter the objective comparison. Among the
    # feasible frontier, use a stable priority: fewer vias, shorter routing,
    # then placement quality and movement, finally the content-derived ID.
    eligible.sort(key=lambda row: (
        objective_values[row["placement_candidate_id"]]["via_count"],
        objective_values[row["placement_candidate_id"]]["route_length_mm"],
        objective_values[row["placement_candidate_id"]]["hpwl"],
        objective_values[row["placement_candidate_id"]]["functional_group_spread"],
        objective_values[row["placement_candidate_id"]]["movement_from_current"],
        objective_values[row["placement_candidate_id"]]["placement_spread"],
        row["placement_candidate_id"],
    ))
    selected = deepcopy(eligible[0]) if eligible else None
    if selected is not None:
        selected["operations"] = _operations(selected["placement"], selected["routing"], origin, pitch, request["rules"])
    chosen = ({"layout_candidate_id": selected["placement_candidate_id"],
               "routing_status": "routed" if selected["routing"]["summary"]["routed_nets"] ==
               selected["routing"]["summary"]["total_nets"] else "partial",
               "independent_verification_status": selected["routing"]["independent_verification"]["status"]}
              if selected is not None else None)
    return {"schema": "pcb-agent-autodesign/1", "status": "candidate" if selected else "infeasible",
            "candidate_only": True, "candidate_count": len(candidates), "eligible_candidate_count": len(eligible),
            "chosen": chosen, "selected": selected, "candidates": candidates,
            "pareto_candidate_ids": [row["placement_candidate_id"] for row in candidates
                                     if row["placement_candidate_id"] in pareto_ids],
            "eda_access": False, "design_writes": 0,
            "eda_written": False, "drc_verified": False, "manufacturing_verified": False,
            "limitations": ["Explicit empty rectangular mm board, circular single-layer SMD pads and two-terminal nets only.",
                            "Quarter-turns are counterclockwise around component centers; mirrored components are unsupported.",
                            "Routing uses conservative pad rectangles and fixed net order; it may reject routable boards.",
                            "Grid checks do not prove native DRC, connected copper, stackup, via drilling or manufacturing.",
                            "Typed operations are candidates without host identity binding or native object mapping; they are not executable."]}
