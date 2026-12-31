"""Deterministic placement repair inputs derived from routing feedback.

The repair generator consumes an existing run_autodesign result. It does not
rerun the router, edit an EDA document, or change the result used as evidence.
A repair is only a new, complete problem input whose soft placement objectives
are changed; routing facts and all hard design inputs are copied unchanged.
"""
from __future__ import annotations

from copy import deepcopy
from decimal import Decimal, InvalidOperation
import hashlib
import json
from typing import Any


SCHEMA = "pcb-agent-design-repair/1"
MAX_REPAIR_CANDIDATES = 2
_SOFT_PLACEMENT_KEYS = frozenset({"functional_groups", "objectives", "nets"})
_CATEGORY_ORDER = ("unrouted_nets", "pad_contact", "obstacle_clearance", "net_clearance",
                   "via_constraint", "congestion", "route_integrity", "no_feasible_route")
_DIAGNOSTIC_CATEGORIES = {
    "autodesign_terminal_pad_model_incomplete": "route_integrity",
    "autodesign_terminal_grid_origin_missing": "route_integrity",
    "autodesign_terminal_route_mapping_invalid": "route_integrity",
    "autodesign_terminal_pad_model_invalid": "pad_contact",
    "autodesign_terminal_pad_endpoint_mismatch": "pad_contact",
    "autodesign_terminal_pad_layer_invalid": "pad_contact",
    "autodesign_terminal_pad_not_routed": "pad_contact",
    "autodesign_tht_attach_geometry_invalid": "pad_contact",
    "autodesign_tht_terminal_not_on_annulus": "pad_contact",
    "autodesign_tht_drill_obstacle_missing": "obstacle_clearance",
    "autodesign_tht_endpoint_in_drill_clearance": "obstacle_clearance",
    "route_obstacle_clearance_violation": "obstacle_clearance",
    "route_diagonal_corner_cut": "obstacle_clearance",
    "route_net_clearance_violation": "net_clearance",
    "route_diagonal_crossing": "net_clearance",
    "route_via_budget_or_inventory_invalid": "via_constraint",
    "route_layer_transition_invalid": "via_constraint",
    "route_coverage_incomplete": "route_integrity",
    "route_identity_invalid": "route_integrity",
    "route_point_invalid": "route_integrity",
    "route_step_invalid": "route_integrity",
    "route_endpoint_mismatch": "route_integrity",
    "route_path_or_endpoint_missing": "route_integrity",
}


class DesignRepairError(ValueError):
    """Stable input diagnostic raised before a repair candidate is built."""


def _require_problem(problem: Any) -> tuple[dict, dict, list[dict], list[dict]]:
    if not isinstance(problem, dict) or not isinstance(problem.get("placement"), dict):
        raise DesignRepairError("design_repair_problem_invalid")
    placement = problem["placement"]
    components = placement.get("components")
    pads = problem.get("pads")
    nets = problem.get("nets")
    if (not isinstance(components, list) or not isinstance(pads, list) or
            not isinstance(nets, list)):
        raise DesignRepairError("design_repair_inventory_invalid")
    return problem, placement, components, nets


def _candidate_rows(autodesign_result: Any) -> list[dict]:
    if not isinstance(autodesign_result, dict):
        raise DesignRepairError("design_repair_result_invalid")
    rows = autodesign_result.get("candidates")
    if isinstance(rows, list):
        return [row for row in rows if isinstance(row, dict)]
    selected = autodesign_result.get("selected")
    return [selected] if isinstance(selected, dict) else []


def _candidate_id(candidate: dict, index: int) -> str:
    value = candidate.get("placement_candidate_id", candidate.get("candidate_id"))
    return value if isinstance(value, str) and value else f"candidate-{index + 1}"


def _net_inventory(nets: list[dict]) -> tuple[list[str], dict[str, dict]]:
    identifiers: list[str] = []
    by_id: dict[str, dict] = {}
    for row in nets:
        identifier = row.get("id", row.get("name")) if isinstance(row, dict) else None
        if not isinstance(identifier, str) or not identifier or identifier in by_id:
            continue
        identifiers.append(identifier)
        by_id[identifier] = row
    return identifiers, by_id


