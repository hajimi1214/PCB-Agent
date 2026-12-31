"""Authenticated loopback WebSocket IPC for bounded kernel tasks.

Transport framing and handshake behavior are provided by the maintained
``websockets`` implementation. This layer adds protocol validation, exact
Origin filtering, application pairing, task tracking and redacted receipts.
It does not expose generic RPC, shell, filesystem, or EDA execution.
"""
from __future__ import annotations

import asyncio
import base64
import binascii
from collections import OrderedDict
from dataclasses import dataclass, field
from datetime import datetime, timezone
import hashlib
import hmac
import json
import logging
import secrets
import time
import uuid
from typing import Any, Awaitable, Callable, Mapping

from websockets.asyncio.server import Server, ServerConnection, serve
from websockets.exceptions import ConnectionClosed

from .protocol import (
    MAX_DEADLINE_MS,
    MAX_MESSAGE_BYTES,
    MAX_TASK_INPUT_BYTES,
    PROTOCOL_VERSION,
    ProtocolError,
    canonical_json,
    canonical_sha256,
    decode_json_message,
    derive_session_key,
    response_auth_mac,
    request_idempotency_digest,
    task_id_if_valid,
    validate_request,
    validate_task_payload,
    verify_message_auth_mac,
)
from .protocol import _NONCE


_LOGGER = logging.getLogger("pcb_agent.ipc")
_TRANSPORT_LOGGER = logging.getLogger("pcb_agent.ipc.transport")
_TRANSPORT_LOGGER.addHandler(logging.NullHandler())
_TRANSPORT_LOGGER.propagate = False
_ALLOWED_TASKS = frozenset({"model.validate", "geometry.evaluate", "bom.cost.optimize",
                            "manufacturing.cost.compare", "design.autoplan",
                            "routing.ir.plan", "routing.ir.retry",
                            "routing.freerouting.candidate"})
_MAX_EVENT_COUNT = 256
_MAX_TASK_COUNT = 128
_CHALLENGE_SECONDS = 60.0
_IDLE_TIMEOUT_SECONDS = 120.0
_MESSAGE_CACHE_SIZE = 2_048
_TASK_SUBMIT_CHUNK_BYTES = 128 * 1_024
_TASK_SUBMIT_UPLOAD_TTL_SECONDS = 180.0

TaskHandler = Callable[[dict[str, Any], dict[str, Any]], Awaitable[dict[str, Any]]]


class KernelTaskError(Exception):
    """A safe task failure code; never include design data in its message."""

    def __init__(self, code: str, *, retryable: bool = False) -> None:
        super().__init__(code)
        self.code = code
        self.retryable = retryable


def _safe_autodesign_error_code(value: Any) -> str:
    if not isinstance(value, str) or not value.startswith("autodesign_"):
        return "autodesign_input_invalid"
    suffix = value[len("autodesign_"):]
    if not suffix or any(
        not character.isascii() or
        not (character.islower() or character.isdigit() or character == "_")
        for character in suffix
    ):
        return "autodesign_input_invalid"
    return value


def _safe_routing_error_code(value: Any) -> str:
    if not isinstance(value, str) or not value.startswith("routing_ir_"):
        return "routing_ir_input_invalid"
    suffix = value[len("routing_ir_"):]
    if not suffix or any(
        not character.isascii() or
        not (character.islower() or character.isdigit() or character == "_")
        for character in suffix
    ):
        return "routing_ir_input_invalid"
    return value


class TaskRegistry:
    """Closed set of bounded local calculation and candidate handlers.

    Handlers receive only JSON values and must be async. Handlers are
    non-cancellable unless they opt in explicitly. The registry rejects
    arbitrary operation names and does not provide generic EDA, shell, URL or
    filesystem execution hooks.
    """

    def __init__(self) -> None:
        self._handlers: dict[str, TaskHandler] = {}
        self._cancellation_safe: dict[str, bool] = {}

    def register(self, task_type: str, handler: TaskHandler, *, cancellation_safe: bool = False) -> None:
        if task_type not in _ALLOWED_TASKS or task_type in self._handlers:
            raise ValueError("task_type_not_allowed_or_already_registered")
        if not callable(handler):
            raise TypeError("handler_must_be_callable")
        if not isinstance(cancellation_safe, bool):
            raise TypeError("cancellation_safe_must_be_bool")
        self._handlers[task_type] = handler
        self._cancellation_safe[task_type] = cancellation_safe

    def supports(self, task_type: str) -> bool:
        return task_type in self._handlers

    def cancellation_safe(self, task_type: str) -> bool:
        return self._cancellation_safe.get(task_type, False)

    async def run(self, task_type: str, task_input: dict[str, Any], target: dict[str, Any]) -> dict[str, Any]:
        handler = self._handlers.get(task_type)
        if handler is None:
            raise KernelTaskError("capability_unavailable")
        result = await handler(task_input, target)
        if not isinstance(result, dict):
            raise KernelTaskError("invalid_handler_result")
        try:
            canonical_json(result)
        except ProtocolError as exc:
            raise KernelTaskError("invalid_handler_result") from exc
        return result


