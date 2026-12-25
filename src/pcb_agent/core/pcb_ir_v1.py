"""Versioned, vendor independent PCB project facts for G1.

This module is intentionally separate from :mod:`model`.  The G0 ``ProjectIR``
wire format remains frozen while this model grows to cover multi-board design
facts and explicit unknown coverage.
"""
from __future__ import annotations

from dataclasses import MISSING, dataclass, field, fields, is_dataclass
from decimal import Decimal, InvalidOperation
from enum import Enum
import hashlib
import json
from pathlib import Path
import re
from collections import abc as collections_abc
from typing import Any, Generic, Mapping, TypeVar, Union, get_args, get_origin, get_type_hints
import types

from pcb_agent.core.model import EvidenceStatus


SCHEMA_ID = "pcb-agent-project-ir/1"
SCHEMA_VERSION = "1"
_SHA256 = re.compile(r"^[0-9a-f]{64}$")
_DECIMAL = re.compile(r"^-?(0|[1-9][0-9]*)(\.[0-9]+)?$")
MAX_SAFE_INTEGER = 9_007_199_254_740_991
T = TypeVar("T")


class DiagnosticLevel(str, Enum):
    ERROR = "error"
    WARNING = "warning"
    INFO = "info"


class CoverageStatus(str, Enum):
    COMPLETE = "complete"
    PARTIAL = "partial"
    UNKNOWN = "unknown"
    UNSUPPORTED = "unsupported"
    NOT_APPLICABLE = "not_applicable"


class LayerIdCrosswalkStatus(str, Enum):
    CANDIDATE = "candidate"
    MISSING = "missing"
    AMBIGUOUS = "ambiguous"
    UNKNOWN = "unknown"


class LengthUnit(str, Enum):
    MM = "mm"
    MIL = "mil"
    UM = "um"
    INCH = "inch"


class Handedness(str, Enum):
    RIGHT = "right"
    LEFT = "left"
    UNKNOWN = "unknown"


class FrameKind(str, Enum):
    PROJECT = "project"
    BOARD = "board"
    FOOTPRINT_LOCAL = "footprint_local"
    SCHEMATIC_PAGE = "schematic_page"
    LAYER = "layer"
    OTHER = "other"


class Side(str, Enum):
    TOP = "top"
    BOTTOM = "bottom"
    UNKNOWN = "unknown"


class ShapeKind(str, Enum):
    RECTANGLE = "rectangle"
    CIRCLE = "circle"
    OVAL = "oval"
    ELLIPSE = "ellipse"
    POLYGON = "polygon"
    SEGMENT = "segment"
    ARC = "arc"
    VIA = "via"
    COPPER_REGION = "copper_region"
    UNKNOWN = "unknown"
    OPAQUE = "opaque"


class PrimitiveKind(str, Enum):
    BOARD_OUTLINE = "board_outline"
    CUTOUT = "cutout"
    HOLE = "hole"
    MECHANICAL_BOUNDARY = "mechanical_boundary"
    KEEPOUT = "keepout"
    TRACK = "track"
    ARC = "arc"
    VIA = "via"
    COPPER_REGION = "copper_region"
    OTHER = "other"


class NetMemberKind(str, Enum):
    LOGICAL_PIN = "logical_pin"
    PHYSICAL_PAD = "physical_pad"


class ConstraintKind(str, Enum):
    CLEARANCE = "clearance"
    WIDTH = "width"
    VIA = "via"
    COPPER = "copper"
    MANUFACTURING = "manufacturing"
    MECHANICAL = "mechanical"
    OPAQUE = "opaque"
    OTHER = "other"


class NetRuleScope(str, Enum):
    NET_CLASS = "net_class"
    NET = "net"


class NetRuleSelectionKind(str, Enum):
    CONFIGURED = "configured"
    UNSET = "unset"
    DEFAULT = "default"


_NET_RULE_FIELD_IDS = frozenset({
    "safe_spacing", "track", "via_size", "copper_zone", "plane_zone",
    "blind_buried_via", "net_length_range", "solder_mask_expansion", "paste_mask_expansion",
})


@dataclass(frozen=True)
class Diagnostic:
    level: DiagnosticLevel
    code: str
    message: str
    entity_type: str | None = None
    entity_id: str | None = None


@dataclass(frozen=True)
class NativeIdentity:
    """Native IDs are namespaced by adapter and document type."""

    adapter_id: str
    document_type: str
    native_id: str


@dataclass(frozen=True)
class EvidenceRef:
    artifact_sha256: str
    adapter_id: str
    editor_version: str
    capture_id: str
    native_document: NativeIdentity
    field_path: str
    native_object_id: str | None = None


@dataclass(frozen=True)
class Fact(Generic[T]):
    """A value plus its epistemic state; absent values are never guessed."""

    status: EvidenceStatus
    value: T | None = None
    evidence_refs: tuple[EvidenceRef, ...] = ()
    limitation_codes: tuple[str, ...] = ()


@dataclass(frozen=True)
class Coverage:
    status: CoverageStatus
    expected: int | None = None
    observed: int | None = None
    omitted_reason: str | None = None


@dataclass(frozen=True)
class Quantity:
    value: Decimal
    unit: LengthUnit


@dataclass(frozen=True)
class Point2D:
    x: Quantity
    y: Quantity
    frame_id: str


@dataclass(frozen=True)
class AffineTransform2D:
    """[a,b,c,d,tx,ty], with dimensionless linear terms and unitful offset."""

    matrix: tuple[Decimal, Decimal, Decimal, Decimal]
    offset_x: Quantity
    offset_y: Quantity


@dataclass(frozen=True)
class CoordinateFrame:
    frame_id: str
    kind: FrameKind
    unit: LengthUnit
    handedness: Fact[Handedness]
    parent_id: str | None = None
    to_parent: Fact[AffineTransform2D] | None = None
    evidence_refs: tuple[EvidenceRef, ...] = ()


@dataclass(frozen=True)
class Pose2D:
    position: Point2D
    angle_degrees: Decimal
    angle_convention: str
    side: Fact[Side]
    mirrored_x: Fact[bool]


@dataclass(frozen=True)
class PadShape:
    kind: Fact[ShapeKind]
    width: Fact[Quantity]
    height: Fact[Quantity]
    corner_radius: Fact[Quantity]
    hole_diameter: Fact[Quantity]
    opaque_payload: Fact[Mapping[str, Any]]


@dataclass(frozen=True)
class NetReference:
    """An observed null net ID means known-unconnected, not unknown."""

    net_id: str | None


@dataclass(frozen=True)
class Pin:
    pin_id: str
    logical_number: Fact[str]
    name: Fact[str]
    net_id: Fact[NetReference]
    explicit_no_connect: Fact[bool]
    evidence_refs: tuple[EvidenceRef, ...]
    differential_pair_class: Fact[str] | None = field(default=None, metadata={"omit_none": True})


@dataclass(frozen=True)
class PhysicalPad:
    pad_id: str
    pad_number: Fact[str]
    local_position: Fact[Point2D]
    local_angle_degrees: Fact[Decimal]
    mirrored_x: Fact[bool]
    shape: PadShape
    net_id: Fact[NetReference]
    layer_ids: Fact[tuple[str, ...]]
    plated: Fact[bool]
    evidence_refs: tuple[EvidenceRef, ...]
    # None is reserved for older serialized PCB-IR V1 payloads predating these fields.
    native_pad_type: Fact[int] | None = field(default=None, metadata={"omit_none": True})
    raw_hole_offset_x: Fact[Decimal] | None = field(default=None, metadata={"omit_none": True})
    raw_hole_offset_y: Fact[Decimal] | None = field(default=None, metadata={"omit_none": True})
    raw_hole_rotation: Fact[Decimal] | None = field(default=None, metadata={"omit_none": True})
    native_pose_json: Fact[str] | None = field(default=None, metadata={"omit_none": True})
    locked: Fact[bool] | None = field(default=None, metadata={"omit_none": True})


@dataclass(frozen=True)
class UnassignedPad:
    """A board-level physical pad whose component ownership is unresolved."""

    pad: PhysicalPad
    reported_parent_component_primitive_id: Fact[str]
    owner_resolution: Fact[str]


@dataclass(frozen=True)
class NativeComponentAttributes:
    """Observed native part metadata; designator is stored in Component.reference."""

    name: Fact[str]
    manufacturer: Fact[str]
    manufacturer_id: Fact[str]
    model: Fact[str]
    supplier: Fact[str]
    supplier_id: Fact[str]
    other_properties_json: Fact[str]
    component_type: Fact[str] | None = field(default=None, metadata={"omit_none": True})
    add_into_bom: Fact[bool] | None = field(default=None, metadata={"omit_none": True})


@dataclass(frozen=True)
class Component:
    component_id: str
    identity: NativeIdentity
    reference: Fact[str]
    schematic_component_id: Fact[str]
    symbol_identity: Fact[NativeIdentity]
    device_identity: Fact[NativeIdentity]
    footprint_identity: Fact[NativeIdentity]
    pose: Fact[Pose2D]
    locked: Fact[bool]
    fixed: Fact[bool]
    pins: tuple[Pin, ...]
    pads: tuple[PhysicalPad, ...]
    coverage: Mapping[str, Coverage]
    evidence_refs: tuple[EvidenceRef, ...]
    # Optional raw source pose retained by newer PCB-IR V1 producers.
    native_pose_json: Fact[str] | None = field(default=None, metadata={"omit_none": True})
    # Optional native part metadata. Each field remains independently observed or unknown.
    native_attributes: NativeComponentAttributes | None = field(default=None, metadata={"omit_none": True})


@dataclass(frozen=True)
class SchematicComponent:
    component_id: str
    identity: NativeIdentity
    reference: Fact[str]
    symbol_identity: Fact[NativeIdentity]
    device_identity: Fact[NativeIdentity]
    pose: Fact[Pose2D]
    pins: tuple[Pin, ...]
    coverage: Mapping[str, Coverage]
    evidence_refs: tuple[EvidenceRef, ...]
    native_attributes: NativeComponentAttributes | None = field(default=None, metadata={"omit_none": True})


@dataclass(frozen=True)
class SchematicPage:
    page_id: str
    identity: NativeIdentity
    frame_id: Fact[str]
    components: tuple[SchematicComponent, ...]
    coverage: Mapping[str, Coverage]
    evidence_refs: tuple[EvidenceRef, ...]


@dataclass(frozen=True)
class SchematicDocument:
    document_id: str
    identity: NativeIdentity
    pages: tuple[SchematicPage, ...]
    coverage: Mapping[str, Coverage]
    evidence_refs: tuple[EvidenceRef, ...]


@dataclass(frozen=True)
class Layer:
    layer_id: str
    name: Fact[str]
    kind: Fact[str]
    copper: Fact[bool]
    enabled: Fact[bool]
    frame_id: Fact[str]
    evidence_refs: tuple[EvidenceRef, ...]


@dataclass(frozen=True)
class StackupEntry:
    layer_id: str
    order: int
    material: Fact[str]
    thickness: Fact[Quantity]
    copper_weight_oz: Fact[Decimal]
    evidence_refs: tuple[EvidenceRef, ...]


@dataclass(frozen=True)
class PhysicalStackupLayer:
    """One raw stackup row with a tentative editor-layer ID correspondence."""
    array_index: int
    native_layer_id: Fact[str]
    layer_name: Fact[str]
    layer_type: Fact[str]
    kind: Fact[str]
    material: Fact[str]
    raw_thickness: Fact[str]
    raw_thickness_type: Fact[str]
    thickness: Fact[Quantity]
    permittivity: Fact[Decimal]
    loss_tangent: Fact[Decimal]
    is_keep_island: Fact[bool]
    z_index: Fact[int]
    evidence_refs: tuple[EvidenceRef, ...]
    raw_permittivity_type: Fact[str] | None = field(default=None, metadata={"omit_none": True})
    raw_loss_tangent_type: Fact[str] | None = field(default=None, metadata={"omit_none": True})
    # Optional to keep older PCB-IR V1 payloads decodable.
    editor_layer_match_status: LayerIdCrosswalkStatus | None = field(default=None, metadata={"omit_none": True})
    editor_layer_id_candidate: Fact[str | int] | None = field(default=None, metadata={"omit_none": True})


@dataclass(frozen=True)
class PhysicalStackup:
    """Physical stackup API observation with a separate ID candidate crosswalk."""
    raw_unit: Fact[str]
    raw_total_thickness: Fact[str]
    raw_total_thickness_type: Fact[str]
    total_thickness: Fact[Quantity]
    layers: tuple[PhysicalStackupLayer, ...]
    evidence_refs: tuple[EvidenceRef, ...]


@dataclass(frozen=True)
class NetMember:
    kind: NetMemberKind
    component_id: str
    terminal_id: str
    evidence_refs: tuple[EvidenceRef, ...]


@dataclass(frozen=True)
class Net:
    net_id: str
    identity: NativeIdentity
    name: Fact[str]
    members: tuple[NetMember, ...]
    member_coverage: Coverage
    evidence_refs: tuple[EvidenceRef, ...]
    native_length_json: Fact[str] | None = field(default=None, metadata={"omit_none": True})
    explicit_net_class_names: Fact[tuple[str, ...]] | None = field(default=None, metadata={"omit_none": True})


@dataclass(frozen=True)
class NetRuleSelection:
    kind: NetRuleSelectionKind
    name: str | None = None


@dataclass(frozen=True)
class NetRuleEntry:
    source_index: int
    name: Fact[str]
    fields: Mapping[str, Fact[NetRuleSelection]]
    net_identity: Fact[NativeIdentity]


@dataclass(frozen=True)
class NetRuleRecord:
    source_index: int
    scope: NetRuleScope
    name: Fact[str]
    fields: Mapping[str, Fact[NetRuleSelection]]
    net_identity: Fact[NativeIdentity] | None = field(default=None, metadata={"omit_none": True})
    sub: tuple[NetRuleEntry, ...] | None = field(default=None, metadata={"omit_none": True})


@dataclass(frozen=True)
class NetRuleCapture:
    records: tuple[NetRuleRecord, ...]
    coverage: Coverage
    unrecognized_field_names: tuple[str, ...]
    configuration_name: Fact[str] | None = field(default=None, metadata={"omit_none": True})


@dataclass(frozen=True)
class DifferentialPair:
    pair_id: str
    name: Fact[str]
    positive_net_id: Fact[NetReference]
    negative_net_id: Fact[NetReference]
    evidence_refs: tuple[EvidenceRef, ...]


@dataclass(frozen=True)
class PinPadBinding:
    binding_id: str
    schematic_document_id: str
    schematic_component_id: str
    pin_id: str
    board_component_id: str
    board_pin_id: str
    physical_pad_id: str
    method: Fact[str]
    evidence_refs: tuple[EvidenceRef, ...]


@dataclass(frozen=True)
class SymbolDefinition:
    symbol_id: str
    identity: NativeIdentity
    pins: tuple[Pin, ...]
    attributes: Fact[Mapping[str, Any]]
    coverage: Mapping[str, Coverage]
    evidence_refs: tuple[EvidenceRef, ...]


