"""Bounded deterministic retries for PCB-IR routing grid resolution.

Each trial delegates to route_board_ir, which rebuilds the routing problem and
router state for the supplied pitch. This module only selects a complete
candidate that already passed the existing independent grid check; it does not
relax evidence, geometry, rule, or candidate-only gates.
"""
from __future__ import annotations

from copy import deepcopy
from decimal import Decimal, InvalidOperation
from typing import Any, Mapping, Sequence

from pcb_agent.core.pcb_ir_v1 import Board, Fact
from pcb_agent.core.routing import RoutingError
from pcb_agent.core.routing_from_ir import (
    RoutingIrError,
    decode_routing_ir_request,
    route_board_ir,
)


MAX_GRID_RETRY_PITCHES = 3


def _grid_pitch(value: Any) -> Decimal:
    if (isinstance(value, bool) or isinstance(value, float) or
            not isinstance(value, (str, int, Decimal))):
        raise RoutingIrError("routing_ir_grid_pitch_candidates_invalid")
    if isinstance(value, str) and (not value or len(value) > 128):
        raise RoutingIrError("routing_ir_grid_pitch_candidates_invalid")
    try:
        pitch = Decimal(value)
    except (InvalidOperation, ValueError, TypeError):
        raise RoutingIrError("routing_ir_grid_pitch_candidates_invalid") from None
    if not pitch.is_finite() or pitch <= 0:
        raise RoutingIrError("routing_ir_grid_pitch_candidates_invalid")
    return pitch


def normalize_grid_pitch_candidates(values: Sequence[Any]) -> tuple[Decimal, ...]:
    """Validate, deduplicate, and numerically sort at most three pitches."""
    if isinstance(values, (str, bytes)) or not isinstance(values, Sequence):
        raise RoutingIrError("routing_ir_grid_pitch_candidates_invalid")
    if not 1 <= len(values) <= MAX_GRID_RETRY_PITCHES:
        raise RoutingIrError("routing_ir_grid_pitch_candidates_invalid")

    unique: dict[Decimal, None] = {}
    for value in values:
        unique.setdefault(_grid_pitch(value), None)
    return tuple(sorted(unique))


def _pitch_text(pitch: Decimal) -> str:
    return str(pitch)


def decode_routing_retry_request(
    value: dict,
) -> tuple[Board, dict[str, Fact], tuple[Decimal, ...]]:
    """Decode a strict PCB-IR retry request with an explicit pitch list."""
    if (not isinstance(value, dict) or
            set(value) != {"pcb_ir", "board_id", "grid_pitch_mm_candidates", "rules"} or
            not isinstance(value.get("pcb_ir"), dict) or
            not isinstance(value.get("board_id"), str) or
            not isinstance(value.get("grid_pitch_mm_candidates"), list) or
            not isinstance(value.get("rules"), dict)):
        raise RoutingIrError("routing_ir_retry_request_invalid")

    pitches = normalize_grid_pitch_candidates(value["grid_pitch_mm_candidates"])
    board, rules, _ = decode_routing_ir_request({
        "pcb_ir": value["pcb_ir"],
        "board_id": value["board_id"],
        "grid_pitch_mm": _pitch_text(pitches[0]),
        "rules": value["rules"],
    })
    return board, rules, pitches


def _complete_candidate(result: Any) -> bool:
    if not isinstance(result, dict):
        return False
    routes = result.get("routes")
    omitted_nets = result.get("omitted_nets")
    return (
        result.get("status") == "candidate" and
        result.get("candidate_only") is True and
        result.get("eda_written") is False and
        result.get("drc_verified") is False and
        result.get("independent_grid_verification") == "pass" and
        isinstance(routes, list) and bool(routes) and
        all(isinstance(route, dict) and route.get("status") == "routed"
            for route in routes) and
        isinstance(omitted_nets, list) and not omitted_nets
    )


def _trial_error_code(error: Exception) -> str:
    if isinstance(error, RoutingIrError) and isinstance(error.code, str):
        return error.code
    return "routing_ir_grid_trial_failed"