def default_task_registry() -> TaskRegistry:
    """Create bounded, target-bound, side-effect-free G1 computation handlers."""
    registry = TaskRegistry()

    async def model_validate(value: dict[str, Any], _target: dict[str, Any]) -> dict[str, Any]:
        def validate() -> dict[str, Any]:
            from pcb_agent.core.pcb_ir_v1 import decode_ir, validate_ir
            from pcb_agent.core.ir_inventory import pcb_ir_inventory

            try:
                model = decode_ir(
                    canonical_json(value, max_bytes=MAX_TASK_INPUT_BYTES).decode("utf-8"),
                    validate=False,
                )
            except (ValueError, TypeError):
                # Decoder text can contain values from private engineering data.
                raise KernelTaskError("schema_invalid") from None
            _validate_model_target_binding(model, _target)
            inventory = pcb_ir_inventory(model)
            diagnostics = validate_ir(model)
            has_errors = any(item.level.value == "error" for item in diagnostics)
            diagnostic_rows = []
            for item in diagnostics:
                row = {
                    "level": item.level.value,
                    "code": item.code,
                    "entity_type": item.entity_type,
                    "message": item.message,
                }
                if isinstance(item.entity_id, str) and item.entity_id:
                    row["entity_id"] = item.entity_id
                diagnostic_rows.append(row)
            return {
                "valid": not has_errors,
                "schema_id": model.schema_id,
                "schema_version": model.schema_version,
                "input_target_claims_matched": True,
                "identity_sha256_revalidated": False,
                "identity_caveat": "The PCB-IR identities and evidence match the caller-supplied target claims; this does not authenticate the current EDA session, focused document, or project path.",
                "inventory": inventory,
                "diagnostics": diagnostic_rows,
                "diagnostic_count": len(diagnostics),
            }

        return await asyncio.to_thread(validate)

    registry.register("model.validate", model_validate, cancellation_safe=False)

    async def geometry_evaluate(value: dict[str, Any], target: dict[str, Any]) -> dict[str, Any]:
        pcb_documents = [document for document in target["documents"] if document["kind"] == "pcb"]
        if len(pcb_documents) != 1:
            raise KernelTaskError("target_mismatch")
        context = value.get("context") if isinstance(value, dict) else None
        if isinstance(context, dict) and context.get("board_id") != target["board"]["native_id"]:
            raise KernelTaskError("target_mismatch")

        def evaluate() -> dict[str, Any]:
            from pcb_agent.core.geometry import GeometryError, evaluate_geometry

            try:
                return evaluate_geometry(value)
            except GeometryError:
                # Geometry input may contain private coordinates. Expose only a stable code.
                raise KernelTaskError("geometry_invalid") from None

        return await asyncio.to_thread(evaluate)

    registry.register("geometry.evaluate", geometry_evaluate, cancellation_safe=False)

    async def bom_cost_optimize(value: dict[str, Any], target: dict[str, Any]) -> dict[str, Any]:
        documents = target.get("documents")
        if not isinstance(documents, list) or len(documents) != 1 or documents[0].get("kind") != "schematic":
            raise KernelTaskError("target_mismatch")

        def optimize() -> dict[str, Any]:
            from .bom_cost_task import run_bom_cost_task

            try:
                return run_bom_cost_task(value)
            except (ValueError, TypeError, ArithmeticError):
                # BOM input may contain private design/part details; expose a stable code only.
                raise KernelTaskError("bom_cost_input_invalid") from None

        return await asyncio.to_thread(optimize)

    registry.register("bom.cost.optimize", bom_cost_optimize, cancellation_safe=False)

    async def manufacturing_cost_compare(value: dict[str, Any], target: dict[str, Any]) -> dict[str, Any]:
        documents = target.get("documents")
        if (not isinstance(documents, list) or len(documents) != 1 or
                not isinstance(documents[0], dict) or documents[0].get("kind") != "pcb"):
            raise KernelTaskError("target_mismatch")

        def compare() -> dict[str, Any]:
            from .manufacturing_cost_task import run_manufacturing_cost_task

            try:
                result = run_manufacturing_cost_task(value)
            except (ValueError, TypeError, ArithmeticError):
                raise KernelTaskError("manufacturing_cost_input_invalid") from None
            return {
                **result,
                "input_facts_provenance": "caller_supplied_not_supplier_authenticated",
                "eda_access": False,
                "design_writes": 0,
            }

        return await asyncio.to_thread(compare)

    registry.register("manufacturing.cost.compare", manufacturing_cost_compare, cancellation_safe=False)

    async def design_autoplan(value: dict[str, Any], target: dict[str, Any]) -> dict[str, Any]:
        documents = target.get("documents")
        if not isinstance(documents, list) or len(documents) != 1 or documents[0].get("kind") != "pcb":
            raise KernelTaskError("target_mismatch")

        def plan() -> dict[str, Any]:
            from pcb_agent.core.autodesign import AutodesignError
            from pcb_agent.core.autodesign_from_ir import (
                AutodesignIrError, build_autodesign_problem, decode_autodesign_ir_request,
                route_locked_board_from_ir,
            )
            from pcb_agent.core.autodesign_repair_loop import run_autodesign_repair_loop
            from pcb_agent.core.routing_retry import decode_routing_retry_request
            from pcb_agent.core.routing_from_ir import RoutingIrError

            constraint_coverage = None
            try:
                if isinstance(value, dict) and value.get("mode") == "incremental_locked_route":
                    expected_keys = {"mode", "pcb_ir", "board_id", "grid_pitch_mm_candidates",
                                     "rules", "ratline_pairs", "ratline_capture"}
                    if set(value) != expected_keys:
                        raise KernelTaskError("autodesign_input_invalid")
                    request = {key: item for key, item in value.items() if key != "mode"}
                    board, rules, pitches, ratline_pairs, ratline_capture = decode_routing_retry_request(request)
                    pcb_document = board.pcb_document.value if board.pcb_document.status.value in {"observed", "derived"} else None
                    expected_capture_sha256 = documents[0].get("capture_sha256")
                    if (board.identity.native_id != target.get("board", {}).get("native_id") or
                            pcb_document is None or pcb_document.native_id != documents[0].get("native_id") or
                            not isinstance(expected_capture_sha256, str) or
                            not isinstance(ratline_capture, dict) or
                            ratline_capture.get("pcb_capture_sha256") != expected_capture_sha256):
                        raise KernelTaskError("target_mismatch")
                    return route_locked_board_from_ir(
                        board, rules, pitches, ratline_pairs, ratline_capture, expected_capture_sha256,
                    )
                if "pcb_ir" in value:
                    request_value = {key: item for key, item in value.items()
                                     if key != "requested_candidate_id"}
                    board, rules, grid_pitch = decode_autodesign_ir_request(request_value)
                    coverage = board.coverage.get("constraints")
                    constraint_coverage = ({
                        "status": coverage.status.value, "expected": coverage.expected,
                        "observed": coverage.observed, "omitted_reason": coverage.omitted_reason,
                    } if coverage is not None else {
                        "status": "unknown", "expected": None, "observed": None,
                        "omitted_reason": "constraint_coverage_unavailable",
                    })
                    pcb_document = board.pcb_document.value if board.pcb_document.status.value in {"observed", "derived"} else None
                    if (board.identity.native_id != target.get("board", {}).get("native_id") or pcb_document is None or
                            pcb_document.native_id != documents[0].get("native_id")):
                        raise KernelTaskError("target_mismatch")
                    problem = build_autodesign_problem(board, rules, grid_pitch)
                    if "requested_candidate_id" in value:
                        problem["requested_candidate_id"] = value["requested_candidate_id"]
                else:
                    placement = value.get("placement") if isinstance(value, dict) else None
                    board_claim = placement.get("board") if isinstance(placement, dict) else None
                    if not isinstance(board_claim, dict) or board_claim.get("board_id") != target.get("board", {}).get("native_id"):
                        raise KernelTaskError("target_mismatch")
                    problem = value
                result = run_autodesign_repair_loop(problem)
                if constraint_coverage is not None:
                    result["constraint_coverage"] = constraint_coverage
                return result
            except KernelTaskError:
                raise
            except AutodesignIrError as error:
                raise KernelTaskError(_safe_autodesign_error_code(error.code)) from None
            except RoutingIrError as error:
                raise KernelTaskError(_safe_routing_error_code(error.code)) from None
            except AutodesignError as error:
                raise KernelTaskError(_safe_autodesign_error_code(error.code)) from None
            except (ValueError, TypeError, ArithmeticError):
                raise KernelTaskError("autodesign_input_invalid") from None

        return await asyncio.to_thread(plan)

    registry.register("design.autoplan", design_autoplan, cancellation_safe=False)

    async def routing_ir_plan(value: dict[str, Any], target: dict[str, Any]) -> dict[str, Any]:
        documents = target.get("documents")
        target_board = target.get("board")
        if (not isinstance(documents, list) or len(documents) != 1 or
                not isinstance(documents[0], dict) or documents[0].get("kind") != "pcb" or
                not isinstance(target_board, dict)):
            raise KernelTaskError("target_mismatch")

        def plan() -> dict[str, Any]:
            from pcb_agent.core.routing_from_ir import (
                RoutingIrError, decode_routing_ir_request, route_board_ir,
            )

            try:
                request = {key: value[key] for key in ("pcb_ir", "board_id", "grid_pitch_mm", "rules",
                                                       "differential_pair_rules")
                           if isinstance(value, dict) and key in value}
                board, rules, grid_pitch = decode_routing_ir_request(request)
                pcb_document = board.pcb_document.value if board.pcb_document.status.value in {"observed", "derived"} else None
                if (board.identity.native_id != target_board.get("native_id") or
                        pcb_document is None or pcb_document.native_id != documents[0].get("native_id")):
                    raise KernelTaskError("target_mismatch")
                allowed_keys = {"pcb_ir", "board_id", "grid_pitch_mm", "rules", "differential_pair_rules",
                                "ratline_pairs", "ratline_capture", "trace_hint_bundle",
                                "trace_hint_bundle_sha256", "routing_objective_profile"}
                if not isinstance(value, dict) or set(value) - allowed_keys:
                    raise RoutingIrError("routing_ir_request_invalid")
                expected_capture_sha256 = None
                if value.get("ratline_pairs") is not None:
                    capture = value.get("ratline_capture")
                    expected_capture_sha256 = documents[0].get("capture_sha256")
                    if (not isinstance(capture, dict) or
                            capture.get("pcb_capture_sha256") != expected_capture_sha256):
                        raise KernelTaskError("target_mismatch")
                return route_board_ir(
                    board, grid_pitch_mm=grid_pitch, rules=rules or None,
                    ratline_pairs=value.get("ratline_pairs"),
                    ratline_capture=value.get("ratline_capture"),
                    expected_capture_sha256=expected_capture_sha256,
                    differential_pair_rules=value.get("differential_pair_rules"),
                    trace_hint_bundle=value.get("trace_hint_bundle"),
                    expected_trace_hint_bundle_sha256=value.get("trace_hint_bundle_sha256"),
                    objective_profile=value.get("routing_objective_profile", "balanced"),
                )
            except KernelTaskError:
                raise
            except RoutingIrError as error:
                raise KernelTaskError(_safe_routing_error_code(error.code)) from None
            except (ValueError, TypeError, ArithmeticError):
                raise KernelTaskError("routing_ir_input_invalid") from None

        return await asyncio.to_thread(plan)

    registry.register("routing.ir.plan", routing_ir_plan, cancellation_safe=False)

    async def routing_ir_retry(value: dict[str, Any], target: dict[str, Any]) -> dict[str, Any]:
        documents = target.get("documents")
        target_board = target.get("board")
        if (not isinstance(documents, list) or len(documents) != 1 or
                not isinstance(documents[0], dict) or documents[0].get("kind") != "pcb" or
                not isinstance(target_board, dict)):
            raise KernelTaskError("target_mismatch")

        def plan() -> dict[str, Any]:
            from pcb_agent.core.routing_from_ir import RoutingIrError
            from pcb_agent.core.routing_retry import (
                decode_routing_retry_request, route_board_ir_with_grid_retries,
            )

            try:
                board, rules, pitches, ratline_pairs, ratline_capture = decode_routing_retry_request(value)
                pcb_document = board.pcb_document.value if board.pcb_document.status.value in {"observed", "derived"} else None
                if (board.identity.native_id != target_board.get("native_id") or
                        pcb_document is None or pcb_document.native_id != documents[0].get("native_id")):
                    raise KernelTaskError("target_mismatch")
                expected_capture_sha256 = None
                if ratline_pairs is not None:
                    expected_capture_sha256 = documents[0].get("capture_sha256")
                    if (not isinstance(ratline_capture, dict) or
                            ratline_capture.get("pcb_capture_sha256") != expected_capture_sha256):
                        raise KernelTaskError("target_mismatch")
                return route_board_ir_with_grid_retries(
                    board, grid_pitch_mm_candidates=pitches, rules=rules or None,
                    ratline_pairs=ratline_pairs, ratline_capture=ratline_capture,
                    expected_capture_sha256=expected_capture_sha256,
                    objective_profile=value.get("routing_objective_profile", "balanced"),
                )
            except KernelTaskError:
                raise
            except RoutingIrError as error:
                raise KernelTaskError(_safe_routing_error_code(error.code)) from None
            except (ValueError, TypeError, ArithmeticError):
                raise KernelTaskError("routing_ir_input_invalid") from None

        return await asyncio.to_thread(plan)

    registry.register("routing.ir.retry", routing_ir_retry, cancellation_safe=False)

    async def freerouting_candidate(value: dict[str, Any], target: dict[str, Any]) -> dict[str, Any]:
        documents = target.get("documents")
        if (not isinstance(documents, list) or len(documents) != 1 or
                not isinstance(documents[0], dict) or documents[0].get("kind") != "pcb" or
                not isinstance(target.get("board"), dict)):
            raise KernelTaskError("target_mismatch")
        try:
            from pcb_agent.adapters.freerouting_candidate import (
                FreeRoutingCandidateError, generate_candidate,
            )
            return await generate_candidate(value)
        except FreeRoutingCandidateError as error:
            raise KernelTaskError(error.code) from None

    registry.register("routing.freerouting.candidate", freerouting_candidate, cancellation_safe=True)
    return registry


