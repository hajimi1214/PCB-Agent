"""Extract explicitly observed hard constraints from PCB-IR V1.

This adapter is deliberately conservative: it never manufactures rule values
from manufacturing defaults or from an unknown/opaque native constraint.
Only the canonical parameter names below are suitable for feeding planning
engines. Minimum/maximum rules must keep their own distinct parameter names;
they are not silently treated as the router's selected trace/via dimensions.
"""
from __future__ import annotations

from dataclasses import dataclass
from decimal import Decimal, InvalidOperation
from typing import Any, Mapping

from pcb_agent.core.model import EvidenceStatus
from pcb_agent.core.pcb_ir_v1 import (
    Board,
    ConstraintKind,
    EvidenceRef,
    Fact,
    Geometry,
    LengthUnit,
    PrimitiveKind,
    Quantity,
    ShapeKind,
)


SCHEMA_VERSION = "pcb-agent-design-constraints/1"
_MM_PER_UNIT = {
    LengthUnit.MM: Decimal("1"),
    LengthUnit.MIL: Decimal("0.0254"),
    LengthUnit.UM: Decimal("0.001"),
    LengthUnit.INCH: Decimal("25.4"),
}

# Exact names only. For example, ``minimum_trace_width_mm`` is retained as an
# unsupported/unknown rule until a planner can enforce it as a bound; it is not
# substituted for a selected routing width.
_PARAMETERS: dict[str, tuple[ConstraintKind, str]] = {
    "clearance_mm": (ConstraintKind.CLEARANCE, "clearance_mm"),
    "trace_width_mm": (ConstraintKind.WIDTH, "trace_width_mm"),
    "via_diameter_mm": (ConstraintKind.VIA, "via_diameter_mm"),
    "via_clearance_mm": (ConstraintKind.VIA, "via_clearance_mm"),
    "via_drill_mm": (ConstraintKind.VIA, "via_drill_mm"),
    "edge_clearance_mm": (ConstraintKind.MECHANICAL, "edge_clearance_mm"),
}
_KIND_TARGETS: dict[ConstraintKind, tuple[str, ...]] = {
    ConstraintKind.CLEARANCE: ("clearance_mm",),
    ConstraintKind.WIDTH: ("trace_width_mm",),
    ConstraintKind.VIA: ("via_diameter_mm", "via_clearance_mm", "via_drill_mm"),
    ConstraintKind.MECHANICAL: ("edge_clearance_mm",),
}
_ROUTING_FIELDS = ("trace_width_mm", "clearance_mm", "via_diameter_mm", "via_clearance_mm")


@dataclass(frozen=True)
class ConstraintFact:
    """A normalized value with its original evidence links."""

    status: EvidenceStatus
    value: str | Mapping[str, str] | None = None
    unit: str | None = None
    reason_code: str | None = None
    source_ids: tuple[str, ...] = ()
    evidence_paths: tuple[str, ...] = ()
    evidence_refs: tuple[EvidenceRef, ...] = ()

    def as_dict(self) -> dict[str, Any]:
        result: dict[str, Any] = {"status": self.status.value}
        if self.value is not None:
            result["value"] = dict(self.value) if isinstance(self.value, Mapping) else self.value
        if self.unit is not None:
            result["unit"] = self.unit
        if self.reason_code is not None:
            result["reason_code"] = self.reason_code
        if self.source_ids:
            result["source_ids"] = list(self.source_ids)
        if self.evidence_paths:
            result["evidence_paths"] = list(self.evidence_paths)
        return result


