"""Deterministic layout-to-route planning for explicit, supported empty-board geometry.

``run_autodesign(problem)`` accepts ``placement`` (the placement engine input),
``routing`` (``grid_pitch_mm``, ``layers``, ``rules``, and physical rectangular
``obstacles``), ``pads`` and two-or-more-terminal ``nets``. Pads declare ``id``,
``reference``, local ``x``/``y`` offsets from the unrotated component center,
``diameter_mm``, and ``net_id`` (null means explicit NC). SMD pads declare one
copper ``layer``; THT pads declare their full copper ``layers``, plating, known
circular-hole diameter and known zero hole offsets. NPTH pads declare explicit
null nets, their full active copper layers and matching round-hole diameter.
Nets declare ``id``, two or more ``pad_ids``, ``allowed_layers`` and ``max_vias``.
Coordinates are millimeters, rotations are counterclockwise quarter turns.

Only circular SMD, explicitly plated circular THT and netless round NPTH pads on
an empty board are supported. Every candidate is checked against pad obstacles and then independently
checked as a complete multi-net result. A grid-model pass never certifies native
copper, DRC or DFM.
"""
from __future__ import annotations

import re
from copy import deepcopy
from decimal import Decimal, InvalidOperation, localcontext
from fractions import Fraction

from pcb_agent.core.placement_candidates import generate_placement_candidates
from pcb_agent.core.route_verifier import verify_route_candidate
from pcb_agent.core.routing import MAX_OBSTACLES, RoutingError, route_board, route_differential_pair


_MAX_PREVIEW_OBSTACLES = 1024


def _preview_decimal(value: Fraction) -> str:
    with localcontext() as context:
        context.prec = 256
        return format(Decimal(value.numerator) / Decimal(value.denominator), "f")


class AutodesignError(ValueError):
    """Stable input diagnostic without copying private design values."""

    def __init__(self, code: str):
        self.code = code
        super().__init__(code)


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


def _preview_geometry(placement, routing_request, origin, pitch):
    board = placement["board"]
    pitch_fraction = Fraction(pitch)
    board_x, board_y = _number(board.get("x")), _number(board.get("y"))
    board_width, board_height = _number(board.get("width")), _number(board.get("height"))
    board_bounds = {
        "min_x": str(board_x), "min_y": str(board_y),
        "max_x": str(board_x + board_width), "max_y": str(board_y + board_height),
    }
    raw_outline = board.get("outline_points_mm")
    outline_points = []
    if raw_outline is not None:
        if not isinstance(raw_outline, list) or not 3 <= len(raw_outline) <= 1024:
            raise AutodesignError("autodesign_board_outline_invalid")
        for point in raw_outline:
            if not isinstance(point, list) or len(point) != 2:
                raise AutodesignError("autodesign_board_outline_invalid")
            x, y = (_number(value, "autodesign_board_outline_invalid") for value in point)
            if not (board_x <= x <= board_x + board_width and board_y <= y <= board_y + board_height):
                raise AutodesignError("autodesign_board_outline_invalid")
            outline_points.append({"x": str(x), "y": str(y)})
    raw_holes = board.get("outline_holes_mm", [])
    if not isinstance(raw_holes, list) or len(raw_holes) > 1024:
        raise AutodesignError("autodesign_board_outline_holes_invalid")
    outline_holes = []
    if sum(len(ring) if isinstance(ring, list) else 0 for ring in raw_holes) > 4096:
        raise AutodesignError("autodesign_board_outline_holes_invalid")
    for ring in raw_holes:
        if not isinstance(ring, list) or len(ring) < 3:
            raise AutodesignError("autodesign_board_outline_holes_invalid")
        points = []
        for point in ring:
            if not isinstance(point, list) or len(point) != 2:
                raise AutodesignError("autodesign_board_outline_holes_invalid")
            x, y = (_number(value, "autodesign_board_outline_holes_invalid") for value in point)
            if not (board_x <= x <= board_x + board_width and board_y <= y <= board_y + board_height):
                raise AutodesignError("autodesign_board_outline_holes_invalid")
            points.append({"x": str(x), "y": str(y)})
        outline_holes.append(points)
    if outline_holes and not outline_points:
        raise AutodesignError("autodesign_board_outline_holes_invalid")
    supported_kinds = {"cutout", "hole", "keepout", "physical_pad_hole", "unassigned_pad"}
    obstacles = []
    truncated = False
    for row in routing_request["obstacles"]:
        identity = row.get("id")
        if row.get("preview_hidden") is True:
            continue
        if isinstance(identity, str) and identity.startswith("board-outline:"):
            continue
        if isinstance(identity, str) and identity.startswith(("board-edge:", "tht-drill:")):
            continue
        if len(obstacles) >= _MAX_PREVIEW_OBSTACLES:
            truncated = True
            break
        bounds = tuple(row.get(key) for key in ("min_x", "min_y", "max_x", "max_y"))
        layers = row.get("layers")
        if (any(type(value) is not int for value in bounds) or
                not isinstance(layers, list) or not layers or
                any(not isinstance(layer, str) for layer in layers)):
            continue
        kind = row.get("preview_kind")
        if kind not in supported_kinds:
            kind = "keepout"
        min_x, min_y, max_x, max_y = bounds
        obstacles.append({
            "kind": kind,
            "bounds_mm": {
                "min_x": _preview_decimal(Fraction(origin[0]) + pitch_fraction * min_x),
                "min_y": _preview_decimal(Fraction(origin[1]) + pitch_fraction * min_y),
                "max_x": _preview_decimal(Fraction(origin[0]) + pitch_fraction * (max_x + 1)),
                "max_y": _preview_decimal(Fraction(origin[1]) + pitch_fraction * (max_y + 1)),
            },
            "layers": list(layers),
        })
    for row in placement.get("keepouts", []):
        if not isinstance(row, dict) or row.get("placement_only") is not True or row.get("preview_hidden") is True:
            continue
        bounds = row.get("bounds_mm")
        layers = row.get("layers")
        if (not isinstance(bounds, dict) or not isinstance(layers, list) or not layers or
                any(not isinstance(layer, str) or not layer for layer in layers)):
            continue
        values = {key: _number(bounds.get(key)) for key in ("min_x", "min_y", "max_x", "max_y")}
        if (any(not value.is_finite() for value in values.values()) or
                values["min_x"] >= values["max_x"] or values["min_y"] >= values["max_y"]):
            continue
        if len(obstacles) >= _MAX_PREVIEW_OBSTACLES:
            truncated = True
            break
        kind = row.get("preview_kind")
        if kind not in supported_kinds:
            kind = "keepout"
        obstacles.append({
            "kind": kind,
            "bounds_mm": {key: str(value) for key, value in values.items()},
            "layers": list(dict.fromkeys(layers)),
        })
    return {"board_bounds_mm": board_bounds,
            **({"board_outline_points_mm": outline_points} if outline_points else {}),
            **({"board_outline_holes_mm": outline_holes} if outline_holes else {}),
            "obstacles": obstacles,
            "obstacles_truncated": truncated}


def _fraction_floor(value: Fraction) -> int:
    return value.numerator // value.denominator