def _diagnostics(value: Any):
    if isinstance(value, dict):
        rows = value.get("diagnostics")
        if isinstance(rows, list):
            for row in rows:
                if isinstance(row, dict):
                    yield row
        for key in ("independent_verification", "pad_obstacle_verification", "pad_contact_verification",
                    "terminal_tree_verification", "routing_order_trials",
                    "differential_pair_verification"):
            nested = value.get(key)
            if isinstance(nested, list):
                for item in nested:
                    yield from _diagnostics(item)
            elif isinstance(nested, dict):
                yield from _diagnostics(nested)


def _diagnostic_code(row: dict) -> str:
    code = row.get("code", row.get("reason", ""))
    return code.lower() if isinstance(code, str) else ""


def _route_id(row: dict, net_ids: set[str]) -> str | None:
    for key in ("net_id", "logical_net_id"):
        value = row.get(key)
        if isinstance(value, str) and value in net_ids:
            return value
    return None


def _analyze_candidate(candidate: dict, net_ids: list[str], differential_pairs: Any = None) -> dict:
    known_net_ids = set(net_ids)
    routing = candidate.get("routing")
    unrouted: set[str] = set()
    congested: set[str] = set()
    route_ids: set[str] = set()
    routed_count = 0
    evidence_codes: set[str] = set()
    obstacle_ids: set[str] = set()
    classified_net_ids = {category: set() for category in _CATEGORY_ORDER}

    if isinstance(routing, dict):
        pair_net_ids = {}
        pair_rows = differential_pairs
        if isinstance(pair_rows, list):
            for pair in pair_rows:
                if not isinstance(pair, dict):
                    continue
                pair_id = pair.get("pair_id")
                positive_id = pair.get("positive_net_id")
                negative_id = pair.get("negative_net_id")
                if (isinstance(pair_id, str) and pair_id and
                        isinstance(positive_id, str) and positive_id in known_net_ids and
                        isinstance(negative_id, str) and negative_id in known_net_ids and
                        positive_id != negative_id):
                    pair_net_ids[pair_id] = (positive_id, negative_id)
        routes = routing.get("routes", [])
        if isinstance(routes, list):
            for row in routes:
                if not isinstance(row, dict):
                    continue
                identifier = _route_id(row, known_net_ids)
                if identifier is not None:
                    route_ids.add(identifier)
                status = row.get("status")
                reason = row.get("reason", "")
                reason = reason.lower() if isinstance(reason, str) else ""
                if status == "routed":
                    routed_count += 1
                elif status == "unrouted" or "no_grid_path" in reason:
                    if identifier is not None:
                        unrouted.add(identifier)
                elif status == "congested" or "congest" in reason or "negotiation" in reason:
                    if identifier is not None:
                        congested.add(identifier)

        summary = routing.get("summary")
        if isinstance(summary, dict) and summary.get("congestion_cells", 0):
            congested.update(route_ids)

        for row in _diagnostics(routing):
            code = _diagnostic_code(row)
            if code:
                evidence_codes.add(code)
            identifier = row.get("net_id")
            identifier = identifier if isinstance(identifier, str) and identifier in known_net_ids else None
            category = _DIAGNOSTIC_CATEGORIES.get(code)
            obstacle_id = row.get("obstacle_id")
            if category == "obstacle_clearance" and isinstance(obstacle_id, str) and obstacle_id:
                obstacle_ids.add(obstacle_id)
            if category is not None:
                if identifier is None:
                    classified_net_ids[category].update(known_net_ids)
                else:
                    classified_net_ids[category].add(identifier)
            if code.startswith("differential_pair_"):
                pair_ids = pair_net_ids.get(row.get("pair_id"))
                if pair_ids is None:
                    classified_net_ids["route_integrity"].update(known_net_ids)
                elif code == "differential_pair_spacing_violation":
                    classified_net_ids["net_clearance"].update(pair_ids)
                elif code == "differential_pair_obstacle_limit_exceeded":
                    classified_net_ids["obstacle_clearance"].update(pair_ids)
                else:
                    classified_net_ids["route_integrity"].update(pair_ids)
            if ("congest" in code or "negotiation" in code) and identifier is not None:
                congested.add(identifier)
            elif ("unrouted" in code or "terminal_tree_incomplete" in code or
                  "coverage_incomplete" in code) and identifier is not None:
                unrouted.add(identifier)

        verification = routing.get("independent_verification")
        verification_status = verification.get("status") if isinstance(verification, dict) else None
        eligible = routing.get("eligible", candidate.get("eligible"))
    else:
        verification_status = None
        eligible = candidate.get("eligible")

    categories: list[str] = []
    if unrouted:
        categories.append("unrouted_nets")
    categories.extend(category for category in _CATEGORY_ORDER
                      if category in _DIAGNOSTIC_CATEGORIES.values() and classified_net_ids[category])
    if congested:
        categories.append("congestion")
    if not categories and (routing is None or (eligible is False and routed_count == 0) or
                           verification_status in {"fail", "unknown"}):
        categories.append("no_feasible_route")

    classified_affected = set().union(*classified_net_ids.values()) if classified_net_ids else set()
    affected = sorted(unrouted | congested | classified_affected)
    if not affected and categories == ["no_feasible_route"]:
        affected = list(net_ids)
    return {
        "categories": categories,
        "unrouted_net_ids": sorted(unrouted),
        "pad_contact_net_ids": sorted(classified_net_ids["pad_contact"]),
        "congested_net_ids": sorted(congested),
        "obstacle_clearance_net_ids": sorted(classified_net_ids["obstacle_clearance"]),
        "net_clearance_net_ids": sorted(classified_net_ids["net_clearance"]),
        "via_constraint_net_ids": sorted(classified_net_ids["via_constraint"]),
        "route_integrity_net_ids": sorted(classified_net_ids["route_integrity"]),
        "affected_net_ids": affected,
        "obstacle_ids": sorted(obstacle_ids),
        "evidence_codes": sorted(evidence_codes),
    }