@dataclass(frozen=True)
class DesignConstraintReport:
    board_id: str
    placement: Mapping[str, ConstraintFact]
    routing: Mapping[str, ConstraintFact]
    unresolved_constraints: tuple[Mapping[str, Any], ...] = ()
    net_routing: Mapping[str, Mapping[str, ConstraintFact]] | None = None

    @property
    def missing_routing_fields(self) -> tuple[str, ...]:
        return tuple(name for name in _ROUTING_FIELDS
                     if self.routing[name].status is not EvidenceStatus.OBSERVED)

    @property
    def routing_ready(self) -> bool:
        return not self.missing_routing_fields

    def placement_facts(self) -> dict[str, Any]:
        """Return only known placement facts; caller must still supply pitch/components."""
        result: dict[str, Any] = {"board_id": self.board_id}
        for name, fact in self.placement.items():
            if fact.status is EvidenceStatus.OBSERVED and fact.value is not None:
                result[name] = dict(fact.value) if isinstance(fact.value, Mapping) else fact.value
        return result

    def routing_rule_facts(self) -> dict[str, Any]:
        """Return known exact routing values without filling any missing rule."""
        return {name: fact.value for name, fact in self.routing.items()
                if fact.status is EvidenceStatus.OBSERVED and fact.value is not None}

    def routing_input_facts(self) -> dict[str, Fact[Quantity]]:
        """Build typed router rules while retaining their exact source evidence."""
        result: dict[str, Fact[Quantity]] = {}
        values = {**self.routing, "edge_clearance_mm": self.placement["edge_clearance_mm"]}
        for name, fact in values.items():
            if fact.status is not EvidenceStatus.OBSERVED or fact.value is None or not fact.evidence_refs:
                continue
            try:
                number = Decimal(str(fact.value))
            except (InvalidOperation, ValueError):
                continue
            if number.is_finite():
                result[name] = Fact(EvidenceStatus.OBSERVED, Quantity(number, LengthUnit.MM),
                                    fact.evidence_refs, ())
        return result

    def routing_input_facts_for_net(self, net_id: str) -> dict[str, Fact[Quantity]]:
        result = self.routing_input_facts()
        for name, fact in (self.net_routing or {}).get(net_id, {}).items():
            if fact.status is not EvidenceStatus.OBSERVED or fact.value is None or not fact.evidence_refs:
                continue
            try:
                number = Decimal(str(fact.value))
            except (InvalidOperation, ValueError):
                continue
            if number.is_finite():
                result[name] = Fact(EvidenceStatus.OBSERVED, Quantity(number, LengthUnit.MM),
                                    fact.evidence_refs, ())
        return result

    def as_dict(self) -> dict[str, Any]:
        return {
            "schema_version": SCHEMA_VERSION,
            "board_id": self.board_id,
            "placement": {key: value.as_dict() for key, value in self.placement.items()},
            "routing": {key: value.as_dict() for key, value in self.routing.items()},
            "net_routing": {net_id: {key: fact.as_dict() for key, fact in facts.items()}
                            for net_id, facts in (self.net_routing or {}).items()},
            "routing_ready": self.routing_ready,
            "missing_routing_fields": list(self.missing_routing_fields),
            "unresolved_constraints": [dict(item) for item in self.unresolved_constraints],
        }


def _fact_refs(*facts: Fact[Any] | None) -> tuple[EvidenceRef, ...]:
    seen: set[EvidenceRef] = set()
    result: list[EvidenceRef] = []
    for fact in facts:
        if fact is None:
            continue
        for evidence in fact.evidence_refs:
            if evidence not in seen:
                seen.add(evidence)
                result.append(evidence)
    return tuple(result)


def _evidence_paths(refs: tuple[EvidenceRef, ...]) -> tuple[str, ...]:
    return tuple(sorted({ref.field_path for ref in refs if ref.field_path}))


def _decimal_text(value: Any) -> Decimal | None:
    if isinstance(value, bool) or not isinstance(value, (str, int, Decimal)):
        return None
    try:
        parsed = value if isinstance(value, Decimal) else Decimal(str(value))
    except (InvalidOperation, ValueError):
        return None
    return parsed if parsed.is_finite() else None


def _parse_rule(constraint: Any) -> tuple[str, Decimal, tuple[EvidenceRef, ...]] | None:
    if (constraint.kind.status is not EvidenceStatus.OBSERVED or
            constraint.value.status is not EvidenceStatus.OBSERVED or
            constraint.applicability.status is not EvidenceStatus.OBSERVED or
            not isinstance(constraint.applicability.value, str) or
            (constraint.applicability.value not in {"board", "all_nets"} and
             not (constraint.applicability.value.startswith("net:") and
                  len(constraint.applicability.value) > len("net:")))):
        return None
    kind = constraint.kind.value
    raw = constraint.value.value
    if not isinstance(kind, ConstraintKind) or not isinstance(raw, Mapping):
        return None
    parameter = raw.get("parameter")
    if not isinstance(parameter, str) or parameter not in _PARAMETERS:
        return None
    expected_kind, target = _PARAMETERS[parameter]
    if kind is not expected_kind:
        return None
    number = _decimal_text(raw.get("value"))
    unit = raw.get("unit")
    if number is None or not isinstance(unit, str) or unit not in {item.value for item in LengthUnit}:
        return None
    if number < 0 or (target in {"trace_width_mm", "via_diameter_mm"} and number == 0):
        return None
    unit_enum = LengthUnit(unit)
    number_mm = number * _MM_PER_UNIT[unit_enum]
    refs = tuple(dict.fromkeys(
        (*constraint.kind.evidence_refs, *constraint.value.evidence_refs,
         *constraint.applicability.evidence_refs, *constraint.evidence_refs)
    ))
    return target, number_mm, refs