def _fraction_ceil(value: Fraction) -> int:
    return -((-value.numerator) // value.denominator)


def _tht_attach_cell(center, diameter, hole_diameter, trace_width, clearance,
                     drill_obstacle, origin, pitch, board):
    """Choose the nearest annulus-contact cell outside the dilated drill AABB.

    The obstacle dilation matches the router's trace-radius plus clearance rule;
    its square expansion is intentionally conservative around a round drill.
    """
    center_x, center_y = map(Fraction, center)
    outer_radius = Fraction(diameter) / 2
    hole_radius = Fraction(hole_diameter) / 2
    trace_radius = Fraction(trace_width) / 2
    pitch_fraction = Fraction(pitch)
    origin_x, origin_y = map(Fraction, origin)
    if trace_radius <= 0 or Fraction(clearance) < 0:
        raise AutodesignError("autodesign_tht_attach_rules_invalid")

    reach = outer_radius + trace_radius
    min_x = max(0, _fraction_ceil((center_x - reach - origin_x) / pitch_fraction))
    max_x = min(board["width_cells"] - 1,
                _fraction_floor((center_x + reach - origin_x) / pitch_fraction))
    min_y = max(0, _fraction_ceil((center_y - reach - origin_y) / pitch_fraction))
    max_y = min(board["height_cells"] - 1,
                _fraction_floor((center_y + reach - origin_y) / pitch_fraction))
    clearance_cells = _fraction_ceil((trace_radius + Fraction(clearance)) / pitch_fraction)
    blocked_min_x = drill_obstacle["min_x"] - clearance_cells
    blocked_max_x = drill_obstacle["max_x"] + clearance_cells
    blocked_min_y = drill_obstacle["min_y"] - clearance_cells
    blocked_max_y = drill_obstacle["max_y"] + clearance_cells
    min_distance_squared = (hole_radius + trace_radius) ** 2
    max_distance_squared = reach ** 2
    best = None

    for cell_y in range(min_y, max_y + 1):
        point_y = origin_y + cell_y * pitch_fraction
        delta_y = point_y - center_y
        for cell_x in range(min_x, max_x + 1):
            if blocked_min_x <= cell_x <= blocked_max_x and \
                    blocked_min_y <= cell_y <= blocked_max_y:
                continue
            point_x = origin_x + cell_x * pitch_fraction
            delta_x = point_x - center_x
            distance_squared = delta_x * delta_x + delta_y * delta_y
            if not min_distance_squared < distance_squared < max_distance_squared:
                continue
            candidate = (distance_squared, cell_y, cell_x)
            if best is None or candidate < best:
                best = candidate

    if best is None:
        raise AutodesignError("autodesign_tht_attach_cell_unavailable")
    return best[2], best[1]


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
    routing_rule_values = deepcopy(routing["rules"])
    minimum_width = routing_rule_values.get("minimum_trace_width_mm")
    if minimum_width is not None:
        minimum_width = _number(minimum_width, "autodesign_net_rule_invalid")
        if minimum_width <= 0:
            raise AutodesignError("autodesign_net_rule_invalid")
        routing_rule_values["minimum_trace_width_mm"] = str(minimum_width)
    requested_global_width = _number(routing_rule_values.get("trace_width_mm"),
                                     "autodesign_net_rule_invalid")
    if requested_global_width <= 0:
        raise AutodesignError("autodesign_net_rule_invalid")
    routing_rule_values["trace_width_mm"] = str(
        max(requested_global_width, minimum_width or Decimal(0)))
    for key in ("clearance_mm", "via_clearance_mm"):
        value = _number(routing_rule_values.get(key), "autodesign_clearance_invalid")
        if value < 0:
            raise AutodesignError("autodesign_clearance_invalid")
        routing_rule_values[key] = str(max(value, edge))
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
                not isinstance(pad_kind, str) or pad_kind not in {"smd", "tht", "npth"}):
            raise AutodesignError("autodesign_circular_smd_pad_required")
        identity, reference = _identity(row.get("id")), _identity(row.get("reference"))
        if identity in pads or reference not in components:
            raise AutodesignError("autodesign_pad_identity_invalid")
        if pad_kind == "smd":
            if row.get("layer") not in layers:
                raise AutodesignError("autodesign_pad_identity_invalid")
            routing_layers = [row["layer"]]
        elif pad_kind == "tht":
            if "layer" in row or row.get("plated") is not True:
                raise AutodesignError("autodesign_tht_pad_plating_or_layers_invalid")
            routing_layers = _layers(row.get("layers"), layers)
            if set(routing_layers) != set(layers):
                raise AutodesignError("autodesign_tht_pad_layer_span_incomplete")
        else:
            if ("layer" in row or row.get("plated") is not False or
                    row.get("net_id") is not None):
                raise AutodesignError("autodesign_npth_pad_physics_invalid")
            routing_layers = _layers(row.get("layers"), layers)
            if set(routing_layers) != set(layers):
                raise AutodesignError("autodesign_npth_pad_layer_span_incomplete")
        diameter = _number(row.get("diameter_mm"))
        local_x, local_y = _number(row.get("x")), _number(row.get("y"))
        if pad_kind == "tht":
            hole_diameter = _number(row.get("hole_diameter_mm"),
                                    "autodesign_tht_hole_diameter_invalid")
            hole_offset_x = _number(row.get("hole_offset_x_mm"),
                                    "autodesign_tht_hole_offset_invalid")
            hole_offset_y = _number(row.get("hole_offset_y_mm"),
                                    "autodesign_tht_hole_offset_invalid")
            if hole_offset_x != 0 or hole_offset_y != 0:
                raise AutodesignError("autodesign_tht_hole_offset_invalid")
            if hole_diameter <= 0 or hole_diameter >= diameter:
                raise AutodesignError("autodesign_tht_hole_diameter_invalid")
        elif pad_kind == "npth":
            hole_diameter = _number(row.get("hole_diameter_mm"),
                                    "autodesign_npth_hole_diameter_invalid")
            hole_offset_x = _number(row.get("hole_offset_x_mm"),
                                    "autodesign_npth_hole_offset_invalid")
            hole_offset_y = _number(row.get("hole_offset_y_mm"),
                                    "autodesign_npth_hole_offset_invalid")
            if (hole_diameter <= 0 or diameter != hole_diameter or
                    hole_offset_x != 0 or hole_offset_y != 0):
                raise AutodesignError("autodesign_npth_pad_physics_invalid")
        owner = components[reference]
        if (diameter <= 0 or abs(local_x) + diameter / 2 > _number(owner.get("width")) / 2 or
                abs(local_y) + diameter / 2 > _number(owner.get("height")) / 2):
            raise AutodesignError("autodesign_pad_outside_component_envelope")
        if "net_id" not in row or (row["net_id"] is not None and not isinstance(row["net_id"], str)):
            raise AutodesignError("autodesign_pad_net_unknown")
        pads[identity] = {**row, "kind": pad_kind, "_routing_layers": routing_layers}
    configured_placement_nets = placement.get("nets", [])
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
        normalized_net = dict(row)
        for key in ("trace_width_mm", "clearance_mm", "via_diameter_mm", "via_clearance_mm"):
            if key not in normalized_net:
                continue
            value = _number(normalized_net[key], "autodesign_net_rule_invalid")
            if (key in {"trace_width_mm", "via_diameter_mm"} and value <= 0 or
                    key in {"clearance_mm", "via_clearance_mm"} and value < 0):
                raise AutodesignError("autodesign_net_rule_invalid")
            if key in {"clearance_mm", "via_clearance_mm"}:
                value = max(value, edge)
            normalized_net[key] = str(value)
        net_minimum_width = normalized_net.get("minimum_trace_width_mm")
        if net_minimum_width is not None:
            net_minimum_width = _number(net_minimum_width, "autodesign_net_rule_invalid")
            if net_minimum_width <= 0:
                raise AutodesignError("autodesign_net_rule_invalid")
        applicable_minimum_widths = [value for value in (minimum_width, net_minimum_width)
                                     if value is not None]
        if applicable_minimum_widths:
            applicable_minimum = max(applicable_minimum_widths)
            requested_width = _number(normalized_net.get("trace_width_mm", requested_global_width),
                                      "autodesign_net_rule_invalid")
            if requested_width <= 0:
                raise AutodesignError("autodesign_net_rule_invalid")
            normalized_net["trace_width_requested_mm"] = str(requested_width)
            normalized_net["minimum_trace_width_mm"] = str(applicable_minimum)
            normalized_net["trace_width_mm"] = str(max(requested_width, applicable_minimum))
            normalized_net["trace_width_selection"] = (
                "minimum_rule" if requested_width < applicable_minimum else "requested_width")
        net_via_diameter = _number(normalized_net.get(
            "via_diameter_mm", routing_rule_values.get("via_diameter_mm")),
            "autodesign_net_rule_invalid")
        net_via_drill = normalized_net.get("via_drill_mm")
        if net_via_drill is None:
            net_via_drill = routing_rule_values.get("via_drill_mm")
        if net_via_drill is not None:
            net_via_drill = _number(net_via_drill, "autodesign_via_drill_invalid")
            if net_via_drill <= 0 or net_via_drill >= net_via_diameter:
                raise AutodesignError("autodesign_via_drill_invalid")
            normalized_net["via_drill_mm"] = str(net_via_drill)
        normalized_net["via_diameter_mm"] = str(net_via_diameter)
        references = sorted({pads[item]["reference"] for item in endpoints})
        if len(references) >= 2:
            placement_nets.append({"name": identity, "components": references})
        nets.append(normalized_net)
    if isinstance(configured_placement_nets, list):
        placement_nets_by_id = {row["name"]: row for row in placement_nets}
        configured_ids = set()
        for configured in configured_placement_nets:
            if not isinstance(configured, dict) or "weight" not in configured:
                continue
            identity = configured.get("name", configured.get("id"))
            if not isinstance(identity, str) or not identity or identity in configured_ids:
                raise AutodesignError("autodesign_placement_net_weight_mapping_invalid")
            configured_ids.add(identity)
            target = placement_nets_by_id.get(identity)
            if target is None:
                continue
            references = configured.get("components")
            if (not isinstance(references, list) or
                    any(not isinstance(reference, str) for reference in references) or
                    len(references) != len(set(references)) or
                    sorted(references) != target["components"]):
                raise AutodesignError("autodesign_placement_net_weight_membership_mismatch")
            weight = _number(configured["weight"], "autodesign_placement_net_weight_invalid")
            if weight <= 0:
                raise AutodesignError("autodesign_placement_net_weight_invalid")
            target["weight"] = str(weight)
    if any(row["net_id"] is not None and identity not in used_pads for identity, row in pads.items()):
        raise AutodesignError("autodesign_net_inventory_incomplete")
    if {row["reference"] for row in pads.values()} != set(components):
        raise AutodesignError("autodesign_component_pad_inventory_incomplete")
    differential_pairs = None
    if "differential_pairs" in routing:
        raw_pairs = routing["differential_pairs"]
        if not isinstance(raw_pairs, list):
            raise AutodesignError("autodesign_differential_pair_inventory_invalid")
        if len(raw_pairs) > 64:
            raise AutodesignError("autodesign_differential_pair_count_invalid")
        differential_pairs = []
        pair_ids, paired_nets = set(), set()
        nets_by_id = {row["id"]: row for row in nets}
        expected_pair_keys = {
            "pair_id", "positive_net_id", "negative_net_id",
            "pair_spacing_mm", "pair_spacing_tolerance_mm",
        }
        for pair in raw_pairs:
            if not isinstance(pair, dict) or set(pair) != expected_pair_keys:
                raise AutodesignError("autodesign_differential_pair_spec_invalid")
            pair_id = pair["pair_id"]
            positive_net_id = pair["positive_net_id"]
            negative_net_id = pair["negative_net_id"]
            if any(not isinstance(identity, str) or not identity or len(identity) > 128
                   for identity in (pair_id, positive_net_id, negative_net_id)):
                raise AutodesignError("autodesign_differential_pair_spec_invalid")
            if (positive_net_id == negative_net_id or pair_id in pair_ids or
                    positive_net_id in paired_nets or negative_net_id in paired_nets):
                raise AutodesignError("autodesign_differential_pair_membership_invalid")
            positive_net, negative_net = nets_by_id.get(positive_net_id), nets_by_id.get(negative_net_id)
            if positive_net is None or negative_net is None:
                raise AutodesignError("autodesign_differential_pair_net_unknown")
            if len(positive_net["pad_ids"]) != 2 or len(negative_net["pad_ids"]) != 2:
                raise AutodesignError("autodesign_differential_pair_topology_unsupported")
            positive_width = _number(positive_net.get("trace_width_mm", routing_rule_values.get("trace_width_mm")),
                                     "autodesign_differential_pair_rules_unsupported")
            negative_width = _number(negative_net.get("trace_width_mm", routing_rule_values.get("trace_width_mm")),
                                     "autodesign_differential_pair_rules_unsupported")
            positive_clearance = _number(positive_net.get("clearance_mm", routing_rule_values.get("clearance_mm")),
                                         "autodesign_differential_pair_rules_unsupported")
            negative_clearance = _number(negative_net.get("clearance_mm", routing_rule_values.get("clearance_mm")),
                                         "autodesign_differential_pair_rules_unsupported")
            if min(positive_width, negative_width) <= 0 or min(positive_clearance, negative_clearance) < 0:
                raise AutodesignError("autodesign_differential_pair_rules_unsupported")
            required_spacing = (positive_width / 2 + positive_clearance +
                                negative_width / 2 + negative_clearance)
            spacing = _number(pair["pair_spacing_mm"],
                              "autodesign_differential_pair_spacing_invalid")
            tolerance = _number(pair["pair_spacing_tolerance_mm"],
                                "autodesign_differential_pair_spacing_invalid")
            if spacing <= 0 or tolerance < 0 or tolerance >= spacing:
                raise AutodesignError("autodesign_differential_pair_spacing_invalid")
            if spacing - tolerance < required_spacing:
                raise AutodesignError("autodesign_differential_pair_rules_unsupported")
            pair_ids.add(pair_id)
            paired_nets.update((positive_net_id, negative_net_id))
            differential_pairs.append({
                "pair_id": pair_id,
                "positive_net_id": positive_net_id,
                "negative_net_id": negative_net_id,
                "pair_spacing_mm": str(spacing),
                "pair_spacing_tolerance_mm": str(tolerance),
            })
    placement["nets"] = placement_nets
    obstacles = []
    raw_obstacles = routing.get("obstacles")
    if not isinstance(raw_obstacles, list):
        raise AutodesignError("autodesign_obstacles_required")
    placement_keepouts = placement.get("keepouts", [])
    if not isinstance(placement_keepouts, list):
        raise AutodesignError("autodesign_obstacles_required")
    routing_keepouts = []
    for row in placement_keepouts:
        if not isinstance(row, dict):
            raise AutodesignError("autodesign_obstacle_invalid")
        placement_only = row.get("placement_only", False)
        if type(placement_only) is not bool:
            raise AutodesignError("autodesign_obstacle_invalid")
        if not placement_only:
            routing_keepouts.append(row)
    for index, row in enumerate(raw_obstacles + routing_keepouts):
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
        obstacle = _rectangle(f"keepout:{index}", bounds, occupied,
                              origin, pitch, width, height)
        preview_kind = row.get("preview_kind", row.get("source_kind"))
        if isinstance(preview_kind, str):
            obstacle["preview_kind"] = preview_kind
        obstacles.append(obstacle)
    raw_grid_obstacles = routing.get("grid_obstacles", [])
    if not isinstance(raw_grid_obstacles, list) or len(raw_grid_obstacles) > 20_000:
        raise AutodesignError("autodesign_grid_obstacles_invalid")
    for row in raw_grid_obstacles:
        if not isinstance(row, dict):
            raise AutodesignError("autodesign_grid_obstacle_invalid")
        identity = _identity(row.get("id"))
        bounds = tuple(row.get(key) for key in ("min_x", "min_y", "max_x", "max_y"))
        if (any(type(value) is not int for value in bounds) or
                bounds[0] < 0 or bounds[1] < 0 or bounds[2] < bounds[0] or bounds[3] < bounds[1] or
                bounds[2] >= width or bounds[3] >= height):
            raise AutodesignError("autodesign_grid_obstacle_bounds_invalid")
        occupied = _layers(row.get("layers", layers), layers)
        obstacle = {"id": identity, "min_x": bounds[0], "min_y": bounds[1],
                    "max_x": bounds[2], "max_y": bounds[3], "layers": occupied}
        preview_kind = row.get("preview_kind")
        if isinstance(preview_kind, str):
            obstacle["preview_kind"] = preview_kind
        preview_hidden = row.get("preview_hidden", False)
        if type(preview_hidden) is not bool:
            raise AutodesignError("autodesign_grid_obstacle_invalid")
        if preview_hidden:
            obstacle["preview_hidden"] = True
        obstacles.append(obstacle)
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
               "rules": routing_rule_values, "obstacles": obstacles,
               "_autodesign_grid_origin_mm": [str(origin[0]), str(origin[1])]}
    if differential_pairs is not None:
        request["differential_pairs"] = differential_pairs
    return placement, pads, nets, origin, pitch, request


