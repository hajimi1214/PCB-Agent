"""Bounded deterministic retries for PCB-IR routing grid resolution.

Each trial delegates to route_board_ir, which rebuilds the routing problem and
router state for the supplied pitch. This module selects either a complete
full-board candidate or a fully routed, independently checked selected-pair
candidate; scoped results remain partial and do not relax any hard gate.
"""
from __future__ import annotations

from copy import deepcopy
from decimal import Decimal, InvalidOperation
from typing import Any, Mapping, Sequence

from pcb_agent.core.pcb_ir_v1 import Board, Fact
from pcb_agent.core.routing import ROUTING_OBJECTIVE_PROFILE_PLANAR_COSTS, RoutingError
from pcb_agent.core.routing_from_ir import (
    RoutingIrError,
    decode_routing_ir_request,
    route_board_ir,
)


MAX_GRID_RETRY_PITCHES = 3
DIFFERENTIAL_PAIR_RULES_KEY = 'differential_pair_rules'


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
) -> tuple[Board, dict[str, Any], tuple[Decimal, ...], list[dict] | None, Mapping | None]:
    """Decode a strict PCB-IR retry request with an explicit pitch list."""
    base_keys = {"pcb_ir", "board_id", "grid_pitch_mm_candidates", "rules"}
    ratline_keys = {"ratline_pairs", "ratline_capture"}
    objective_keys = {"routing_objective_profile"}
    allowed_keys = {frozenset(base_keys), frozenset(base_keys | ratline_keys),
                    frozenset(base_keys | objective_keys),
                    frozenset(base_keys | ratline_keys | objective_keys)}
    if (not isinstance(value, dict) or
            frozenset(value) not in allowed_keys or
            not isinstance(value.get("pcb_ir"), dict) or
            not isinstance(value.get("board_id"), str) or
            not isinstance(value.get("grid_pitch_mm_candidates"), list) or
            not isinstance(value.get("rules"), dict)):
        raise RoutingIrError("routing_ir_retry_request_invalid")

    pitches = normalize_grid_pitch_candidates(value["grid_pitch_mm_candidates"])
    raw_rules = value["rules"]
    differential_pair_rules = raw_rules.get(DIFFERENTIAL_PAIR_RULES_KEY)
    if differential_pair_rules is not None and not isinstance(differential_pair_rules, dict):
        raise RoutingIrError("routing_ir_rules_invalid")
    base_rules = {key: item for key, item in raw_rules.items()
                  if key != DIFFERENTIAL_PAIR_RULES_KEY}
    board, rules, _ = decode_routing_ir_request({
        "pcb_ir": value["pcb_ir"],
        "board_id": value["board_id"],
        "grid_pitch_mm": _pitch_text(pitches[0]),
        "rules": base_rules,
    })
    if differential_pair_rules is not None:
        rules[DIFFERENTIAL_PAIR_RULES_KEY] = differential_pair_rules
    ratline_pairs = value.get("ratline_pairs")
    ratline_capture = value.get("ratline_capture")
    has_ratline_fields = "ratline_pairs" in value or "ratline_capture" in value
    if has_ratline_fields and (ratline_pairs is None or ratline_capture is None):
        raise RoutingIrError("routing_ir_retry_request_invalid")
    return board, rules, pitches, ratline_pairs, ratline_capture


def _candidate_quality(trial: dict) -> tuple[int, Decimal, int, int] | None:
    result = trial.get("result")
    via_count = 0
    length = Decimal(0)
    bend_count = 0
    if not isinstance(result, dict) or not isinstance(result.get("routes"), list):
        return None
    for route in result["routes"]:
        cost = route.get("cost") if isinstance(route, dict) else None
        if not isinstance(cost, dict):
            return None
        raw_vias = cost.get("via_count")
        raw_length = cost.get("length_mm_estimate")
        raw_bends = cost.get("bend_count")
        if isinstance(raw_vias, bool) or not isinstance(raw_vias, int) or raw_vias < 0:
            return None
        if isinstance(raw_bends, bool) or not isinstance(raw_bends, int) or raw_bends < 0:
            return None
        try:
            parsed_length = Decimal(str(raw_length))
        except (InvalidOperation, ValueError, TypeError):
            return None
        if not parsed_length.is_finite() or parsed_length < 0:
            return None
        via_count += raw_vias
        length += parsed_length
        bend_count += raw_bends
    return via_count, length, bend_count, int(trial["trial_index"])