def _unknown_rule_fact(target: str, reason: str, sources: tuple[str, ...] = (),
                       refs: tuple[EvidenceRef, ...] = ()) -> ConstraintFact:
    return ConstraintFact(EvidenceStatus.UNKNOWN, reason_code=reason, source_ids=sources,
                          evidence_paths=_evidence_paths(refs), evidence_refs=refs)


def _rules_for_board(board: Board, *, target_net_id: str | None = None) -> dict[str, ConstraintFact]:
    targets = {target for _, target in _PARAMETERS.values()}
    candidates: dict[str, list[tuple[Decimal, str, tuple[EvidenceRef, ...]]]] = {name: [] for name in targets}
    unresolved: dict[str, list[tuple[str, tuple[EvidenceRef, ...]]]] = {name: [] for name in candidates}
    known_net_ids = {net.net_id for net in board.nets}

    def net_scope_id(value: Any) -> str | None:
        if not isinstance(value, str) or not value.startswith("net:") or len(value) <= len("net:"):
            return None
        if value in known_net_ids:
            return value
        candidate = value[len("net:"):]
        return candidate if candidate in known_net_ids else None

    for constraint in board.constraints:
        applicability = constraint.applicability.value if constraint.applicability.status is EvidenceStatus.OBSERVED else None
        is_net_rule = isinstance(applicability, str) and applicability.startswith("net:")
        scoped_net_id = net_scope_id(applicability)
        if target_net_id is None and is_net_rule and scoped_net_id is None:
            kind = constraint.kind.value if constraint.kind.status is EvidenceStatus.OBSERVED else None
            possible = _KIND_TARGETS.get(kind, ()) if isinstance(kind, ConstraintKind) else ()
            raw = constraint.value.value
            parameter = raw.get("parameter") if isinstance(raw, Mapping) else None
            explicit_target = _PARAMETERS.get(parameter, (None, None))[1] if isinstance(parameter, str) else None
            possible_targets = ((explicit_target,) if explicit_target in possible else
                                tuple(dict.fromkeys((*possible, explicit_target))) if explicit_target else possible)
            refs = tuple(dict.fromkeys((*constraint.kind.evidence_refs, *constraint.value.evidence_refs,
                                        *constraint.applicability.evidence_refs, *constraint.evidence_refs)))
            for target in possible_targets:
                unresolved[target].append((constraint.constraint_id, refs))
            continue
        if (target_net_id is None and is_net_rule) or (target_net_id is not None and scoped_net_id != target_net_id):
            continue
        if target_net_id is not None:
            target_net = next((net for net in board.nets if net.net_id == target_net_id), None)
            constraint_refs = set((*constraint.kind.evidence_refs, *constraint.value.evidence_refs,
                                   *constraint.applicability.evidence_refs, *constraint.evidence_refs))
            if target_net is None or not set(target_net.name.evidence_refs).intersection(constraint_refs):
                kind = constraint.kind.value if constraint.kind.status is EvidenceStatus.OBSERVED else None
                possible = _KIND_TARGETS.get(kind, ()) if isinstance(kind, ConstraintKind) else ()
                raw = constraint.value.value
                parameter = raw.get("parameter") if isinstance(raw, Mapping) else None
                explicit_target = _PARAMETERS.get(parameter, (None, None))[1] if isinstance(parameter, str) else None
                possible_targets = ((explicit_target,) if explicit_target in possible else
                                    tuple(dict.fromkeys((*possible, explicit_target))) if explicit_target else possible)
                refs = tuple(constraint_refs)
                for target in possible_targets:
                    unresolved[target].append((constraint.constraint_id, refs))
                continue
        kind = constraint.kind.value if constraint.kind.status is EvidenceStatus.OBSERVED else None
        possible = _KIND_TARGETS.get(kind, ()) if isinstance(kind, ConstraintKind) else ()
        parsed = _parse_rule(constraint)
        if parsed is None:
            # An unresolved rule of a known kind can constrain these fields; do
            # not leave a separately observed value looking uniquely effective.
            if possible:
                raw_value = constraint.value.value
                parameter = raw_value.get("parameter") if isinstance(raw_value, Mapping) else None
                explicit_target = _PARAMETERS.get(parameter, (None, None))[1] if isinstance(parameter, str) else None
                if explicit_target in possible:
                    possible_targets = (explicit_target,)
                elif explicit_target is not None:
                    # A known field attached to the wrong native rule category
                    # is contradictory; neither interpretation is safe to use.
                    possible_targets = tuple(dict.fromkeys((*possible, explicit_target)))
                else:
                    possible_targets = possible
                refs = tuple(dict.fromkeys((*constraint.kind.evidence_refs,
                                            *constraint.value.evidence_refs,
                                            *constraint.applicability.evidence_refs,
                                            *constraint.evidence_refs)))
                for target in possible_targets:
                    unresolved[target].append((constraint.constraint_id, refs))
            continue
        target, value, refs = parsed
        candidates[target].append((value, constraint.constraint_id, refs))

    result: dict[str, ConstraintFact] = {}
    for target, entries in candidates.items():
        unresolved_entries = unresolved[target]
        ids = tuple(sorted({item[1] for item in entries} | {item[0] for item in unresolved_entries}))
        refs = tuple(dict.fromkeys([*(ref for item in entries for ref in item[2]),
                                    *(ref for item in unresolved_entries for ref in item[1])]))
        values = {item[0] for item in entries}
        if unresolved_entries:
            result[target] = _unknown_rule_fact(target, "applicable_constraint_unresolved", ids, refs)
        elif len(values) > 1:
            result[target] = ConstraintFact(EvidenceStatus.CONFLICT,
                                            reason_code="applicable_constraints_disagree",
                                            source_ids=ids, evidence_paths=_evidence_paths(refs),
                                            evidence_refs=refs)
        elif not entries:
            result[target] = _unknown_rule_fact(target, "constraint_not_observed")
        else:
            value = next(iter(values))
            result[target] = ConstraintFact(EvidenceStatus.OBSERVED, _format_decimal(value), "mm",
                                            source_ids=ids, evidence_paths=_evidence_paths(refs),
                                            evidence_refs=refs)
    return result