def _transformed_pads(pads, placement, origin, pitch, request):
    poses = {row["reference"]: row for row in placement["placements"]}
    transformed, pad_obstacles, drill_obstacles = {}, {}, []
    board = request["board"]
    for index, (identity, pad) in enumerate(pads.items()):
        pose = poses[pad["reference"]]
        x, y = _number(pad["x"]), _number(pad["y"])
        rotation = pose["rotation_degrees"]
        x, y = {0: (x, y), 90: (-y, x), 180: (-x, -y), 270: (y, -x)}[rotation]
        x += _number(pose["center"]["x"])
        y += _number(pose["center"]["y"])
        diameter = _number(pad["diameter_mm"])
        radius = diameter / 2
        if pad["kind"] == "tht":
            hole_diameter = _number(pad["hole_diameter_mm"],
                                    "autodesign_tht_hole_diameter_invalid")
            hole_radius = hole_diameter / 2
            drill_obstacle = _rectangle(
                f"tht-drill:{index}", (x - hole_radius, y - hole_radius,
                                         x + hole_radius, y + hole_radius),
                pad["_routing_layers"], origin, pitch,
                board["width_cells"], board["height_cells"],
            )
            attach_x, attach_y = _tht_attach_cell(
                (x, y), diameter, hole_diameter,
                _number(request["rules"].get("trace_width_mm"),
                        "autodesign_tht_attach_rules_invalid"),
                _number(request["rules"].get("clearance_mm"),
                        "autodesign_tht_attach_rules_invalid"),
                drill_obstacle, origin, pitch, board,
            )
            drill_obstacles.append(drill_obstacle)
        elif pad["kind"] == "npth":
            attach_x, attach_y = _grid(x, origin[0], pitch), _grid(y, origin[1], pitch)
        else:
            attach_x, attach_y = _grid(x, origin[0], pitch), _grid(y, origin[1], pitch)
        if pad["kind"] == "smd":
            pad_geometry = {"layer": pad["layer"]}
        elif pad["kind"] == "tht":
            pad_geometry = {
                "kind": "tht", "layers": list(pad["_routing_layers"]),
                "plated": True, "hole_diameter_mm": pad["hole_diameter_mm"],
                "hole_offset_x_mm": pad["hole_offset_x_mm"],
                "hole_offset_y_mm": pad["hole_offset_y_mm"],
            }
        else:
            pad_geometry = {
                "kind": "npth", "layers": list(pad["_routing_layers"]),
                "plated": False, "hole_diameter_mm": pad["hole_diameter_mm"],
                "hole_offset_x_mm": pad["hole_offset_x_mm"],
                "hole_offset_y_mm": pad["hole_offset_y_mm"],
            }
        transformed[identity] = {
            "id": identity, "reference": pad["reference"],
            "x_mm": str(x), "y_mm": str(y),
            "net_id": pad["net_id"], "kind": pad["kind"],
            "shape": pad["shape"],
            "diameter_mm": pad["diameter_mm"],
            "x": attach_x, "y": attach_y,
            **pad_geometry,
        }
        pad_obstacles[identity] = _rectangle(
            f"pad:{identity}", (x - radius, y - radius, x + radius, y + radius),
            pad["_routing_layers"], origin, pitch,
            board["width_cells"], board["height_cells"],
        )
    return transformed, pad_obstacles, drill_obstacles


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


