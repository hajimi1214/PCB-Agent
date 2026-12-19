"""Deterministic connectivity communities for soft placement objectives."""
from __future__ import annotations

from decimal import Decimal
from fractions import Fraction
from heapq import heappop, heappush


_MAX_COMPONENTS = 2048
_MAX_EDGE_UPDATES = 100_000
_GROUP_WEIGHT = "0.25"


def derive_topology_clusters(nets: list[dict], *, basis: str = "observed_schematic_connectivity") -> dict:
    """Derive bounded, nonsemantic co-location groups from component-net rows."""
    component_refs = sorted({reference for net in nets for reference in net["components"]})
    if len(component_refs) > _MAX_COMPONENTS:
        return {
            "algorithm": "greedy_modularity_v1",
            "status": "omitted",
            "reason": "component_limit",
            "basis": basis,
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
                if edge_updates > _MAX_EDGE_UPDATES:
                    return {
                        "algorithm": "greedy_modularity_v1",
                        "status": "omitted",
                        "reason": "edge_limit",
                        "basis": basis,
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
            "basis": basis,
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

    clusters = [tuple(sorted(members_by_cluster[index])) for index in active
                if (1 < len(members_by_cluster[index]) < len(component_refs) or
                    len(component_refs) == 2 and len(members_by_cluster[index]) == 2)]
    groups = [{
        "name": f"topology-cluster-{index}",
        "components": list(members),
        "weight": _GROUP_WEIGHT,
        "source": basis,
    } for index, members in enumerate(sorted(clusters), 1)]
    return {
        "algorithm": "greedy_modularity_v1",
        "status": "derived" if groups else "no_clusters",
        "basis": basis,
        "semantic_function_inferred": False,
        "groups": groups,
    }