def _board_outline_fact(board: Board) -> ConstraintFact:
    outlines = [primitive for primitive in board.primitives if primitive.kind is PrimitiveKind.BOARD_OUTLINE]
    if len(outlines) != 1:
        reason = "board_outline_missing" if not outlines else "board_outline_not_single_rectangle"
        return ConstraintFact(EvidenceStatus.UNKNOWN, reason_code=reason)

    primitive = outlines[0]
    geometry_fact = primitive.geometry
    refs = tuple(dict.fromkeys((*primitive.evidence_refs, *geometry_fact.evidence_refs)))
    if geometry_fact.status is not EvidenceStatus.OBSERVED or geometry_fact.value is None:
        return ConstraintFact(EvidenceStatus.UNKNOWN, reason_code="board_outline_not_observed",
                              source_ids=(primitive.primitive_id,), evidence_paths=_evidence_paths(refs))
    geometry: Geometry = geometry_fact.value
    if geometry.kind is not ShapeKind.RECTANGLE or geometry.center is None:
        return ConstraintFact(EvidenceStatus.UNKNOWN, reason_code="board_outline_not_axis_aligned_rectangle",
                              source_ids=(primitive.primitive_id,), evidence_paths=_evidence_paths(refs))
    center_fact = geometry.center
    width_fact, height_fact = geometry.width, geometry.height
    if (center_fact.status is not EvidenceStatus.OBSERVED or center_fact.value is None or
            width_fact is None or width_fact.status is not EvidenceStatus.OBSERVED or width_fact.value is None or
            height_fact is None or height_fact.status is not EvidenceStatus.OBSERVED or height_fact.value is None):
        evidence = tuple(dict.fromkeys((*refs, *_fact_refs(center_fact, width_fact, height_fact))))
        return ConstraintFact(EvidenceStatus.UNKNOWN, reason_code="board_outline_dimensions_not_observed",
                              source_ids=(primitive.primitive_id,), evidence_paths=_evidence_paths(evidence))

    center = center_fact.value
    frame = next((item for item in board.frames if item.frame_id == geometry.frame_id), None)
    if center.frame_id != geometry.frame_id or frame is None:
        return ConstraintFact(EvidenceStatus.UNKNOWN, reason_code="board_outline_frame_unresolved",
                              source_ids=(primitive.primitive_id,), evidence_paths=_evidence_paths(refs))
    widths = _quantity_mm(width_fact.value)
    heights = _quantity_mm(height_fact.value)
    center_x = _quantity_mm(center.x)
    center_y = _quantity_mm(center.y)
    if (widths is None or heights is None or center_x is None or center_y is None or
            widths <= 0 or heights <= 0):
        return ConstraintFact(EvidenceStatus.UNKNOWN, reason_code="board_outline_geometry_invalid",
                              source_ids=(primitive.primitive_id,), evidence_paths=_evidence_paths(refs))

    evidence = tuple(dict.fromkeys((*refs, *_fact_refs(center_fact, width_fact, height_fact))))
    value = {
        "x": _format_decimal(center_x - widths / 2),
        "y": _format_decimal(center_y - heights / 2),
        "width": _format_decimal(widths),
        "height": _format_decimal(heights),
        "unit": "mm",
        "frame_id": geometry.frame_id,
    }
    return ConstraintFact(EvidenceStatus.OBSERVED, value,
                          source_ids=(primitive.primitive_id,), evidence_paths=_evidence_paths(evidence),
                          evidence_refs=evidence)


