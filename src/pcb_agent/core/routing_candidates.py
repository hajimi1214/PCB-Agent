"""Deterministic multi-objective routing candidates built on the grid router.

Only objective weights vary between runs. Geometry, layers, endpoints,
clearances, obstacle maps, and via budgets remain the caller's hard rules.
Every result is independently checked against the original request.
"""
from __future__ import annotations

from copy import deepcopy
from decimal import Decimal, InvalidOperation
from typing import Any

from pcb_agent.core.route_verifier import verify_route_candidate
from pcb_agent.core.routing import (
    ROUTING_OBJECTIVE_PROFILE_PLANAR_COSTS, RoutingError, route_board,
)


_PROFILES = (
    ("balanced", 1, 1, 1, 1),
    ("shorter_planar_path", 1, 1, 1,
     ROUTING_OBJECTIVE_PROFILE_PLANAR_COSTS["shorter_planar_path"] //
     ROUTING_OBJECTIVE_PROFILE_PLANAR_COSTS["balanced"]),
    ("few_vias", 4, 1, 1, 1),
    ("few_bends", 1, 4, 1, 1),
    ("congestion_aware", 1, 1, 4, 1),
)


class RoutingCandidatesError(ValueError):
    """Stable input error raised before candidate routing begins."""


def _cost(value: Any, name: str, *, minimum: int, default: int | None = None) -> int:
    if value is None and default is not None:
        return default
    if isinstance(value, bool) or not isinstance(value, int) or value < minimum or value > 1_000_000:
        raise RoutingCandidatesError(f"{name}_invalid")
    return value


def _scaled_cost(value: int, factor: float, *, minimum: int) -> int:
    return min(1_000_000, max(minimum, round(value * factor)))


def _objective_profiles(request: Any) -> list[tuple[str, dict]]:
    if not isinstance(request, dict) or not isinstance(request.get("rules"), dict):
        raise RoutingCandidatesError("routing_rules_required")
    rules = request["rules"]
    via_cost = _cost(rules.get("via_cost"), "via_cost", minimum=1)
    bend_cost = _cost(rules.get("bend_cost"), "bend_cost", minimum=0, default=0)
    congestion_cost = _cost(rules.get("congestion_cost"), "congestion_cost", minimum=1, default=100)
    planar_cost = _cost(rules.get("planar_cost"), "planar_cost", minimum=1, default=1)
    profiles = []
    for name, via_scale, bend_scale, congestion_scale, planar_scale in _PROFILES:
        candidate_request = deepcopy(request)
        candidate_rules = candidate_request["rules"]
        candidate_rules["via_cost"] = _scaled_cost(via_cost, via_scale, minimum=1)
        candidate_rules["bend_cost"] = _scaled_cost(bend_cost, bend_scale, minimum=0)
        candidate_rules["congestion_cost"] = _scaled_cost(congestion_cost, congestion_scale, minimum=1)
        candidate_rules["planar_cost"] = _scaled_cost(planar_cost, planar_scale, minimum=1)
        profiles.append((name, candidate_request))
    return profiles


def _signature(candidate: dict) -> tuple:
    """Return a stable physical-path identity, independent of cost metadata."""
    return tuple(
        (
            route.get("net_id"),
            tuple((point.get("x"), point.get("y"), point.get("layer"))
                  for point in route.get("path", []) if isinstance(point, dict)),
            tuple((via.get("x"), via.get("y"), via.get("from_layer"), via.get("to_layer"))
                  for via in route.get("vias", []) if isinstance(via, dict)),
        )
        for route in sorted(candidate.get("routes", []), key=lambda row: str(row.get("net_id")))
        if isinstance(route, dict)
    )