@dataclass(frozen=True)
class DeviceDefinition:
    device_id: str
    identity: NativeIdentity
    symbol: Fact[NativeIdentity]
    footprints: Fact[tuple[NativeIdentity, ...]]
    attributes: Fact[Mapping[str, Any]]
    coverage: Mapping[str, Coverage]
    evidence_refs: tuple[EvidenceRef, ...]


@dataclass(frozen=True)
class FootprintDefinition:
    footprint_id: str
    identity: NativeIdentity
    local_frame_id: Fact[str]
    pads: tuple[PhysicalPad, ...]
    attributes: Fact[Mapping[str, Any]]
    coverage: Mapping[str, Coverage]
    evidence_refs: tuple[EvidenceRef, ...]
    full_bbox: Fact[Mapping[str, Quantity]] | None = field(default=None, metadata={"omit_none": True})


@dataclass(frozen=True)
class ExplicitNoConnect:
    no_connect_id: str
    schematic_document_id: str
    component_id: str
    pin_id: str
    evidence_refs: tuple[EvidenceRef, ...]


@dataclass(frozen=True)
class Geometry:
    kind: ShapeKind
    frame_id: str
    points: tuple[Point2D, ...] = ()
    center: Fact[Point2D] | None = None
    width: Fact[Quantity] | None = None
    height: Fact[Quantity] | None = None
    radius: Fact[Quantity] | None = None
    opaque_payload: Fact[Mapping[str, Any]] | None = None
    holes: Fact[tuple[tuple[Point2D, ...], ...]] | None = field(default=None, metadata={"omit_none": True})


def _polygon_holes_fact(geometry: Geometry) -> Fact[tuple[tuple[Point2D, ...], ...]] | None:
    if geometry.holes is not None:
        return geometry.holes
    legacy = geometry.opaque_payload
    if (legacy is not None and legacy.status in (EvidenceStatus.OBSERVED, EvidenceStatus.DERIVED) and
            legacy.value == {"holes": []}):
        # Migrate the exact V1 empty-hole representation without changing old payload bytes or evidence.
        return Fact(legacy.status, (), legacy.evidence_refs, legacy.limitation_codes)
    return None


@dataclass(frozen=True)
class BoardPrimitive:
    primitive_id: str
    kind: PrimitiveKind
    geometry: Fact[Geometry]
    layer_ids: Fact[tuple[str, ...]]
    net_id: Fact[NetReference]
    evidence_refs: tuple[EvidenceRef, ...]
    native_geometry_json: Fact[str] | None = field(default=None, metadata={"omit_none": True})
    locked: Fact[bool] | None = field(default=None, metadata={"omit_none": True})
    native_kind: str | None = field(default=None, metadata={"omit_none": True})


@dataclass(frozen=True)
class Constraint:
    constraint_id: str
    kind: Fact[ConstraintKind]
    value: Fact[Mapping[str, Any]]
    applicability: Fact[str]
    evidence_refs: tuple[EvidenceRef, ...]


@dataclass(frozen=True)
class BoardRelation:
    """Captured Board metadata, separate from a Board's unread engineering objects."""

    name: Fact[str]
    parent_project: Fact[NativeIdentity]
    schematic_document: Fact[NativeIdentity]
    schematic_page_uuids: Fact[tuple[str, ...]]
    schematic_page_count: Fact[int]
    pcb_document: Fact[NativeIdentity]
    current_focus: Fact[bool]
    evidence_refs: tuple[EvidenceRef, ...]


@dataclass(frozen=True)
class Board:
    board_id: str
    identity: NativeIdentity
    pcb_document: Fact[NativeIdentity]
    schematic_document_ids: tuple[str, ...]
    frames: tuple[CoordinateFrame, ...]
    components: tuple[Component, ...]
    nets: tuple[Net, ...]
    layers: tuple[Layer, ...]
    stackup: tuple[StackupEntry, ...]
    primitives: tuple[BoardPrimitive, ...]
    bindings: tuple[PinPadBinding, ...]
    no_connects: tuple[ExplicitNoConnect, ...]
    constraints: tuple[Constraint, ...]
    coverage: Mapping[str, Coverage]
    evidence_refs: tuple[EvidenceRef, ...]
    # Keep the vendor physical stackup separate from StackupEntry.layer_id;
    # equal raw IDs are recorded only as an unconfirmed candidate.
    physical_stackup: Fact[PhysicalStackup] | None = field(default=None, metadata={"omit_none": True})
    # Optional for backwards compatibility with earlier PCB-IR V1 payload hashes.
    unassigned_pads: tuple[UnassignedPad, ...] | None = field(default=None, metadata={"omit_none": True})
    # Optional for backwards compatibility; absent means the inventory was not captured.
    differential_pairs: tuple[DifferentialPair, ...] | None = field(default=None, metadata={"omit_none": True})
    net_rule_capture: Fact[NetRuleCapture] | None = field(default=None, metadata={"omit_none": True})


@dataclass(frozen=True)
class Project:
    project_id: str
    identity: NativeIdentity
    title: Fact[str]
    boards: tuple[Board, ...]
    schematics: tuple[SchematicDocument, ...]
    symbols: tuple[SymbolDefinition, ...]
    devices: tuple[DeviceDefinition, ...]
    footprints: tuple[FootprintDefinition, ...]
    coverage: Mapping[str, Coverage]
    evidence_refs: tuple[EvidenceRef, ...]
    # Optional so prior PCB-IR V1 payloads remain decodable. Old strict consumers
    # may still reject newly emitted payloads containing this field.
    board_relations: tuple[BoardRelation, ...] | None = field(default=None, metadata={"omit_none": True})


@dataclass(frozen=True)
class AdapterVersion:
    adapter_id: str
    editor_version: str
    api_version: str | None = None
    sdk_version: str | None = None


@dataclass(frozen=True)
class PcbProjectIRV1:
    schema_id: str
    schema_version: str
    adapter: AdapterVersion
    payload_sha256: str
    project: Project


def _canonical(value: Any) -> Any:
    if isinstance(value, Enum):
        return _canonical(value.value)
    if isinstance(value, Decimal):
        return format(value, "f")
    if isinstance(value, str):
        return _normalize_unicode(value)
    if isinstance(value, bool) or value is None:
        return value
    if isinstance(value, int):
        if abs(value) > MAX_SAFE_INTEGER:
            raise ValueError("canonical_integer_unsafe")
        return value
    if isinstance(value, float):
        raise ValueError("canonical_float_unsupported")
    if is_dataclass(value):
        result: dict[str, Any] = {}
        for item in fields(value):
            field_value = getattr(value, item.name)
            if field_value is None and item.metadata.get("omit_none"):
                continue
            # Fact values that are absent are omitted. This preserves the
            # distinction between a real value and an explicit unknown state.
            if isinstance(value, Fact) and item.name == "value" and field_value is None:
                continue
            result[item.name] = _canonical(field_value)
        return result
    if isinstance(value, Mapping):
        result: dict[str, Any] = {}
        for key, item in value.items():
            if not isinstance(key, str):
                raise ValueError("canonical_mapping_key_invalid")
            normalized_key = _normalize_unicode(key)
            if normalized_key in result:
                raise ValueError("canonical_mapping_key_duplicate")
            result[normalized_key] = _canonical(item)
        return result
    if isinstance(value, (tuple, list)):
        return [_canonical(item) for item in value]
    raise TypeError(f"Unsupported PCB-IR V1 value {type(value).__name__}.")


def _normalize_unicode(value: str) -> str:
    """Return well-formed Unicode scalar text, combining valid UTF-16 pairs."""
    result: list[str] = []
    index = 0
    while index < len(value):
        code = ord(value[index])
        if 0xD800 <= code <= 0xDBFF:
            if index + 1 >= len(value):
                raise ValueError("canonical_unicode_invalid")
            low = ord(value[index + 1])
            if not 0xDC00 <= low <= 0xDFFF:
                raise ValueError("canonical_unicode_invalid")
            result.append(chr(0x10000 + ((code - 0xD800) << 10) + low - 0xDC00))
            index += 2
            continue
        if 0xDC00 <= code <= 0xDFFF:
            raise ValueError("canonical_unicode_invalid")
        result.append(value[index])
        index += 1
    return "".join(result)


def _utf16_sort_key(value: str) -> bytes:
    """Sort keys like ECMAScript string comparison (UTF-16 code units)."""
    return value.encode("utf-16-be")


def _canonical_json_ordered(value: Any) -> Any:
    """Validate JSON values and order every object as the JS client does."""
    if value is None or isinstance(value, bool):
        return value
    if isinstance(value, str):
        return _normalize_unicode(value)
    if isinstance(value, int):
        if abs(value) > MAX_SAFE_INTEGER:
            raise ValueError("canonical_integer_unsafe")
        return value
    if isinstance(value, float):
        raise ValueError("canonical_float_unsupported")
    if isinstance(value, list):
        return [_canonical_json_ordered(item) for item in value]
    if isinstance(value, dict):
        return {
            key: _canonical_json_ordered(value[key])
            for key in sorted(value, key=_utf16_sort_key)
        }
    raise TypeError(f"Unsupported canonical JSON value {type(value).__name__}.")


def canonical_json_bytes(value: Any) -> bytes:
    ordered = _canonical_json_ordered(_canonical(value))
    return json.dumps(ordered, ensure_ascii=False, sort_keys=False, separators=(",", ":"), allow_nan=False).encode("utf-8")


_CANONICAL_ERROR_CODES = frozenset({
    "canonical_float_unsupported",
    "canonical_integer_unsafe",
    "canonical_unicode_invalid",
    "canonical_mapping_key_invalid",
    "canonical_mapping_key_duplicate",
})


def _canonical_error_code(error: BaseException) -> str:
    code = str(error)
    return code if code in _CANONICAL_ERROR_CODES else "canonical_value_unsupported"


def payload_sha256(project: Project) -> str:
    return hashlib.sha256(canonical_json_bytes(project)).hexdigest()


def build_ir(project: Project, adapter: AdapterVersion) -> PcbProjectIRV1:
    """Wrap a project payload and bind its canonical digest."""
    return PcbProjectIRV1(SCHEMA_ID, SCHEMA_VERSION, adapter, payload_sha256(project), project)


def schema_path() -> Path:
    """Path to the checked-in JSON Schema bundled with the Python package."""
    return Path(__file__).resolve().parent / "schemas" / "pcb-agent-project-ir-1.schema.json"