def _validate_model_target_binding(model: Any, target: dict[str, Any]) -> None:
    """Bind validated IR identities and evidence to the submitted capture envelope.

    The target's identity hashes are accepted as input claims. They cannot be
    revalidated here because the IR does not contain all source fields from
    which the extension computed them, and this kernel has no live EDA session.
    """
    from pcb_agent.core.pcb_ir_v1 import EvidenceRef

    project = model.project
    if model.adapter.adapter_id != target["adapter_id"] or model.adapter.editor_version != target["editor_version"]:
        raise KernelTaskError("target_mismatch")
    if project.identity.native_id != target["project"]["native_id"] \
            or project.identity.adapter_id != target["adapter_id"] \
            or project.identity.document_type.casefold() != "project":
        raise KernelTaskError("target_mismatch")

    matching_boards = [board for board in project.boards
                       if board.identity.native_id == target["board"]["native_id"]]
    if len(matching_boards) != 1:
        raise KernelTaskError("target_mismatch")
    board = matching_boards[0]
    if board.identity.adapter_id != target["adapter_id"] \
            or board.identity.document_type.casefold() not in {"board", "board_relationship"}:
        raise KernelTaskError("target_mismatch")

    linked_schematics = {row.document_id: row for row in project.schematics
                         if row.document_id in board.schematic_document_ids}
    if len(linked_schematics) != len(board.schematic_document_ids) or not linked_schematics:
        raise KernelTaskError("target_mismatch")
    pcb_documents = [row for row in target["documents"] if row["kind"] == "pcb"]
    if not target["documents"]:
        raise KernelTaskError("target_mismatch")
    if pcb_documents:
        if len(pcb_documents) != 1:
            raise KernelTaskError("target_mismatch")
        pcb_identity = board.pcb_document.value if board.pcb_document.value is not None else None
        if pcb_identity is None or pcb_identity.native_id != pcb_documents[0]["native_id"] \
                or pcb_identity.adapter_id != target["adapter_id"] \
                or pcb_identity.document_type.casefold() != "pcb":
            raise KernelTaskError("target_mismatch")
    for document in (row for row in target["documents"] if row["kind"] == "schematic"):
        matches_document = any(
            (schematic.identity.adapter_id == target["adapter_id"]
             and schematic.identity.document_type.casefold() in {"schematic", "sch"}
             and schematic.identity.native_id == document["native_id"])
            or any(page.identity.adapter_id == target["adapter_id"]
                   and page.identity.document_type.casefold() in {"schematic_page", "sch_page"}
                   and page.identity.native_id == document["native_id"] for page in schematic.pages)
                               for schematic in linked_schematics.values())
        if not matches_document:
            raise KernelTaskError("target_mismatch")

    document_types = {
        "pcb": {"pcb"},
        "schematic": {"schematic", "schematic_page", "sch"},
    }
    target_documents = target["documents"]
    for evidence in (row for row in _iter_model_evidence(project)):
        if not isinstance(evidence, EvidenceRef):
            continue
        if evidence.adapter_id != target["adapter_id"] or evidence.editor_version != target["editor_version"]:
            raise KernelTaskError("target_mismatch")
        matched = any(
            evidence.native_document.native_id == document["native_id"]
            and evidence.native_document.document_type.casefold() in document_types[document["kind"]]
            and evidence.artifact_sha256 == document["capture_sha256"]
            for document in target_documents
        )
        if not matched:
            raise KernelTaskError("target_mismatch")


