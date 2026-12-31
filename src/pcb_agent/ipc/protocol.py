"""Strict JSON envelope validation and canonical digests for IPC v1."""
from __future__ import annotations

from datetime import datetime, timezone
import hashlib
import hmac
import json
import re
import uuid
from typing import Any, Mapping


PROTOCOL_VERSION = "pcb-agent-ipc/1"
MAX_MESSAGE_BYTES = 1_048_576
MAX_TASK_INPUT_BYTES = 32 * 1_024 * 1_024
MAX_JSON_DEPTH = 48
MAX_JSON_NODES = 100_000
MAX_DEADLINE_MS = 120_000
_SHA256 = re.compile(r"^[0-9a-f]{64}$")
_RUN_MODES = {"online", "half_offline", "offline", "unknown"}
_DOC_KINDS = {"schematic", "pcb"}
_NONCE = re.compile(r"^[A-Za-z0-9_-]{32,128}$")
_RFC3339 = re.compile(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$")
_AUTH_MAC = re.compile(r"^[0-9a-f]{64}$")


class ProtocolError(ValueError):
    """A safe, stable protocol failure that may be returned to a caller."""

    def __init__(self, code: str, *, retryable: bool = False) -> None:
        super().__init__(code)
        self.code = code
        self.retryable = retryable


def canonical_json(value: Any, *, max_bytes: int = MAX_MESSAGE_BYTES) -> bytes:
    """Encode JSON deterministically across Python and JavaScript clients.

    Object keys use UTF-16 code-unit ordering (the ordering used by JavaScript
    string comparison); numbers are restricted to safe integers. Decimal
    measurements must be serialized as strings, which avoids binary-float
    formatting differences in cross-language signatures and digests.
    """
    def normalize_text(item: str) -> str:
        """Normalize valid UTF-16 surrogate pairs and reject unpaired halves."""
        result: list[str] = []
        index = 0
        while index < len(item):
            code = ord(item[index])
            if 0xD800 <= code <= 0xDBFF:
                if index + 1 >= len(item):
                    raise ProtocolError("invalid_request")
                low = ord(item[index + 1])
                if not 0xDC00 <= low <= 0xDFFF:
                    raise ProtocolError("invalid_request")
                result.append(chr(0x10000 + ((code - 0xD800) << 10) + low - 0xDC00))
                index += 2
                continue
            if 0xDC00 <= code <= 0xDFFF:
                raise ProtocolError("invalid_request")
            result.append(item[index])
            index += 1
        return "".join(result)

    def normalize(item: Any) -> Any:
        if item is None or isinstance(item, bool):
            return item
        if isinstance(item, str):
            return normalize_text(item)
        if isinstance(item, int):
            if abs(item) > 9_007_199_254_740_991:
                raise ProtocolError("invalid_request")
            return item
        if isinstance(item, float):
            raise ProtocolError("invalid_request")
        if isinstance(item, list):
            return [normalize(child) for child in item]
        if isinstance(item, dict):
            if any(not isinstance(key, str) for key in item):
                raise ProtocolError("invalid_request")
            ordered: dict[str, Any] = {}
            normalized_keys = [(normalize_text(key), key) for key in item]
            normalized_keys.sort(key=lambda pair: pair[0].encode("utf-16-be", errors="strict"))
            for normalized_key, original_key in normalized_keys:
                if normalized_key in ordered:
                    raise ProtocolError("invalid_request")
                ordered[normalized_key] = normalize(item[original_key])
            return ordered
        raise ProtocolError("invalid_request")

    try:
        text = json.dumps(
            normalize(value),
            ensure_ascii=False,
            allow_nan=False,
            sort_keys=False,
            separators=(",", ":"),
        )
    except (TypeError, ValueError, RecursionError, UnicodeError) as exc:
        raise ProtocolError("invalid_request") from exc
    try:
        encoded = text.encode("utf-8", errors="strict")
    except UnicodeError as exc:
        raise ProtocolError("invalid_request") from exc
    if len(encoded) > max_bytes:
        raise ProtocolError("message_too_large")
    return encoded


def canonical_sha256(value: Any, *, max_bytes: int = MAX_MESSAGE_BYTES) -> str:
    return hashlib.sha256(canonical_json(value, max_bytes=max_bytes)).hexdigest()


def _check_json_tree(value: Any) -> None:
    stack: list[tuple[Any, int]] = [(value, 0)]
    nodes = 0
    while stack:
        item, depth = stack.pop()
        nodes += 1
        if nodes > MAX_JSON_NODES or depth > MAX_JSON_DEPTH:
            raise ProtocolError("invalid_request")
        if isinstance(item, dict):
            if any(not isinstance(key, str) for key in item):
                raise ProtocolError("invalid_request")
            stack.extend((child, depth + 1) for child in item.values())
        elif isinstance(item, list):
            stack.extend((child, depth + 1) for child in item)
        elif isinstance(item, float):
            raise ProtocolError("invalid_request")


def decode_json_message(data: bytes, *, max_bytes: int = MAX_MESSAGE_BYTES) -> dict[str, Any]:
    if len(data) > max_bytes:
        raise ProtocolError("message_too_large")
    try:
        text = data.decode("utf-8", errors="strict")
        value = json.loads(
            text,
            object_pairs_hook=_unique_object,
            parse_constant=lambda _value: (_ for _ in ()).throw(ValueError()),
        )
    except (UnicodeDecodeError, json.JSONDecodeError, ValueError, RecursionError) as exc:
        raise ProtocolError("invalid_request") from exc
    if not isinstance(value, dict):
        raise ProtocolError("invalid_request")
    _check_json_tree(value)
    return value


def _unique_object(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
    result: dict[str, Any] = {}
    for key, value in pairs:
        if key in result:
            raise ProtocolError("invalid_request")
        result[key] = value
    return result


def _exact_keys(value: Any, keys: set[str], code: str = "invalid_request") -> dict[str, Any]:
    if not isinstance(value, dict) or set(value) != keys:
        raise ProtocolError(code)
    return value


def _uuid(value: Any, *, optional: bool = False) -> str | None:
    if value is None and optional:
        return None
    if not isinstance(value, str):
        raise ProtocolError("invalid_request")
    try:
        parsed = uuid.UUID(value)
    except (ValueError, AttributeError) as exc:
        raise ProtocolError("invalid_request") from exc
    if str(parsed) != value:
        raise ProtocolError("invalid_request")
    return value


def task_id_if_valid(value: Any) -> str | None:
    """Return a canonical request task UUID without trusting other envelope fields.

    This lets an error response retain correlation after a later field fails
    validation, while malformed or non-canonical task IDs are never reflected.
    """
    if not isinstance(value, dict):
        return None
    try:
        return _uuid(value.get("task_id"), optional=True)
    except ProtocolError:
        return None


def _sha(value: Any) -> str:
    if not isinstance(value, str) or not _SHA256.fullmatch(value):
        raise ProtocolError("invalid_request")
    return value


def target_digest(target: Mapping[str, Any]) -> str:
    """Compute target_sha256 over the canonical target without that field.

    This definition is shared with the extension: a target is valid only if
    its project, board, documents and other identity fields are hashed as one
    canonical object. Native IDs remain opaque and are never normalized here.
    """
    value = dict(target)
    value.pop("target_sha256", None)
    return canonical_sha256(value)


def validate_target(value: Any) -> dict[str, Any]:
    target = _exact_keys(value, {
        "adapter_id", "editor_version", "run_mode", "project", "board", "documents", "target_sha256",
    })
    if not isinstance(target["adapter_id"], str) or not 1 <= len(target["adapter_id"]) <= 64:
        raise ProtocolError("invalid_request")
    if not isinstance(target["editor_version"], str) or not 1 <= len(target["editor_version"]) <= 128:
        raise ProtocolError("invalid_request")
    if not isinstance(target["run_mode"], str) or target["run_mode"] not in _RUN_MODES:
        raise ProtocolError("invalid_request")
    for key in ("project", "board"):
        identity = _exact_keys(target[key], {"native_id", "identity_sha256"})
        if not isinstance(identity["native_id"], str) or not 1 <= len(identity["native_id"]) <= 512:
            raise ProtocolError("invalid_request")
        _sha(identity["identity_sha256"])
    docs = target["documents"]
    if not isinstance(docs, list) or len(docs) > 64:
        raise ProtocolError("invalid_request")
    for doc in docs:
        doc = _exact_keys(doc, {"kind", "native_id", "source_sha256", "capture_sha256"})
        if not isinstance(doc["kind"], str) or doc["kind"] not in _DOC_KINDS:
            raise ProtocolError("invalid_request")
        if not isinstance(doc["native_id"], str) or not 1 <= len(doc["native_id"]) <= 512:
            raise ProtocolError("invalid_request")
        if doc["source_sha256"] is not None:
            _sha(doc["source_sha256"])
        _sha(doc["capture_sha256"])
    _sha(target["target_sha256"])
    if target["target_sha256"] != target_digest(target):
        raise ProtocolError("target_mismatch")
    return target


_REQUEST_KEYS = {
    "protocol", "kind", "message_id", "task_id", "sent_at", "deadline_ms", "target", "operation", "payload", "auth_mac",
}


def validate_request(value: Any) -> dict[str, Any]:
    if isinstance(value, dict) and "auth_mac" not in value:
        raise ProtocolError("authentication_failed")
    request = _exact_keys(value, _REQUEST_KEYS)
    if request["protocol"] != PROTOCOL_VERSION or request["kind"] != "request":
        raise ProtocolError("protocol_version_unsupported")
    _uuid(request["message_id"])
    _uuid(request["task_id"], optional=True)
    sent_at = request["sent_at"]
    if not isinstance(sent_at, str) or len(sent_at) > 40 or not _RFC3339.fullmatch(sent_at):
        raise ProtocolError("invalid_request")
    try:
        timestamp = datetime.fromisoformat(sent_at.replace("Z", "+00:00"))
    except ValueError as exc:
        raise ProtocolError("invalid_request") from exc
    if timestamp.tzinfo is None:
        raise ProtocolError("invalid_request")
    now = datetime.now(timezone.utc)
    elapsed_seconds = (now - timestamp.astimezone(timezone.utc)).total_seconds()
    if elapsed_seconds < -30:
        raise ProtocolError("invalid_request")
    deadline = request["deadline_ms"]
    if isinstance(deadline, bool) or not isinstance(deadline, int) or not 1 <= deadline <= MAX_DEADLINE_MS:
        raise ProtocolError("invalid_request")
    if request["target"] is not None:
        request["target"] = validate_target(request["target"])
    if not isinstance(request["operation"], str) or len(request["operation"]) > 64:
        raise ProtocolError("invalid_request")
    auth_mac = request["auth_mac"]
    if request["operation"] in {"session.hello", "session.prove"}:
        if auth_mac is not None:
            raise ProtocolError("invalid_request")
    elif not isinstance(auth_mac, str) or not _AUTH_MAC.fullmatch(auth_mac):
        raise ProtocolError("authentication_failed")
    if not isinstance(request["payload"], dict):
        raise ProtocolError("invalid_request")
    return request


def validate_task_payload(value: Any) -> dict[str, Any]:
    payload = _exact_keys(value, {"task_type", "input", "input_sha256"})
    if not isinstance(payload["task_type"], str):
        raise ProtocolError("invalid_request")
    if payload["task_type"] not in {"model.validate", "geometry.evaluate", "bom.cost.optimize",
                                        "manufacturing.cost.compare", "design.autoplan",
                                        "routing.ir.plan", "routing.ir.retry",
                                        "routing.freerouting.candidate"}:
        raise ProtocolError("capability_unavailable")
    if not isinstance(payload["input"], dict):
        raise ProtocolError("invalid_request")
    _sha(payload["input_sha256"])
    if payload["input_sha256"] != canonical_sha256(
        payload["input"], max_bytes=MAX_TASK_INPUT_BYTES
    ):
        raise ProtocolError("invalid_request")
    return payload


def request_idempotency_digest(request: Mapping[str, Any]) -> str:
    """Hash only the stable task intent, excluding transport timestamps/IDs."""
    return canonical_sha256({
        "protocol": request["protocol"],
        "operation": request["operation"],
        "task_id": request["task_id"],
        "target": request["target"],
        "payload": request["payload"],
    }, max_bytes=MAX_TASK_INPUT_BYTES + MAX_MESSAGE_BYTES)


def derive_session_key(pairing_token: str, proof_message: bytes, proof_hex: str) -> bytes:
    """Derive an in-memory connection key from a successful pairing proof."""
    try:
        token = pairing_token.encode("ascii", errors="strict")
        proof = bytes.fromhex(proof_hex)
    except (AttributeError, UnicodeEncodeError, ValueError) as exc:
        raise ProtocolError("authentication_failed") from exc
    if len(token) < 43 or len(proof) != 32:
        raise ProtocolError("authentication_failed")
    return hmac_sha256(token, b"pcb-agent-session-key\0" + proof_message + proof)


def message_auth_mac(session_key: bytes, message: Mapping[str, Any]) -> str:
    """Compute the mandatory per-message MAC over the canonical unsigned request."""
    if len(session_key) != 32:
        raise ProtocolError("authentication_failed")
    unsigned = dict(message)
    unsigned.pop("auth_mac", None)
    return hmac_sha256(session_key, b"pcb-agent-ipc-message/1\0" + canonical_json(unsigned)).hex()


def verify_message_auth_mac(session_key: bytes, message: Mapping[str, Any], auth_mac: str) -> bool:
    if not isinstance(auth_mac, str) or not _AUTH_MAC.fullmatch(auth_mac):
        return False
    try:
        expected = message_auth_mac(session_key, message)
    except ProtocolError:
        return False
    return hmac.compare_digest(expected, auth_mac)


def response_auth_mac(session_key: bytes, message: Mapping[str, Any]) -> str:
    """Authenticate kernel responses with a distinct direction domain.

    In particular, the session.prove response proves knowledge of the pairing
    token before a client trusts health/task data from a loopback listener.
    """
    if len(session_key) != 32:
        raise ProtocolError("authentication_failed")
    unsigned = dict(message)
    unsigned.pop("auth_mac", None)
    return hmac_sha256(session_key, b"pcb-agent-ipc-response/1\0" + canonical_json(unsigned)).hex()


def verify_response_auth_mac(session_key: bytes, message: Mapping[str, Any]) -> bool:
    auth_mac = message.get("auth_mac")
    if not isinstance(auth_mac, str) or not _AUTH_MAC.fullmatch(auth_mac):
        return False
    try:
        expected = response_auth_mac(session_key, message)
    except ProtocolError:
        return False
    return hmac.compare_digest(expected, auth_mac)


def hmac_sha256(key: bytes, message: bytes) -> bytes:
    return hmac.new(key, message, hashlib.sha256).digest()