def _hard_snapshot(problem: dict) -> dict:
    snapshot = deepcopy(problem)
    placement = snapshot.get("placement")
    if isinstance(placement, dict):
        for key in _SOFT_PLACEMENT_KEYS:
            placement.pop(key, None)
        placement_nets = placement.get("nets")
        if isinstance(placement_nets, list):
            for net in placement_nets:
                if isinstance(net, dict):
                    net.pop("weight", None)
    return snapshot


def _rerun_patch(original: dict, repaired: dict) -> dict:
    if _hard_snapshot(original) != _hard_snapshot(repaired):
        return {"schema": "pcb-agent-design-repair-rerun-patch/1", "status": "unavailable",
                "reason": "hard_constraints_changed", "placement": {}}
    source_placement = original.get("placement")
    repaired_placement = repaired.get("placement")
    if not isinstance(source_placement, dict) or not isinstance(repaired_placement, dict):
        return {"schema": "pcb-agent-design-repair-rerun-patch/1", "status": "unavailable",
                "reason": "placement_input_missing", "placement": {}}
    patch = {key: deepcopy(repaired_placement[key]) for key in sorted(_SOFT_PLACEMENT_KEYS)
             if key in repaired_placement and source_placement.get(key) != repaired_placement[key]}
    if not patch:
        return {"schema": "pcb-agent-design-repair-rerun-patch/1", "status": "unavailable",
                "reason": "no_soft_placement_change", "placement": {}}
    return {"schema": "pcb-agent-design-repair-rerun-patch/1", "status": "available",
            "placement": patch, "changed_fields": [f"placement.{key}" for key in patch],
            "hard_constraints_preserved": True}


def _candidate_pads(problem: dict, candidate: dict) -> dict[str, dict]:
    pads = candidate.get("pads")
    if not isinstance(pads, list):
        pads = problem.get("pads", [])
    result = {}
    for row in pads:
        if isinstance(row, dict) and isinstance(row.get("id"), str) and row["id"] not in result:
            result[row["id"]] = row
    return result


def _movable_components(problem: dict, candidate: dict, affected_net_ids: list[str]) -> tuple[list[str], list[str]]:
    _, _, components, nets = _require_problem(problem)
    component_by_ref = {
        row.get("reference"): row
        for row in components
        if isinstance(row, dict) and isinstance(row.get("reference"), str)
    }
    pads = _candidate_pads(problem, candidate)
    refs: set[str] = set()
    for net in nets:
        if not isinstance(net, dict):
            continue
        identifier = net.get("id", net.get("name"))
        if identifier not in affected_net_ids or not isinstance(net.get("pad_ids"), list):
            continue
        for pad_id in net["pad_ids"]:
            pad = pads.get(pad_id)
            reference = pad.get("reference") if isinstance(pad, dict) else None
            if reference in component_by_ref:
                refs.add(reference)
    movable = sorted(reference for reference in refs
                     if component_by_ref[reference].get("locked") is False)
    locked = sorted(refs - set(movable))
    return movable, locked


