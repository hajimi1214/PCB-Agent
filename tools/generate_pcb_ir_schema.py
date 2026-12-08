"""Regenerate the checked-in JSON Schema from the typed PCB-IR V1 model."""
from __future__ import annotations

from dataclasses import MISSING, fields, is_dataclass
from decimal import Decimal
import json
from pathlib import Path
import re
import sys
from collections import abc as collections_abc
from enum import Enum
from typing import Any, Mapping, Union, get_args, get_origin, get_type_hints
import types

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))
TARGET = ROOT / "src" / "pcb_agent" / "core" / "schemas" / "pcb-agent-project-ir-1.schema.json"
DEFS: dict[str, dict[str, Any]] = {}
BUILDING: set[str] = set()

from pcb_agent.core.model import EvidenceStatus
from pcb_agent.core.pcb_ir_v1 import Fact, MAX_SAFE_INTEGER, PcbProjectIRV1


def type_name(value: Any) -> str:
    origin = get_origin(value)
    args = get_args(value)
    if origin is None:
        return getattr(value, "__name__", str(value))
    return origin.__name__ + "_" + "_".join(type_name(arg) for arg in args if arg is not Ellipsis)


def reference(name: str) -> dict[str, str]:
    return {"$ref": f"#/$defs/{name}"}


def _fact_schema(value_type: Any) -> dict[str, Any]:
    name = "Fact_" + re.sub(r"[^A-Za-z0-9_]+", "_", type_name(value_type))
    if name not in DEFS:
        DEFS[name] = {}
        BUILDING.add(name)
        DEFS[name] = {
            "type": "object",
            "properties": {
                "status": reference("EvidenceStatus"),
                "value": schema(value_type),
                "evidence_refs": {"type": "array", "items": reference("EvidenceRef")},
                "limitation_codes": {"type": "array", "items": {"type": "string"}},
            },
            "required": ["status"],
            "additionalProperties": False,
            "allOf": [
                {"if": {"properties": {"status": {"enum": ["observed", "derived", "candidate"]}}, "required": ["status"]},
                 "then": {"required": ["value"]}},
                {"if": {"properties": {"status": {"enum": ["unknown", "unsupported"]}}, "required": ["status"]},
                 "then": {"not": {"required": ["value"]}}},
                {"if": {"properties": {"status": {"const": "conflict"}}, "required": ["status"]},
                 "then": {"not": {"required": ["value"]}, "properties": {"evidence_refs": {"minItems": 2}}}},
                {"if": {"properties": {"status": {"enum": ["observed", "derived", "candidate"]}}, "required": ["status"]},
                 "then": {"properties": {"evidence_refs": {"minItems": 1}}}},
                {"if": {"properties": {"status": {"enum": ["unknown", "unsupported"]}}, "required": ["status"]},
                 "then": {"properties": {"limitation_codes": {"minItems": 1}}}},
                {"if": {"properties": {"status": {"const": "candidate"}}, "required": ["status"]},
                 "then": {"properties": {"limitation_codes": {"minItems": 1}}}},
            ],
        }
        BUILDING.remove(name)
    return reference(name)


def schema(value: Any) -> dict[str, Any]:
    if value is Any:
        # Opaque native properties are still JSON sent through the same signed
        # Python/JavaScript protocol. No floating point or unsafe integer may
        # hide inside a nested Any value; measurements use decimal strings.
        name = "CanonicalJsonValue"
        if name not in DEFS:
            DEFS[name] = {
                "anyOf": [
                    {"type": "null"},
                    {"type": "string"},
                    {"type": "boolean"},
                    {"type": "integer", "minimum": -MAX_SAFE_INTEGER, "maximum": MAX_SAFE_INTEGER},
                    {"type": "array", "items": reference(name)},
                    {"type": "object", "additionalProperties": reference(name)},
                ],
            }
        return reference(name)
    if value is Decimal:
        return {"type": "string", "pattern": r"^-?(0|[1-9][0-9]*)(\.[0-9]+)?$"}
    if value is type(None):
        return {"type": "null"}
    origin = get_origin(value)
    args = get_args(value)
    if origin in (Union, types.UnionType):
        return {"anyOf": [schema(arg) for arg in args]}
    if origin is Fact:
        return _fact_schema(args[0] if args else Any)
    if origin in (tuple, list):
        if origin is tuple and len(args) > 1 and args[-1] is not Ellipsis:
            return {"type": "array", "prefixItems": [schema(arg) for arg in args], "minItems": len(args), "maxItems": len(args)}
        return {"type": "array", "items": schema(args[0] if args else Any)}
    if origin in (dict, Mapping, collections_abc.Mapping):
        return {"type": "object", "additionalProperties": schema(args[1] if len(args) == 2 else Any)}
    if isinstance(value, type) and issubclass(value, Enum):
        return {"type": "string", "enum": [item.value for item in value]}
    if isinstance(value, type) and is_dataclass(value):
        name = value.__name__
        if name not in DEFS:
            DEFS[name] = {}
            hints = get_type_hints(value)
            properties: dict[str, Any] = {}
            required: list[str] = []
            for item in fields(value):
                properties[item.name] = schema(hints[item.name])
                if item.default is MISSING and item.default_factory is MISSING:
                    required.append(item.name)
            DEFS[name] = {"type": "object", "properties": properties, "additionalProperties": False}
            if required:
                DEFS[name]["required"] = required
        return reference(name)
    if value is str:
        return {"type": "string"}
    if value is bool:
        return {"type": "boolean"}
    if value is int:
        return {"type": "integer", "minimum": -MAX_SAFE_INTEGER, "maximum": MAX_SAFE_INTEGER}
    if value is float:
        raise TypeError("PCB-IR measurements must use Decimal strings rather than JSON floats")
    return {}


def main() -> None:
    DEFS["EvidenceStatus"] = schema(EvidenceStatus)
    root_schema = schema(PcbProjectIRV1)
    root_definition = DEFS["PcbProjectIRV1"]
    root_definition["properties"]["schema_id"]["const"] = "pcb-agent-project-ir/1"
    root_definition["properties"]["schema_version"]["const"] = "1"
    root_definition["properties"]["payload_sha256"]["pattern"] = r"^[0-9a-f]{64}$"
    coverage = DEFS["Coverage"]
    coverage["allOf"] = [
        {"if": {"properties": {"status": {"const": "complete"}}, "required": ["status"]},
         "then": {"required": ["expected", "observed"]}},
        {"if": {"properties": {"status": {"enum": ["partial", "unknown", "unsupported"]}}, "required": ["status"]},
         "then": {"required": ["omitted_reason"], "properties": {"omitted_reason": {"type": "string", "minLength": 1}}}},
    ]
    document = {
        "$schema": "https://json-schema.org/draft/2020-12/schema",
        "$id": "https://pcb-agent.invalid/schemas/pcb-agent-project-ir-1.schema.json",
        "title": "PCB-Agent Project IR V1",
        "description": "Typed engineering facts with explicit evidence status and collection coverage.",
        **root_schema,
        "$defs": {key: DEFS[key] for key in sorted(DEFS)},
    }
    TARGET.parent.mkdir(parents=True, exist_ok=True)
    TARGET.write_text(json.dumps(document, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"wrote {TARGET.relative_to(ROOT)} ({TARGET.stat().st_size} bytes)")


if __name__ == "__main__":
    main()