def _iter_model_evidence(value: Any):
    from dataclasses import fields, is_dataclass
    from collections.abc import Mapping

    from pcb_agent.core.pcb_ir_v1 import EvidenceRef

    if isinstance(value, EvidenceRef):
        yield value
    elif is_dataclass(value):
        for item in fields(value):
            yield from _iter_model_evidence(getattr(value, item.name))
    elif isinstance(value, Mapping):
        for item in value.values():
            yield from _iter_model_evidence(item)
    elif isinstance(value, (tuple, list)):
        for item in value:
            yield from _iter_model_evidence(item)


@dataclass
class _Event:
    sequence: int
    event_type: str
    payload: dict[str, Any]
    occurred_at: str

    def as_dict(self, task_id: str) -> dict[str, Any]:
        return {
            "protocol": PROTOCOL_VERSION,
            "kind": "event",
            "message_id": str(uuid.uuid4()),
            "task_id": task_id,
            "sequence": self.sequence,
            "event_type": self.event_type,
            "occurred_at": self.occurred_at,
            "payload": self.payload,
        }


@dataclass
class _Task:
    task_id: str
    request_sha256: str
    task_type: str
    target: dict[str, Any]
    input: dict[str, Any]
    deadline_at: float
    status: str = "accepted"
    result: dict[str, Any] | None = None
    error: tuple[str, bool] | None = None
    sequence: int = 0
    events: list[_Event] = field(default_factory=list)
    worker: asyncio.Task[None] | None = None

    def emit(self, event_type: str, payload: dict[str, Any]) -> None:
        self.sequence += 1
        self.events.append(_Event(self.sequence, event_type, payload, _utc_now()))
        if len(self.events) > _MAX_EVENT_COUNT:
            del self.events[:len(self.events) - _MAX_EVENT_COUNT]

    @property
    def terminal(self) -> bool:
        return self.status in {"succeeded", "failed", "cancelled", "outcome_unknown"}


@dataclass
class _PendingChallenge:
    challenge_id: str
    session_id: str
    client_nonce: str
    server_nonce: str
    expires_at: float


@dataclass
class _PendingTaskUpload:
    task_type: str
    target: dict[str, Any]
    input_bytes: int
    input_sha256: str
    started_at: float
    received: bytearray = field(default_factory=bytearray)
    next_chunk_index: int = 0
    expiry_task: asyncio.Task[None] | None = None


@dataclass
class _Connection:
    origin: str
    pending: _PendingChallenge | None = None
    authenticated: bool = False
    session_id: str | None = None
    client_id: str | None = None
    session_key: bytes | None = None
    hello_seen: bool = False
    client_nonce: str | None = None
    responses: OrderedDict[str, tuple[str, dict[str, Any]]] = field(default_factory=OrderedDict)
    pending_uploads: dict[str, _PendingTaskUpload] = field(default_factory=dict)


def _utc_now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def _safe_log(event: str, **fields: Any) -> None:
    # Caller data is deliberately not included. Log fields are a fixed set of
    # IDs, enum states, hashes and error codes only.
    record = {"event": event, **fields}
    _LOGGER.info("%s", json.dumps(record, sort_keys=True, separators=(",", ":")))


def _json_response(
    request_id: str,
    task_id: str | None,
    *,
    status: str,
    result: dict[str, Any] | None = None,
    error: tuple[str, bool] | None = None,
) -> dict[str, Any]:
    if (result is None) == (error is None):
        raise AssertionError("response_requires_exactly_one_result_or_error")
    response: dict[str, Any] = {
        "protocol": PROTOCOL_VERSION,
        "kind": "response",
        "message_id": str(uuid.uuid4()),
        "in_reply_to": request_id,
        "task_id": task_id,
        "status": status,
    }
    if result is not None:
        response["result"] = result
    else:
        assert error is not None
        response["error"] = {"code": error[0], "retryable": error[1]}
    canonical_json(response)
    return response


def _message_digest(value: Mapping[str, Any]) -> str:
    return canonical_sha256(value)


def _valid_origin_allowlist(origins: tuple[str, ...] | list[str]) -> frozenset[str]:
    if not origins:
        raise ValueError("origin_allowlist_required")
    normalized: set[str] = set()
    for origin in origins:
        if not isinstance(origin, str) or not 1 <= len(origin) <= 256 or "*" in origin:
            raise ValueError("invalid_origin_allowlist")
        if origin != origin.strip() or origin.lower() != origin:
            raise ValueError("origin_allowlist_must_be_normalized")
        if origin == "null":
            raise ValueError("opaque_origin_not_allowed")
        if "://" not in origin or origin.endswith("/"):
            raise ValueError("invalid_origin_allowlist")
        normalized.add(origin)
    return frozenset(normalized)