def _verify_pad_contacts(pads, nets, routes, request):
    """Recheck routed terminal cells against the physical pad and drill geometry."""
    pad_kinds = [pad.get("kind") for pad in pads.values()]
    if all(kind is None for kind in pad_kinds):
        return {"status": "pass", "checked_terminal_count": 0, "diagnostics": []}
    if any(kind not in {"smd", "tht", "npth"} for kind in pad_kinds):
        return {"status": "fail", "checked_terminal_count": 0,
                "diagnostics": [{"code": "autodesign_terminal_pad_model_incomplete"}]}
    physical_pads = {identity: pad for identity, pad in pads.items()
                     if pad.get("kind") in {"smd", "tht"}}
    if not physical_pads:
        return {"status": "pass", "checked_terminal_count": 0, "diagnostics": []}

    diagnostics = []
    net_by_id = {net["id"]: net for net in nets}
    reached = set()
    board_layers = request["board"]["layers"]
    pitch = Fraction(_number(request["board"].get("grid_pitch_mm"),
                             "autodesign_tht_attach_rules_invalid"))
    raw_origin = request.get("_autodesign_grid_origin_mm")
    if not isinstance(raw_origin, list) or len(raw_origin) != 2:
        return {"status": "fail", "checked_terminal_count": 0,
                "diagnostics": [{"code": "autodesign_terminal_grid_origin_missing"}]}
    origin_x, origin_y = tuple(
        Fraction(_number(value, "autodesign_tht_attach_rules_invalid"))
        for value in raw_origin
    )
    trace_radius = Fraction(_number(request["rules"].get("trace_width_mm"),
                                    "autodesign_tht_attach_rules_invalid")) / 2
    drill_clearance = Fraction(_number(request["rules"].get("clearance_mm"),
                                       "autodesign_tht_attach_rules_invalid"))
    drill_clearance_cells = _fraction_ceil((trace_radius + drill_clearance) / pitch)
    obstacles = request["obstacles"]
    pad_indexes = {identity: index for index, identity in enumerate(physical_pads)}

    for route in routes:
        if route.get("status") != "routed":
            continue
        net_id = route.get("net_id")
        net = net_by_id.get(net_id)
        path = route.get("path")
        if net is None or not isinstance(path, list) or not path:
            diagnostics.append({"code": "autodesign_terminal_route_mapping_invalid"})
            continue
        terminal_ids = route.get("branch_pad_ids")
        if terminal_ids is None:
            terminal_ids = net.get("pad_ids") if len(net.get("pad_ids", [])) == 2 else None
        if (not isinstance(terminal_ids, list) or len(terminal_ids) != 2 or
                any(identity not in physical_pads or identity not in net.get("pad_ids", [])
                    for identity in terminal_ids)):
            diagnostics.append({"code": "autodesign_terminal_route_mapping_invalid",
                                "net_id": net_id})
            continue
        for identity, endpoint in zip((terminal_ids[0], terminal_ids[1]), (path[0], path[-1])):
            pad = physical_pads[identity]
            reached.add(identity)
            if pad.get("net_id") != net_id or pad.get("shape") != "circle":
                diagnostics.append({"code": "autodesign_terminal_pad_model_invalid",
                                    "pad_id": identity, "net_id": net_id})
                continue
            if (not isinstance(endpoint, dict) or type(endpoint.get("x")) is not int or
                    type(endpoint.get("y")) is not int or
                    endpoint["x"] != pad.get("x") or endpoint["y"] != pad.get("y")):
                diagnostics.append({"code": "autodesign_terminal_pad_endpoint_mismatch",
                                    "pad_id": identity, "net_id": net_id})
                continue
            if pad["kind"] == "smd":
                if endpoint.get("layer") != pad.get("layer"):
                    diagnostics.append({"code": "autodesign_terminal_pad_layer_invalid",
                                        "pad_id": identity, "net_id": net_id})
                continue

            try:
                diameter = Fraction(_number(pad.get("diameter_mm")))
                hole_diameter = Fraction(_number(pad.get("hole_diameter_mm")))
                offset_x = _number(pad.get("hole_offset_x_mm"))
                offset_y = _number(pad.get("hole_offset_y_mm"))
                contact_layers = pad.get("layers")
                center_x = Fraction(_number(pad.get("x_mm")))
                center_y = Fraction(_number(pad.get("y_mm")))
                actual_x = origin_x + endpoint["x"] * pitch
                actual_y = origin_y + endpoint["y"] * pitch
            except (AutodesignError, TypeError, ValueError):
                diagnostics.append({"code": "autodesign_tht_attach_geometry_invalid",
                                    "pad_id": identity, "net_id": net_id})
                continue

            contact_layers_valid = (
                isinstance(contact_layers, list) and
                all(isinstance(layer, str) for layer in contact_layers) and
                len(contact_layers) == len(set(contact_layers))
            )
            if (pad.get("plated") is not True or offset_x != 0 or offset_y != 0 or
                    diameter <= hole_diameter or hole_diameter <= 0 or
                    not contact_layers_valid or
                    set(contact_layers) != set(board_layers) or
                    endpoint.get("layer") not in contact_layers):
                diagnostics.append({"code": "autodesign_tht_attach_geometry_invalid",
                                    "pad_id": identity, "net_id": net_id})
                continue

            hole_radius = hole_diameter / 2
            outer_radius = diameter / 2
            delta_x, delta_y = actual_x - center_x, actual_y - center_y
            distance_squared = delta_x * delta_x + delta_y * delta_y
            if (distance_squared <= (hole_radius + trace_radius) ** 2 or
                    distance_squared >= (outer_radius + trace_radius) ** 2):
                diagnostics.append({"code": "autodesign_tht_terminal_not_on_annulus",
                                    "pad_id": identity, "net_id": net_id})
                continue

            expected = (
                max(0, _fraction_floor((center_x - hole_radius - origin_x) / pitch)),
                max(0, _fraction_floor((center_y - hole_radius - origin_y) / pitch)),
                min(request["board"]["width_cells"] - 1,
                    _fraction_ceil((center_x + hole_radius - origin_x) / pitch)),
                min(request["board"]["height_cells"] - 1,
                    _fraction_ceil((center_y + hole_radius - origin_y) / pitch)),
            )
            pad_index = pad_indexes[identity]
            expected_id = f"tht-drill:{pad_index}"
            drill_obstacle = next((obstacle for obstacle in obstacles
                                   if obstacle.get("id") == expected_id and
                                   (obstacle.get("min_x"), obstacle.get("min_y"),
                                    obstacle.get("max_x"), obstacle.get("max_y")) == expected and
                                   isinstance(obstacle.get("layers"), list) and
                                   all(isinstance(layer, str) for layer in obstacle["layers"]) and
                                   set(obstacle["layers"]) == set(contact_layers)), None)
            if drill_obstacle is None:
                diagnostics.append({"code": "autodesign_tht_drill_obstacle_missing",
                                    "pad_id": identity, "net_id": net_id})
                continue
            if (drill_obstacle["min_x"] - drill_clearance_cells <= endpoint["x"] <=
                    drill_obstacle["max_x"] + drill_clearance_cells and
                    drill_obstacle["min_y"] - drill_clearance_cells <= endpoint["y"] <=
                    drill_obstacle["max_y"] + drill_clearance_cells):
                diagnostics.append({"code": "autodesign_tht_endpoint_in_drill_clearance",
                                    "pad_id": identity, "net_id": net_id})

    for identity, pad in physical_pads.items():
        if pad.get("net_id") is not None and identity not in reached:
            diagnostics.append({"code": "autodesign_terminal_pad_not_routed",
                                "pad_id": identity, "net_id": pad.get("net_id")})

    return {"status": "pass" if not diagnostics else "fail",
            "checked_terminal_count": len(reached), "diagnostics": diagnostics}