def _repair_name(category: str, net_ids: list[str], references: list[str]) -> str:
    value = json.dumps({"category": category, "nets": net_ids, "refs": references},
                       sort_keys=True, separators=(",", ":"))
    digest = hashlib.sha256(value.encode("utf-8")).hexdigest()[:12]
    return f"repair-{category}-{digest}"


def _functional_group_problem(problem: dict, category: str, net_ids: list[str], references: list[str]) -> tuple[dict, dict]:
    repaired = deepcopy(problem)
    placement = repaired["placement"]
    groups = placement.get("functional_groups", [])
    if not isinstance(groups, list):
        groups = []
    name = _repair_name(category, net_ids, references)
    group = {"name": name, "components": list(references), "weight": "2"}
    groups.append(group)
    placement["functional_groups"] = groups
    return repaired, {"placement.functional_groups": {"action": "append", "group": group}}


def _objective_value(value: Any) -> Decimal:
    if isinstance(value, bool) or not isinstance(value, (str, int, Decimal)):
        raise InvalidOperation
    parsed = Decimal(value)
    if not parsed.is_finite() or parsed <= 0:
        raise InvalidOperation
    return parsed


def _objective_problem(problem: dict) -> tuple[dict, dict]:
    repaired = deepcopy(problem)
    placement = repaired["placement"]
    objectives = placement.get("objectives", {})
    if not isinstance(objectives, dict):
        objectives = {}
    old_value = objectives.get("net_weight", "1")
    try:
        next_value = _objective_value(old_value) * 2
    except (InvalidOperation, ValueError):
        old_value = "1"
        next_value = Decimal("2")
    objectives["net_weight"] = format(next_value, "f")
    placement["objectives"] = objectives
    return repaired, {
        "placement.objectives": {
            "action": "set",
            "weights": {"net_weight": objectives["net_weight"]},
            "previous_net_weight": str(old_value),
        }
    }


def _derived_placement_nets(problem: dict) -> list[dict]:
    _, _, _, nets = _require_problem(problem)
    pad_rows = problem.get("pads")
    if not isinstance(pad_rows, list):
        return []
    pads_by_id: dict[str, dict | None] = {}
    for pad in pad_rows:
        if not isinstance(pad, dict) or not isinstance(pad.get("id"), str):
            continue
        identity = pad["id"]
        pads_by_id[identity] = None if identity in pads_by_id else pad
    result = []
    for net in nets:
        if not isinstance(net, dict):
            continue
        identity = net.get("id", net.get("name"))
        endpoints = net.get("pad_ids")
        if not isinstance(identity, str) or not identity or not isinstance(endpoints, list) or not endpoints:
            continue
        if any(not isinstance(pad_id, str) for pad_id in endpoints):
            continue
        endpoint_pads = [pads_by_id.get(pad_id) for pad_id in endpoints]
        if any(not isinstance(pad, dict) or pad.get("net_id") != identity for pad in endpoint_pads):
            continue
        references = sorted({pad["reference"] for pad in endpoint_pads
                             if isinstance(pad.get("reference"), str) and pad["reference"]})
        if len(references) >= 2:
            result.append({"name": identity, "components": references})
    return result


def _affected_net_weight_problem(problem: dict, affected_net_ids: list[str]) -> tuple[dict, dict] | None:
    repaired = deepcopy(problem)
    placement = repaired["placement"]
    configured_nets = placement.get("nets")
    configured_nets = configured_nets if isinstance(configured_nets, list) else []
    configured_weights = {}
    derived_nets = _derived_placement_nets(repaired)
    derived_by_name = {row["name"]: row for row in derived_nets}
    for row in configured_nets:
        if not isinstance(row, dict) or "weight" not in row:
            continue
        identity = row.get("name", row.get("id"))
        if not isinstance(identity, str) or identity not in derived_by_name:
            continue
        members = row.get("components")
        if (not isinstance(members, list) or any(not isinstance(member, str) for member in members) or
                len(members) != len(set(members)) or
                sorted(members) != derived_by_name[identity]["components"] or
                identity in configured_weights):
            return None
        configured_weights[identity] = row["weight"]
    for row in derived_nets:
        if row["name"] in configured_weights:
            row["weight"] = configured_weights[row["name"]]
    placement["nets"] = derived_nets
    placement_nets = derived_nets
    affected = set(affected_net_ids)
    changed = []
    for row in placement_nets:
        if not isinstance(row, dict) or row.get("name", row.get("id")) not in affected:
            continue
        previous = row.get("weight", "1")
        try:
            old_weight = _objective_value(previous)
        except (InvalidOperation, ValueError):
            old_weight = Decimal("1")
        if old_weight >= Decimal("64"):
            continue
        next_weight = old_weight * 2
        row["weight"] = format(next_weight, "f")
        changed.append({
            "name": row.get("name", row.get("id")),
            "previous_weight": format(old_weight, "f"),
            "weight": row["weight"],
        })
    if not changed:
        return None
    return repaired, {
        "placement.nets": {"action": "set_affected_net_weights", "weights": changed}
    }


