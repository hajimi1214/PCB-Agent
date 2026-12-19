"""Connect observed schematic topology to the deterministic placement engine."""
from __future__ import annotations

from decimal import Decimal

from pcb_agent.core.circuit_graph import analyze_schematic_topology
from pcb_agent.core.model import EvidenceStatus, Schematic
from pcb_agent.core.placement import PlacementError, optimize_placement
from pcb_agent.core.placement_candidates import generate_placement_candidates
from pcb_agent.core.topology_groups import derive_topology_clusters


_USABLE = {EvidenceStatus.OBSERVED, EvidenceStatus.DERIVED}


def _placement_problem_from_schematic(
    schematic: Schematic, placement_problem: dict,
) -> tuple[dict, dict, list, dict]:
    """Replace caller net guesses with connectivity supported by evidence."""
    topology = analyze_schematic_topology(schematic)
    if not isinstance(placement_problem, dict):
        raise PlacementError("placement_problem_invalid")
    raw_components = placement_problem.get("components")
    if not isinstance(raw_components, list):
        raise PlacementError("placement_components_invalid")
    references = [item.get("reference") for item in raw_components if isinstance(item, dict)]
    known_references = set(references)
    if len(references) != len(raw_components) or len(known_references) != len(references):
        raise PlacementError("placement_component_reference_duplicate")

    components_by_id = {}
    for page in schematic.pages:
        for component in page.components:
            if component.id in components_by_id:
                raise PlacementError("schematic_component_id_duplicate")
            components_by_id[component.id] = component

    nets = schematic.nets or tuple(net for page in schematic.pages for net in page.nets)
    derived_nets = []
    skipped_nets = []
    for net in sorted(nets, key=lambda item: item.id):
        if net.status not in _USABLE:
            skipped_nets.append({"id": net.id, "reason": "net_evidence_not_usable"})
            continue
        member_references = set()
        reason = None
        for endpoint in net.endpoints:
            if endpoint.status not in _USABLE:
                reason = "endpoint_evidence_not_usable"
                break
            component = components_by_id.get(endpoint.component_id)
            reference = endpoint.reference or (component.reference if component else None)
            if component is None or not reference:
                reason = "endpoint_component_reference_unknown"
                break
            if reference not in known_references:
                reason = "endpoint_missing_placement_component"
                break
            member_references.add(reference)
        if reason:
            skipped_nets.append({"id": net.id, "reason": reason})
            continue
        if len(member_references) < 2:
            continue
        weight = Decimal(1) / Decimal(len(member_references) - 1)
        derived_nets.append({
            "name": net.name or net.id,
            "components": sorted(member_references),
            "weight": str(weight),
        })

    topology_clusters = derive_topology_clusters(derived_nets)
    supplied_groups = placement_problem.get("functional_groups", [])
    if not isinstance(supplied_groups, list):
        raise PlacementError("placement_groups_invalid")
    problem = {
        **placement_problem,
        "nets": derived_nets,
        "functional_groups": [*supplied_groups, *topology_clusters["groups"]],
    }
    return topology, problem, skipped_nets, topology_clusters


def optimize_schematic_placement(schematic: Schematic, placement_problem: dict) -> dict:
    """Score one layout candidate using known schematic connectivity.

    Board dimensions, component envelopes, current poses and lock states must
    be supplied explicitly in ``placement_problem``. This adapter replaces any
    caller-provided net list with nets derived from usable schematic evidence;
    unknown/conflicting nets never influence placement weights.
    """
    topology, problem, skipped_nets, topology_clusters = _placement_problem_from_schematic(
        schematic, placement_problem,
    )
    candidate = optimize_placement(problem)
    return {
        "schema": "pcb-agent-schematic-placement/1",
        "topology": topology,
        "derived_placement_groups": topology_clusters,
        "candidate": candidate,
        "skipped_nets": skipped_nets,
        "design_writes": 0,
        "eda_written": False,
        "drc_verified": False,
    }


def generate_schematic_placement_candidates(schematic: Schematic, placement_problem: dict) -> dict:
    """Generate Pareto-labelled candidates from usable schematic topology.

    The board frame, rectangular component envelopes and each component's
    current center must be explicit. Coordinates are interpreted in the
    declared board frame; schematic connectivity supplies only soft geometric
    objectives. Candidate generation retains the placement engine's hard
    legalization and never writes to EDA or claims DRC validation.
    """
    topology, problem, skipped_nets, topology_clusters = _placement_problem_from_schematic(
        schematic, placement_problem,
    )
    for component in problem["components"]:
        if not isinstance(component, dict):
            # The placement engine owns the stable invalid-component diagnostic.
            continue
        pose = component.get("pose")
        if not isinstance(pose, dict) or "x" not in pose or "y" not in pose:
            raise PlacementError("placement_component_pose_required")

    candidate_set = generate_placement_candidates(problem)
    return {
        "schema": "pcb-agent-schematic-placement-candidates/1",
        "topology": topology,
        "derived_placement_groups": topology_clusters,
        "candidate_set": candidate_set,
        "skipped_nets": skipped_nets,
        "design_writes": 0,
        "eda_written": False,
        "drc_verified": False,
    }