def _route_net_spec(pads, net):
    endpoints = [pads[identity] for identity in net["pad_ids"]]
    return {"id": net["id"],
            "start": {"x": endpoints[0]["x"], "y": endpoints[0]["y"],
                      "layers": _endpoint_layers(endpoints[0])},
            "end": {"x": endpoints[1]["x"], "y": endpoints[1]["y"],
                    "layers": _endpoint_layers(endpoints[1])},
            "allowed_layers": list(net["allowed_layers"]),
            "max_vias": net["max_vias"],
            **{key: net[key] for key in ("trace_width_mm", "clearance_mm", "via_diameter_mm",
                                         "via_clearance_mm", "via_drill_mm", "minimum_trace_width_mm",
                                         "trace_width_requested_mm", "trace_width_selection") if key in net}}


def _differential_pair_quality(pair, routes):
    summary = {
        "pair_id": pair.get("pair_id"),
        "status": "unknown",
        "scope": "software_grid_estimate_only",
        "length_skew_mm_estimate": None,
        "via_count_per_leg": None,
        "bend_count_per_leg": None,
    }
    if not isinstance(routes, list) or len(routes) != 2 or any(not isinstance(route, dict) for route in routes):
        return summary
    expected_nets = {pair.get("positive_net_id"), pair.get("negative_net_id")}
    if len(expected_nets) != 2 or {route.get("net_id") for route in routes} != expected_nets:
        return summary
    if any(route.get("status") == "unrouted" for route in routes):
        summary["status"] = "not_routed"
        return summary
    if any(route.get("status") != "routed" for route in routes):
        return summary
    costs = [route.get("cost") for route in routes]
    if any(not isinstance(cost, dict) for cost in costs):
        return summary
    via_counts = [cost.get("via_count") for cost in costs]
    bend_counts = [cost.get("bend_count") for cost in costs]
    raw_lengths = [cost.get("length_mm_estimate") for cost in costs]
    if (any(isinstance(value, bool) or not isinstance(value, int) or value < 0 for value in via_counts) or
            any(isinstance(value, bool) or not isinstance(value, int) or value < 0 for value in bend_counts) or
            any(not isinstance(value, str) for value in raw_lengths)):
        return summary
    try:
        lengths = [Decimal(value) for value in raw_lengths]
    except (InvalidOperation, ValueError):
        return summary
    if any(not value.is_finite() or value < 0 for value in lengths):
        return summary
    if via_counts[0] != via_counts[1] or bend_counts[0] != bend_counts[1]:
        return summary
    summary.update({
        "status": "observed",
        "length_skew_mm_estimate": format(abs(lengths[0] - lengths[1]).normalize(), "f"),
        "via_count_per_leg": via_counts[0],
        "bend_count_per_leg": bend_counts[0],
    })
    return summary