def _quantity_mm(value: Quantity) -> Decimal | None:
    if not isinstance(value, Quantity) or value.unit not in _MM_PER_UNIT:
        return None
    number = _decimal_text(value.value)
    return None if number is None else number * _MM_PER_UNIT[value.unit]


def _format_decimal(value: Decimal) -> str:
    if value == 0:
        return "0"
    return format(value.normalize(), "f")


def _unresolved_constraints(board: Board) -> tuple[Mapping[str, Any], ...]:
    unresolved: list[Mapping[str, Any]] = []
    known_nets_by_scope: dict[str, list[Any]] = {}
    for net in board.nets:
        scopes = {net.net_id, "net:" + net.net_id}
        if net.name.status is EvidenceStatus.OBSERVED and isinstance(net.name.value, str):
            scopes.add("net:" + net.name.value)
        for scope in scopes:
            known_nets_by_scope.setdefault(scope, []).append(net)
    for constraint in board.constraints:
        applicability = constraint.applicability.value if constraint.applicability.status is EvidenceStatus.OBSERVED else None
        if isinstance(applicability, str) and applicability.startswith("net:"):
            target_nets = known_nets_by_scope.get(applicability, [])
            constraint_refs = set((*constraint.kind.evidence_refs, *constraint.value.evidence_refs,
                                   *constraint.applicability.evidence_refs, *constraint.evidence_refs))
            if len(target_nets) != 1:
                reason = "constraint_net_identity_ambiguous" if target_nets else "constraint_net_identity_unobserved"
            elif not set(target_nets[0].name.evidence_refs).intersection(constraint_refs):
                reason = "constraint_net_evidence_unbound"
            elif _parse_rule(constraint) is None:
                reason = "constraint_value_invalid"
            else:
                continue
        elif _parse_rule(constraint) is not None:
            continue
        else:
            raw = constraint.value.value
            parameter = raw.get("parameter") if isinstance(raw, Mapping) else None
            if constraint.kind.status is not EvidenceStatus.OBSERVED:
                reason = "constraint_kind_not_observed"
            elif constraint.value.status is not EvidenceStatus.OBSERVED:
                reason = "constraint_value_not_observed"
            elif constraint.applicability.status is not EvidenceStatus.OBSERVED:
                reason = "constraint_applicability_not_observed"
            elif not isinstance(constraint.applicability.value, str) or (
                    constraint.applicability.value not in {"board", "all_nets"} and
                    not (constraint.applicability.value.startswith("net:") and
                         len(constraint.applicability.value) > len("net:"))):
                reason = "constraint_applicability_unsupported"
            elif not isinstance(raw, Mapping) or not isinstance(parameter, str):
                reason = "constraint_parameter_not_observed"
            elif parameter not in _PARAMETERS:
                reason = "constraint_parameter_unsupported"
            elif _PARAMETERS[parameter][0] is not constraint.kind.value:
                reason = "constraint_kind_parameter_mismatch"
            else:
                reason = "constraint_value_invalid"
        refs = tuple(dict.fromkeys((*constraint.kind.evidence_refs,
                                    *constraint.value.evidence_refs,
                                    *constraint.applicability.evidence_refs,
                                    *constraint.evidence_refs)))
        unresolved.append({"constraint_id": constraint.constraint_id,
                           "reason_code": reason,
                           "evidence_paths": list(_evidence_paths(refs))})
    return tuple(unresolved)