def _source_order(rows: list[dict], selected: Any) -> list[tuple[int, dict]]:
    selected_id = None
    if isinstance(selected, dict):
        selected_id = selected.get("placement_candidate_id", selected.get("candidate_id"))
    indexed = list(enumerate(rows))
    return sorted(indexed, key=lambda item: (
        0 if selected_id is not None and _candidate_id(item[1], item[0]) == selected_id else 1,
        _candidate_id(item[1], item[0]),
        item[0],
    ))


def generate_design_repair_candidates(problem: dict, autodesign_result: dict) -> dict:
    """Generate at most two placement-only repair inputs.

    problem is the original complete run_autodesign input and autodesign_result
    is its unmodified result. The return value has a stable repairs list. Each
    item contains source_candidate_id, an issue classification, a strategy and
    a complete modified problem. Only placement.functional_groups or
    placement.objectives.net_weight may differ from the original.
    """
    original, _, _, nets = _require_problem(problem)
    net_ids, _ = _net_inventory(nets)
    rows = _candidate_rows(autodesign_result)
    selected = autodesign_result.get("selected")
    selected_routing = selected.get("routing") if isinstance(selected, dict) else None
    selected_verification = (selected_routing.get("independent_verification")
                             if isinstance(selected_routing, dict) else None)
    if (isinstance(selected, dict) and selected.get("eligible") is True and
            isinstance(selected_verification, dict) and selected_verification.get("status") == "pass"):
        rows = [selected]
    analyses: list[dict] = []
    routing_problem = original.get("routing")
    differential_pairs = routing_problem.get("differential_pairs") if isinstance(routing_problem, dict) else None
    for index, candidate in _source_order(rows, autodesign_result.get("selected")):
        analysis = _analyze_candidate(candidate, net_ids, differential_pairs)
        if analysis["categories"]:
            analyses.append({
                "candidate": candidate,
                "candidate_id": _candidate_id(candidate, index),
                **analysis,
            })

    if not analyses and autodesign_result.get("status") == "infeasible":
        analyses.append({
            "candidate": {},
            "candidate_id": None,
            "categories": ["no_feasible_route"],
            "unrouted_net_ids": [],
            "pad_contact_net_ids": [],
            "congested_net_ids": [],
            "obstacle_clearance_net_ids": [],
            "net_clearance_net_ids": [],
            "via_constraint_net_ids": [],
            "route_integrity_net_ids": [],
            "affected_net_ids": list(net_ids),
            "obstacle_ids": [],
            "evidence_codes": [],
        })

    categories = sorted({category for row in analyses for category in row["categories"]},
                        key=_CATEGORY_ORDER.index)
    unrouted = sorted({identifier for row in analyses for identifier in row["unrouted_net_ids"]})
    pad_contact = sorted({identifier for row in analyses for identifier in row["pad_contact_net_ids"]})
    congested = sorted({identifier for row in analyses for identifier in row["congested_net_ids"]})
    obstacle_clearance = sorted({identifier for row in analyses for identifier in row["obstacle_clearance_net_ids"]})
    net_clearance = sorted({identifier for row in analyses for identifier in row["net_clearance_net_ids"]})
    via_constraint = sorted({identifier for row in analyses for identifier in row["via_constraint_net_ids"]})
    route_integrity = sorted({identifier for row in analyses for identifier in row["route_integrity_net_ids"]})
    affected = sorted({identifier for row in analyses for identifier in row["affected_net_ids"]})
    primary = categories[0] if categories else "none"
    repairs: list[dict] = []
    blocked: list[dict] = []

    for source in analyses:
        if len(repairs) >= MAX_REPAIR_CANDIDATES:
            break
        movable, locked = _movable_components(original, source["candidate"], source["affected_net_ids"])
        source_summary = {
            "candidate_id": source["candidate_id"],
            "categories": list(source["categories"]),
            "affected_net_ids": list(source["affected_net_ids"]),
            "movable_components": movable,
            "locked_components": locked,
            "obstacle_ids": list(source["obstacle_ids"]),
            "evidence_codes": list(source["evidence_codes"]),
        }
        if not movable:
            blocked.append({**source_summary, "reason": "all_affected_components_locked_or_unobserved"})
            continue

        category = source["categories"][0]
        if len(movable) >= 2 and len(repairs) < MAX_REPAIR_CANDIDATES:
            repaired, changes = _functional_group_problem(
                original, category, source["affected_net_ids"], movable)
            if _hard_snapshot(repaired) != _hard_snapshot(original):
                raise DesignRepairError("design_repair_hard_constraints_changed")
            repairs.append({
                "repair_id": f"repair-{len(repairs) + 1}",
                "source_candidate_id": source["candidate_id"],
                "classification": list(source["categories"]),
                "strategy": "functional_groups",
                "strategy_reason": "group affected unlocked components without changing routing constraints",
                "affected_net_ids": list(source["affected_net_ids"]),
                "movable_components": movable,
                "changes": changes,
                "rerun_patch": _rerun_patch(original, repaired),
                "problem": repaired,
                "hard_constraints_preserved": True,
            })

        if len(repairs) < MAX_REPAIR_CANDIDATES:
            targeted = _affected_net_weight_problem(original, source["affected_net_ids"])
            strategy = "affected_net_weights"
            reason = "prioritize only feedback-identified nets while retaining every hard rule"
            if targeted is None:
                repaired, changes = _objective_problem(original)
                strategy = "objective_weights"
                reason = "prioritize placement connectivity while retaining every hard rule"
            else:
                repaired, changes = targeted
            if _hard_snapshot(repaired) != _hard_snapshot(original):
                raise DesignRepairError("design_repair_hard_constraints_changed")
            repairs.append({
                "repair_id": f"repair-{len(repairs) + 1}",
                "source_candidate_id": source["candidate_id"],
                "classification": list(source["categories"]),
                "strategy": strategy,
                "strategy_reason": reason,
                "affected_net_ids": list(source["affected_net_ids"]),
                "movable_components": movable,
                "changes": changes,
                "rerun_patch": _rerun_patch(original, repaired),
                "problem": repaired,
                "hard_constraints_preserved": True,
            })

    source_candidates = [
        {
            "candidate_id": row["candidate_id"],
            "categories": list(row["categories"]),
            "affected_net_ids": list(row["affected_net_ids"]),
            "obstacle_ids": list(row["obstacle_ids"]),
            "evidence_codes": list(row["evidence_codes"]),
        }
        for row in analyses
    ]
    return {
        "schema": SCHEMA,
        "status": "candidate" if repairs else ("blocked" if analyses else "no_actionable_issue"),
        "issue_classification": primary,
        "problem_classification": {
            "primary": primary,
            "categories": categories,
            "unrouted_net_ids": unrouted,
            "pad_contact_net_ids": pad_contact,
            "congested_net_ids": congested,
            "obstacle_clearance_net_ids": obstacle_clearance,
            "net_clearance_net_ids": net_clearance,
            "via_constraint_net_ids": via_constraint,
            "route_integrity_net_ids": route_integrity,
            "affected_net_ids": affected,
            "obstacle_ids": sorted({identifier for row in analyses for identifier in row["obstacle_ids"]}),
        },
        "source_candidate_ids": [row["candidate_id"] for row in source_candidates],
        "source_candidates": source_candidates,
        "repairs": repairs,
        "repair_count": len(repairs),
        "blocked_sources": blocked,
        "hard_constraints_preserved": all(row["hard_constraints_preserved"] for row in repairs),
        "validation_result_unchanged": True,
        "eda_access": False,
        "design_writes": 0,
        "drc_verified": False,
        "limitations": [
            "Repairs are placement inputs only; run_autodesign must be rerun to evaluate them.",
            "Only unlocked component references found through affected candidate pads are proposed.",
            "No native EDA, DRC, electrical, manufacturing or saved-design verification is performed.",
        ],
    }


generate_repair_suggestions = generate_design_repair_candidates
