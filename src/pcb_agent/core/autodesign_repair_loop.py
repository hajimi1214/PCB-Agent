"""Run bounded placement repairs and reselect verified offline candidates."""

from copy import deepcopy
from decimal import Decimal
from typing import Any

from .autodesign import (
    _dominates,
    _objective_values,
    _pareto_minimax_regrets,
    run_autodesign,
)
from .design_repair import generate_design_repair_candidates

_MAX_REPAIR_ATTEMPTS = 2
_FEEDBACK_SCHEMA = "pcb-agent-autodesign-repair-feedback/2"


def _selected_candidate(result: dict[str, Any]) -> dict[str, Any] | None:
    selected = result.get("selected")
    return selected if isinstance(selected, dict) else None


def _candidate_verification(candidate: dict[str, Any]) -> tuple[bool, Any]:
    routing = candidate.get("routing")
    verification = (routing.get("independent_verification")
                    if isinstance(routing, dict) else None)
    if not isinstance(verification, dict):
        verification = candidate.get("independent_verification")
    status = verification.get("status") if isinstance(verification, dict) else None
    return candidate.get("eligible") is True, status


def _verified_candidate(result: dict[str, Any]) -> dict[str, Any] | None:
    candidate = _selected_candidate(result)
    if candidate is None:
        return None
    eligible, verification_status = _candidate_verification(candidate)
    return candidate if eligible and verification_status == "pass" else None


def _feedback_repair_metadata(repair: dict[str, Any]) -> dict[str, Any]:
    return {key: deepcopy(value) for key, value in repair.items() if key != "problem"}


def _select_repaired_run(trials: list[dict[str, Any]]) -> tuple[dict[str, Any] | None, dict[str, Any]]:
    verified = [trial for trial in trials if trial["accepted"]]
    if not verified:
        reason = ("no_repair_passed_independent_verification" if trials
                  else "no_repair_candidates")
        return None, {
            "policy": "verified_repair_only/1",
            "status": "baseline_retained",
            "reason": reason,
            "selected_repair_id": None,
            "ranked_frontier": [],
        }
    if len(verified) == 1:
        trial = verified[0]
        return trial, {
            "policy": "single_verified_repair/1",
            "status": "selected",
            "selected_repair_id": trial["repair_id"],
            "selected_attempt_index": trial["attempt_index"],
            "ranked_frontier": [{
                "repair_id": trial["repair_id"],
                "attempt_index": trial["attempt_index"],
            }],
        }

    try:
        # Candidate IDs restart on every rerun, so trial indices keep vectors distinct.
        candidate_ids = [str(trial["attempt_index"]) for trial in verified]
        trials_by_id = {str(trial["attempt_index"]): trial for trial in verified}
        objective_values = {
            identity: _objective_values(_verified_candidate(trial["result"]))
            for identity, trial in trials_by_id.items()
        }
        frontier_ids = [identity for identity in candidate_ids if not any(
            other != identity and _dominates(objective_values[other], objective_values[identity])
            for other in candidate_ids
        )]
        frontier_ids.sort(key=lambda identity: (
            trials_by_id[identity]["repair_id"],
            trials_by_id[identity]["attempt_index"],
        ))
        objective_ranges, regrets = _pareto_minimax_regrets(objective_values, frontier_ids)

        def selection_key(identity: str) -> tuple[Decimal, Decimal, str, int]:
            row_regrets = regrets[identity]
            trial = trials_by_id[identity]
            return (
                max(row_regrets.values(), default=Decimal(0)),
                sum(row_regrets.values(), Decimal(0)),
                trial["repair_id"],
                trial["attempt_index"],
            )

        ranked_ids = sorted(frontier_ids, key=selection_key)
        winner = trials_by_id[ranked_ids[0]]
        selection = {
            "policy": "pareto_minimax_normalized_regret/1",
            "status": "selected",
            "objectives": list(next(iter(objective_values.values()))),
            "objective_ranges": {
                name: {"best": str(bounds[0]), "worst": str(bounds[1])}
                for name, bounds in objective_ranges.items()
            },
            "pareto_repair_ids": [trials_by_id[identity]["repair_id"]
                                     for identity in frontier_ids],
            "ranked_frontier": [{
                "repair_id": trials_by_id[identity]["repair_id"],
                "attempt_index": trials_by_id[identity]["attempt_index"],
                "max_normalized_regret": str(max(regrets[identity].values(), default=Decimal(0))),
                "sum_normalized_regret": str(sum(regrets[identity].values(), Decimal(0))),
                "normalized_regrets": {name: str(value)
                                         for name, value in regrets[identity].items()},
            } for identity in ranked_ids],
            "selected_repair_id": winner["repair_id"],
            "selected_attempt_index": winner["attempt_index"],
        }
        return winner, selection
    except (ArithmeticError, KeyError, TypeError, ValueError) as error:
        return None, {
            "policy": "pareto_minimax_normalized_regret/1",
            "status": "baseline_retained",
            "reason": "objective_vector_unavailable",
            "diagnostic_code": type(error).__name__,
            "selected_repair_id": None,
            "ranked_frontier": [],
        }