def extract_design_constraints(board: Board) -> DesignConstraintReport:
    """Extract planning facts from one PCB-IR board without guessing.

    Board outline extraction intentionally accepts exactly one observed,
    axis-aligned rectangular outline. Polygonal outlines remain unknown until a
    geometry-aware legalizer can consume them directly.
    """
    if not isinstance(board, Board):
        raise TypeError("board must be a PCB-IR V1 Board")
    rules = _rules_for_board(board)
    net_routing = {net.net_id: _rules_for_board(board, target_net_id=net.net_id) for net in board.nets}
    unresolved = list(_unresolved_constraints(board))
    unresolved_ids = {item["constraint_id"] for item in unresolved}
    unresolved_rule_targets: set[str] = set()
    for constraint in board.constraints:
        if constraint.constraint_id not in unresolved_ids:
            continue
        kind = constraint.kind.value if constraint.kind.status is EvidenceStatus.OBSERVED else None
        unresolved_rule_targets.update(_KIND_TARGETS.get(kind, ()) if isinstance(kind, ConstraintKind)
                                       else _ROUTING_FIELDS)
        raw = constraint.value.value
        parameter = raw.get("parameter") if isinstance(raw, Mapping) else None
        if isinstance(parameter, str) and parameter in _PARAMETERS:
            unresolved_rule_targets.add(_PARAMETERS[parameter][1])
    for target in ("trace_width_mm", "clearance_mm", "via_diameter_mm", "via_clearance_mm", "via_drill_mm"):
        global_fact = rules[target]
        if (not net_routing or target in unresolved_rule_targets or
                global_fact.status is not EvidenceStatus.OBSERVED and not (
                    global_fact.status is EvidenceStatus.UNKNOWN and
                    global_fact.reason_code == "constraint_not_observed")):
            continue
        per_net_values = [facts[target] for facts in net_routing.values()]
        observed_per_net = [fact for fact in per_net_values
                            if fact.status is EvidenceStatus.OBSERVED and fact.value is not None]
        if (global_fact.status is EvidenceStatus.UNKNOWN and
                len(observed_per_net) != len(per_net_values)):
            continue
        if not observed_per_net:
            continue
        values = [Decimal(str(fact.value)) for fact in observed_per_net]
        if global_fact.status is EvidenceStatus.OBSERVED:
            values.append(Decimal(str(global_fact.value)))
        refs = tuple(dict.fromkeys((*global_fact.evidence_refs,
                                    *_fact_refs(*observed_per_net))))
        rules[target] = ConstraintFact(
            EvidenceStatus.OBSERVED, _format_decimal(max(values)), "mm",
            source_ids=tuple(sorted({*global_fact.source_ids,
                                     *(source for fact in observed_per_net for source in fact.source_ids)})),
            evidence_paths=_evidence_paths(refs), evidence_refs=refs,
        )
    clearance = rules["clearance_mm"]
    edge_clearance = rules["edge_clearance_mm"]
    placement = {
        "board_bounds": _board_outline_fact(board),
        "clearance_mm": clearance,
        "edge_clearance_mm": edge_clearance,
    }
    routing = {name: rules[name] for name in (*_ROUTING_FIELDS, "via_drill_mm")}
    via_drill = rules["via_drill_mm"]
    if via_drill.status is EvidenceStatus.CONFLICT:
        unresolved.append({
            "constraint_id": "via_drill_mm",
            "reason_code": via_drill.reason_code or "applicable_constraints_disagree",
            "evidence_paths": list(via_drill.evidence_paths),
        })
    return DesignConstraintReport(board.board_id, placement, routing,
                                  unresolved_constraints=tuple(unresolved), net_routing=net_routing)