def _candidate_quality(trial: dict) -> tuple[int, Decimal, int]:
    result = trial.get("result")
    via_count = 0
    length = Decimal(0)
    if not isinstance(result, dict) or not isinstance(result.get("routes"), list):
        return (2**31 - 1, Decimal("Infinity"), int(trial["trial_index"]))
    for route in result["routes"]:
        cost = route.get("cost") if isinstance(route, dict) else None
        if not isinstance(cost, dict):
            return (2**31 - 1, Decimal("Infinity"), int(trial["trial_index"]))
        raw_vias = cost.get("via_count")
        raw_length = cost.get("length_mm_estimate")
        if isinstance(raw_vias, bool) or not isinstance(raw_vias, int) or raw_vias < 0:
            return (2**31 - 1, Decimal("Infinity"), int(trial["trial_index"]))
        try:
            parsed_length = Decimal(str(raw_length))
        except (InvalidOperation, ValueError, TypeError):
            return (2**31 - 1, Decimal("Infinity"), int(trial["trial_index"]))
        if not parsed_length.is_finite() or parsed_length < 0:
            return (2**31 - 1, Decimal("Infinity"), int(trial["trial_index"]))
        via_count += raw_vias
        length += parsed_length
    return via_count, length, int(trial["trial_index"])


def _empty_baseline(board: Board) -> dict:
    return {
        "schema": "pcb-agent-routing-ir/1",
        "status": "infeasible",
        "candidate_only": True,
        "drc_verified": False,
        "eda_written": False,
        "board": {"board_id": board.board_id},
        "routes": [],
        "omitted_nets": [],
        "candidate_operations": [],
        "independent_grid_verification": "fail",
        "limitations": [
            "All grid retry trials failed before producing a routing result."
        ],
    }


def route_board_ir_with_grid_retries(
    board: Board,
    *,
    grid_pitch_mm_candidates: Sequence[str | int | Decimal],
    rules: Mapping[str, Fact] | None = None,
) -> dict:
    """Run bounded independent grid trials and select a verified candidate.

    Pitches are normalized before any routing starts. Trial results are kept
    in sorted order, including failures, while the first complete verified
    trial is the only result eligible for selection.
    """
    pitches = normalize_grid_pitch_candidates(grid_pitch_mm_candidates)
    trials: list[dict] = []

    for trial_index, pitch in enumerate(pitches):
        pitch_text = _pitch_text(pitch)
        metadata = {
            "trial_index": trial_index,
            "attempt_id": f"grid-retry-{trial_index}",
            "grid_pitch_mm": pitch_text,
            "fresh_problem": True,
            "fresh_router_state": True,
        }

        try:
            result = route_board_ir(
                board,
                grid_pitch_mm=pitch,
                rules=rules,
            )
        except (RoutingIrError, RoutingError, ValueError, TypeError, ArithmeticError) as error:
            trials.append({
                **metadata,
                "status": "error",
                "complete": False,
                "eligible": False,
                "independent_grid_verification": "fail",
                "error_code": _trial_error_code(error),
            })
            continue

        copied = deepcopy(result)
        complete = _complete_candidate(copied)
        trials.append({
            **metadata,
            "status": copied.get("status", "unknown"),
            "complete": complete,
            "eligible": complete,
            "independent_grid_verification": copied.get(
                "independent_grid_verification",
                "unknown",
            ),
            "result": copied,
        })

    eligible_trials = sorted(
        (trial for trial in trials if trial["eligible"]),
        key=_candidate_quality,
    )
    selected_trial = eligible_trials[0] if eligible_trials else None

    baseline = (
        trials[0].get("result")
        if trials and isinstance(trials[0].get("result"), dict)
        else None
    )
    base_result = (
        deepcopy(selected_trial["result"])
        if selected_trial is not None
        else deepcopy(baseline)
        if baseline is not None
        else _empty_baseline(board)
    )

    retry_metadata = {
        "candidate_grid_pitch_mm": [_pitch_text(pitch) for pitch in pitches],
        "baseline": deepcopy(baseline),
        "trials": deepcopy(trials),
        "selected_trial_index": None if selected_trial is None else selected_trial["trial_index"],
        "selected_grid_pitch_mm": None if selected_trial is None else selected_trial["grid_pitch_mm"],
        "selection_status": (
            "verified_candidate_selected"
            if selected_trial is not None
            else "no_independently_verified_candidate"
        ),
    }

    base_result["grid_retry"] = retry_metadata
    base_result["grid_pitch_mm_candidates"] = retry_metadata["candidate_grid_pitch_mm"]
    base_result["selected_trial_index"] = retry_metadata["selected_trial_index"]
    base_result["selected_grid_pitch_mm"] = retry_metadata["selected_grid_pitch_mm"]

    limitations = base_result.get("limitations", [])
    base_result["limitations"] = [
        *(limitations if isinstance(limitations, list) else []),
        "Grid retries rebuild the PCB-IR routing problem and router state for every pitch.",
        "Only a complete candidate with independent_grid_verification=pass is selectable; native DRC and electrical connectivity remain unperformed.",
    ]
    return base_result


route_board_ir_retry = route_board_ir_with_grid_retries