def _metrics(candidate: dict) -> dict:
    routes = candidate.get("routes", [])
    routed = [row for row in routes if isinstance(row, dict) and row.get("status") == "routed"]
    congested = [row for row in routes if isinstance(row, dict) and row.get("status") == "congested"]
    lengths: list[Decimal] = []
    for row in routed + congested:
        cost = row.get("cost")
        value = cost.get("length_mm_estimate") if isinstance(cost, dict) else None
        try:
            length = Decimal(value)
        except (InvalidOperation, TypeError, ValueError):
            continue
        if length.is_finite() and length >= 0:
            lengths.append(length)
    total_length = sum(lengths, Decimal(0))
    return {
        "routed_nets": len(routed),
        "congested_nets": len(congested),
        "unrouted_nets": sum(1 for row in routes if isinstance(row, dict) and row.get("status") == "unrouted"),
        "total_length_mm_estimate": str(total_length),
        "via_count": sum(len(row.get("vias", [])) for row in routed + congested),
        "bend_count": sum(
            row.get("cost", {}).get("bend_count", 0)
            for row in routed + congested if isinstance(row.get("cost"), dict)
        ),
        "congestion_cells": candidate.get("summary", {}).get("congestion_cells", 0),
    }


def _dominates(left: dict, right: dict) -> bool:
    left_length = Decimal(left["total_length_mm_estimate"])
    right_length = Decimal(right["total_length_mm_estimate"])
    left_values = (left_length, left["via_count"], left["bend_count"], left["congestion_cells"])
    right_values = (right_length, right["via_count"], right["bend_count"], right["congestion_cells"])
    return all(a <= b for a, b in zip(left_values, right_values)) and any(
        a < b for a, b in zip(left_values, right_values))


def generate_routing_candidates(request: dict) -> dict:
    """Run a bounded set of objective configurations without weakening rules.

    Candidate status is based on :func:`verify_route_candidate` against the
    unchanged original request. ``eligible`` means only that the independent
    grid verifier passed; it is not native EDA DRC or electrical validation.
    """
    candidates_by_signature: dict[tuple, dict] = {}
    for profile_name, profile_request in _objective_profiles(request):
        routed = route_board(profile_request)
        verification = verify_route_candidate(request, routed)
        signature = _signature(routed)
        objective_costs = {
            "via_cost": profile_request["rules"]["via_cost"],
            "bend_cost": profile_request["rules"]["bend_cost"],
            "congestion_cost": profile_request["rules"]["congestion_cost"],
            "planar_cost": profile_request["rules"]["planar_cost"],
        }
        existing = candidates_by_signature.get(signature)
        if existing is not None:
            existing["profiles"].append(profile_name)
            existing["objective_costs"].append({"profile": profile_name, **objective_costs})
            continue
        metrics = _metrics(routed)
        candidates_by_signature[signature] = {
            "profiles": [profile_name],
            "objective_costs": [{"profile": profile_name, **objective_costs}],
            "eligible": verification.get("status") == "pass",
            "verification": verification,
            "metrics": metrics,
            "route_candidate": routed,
            "pareto_optimal": False,
        }

    candidates = list(candidates_by_signature.values())
    eligible = [row for row in candidates if row["eligible"]]
    for candidate in eligible:
        candidate["pareto_optimal"] = not any(
            other is not candidate and _dominates(other["metrics"], candidate["metrics"])
            for other in eligible
        )

    # Keep presentation and IDs stable across runs, including when some
    # profiles converge on the same paths and are deduplicated.
    candidates.sort(key=lambda row: (
        not row["eligible"],
        Decimal(row["metrics"]["total_length_mm_estimate"]),
        row["metrics"]["via_count"],
        row["metrics"]["bend_count"],
        row["profiles"][0],
    ))
    for index, candidate in enumerate(candidates, start=1):
        candidate["candidate_id"] = f"route-{index}"

    return {
        "algorithm": "pcb-agent-multi-objective-routing/1",
        "candidate_only": True,
        "hard_rules_modified": False,
        "eda_written": False,
        "native_drc": "not_performed",
        "electrical_connectivity": "not_performed",
        "manufacturing_validation": "not_performed",
        "summary": {
            "profile_runs": len(_PROFILES),
            "unique_candidates": len(candidates),
            "independently_verified_candidates": sum(row["eligible"] for row in candidates),
            "pareto_candidates": sum(row["pareto_optimal"] for row in candidates),
        },
        "candidates": candidates,
        "limitations": [
            "Objective profiles vary via, bend, planar movement, and negotiated-congestion costs; electrical and manufacturing constraints are unchanged.",
            "Only candidates passing the independent grid verifier are marked eligible; native EDA DRC and electrical connectivity are not tested.",
            "Rectangular obstacles and grid paths are approximations, not native copper geometry.",
        ],
    }