def load_schema() -> dict[str, Any]:
    """Load the public JSON Schema definition without adding a runtime dependency."""
    try:
        value = json.loads(schema_path().read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        raise RuntimeError("PCB-IR V1 JSON Schema is missing or invalid JSON") from exc
    if value.get("$schema") != "https://json-schema.org/draft/2020-12/schema":
        raise RuntimeError("PCB-IR V1 schema draft identifier is unexpected")
    return value


def _decode(target_type: Any, value: Any) -> Any:
    """Strict dataclass decoder with support for ``Fact[T]`` payload types."""
    if target_type is Any:
        return value
    origin = get_origin(target_type)
    args = get_args(target_type)
    if origin in (Union, types.UnionType):
        if value is None and type(None) in args:
            return None
        failures: list[Exception] = []
        for option in args:
            if option is type(None):
                continue
            try:
                return _decode(option, value)
            except (TypeError, ValueError, KeyError) as exc:
                failures.append(exc)
        raise ValueError("value does not match any allowed type") from (failures[-1] if failures else None)
    if origin is not None and isinstance(origin, type) and is_dataclass(origin):
        substitutions = dict(zip(getattr(origin, "__parameters__", ()), args))
        return _decode_dataclass(origin, value, substitutions)
    if origin in (tuple, list):
        if not isinstance(value, list):
            raise ValueError("expected an array")
        if origin is tuple and len(args) > 1 and args[-1] is not Ellipsis:
            if len(value) != len(args):
                raise ValueError(f"expected a tuple of length {len(args)}")
            return tuple(_decode(item_type, row) for item_type, row in zip(args, value))
        item_type = args[0] if args else Any
        decoded = [_decode(item_type, row) for row in value]
        return tuple(decoded) if origin is tuple else decoded
    if origin in (dict, Mapping, collections_abc.Mapping):
        if not isinstance(value, dict):
            raise ValueError("expected an object")
        key_type, item_type = args if len(args) == 2 else (Any, Any)
        return {_decode(key_type, key): _decode(item_type, item) for key, item in value.items()}
    if target_type is Decimal:
        if not isinstance(value, str) or not _DECIMAL.fullmatch(value):
            raise ValueError("expected a canonical finite decimal string")
        try:
            number = Decimal(value)
        except InvalidOperation as exc:
            raise ValueError("expected a canonical finite decimal string") from exc
        if not number.is_finite():
            raise ValueError("decimal must be finite")
        return number
    if isinstance(target_type, type) and issubclass(target_type, Enum):
        try:
            return target_type(value)
        except (ValueError, TypeError) as exc:
            raise ValueError(f"unknown {target_type.__name__} value") from exc
    if isinstance(target_type, type) and is_dataclass(target_type):
        return _decode_dataclass(target_type, value, {})
    if target_type is str:
        if not isinstance(value, str):
            raise ValueError("expected a string")
        return value
    if target_type is bool:
        if type(value) is not bool:
            raise ValueError("expected a boolean")
        return value
    if target_type is int:
        if type(value) is not int:
            raise ValueError("expected an integer")
        if abs(value) > MAX_SAFE_INTEGER:
            raise ValueError("canonical_integer_unsafe")
        return value
    return value


def _decode_dataclass(target_type: type, value: Any, substitutions: Mapping[Any, Any]) -> Any:
    if not isinstance(value, dict):
        raise ValueError(f"{target_type.__name__} must be an object")
    declared = {field.name for field in fields(target_type)}
    extras = set(value) - declared
    if extras:
        raise ValueError(f"{target_type.__name__} contains unknown field(s): {', '.join(sorted(extras))}")
    hints = get_type_hints(target_type)
    decoded: dict[str, Any] = {}
    for field in fields(target_type):
        field_type = hints[field.name]
        field_type = _substitute_typevars(field_type, substitutions)
        if field.name in value:
            decoded[field.name] = _decode(field_type, value[field.name])
        elif field.default is not MISSING:
            decoded[field.name] = field.default
        elif field.default_factory is not MISSING:
            decoded[field.name] = field.default_factory()
        else:
            raise ValueError(f"{target_type.__name__}.{field.name} is required")
    return target_type(**decoded)


def _substitute_typevars(target_type: Any, substitutions: Mapping[Any, Any]) -> Any:
    if target_type in substitutions:
        return substitutions[target_type]
    origin = get_origin(target_type)
    args = get_args(target_type)
    if origin in (Union, types.UnionType):
        rewritten = tuple(_substitute_typevars(arg, substitutions) for arg in args)
        if origin is Union:
            return Union[rewritten]
        result = rewritten[0]
        for item in rewritten[1:]:
            result = result | item
        return result
    return target_type


def _unique_json_object(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
    result: dict[str, Any] = {}
    for key, value in pairs:
        if key in result:
            raise ValueError("duplicate JSON object key")
        result[key] = value
    return result


def decode_ir(serialized: bytes | str, *, validate: bool = True) -> PcbProjectIRV1:
    """Decode strict JSON into typed V1 records; reject unsupported versions."""
    try:
        raw = json.loads(serialized, object_pairs_hook=_unique_json_object)
    except (TypeError, UnicodeDecodeError, json.JSONDecodeError, ValueError) as exc:
        raise ValueError("PCB-IR V1 document is not valid JSON") from exc
    try:
        # Any-typed mapping values still share the extension's signed canonical
        # JSON domain. Check before decoding so floats and unsafe integers cannot
        # hide inside opaque attributes or constraint payloads.
        canonical_json_bytes(raw)
    except (TypeError, ValueError, UnicodeError, RecursionError) as exc:
        raise ValueError(f"PCB-IR V1 canonical value invalid: {_canonical_error_code(exc)}") from exc
    result = _decode(PcbProjectIRV1, raw)
    if result.schema_id != SCHEMA_ID or result.schema_version != SCHEMA_VERSION:
        raise ValueError("unsupported PCB-IR V1 schema identifier or version")
    if not validate:
        return result
    diagnostics = validate_ir(result)
    errors = [item for item in diagnostics if item.level == DiagnosticLevel.ERROR]
    if errors:
        raise ValueError(f"PCB-IR V1 failed semantic validation with {len(errors)} error(s): {errors[0].code}")
    return result


def _add(out: list[Diagnostic], level: DiagnosticLevel, code: str, message: str, entity_type: str | None = None,
         entity_id: str | None = None) -> None:
    out.append(Diagnostic(level, code, message, entity_type, entity_id))


def _fact(out: list[Diagnostic], fact: Fact[Any], entity_type: str, entity_id: str, field_name: str) -> None:
    status = fact.status
    if status in (EvidenceStatus.OBSERVED, EvidenceStatus.DERIVED, EvidenceStatus.CANDIDATE) and fact.value is None:
        _add(out, DiagnosticLevel.ERROR, "fact_value_missing", f"{field_name} has a value-bearing status without a value.", entity_type, entity_id)
    if status in (EvidenceStatus.UNKNOWN, EvidenceStatus.UNSUPPORTED) and fact.value is not None:
        _add(out, DiagnosticLevel.ERROR, "unknown_fact_has_value", f"{field_name} has a value while its status is {status.value}.", entity_type, entity_id)
    if status in (EvidenceStatus.UNKNOWN, EvidenceStatus.UNSUPPORTED) and not fact.limitation_codes:
        _add(out, DiagnosticLevel.ERROR, "fact_limitation_missing", f"{field_name} must explain why its value is {status.value}.", entity_type, entity_id)
    if status == EvidenceStatus.CONFLICT and len(fact.evidence_refs) < 2:
        _add(out, DiagnosticLevel.ERROR, "conflict_evidence_insufficient", f"{field_name} requires at least two evidence references.", entity_type, entity_id)
    if status == EvidenceStatus.CONFLICT and len({(ref.artifact_sha256, ref.capture_id, ref.field_path) for ref in fact.evidence_refs}) < 2:
        _add(out, DiagnosticLevel.ERROR, "conflict_evidence_not_distinct", f"{field_name} requires two distinct evidence references.", entity_type, entity_id)
    if status == EvidenceStatus.CONFLICT and fact.value is not None:
        _add(out, DiagnosticLevel.ERROR, "conflict_fact_has_value", f"{field_name} cannot select one value while its status is conflict.", entity_type, entity_id)
    if status in (EvidenceStatus.OBSERVED, EvidenceStatus.DERIVED, EvidenceStatus.CANDIDATE) and not fact.evidence_refs:
        _add(out, DiagnosticLevel.ERROR, "fact_evidence_missing", f"{field_name} requires evidence for {status.value} data.", entity_type, entity_id)
    if status == EvidenceStatus.CANDIDATE and not fact.limitation_codes:
        _add(out, DiagnosticLevel.WARNING, "candidate_limitation_missing", f"{field_name} candidate data should name its limitations.", entity_type, entity_id)


def _coverage(out: list[Diagnostic], coverage: Coverage, path: str) -> None:
    if coverage.expected is not None and coverage.expected < 0 or coverage.observed is not None and coverage.observed < 0:
        _add(out, DiagnosticLevel.ERROR, "coverage_count_negative", f"{path} coverage count cannot be negative.", "coverage", path)
    if coverage.status == CoverageStatus.COMPLETE:
        if coverage.expected is None or coverage.observed is None or coverage.expected != coverage.observed:
            _add(out, DiagnosticLevel.ERROR, "complete_coverage_count_mismatch", f"{path} complete coverage requires equal expected and observed counts.", "coverage", path)
    elif coverage.status in (CoverageStatus.PARTIAL, CoverageStatus.UNKNOWN, CoverageStatus.UNSUPPORTED):
        if not coverage.omitted_reason:
            _add(out, DiagnosticLevel.ERROR, "coverage_reason_missing", f"{path} incomplete coverage requires an omitted reason.", "coverage", path)
        if coverage.expected is not None and coverage.observed is not None and coverage.observed > coverage.expected:
            _add(out, DiagnosticLevel.ERROR, "coverage_observed_exceeds_expected", f"{path} observed count exceeds expected count.", "coverage", path)
    elif coverage.status == CoverageStatus.NOT_APPLICABLE and coverage.observed not in (None, 0):
        _add(out, DiagnosticLevel.ERROR, "not_applicable_coverage_nonempty", f"{path} cannot report observed items while not applicable.", "coverage", path)


def _require_coverage(out: list[Diagnostic], coverage: Mapping[str, Coverage], required: tuple[str, ...], path: str) -> None:
    for key in required:
        if key not in coverage:
            _add(out, DiagnosticLevel.ERROR, "coverage_entry_missing", f"{path}.{key} must state whether its collection is complete or incomplete.", "coverage", f"{path}.{key}")


def _collection_coverage(out: list[Diagnostic], coverage: Mapping[str, Coverage], key: str, actual_count: int | None,
                         path: str, *, unavailable: bool = False) -> None:
    """Bind coverage counts to retained tuple records without guessing unknown totals."""
    row = coverage.get(key)
    if row is None:
        return
    if unavailable:
        if row.status not in (CoverageStatus.UNKNOWN, CoverageStatus.UNSUPPORTED) or row.observed is not None:
            _add(out, DiagnosticLevel.ERROR, "coverage_collection_unavailable",
                 f"{path}.{key} claims a count or coverage state while its collection value is unavailable.",
                 "coverage", f"{path}.{key}")
        return
    if actual_count is None:
        return
    if row.status == CoverageStatus.NOT_APPLICABLE and actual_count:
        _add(out, DiagnosticLevel.ERROR, "not_applicable_coverage_nonempty",
             f"{path}.{key} cannot be not-applicable while records are present.",
             "coverage", f"{path}.{key}")
    if row.observed is None:
        # Unread and not-applicable empty tuples need not claim an observed count.
        if actual_count != 0 or row.status not in (CoverageStatus.UNKNOWN, CoverageStatus.UNSUPPORTED,
                                                  CoverageStatus.NOT_APPLICABLE):
            _add(out, DiagnosticLevel.ERROR, "coverage_observed_count_mismatch",
                 f"{path}.{key} must report the number of records retained in its tuple.",
                 "coverage", f"{path}.{key}")
    elif row.observed != actual_count:
        _add(out, DiagnosticLevel.ERROR, "coverage_observed_count_mismatch",
             f"{path}.{key} observed count does not match the number of records retained in its tuple.",
             "coverage", f"{path}.{key}")


def _validate_net_rule_capture(out: list[Diagnostic], board: Board) -> None:
    fact = board.net_rule_capture
    if fact is None:
        return
    _fact(out, fact, "board", board.board_id, "net_rule_capture")
    capture = fact.value
    if fact.status not in (EvidenceStatus.OBSERVED, EvidenceStatus.DERIVED) or capture is None:
        return
    if not isinstance(capture, NetRuleCapture):
        _add(out, DiagnosticLevel.ERROR, "net_rule_capture_invalid",
             "Net-rule capture must use the typed snapshot model.", "board", board.board_id)
        return
    _coverage(out, capture.coverage, f"board[{board.board_id}].net_rule_capture")
    if not isinstance(capture.records, tuple):
        _add(out, DiagnosticLevel.ERROR, "net_rule_records_invalid",
             "Net-rule records must be an immutable tuple.", "board", board.board_id)
        return
    _collection_coverage(out, board.coverage, "net_rules", len(capture.records),
                         f"board[{board.board_id}]")
    if capture.configuration_name is not None:
        _fact(out, capture.configuration_name, "board", board.board_id,
              "net_rule_capture.configuration_name")
        if (capture.configuration_name.status in (EvidenceStatus.OBSERVED, EvidenceStatus.DERIVED) and
                (not isinstance(capture.configuration_name.value, str) or
                 not capture.configuration_name.value or len(capture.configuration_name.value) > 256)):
            _add(out, DiagnosticLevel.ERROR, "net_rule_configuration_name_invalid",
                 "Observed Net-rule configuration names must be bounded non-empty strings.",
                 "board", board.board_id)
    unrecognized = capture.unrecognized_field_names
    if (not isinstance(unrecognized, tuple) or
            any(not isinstance(name, str) or not name or len(name) > 128 for name in unrecognized) or
            len(set(unrecognized)) != len(unrecognized)):
        _add(out, DiagnosticLevel.ERROR, "net_rule_unrecognized_field_names_invalid",
             "Unrecognized net-rule field names must be unique bounded strings.", "board", board.board_id)
    identities = {net.identity for net in board.nets}
    root_indices = set()
    fields_partial = False
    for record in capture.records:
        if (not isinstance(record, NetRuleRecord) or not isinstance(record.source_index, int) or
                isinstance(record.source_index, bool) or record.source_index < 0 or record.source_index in root_indices):
            _add(out, DiagnosticLevel.ERROR, "net_rule_record_invalid",
                 "Net-rule records require unique non-negative source indices.", "board", board.board_id)
            continue
        root_indices.add(record.source_index)
        _fact(out, record.name, "net_rule_record", str(record.source_index), "name")
        if record.name.status in (EvidenceStatus.OBSERVED, EvidenceStatus.DERIVED) and (
                not isinstance(record.name.value, str) or not record.name.value or len(record.name.value) > 256):
            _add(out, DiagnosticLevel.ERROR, "net_rule_record_name_invalid",
                 "Observed net-rule record names must be bounded non-empty strings.", "board", board.board_id)
        if not isinstance(record.fields, Mapping) or any(key not in _NET_RULE_FIELD_IDS for key in record.fields):
            _add(out, DiagnosticLevel.ERROR, "net_rule_fields_invalid",
                 "Net-rule fields must use documented normalized field IDs.", "board", board.board_id)
            continue
        fields_partial = fields_partial or set(record.fields) != _NET_RULE_FIELD_IDS
        for key, value in record.fields.items():
            _fact(out, value, "net_rule_record", str(record.source_index), f"fields.{key}")
            if value.status not in (EvidenceStatus.OBSERVED, EvidenceStatus.DERIVED):
                fields_partial = True
            elif (not isinstance(value.value, NetRuleSelection) or
                  not isinstance(value.value.kind, NetRuleSelectionKind) or
                  value.value.kind is NetRuleSelectionKind.CONFIGURED and
                  (not isinstance(value.value.name, str) or not value.value.name or len(value.value.name) > 256) or
                  value.value.kind is not NetRuleSelectionKind.CONFIGURED and value.value.name is not None):
                _add(out, DiagnosticLevel.ERROR, "net_rule_selection_invalid",
                     "Observed net-rule selection must use a valid configured/unset/default union.", "board", board.board_id)
        if record.scope is NetRuleScope.NET:
            if record.net_identity is None or record.sub is not None:
                _add(out, DiagnosticLevel.ERROR, "net_rule_net_structure_invalid",
                     "Net-rule record requires a Net identity and cannot have sub entries.", "board", board.board_id)
            else:
                _fact(out, record.net_identity, "net_rule_record", str(record.source_index), "net_identity")
                if (record.net_identity.status in (EvidenceStatus.OBSERVED, EvidenceStatus.DERIVED) and
                        record.net_identity.value not in identities):
                    _add(out, DiagnosticLevel.ERROR, "net_rule_net_identity_missing",
                         "Net-rule record must resolve to a unique Board Net.", "board", board.board_id)
            continue
        if record.scope is not NetRuleScope.NET_CLASS or record.net_identity is not None or not isinstance(record.sub, tuple):
            _add(out, DiagnosticLevel.ERROR, "net_rule_class_structure_invalid",
                 "Net-class rule record requires sub entries and cannot carry a Net identity.", "board", board.board_id)
            continue
        sub_indices = set()
        for entry in record.sub:
            if (not isinstance(entry, NetRuleEntry) or not isinstance(entry.source_index, int) or
                    isinstance(entry.source_index, bool) or entry.source_index < 0 or entry.source_index in sub_indices):
                _add(out, DiagnosticLevel.ERROR, "net_rule_sub_entry_invalid",
                     "Net-rule sub entries require unique non-negative source indices.", "board", board.board_id)
                continue
            sub_indices.add(entry.source_index)
            entry_id = f"{record.source_index}:{entry.source_index}"
            _fact(out, entry.name, "net_rule_sub_entry", entry_id, "name")
            _fact(out, entry.net_identity, "net_rule_sub_entry", entry_id, "net_identity")
            if (entry.net_identity.status in (EvidenceStatus.OBSERVED, EvidenceStatus.DERIVED) and
                    entry.net_identity.value not in identities):
                _add(out, DiagnosticLevel.ERROR, "net_rule_sub_net_identity_missing",
                     "Net-rule sub entry must resolve to a unique Board Net.", "board", board.board_id)
            if not isinstance(entry.fields, Mapping) or any(key not in _NET_RULE_FIELD_IDS for key in entry.fields):
                _add(out, DiagnosticLevel.ERROR, "net_rule_sub_fields_invalid",
                     "Net-rule sub fields must use documented normalized field IDs.", "board", board.board_id)
                continue
            fields_partial = fields_partial or set(entry.fields) != _NET_RULE_FIELD_IDS
            for key, value in entry.fields.items():
                _fact(out, value, "net_rule_sub_entry", entry_id, f"fields.{key}")
                fields_partial = fields_partial or value.status not in (EvidenceStatus.OBSERVED, EvidenceStatus.DERIVED)
    if (fields_partial or unrecognized) and capture.coverage.status is CoverageStatus.COMPLETE:
        _add(out, DiagnosticLevel.ERROR, "net_rule_capture_coverage_overstated",
             "Partial or unrecognized rule data cannot claim complete coverage.", "board", board.board_id)


def _iter_evidence(value: Any):
    """Yield provenance records recursively without trusting caller mappings."""
    if isinstance(value, EvidenceRef):
        yield value
    elif is_dataclass(value):
        for item in fields(value):
            yield from _iter_evidence(getattr(value, item.name))
    elif isinstance(value, Mapping):
        for item in value.values():
            yield from _iter_evidence(item)
    elif isinstance(value, (tuple, list)):
        for item in value:
            yield from _iter_evidence(item)


def _iter_facts(value: Any, path: str = "ir"):
    """Yield every nested Fact, including facts inside poses and shapes."""
    if isinstance(value, Fact):
        yield path, value
        if value.value is not None:
            yield from _iter_facts(value.value, path + ".value")
        return
    if is_dataclass(value):
        for item in fields(value):
            yield from _iter_facts(getattr(value, item.name), f"{path}.{item.name}")
    elif isinstance(value, Mapping):
        for key, item in value.items():
            yield from _iter_facts(item, f"{path}.{key}")
    elif isinstance(value, (tuple, list)):
        for index, item in enumerate(value):
            yield from _iter_facts(item, f"{path}[{index}]")


def _check_frame_point(out: list[Diagnostic], point: Point2D, frames: Mapping[str, CoordinateFrame], entity_type: str, entity_id: str) -> None:
    if point.frame_id not in frames:
        _add(out, DiagnosticLevel.ERROR, "coordinate_frame_missing", "Coordinate references an unknown frame.", entity_type, entity_id)
        return
    frame = frames[point.frame_id]
    if point.x.unit != frame.unit or point.y.unit != frame.unit:
        _add(out, DiagnosticLevel.ERROR, "coordinate_unit_mismatch", "Coordinate units do not match their frame.", entity_type, entity_id)
    if not point.x.value.is_finite() or not point.y.value.is_finite():
        _add(out, DiagnosticLevel.ERROR, "coordinate_nonfinite", "Coordinate values must be finite.", entity_type, entity_id)


def _positive_quantity_fact(out: list[Diagnostic], fact: Fact[Quantity], entity_type: str, entity_id: str, field_name: str,
                            *, allow_zero: bool = False) -> None:
    if fact.value is None:
        return
    value = fact.value.value
    if not value.is_finite() or value < 0 or (value == 0 and not allow_zero):
        _add(out, DiagnosticLevel.ERROR, "quantity_range_invalid", f"{field_name} must be finite and {'nonnegative' if allow_zero else 'positive'}.", entity_type, entity_id)


def _pad_shape_checks(out: list[Diagnostic], shape: PadShape, entity_type: str, entity_id: str,
                      coordinate_unit: LengthUnit | None = None) -> None:
    """Check known pad dimensions while requiring opaque provenance when needed."""
    for field_name in ("kind", "width", "height", "corner_radius", "hole_diameter", "opaque_payload"):
        fact = getattr(shape, field_name)
        if fact is None:
            _add(out, DiagnosticLevel.ERROR, "pad_shape_fact_missing",
                 f"shape.{field_name} must be represented by an explicit fact.", entity_type, entity_id)
        else:
            _fact(out, fact, entity_type, entity_id, f"shape.{field_name}")

    known_dimensions: list[tuple[str, Quantity]] = []
    for field_name in ("width", "height", "corner_radius", "hole_diameter"):
        fact = getattr(shape, field_name)
        if fact is not None and fact.value is not None:
            known_dimensions.append((field_name, fact.value))
            _positive_quantity_fact(out, fact, entity_type, entity_id, f"shape.{field_name}",
                                    allow_zero=field_name in {"corner_radius", "hole_diameter"})
            if coordinate_unit is not None and fact.value.unit != coordinate_unit:
                _add(out, DiagnosticLevel.ERROR, "pad_shape_unit_mismatch",
                     f"shape.{field_name} must use the pad's coordinate frame unit.", entity_type, entity_id)
    if len({quantity.unit for _, quantity in known_dimensions}) > 1:
        _add(out, DiagnosticLevel.ERROR, "pad_shape_unit_mismatch",
             "Known pad dimensions must use one consistent length unit.", entity_type, entity_id)
    for fact_name in ("hole_diameter", "corner_radius"):
        fact = getattr(shape, fact_name)
        if fact is not None and fact.value is not None and coordinate_unit is not None and fact.value.unit != coordinate_unit:
            _add(out, DiagnosticLevel.ERROR, "pad_shape_unit_mismatch",
                 f"shape.{fact_name} must use the pad's coordinate frame unit.", entity_type, entity_id)

    kind = shape.kind.value if shape.kind is not None else None
    if kind in (ShapeKind.RECTANGLE, ShapeKind.CIRCLE, ShapeKind.OVAL, ShapeKind.ELLIPSE, ShapeKind.POLYGON):
        for field_name in ("width", "height"):
            if getattr(shape, field_name) is None:
                _add(out, DiagnosticLevel.ERROR, "pad_shape_fact_missing",
                     f"Known {kind.value} pad shape requires {field_name} as an explicit fact.", entity_type, entity_id)
    if kind == ShapeKind.POLYGON or kind in (ShapeKind.UNKNOWN, ShapeKind.OPAQUE) or kind not in (
        ShapeKind.RECTANGLE, ShapeKind.CIRCLE, ShapeKind.OVAL, ShapeKind.ELLIPSE, ShapeKind.POLYGON
    ):
        if shape.opaque_payload is None:
            _add(out, DiagnosticLevel.ERROR, "pad_shape_payload_fact_missing",
                 "Polygon, unknown, opaque, or otherwise unsupported pad shapes require an explicit opaque payload fact.",
                 entity_type, entity_id)
    if kind == ShapeKind.CIRCLE and shape.width is not None and shape.height is not None \
            and shape.width.value is not None and shape.height.value is not None:
        if shape.width.value.value != shape.height.value.value or shape.width.value.unit != shape.height.value.unit:
            _add(out, DiagnosticLevel.ERROR, "pad_circle_dimensions_mismatch",
                 "Observed circle pad width and height must be equal in the same unit.", entity_type, entity_id)
    if kind == ShapeKind.RECTANGLE and shape.corner_radius is not None and shape.corner_radius.value is not None \
            and shape.width is not None and shape.height is not None \
            and shape.width.value is not None and shape.height.value is not None:
        if shape.corner_radius.value.value * 2 > min(shape.width.value.value, shape.height.value.value):
            _add(out, DiagnosticLevel.ERROR, "pad_corner_radius_exceeds_bounds",
                 "A rounded rectangle's corner radius cannot exceed half its smaller dimension.", entity_type, entity_id)


def _required_geometry_fact(out: list[Diagnostic], fact: Fact[Any] | None, field_name: str,
                            entity_id: str) -> None:
    if fact is None:
        _add(out, DiagnosticLevel.ERROR, "geometry_fact_missing",
             f"Known geometry shape requires an explicit {field_name} fact (unknown is represented by Fact.UNKNOWN).",
             "primitive", entity_id)
    else:
        _fact(out, fact, "primitive", entity_id, field_name)


def _segments_intersect(a: tuple[Decimal, Decimal], b: tuple[Decimal, Decimal],
                        c: tuple[Decimal, Decimal], d: tuple[Decimal, Decimal]) -> bool:
    def cross(p: tuple[Decimal, Decimal], q: tuple[Decimal, Decimal], r: tuple[Decimal, Decimal]) -> Decimal:
        return (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0])

    def on_segment(p: tuple[Decimal, Decimal], q: tuple[Decimal, Decimal], r: tuple[Decimal, Decimal]) -> bool:
        return (min(p[0], r[0]) <= q[0] <= max(p[0], r[0])
                and min(p[1], r[1]) <= q[1] <= max(p[1], r[1]))

    ab_c, ab_d = cross(a, b, c), cross(a, b, d)
    cd_a, cd_b = cross(c, d, a), cross(c, d, b)
    if ((ab_c > 0 and ab_d < 0) or (ab_c < 0 and ab_d > 0)) and \
            ((cd_a > 0 and cd_b < 0) or (cd_a < 0 and cd_b > 0)):
        return True
    return ((ab_c == 0 and on_segment(a, c, b)) or (ab_d == 0 and on_segment(a, d, b))
            or (cd_a == 0 and on_segment(c, a, d)) or (cd_b == 0 and on_segment(c, b, d)))


def _validate_polygon(out: list[Diagnostic], points: tuple[Point2D, ...], entity_id: str) -> None:
    """Reject degenerate or self-intersecting rings using exact Decimal predicates."""
    ring = [(point.x.value, point.y.value) for point in points]
    if len(ring) > 1 and ring[0] == ring[-1]:
        ring.pop()
    if len(ring) < 3:
        _add(out, DiagnosticLevel.ERROR, "polygon_degenerate",
             "Polygon ring must contain at least three distinct vertices after removing its closing point.",
             "primitive", entity_id)
        return
    if any(ring[index] == ring[(index + 1) % len(ring)] for index in range(len(ring))):
        _add(out, DiagnosticLevel.ERROR, "polygon_degenerate", "Polygon ring cannot contain zero-length edges.",
             "primitive", entity_id)
        return
    twice_area = sum(
        ring[index][0] * ring[(index + 1) % len(ring)][1]
        - ring[(index + 1) % len(ring)][0] * ring[index][1]
        for index in range(len(ring))
    )
    if twice_area == 0:
        _add(out, DiagnosticLevel.ERROR, "polygon_degenerate", "Polygon ring must enclose nonzero area.",
             "primitive", entity_id)
    count = len(ring)
    for first in range(count):
        a, b = ring[first], ring[(first + 1) % count]
        for second in range(first + 1, count):
            if second == first or second == (first + 1) % count or (second + 1) % count == first:
                continue
            c, d = ring[second], ring[(second + 1) % count]
            if _segments_intersect(a, b, c, d):
                _add(out, DiagnosticLevel.ERROR, "polygon_self_intersection",
                     "Polygon ring must be simple and cannot self-intersect.", "primitive", entity_id)
                return


def _validate_polygon_holes_fact(out: list[Diagnostic], fact: Fact[tuple[tuple[Point2D, ...], ...]] | None,
                                 entity_id: str) -> bool:
    """Require an evidence-backed hole inventory for known polygon geometry."""
    if fact is None:
        _add(out, DiagnosticLevel.ERROR, "polygon_holes_fact_missing",
             "Polygon geometry must explicitly state its hole inventory.", "primitive", entity_id)
        return False
    _fact(out, fact, "primitive", entity_id, "polygon_holes")
    if fact.status not in (EvidenceStatus.OBSERVED, EvidenceStatus.DERIVED) or fact.value is None:
        _add(out, DiagnosticLevel.ERROR, "polygon_holes_unknown",
             "A known polygon cannot be validated while its hole inventory is unknown or unsupported.",
             "primitive", entity_id)
        return False
    if not isinstance(fact.value, tuple):
        _add(out, DiagnosticLevel.ERROR, "polygon_holes_invalid", "Polygon holes must be a tuple of coordinate rings.",
             "primitive", entity_id)
        return False
    valid = True
    total_vertices = 0
    for ring in fact.value:
        if not isinstance(ring, tuple):
            _add(out, DiagnosticLevel.ERROR, "polygon_holes_invalid", "Each polygon hole must be a coordinate ring.",
                 "primitive", entity_id)
            valid = False
            continue
        total_vertices += len(ring)
        if len(ring) > 1024:
            _add(out, DiagnosticLevel.ERROR, "polygon_size_invalid", "Polygon hole exceeds the supported vertex limit.",
                 "primitive", entity_id)
            valid = False
        _validate_polygon(out, ring, entity_id)
    if len(fact.value) > 32 or total_vertices > 2048:
        _add(out, DiagnosticLevel.ERROR, "polygon_size_invalid", "Polygon exceeds the supported hole geometry limit.",
             "primitive", entity_id)
        valid = False
    return valid


def _identity_key(identity: NativeIdentity) -> tuple[str, str, str]:
    return identity.adapter_id, identity.document_type, identity.native_id


def validate_ir(ir: PcbProjectIRV1) -> tuple[Diagnostic, ...]:
    """Run structural semantic checks while preserving incomplete observations."""
    out: list[Diagnostic] = []
    physical_stackup_fact_ids: set[int] = set()
    if ir.schema_id != SCHEMA_ID or ir.schema_version != SCHEMA_VERSION:
        _add(out, DiagnosticLevel.ERROR, "unsupported_schema_version", "PCB-IR schema identifier or version is unsupported.")
    if ir.adapter.adapter_id != ir.project.identity.adapter_id:
        _add(out, DiagnosticLevel.ERROR, "adapter_identity_mismatch", "Project identity adapter does not match envelope adapter.", "project", ir.project.project_id)
    canonical_digest: str | None = None
    try:
        canonical_digest = payload_sha256(ir.project)
    except (TypeError, ValueError, UnicodeError, RecursionError) as exc:
        code = _canonical_error_code(exc)
        _add(out, DiagnosticLevel.ERROR, code, "Project contains a value outside the canonical JSON domain.",
             "project", ir.project.project_id)
    if not _SHA256.fullmatch(ir.payload_sha256):
        _add(out, DiagnosticLevel.ERROR, "invalid_payload_hash", "Payload SHA-256 must be 64 lowercase hexadecimal characters.", "project", ir.project.project_id)
    elif canonical_digest is not None and canonical_digest != ir.payload_sha256:
        _add(out, DiagnosticLevel.ERROR, "payload_hash_mismatch", "Project payload does not match the declared canonical digest.", "project", ir.project.project_id)

    project = ir.project
    if not ir.adapter.adapter_id or not ir.adapter.editor_version:
        _add(out, DiagnosticLevel.ERROR, "adapter_version_incomplete", "Adapter ID and editor version are required.")
    if not project.project_id or not project.identity.native_id:
        _add(out, DiagnosticLevel.ERROR, "project_identity_missing", "Project and native identity IDs must be nonempty.", "project", project.project_id)
    _fact(out, project.title, "project", project.project_id, "title")
    _require_coverage(out, project.coverage, ("boards", "schematics", "symbols", "devices", "footprints"), f"project[{project.project_id}]")
    for path, row in project.coverage.items():
        _coverage(out, row, f"project.{path}")
    for key, collection in (("boards", project.boards), ("schematics", project.schematics), ("symbols", project.symbols),
                            ("devices", project.devices), ("footprints", project.footprints)):
        _collection_coverage(out, project.coverage, key, len(collection), f"project[{project.project_id}]")

    if project.board_relations is not None:
        relation_coverage = project.coverage.get("board_relations")
        if relation_coverage is None:
            _add(out, DiagnosticLevel.ERROR, "coverage_entry_missing",
                 f"project[{project.project_id}].board_relations must state whether the relationship inventory is complete or incomplete.",
                 "coverage", f"project[{project.project_id}].board_relations")
        elif relation_coverage.observed != len(project.board_relations):
            _add(out, DiagnosticLevel.ERROR, "coverage_observed_count_mismatch",
                 f"project[{project.project_id}].board_relations observed count must match retained relationship rows.",
                 "coverage", f"project[{project.project_id}].board_relations")
        focused_relations = 0
        for relation in project.board_relations:
            relation_id = next((fact.value.native_id for fact in
                                (relation.pcb_document, relation.schematic_document, relation.parent_project)
                                if fact.value is not None), project.project_id)
            if not relation.evidence_refs:
                _add(out, DiagnosticLevel.ERROR, "board_relation_evidence_missing",
                     "Every Board relationship row requires source evidence.", "board_relation", relation_id)
            for field_name in ("name", "parent_project", "schematic_document", "schematic_page_uuids", "schematic_page_count",
                               "pcb_document", "current_focus"):
                _fact(out, getattr(relation, field_name), "board_relation", relation_id, field_name)
            for field_name, expected_type in (("parent_project", project.identity.document_type),
                                              ("schematic_document", "schematic"),
                                              ("pcb_document", "pcb")):
                identity_fact = getattr(relation, field_name)
                identity = identity_fact.value
                if identity is None:
                    continue
                if not identity.adapter_id or not identity.native_id or identity.adapter_id != project.identity.adapter_id:
                    _add(out, DiagnosticLevel.ERROR, "board_relation_identity_invalid",
                         f"{field_name} must use the current adapter and a nonempty native ID.",
                         "board_relation", relation_id)
                if identity.document_type != expected_type:
                    _add(out, DiagnosticLevel.ERROR, "board_relation_identity_type_mismatch",
                         f"{field_name} must use the {expected_type} document namespace.",
                         "board_relation", relation_id)
            parent_project = relation.parent_project.value
            if relation.parent_project.status != EvidenceStatus.OBSERVED or parent_project is None or \
                    parent_project.adapter_id != project.identity.adapter_id or \
                    parent_project.native_id != project.identity.native_id:
                _add(out, DiagnosticLevel.ERROR, "board_relation_project_mismatch",
                     "Only Board relations with observed ownership by the current project may be retained.",
                     "board_relation", relation_id)
            if relation.schematic_page_count.value is not None and relation.schematic_page_count.value < 0:
                _add(out, DiagnosticLevel.ERROR, "board_relation_page_count_negative",
                     "Schematic page count cannot be negative.", "board_relation", relation_id)
            page_uuids = relation.schematic_page_uuids.value
            if page_uuids is not None:
                if any(not uuid for uuid in page_uuids):
                    _add(out, DiagnosticLevel.ERROR, "board_relation_page_uuid_empty",
                         "Observed schematic page UUIDs must be nonempty.", "board_relation", relation_id)
                if len(page_uuids) != len(set(page_uuids)):
                    _add(out, DiagnosticLevel.ERROR, "board_relation_page_uuid_duplicate",
                         "Observed schematic page UUIDs must be unique.", "board_relation", relation_id)
            if relation.current_focus.value is True:
                focused_relations += 1
        if focused_relations > 1:
            _add(out, DiagnosticLevel.ERROR, "multiple_current_board_relations",
                 "At most one Board relation may match the current document focus.",
                 "project", project.project_id)

    schematic_ids = {row.document_id for row in project.schematics}
    if len(schematic_ids) != len(project.schematics):
        _add(out, DiagnosticLevel.ERROR, "duplicate_schematic_document_id", "Schematic document IDs must be unique.", "project", project.project_id)
    all_native_ids: list[tuple[str, str, str]] = [_identity_key(project.identity)]
    for identity in (project.identity, *(row.identity for row in project.schematics), *(row.identity for row in project.symbols),
                     *(row.identity for row in project.devices), *(row.identity for row in project.footprints)):
        if not identity.adapter_id or not identity.document_type or not identity.native_id:
            _add(out, DiagnosticLevel.ERROR, "native_identity_incomplete", "Every native identity needs adapter, document type and native ID.", "project", project.project_id)
    for collection_name, collection in (("symbols", project.symbols), ("devices", project.devices), ("footprints", project.footprints)):
        ids = [row.symbol_id if collection_name == "symbols" else row.device_id if collection_name == "devices" else row.footprint_id for row in collection]
        if len(ids) != len(set(ids)):
            _add(out, DiagnosticLevel.ERROR, f"duplicate_{collection_name[:-1]}_id", f"{collection_name.title()} IDs must be unique.", "project", project.project_id)
        for index, row in enumerate(collection):
            all_native_ids.append(_identity_key(row.identity))
            entity_id = ids[index]
            _require_coverage(out, row.coverage, ("pins",) if collection_name == "symbols" else ("pads",) if collection_name == "footprints" else ("footprints",), f"{collection_name[:-1]}[{entity_id}]")
            for path, coverage in row.coverage.items():
                _coverage(out, coverage, f"{collection_name[:-1]}[{entity_id}].{path}")
            if collection_name == "symbols":
                _collection_coverage(out, row.coverage, "pins", len(row.pins), f"symbol[{entity_id}]")
                pin_ids = [pin.pin_id for pin in row.pins]
                if len(pin_ids) != len(set(pin_ids)):
                    _add(out, DiagnosticLevel.ERROR, "duplicate_symbol_pin_id", "Symbol pin IDs must be unique within a symbol definition.", "symbol", entity_id)
                _fact(out, row.attributes, "symbol", row.symbol_id, "attributes")
                for pin in row.pins:
                    for field_name in ("logical_number", "name", "net_id", "explicit_no_connect"):
                        _fact(out, getattr(pin, field_name), "symbol_pin", pin.pin_id, field_name)
                    if pin.differential_pair_class is not None:
                        _fact(out, pin.differential_pair_class, "symbol_pin", pin.pin_id,
                              "differential_pair_class")
            elif collection_name == "devices":
                footprint_count = len(row.footprints.value) if row.footprints.value is not None else None
                _collection_coverage(out, row.coverage, "footprints", footprint_count, f"device[{entity_id}]",
                                     unavailable=row.footprints.value is None)
                for field_name in ("symbol", "footprints", "attributes"):
                    _fact(out, getattr(row, field_name), "device", row.device_id, field_name)
            else:
                _collection_coverage(out, row.coverage, "pads", len(row.pads), f"footprint[{entity_id}]")
                _fact(out, row.attributes, "footprint", row.footprint_id, "attributes")
                _fact(out, row.local_frame_id, "footprint", row.footprint_id, "local_frame_id")
                pad_ids = [pad.pad_id for pad in row.pads]
                if len(pad_ids) != len(set(pad_ids)):
                    _add(out, DiagnosticLevel.ERROR, "duplicate_footprint_pad_instance_id", "Footprint pad instance IDs must be unique; displayed pad numbers may repeat.", "footprint", row.footprint_id)
                for pad in row.pads:
                    for field_name in ("pad_number", "local_position", "local_angle_degrees", "mirrored_x", "net_id", "layer_ids", "plated"):
                        _fact(out, getattr(pad, field_name), "footprint_pad", pad.pad_id, field_name)
                    for field_name in ("native_pad_type", "raw_hole_offset_x", "raw_hole_offset_y", "raw_hole_rotation", "native_pose_json"):
                        if getattr(pad, field_name) is not None:
                            _fact(out, getattr(pad, field_name), "footprint_pad", pad.pad_id, field_name)
                    for field_name in ("raw_hole_offset_x", "raw_hole_offset_y", "raw_hole_rotation"):
                        fact = getattr(pad, field_name)
                        if fact is not None and fact.value is not None and not fact.value.is_finite():
                            _add(out, DiagnosticLevel.ERROR, "pad_native_value_nonfinite",
                                 f"{field_name} must be finite when observed.", "footprint_pad", pad.pad_id)
                    if pad.local_position.value is not None and row.local_frame_id.value is not None and pad.local_position.value.frame_id != row.local_frame_id.value:
                        _add(out, DiagnosticLevel.ERROR, "footprint_pad_frame_mismatch", "Footprint pad local point must use its footprint definition frame.", "footprint_pad", pad.pad_id)
                    coordinate_unit = pad.local_position.value.x.unit if pad.local_position.value is not None else None
                    _pad_shape_checks(out, pad.shape, "footprint_pad", pad.pad_id, coordinate_unit)
    known_symbol_ids = {_identity_key(row.identity) for row in project.symbols}
    known_device_ids = {_identity_key(row.identity) for row in project.devices}
    known_footprint_ids = {_identity_key(row.identity) for row in project.footprints}
    for device in project.devices:
        if device.symbol.value is not None and _identity_key(device.symbol.value) not in known_symbol_ids:
            _add(out, DiagnosticLevel.ERROR, "device_symbol_reference_missing", "Device references an unknown symbol definition.", "device", device.device_id)
        if device.footprints.value is not None:
            for footprint in device.footprints.value:
                if _identity_key(footprint) not in known_footprint_ids:
                    _add(out, DiagnosticLevel.ERROR, "device_footprint_reference_missing", "Device references an unknown footprint definition.", "device", device.device_id)
    for schematic in project.schematics:
        for page in schematic.pages:
            for component in page.components:
                if component.symbol_identity.value is not None and _identity_key(component.symbol_identity.value) not in known_symbol_ids:
                    _add(out, DiagnosticLevel.ERROR, "schematic_symbol_reference_missing", "Schematic component references an unknown symbol definition.", "schematic_component", component.component_id)
                if component.device_identity.value is not None and _identity_key(component.device_identity.value) not in known_device_ids:
                    _add(out, DiagnosticLevel.ERROR, "schematic_device_reference_missing", "Schematic component references an unknown device definition.", "schematic_component", component.component_id)
    for schematic in project.schematics:
        all_native_ids.append(_identity_key(schematic.identity))
        _require_coverage(out, schematic.coverage, ("pages",), f"schematic[{schematic.document_id}]")
        for path, row in schematic.coverage.items():
            _coverage(out, row, f"schematic[{schematic.document_id}].{path}")
        _collection_coverage(out, schematic.coverage, "pages", len(schematic.pages), f"schematic[{schematic.document_id}]")
        page_ids = [page.page_id for page in schematic.pages]
        if len(page_ids) != len(set(page_ids)):
            _add(out, DiagnosticLevel.ERROR, "duplicate_schematic_page_id", "Schematic page IDs must be unique within a document.", "schematic", schematic.document_id)
        document_component_ids: set[str] = set()
        for page in schematic.pages:
            all_native_ids.append(_identity_key(page.identity))
            _fact(out, page.frame_id, "schematic_page", page.page_id, "frame_id")
            _require_coverage(out, page.coverage, ("components",), f"schematic_page[{page.page_id}]")
            for path, row in page.coverage.items():
                _coverage(out, row, f"schematic_page[{page.page_id}].{path}")
            _collection_coverage(out, page.coverage, "components", len(page.components), f"schematic_page[{page.page_id}]")
            component_ids = [component.component_id for component in page.components]
            if len(component_ids) != len(set(component_ids)):
                _add(out, DiagnosticLevel.ERROR, "duplicate_schematic_component_id", "Schematic component IDs must be unique within a page.", "schematic_page", page.page_id)
            for component in page.components:
                if component.component_id in document_component_ids:
                    _add(out, DiagnosticLevel.ERROR, "duplicate_schematic_component_id",
                         "Schematic component IDs must be unique across pages within one document.",
                         "schematic", schematic.document_id)
                document_component_ids.add(component.component_id)
                all_native_ids.append(_identity_key(component.identity))
                for field_name in ("reference", "symbol_identity", "device_identity", "pose"):
                    _fact(out, getattr(component, field_name), "schematic_component", component.component_id, field_name)
                if component.native_attributes is not None:
                    for field_name in ("name", "manufacturer", "manufacturer_id", "model", "supplier", "supplier_id",
                                       "other_properties_json", "component_type", "add_into_bom"):
                        fact = getattr(component.native_attributes, field_name)
                        if fact is None:
                            continue
                        _fact(out, fact, "schematic_component", component.component_id,
                              f"native_attributes.{field_name}")
                    raw_properties = component.native_attributes.other_properties_json
                    if raw_properties.value is not None:
                        try:
                            decoded_properties = json.loads(raw_properties.value)
                        except (TypeError, json.JSONDecodeError):
                            decoded_properties = None
                        if not isinstance(decoded_properties, dict):
                            _add(out, DiagnosticLevel.ERROR, "schematic_component_other_properties_json_invalid",
                                 "Observed schematic component other properties must be a JSON object string.",
                                 "schematic_component", component.component_id)
                _require_coverage(out, component.coverage, ("pins",), f"schematic_component[{component.component_id}]")
                for path, row in component.coverage.items():
                    _coverage(out, row, f"schematic_component[{component.component_id}].{path}")
                _collection_coverage(out, component.coverage, "pins", len(component.pins), f"schematic_component[{component.component_id}]")
                pin_ids = [pin.pin_id for pin in component.pins]
                if len(pin_ids) != len(set(pin_ids)):
                    _add(out, DiagnosticLevel.ERROR, "duplicate_pin_id", "Logical pin IDs must be unique within a component.", "schematic_component", component.component_id)
                for pin in component.pins:
                    for field_name in ("logical_number", "name", "net_id", "explicit_no_connect"):
                        _fact(out, getattr(pin, field_name), "pin", pin.pin_id, field_name)
                    if pin.differential_pair_class is not None:
                        _fact(out, pin.differential_pair_class, "pin", pin.pin_id,
                              "differential_pair_class")
                    if pin.explicit_no_connect.value is True and pin.net_id.value is not None and pin.net_id.value.net_id is not None:
                        _add(out, DiagnosticLevel.ERROR, "no_connect_net_conflict", "An explicitly NC pin cannot declare a connected net.", "pin", pin.pin_id)
    if len(all_native_ids) != len(set(all_native_ids)):
        _add(out, DiagnosticLevel.ERROR, "duplicate_native_identity", "Native identity is duplicated within its adapter/document namespace.", "project", project.project_id)

    board_ids = [board.board_id for board in project.boards]
    if len(board_ids) != len(set(board_ids)):
        _add(out, DiagnosticLevel.ERROR, "duplicate_board_id", "Board IDs must be unique.", "project", project.project_id)
    for board in project.boards:
        unassigned_pads = board.unassigned_pads or ()
        all_native_ids.append(_identity_key(board.identity))
        _fact(out, board.pcb_document, "board", board.board_id, "pcb_document")
        if board.pcb_document.status in (EvidenceStatus.OBSERVED, EvidenceStatus.DERIVED):
            target = board.pcb_document.value
            if target is None:
                _fact(out, board.pcb_document, "board", board.board_id, "pcb_document")
            else:
                all_native_ids.append(_identity_key(target))
        for schematic_id in board.schematic_document_ids:
            if schematic_id not in schematic_ids:
                _add(out, DiagnosticLevel.ERROR, "schematic_document_reference_missing", "Board references an unknown schematic document.", "board", board.board_id)
        required_board_coverage = (
            "frames", "components", "nets", "layers", "stackup", "primitives",
            "bindings", "no_connects", "constraints", "pads",
        ) + (("physical_stackup",) if board.physical_stackup is not None else ()) + (
            ("net_rules",) if board.net_rule_capture is not None else ())
        _require_coverage(out, board.coverage, required_board_coverage, f"board[{board.board_id}]")
        for path, row in board.coverage.items():
            _coverage(out, row, f"board[{board.board_id}].{path}")
        if board.net_rule_capture is not None and board.net_rule_capture.value is None:
            _collection_coverage(out, board.coverage, "net_rules", 0, f"board[{board.board_id}]")
        for key, collection in (("frames", board.frames), ("components", board.components), ("nets", board.nets),
                                ("layers", board.layers), ("stackup", board.stackup), ("primitives", board.primitives),
                                ("bindings", board.bindings), ("no_connects", board.no_connects),
                                ("constraints", board.constraints)):
            _collection_coverage(out, board.coverage, key, len(collection), f"board[{board.board_id}]")
        _collection_coverage(
            out, board.coverage, "pads",
            sum(len(component.pads) for component in board.components) + len(unassigned_pads),
            f"board[{board.board_id}]",
        )
        if board.differential_pairs is not None:
            _require_coverage(out, board.coverage, ("differential_pairs",), f"board[{board.board_id}]")
            _collection_coverage(out, board.coverage, "differential_pairs",
                                 len(board.differential_pairs), f"board[{board.board_id}]")
            pair_names = set()
            pair_nets = set()
            known_net_ids = {net.net_id for net in board.nets}
            for pair in board.differential_pairs:
                _fact(out, pair.name, "differential_pair", pair.pair_id, "name")
                _fact(out, pair.positive_net_id, "differential_pair", pair.pair_id, "positive_net_id")
                _fact(out, pair.negative_net_id, "differential_pair", pair.pair_id, "negative_net_id")
                if pair.name.status in (EvidenceStatus.OBSERVED, EvidenceStatus.DERIVED) and isinstance(pair.name.value, str):
                    if pair.name.value in pair_names:
                        _add(out, DiagnosticLevel.ERROR, "differential_pair_name_duplicate", "Differential-pair names must be unique.", "differential_pair", pair.pair_id)
                    pair_names.add(pair.name.value)
                positive = pair.positive_net_id.value if pair.positive_net_id.status in (EvidenceStatus.OBSERVED, EvidenceStatus.DERIVED) else None
                negative = pair.negative_net_id.value if pair.negative_net_id.status in (EvidenceStatus.OBSERVED, EvidenceStatus.DERIVED) else None
                positive_id = positive.net_id if isinstance(positive, NetReference) else None
                negative_id = negative.net_id if isinstance(negative, NetReference) else None
                if positive_id is None or negative_id is None or positive_id == negative_id or positive_id not in known_net_ids or negative_id not in known_net_ids:
                    _add(out, DiagnosticLevel.ERROR, "differential_pair_net_reference_invalid", "Differential pairs must reference two distinct known board nets.", "differential_pair", pair.pair_id)
                pair_key = tuple(sorted((positive_id or "", negative_id or "")))
                if pair_key in pair_nets:
                    _add(out, DiagnosticLevel.ERROR, "differential_pair_net_duplicate", "Differential-pair net combinations must be unique.", "differential_pair", pair.pair_id)
                pair_nets.add(pair_key)

        physical_stackup = board.physical_stackup
        if physical_stackup is not None:
            for fact_path, fact in _iter_facts(physical_stackup, "physical_stackup"):
                _fact(out, fact, "physical_stackup", board.board_id, fact_path)
                physical_stackup_fact_ids.add(id(fact))

            has_rows = (physical_stackup.status in (EvidenceStatus.OBSERVED, EvidenceStatus.DERIVED,
                                                    EvidenceStatus.CANDIDATE) and
                        physical_stackup.value is not None)
            physical_layers = physical_stackup.value.layers if has_rows else ()
            _collection_coverage(
                out, board.coverage, "physical_stackup",
                len(physical_layers) if has_rows else None,
                f"board[{board.board_id}]", unavailable=not has_rows,
            )
            if has_rows:
                _positive_quantity_fact(out, physical_stackup.value.total_thickness,
                                        "physical_stackup", board.board_id, "total_thickness")
                for layer_index, layer in enumerate(physical_layers):
                    _positive_quantity_fact(out, layer.thickness, "physical_stackup_layer", board.board_id,
                                            f"layers[{layer_index}].thickness")
                    match_status = layer.editor_layer_match_status
                    candidate = layer.editor_layer_id_candidate
                    if match_status is None and candidate is None:
                        continue
                    if match_status is None or candidate is None:
                        _add(out, DiagnosticLevel.ERROR, "physical_stackup_layer_crosswalk_incomplete",
                             "A physical stackup layer crosswalk requires both a status and a candidate/unknown fact.",
                             "physical_stackup_layer", f"{board.board_id}:{layer_index}")
                    elif match_status == LayerIdCrosswalkStatus.CANDIDATE:
                        if candidate.status != EvidenceStatus.CANDIDATE:
                            _add(out, DiagnosticLevel.ERROR, "physical_stackup_layer_candidate_fact_invalid",
                                 "Only a candidate correspondence may carry an editor-layer ID candidate.",
                                 "physical_stackup_layer", f"{board.board_id}:{layer_index}")
                        if "layer_id_namespace_unconfirmed" not in candidate.limitation_codes:
                            _add(out, DiagnosticLevel.ERROR, "physical_stackup_layer_candidate_limit_missing",
                                 "An editor-layer ID candidate must state that the ID namespace is unconfirmed.",
                                 "physical_stackup_layer", f"{board.board_id}:{layer_index}")
                        if len(candidate.evidence_refs) < 2:
                            _add(out, DiagnosticLevel.ERROR, "physical_stackup_layer_candidate_evidence_insufficient",
                                 "An editor-layer ID candidate requires evidence for both raw IDs.",
                                 "physical_stackup_layer", f"{board.board_id}:{layer_index}")
                    elif candidate.status != EvidenceStatus.UNKNOWN:
                        _add(out, DiagnosticLevel.ERROR, "physical_stackup_layer_non_candidate_fact_invalid",
                             "Missing, ambiguous and unknown correspondences cannot carry an editor-layer ID value.",
                             "physical_stackup_layer", f"{board.board_id}:{layer_index}")

                array_indices = [layer.array_index for layer in physical_layers]
                valid_indices = [index for index in array_indices if type(index) is int and index >= 0]
                if len(valid_indices) != len(array_indices):
                    _add(out, DiagnosticLevel.WARNING, "physical_stackup_array_index_invalid",
                         "Physical stackup array indices should be nonnegative integers.",
                         "physical_stackup", board.board_id)
                if (len(valid_indices) != len(array_indices) or
                        len(valid_indices) != len(set(valid_indices)) or
                        valid_indices != list(range(len(array_indices)))):
                    _add(out, DiagnosticLevel.WARNING, "physical_stackup_array_index_inconsistent",
                         "Physical stackup rows should retain unique zero-based indices in API array order.",
                         "physical_stackup", board.board_id)

                native_ids: list[str] = []
                native_id_incomplete = False
                z_indices: list[int] = []
                z_index_incomplete = False
                for layer in physical_layers:
                    native_id = layer.native_layer_id
                    if (native_id.status in (EvidenceStatus.OBSERVED, EvidenceStatus.DERIVED,
                                             EvidenceStatus.CANDIDATE) and
                            isinstance(native_id.value, str) and native_id.value):
                        native_ids.append(native_id.value)
                    else:
                        native_id_incomplete = True
                    z_index = layer.z_index
                    if (z_index.status in (EvidenceStatus.OBSERVED, EvidenceStatus.DERIVED,
                                           EvidenceStatus.CANDIDATE) and
                            type(z_index.value) is int):
                        z_indices.append(z_index.value)
                    else:
                        z_index_incomplete = True
                if native_id_incomplete or len(native_ids) != len(set(native_ids)):
                    _add(out, DiagnosticLevel.WARNING, "physical_stackup_native_layer_id_incomplete",
                         "Physical stackup native layer IDs are missing, empty or repeated; rows are preserved without linking them to board layers.",
                         "physical_stackup", board.board_id)
                if (z_index_incomplete or len(z_indices) != len(set(z_indices)) or
                        any(current < previous for previous, current in zip(z_indices, z_indices[1:]))):
                    _add(out, DiagnosticLevel.WARNING, "physical_stackup_z_order_inconsistent",
                         "Physical stackup zIndex values are missing, repeated or do not follow API layer order; source row order is preserved.",
                         "physical_stackup", board.board_id)

        frame_ids = [frame.frame_id for frame in board.frames]
        if len(frame_ids) != len(set(frame_ids)):
            _add(out, DiagnosticLevel.ERROR, "duplicate_coordinate_frame_id", "Coordinate frame IDs must be unique within a board.", "board", board.board_id)
        frames = {frame.frame_id: frame for frame in board.frames}
        for frame in board.frames:
            if frame.to_parent is not None:
                _fact(out, frame.to_parent, "coordinate_frame", frame.frame_id, "to_parent")
            _fact(out, frame.handedness, "coordinate_frame", frame.frame_id, "handedness")
            if frame.parent_id is None:
                if frame.to_parent is not None:
                    _add(out, DiagnosticLevel.ERROR, "root_frame_has_parent_transform", "A root frame cannot define a transform to a parent.", "coordinate_frame", frame.frame_id)
            elif frame.parent_id not in frames:
                _add(out, DiagnosticLevel.ERROR, "frame_parent_missing", "Coordinate frame parent does not exist in this board.", "coordinate_frame", frame.frame_id)
            elif frame.to_parent is None:
                _add(out, DiagnosticLevel.WARNING, "frame_transform_missing", "Frame hierarchy is known but its coordinate transform is unavailable.", "coordinate_frame", frame.frame_id)
            elif frame.to_parent.status == EvidenceStatus.UNKNOWN:
                _add(out, DiagnosticLevel.WARNING, "frame_transform_missing", "Frame transform is explicitly unknown.", "coordinate_frame", frame.frame_id)
            elif frame.to_parent.value is None and frame.to_parent.status in (EvidenceStatus.OBSERVED, EvidenceStatus.DERIVED, EvidenceStatus.CANDIDATE):
                _add(out, DiagnosticLevel.ERROR, "fact_value_missing", "A value-bearing transform fact has no transform.", "coordinate_frame", frame.frame_id)
            elif frame.to_parent.value is not None:
                transform = frame.to_parent.value
                if len(transform.matrix) != 4:
                    _add(out, DiagnosticLevel.ERROR, "frame_transform_matrix_invalid", "Affine transform must have four linear coefficients.", "coordinate_frame", frame.frame_id)
                determinant = transform.matrix[0] * transform.matrix[3] - transform.matrix[1] * transform.matrix[2]
                if determinant == 0:
                    _add(out, DiagnosticLevel.ERROR, "frame_transform_singular", "Affine frame transform must be invertible.", "coordinate_frame", frame.frame_id)
                if transform.offset_x.unit != frames[frame.parent_id].unit or transform.offset_y.unit != frames[frame.parent_id].unit:
                    _add(out, DiagnosticLevel.ERROR, "frame_transform_unit_mismatch", "Transform offsets must use the parent frame unit.", "coordinate_frame", frame.frame_id)
                if any(not value.is_finite() for value in transform.matrix):
                    _add(out, DiagnosticLevel.ERROR, "frame_transform_nonfinite", "Transform coefficients must be finite.", "coordinate_frame", frame.frame_id)
                if not transform.offset_x.value.is_finite() or not transform.offset_y.value.is_finite():
                    _add(out, DiagnosticLevel.ERROR, "frame_transform_nonfinite", "Transform offsets must be finite.", "coordinate_frame", frame.frame_id)
        for frame in board.frames:
            seen: set[str] = set()
            current: CoordinateFrame | None = frame
            while current is not None and current.parent_id is not None:
                if current.frame_id in seen:
                    _add(out, DiagnosticLevel.ERROR, "coordinate_frame_cycle", "Coordinate frame hierarchy contains a cycle.", "coordinate_frame", frame.frame_id)
                    break
                seen.add(current.frame_id)
                current = frames.get(current.parent_id)
        roots = [frame for frame in board.frames if frame.parent_id is None]
        frame_coverage = board.coverage.get("frames")
        if frame_coverage is not None and frame_coverage.status == CoverageStatus.COMPLETE and board.frames:
            if len(roots) != 1 or roots[0].kind != FrameKind.BOARD:
                _add(out, DiagnosticLevel.ERROR, "coordinate_frame_roots_invalid", "A complete board frame tree must have exactly one board root.", "board", board.board_id)
        elif frame_coverage is not None and frame_coverage.status == CoverageStatus.COMPLETE and not board.frames:
            _add(out, DiagnosticLevel.ERROR, "board_frame_missing", "Complete frame coverage requires a board coordinate root.", "board", board.board_id)

        layer_ids = [layer.layer_id for layer in board.layers]
        if len(layer_ids) != len(set(layer_ids)):
            _add(out, DiagnosticLevel.ERROR, "duplicate_layer_id", "Board layer IDs must be unique.", "board", board.board_id)
        layers = set(layer_ids)
        for layer in board.layers:
            _fact(out, layer.name, "layer", layer.layer_id, "name")
            _fact(out, layer.kind, "layer", layer.layer_id, "kind")
            _fact(out, layer.copper, "layer", layer.layer_id, "copper")
            _fact(out, layer.enabled, "layer", layer.layer_id, "enabled")
            _fact(out, layer.frame_id, "layer", layer.layer_id, "frame_id")
            if layer.frame_id.value is not None and layer.frame_id.value not in frames:
                _add(out, DiagnosticLevel.ERROR, "layer_frame_missing", "Layer references an unknown coordinate frame.", "layer", layer.layer_id)
        stackup_ids = [entry.layer_id for entry in board.stackup]
        if len(stackup_ids) != len(set(stackup_ids)):
            _add(out, DiagnosticLevel.ERROR, "duplicate_stackup_layer", "Each physical stackup layer may occur only once.", "board", board.board_id)
        for entry in board.stackup:
            if entry.layer_id not in layers:
                _add(out, DiagnosticLevel.ERROR, "stackup_layer_missing", "Stackup references an unknown board layer.", "stackup", entry.layer_id)
            if entry.order < 0:
                _add(out, DiagnosticLevel.ERROR, "stackup_order_invalid", "Stackup order must be nonnegative.", "stackup", entry.layer_id)
            for field_name in ("material", "thickness", "copper_weight_oz"):
                _fact(out, getattr(entry, field_name), "stackup", entry.layer_id, field_name)
            _positive_quantity_fact(out, entry.thickness, "stackup", entry.layer_id, "thickness")
            if entry.copper_weight_oz.value is not None and (not entry.copper_weight_oz.value.is_finite() or entry.copper_weight_oz.value < 0):
                _add(out, DiagnosticLevel.ERROR, "copper_weight_invalid", "Copper weight must be finite and nonnegative.", "stackup", entry.layer_id)

        def validate_physical_pad(pad: PhysicalPad) -> None:
            for field_name in ("pad_number", "local_position", "local_angle_degrees", "mirrored_x", "net_id", "layer_ids",
                               "plated"):
                _fact(out, getattr(pad, field_name), "physical_pad", pad.pad_id, field_name)
            for field_name in ("native_pad_type", "raw_hole_offset_x", "raw_hole_offset_y", "raw_hole_rotation", "native_pose_json", "locked"):
                if getattr(pad, field_name) is not None:
                    _fact(out, getattr(pad, field_name), "physical_pad", pad.pad_id, field_name)
            for field_name in ("raw_hole_offset_x", "raw_hole_offset_y", "raw_hole_rotation"):
                fact = getattr(pad, field_name)
                if fact is not None and fact.value is not None and not fact.value.is_finite():
                    _add(out, DiagnosticLevel.ERROR, "pad_native_value_nonfinite",
                         f"{field_name} must be finite when observed.", "physical_pad", pad.pad_id)
            if pad.local_position.value is not None:
                if pad.local_position.value.frame_id in frames and frames[pad.local_position.value.frame_id].kind != FrameKind.FOOTPRINT_LOCAL:
                    _add(out, DiagnosticLevel.ERROR, "pad_local_frame_invalid", "Footprint pad position must be expressed in a footprint-local frame.", "physical_pad", pad.pad_id)
                _check_frame_point(out, pad.local_position.value, frames, "physical_pad", pad.pad_id)
            coordinate_unit = pad.local_position.value.x.unit if pad.local_position.value is not None else None
            _pad_shape_checks(out, pad.shape, "physical_pad", pad.pad_id, coordinate_unit)
            if pad.local_angle_degrees.value is not None and not pad.local_angle_degrees.value.is_finite():
                _add(out, DiagnosticLevel.ERROR, "pad_angle_nonfinite", "Pad rotation must be finite.", "physical_pad", pad.pad_id)
            if pad.shape.kind is not None and pad.shape.kind.value in (ShapeKind.UNKNOWN, ShapeKind.OPAQUE):
                if pad.shape.opaque_payload is not None and pad.shape.opaque_payload.status == EvidenceStatus.OBSERVED and pad.shape.opaque_payload.value is None:
                    _add(out, DiagnosticLevel.ERROR, "pad_shape_payload_missing", "Opaque pad shape must retain its observed native payload.", "physical_pad", pad.pad_id)
            if pad.layer_ids.value is not None:
                for layer_id in pad.layer_ids.value:
                    if layer_id not in layers:
                        _add(out, DiagnosticLevel.ERROR, "pad_layer_missing", "Physical pad references an unknown board layer.", "physical_pad", pad.pad_id)

        component_ids = [component.component_id for component in board.components]
        if len(component_ids) != len(set(component_ids)):
            _add(out, DiagnosticLevel.ERROR, "duplicate_board_component_id", "Board component IDs must be unique.", "board", board.board_id)
        components = {component.component_id: component for component in board.components}
        for component in board.components:
            all_native_ids.append(_identity_key(component.identity))
            _require_coverage(out, component.coverage, ("pins", "pads"), f"component[{component.component_id}]")
            for path, row in component.coverage.items():
                _coverage(out, row, f"component[{component.component_id}].{path}")
            for key, collection in (("pins", component.pins), ("pads", component.pads)):
                _collection_coverage(out, component.coverage, key, len(collection), f"component[{component.component_id}]")
            for field_name in ("reference", "schematic_component_id", "symbol_identity", "device_identity", "footprint_identity", "pose", "locked", "fixed"):
                _fact(out, getattr(component, field_name), "component", component.component_id, field_name)
            if component.native_pose_json is not None:
                _fact(out, component.native_pose_json, "component", component.component_id, "native_pose_json")
            if component.native_attributes is not None:
                for field_name in ("name", "manufacturer", "manufacturer_id", "model", "supplier", "supplier_id",
                                   "other_properties_json", "component_type", "add_into_bom"):
                    fact = getattr(component.native_attributes, field_name)
                    if fact is None:
                        continue
                    _fact(out, fact, "component", component.component_id, f"native_attributes.{field_name}")
                raw_properties = component.native_attributes.other_properties_json
                if raw_properties.value is not None:
                    try:
                        decoded_properties = json.loads(raw_properties.value)
                    except (TypeError, json.JSONDecodeError):
                        decoded_properties = None
                    if not isinstance(decoded_properties, dict):
                        _add(out, DiagnosticLevel.ERROR, "component_other_properties_json_invalid",
                             "Observed native other properties must be a JSON object string.",
                             "component", component.component_id)
            if component.symbol_identity.value is not None and _identity_key(component.symbol_identity.value) not in known_symbol_ids:
                _add(out, DiagnosticLevel.ERROR, "board_symbol_reference_missing", "Board component references an unknown symbol definition.", "component", component.component_id)
            if component.device_identity.value is not None and _identity_key(component.device_identity.value) not in known_device_ids:
                _add(out, DiagnosticLevel.ERROR, "board_device_reference_missing", "Board component references an unknown device definition.", "component", component.component_id)
            if component.footprint_identity.value is not None and _identity_key(component.footprint_identity.value) not in known_footprint_ids:
                _add(out, DiagnosticLevel.ERROR, "board_footprint_reference_missing", "Board component references an unknown footprint definition.", "component", component.component_id)
            if component.pose.value is not None:
                if component.pose.value.position.frame_id in frames and frames[component.pose.value.position.frame_id].kind != FrameKind.BOARD:
                    _add(out, DiagnosticLevel.ERROR, "component_pose_frame_invalid", "Component pose must be expressed in a board frame.", "component", component.component_id)
                _check_frame_point(out, component.pose.value.position, frames, "component", component.component_id)
            pin_ids = [pin.pin_id for pin in component.pins]
            if len(pin_ids) != len(set(pin_ids)):
                _add(out, DiagnosticLevel.ERROR, "duplicate_pin_id", "Logical pin IDs must be unique within a component.", "component", component.component_id)
            pad_ids = [pad.pad_id for pad in component.pads]
            if len(pad_ids) != len(set(pad_ids)):
                _add(out, DiagnosticLevel.ERROR, "duplicate_physical_pad_id", "Physical pad instance IDs must be unique; pad numbers may repeat.", "component", component.component_id)
            for pin in component.pins:
                for field_name in ("logical_number", "name", "net_id", "explicit_no_connect"):
                    _fact(out, getattr(pin, field_name), "pin", pin.pin_id, field_name)
                if pin.differential_pair_class is not None:
                    _fact(out, pin.differential_pair_class, "pin", pin.pin_id,
                          "differential_pair_class")
                if pin.explicit_no_connect.value is True and pin.net_id.value is not None and pin.net_id.value.net_id is not None:
                    _add(out, DiagnosticLevel.ERROR, "no_connect_net_conflict", "An explicitly NC pin cannot declare a connected net.", "pin", pin.pin_id)
            for pad in component.pads:
                validate_physical_pad(pad)

        attached_pad_ids = [pad.pad_id for component in board.components for pad in component.pads]
        unassigned_pad_ids = [row.pad.pad_id for row in unassigned_pads]
        all_board_pad_ids = attached_pad_ids + unassigned_pad_ids
        if len(all_board_pad_ids) != len(set(all_board_pad_ids)):
            _add(out, DiagnosticLevel.ERROR, "duplicate_board_physical_pad_id",
                 "Physical pad instance IDs must be unique across all board pad records.", "board", board.board_id)
        for row in unassigned_pads:
            pad_id = row.pad.pad_id
            _fact(out, row.reported_parent_component_primitive_id, "unassigned_pad", pad_id,
                  "reported_parent_component_primitive_id")
            _fact(out, row.owner_resolution, "unassigned_pad", pad_id, "owner_resolution")
            if row.owner_resolution.status != EvidenceStatus.UNKNOWN:
                _add(out, DiagnosticLevel.ERROR, "unassigned_pad_owner_resolution_invalid",
                     "A physical pad kept outside components must retain unresolved ownership.",
                     "unassigned_pad", pad_id)
            validate_physical_pad(row.pad)

        net_ids = [net.net_id for net in board.nets]
        if len(net_ids) != len(set(net_ids)):
            _add(out, DiagnosticLevel.ERROR, "duplicate_net_id", "Board net IDs must be unique.", "board", board.board_id)
        nets = {net.net_id: net for net in board.nets}
        unassigned_pad_id_set = set(unassigned_pad_ids)
        for row in unassigned_pads:
            pad = row.pad
            net_id = pad.net_id.value.net_id if pad.net_id.value is not None else None
            if net_id is not None and net_id not in nets:
                _add(out, DiagnosticLevel.ERROR, "pad_net_missing", "Physical pad references an unknown board net.", "physical_pad", pad.pad_id)
        for net in board.nets:
            all_native_ids.append(_identity_key(net.identity))
            _fact(out, net.name, "net", net.net_id, "name")
            if net.native_length_json is not None:
                _fact(out, net.native_length_json, "net", net.net_id, "native_length_json")
            if net.explicit_net_class_names is not None:
                _fact(out, net.explicit_net_class_names, "net", net.net_id, "explicit_net_class_names")
                if (net.explicit_net_class_names.status in (EvidenceStatus.OBSERVED, EvidenceStatus.DERIVED) and
                        (not isinstance(net.explicit_net_class_names.value, tuple) or
                         any(not isinstance(name, str) or not name or len(name) > 256
                             for name in net.explicit_net_class_names.value) or
                         len(set(net.explicit_net_class_names.value)) != len(net.explicit_net_class_names.value))):
                    _add(out, DiagnosticLevel.ERROR, "explicit_net_class_membership_invalid",
                         "Observed explicit Net-class names must be unique non-empty strings.", "net", net.net_id)
            _coverage(out, net.member_coverage, f"net[{net.net_id}].members")
            _collection_coverage(out, {"members": net.member_coverage}, "members", len(net.members), f"net[{net.net_id}]")
            member_keys: set[tuple[str, str, str]] = set()
            for member in net.members:
                key = (member.kind.value, member.component_id, member.terminal_id)
                if key in member_keys:
                    _add(out, DiagnosticLevel.ERROR, "duplicate_net_member", "Net member is duplicated.", "net", net.net_id)
                member_keys.add(key)
                if member.kind == NetMemberKind.PHYSICAL_PAD and member.terminal_id in unassigned_pad_id_set:
                    _add(out, DiagnosticLevel.ERROR, "net_member_unassigned_pad",
                         "An unassigned physical pad cannot have a component-scoped net membership edge.",
                         "net", net.net_id)
                component = components.get(member.component_id)
                if component is None:
                    _add(out, DiagnosticLevel.ERROR, "net_member_component_missing", "Net member references another or unknown board component.", "net", net.net_id)
                elif member.kind == NetMemberKind.LOGICAL_PIN and member.terminal_id not in {pin.pin_id for pin in component.pins}:
                    _add(out, DiagnosticLevel.ERROR, "net_member_pin_missing", "Net member references an unknown logical pin.", "net", net.net_id)
                elif member.kind == NetMemberKind.LOGICAL_PIN and component is not None:
                    pin = next(row for row in component.pins if row.pin_id == member.terminal_id)
                    if pin.net_id.value is not None:
                        if pin.net_id.value.net_id is None:
                            _add(out, DiagnosticLevel.ERROR, "unconnected_pin_has_net_edge", "Known-unconnected logical pin appears in a net member list.", "net", net.net_id)
                        elif pin.net_id.value.net_id != net.net_id:
                            _add(out, DiagnosticLevel.ERROR, "net_member_owner_mismatch", "Logical pin declares a different net than this membership edge.", "net", net.net_id)
                elif member.kind == NetMemberKind.PHYSICAL_PAD and member.terminal_id not in {pad.pad_id for pad in component.pads}:
                    _add(out, DiagnosticLevel.ERROR, "net_member_pad_missing", "Net member references an unknown physical pad instance.", "net", net.net_id)
                elif member.kind == NetMemberKind.PHYSICAL_PAD and component is not None:
                    pad = next(row for row in component.pads if row.pad_id == member.terminal_id)
                    if pad.net_id.value is not None:
                        if pad.net_id.value.net_id is None:
                            _add(out, DiagnosticLevel.ERROR, "unconnected_pad_has_net_edge", "Known-unconnected physical pad appears in a net member list.", "net", net.net_id)
                        elif pad.net_id.value.net_id != net.net_id:
                            _add(out, DiagnosticLevel.ERROR, "net_member_owner_mismatch", "Physical pad declares a different net than this membership edge.", "net", net.net_id)

        for component in board.components:
            for pin in component.pins:
                net_id = pin.net_id.value.net_id if pin.net_id.value is not None else None
                if net_id is not None and net_id not in nets:
                    _add(out, DiagnosticLevel.ERROR, "pin_net_missing", "Logical pin references an unknown board net.", "pin", pin.pin_id)
                elif net_id is not None and nets[net_id].member_coverage.status == CoverageStatus.COMPLETE:
                    if not any(member.kind == NetMemberKind.LOGICAL_PIN and member.component_id == component.component_id and member.terminal_id == pin.pin_id
                               for member in nets[net_id].members):
                        _add(out, DiagnosticLevel.ERROR, "net_member_edge_missing", "Complete net member coverage omits a logical pin that declares this net.", "pin", pin.pin_id)
            for pad in component.pads:
                net_id = pad.net_id.value.net_id if pad.net_id.value is not None else None
                if net_id is not None and net_id not in nets:
                    _add(out, DiagnosticLevel.ERROR, "pad_net_missing", "Physical pad references an unknown board net.", "physical_pad", pad.pad_id)
                elif net_id is not None and nets[net_id].member_coverage.status == CoverageStatus.COMPLETE:
                    if not any(member.kind == NetMemberKind.PHYSICAL_PAD and member.component_id == component.component_id and member.terminal_id == pad.pad_id
                               for member in nets[net_id].members):
                        _add(out, DiagnosticLevel.ERROR, "net_member_edge_missing", "Complete net member coverage omits a physical pad that declares this net.", "physical_pad", pad.pad_id)

        binding_ids = [binding.binding_id for binding in board.bindings]
        if len(binding_ids) != len(set(binding_ids)):
            _add(out, DiagnosticLevel.ERROR, "duplicate_binding_id", "Pin-pad binding IDs must be unique.", "board", board.board_id)
        schematic_components = {
            (schematic.document_id, component.component_id): component
            for schematic in project.schematics if schematic.document_id in board.schematic_document_ids
            for page in schematic.pages for component in page.components
        }
        binding_edges: set[tuple[str, str, str, str, str, str]] = set()
        for binding in board.bindings:
            binding_edge = (binding.schematic_document_id, binding.schematic_component_id, binding.pin_id,
                            binding.board_component_id, binding.board_pin_id, binding.physical_pad_id)
            if binding_edge in binding_edges:
                _add(out, DiagnosticLevel.ERROR, "duplicate_binding_edge", "Pin-pad binding relation is duplicated.", "binding", binding.binding_id)
            binding_edges.add(binding_edge)
            schematic = schematic_components.get((binding.schematic_document_id, binding.schematic_component_id))
            if binding.schematic_document_id not in board.schematic_document_ids or binding.schematic_document_id not in schematic_ids:
                _add(out, DiagnosticLevel.ERROR, "binding_schematic_document_missing", "Binding references a schematic document outside this board.", "binding", binding.binding_id)
            if schematic is None or binding.pin_id not in {pin.pin_id for pin in schematic.pins}:
                _add(out, DiagnosticLevel.ERROR, "binding_pin_missing", "Binding references an unknown schematic pin.", "binding", binding.binding_id)
            component = components.get(binding.board_component_id)
            if binding.physical_pad_id in unassigned_pad_id_set:
                _add(out, DiagnosticLevel.ERROR, "binding_unassigned_pad",
                     "An unassigned physical pad cannot satisfy a component-scoped PinPadBinding.",
                     "binding", binding.binding_id)
            elif component is None or binding.physical_pad_id not in {pad.pad_id for pad in component.pads}:
                _add(out, DiagnosticLevel.ERROR, "binding_pad_missing", "Binding references an unknown physical pad instance.", "binding", binding.binding_id)
            board_pin = next((row for row in component.pins if row.pin_id == binding.board_pin_id), None) if component else None
            if board_pin is None:
                _add(out, DiagnosticLevel.ERROR, "binding_board_pin_missing", "Binding references an unknown PCB component logical pin.", "binding", binding.binding_id)
            schematic_pin = next((row for row in schematic.pins if row.pin_id == binding.pin_id), None) if schematic else None
            board_pad = next((row for row in component.pads if row.pad_id == binding.physical_pad_id), None) if component else None
            if schematic is not None and component is not None and schematic.reference.value is not None and component.reference.value is not None:
                if schematic.reference.value != component.reference.value:
                    _add(out, DiagnosticLevel.ERROR, "binding_component_reference_mismatch", "Bound schematic and board components have different observed references.", "binding", binding.binding_id)
            if component is not None and component.schematic_component_id.value is not None:
                if component.schematic_component_id.value != binding.schematic_component_id:
                    _add(out, DiagnosticLevel.ERROR, "binding_component_identity_mismatch",
                         "Binding schematic component does not match the PCB component declaration.", "binding", binding.binding_id)
            if schematic_pin is not None and board_pin is not None and schematic_pin.logical_number.value is not None and board_pin.logical_number.value is not None:
                if schematic_pin.logical_number.value != board_pin.logical_number.value:
                    _add(out, DiagnosticLevel.ERROR, "binding_pin_number_mismatch", "Bound schematic and board logical pins have different observed numbers.", "binding", binding.binding_id)
            net_facts = tuple(row for row in (schematic_pin.net_id if schematic_pin else None,
                                               board_pin.net_id if board_pin else None,
                                               board_pad.net_id if board_pad else None)
                              if row is not None and row.value is not None)
            known_nets = {row.value.net_id for row in net_facts if row.value.net_id is not None}
            has_known_unconnected = any(row.value.net_id is None for row in net_facts)
            if len(known_nets) > 1 or (known_nets and has_known_unconnected):
                _add(out, DiagnosticLevel.ERROR, "binding_net_mismatch", "Schematic pin, PCB pin and physical pad facts disagree on their net.", "binding", binding.binding_id)
            if any(pin is not None and pin.explicit_no_connect.value is True for pin in (schematic_pin, board_pin)) and known_nets:
                _add(out, DiagnosticLevel.ERROR, "no_connect_net_conflict",
                     "An explicitly NC pin cannot be connected through its bound PCB pin or pad.", "binding", binding.binding_id)
            _fact(out, binding.method, "binding", binding.binding_id, "method")
            if not binding.evidence_refs:
                _add(out, DiagnosticLevel.ERROR, "binding_evidence_missing",
                     "An established PinPadBinding requires source evidence.", "binding", binding.binding_id)
            if binding.method.status not in (EvidenceStatus.OBSERVED, EvidenceStatus.DERIVED):
                _add(out, DiagnosticLevel.ERROR, "binding_method_unverified",
                     "An established PinPadBinding requires an observed or evidence-derived binding method.",
                     "binding", binding.binding_id)

        no_connect_ids: set[str] = set()
        no_connect_targets: set[tuple[str, str, str]] = set()
        for marker in board.no_connects:
            if marker.no_connect_id in no_connect_ids:
                _add(out, DiagnosticLevel.ERROR, "duplicate_no_connect_id", "Explicit NC marker IDs must be unique.", "board", board.board_id)
            no_connect_ids.add(marker.no_connect_id)
            target = (marker.schematic_document_id, marker.component_id, marker.pin_id)
            if target in no_connect_targets:
                _add(out, DiagnosticLevel.ERROR, "duplicate_no_connect_marker", "Explicit NC marker target is duplicated.", "no_connect", marker.no_connect_id)
            no_connect_targets.add(target)
            schematic = schematic_components.get((marker.schematic_document_id, marker.component_id))
            pin = next((row for row in schematic.pins if row.pin_id == marker.pin_id), None) if schematic else None
            if marker.schematic_document_id not in board.schematic_document_ids or pin is None:
                _add(out, DiagnosticLevel.ERROR, "no_connect_pin_missing", "Explicit NC marker must reference a pin in a board-linked schematic.", "no_connect", marker.no_connect_id)
            elif pin.explicit_no_connect.value is not True:
                _add(out, DiagnosticLevel.ERROR, "no_connect_fact_mismatch", "Explicit NC marker requires a true pin no-connect fact.", "no_connect", marker.no_connect_id)
            if not marker.evidence_refs:
                _add(out, DiagnosticLevel.ERROR, "explicit_nc_evidence_missing", "Explicit NC marker requires source evidence.", "no_connect", marker.no_connect_id)
        explicit_nc = {(marker.schematic_document_id, marker.component_id, marker.pin_id) for marker in board.no_connects}
        for schematic in project.schematics:
            if schematic.document_id not in board.schematic_document_ids:
                continue
            for page in schematic.pages:
                for component in page.components:
                    for pin in component.pins:
                        if pin.explicit_no_connect.value is True and (schematic.document_id, component.component_id, pin.pin_id) not in explicit_nc:
                            _add(out, DiagnosticLevel.ERROR, "explicit_nc_marker_missing", "True explicit-NC pin fact has no corresponding marker record.", "pin", pin.pin_id)

        primitive_ids = [primitive.primitive_id for primitive in board.primitives]
        if len(primitive_ids) != len(set(primitive_ids)):
            _add(out, DiagnosticLevel.ERROR, "duplicate_primitive_id", "Board primitive IDs must be unique.", "board", board.board_id)
        for primitive in board.primitives:
            _fact(out, primitive.geometry, "primitive", primitive.primitive_id, "geometry")
            _fact(out, primitive.layer_ids, "primitive", primitive.primitive_id, "layer_ids")
            _fact(out, primitive.net_id, "primitive", primitive.primitive_id, "net_id")
            if primitive.locked is not None:
                _fact(out, primitive.locked, "primitive", primitive.primitive_id, "locked")
            if primitive.geometry.value is not None:
                geometry = primitive.geometry.value
                if geometry.frame_id not in frames:
                    _add(out, DiagnosticLevel.ERROR, "geometry_frame_missing", "Geometry references an unknown coordinate frame.", "primitive", primitive.primitive_id)
                ring_kind = geometry.kind in (ShapeKind.POLYGON, ShapeKind.COPPER_REGION)
                if ring_kind and len(geometry.points) < 3:
                    _add(out, DiagnosticLevel.ERROR, "polygon_point_count_invalid", "Polygon or copper region geometry requires at least three points.", "primitive", primitive.primitive_id)
                if ring_kind and len(geometry.points) >= 3:
                    _validate_polygon(out, geometry.points, primitive.primitive_id)
                    holes_fact = _polygon_holes_fact(geometry)
                    holes_valid = _validate_polygon_holes_fact(out, holes_fact, primitive.primitive_id)
                    rings = (geometry.points, *((holes_fact.value or ()) if holes_valid and holes_fact else ()))
                    points_valid = True
                    for ring in rings:
                        for point in ring:
                            if point.frame_id != geometry.frame_id:
                                _add(out, DiagnosticLevel.ERROR, "geometry_point_frame_mismatch",
                                     "Polygon vertices and holes must use the geometry's declared frame.",
                                     "primitive", primitive.primitive_id)
                                points_valid = False
                            if point.frame_id not in frames or point.x.unit != frames[point.frame_id].unit or \
                                    point.y.unit != frames[point.frame_id].unit:
                                points_valid = False
                            _check_frame_point(out, point, frames, "primitive", primitive.primitive_id)
                    if holes_valid and points_valid:
                        from pcb_agent.core.geometry import GeometryError
                        from pcb_agent.core.ir_geometry import ir_geometry_to_polygon

                        try:
                            ir_geometry_to_polygon(geometry, board.board_id)
                        except GeometryError as exc:
                            code = "polygon_hole_topology_invalid" if str(exc) == "polygon_hole_invalid" else "polygon_geometry_invalid"
                            _add(out, DiagnosticLevel.ERROR, code,
                                 "Polygon outer and hole rings must form a valid, non-overlapping filled region.",
                                 "primitive", primitive.primitive_id)
                if geometry.kind == ShapeKind.SEGMENT and len(geometry.points) != 2:
                    _add(out, DiagnosticLevel.ERROR, "segment_point_count_invalid", "Segment geometry requires exactly two points.", "primitive", primitive.primitive_id)
                if geometry.kind == ShapeKind.SEGMENT:
                    _required_geometry_fact(out, geometry.width, "width", primitive.primitive_id)
                if geometry.kind == ShapeKind.ARC:
                    _required_geometry_fact(out, geometry.center, "center", primitive.primitive_id)
                    _required_geometry_fact(out, geometry.radius, "radius", primitive.primitive_id)
                    if len(geometry.points) != 2:
                        _add(out, DiagnosticLevel.ERROR, "arc_endpoint_count_invalid",
                             "Arc geometry requires exactly two endpoint points.", "primitive", primitive.primitive_id)
                if geometry.kind == ShapeKind.VIA:
                    _required_geometry_fact(out, geometry.center, "center", primitive.primitive_id)
                    _required_geometry_fact(out, geometry.radius, "radius", primitive.primitive_id)
                if geometry.kind in (ShapeKind.UNKNOWN, ShapeKind.OPAQUE) and geometry.opaque_payload is not None:
                    _fact(out, geometry.opaque_payload, "primitive", primitive.primitive_id, "opaque_payload")
                if geometry.kind == ShapeKind.CIRCLE:
                    _required_geometry_fact(out, geometry.center, "center", primitive.primitive_id)
                    _required_geometry_fact(out, geometry.radius, "radius", primitive.primitive_id)
                if geometry.kind in (ShapeKind.RECTANGLE, ShapeKind.OVAL, ShapeKind.ELLIPSE):
                    _required_geometry_fact(out, geometry.center, "center", primitive.primitive_id)
                    _required_geometry_fact(out, geometry.width, "width", primitive.primitive_id)
                    _required_geometry_fact(out, geometry.height, "height", primitive.primitive_id)
                for dimension_name in ("radius", "width", "height"):
                    dimension = getattr(geometry, dimension_name)
                    if dimension is not None:
                        _positive_quantity_fact(out, dimension, "primitive", primitive.primitive_id,
                                                dimension_name, allow_zero=False)
                        if dimension.value is not None and geometry.frame_id in frames:
                            if dimension.value.unit != frames[geometry.frame_id].unit:
                                _add(out, DiagnosticLevel.ERROR, "geometry_dimension_unit_mismatch",
                                     f"Geometry {dimension_name} must use its frame unit.", "primitive", primitive.primitive_id)
                if geometry.center is not None and geometry.center.value is not None:
                    if geometry.center.value.frame_id != geometry.frame_id:
                        _add(out, DiagnosticLevel.ERROR, "geometry_center_frame_mismatch",
                             "Geometry center must use its declared frame.", "primitive", primitive.primitive_id)
                    _check_frame_point(out, geometry.center.value, frames, "primitive", primitive.primitive_id)
                for point in geometry.points:
                    if point.frame_id != geometry.frame_id:
                        _add(out, DiagnosticLevel.ERROR, "geometry_point_frame_mismatch", "All points in one geometry value must use its declared frame.", "primitive", primitive.primitive_id)
                    _check_frame_point(out, point, frames, "primitive", primitive.primitive_id)
                if geometry.kind in (ShapeKind.UNKNOWN, ShapeKind.OPAQUE) and geometry.opaque_payload is None:
                    _add(out, DiagnosticLevel.ERROR, "geometry_payload_missing", "Unknown or opaque geometry must retain its raw payload fact or remain an explicit unsupported fact.", "primitive", primitive.primitive_id)
                if geometry.opaque_payload is not None:
                    _fact(out, geometry.opaque_payload, "primitive", primitive.primitive_id, "opaque_payload")
            if primitive.layer_ids.value is not None:
                for layer_id in primitive.layer_ids.value:
                    if layer_id not in layers:
                        _add(out, DiagnosticLevel.ERROR, "primitive_layer_missing", "Geometry primitive references an unknown layer.", "primitive", primitive.primitive_id)
            primitive_net_id = primitive.net_id.value.net_id if primitive.net_id.value is not None else None
            if primitive_net_id is not None and primitive_net_id not in nets:
                _add(out, DiagnosticLevel.ERROR, "primitive_net_missing", "Geometry primitive references an unknown net.", "primitive", primitive.primitive_id)

        constraint_ids = [constraint.constraint_id for constraint in board.constraints]
        if len(constraint_ids) != len(set(constraint_ids)):
            _add(out, DiagnosticLevel.ERROR, "duplicate_constraint_id", "Constraint IDs must be unique.", "board", board.board_id)
        for constraint in board.constraints:
            for field_name in ("kind", "value", "applicability"):
                _fact(out, getattr(constraint, field_name), "constraint", constraint.constraint_id, field_name)

        _validate_net_rule_capture(out, board)

    for path, fact in _iter_facts(ir):
        if isinstance(fact.value, Decimal) and not fact.value.is_finite():
            _add(out, DiagnosticLevel.ERROR, "decimal_nonfinite", "Decimal fact values must be finite.", "fact", path)

    if len(all_native_ids) != len(set(all_native_ids)):
        _add(out, DiagnosticLevel.ERROR, "duplicate_native_identity", "Native identity is duplicated within its adapter/document namespace.", "project", project.project_id)
    # Coverage is required even for empty collections: [] never means "not read".
    for evidence in _iter_evidence(ir):
        if not _SHA256.fullmatch(evidence.artifact_sha256):
            _add(out, DiagnosticLevel.ERROR, "invalid_evidence_hash", "Evidence artifact SHA-256 must be 64 lowercase hexadecimal characters.", "evidence", evidence.capture_id)
        if not evidence.adapter_id or not evidence.editor_version or not evidence.capture_id or not evidence.field_path:
            _add(out, DiagnosticLevel.ERROR, "evidence_identity_incomplete", "Evidence adapter, capture and field locator must be nonempty.", "evidence", evidence.capture_id)
        if evidence.native_document.adapter_id != evidence.adapter_id:
            _add(out, DiagnosticLevel.ERROR, "evidence_adapter_mismatch", "Evidence native document must use the same adapter namespace.", "evidence", evidence.capture_id)
        if not evidence.native_document.document_type or not evidence.native_document.native_id:
            _add(out, DiagnosticLevel.ERROR, "evidence_document_identity_incomplete", "Evidence must identify the native document namespace.", "evidence", evidence.capture_id)
    for path, fact in _iter_facts(ir):
        if id(fact) not in physical_stackup_fact_ids:
            _fact(out, fact, "fact", path, path.rsplit(".", 1)[-1])
    return tuple(dict.fromkeys(out))


def to_dict(value: PcbProjectIRV1) -> dict[str, Any]:
    """Return canonical JSON-compatible data without mutating the model."""
    return _canonical(value)