def _differential_pair_route_failure(nets, pair, error_code):
    if error_code in {
        "differential_pair_endpoint_alignment_unsupported",
        "differential_pair_endpoint_spacing_mismatch",
        "differential_pair_translation_outside_board",
    }:
        diagnostic_code = "differential_pair_spacing_violation"
    elif error_code == "differential_pair_obstacle_limit_exceeded":
        diagnostic_code = "differential_pair_obstacle_limit_exceeded"
    else:
        diagnostic_code = "differential_pair_route_invalid"
    diagnostic = {"code": diagnostic_code, "pair_id": pair["pair_id"],
                  "reason": error_code}
    routes = [{
        "net_id": net_id, "status": "unrouted", "path": [], "vias": [],
        "cost": None, "reason": error_code,
    } for net_id in (pair["positive_net_id"], pair["negative_net_id"])]
    return {
        "routes": routes,
        "independent_verification": {
            "status": "fail", "diagnostics": [diagnostic],
            "checked_route_count": len(routes), "routed_count": 0,
            "unrouted_count": len(routes), "congested_count": 0,
            "pad_contact_status": "not_checked",
            "native_drc": "not_performed",
            "electrical_connectivity": "not_performed",
            "manufacturing_validation": "not_performed",
        },
        "pad_contact_verification": {"status": "not_checked", "diagnostics": []},
        "differential_pair_verification": [{
            "pair_id": pair["pair_id"], "status": "fail",
            "diagnostics": [diagnostic],
            "software_grid_estimate": _differential_pair_quality(pair, routes),
        }],
        "eligible": False,
        "summary": {
            "total_nets": len(nets), "routed_nets": 0, "via_count": 0,
            "length_mm_estimate": "0", "bend_count": 0,
            "negotiated_congestion_penalty": 0,
        },
    }


def _differential_pair_route_orders(pads, nets, pairs):
    nets_by_id = {row["id"]: row for row in nets}
    pair_by_id = {row["pair_id"]: row for row in pairs}

    def route_facts(pair):
        pair_nets = [_route_net_spec(pads, nets_by_id[identity])
                     for identity in (pair["positive_net_id"], pair["negative_net_id"])]
        distance = sum(abs(row["start"][axis] - row["end"][axis])
                       for row in pair_nets for axis in ("x", "y"))
        common_layers = set(pair_nets[0]["allowed_layers"]) & set(pair_nets[1]["allowed_layers"])
        for row in pair_nets:
            common_layers.intersection_update(row["start"]["layers"])
            common_layers.intersection_update(row["end"]["layers"])
        via_budget = min(row["max_vias"] for row in pair_nets)
        return distance, len(common_layers), via_budget

    facts_by_id = {pair["pair_id"]: route_facts(pair) for pair in pairs}
    stable = sorted(pairs, key=lambda row: row["pair_id"])
    constraint_first = sorted(stable, key=lambda pair: (
        facts_by_id[pair["pair_id"]][1], facts_by_id[pair["pair_id"]][2],
        -facts_by_id[pair["pair_id"]][0], pair["pair_id"],
    ))
    orders = [("stable_pair_id", stable), ("constraint_first", constraint_first)]
    if len(pairs) <= 8:
        longest_first = sorted(stable, key=lambda pair: (-facts_by_id[pair["pair_id"]][0],
                                                         pair["pair_id"]))
        orders.append(("longest_first", longest_first))

    result, seen = [], set()
    for name, ordered in orders:
        pair_ids = tuple(row["pair_id"] for row in ordered)
        if pair_ids not in seen:
            result.append((name, tuple(pair_by_id[identity] for identity in pair_ids)))
            seen.add(pair_ids)
    return result


def _route_layout_differential_pair_attempt(pads, nets, request, pad_obstacles, pairs):
    nets_by_id = {row["id"]: row for row in nets}
    paired_net_ids = {net_id for pair in pairs
                      for net_id in (pair["positive_net_id"], pair["negative_net_id"])}
    pair_routes, pair_checks, routed_obstacles = [], [], []
    for pair_index, pair in enumerate(pairs):
        positive_id, negative_id = pair["positive_net_id"], pair["negative_net_id"]
        pair_nets = [_route_net_spec(pads, nets_by_id[identity])
                     for identity in (positive_id, negative_id)]
        pair_pad_ids = set(nets_by_id[positive_id]["pad_ids"] +
                           nets_by_id[negative_id]["pad_ids"])
        obstacles = [
            *request["obstacles"],
            *(obstacle for owner, obstacle in routed_obstacles
              if owner not in {positive_id, negative_id}),
            *(obstacle for identity, obstacle in pad_obstacles.items()
              if identity not in pair_pad_ids),
        ]
        if len(obstacles) > MAX_OBSTACLES:
            failed = _differential_pair_route_failure(
                nets, pair, "differential_pair_obstacle_limit_exceeded",
            )
            pair_routes.extend(failed["routes"])
            pair_checks.extend(failed["differential_pair_verification"])
            continue
        pair_request = {**request, "obstacles": obstacles, "nets": pair_nets,
                        "differential_pairs": [pair]}
        try:
            paired = route_differential_pair(
                pair_request, pair_id=pair["pair_id"],
                positive_net_id=positive_id, negative_net_id=negative_id,
                pair_spacing_mm=pair["pair_spacing_mm"],
                pair_spacing_tolerance_mm=pair["pair_spacing_tolerance_mm"],
            )
        except RoutingError as error:
            code = str(error)
            if code == "differential_pair_spacing_below_trace_clearance":
                raise AutodesignError("autodesign_differential_pair_rules_unsupported") from None
            if code in {"differential_pair_spec_invalid", "differential_pair_spacing_invalid",
                        "differential_pair_net_missing"}:
                raise AutodesignError("autodesign_differential_pair_route_invalid") from None
            failed = _differential_pair_route_failure(nets, pair, code)
            pair_routes.extend(failed["routes"])
            pair_checks.extend(failed["differential_pair_verification"])
            continue
        pair_check = verify_route_candidate(pair_request, paired)
        pair_routes.extend({
            **route,
            **{key: nets_by_id[route["net_id"]][key]
               for key in ("trace_width_mm", "clearance_mm", "via_diameter_mm",
                           "via_clearance_mm", "via_drill_mm", "minimum_trace_width_mm",
                           "trace_width_requested_mm", "trace_width_selection")
               if key in nets_by_id[route["net_id"]]},
        } for route in paired["routes"])
        pair_checks.append({"pair_id": pair["pair_id"], "status": pair_check["status"],
                            "diagnostics": pair_check["diagnostics"],
                            "software_grid_estimate": _differential_pair_quality(
                                pair, paired["routes"]),
                            })
        for route_index, route in enumerate(paired["routes"]):
            if route["status"] == "routed":
                routed_obstacles.extend(_branch_obstacles(
                    route, route["net_id"], f"autodesign-pair-{pair_index}-{route_index}",
                    request["board"]["layers"],
                ))

    nonpaired_nets = [row for row in nets if row["id"] not in paired_net_ids]
    ordinary = None
    if nonpaired_nets:
        ordinary_request = {
            **request,
            "obstacles": [*request["obstacles"],
                          *(obstacle for _, obstacle in routed_obstacles)],
        }
        ordinary_request.pop("differential_pairs", None)
        ordinary = _route_layout(pads, nonpaired_nets, ordinary_request, pad_obstacles)

    ordinary_routes = [] if ordinary is None else ordinary["routes"]
    routes = [*pair_routes, *ordinary_routes]
    net_order = {row["id"]: index for index, row in enumerate(nets)}
    routes.sort(key=lambda row: (net_order[row["net_id"]], row.get("branch_index", -1)))

    verification_nets, verification_routes, branch_owners = [], [], {}
    route_ids = set()
    for index, route in enumerate(routes):
        logical_id = route["net_id"]
        if logical_id in paired_net_ids:
            verifier_id = logical_id
            source = _route_net_spec(pads, nets_by_id[logical_id])
        else:
            verifier_id = f"autodesign-verified-route-{index}"
            while verifier_id in route_ids or verifier_id in paired_net_ids:
                verifier_id += "-x"
            logical_net = nets_by_id[logical_id]
            terminal_ids = route.get("branch_pad_ids", logical_net["pad_ids"])
            if len(terminal_ids) != 2:
                raise AutodesignError("autodesign_terminal_route_mapping_invalid")
            source = _route_net_spec(pads, {**logical_net, "pad_ids": terminal_ids})
            source["id"] = verifier_id
        if verifier_id in route_ids:
            raise AutodesignError("autodesign_differential_pair_route_invalid")
        route_ids.add(verifier_id)
        verification_nets.append(source)
        verification_routes.append({**route, "net_id": verifier_id})
        branch_owners[verifier_id] = logical_id

    verification_request = {**request, "nets": verification_nets}
    combined = verify_route_candidate(
        verification_request, {"routes": verification_routes}, branch_owners=branch_owners,
    )
    contact = _verify_pad_contacts(pads, nets, routes, request)
    statuses = [combined["status"], contact["status"],
                *(row["status"] for row in pair_checks)]
    diagnostics = list(combined["diagnostics"])
    if ordinary is not None:
        ordinary_verification = ordinary["independent_verification"]
        statuses.append(ordinary_verification["status"])
        diagnostics.extend(ordinary_verification["diagnostics"])
        statuses.extend(row["status"] for row in ordinary["pad_obstacle_verification"])
        diagnostics.extend(diagnostic for row in ordinary["pad_obstacle_verification"]
                           for diagnostic in row["diagnostics"])
    diagnostics.extend(diagnostic for row in pair_checks for diagnostic in row["diagnostics"])
    diagnostics.extend(contact["diagnostics"])
    if "fail" in statuses:
        status = "fail"
    elif "unknown" in statuses:
        status = "unknown"
    elif all(item == "pass" for item in statuses):
        status = "pass"
    else:
        status = "partial"
    verification = {**combined, "status": status,
                    "combined_grid_status": combined["status"],
                    "diagnostics": diagnostics,
                    "checked_route_count": len(routes),
                    "routed_count": sum(row["status"] == "routed" for row in routes),
                    "unrouted_count": sum(row["status"] == "unrouted" for row in routes),
                    "congested_count": sum(row["status"] == "congested" for row in routes),
                    "pad_contact_status": contact["status"],
                    "native_drc": "not_performed",
                    "electrical_connectivity": "not_performed",
                    "manufacturing_validation": "not_performed"}
    ordinary_summary = {} if ordinary is None else ordinary["summary"]
    summary = {
        "total_nets": len(nets),
        "routed_nets": ordinary_summary.get("routed_nets", 0) +
                       sum(row["net_id"] in paired_net_ids and row["status"] == "routed"
                           for row in pair_routes),
        "via_count": sum(len(row.get("vias", [])) for row in routes),
        "length_mm_estimate": str(sum(
            (Decimal(row["cost"]["length_mm_estimate"]) for row in routes if row.get("cost")),
            Decimal(0),
        )),
        "bend_count": sum((row.get("cost") or {}).get("bend_count", 0) for row in routes),
        "negotiated_congestion_penalty": sum(
            (row.get("cost") or {}).get("negotiated_congestion_penalty", 0) for row in routes
        ),
    }
    if "total_branches" in ordinary_summary:
        summary["total_branches"] = ordinary_summary["total_branches"] + len(pair_routes)
        summary["routed_branches"] = ordinary_summary.get("routed_branches", 0) + sum(
            row["status"] == "routed" for row in pair_routes
        )
    result = {} if ordinary is None else ordinary
    result.update({
        "routes": routes,
        "independent_verification": verification,
        "pad_contact_verification": contact,
        "differential_pair_verification": pair_checks,
        "eligible": status == "pass" and (ordinary is None or ordinary["eligible"]),
        "summary": summary,
    })
    return result