def _complete_candidate(result: Any) -> bool:
    if not isinstance(result, dict):
        return False
    routes = result.get("routes")
    omitted_nets = result.get("omitted_nets")
    complete = (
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
    if not complete:
        return False
    copper = result.get("copper_connectivity_verification")
    if (not isinstance(copper, dict) or
            copper.get("schema") != "pcb-agent-board-copper-verification/1" or
            copper.get("status") != "pass" or
            copper.get("scope") != "all_captured_board_nets" or
            type(copper.get("checked_net_count")) is not int or
            copper.get("checked_net_count") <= 0 or
            type(copper.get("expected_net_count")) is not int or
            copper.get("expected_net_count") <= 0 or
            copper.get("checked_net_count") != copper.get("expected_net_count") or
            copper.get("native_drc") != "not_performed" or
            copper.get("eda_access") is not False or
            copper.get("design_writes") != 0):
        return False
    per_net = copper.get("per_net")
    if (not isinstance(per_net, list) or len(per_net) != copper["checked_net_count"] or
            any(not isinstance(net, dict) or net.get("status") != "pass" or
                not isinstance(net.get("net_id"), str) or not net.get("net_id") for net in per_net) or
            len({net["net_id"] for net in per_net if isinstance(net, dict) and
                 isinstance(net.get("net_id"), str)}) != copper["checked_net_count"]):
        return False
    return _candidate_quality({"result": result, "trial_index": 0}) is not None


def _eligible_pair_candidate(result: Any, pair_specs, capture: Mapping | None) -> bool:
    if not isinstance(pair_specs, list) or not pair_specs or not isinstance(result, dict):
        return False
    pair_count = len(pair_specs)
    routes = result.get("routes")
    if not (
        result.get("status") == "partial_candidate" and
        result.get("routing_scope") == "native_ratline_pairs" and
        result.get("ratline_pair_count") == pair_count and
        result.get("candidate_only") is True and
        result.get("eda_written") is False and
        result.get("drc_verified") is False and
        result.get("independent_grid_verification") == "pass" and
        isinstance(routes, list) and len(routes) == pair_count and
        all(isinstance(route, dict) and route.get("status") == "routed" for route in routes) and
        isinstance(result.get("omitted_nets"), list) and not result["omitted_nets"]
    ):
        return False
    copper = result.get("copper_connectivity_verification")
    if (not isinstance(copper, dict) or copper.get("schema") !=
            "pcb-agent-selected-pair-copper-verification/1" or
            copper.get("status") != "pass" or
            copper.get("scope") != "selected_ratline_endpoint_pairs_only" or
            copper.get("native_drc") != "not_performed" or
            copper.get("whole_net_connectivity") != "not_proven" or
            copper.get("expected_pair_count") != pair_count or
            copper.get("checked_pair_count") != pair_count or
            copper.get("eda_access") is not False or copper.get("design_writes") != 0):
        return False
    verified_pairs = copper.get("pairs")
    if (not isinstance(verified_pairs, list) or len(verified_pairs) != pair_count or
            any(not isinstance(row, dict) or row.get("status") != "pass" or
                row.get("scope") != "selected_ratline_pair" or
                row.get("endpoint_connected") is not True or
                row.get("candidate_route_used") is not True for row in verified_pairs)):
        return False
    verified_pair_by_id = {row.get("ratline_id"): row for row in verified_pairs}
    if (len(verified_pair_by_id) != pair_count or
            set(verified_pair_by_id) != {row.get("ratline_id") for row in pair_specs if isinstance(row, Mapping)}):
        return False
    pair_provenance = result.get("ratline_pair_provenance")
    if not isinstance(pair_provenance, list):
        return False
    expected_pairs = {row.get("ratline_id"): row for row in pair_specs if isinstance(row, Mapping)}
    observed_pairs = {row.get("ratline_id"): row for row in pair_provenance if isinstance(row, dict)}
    if (len(expected_pairs) != pair_count or len(observed_pairs) != pair_count or
            result.get("ratline_capture_provenance") != capture):
        return False
    for ratline_id, expected in expected_pairs.items():
        verified = verified_pair_by_id.get(ratline_id)
        observed = observed_pairs.get(ratline_id)
        if (not isinstance(verified, dict) or not isinstance(observed, dict) or any(
                verified.get(key) != value for key, value in (
                    ("ratline_id", ratline_id),
                    ("net_id", observed.get("net_id")),
                    ("start_pad_id", expected.get("start_pad_id")),
                    ("end_pad_id", expected.get("end_pad_id")),
                ))):
            return False
    expected_route_ids = set(expected_pairs)
    observed_route_ids = set()
    routes_by_id = {}
    for route in routes:
        ratline_id = route.get("ratline_id")
        if not isinstance(ratline_id, str) or ratline_id in observed_route_ids:
            return False
        observed_route_ids.add(ratline_id)
        routes_by_id[ratline_id] = route
    if observed_route_ids != expected_route_ids:
        return False
    for ratline_id, expected in expected_pairs.items():
        observed = observed_pairs.get(ratline_id)
        route = routes_by_id[ratline_id]
        if not isinstance(observed, dict) or any(
            observed.get(key) != expected.get(source_key)
            for key, source_key in (("net_name", "net_name"),
                                    ("start_pad_id", "start_pad_id"),
                                    ("end_pad_id", "end_pad_id"))
        ) or any(
            route.get(route_key) != expected_value
            for route_key, expected_value in (
                ("start_pad_id", expected.get("start_pad_id")),
                ("end_pad_id", expected.get("end_pad_id")),
                ("net_id", observed.get("net_id") if isinstance(observed, dict) else None),
            )
        ):
            return False
    return _candidate_quality({"result": result, "trial_index": 0}) is not None


def _trial_error_code(error: Exception) -> str:
    if isinstance(error, RoutingIrError) and isinstance(error.code, str):
        return error.code
    return "routing_ir_grid_trial_failed"


def _empty_baseline(board: Board, ratline_pair_count: int | None = None) -> dict:
    result = {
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
    if ratline_pair_count is not None:
        result["routing_scope"] = "native_ratline_pairs"
        result["ratline_pair_count"] = ratline_pair_count
    return result


def route_board_ir_with_grid_retries(
    board: Board,
    *,
    grid_pitch_mm_candidates: Sequence[str | int | Decimal],
    rules: Mapping[str, Fact] | None = None,
    ratline_pairs: list[dict] | None = None,
    ratline_capture: Mapping | None = None,
    expected_capture_sha256: str | None = None,
    objective_profile: str = "balanced",
) -> dict:
    """Run bounded independent grid trials and select a verified candidate.

    Pitches are normalized before any routing starts. Trial results are kept
    in sorted order, including failures; only fully routed independently
    checked full-board or selected-pair candidates are eligible for selection.
    """
    if (not isinstance(objective_profile, str) or
            objective_profile not in ROUTING_OBJECTIVE_PROFILE_PLANAR_COSTS):
        raise RoutingIrError("routing_ir_objective_profile_invalid")
    pitches = normalize_grid_pitch_candidates(grid_pitch_mm_candidates)
    differential_pair_rules = rules.get(DIFFERENTIAL_PAIR_RULES_KEY) if isinstance(rules, Mapping) else None
    route_rules = ({key: value for key, value in rules.items() if key != DIFFERENTIAL_PAIR_RULES_KEY}
                   if isinstance(rules, Mapping) else rules)
    ratline_pair_count = len(ratline_pairs) if isinstance(ratline_pairs, list) else None
    if (ratline_pairs is not None and expected_capture_sha256 is None and
            isinstance(ratline_capture, Mapping)):
        expected_capture_sha256 = ratline_capture.get("pcb_capture_sha256")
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
                rules=route_rules,
                ratline_pairs=ratline_pairs,
                ratline_capture=ratline_capture,
                expected_capture_sha256=expected_capture_sha256,
                differential_pair_rules=differential_pair_rules,
                objective_profile=objective_profile,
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
        eligible = (complete if ratline_pairs is None else
                    _eligible_pair_candidate(copied, ratline_pairs, ratline_capture))
        trials.append({
            **metadata,
            "status": copied.get("status", "unknown"),
            "complete": complete,
            "eligible": eligible,
            "independent_grid_verification": copied.get(
                "independent_grid_verification",
                "unknown",
            ),
            "result": copied,
        })

    eligible_trials = sorted(
        (trial for trial in trials if trial["eligible"]),
        key=lambda trial: _candidate_quality(trial),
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
        else _empty_baseline(board, ratline_pair_count)
    )

    retry_metadata = {
        "candidate_grid_pitch_mm": [_pitch_text(pitch) for pitch in pitches],
        "baseline": deepcopy(baseline),
        "trials": deepcopy(trials),
        "selected_trial_index": None if selected_trial is None else selected_trial["trial_index"],
        "selected_grid_pitch_mm": None if selected_trial is None else selected_trial["grid_pitch_mm"],
        "selection_status": (
            "verified_ratline_pair_candidate_selected"
            if selected_trial is not None and
            selected_trial["result"].get("routing_scope") == "native_ratline_pairs"
            else "verified_candidate_selected"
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
        "Selection requires a complete full-board grid candidate or a routed selected-pair candidate with independent_grid_verification=pass and scoped candidate-to-endpoint copper contact=pass; native DRC and whole-Net electrical connectivity remain unperformed.",
    ]
    return base_result


route_board_ir_retry = route_board_ir_with_grid_retries
