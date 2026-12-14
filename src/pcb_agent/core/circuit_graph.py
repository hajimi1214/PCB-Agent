"""Deterministic circuit topology derived only from observed schematic nets.

This module intentionally does not infer device function, signal criticality,
or placement coordinates. Unknown/conflicting nets are kept visible and are
excluded from optimization weights.
"""
from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass
from decimal import Decimal

from pcb_agent.core.model import EvidenceStatus, Schematic


_OPTIMIZABLE = {EvidenceStatus.OBSERVED, EvidenceStatus.DERIVED}


@dataclass(frozen=True)
class TopologyDiagnostic:
    code: str
    entity_id: str
    detail: str


def analyze_schematic_topology(schematic: Schematic) -> dict:
    """Build a component-net graph suitable for deterministic placement costs.

    Each output edge weight is the sum of inverse-net-degree weights for
    observed/derived nets shared by a pair of components. These are geometric
    connectivity weights only; they do not imply electrical criticality.
    """
    if not isinstance(schematic, Schematic) or not schematic.uuid:
        raise ValueError("schematic_required")

    components = {}
    references = {}
    diagnostics: list[TopologyDiagnostic] = []
    for page in schematic.pages:
        for component in page.components:
            if component.id in components:
                raise ValueError("duplicate_component_id")
            components[component.id] = component
            reference = component.reference
            if reference:
                if reference in references and references[reference] != component.id:
                    diagnostics.append(TopologyDiagnostic(
                        "duplicate_reference", component.id, reference,
                    ))
                else:
                    references[reference] = component.id

    nets_by_id = {}
    # Prefer the schematic-level merged netlist. Page nets are a fallback for
    # partial captures that have no merged net list.
    nets = schematic.nets or tuple(net for page in schematic.pages for net in page.nets)
    for net in nets:
        if net.id in nets_by_id:
            raise ValueError("duplicate_net_id")
        nets_by_id[net.id] = net

    component_nets: dict[str, set[str]] = {component_id: set() for component_id in components}
    pin_counts: dict[str, int] = defaultdict(int)
    edges: dict[tuple[str, str], Decimal] = defaultdict(Decimal)
    edge_nets: dict[tuple[str, str], list[str]] = defaultdict(list)
    net_rows = []

    for net in sorted(nets_by_id.values(), key=lambda item: item.id):
        endpoint_components = []
        valid_endpoint_count = 0
        for endpoint in net.endpoints:
            if endpoint.component_id not in components:
                diagnostics.append(TopologyDiagnostic(
                    "endpoint_component_missing", net.id, endpoint.component_id,
                ))
                continue
            if endpoint.status not in _OPTIMIZABLE:
                diagnostics.append(TopologyDiagnostic(
                    "endpoint_evidence_not_usable", net.id, endpoint.status.value,
                ))
                continue
            valid_endpoint_count += 1
            endpoint_components.append(endpoint.component_id)
            component_nets[endpoint.component_id].add(net.id)
            pin_counts[endpoint.component_id] += 1

        unique_components = sorted(set(endpoint_components))
        is_usable = net.status in _OPTIMIZABLE and valid_endpoint_count == len(net.endpoints)
        if net.status not in _OPTIMIZABLE:
            diagnostics.append(TopologyDiagnostic("net_evidence_not_usable", net.id, net.status.value))

        if is_usable and len(unique_components) > 1:
            weight = Decimal(1) / Decimal(len(unique_components) - 1)
            for index, left in enumerate(unique_components):
                for right in unique_components[index + 1:]:
                    pair = (left, right)
                    edges[pair] += weight
                    edge_nets[pair].append(net.id)

        net_rows.append({
            "id": net.id,
            "name": net.name,
            "status": net.status.value,
            "endpoint_count": len(net.endpoints),
            "known_endpoint_count": valid_endpoint_count,
            "component_count": len(unique_components),
            "optimization_eligible": is_usable,
        })

    component_rows = []
    for component_id, component in sorted(components.items()):
        component_rows.append({
            "id": component_id,
            "reference": component.reference,
            "kind": component.kind,
            "connected_net_ids": sorted(component_nets[component_id]),
            "known_pin_count": pin_counts[component_id],
        })

    edge_rows = [{
        "component_a": left,
        "component_b": right,
        "weight": str(weight),
        "net_ids": sorted(edge_nets[(left, right)]),
    } for (left, right), weight in sorted(edges.items())]

    return {
        "schema": "pcb-agent-circuit-topology/1",
        "source_schematic_id": schematic.uuid,
        "semantics": "observed_connectivity_only",
        "components": component_rows,
        "nets": net_rows,
        "component_edges": edge_rows,
        "diagnostics": [diagnostic.__dict__ for diagnostic in diagnostics],
        "design_writes": 0,
        "electrical_validation": "not_performed",
    }
