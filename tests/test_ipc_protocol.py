from __future__ import annotations

from datetime import datetime, timezone
import hashlib
import hmac
import json
from pathlib import Path
import unittest
import uuid

from pcb_agent.ipc.protocol import (
    PROTOCOL_VERSION,
    ProtocolError,
    canonical_json,
    canonical_sha256,
    decode_json_message,
    derive_session_key,
    message_auth_mac,
    response_auth_mac,
    target_digest,
    validate_request,
    validate_task_payload,
    validate_target,
    verify_message_auth_mac,
    verify_response_auth_mac,
)


def sample_target() -> dict:
    value = {
        "adapter_id": "lceda",
        "editor_version": "4.1.126",
        "run_mode": "half_offline",
        "project": {"native_id": "opaque-project", "identity_sha256": "a" * 64},
        "board": {"native_id": "opaque-board", "identity_sha256": "b" * 64},
        "documents": [{"kind": "pcb", "native_id": "opaque-pcb", "source_sha256": None,
                       "capture_sha256": "c" * 64}],
    }
    return {**value, "target_sha256": target_digest(value)}


def request(operation: str = "task.submit", *, payload: dict | None = None) -> dict:
    return {
        "protocol": PROTOCOL_VERSION,
        "kind": "request",
        "message_id": str(uuid.uuid4()),
        "task_id": str(uuid.uuid4()),
        "sent_at": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
        "deadline_ms": 30_000,
        "target": sample_target(),
        "operation": operation,
        "payload": payload if payload is not None else {},
        "auth_mac": None if operation in {"session.hello", "session.prove"} else "0" * 64,
    }