def _route_layout_differential_pairs(pads, nets, request, pad_obstacles):
    pairs = request["differential_pairs"]
    attempts, candidates = [], []
    for order_name, ordered_pairs in _differential_pair_route_orders(pads, nets, pairs):
        result = _route_layout_differential_pair_attempt(
            pads, nets, request, pad_obstacles, ordered_pairs,
        )
        result["differential_pair_routing_order"] = order_name
        result["differential_pair_ids"] = [row["pair_id"] for row in ordered_pairs]
        candidates.append(result)
        attempts.append({
            "order": order_name,
            "pair_ids": list(result["differential_pair_ids"]),
            "status": result["independent_verification"]["status"],
            "eligible": result["eligible"],
            "routed_nets": result["summary"]["routed_nets"],
            "via_count": result["summary"]["via_count"],
            "length_mm_estimate": result["summary"]["length_mm_estimate"],
            "bend_count": result["summary"]["bend_count"],
            "negotiated_congestion_penalty":
                result["summary"]["negotiated_congestion_penalty"],
            "differential_pair_verification": deepcopy(result["differential_pair_verification"]),
        })
    passing_index = min(
        (index for index, row in enumerate(attempts)
         if row["eligible"] and row["status"] == "pass"),
        key=lambda index: (
            attempts[index]["via_count"],
            Decimal(attempts[index]["length_mm_estimate"]),
            attempts[index]["bend_count"],
            attempts[index]["negotiated_congestion_penalty"],
            -attempts[index]["routed_nets"], index,
        ),
        default=None,
    )
    for index, row in enumerate(attempts):
        row["selected"] = index == passing_index
    chosen_index = 0 if passing_index is None else passing_index
    chosen = candidates[chosen_index]
    chosen["differential_pair_routing_order_trials"] = attempts
    chosen["selected_differential_pair_routing_order"] = (
        None if passing_index is None else attempts[passing_index]["order"])
    return chosen