class KernelServer:
    """Serve the v1 protocol on 127.0.0.1 only.

    The pairing token is generated per process and held in memory only. The
    launcher may display it once to the local user; the service never returns
    it over IPC or writes it to logs/files.
    """

    def __init__(
        self,
        registry: TaskRegistry | None = None,
        *,
        allowed_origins: tuple[str, ...] | list[str],
        port: int = 49_621,
        pairing_token: str | None = None,
        max_message_bytes: int = MAX_MESSAGE_BYTES,
        idle_timeout_seconds: float = _IDLE_TIMEOUT_SECONDS,
    ) -> None:
        if isinstance(port, bool) or not isinstance(port, int) or not 0 <= port <= 65_535:
            raise ValueError("invalid_port")
        if not 1_024 <= max_message_bytes <= MAX_MESSAGE_BYTES:
            raise ValueError("invalid_max_message_bytes")
        if not 1 <= idle_timeout_seconds <= 600:
            raise ValueError("invalid_idle_timeout")
        if pairing_token is not None and (
            not isinstance(pairing_token, str)
            or len(pairing_token) < 43
            or any(char not in "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_" for char in pairing_token)
        ):
            raise ValueError("pairing_token_requires_256_bits")
        self.registry = registry if registry is not None else default_task_registry()
        self.allowed_origins = _valid_origin_allowlist(allowed_origins)
        self.port = port
        self.max_message_bytes = max_message_bytes
        self.idle_timeout_seconds = idle_timeout_seconds
        self._pairing_token = pairing_token or secrets.token_urlsafe(32)
        self._server: Server | None = None
        self._tasks: dict[str, _Task] = {}
        self._seen_client_nonces: OrderedDict[str, None] = OrderedDict()
        self._closing = False

    @property
    def pairing_token(self) -> str:
        """Return the startup credential for a trusted launcher to display."""
        return self._pairing_token

    def capabilities(self) -> list[str]:
        return sorted(
            [name for name in _ALLOWED_TASKS if self.registry.supports(name)]
            + ["transport.task_submit_chunked"]
        )

    @property
    def bound_port(self) -> int | None:
        if self._server is None or not self._server.sockets:
            return None
        return int(self._server.sockets[0].getsockname()[1])

    async def start(self) -> None:
        if self._server is not None:
            raise RuntimeError("service_already_started")
        self._closing = False
        try:
            self._server = await serve(
                self._handle_client,
                "127.0.0.1",
                self.port,
                origins=sorted(self.allowed_origins),
                max_size=self.max_message_bytes,
                max_queue=16,
                ping_interval=20,
                ping_timeout=20,
                open_timeout=5,
                compression=None,
                logger=_TRANSPORT_LOGGER,
            )
        except OSError as exc:
            raise KernelTaskError("service_port_unavailable") from exc
        _safe_log("service_started", host="127.0.0.1", port=self.bound_port, protocol=PROTOCOL_VERSION)

    async def close(self) -> None:
        self._closing = True
        if self._server is not None:
            self._server.close()
        for task in self._tasks.values():
            if task.worker and not task.worker.done():
                if not task.terminal and task.status != "cancel_requested":
                    task.status = "cancel_requested"
                    task.emit("cancel_requested", {})
                task.worker.cancel()
        if self._server is not None:
            await self._server.wait_closed()
            self._server = None
        workers = [task.worker for task in self._tasks.values() if task.worker]
        if workers:
            await asyncio.gather(*workers, return_exceptions=True)
        self._pairing_token = ""
        self._seen_client_nonces.clear()
        _safe_log("service_stopped", protocol=PROTOCOL_VERSION)

    async def __aenter__(self) -> "KernelServer":
        await self.start()
        return self

    async def __aexit__(self, *_exc: Any) -> None:
        await self.close()

    async def _handle_client(self, websocket: ServerConnection) -> None:
        peer = websocket.remote_address
        if not peer or peer[0] not in {"127.0.0.1", "::1"}:
            await websocket.close(code=1008, reason="loopback_only")
            return
        origin = websocket.request.headers.get("Origin", "")
        if websocket.request.path not in {"/", "/ipc"} or origin not in self.allowed_origins:
            await websocket.close(code=1008, reason="origin_or_path_rejected")
            return
        connection = _Connection(origin=origin)
        try:
            while not self._closing:
                try:
                    raw_message = await asyncio.wait_for(websocket.recv(), timeout=self.idle_timeout_seconds)
                except asyncio.TimeoutError:
                    await websocket.close(code=1001, reason="idle_timeout")
                    return
                except ConnectionClosed:
                    return
                if not isinstance(raw_message, str):
                    await websocket.close(code=1003, reason="text_required")
                    return
                request_data: dict[str, Any] | None = None
                validated_task_id: str | None = None
                try:
                    request_data = decode_json_message(raw_message.encode("utf-8"))
                    # Validate task correlation independently before later
                    # envelope fields (for example target digest) can fail.
                    # Only a canonical UUID is ever reflected in an error.
                    validated_task_id = task_id_if_valid(request_data)
                    validated_request = validate_request(request_data)
                    validated_task_id = validated_request["task_id"]
                    response, should_close = await self._dispatch(validated_request, connection)
                except ProtocolError as exc:
                    message_id = request_data.get("message_id") if request_data else None
                    if not isinstance(message_id, str):
                        await websocket.close(code=1008, reason="invalid_request")
                        return
                    response = _json_response(message_id, validated_task_id, status="failed", error=(exc.code, exc.retryable))
                    should_close = exc.code in {"protocol_version_unsupported", "authentication_failed", "replay_rejected"}
                response["auth_mac"] = (
                    response_auth_mac(connection.session_key, response)
                    if connection.authenticated and connection.session_key is not None else None
                )
                await websocket.send(canonical_json(response).decode("utf-8"))
                if should_close:
                    await websocket.close(code=1008, reason="protocol_state")
                    return
        except (ConnectionClosed, ConnectionError, OSError, ProtocolError):
            pass
        finally:
            for task_id in tuple(connection.pending_uploads):
                self._drop_task_upload(connection, task_id)

    async def _dispatch(self, raw_request: dict[str, Any], connection: _Connection) -> tuple[dict[str, Any], bool]:
        # The network handler validates the complete envelope before calling
        # this method. Keeping the validated task ID there lets protocol errors
        # raised after envelope validation retain their task correlation.
        request = raw_request
        request_id = request["message_id"]
        task_id = request["task_id"]

        # Authenticate every non-handshake envelope before looking in the
        # message cache, so a cached response cannot be used to bypass the MAC.
        if request["operation"] not in {"session.hello", "session.prove"} and connection.authenticated:
            if connection.session_key is None or not verify_message_auth_mac(
                connection.session_key, request, request["auth_mac"]
            ):
                raise ProtocolError("authentication_failed")

        digest = _message_digest(request)
        cached = connection.responses.get(request_id)
        if cached is not None:
            if not hmac.compare_digest(cached[0], digest):
                raise ProtocolError("replay_rejected")
            return cached[1], False

        if not connection.hello_seen:
            if request["operation"] != "session.hello" or task_id is not None or request["target"] is not None:
                connection.hello_seen = True
                response = _json_response(request_id, task_id, status="failed", error=("pairing_required", False))
                return self._cache_response(connection, request_id, digest, response), True
            connection.hello_seen = True
        elif not connection.authenticated:
            if request["operation"] != "session.prove" or task_id is not None or request["target"] is not None:
                response = _json_response(request_id, task_id, status="failed", error=("pairing_required", False))
                return self._cache_response(connection, request_id, digest, response), True
        elif request["operation"] in {"session.hello", "session.prove"}:
            raise ProtocolError("replay_rejected")

        if request["operation"] == "session.hello":
            response = self._hello(request, connection)
        elif request["operation"] == "session.prove":
            response = self._prove(request, connection)
        else:
            if not connection.authenticated:
                return _json_response(request_id, task_id, status="failed", error=("unauthenticated", False)), False
            response = await self._authenticated_request(request, connection)
        self._cache_response(connection, request_id, digest, response)
        return response, False

    @staticmethod
    def _cache_response(
        connection: _Connection, request_id: str, digest: str, response: dict[str, Any]
    ) -> dict[str, Any]:
        connection.responses[request_id] = (digest, response)
        connection.responses.move_to_end(request_id)
        while len(connection.responses) > _MESSAGE_CACHE_SIZE:
            connection.responses.popitem(last=False)
        return response

    def _hello(self, request: dict[str, Any], connection: _Connection) -> dict[str, Any]:
        request_id = request["message_id"]
        payload = request["payload"]
        required = {"client_id", "client_version", "core_version", "client_nonce", "protocol_versions", "capabilities"}
        if set(payload) != required:
            raise ProtocolError("invalid_request")
        if not isinstance(payload["client_id"], str) or not 1 <= len(payload["client_id"]) <= 128:
            raise ProtocolError("invalid_request")
        for key in ("client_version", "core_version"):
            if not isinstance(payload[key], str) or not 1 <= len(payload[key]) <= 128:
                raise ProtocolError("invalid_request")
        nonce = payload["client_nonce"]
        if not isinstance(nonce, str) or not _NONCE.fullmatch(nonce):
            raise ProtocolError("invalid_request")
        if nonce in self._seen_client_nonces:
            raise ProtocolError("replay_rejected")
        protocols = payload["protocol_versions"]
        capabilities = payload["capabilities"]
        if not isinstance(protocols, list) or not all(isinstance(item, str) for item in protocols):
            raise ProtocolError("invalid_request")
        if PROTOCOL_VERSION not in protocols:
            raise ProtocolError("protocol_version_unsupported")
        if not isinstance(capabilities, list) or len(capabilities) > 32 or not all(
            isinstance(item, str) and len(item) <= 64 for item in capabilities
        ):
            raise ProtocolError("invalid_request")
        self._seen_client_nonces[nonce] = None
        while len(self._seen_client_nonces) > 4_096:
            self._seen_client_nonces.popitem(last=False)
        server_nonce = secrets.token_urlsafe(32)
        challenge = _PendingChallenge(
            challenge_id=str(uuid.uuid4()),
            session_id=str(uuid.uuid4()),
            client_nonce=nonce,
            server_nonce=server_nonce,
            expires_at=time.monotonic() + _CHALLENGE_SECONDS,
        )
        connection.pending = challenge
        connection.client_id = payload["client_id"]
        return _json_response(request_id, None, status="challenge", result={
            "challenge_id": challenge.challenge_id,
            "session_id": challenge.session_id,
            "client_nonce": challenge.client_nonce,
            "server_nonce": challenge.server_nonce,
            "expires_in_ms": int(_CHALLENGE_SECONDS * 1_000),
            "protocol": PROTOCOL_VERSION,
        })

    def _prove(self, request: dict[str, Any], connection: _Connection) -> dict[str, Any]:
        request_id = request["message_id"]
        challenge = connection.pending
        if challenge is None or time.monotonic() > challenge.expires_at:
            connection.pending = None
            raise ProtocolError("pairing_required")
        payload = request["payload"]
        required = {"challenge_id", "session_id", "client_nonce", "server_nonce", "proof"}
        if set(payload) != required:
            raise ProtocolError("invalid_request")
        if any(payload[key] != getattr(challenge, key) for key in ("challenge_id", "session_id", "client_nonce", "server_nonce")):
            connection.pending = None
            raise ProtocolError("replay_rejected")
        proof = payload["proof"]
        if not isinstance(proof, str) or len(proof) != 64:
            connection.pending = None
            raise ProtocolError("authentication_failed")
        signed = "\0".join((PROTOCOL_VERSION, challenge.challenge_id, challenge.session_id,
                            challenge.client_nonce, challenge.server_nonce)).encode("utf-8")
        expected = hmac.new(self._pairing_token.encode("ascii"), signed, hashlib.sha256).hexdigest()
        if not hmac.compare_digest(proof, expected):
            connection.pending = None
            raise ProtocolError("authentication_failed")
        connection.session_key = derive_session_key(self._pairing_token, signed, proof)
        connection.session_id = challenge.session_id
        connection.authenticated = True
        connection.pending = None
        _safe_log("session_authenticated", session_id=connection.session_id, client_id=connection.client_id,
                  origin=connection.origin, protocol=PROTOCOL_VERSION)
        return _json_response(request_id, None, status="succeeded", result={
            "authenticated": True,
            "session_id": connection.session_id,
            "protocol": PROTOCOL_VERSION,
            "kernel_version": "0.1.0",
            "capabilities": self.capabilities(),
        })

    async def _authenticated_request(self, request: dict[str, Any], connection: _Connection) -> dict[str, Any]:
        operation = request["operation"]
        if operation == "health.get":
            if request["task_id"] is not None or request["target"] is not None or request["payload"]:
                raise ProtocolError("invalid_request")
            return _json_response(request["message_id"], None, status="succeeded", result={
                "ready": not self._closing,
                "protocol": PROTOCOL_VERSION,
                "kernel_version": "0.1.0",
                "capabilities": self.capabilities(),
            })
        if operation == "eda.status.get":
            if request["task_id"] is not None or request["target"] is not None or request["payload"]:
                raise ProtocolError("invalid_request")
            result = await asyncio.to_thread(_read_eda_status)
            return _json_response(request["message_id"], None, status="succeeded", result=result)
        if operation == "eda.extension.status.get":
            if request["task_id"] is not None or request["target"] is not None or request["payload"]:
                raise ProtocolError("invalid_request")
            result = await asyncio.to_thread(_read_eda_extension_status)
            return _json_response(request["message_id"], None, status="succeeded", result=result)
        if operation == "eda.capabilities.get":
            if request["task_id"] is not None or request["target"] is not None or request["payload"]:
                raise ProtocolError("invalid_request")
            result = await asyncio.to_thread(_read_eda_capability_summary)
            return _json_response(request["message_id"], None, status="succeeded", result=result)
        if operation in {"task.submit.begin", "task.submit.chunk",
                         "task.submit.commit", "task.submit.abort"}:
            if request["target"] is None or request["task_id"] is None:
                raise ProtocolError("target_mismatch")
            return await self._handle_task_submit_upload(request, connection)
        if operation not in {"task.submit", "task.status", "task.cancel"}:
            raise ProtocolError("invalid_request")
        if request["target"] is None:
            raise ProtocolError("target_mismatch")
        if request["task_id"] is None:
            raise ProtocolError("invalid_request")
        if operation == "task.submit":
            return await self._submit(request)
        task = self._task_for(request["task_id"], request["target"])
        if operation == "task.status":
            if set(request["payload"]) != {"after_sequence"}:
                raise ProtocolError("invalid_request")
            after = request["payload"]["after_sequence"]
            if isinstance(after, bool) or not isinstance(after, int) or after < 0:
                raise ProtocolError("event_cursor_invalid")
            if after > task.sequence:
                raise ProtocolError("event_cursor_invalid")
            if task.events and after < task.events[0].sequence - 1:
                raise ProtocolError("event_cursor_invalid")
            result: dict[str, Any] = {
                "task_id": task.task_id,
                "status": task.status,
                "events": [event.as_dict(task.task_id) for event in task.events if event.sequence > after],
                "last_sequence": task.sequence,
            }
            if task.status == "succeeded" and task.result is not None:
                result["result"] = task.result
                result["result_sha256"] = canonical_sha256(task.result)
            if task.error is not None:
                result["error"] = {"code": task.error[0], "retryable": task.error[1]}
            return _json_response(request["message_id"], task.task_id, status="succeeded", result=result)
        if request["payload"]:
            raise ProtocolError("invalid_request")
        if not task.terminal and task.worker is not None:
            if task.status != "cancel_requested":
                task.status = "cancel_requested"
                task.emit("cancel_requested", {})
                if self.registry.cancellation_safe(task.task_type):
                    task.worker.cancel()
            return _json_response(request["message_id"], task.task_id, status=task.status, result={
                "task_id": task.task_id,
                "status": task.status,
            })
        return _json_response(request["message_id"], task.task_id, status="succeeded", result={
            "task_id": task.task_id,
            "status": task.status,
        })

    async def _handle_task_submit_upload(
        self, request: dict[str, Any], connection: _Connection
    ) -> dict[str, Any]:
        operation = request["operation"]
        task_id = request["task_id"]
        target = request["target"]
        payload = request["payload"]
        assert isinstance(task_id, str) and isinstance(target, dict)
        now = time.monotonic()
        expired_current = False
        for stale_id, upload in list(connection.pending_uploads.items()):
            if now - upload.started_at > _TASK_SUBMIT_UPLOAD_TTL_SECONDS:
                self._drop_task_upload(connection, stale_id)
                expired_current = expired_current or stale_id == task_id

        if operation == "task.submit.begin":
            if set(payload) != {"task_type", "input_bytes", "input_sha256"}:
                raise ProtocolError("invalid_request")
            task_type = payload["task_type"]
            input_bytes = payload["input_bytes"]
            input_sha256 = payload["input_sha256"]
            if not isinstance(task_type, str) or not self.registry.supports(task_type):
                raise ProtocolError("capability_unavailable")
            if (isinstance(input_bytes, bool) or not isinstance(input_bytes, int)
                    or not MAX_MESSAGE_BYTES < input_bytes <= MAX_TASK_INPUT_BYTES):
                raise ProtocolError("task_input_size_invalid")
            if (not isinstance(input_sha256, str) or len(input_sha256) != 64
                    or any(character not in "0123456789abcdef" for character in input_sha256)):
                raise ProtocolError("invalid_request")
            current = connection.pending_uploads.get(task_id)
            if current is not None:
                if (current.task_type == task_type and current.input_bytes == input_bytes
                        and hmac.compare_digest(current.input_sha256, input_sha256)
                        and current.target["target_sha256"] == target["target_sha256"]):
                    return _json_response(request["message_id"], task_id, status="succeeded", result={
                        "ready": True, "received_bytes": len(current.received),
                        "next_chunk_index": current.next_chunk_index,
                    })
                self._drop_task_upload(connection, task_id)
                raise ProtocolError("idempotency_conflict")
            if connection.pending_uploads:
                raise ProtocolError("upload_in_progress", retryable=True)
            ttl_seconds = _TASK_SUBMIT_UPLOAD_TTL_SECONDS
            upload = _PendingTaskUpload(
                task_type=task_type, target=target, input_bytes=input_bytes,
                input_sha256=input_sha256, started_at=now,
            )
            connection.pending_uploads[task_id] = upload
            upload.expiry_task = asyncio.create_task(
                self._expire_task_submit_upload(connection, task_id, upload, ttl_seconds)
            )
            return _json_response(request["message_id"], task_id, status="succeeded", result={
                "ready": True, "received_bytes": 0, "next_chunk_index": 0,
                "chunk_bytes": _TASK_SUBMIT_CHUNK_BYTES,
            })

        current = connection.pending_uploads.get(task_id)
        if operation == "task.submit.abort":
            if payload:
                self._drop_task_upload(connection, task_id)
                raise ProtocolError("invalid_request")
            if current is not None and current.target["target_sha256"] != target["target_sha256"]:
                self._drop_task_upload(connection, task_id)
                raise ProtocolError("target_mismatch")
            aborted = self._drop_task_upload(connection, task_id) is not None
            return _json_response(request["message_id"], task_id, status="succeeded",
                                  result={"aborted": aborted})
        if current is None:
            raise ProtocolError("upload_expired" if expired_current else "upload_not_found")
        if current.target["target_sha256"] != target["target_sha256"]:
            self._drop_task_upload(connection, task_id)
            raise ProtocolError("target_mismatch")
        if now - current.started_at > _TASK_SUBMIT_UPLOAD_TTL_SECONDS:
            self._drop_task_upload(connection, task_id)
            raise ProtocolError("upload_expired")

        if operation == "task.submit.chunk":
            if set(payload) != {"chunk_index", "chunk_base64"}:
                self._drop_task_upload(connection, task_id)
                raise ProtocolError("invalid_request")
            chunk_index = payload["chunk_index"]
            chunk_base64 = payload["chunk_base64"]
            if (isinstance(chunk_index, bool) or not isinstance(chunk_index, int)
                    or chunk_index != current.next_chunk_index):
                self._drop_task_upload(connection, task_id)
                raise ProtocolError("upload_chunk_order_invalid")
            if not isinstance(chunk_base64, str) or len(chunk_base64) > 4 * ((_TASK_SUBMIT_CHUNK_BYTES + 2) // 3):
                self._drop_task_upload(connection, task_id)
                raise ProtocolError("upload_chunk_invalid")
            try:
                chunk = base64.b64decode(chunk_base64, validate=True)
            except (binascii.Error, ValueError):
                self._drop_task_upload(connection, task_id)
                raise ProtocolError("upload_chunk_invalid") from None
            remaining = current.input_bytes - len(current.received)
            if remaining <= 0:
                self._drop_task_upload(connection, task_id)
                raise ProtocolError("upload_chunk_invalid")
            expected_size = min(_TASK_SUBMIT_CHUNK_BYTES, remaining)
            if len(chunk) != expected_size:
                self._drop_task_upload(connection, task_id)
                raise ProtocolError("upload_chunk_invalid")
            current.received.extend(chunk)
            current.next_chunk_index += 1
            return _json_response(request["message_id"], task_id, status="succeeded", result={
                "received_bytes": len(current.received),
                "next_chunk_index": current.next_chunk_index,
            })

        if set(payload) != {"input_sha256"}:
            self._drop_task_upload(connection, task_id)
            raise ProtocolError("invalid_request")
        if payload["input_sha256"] != current.input_sha256:
            self._drop_task_upload(connection, task_id)
            raise ProtocolError("upload_digest_mismatch")
        raw_input = bytes(current.received)
        if len(raw_input) != current.input_bytes or not hmac.compare_digest(
            hashlib.sha256(raw_input).hexdigest(), current.input_sha256
        ):
            self._drop_task_upload(connection, task_id)
            raise ProtocolError("upload_digest_mismatch")
        try:
            task_input = decode_json_message(raw_input, max_bytes=MAX_TASK_INPUT_BYTES)
            if canonical_json(task_input, max_bytes=MAX_TASK_INPUT_BYTES) != raw_input:
                raise ProtocolError("upload_payload_not_canonical")
        except ProtocolError:
            self._drop_task_upload(connection, task_id)
            raise
        self._drop_task_upload(connection, task_id)
        submit_request = {
            **request,
            "operation": "task.submit",
            "payload": {
                "task_type": current.task_type,
                "input": task_input,
                "input_sha256": current.input_sha256,
            },
        }
        return await self._submit(submit_request)

    def _drop_task_upload(self, connection: _Connection, task_id: str) -> _PendingTaskUpload | None:
        upload = connection.pending_uploads.pop(task_id, None)
        if upload is not None and upload.expiry_task is not None:
            if upload.expiry_task is not asyncio.current_task():
                upload.expiry_task.cancel()
        return upload

    async def _expire_task_submit_upload(
        self, connection: _Connection, task_id: str, upload: _PendingTaskUpload, ttl_seconds: float
    ) -> None:
        try:
            await asyncio.sleep(ttl_seconds)
        except asyncio.CancelledError:
            return
        if connection.pending_uploads.get(task_id) is upload:
            connection.pending_uploads.pop(task_id, None)

    async def _submit(self, request: dict[str, Any]) -> dict[str, Any]:
        payload = validate_task_payload(request["payload"])
        task_type = payload["task_type"]
        if not self.registry.supports(task_type):
            raise ProtocolError("capability_unavailable")
        task_id = request["task_id"]
        assert task_id is not None
        request_sha = request_idempotency_digest(request)
        existing = self._tasks.get(task_id)
        if existing is not None:
            if not hmac.compare_digest(existing.request_sha256, request_sha):
                raise ProtocolError("idempotency_conflict")
            return _json_response(request["message_id"], task_id, status="succeeded", result={
                "task_id": task_id,
                "status": existing.status,
                "request_sha256": existing.request_sha256,
            })
        self._prune_tasks()
        if len(self._tasks) >= _MAX_TASK_COUNT:
            raise ProtocolError("service_not_ready", retryable=True)
        sent_at = datetime.fromisoformat(request["sent_at"].replace("Z", "+00:00"))
        age_seconds = max(0.0, (datetime.now(timezone.utc) - sent_at.astimezone(timezone.utc)).total_seconds())
        remaining_seconds = request["deadline_ms"] / 1_000 - age_seconds
        if remaining_seconds <= 0:
            raise ProtocolError("deadline_exceeded")
        deadline_at = time.monotonic() + remaining_seconds
        task = _Task(
            task_id=task_id,
            request_sha256=request_sha,
            task_type=task_type,
            target=request["target"],
            input=payload["input"],
            deadline_at=deadline_at,
        )
        task.emit("accepted", {"request_sha256": request_sha, "target_sha256": request["target"]["target_sha256"]})
        self._tasks[task_id] = task
        task.worker = asyncio.create_task(self._run_task(task), name=f"pcb-agent-ipc-{task_id}")
        task.worker.add_done_callback(lambda worker, current=task: self._finalize_cancelled_before_start(current, worker))
        _safe_log("task_accepted", task_id=task_id, task_type=task_type, target_sha256=request["target"]["target_sha256"])
        return _json_response(request["message_id"], task_id, status="accepted", result={
            "task_id": task_id,
            "status": task.status,
            "request_sha256": request_sha,
        })

    @staticmethod
    def _finalize_cancelled_before_start(task: _Task, worker: asyncio.Task[None]) -> None:
        # A task cancelled before its coroutine gets its first event-loop turn
        # never enters _run_task's CancelledError handler.
        if task.status != "cancel_requested" or not worker.cancelled():
            return
        task.status = "cancelled"
        task.result = None
        task.emit("cancelled", {})
        _safe_log("task_finished", task_id=task.task_id, status=task.status,
                  target_sha256=task.target["target_sha256"], result_sha256=None, error_code=None)

    async def _run_task(self, task: _Task) -> None:
        if task.status == "cancel_requested":
            task.status = "cancelled"
            task.emit("cancelled", {})
            _safe_log("task_finished", task_id=task.task_id, status=task.status,
                      target_sha256=task.target["target_sha256"], result_sha256=None, error_code=None)
            return
        task.status = "running"
        task.emit("running", {})
        _safe_log("task_running", task_id=task.task_id, task_type=task.task_type,
                  target_sha256=task.target["target_sha256"])
        execution: asyncio.Task[dict[str, Any]] | None = None

        async def wait_for_execution() -> None:
            while execution is not None and not execution.done():
                try:
                    await asyncio.shield(execution)
                except asyncio.CancelledError:
                    if asyncio.current_task().cancelling():
                        if task.status != "cancel_requested":
                            task.status = "cancel_requested"
                            task.emit("cancel_requested", {})
                        continue
                    break
                except Exception:
                    break

        try:
            remaining = task.deadline_at - time.monotonic()
            if remaining <= 0:
                raise asyncio.TimeoutError
            execution = asyncio.create_task(self.registry.run(task.task_type, task.input, task.target))
            result = await asyncio.wait_for(asyncio.shield(execution), remaining)
            if task.status == "cancel_requested":
                task.status = "cancelled"
                task.result = None
                task.emit("cancelled", {})
            elif time.monotonic() >= task.deadline_at:
                raise asyncio.TimeoutError
            else:
                task.result = result
                task.status = "succeeded"
                task.emit("succeeded", {"result_sha256": canonical_sha256(result)})
        except asyncio.CancelledError:
            if task.status != "cancel_requested":
                task.status = "cancel_requested"
                task.emit("cancel_requested", {})
            if execution is not None and self.registry.cancellation_safe(task.task_type):
                execution.cancel()
            await wait_for_execution()
            task.status = "cancelled"
            task.result = None
            task.emit("cancelled", {})
            raise
        except asyncio.TimeoutError:
            if execution is not None:
                if self.registry.cancellation_safe(task.task_type):
                    execution.cancel()
                await wait_for_execution()
            if task.status == "cancel_requested":
                task.status = "cancelled"
                task.result = None
                task.emit("cancelled", {})
                return
            task.status = "failed"
            task.error = ("deadline_exceeded", False)
            task.emit("failed", {"code": "deadline_exceeded"})
        except KernelTaskError as exc:
            task.status = "failed"
            task.error = (exc.code, exc.retryable)
            task.emit("failed", {"code": exc.code})
        except Exception:
            task.status = "failed"
            task.error = ("internal_error", False)
            task.emit("failed", {"code": "internal_error"})
        finally:
            _safe_log("task_finished", task_id=task.task_id, status=task.status,
                      target_sha256=task.target["target_sha256"],
                      result_sha256=canonical_sha256(task.result) if task.result is not None else None,
                      error_code=task.error[0] if task.error else None)

    def _task_for(self, task_id: str, target: dict[str, Any]) -> _Task:
        task = self._tasks.get(task_id)
        if task is None:
            raise ProtocolError("task_not_found")
        if task.target["target_sha256"] != target["target_sha256"]:
            raise ProtocolError("target_mismatch")
        return task

    def _prune_tasks(self) -> None:
        now = time.monotonic()
        expired = [key for key, task in self._tasks.items() if task.terminal and now - task.deadline_at > 3_600]
        for key in expired:
            self._tasks.pop(key, None)


def _read_eda_status() -> dict[str, Any]:
    from pcb_agent.adapters.lceda.cli import CliError, OfficialCli

    try:
        return OfficialCli(timeout=8).read_only_status()
    except CliError as exc:
        if exc.code == "cli_timeout":
            raise ProtocolError("eda_cli_timeout", retryable=True) from None
        if exc.code.startswith("invalid_") or exc.code in {
            "invalid_json_envelope", "missing_boolean_ok", "missing_business_value", "cli_reported_failure",
            "duplicate_json_key", "nonfinite_json_constant", "nonfinite_json_number",
        }:
            raise ProtocolError("eda_cli_invalid_response") from None
        raise ProtocolError("eda_cli_unavailable", retryable=True) from None
    except Exception:
        raise ProtocolError("eda_status_unavailable", retryable=True) from None


def _read_eda_extension_status() -> dict[str, Any]:
    from pcb_agent.adapters.lceda.cli import CliError, OfficialCli

    try:
        # The CLI helper checks at most eight sessions concurrently. The
        # installed CLI takes several seconds to answer read-only queries.
        return OfficialCli(timeout=8).read_only_extension_status()
    except CliError as exc:
        if exc.code == "cli_timeout":
            raise ProtocolError("eda_cli_timeout", retryable=True) from None
        if exc.code.startswith("invalid_") or exc.code in {
            "invalid_json_envelope", "missing_boolean_ok", "missing_business_value", "cli_reported_failure",
            "duplicate_json_key", "nonfinite_json_constant", "nonfinite_json_number",
        }:
            raise ProtocolError("eda_cli_invalid_response") from None
        raise ProtocolError("eda_extension_status_unavailable", retryable=True) from None
    except Exception:
        raise ProtocolError("eda_extension_status_unavailable", retryable=True) from None


def _read_eda_capability_summary() -> dict[str, Any]:
    from pcb_agent.adapters.lceda.cli import CliError, OfficialCli

    try:
        return OfficialCli(timeout=8).read_only_capability_summary()
    except CliError as exc:
        if exc.code == "cli_timeout":
            raise ProtocolError("eda_cli_timeout", retryable=True) from None
        if exc.code.startswith("invalid_") or exc.code in {
            "invalid_json_envelope", "missing_boolean_ok", "missing_business_value", "cli_reported_failure",
            "duplicate_json_key", "nonfinite_json_constant", "nonfinite_json_number",
        }:
            raise ProtocolError("eda_cli_invalid_response") from None
        raise ProtocolError("eda_cli_unavailable", retryable=True) from None
    except Exception:
        raise ProtocolError("eda_cli_capabilities_unavailable", retryable=True) from None