class ProtocolTests(unittest.TestCase):
    def test_shared_cross_language_handshake_vector_file(self) -> None:
        vector_path = Path(__file__).parent / "fixtures" / "ipc-auth-vectors.json"
        vector = json.loads(vector_path.read_text(encoding="utf-8"))
        fields = vector["challenge_fields"]
        message = "\0".join(fields).encode("utf-8")
        self.assertEqual(message.hex(), vector["proof_message_hex"])
        proof = hmac.new(vector["pairing_token"].encode("ascii"), message, hashlib.sha256).hexdigest()
        self.assertEqual(proof, vector["proof_hex"])
        session_key = derive_session_key(vector["pairing_token"], message, proof)
        self.assertEqual(session_key.hex(), vector["session_key_hex"])
        unsigned = dict(vector["auth_request"])
        unsigned.pop("auth_mac")
        self.assertEqual(canonical_json(unsigned).decode(), vector["auth_request_canonical_utf8"])
        self.assertEqual(message_auth_mac(session_key, vector["auth_request"]), vector["auth_mac_hex"])

    def test_canonical_json_matches_javascript_utf16_key_order_and_sha256(self) -> None:
        value = {"z": 1, "😀": "板", "a": True}
        encoded = canonical_json(value)
        self.assertEqual(encoded, '{"a":true,"z":1,"😀":"板"}'.encode())
        self.assertEqual(canonical_sha256(value), hashlib.sha256(encoded).hexdigest())

    def test_numeric_floats_and_duplicate_json_keys_are_rejected(self) -> None:
        with self.assertRaises(ProtocolError):
            canonical_json({"x": 1.0})
        with self.assertRaises(ProtocolError):
            decode_json_message(b'{"x":1,"x":2}')
        with self.assertRaises(ProtocolError):
            decode_json_message(b'{"x":NaN}')

    def test_canonical_json_rejects_unpaired_surrogates_with_protocol_error(self) -> None:
        for value in ({"x": "\ud800"}, {"\udfff": "value"}):
            with self.subTest(value_type=type(next(iter(value.values()))).__name__):
                with self.assertRaises(ProtocolError) as caught:
                    canonical_json(value)
                self.assertEqual(caught.exception.code, "invalid_request")
        self.assertEqual(canonical_json({"x": "\ud83d\ude00"}), '{"x":"😀"}'.encode())

    def test_enum_membership_inputs_reject_non_string_json_values_stably(self) -> None:
        for invalid in ([], {}):
            target = sample_target()
            target["run_mode"] = invalid
            with self.subTest(field="run_mode", value=invalid):
                with self.assertRaises(ProtocolError) as caught:
                    validate_target(target)
                self.assertEqual(caught.exception.code, "invalid_request")
            target = sample_target()
            target["documents"][0]["kind"] = invalid
            with self.subTest(field="document.kind", value=invalid):
                with self.assertRaises(ProtocolError) as caught:
                    validate_target(target)
                self.assertEqual(caught.exception.code, "invalid_request")

            with self.subTest(field="task_type", value=invalid):
                with self.assertRaises(ProtocolError) as caught:
                    validate_task_payload({"task_type": invalid, "input": {},
                                           "input_sha256": canonical_sha256({})})
                self.assertEqual(caught.exception.code, "invalid_request")

    def test_remote_task_payload_allowlist_includes_bom_cost_optimizer(self) -> None:
        payload = {"input": {}, "input_sha256": canonical_sha256({})}
        accepted = validate_task_payload({**payload, "task_type": "model.validate"})
        self.assertEqual(accepted["task_type"], "model.validate")
        accepted = validate_task_payload({**payload, "task_type": "geometry.evaluate"})
        self.assertEqual(accepted["task_type"], "geometry.evaluate")
        accepted = validate_task_payload({**payload, "task_type": "bom.cost.optimize"})
        self.assertEqual(accepted["task_type"], "bom.cost.optimize")
        accepted = validate_task_payload({**payload, "task_type": "manufacturing.cost.compare"})
        self.assertEqual(accepted["task_type"], "manufacturing.cost.compare")
        accepted = validate_task_payload({**payload, "task_type": "design.autoplan"})
        self.assertEqual(accepted["task_type"], "design.autoplan")
        route_task = validate_task_payload({**payload, "task_type": "routing.ir.plan"})
        self.assertEqual(route_task["task_type"], "routing.ir.plan")
        retry_task = validate_task_payload({**payload, "task_type": "routing.ir.retry"})
        self.assertEqual(retry_task["task_type"], "routing.ir.retry")
        freerouting_input = {"dsn_base64": "KHBjYik=", "max_passes": 20}
        freerouting_task = validate_task_payload({
            "task_type": "routing.freerouting.candidate",
            "input": freerouting_input,
            "input_sha256": canonical_sha256(freerouting_input),
        })
        self.assertEqual(freerouting_task["task_type"], "routing.freerouting.candidate")
        for task_type in ("g0.compare", "native.execute"):
            with self.subTest(task_type=task_type), self.assertRaises(ProtocolError) as caught:
                validate_task_payload({**payload, "task_type": task_type})
            self.assertEqual(caught.exception.code, "capability_unavailable")

    def test_target_digest_is_bound_and_unknown_fields_rejected(self) -> None:
        target = sample_target()
        self.assertEqual(validate_target(target), target)
        target["board"]["native_id"] = "different"
        with self.assertRaises(ProtocolError) as caught:
            validate_target(target)
        self.assertEqual(caught.exception.code, "target_mismatch")
        value = sample_target()
        value["untrusted"] = "x"
        with self.assertRaises(ProtocolError):
            validate_target(value)
        value = sample_target()
        value["documents"][0]["capture_sha256"] = "d" * 64
        value["target_sha256"] = target_digest(value)
        self.assertEqual(validate_target(value), value)
        value["documents"][0]["source_sha256"] = "not-a-hash"
        value["target_sha256"] = target_digest(value)
        with self.assertRaises(ProtocolError):
            validate_target(value)

    def test_request_rejects_unknown_fields_and_unsupported_major(self) -> None:
        value = request("health.get")
        value.update(task_id=None, target=None)
        self.assertEqual(validate_request(value)["operation"], "health.get")
        value["extra"] = 1
        with self.assertRaises(ProtocolError) as caught:
            validate_request(value)
        self.assertEqual(caught.exception.code, "invalid_request")
        value.pop("extra")
        value["protocol"] = "pcb-agent-ipc/2"
        with self.assertRaises(ProtocolError) as caught:
            validate_request(value)
        self.assertEqual(caught.exception.code, "protocol_version_unsupported")

    def test_request_auth_mac_is_mandatory_and_conditional_on_handshake(self) -> None:
        value = request("health.get")
        self.assertEqual(validate_request(value)["auth_mac"], "0" * 64)
        missing = dict(value)
        missing.pop("auth_mac")
        with self.assertRaises(ProtocolError) as caught:
            validate_request(missing)
        self.assertEqual(caught.exception.code, "authentication_failed")
        for invalid in (None, "A" * 64, "z" * 64, "f" * 63, "é" * 64):
            malformed = dict(value, auth_mac=invalid)
            with self.assertRaises(ProtocolError) as caught:
                validate_request(malformed)
            self.assertEqual(caught.exception.code, "authentication_failed")
        hello = dict(value, operation="session.hello", auth_mac=None)
        self.assertEqual(validate_request(hello)["operation"], "session.hello")
        with self.assertRaises(ProtocolError):
            validate_request(dict(hello, auth_mac="0" * 64))

    def test_handshake_and_message_hmac_vectors_are_deterministic(self) -> None:
        token = "A" * 43
        challenge_fields = [
            PROTOCOL_VERSION,
            "00000000-0000-0000-0000-000000000001",
            "00000000-0000-0000-0000-000000000002",
            "client_nonce_fixed_vector_0123456789",
            "server_nonce_fixed_vector_0123456789",
        ]
        signed = "\0".join(challenge_fields).encode()
        proof = hmac.new(token.encode(), signed, hashlib.sha256).hexdigest()
        key = derive_session_key(token, signed, proof)
        self.assertEqual(len(key), 32)
        message = {"protocol": PROTOCOL_VERSION, "kind": "request", "message_id": "x", "payload": {"value": 1}}
        mac = message_auth_mac(key, message)
        self.assertTrue(verify_message_auth_mac(key, message, mac))
        self.assertFalse(verify_message_auth_mac(key, message, "0" * 64))
        self.assertFalse(verify_message_auth_mac(key, message, "é" * 64))
        self.assertEqual(mac, message_auth_mac(key, json.loads(canonical_json(message))))

    def test_response_mac_proves_server_and_is_direction_bound(self) -> None:
        key = bytes(range(32))
        response = {"protocol": PROTOCOL_VERSION, "kind": "response", "message_id": "example",
                    "result": {"authenticated": True}, "auth_mac": None}
        response["auth_mac"] = response_auth_mac(key, response)
        self.assertTrue(verify_response_auth_mac(key, response))
        self.assertNotEqual(response["auth_mac"], message_auth_mac(key, response))
        self.assertFalse(verify_response_auth_mac(b"x" * 32, response))
        response["result"]["authenticated"] = False
        self.assertFalse(verify_response_auth_mac(key, response))


if __name__ == "__main__":
    unittest.main()