def _route_layout(pads, nets, request, pad_obstacles):
    if request.get("differential_pairs"):
        return _route_layout_differential_pairs(pads, nets, request, pad_obstacles)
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
                            "allowed_layers": list(row["allowed_layers"]), "max_vias": row["max_vias"],
                            **{key: row[key] for key in ("trace_width_mm", "clearance_mm", "via_diameter_mm",
                                                         "via_clearance_mm", "via_drill_mm",
                                                         "minimum_trace_width_mm", "trace_width_requested_mm",
                                                         "trace_width_selection") if key in row}})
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
            route_rules = {key: net[key] for key in ("trace_width_mm", "clearance_mm", "via_diameter_mm",
                                                     "via_clearance_mm", "via_drill_mm",
                                                     "minimum_trace_width_mm", "trace_width_requested_mm",
                                                     "trace_width_selection") if key in net}
            if route_rules:
                route = {**route, **route_rules}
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
    contact_verification = _verify_pad_contacts(pads, nets, routes, request)
    verification["pad_contact_status"] = contact_verification["status"]
    verification["diagnostics"].extend(contact_verification["diagnostics"])
    if contact_verification["status"] != "pass":
        verification["status"] = "fail"
    eligible = (verification["status"] == "pass" and
                all(check["status"] == "pass" for check in checks) and
                contact_verification["status"] == "pass")
    return {"routes": routes, "independent_verification": verification,
            "pad_obstacle_verification": checks, "eligible": eligible,
            "pad_contact_verification": contact_verification,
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
                 "branch_pad_ids": list(branch["branch_pad_ids"]),
                 **{key: logical_net[key] for key in ("trace_width_mm", "clearance_mm", "via_diameter_mm",
                                                      "via_clearance_mm", "via_drill_mm",
                                                      "minimum_trace_width_mm", "trace_width_requested_mm",
                                                      "trace_width_selection")
                    if key in logical_net}}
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
    contact_verification = _verify_pad_contacts(
        pads, list(nets_by_id.values()), routes, request)
    verification_statuses.append(contact_verification["status"])
    diagnostics.extend(contact_verification["diagnostics"])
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
        "pad_contact_status": contact_verification["status"],
        "native_drc": "not_performed",
        "electrical_connectivity": "not_performed",
        "manufacturing_validation": "not_performed",
    }
    return {
        "routes": routes,
        "independent_verification": verification,
        "pad_obstacle_verification": checks,
        "pad_contact_verification": contact_verification,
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
                **{key: logical_net[key] for key in ("trace_width_mm", "clearance_mm", "via_diameter_mm",
                                                     "via_clearance_mm", "via_drill_mm",
                                                     "minimum_trace_width_mm", "trace_width_requested_mm",
                                                     "trace_width_selection")
                   if key in logical_net},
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
                                         "width_mm": route.get("trace_width_mm", rules["trace_width_mm"])})
            else:
                route_operations.append({"type": "via.candidate", "net_id": route["net_id"],
                                         "center_mm": start, "from_layer": first["layer"],
                                         "to_layer": second["layer"],
                                         "via_type": "through",
                                         "diameter_mm": route.get("via_diameter_mm", rules["via_diameter_mm"]),
                                         "drill_mm": route.get("via_drill_mm", rules.get("via_drill_mm"))})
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
    Operations are data-only candidates. A requested candidate ID is selected
    only after the current run regenerates it and verifies it. Missing via
    drills and native mapping keep results non-executable by any EDA adapter.
    """
    placement_problem, pads, nets, origin, pitch, request = _prepare(problem)
    requested_candidate_present = "requested_candidate_id" in problem
    requested_candidate_id = problem.get("requested_candidate_id")
    if requested_candidate_present and (not isinstance(requested_candidate_id, str) or
            not re.fullmatch(r'[0-9a-f]{64}', requested_candidate_id)):
        raise AutodesignError('autodesign_candidate_selection_invalid')
    placements = generate_placement_candidates(placement_problem)
    raw_grouping = placement_problem.get("topology_grouping")
    placement_grouping = None
    functional_groups = placement_problem.get("functional_groups")
    declared_group_count = sum(
        isinstance(group, dict) and group.get("source") == raw_grouping.get("basis")
        for group in functional_groups
    ) if isinstance(functional_groups, list) and isinstance(raw_grouping, dict) else 0
    if (isinstance(raw_grouping, dict) and
            raw_grouping.get("algorithm") == "greedy_modularity_v1" and
            raw_grouping.get("status") in {"derived", "no_clusters", "omitted"} and
            raw_grouping.get("basis") in {
                "observed_pcb_ir_net_membership", "observed_schematic_connectivity",
            } and type(raw_grouping.get("cluster_count")) is int and
            0 <= raw_grouping["cluster_count"] <= 2048 and
            raw_grouping["cluster_count"] == declared_group_count and
            raw_grouping.get("semantic_function_inferred") is False and
            ((raw_grouping["status"] == "derived") == (raw_grouping["cluster_count"] > 0))):
        placement_grouping = {
            "algorithm": raw_grouping["algorithm"],
            "status": raw_grouping["status"],
            "basis": raw_grouping["basis"],
            "cluster_count": raw_grouping["cluster_count"],
            "semantic_function_inferred": False,
        }
    candidates = []
    candidate_drill_obstacles = {}
    for row in placements["candidates"]:
        try:
            transformed, obstacles, drill_obstacles = _transformed_pads(
                pads, row["candidate"], origin, pitch, request)
        except AutodesignError as error:
            if str(error) not in {"autodesign_pad_off_grid",
                                  "autodesign_tht_attach_cell_unavailable"}:
                raise
            candidates.append({"placement_candidate_id": row["candidate_id"], "eligible": False,
                               "reason": str(error), "pareto_optimal": False})
            continue
        candidate_request = {**request, "obstacles": [*request["obstacles"], *drill_obstacles]}
        candidate_drill_obstacles[row["candidate_id"]] = drill_obstacles
        routed = _route_layout(transformed, nets, candidate_request, obstacles)
        candidates.append({"placement_candidate_id": row["candidate_id"], "eligible": routed["eligible"],
                           "placement": row["candidate"], "placement_objectives": row["raw_objectives"],
                           "pads": list(transformed.values()), "routing": routed,
                           "pareto_optimal": False})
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
    if requested_candidate_present:
        requested = next((row for row in eligible
                          if row["placement_candidate_id"] == requested_candidate_id and
                          row["routing"].get("independent_verification", {}).get("status") == "pass"), None)
        if requested is None:
            raise AutodesignError('autodesign_requested_candidate_unverified')
        selected_id = requested_candidate_id
    selected_row = next((row for row in eligible if row["placement_candidate_id"] == selected_id), None)
    selected = deepcopy(selected_row) if selected_row is not None else None
    if selected is not None:
        selected_drill_obstacles = candidate_drill_obstacles.get(selected_id, [])
        selected_request = {**request, "obstacles": [*request["obstacles"], *selected_drill_obstacles]}
        selected["preview_geometry"] = _preview_geometry(
            placement_problem, selected_request, origin, pitch,
        )
        selected["operations"] = _operations(selected["placement"], selected["routing"], origin, pitch, request["rules"])
    chosen = ({"layout_candidate_id": selected["placement_candidate_id"],
               "routing_status": "routed" if selected["routing"]["summary"]["routed_nets"] ==
               selected["routing"]["summary"]["total_nets"] else "partial",
               "independent_verification_status": selected["routing"]["independent_verification"]["status"]}
              if selected is not None else None)
    selection = {
        "policy": "requested_verified_candidate_recompute/1" if requested_candidate_present
        else "pareto_minimax_normalized_regret/1",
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
    if requested_candidate_present:
        selection["requested_candidate_id"] = requested_candidate_id
    result = {"schema": "pcb-agent-autodesign/1", "status": "candidate" if selected else "infeasible",
            "candidate_only": True, "candidate_count": len(candidates), "eligible_candidate_count": len(eligible),
            "chosen": chosen, "selected": selected, "candidates": candidates,
            "pareto_candidate_ids": [row["placement_candidate_id"] for row in candidates
                                     if row["placement_candidate_id"] in pareto_ids],
            "selection": selection,
            "eda_access": False, "design_writes": 0,
            "eda_written": False, "drc_verified": False, "manufacturing_verified": False,
            "limitations": ["Empty rectangular mm board with one-layer SMD or zero-offset round plated THT pads whose drill/annulus contact is known and grid-resolvable.",
                            "Multi-terminal nets use deterministic Manhattan spanning-tree branches; this is a grid candidate, not a native connection proof.",
                            "Quarter-turns are counterclockwise around component centers; mirrored components are unsupported.",
                            "Routing uses conservative pad rectangles and bounded order trials; it may reject routable boards.",
                            "Grid checks do not prove native DRC, connected copper, stackup, via drilling or manufacturing.",
                            "Typed operations are candidates without host identity binding or native object mapping; they are not executable."]}
    if placement_grouping is not None:
        result["placement_grouping"] = placement_grouping
    if requested_candidate_present:
        result["candidate_reselection"] = {
            "schema": "pcb-agent-candidate-reselection/1",
            "status": "recomputed_verified_candidate_selected",
            "requested_candidate_id": requested_candidate_id,
            "selected_candidate_id": selected_id,
            "independent_verification": selected["routing"]["independent_verification"]["status"],
            "eda_written": False,
        }
    return result
