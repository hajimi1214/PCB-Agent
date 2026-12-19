"""Connect observed schematic topology to the deterministic placement engine."""
from __future__ import annotations

from decimal import Decimal
from fractions import Fraction
from heapq import heappop, heappush

from pcb_agent.core.circuit_graph import analyze_schematic_topology
from pcb_agent.core.model import EvidenceStatus, Schematic
from pcb_agent.core.placement import PlacementError, optimize_placement
from pcb_agent.core.placement_candidates import generate_placement_candidates


_USABLE = {EvidenceStatus.OBSERVED, EvidenceStatus.DERIVED}
_MAX_TOPOLOGY_CLUSTER_COMPONENTS = 2048
_MAX_TOPOLOGY_CLUSTER_EDGE_UPDATES = 100_000
_TOPOLOGY_CLUSTER_WEIGHT = "0.25"


def _derive_topology_clusters(nets: list[dict]) -> dict:
    component_refs = sorted({reference for net in nets for reference in net["components"]})
    if len(component_refs) > _MAX_TOPOLOGY_CLUSTER_COMPONENTS:
        return {
            "algorithm": "greedy_modularity_v1",
            "status": "omitted",
            "reason": "component_limit",
            "basis": "observed_schematic_connectivity",
            "semantic_function_inferred": False,
            "groups": [],
        }

    pair_weights: dict[tuple[str, str], Fraction] = {}
    edge_updates = 0
    for net in nets:
        members = sorted(set(net["components"]))
        weight = Fraction(Decimal(net["weight"]))
        for index, left in enumerate(members):
            for right in members[index + 1:]:
                edge_updates += 1
                if edge_updates > _MAX_TOPOLOGY_CLUSTER_EDGE_UPDATES:
                    return {
                        "algorithm": "greedy_modularity_v1",
                        "status": "omitted",
                        "reason": "edge_limit",
                        "basis": "observed_schematic_connectivity",
                        "semantic_function_inferred": False,
                        "groups": [],
                    }
                pair = (left, right)
                pair_weights[pair] = pair_weights.get(pair, Fraction(0)) + weight

    total_weight = sum(pair_weights.values(), Fraction(0))
    if not pair_weights or total_weight <= 0:
        return {
            "algorithm": "greedy_modularity_v1",
            "status": "no_clusters",
            "basis": "observed_schematic_connectivity",
            "semantic_function_inferred": False,
            "groups": [],
        }

    node_index = {reference: index for index, reference in enumerate(component_refs)}
    neighbors: dict[int, dict[int, Fraction]] = {index: {} for index in range(len(component_refs))}
    degrees = [Fraction(0) for _ in component_refs]
    for (left, right), weight in pair_weights.items():
        left_index, right_index = node_index[left], node_index[right]
        neighbors[left_index][right_index] = weight
        neighbors[right_index][left_index] = weight
        degrees[left_index] += weight
        degrees[right_index] += weight

    def modularity_gain(left: int, right: int, edge_weight: Fraction) -> Fraction:
        return edge_weight / total_weight - degrees[left] * degrees[right] / (2 * total_weight * total_weight)

    queue = []
    for left, adjacent in neighbors.items():
        for right, edge_weight in adjacent.items():
            if left < right:
                heappush(queue, (-modularity_gain(left, right, edge_weight), left, right))

    members_by_cluster = {index: {reference} for index, reference in enumerate(component_refs)}
    active = set(members_by_cluster)
    while queue:
        negative_gain, left, right = heappop(queue)
        if left not in active or right not in active:
            continue
        edge_weight = neighbors[left].get(right)
        if edge_weight is None:
            continue
        gain = modularity_gain(left, right, edge_weight)
        if gain <= 0:
            continue
        if -negative_gain != gain:
            heappush(queue, (-gain, left, right))
            continue

        degrees[left] += degrees[right]
        for neighbor, adjacent_weight in tuple(neighbors[right].items()):
            if neighbor == left or neighbor not in active:
                continue
            merged_weight = neighbors[left].get(neighbor, Fraction(0)) + adjacent_weight
            neighbors[left][neighbor] = merged_weight
            neighbors[neighbor][left] = merged_weight
            neighbors[neighbor].pop(right, None)
            first, second = sorted((left, neighbor))
            heappush(queue, (-modularity_gain(first, second, merged_weight), first, second))
        neighbors[left].pop(right, None)
        neighbors[right].clear()
        active.remove(right)
        members_by_cluster[left].update(members_by_cluster.pop(right))

    groups = []
    clusters = [tuple(sorted(members_by_cluster[index])) for index in active
                if 1 < len(members_by_cluster[index]) < len(component_refs)]
    for index, members in enumerate(sorted(clusters), 1):
        groups.append({
            "name": f"topology-cluster-{index}",
            "components": list(members),
            "weight": _TOPOLOGY_CLUSTER_WEIGHT,
            "source": "observed_schematic_connectivity",
        })
    return {
        "algorithm": "greedy_modularity_v1",
        "status": "derived" if groups else "no_clusters",
        "basis": "observed_schematic_connectivity",
        "semantic_function_inferred": False,
        "groups": groups,
    }


def _placement_problem_from_schematic(schematic: Schematic, placement_problem: dict) -> tuple[dict, dict, list]:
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

    topology_clusters = _derive_topology_clusters(derived_nets)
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
