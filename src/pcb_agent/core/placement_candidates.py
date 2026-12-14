"""Bounded deterministic placement trade-off generation.

Each profile delegates hard legalization to the core placement optimizer.
Candidates are deduplicated by their complete placement identity and compared
on the underlying (unweighted) objective vector; profile-weighted totals are
kept only as within-profile strategy scores.
"""
from __future__ import annotations

from copy import deepcopy
from decimal import Decimal, InvalidOperation
import hashlib
import json
from typing import Any

from pcb_agent.core.placement import PlacementError, optimize_placement


SCHEMA = "pcb-agent-placement-candidate-set/1"
_METRICS = {
    "weighted_hpwl": ("net_weight", "hpwl"),
    "functional_group_spread": ("group_weight", "functional_group_spread"),
    "movement_from_current": ("movement_weight", "movement_from_current"),
    "placement_spread": ("spread_weight", "placement_spread"),
}
_PROFILES: tuple[tuple[str, dict[str, str], str], ...] = (
    ("balanced", {"net_weight": "1", "group_weight": "1", "movement_weight": "0.05",
                   "spread_weight": "0.1"}, "连接、功能分组、位姿稳定与整体范围综合平衡"),
    ("connectivity", {"net_weight": "4", "group_weight": "1", "movement_weight": "0.02",
                       "spread_weight": "0.05"}, "优先缩短已知网络和功能组的几何跨度"),
    ("compact", {"net_weight": "0.5", "group_weight": "0.5", "movement_weight": "0.02",
                 "spread_weight": "2"}, "优先压缩器件整体布局范围"),
    ("stability", {"net_weight": "0.5", "group_weight": "0.5", "movement_weight": "4",
                   "spread_weight": "0.05"}, "优先减少相对现有位姿的移动"),
)


def _raw_metrics(candidate: dict, weights: dict[str, str]) -> dict[str, str]:
    result = {}
    for metric, (weight_name, raw_name) in _METRICS.items():
        try:
            value = Decimal(candidate["objective"][metric]) / Decimal(weights[weight_name])
        except (KeyError, InvalidOperation, ArithmeticError):
            raise PlacementError("placement_candidate_objective_invalid") from None
        if not value.is_finite():
            raise PlacementError("placement_candidate_objective_invalid")
        result[raw_name] = format(value, "f")
    return result


def _dominates(left: dict[str, str], right: dict[str, str]) -> bool:
    left_values = {key: Decimal(value) for key, value in left.items()}
    right_values = {key: Decimal(value) for key, value in right.items()}
    return all(left_values[key] <= right_values[key] for key in left_values) and \
        any(left_values[key] < right_values[key] for key in left_values)


def generate_placement_candidates(problem: dict[str, Any]) -> dict[str, Any]:
    """Run four fixed objective profiles and return a deduplicated candidate set.

    Candidate count is bounded by the four built-in profiles. A profile that
    cannot place the board is reported as infeasible; it never relaxes a hard
    constraint or substitutes guessed component geometry.
    """
    if not isinstance(problem, dict):
        raise PlacementError("placement_problem_invalid")

    candidates_by_id: dict[str, dict[str, Any]] = {}
    profile_choices: dict[str, str | None] = {}
    profile_status: dict[str, dict[str, str | None]] = {}
    for profile_name, weights, description in _PROFILES:
        profiled_problem = deepcopy(problem)
        profiled_problem["objectives"] = weights
        candidate = optimize_placement(profiled_problem)
        if candidate.get("feasible") is not True:
            profile_choices[profile_name] = None
            profile_status[profile_name] = {"status": "infeasible", "candidate_id": None}
            continue

        candidate_id = candidate.get("candidate_id")
        if not isinstance(candidate_id, str) or len(candidate_id) != 64:
            raise PlacementError("placement_candidate_identity_invalid")
        raw_metrics = _raw_metrics(candidate, weights)
        existing = candidates_by_id.get(candidate_id)
        if existing is None:
            candidates_by_id[candidate_id] = {
                "candidate_id": candidate_id,
                "profiles": [profile_name],
                "description": description,
                "raw_objectives": raw_metrics,
                "profile_scores": {profile_name: candidate["objective_total"]},
                "candidate": candidate,
            }
        else:
            existing["profiles"].append(profile_name)
            existing["profile_scores"][profile_name] = candidate["objective_total"]
        profile_choices[profile_name] = candidate_id
        profile_status[profile_name] = {"status": "candidate", "candidate_id": candidate_id}

    candidates = list(candidates_by_id.values())
    frontier = []
    for candidate in candidates:
        is_pareto = not any(
            other["candidate_id"] != candidate["candidate_id"] and
            _dominates(other["raw_objectives"], candidate["raw_objectives"])
            for other in candidates
        )
        candidate["pareto_optimal"] = is_pareto
        if is_pareto:
            frontier.append(candidate["candidate_id"])

    canonical = json.dumps(
        {"profile_choices": profile_choices, "candidate_ids": sorted(candidates_by_id)},
        sort_keys=True, separators=(",", ":"),
    )
    return {
        "schema": SCHEMA,
        "status": "candidate_set" if candidates else "infeasible",
        "candidate_set_id": hashlib.sha256(canonical.encode("utf-8")).hexdigest(),
        "candidate_count": len(candidates),
        "profile_count": len(_PROFILES),
        "profile_choices": profile_choices,
        "profile_status": profile_status,
        "pareto_candidate_ids": frontier,
        "candidates": candidates,
        "hard_constraints_preserved": True,
        "eda_written": False,
        "drc_verified": False,
        "manufacturing_verified": False,
    }