def run_autodesign_repair_loop(problem: dict[str, Any]) -> dict[str, Any]:
    """Run a baseline and at most two isolated placement repair attempts.

    Top-level fields come from the selected run. Feedback retains the baseline
    when a repair wins, all non-promoted reruns and their provenance; the
    promoted rerun remains at top level. This helper performs no EDA operations.
    """
    baseline_result = run_autodesign(deepcopy(problem))
    if "requested_candidate_id" in problem:
        return baseline_result
    suggestions = generate_design_repair_candidates(
        deepcopy(problem), deepcopy(baseline_result),
    )
    repair_rows = suggestions.get("repairs")
    repair_rows = repair_rows if isinstance(repair_rows, list) else []

    trials = []
    for attempt_index, repair in enumerate(repair_rows[:_MAX_REPAIR_ATTEMPTS], start=1):
        repair_snapshot = deepcopy(repair)
        repair_problem = repair_snapshot["problem"]
        repaired_result = run_autodesign(deepcopy(repair_problem))
        selected = _selected_candidate(repaired_result)
        eligible, verification_status = (
            _candidate_verification(selected) if selected is not None else (False, None)
        )
        repair_id = repair_snapshot.get("repair_id")
        if not isinstance(repair_id, str) or not repair_id:
            repair_id = f"repair-{attempt_index}"
        trial = _feedback_repair_metadata(repair_snapshot)
        trial.update({
            "attempt_index": attempt_index,
            "repair_id": repair_id,
            "strategy": repair_snapshot.get("strategy"),
            "source_candidate_id": repair_snapshot.get("source_candidate_id"),
            "eligible": eligible,
            "independent_verification_status": verification_status,
            "accepted": eligible and verification_status == "pass",
            "result": deepcopy(repaired_result),
        })
        trials.append(trial)

    winner, selection = _select_repaired_run(trials)
    selected_result = winner["result"] if winner is not None else baseline_result
    final_result = deepcopy(selected_result)
    source = "repair" if winner is not None else "baseline"
    reason = selection.get("reason", "eligible_and_independently_verified"
                           if winner is not None else "baseline_retained")
    provenance = {
        "source": source,
        "repair_id": winner["repair_id"] if winner is not None else None,
        "strategy": winner["strategy"] if winner is not None else None,
        "source_candidate_id": winner["source_candidate_id"] if winner is not None else None,
        "reason": reason,
    }
    feedback_trials = deepcopy(trials)
    for trial in feedback_trials:
        if (winner is not None and trial["attempt_index"] == winner["attempt_index"]):
            trial.pop("result", None)
            trial["result_promoted"] = True
        else:
            trial["result_promoted"] = False
    final_result["repair_feedback"] = {
        **{key: deepcopy(value) for key, value in suggestions.items() if key != "repairs"},
        "schema": _FEEDBACK_SCHEMA,
        "attempt_limit": _MAX_REPAIR_ATTEMPTS,
        "attempted_repair_count": len(trials),
        "baseline": deepcopy(baseline_result) if winner is not None else None,
        "baseline_retained_in_result": winner is None,
        "repairs": feedback_trials,
        "selected_repair_id": winner["repair_id"] if winner is not None else None,
        "selection": deepcopy(selection),
        "provenance": provenance,
    }
    return final_result
