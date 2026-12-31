from __future__ import annotations

import asyncio
import base64
from copy import deepcopy
from datetime import datetime, timezone
from dataclasses import replace
import hashlib
import hmac
import json
import logging
import threading
import unittest
import uuid
from unittest.mock import patch

from websockets.asyncio.client import connect
from websockets.exceptions import InvalidStatus

from pcb_agent.ipc.protocol import (
    MAX_TASK_INPUT_BYTES,
    PROTOCOL_VERSION,
    canonical_json,
    canonical_sha256,
    derive_session_key,
    message_auth_mac,
    verify_response_auth_mac,
    target_digest,
)
from pcb_agent.ipc.service import KernelServer, KernelTaskError, TaskRegistry, _Task, default_task_registry


ORIGIN = "app://jlceda-extension"
TOKEN = "B" * 43


def target_value() -> dict:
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


def target_for_ir(model) -> dict:
    value = {
        "adapter_id": model.adapter.adapter_id,
        "editor_version": model.adapter.editor_version,
        "run_mode": "unknown",
        "project": {"native_id": model.project.identity.native_id, "identity_sha256": "a" * 64},
        "board": {"native_id": model.project.boards[0].identity.native_id, "identity_sha256": "b" * 64},
        "documents": [
            {"kind": "schematic", "native_id": model.project.schematics[0].identity.native_id,
             "source_sha256": None, "capture_sha256": "a" * 64},
            {"kind": "pcb", "native_id": model.project.boards[0].pcb_document.value.native_id,
             "source_sha256": None, "capture_sha256": "a" * 64},
        ],
    }
    return {**value, "target_sha256": target_digest(value)}


def rehash_target(value: dict) -> dict:
    updated = {**value}
    updated.pop("target_sha256", None)
    return {**updated, "target_sha256": target_digest(updated)}


def envelope(operation: str, *, task_id: str | None = None, target: dict | None = None, payload: dict | None = None) -> dict:
    return {
        "protocol": PROTOCOL_VERSION,
        "kind": "request",
        "message_id": str(uuid.uuid4()),
        "task_id": task_id,
        "sent_at": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
        "deadline_ms": 2_000,
        "target": target,
        "operation": operation,
        "payload": payload or {},
        "auth_mac": None if operation in {"session.hello", "session.prove"} else "0" * 64,
    }


class ServiceTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self) -> None:
        self.registry = TaskRegistry()

        async def echo(value: dict, _target: dict) -> dict:
            return {"echo": value}

        async def slow(_value: dict, _target: dict) -> dict:
            await asyncio.sleep(1)
            return {"done": True}

        async def private(_value: dict, _target: dict) -> dict:
            raise KernelTaskError("safe_code")

        self.slow_handler = slow
        self.private_handler = private
        self.registry.register("model.validate", echo, cancellation_safe=True)
        self.server = KernelServer(self.registry, allowed_origins=[ORIGIN], port=0, pairing_token=TOKEN)
        await self.server.start()
        self.uri = f"ws://127.0.0.1:{self.server.bound_port}/"
        self.target = target_value()
        self.client: object | None = None
        self.session_keys: dict[int, bytes] = {}

    async def asyncTearDown(self) -> None:
        if self.client is not None:
            await self.client.close()
        await self.server.close()

    async def open(self):
        self.client = await connect(self.uri, origin=ORIGIN, compression=None)
        return self.client

    async def send(self, client, value: dict, *, sign: bool = True) -> dict:
        if sign and id(client) in self.session_keys and value["operation"] not in {"session.hello", "session.prove"}:
            value["auth_mac"] = message_auth_mac(self.session_keys[id(client)], value)
        await client.send(json.dumps(value, separators=(",", ":")))
        response = json.loads(await asyncio.wait_for(client.recv(), timeout=2))
        if id(client) in self.session_keys:
            self.assertTrue(verify_response_auth_mac(self.session_keys[id(client)], response),
                            "Authenticated response MAC must verify before trusting results")
        else:
            self.assertIsNone(response["auth_mac"])
        return response

    async def authenticate(self, client) -> dict:
        nonce = "client_nonce_" + uuid.uuid4().hex + uuid.uuid4().hex
        hello = envelope("session.hello", payload={
            "client_id": "test-client",
            "client_version": "test/1",
            "core_version": "0.1.0",
            "client_nonce": nonce,
            "protocol_versions": [PROTOCOL_VERSION],
            "capabilities": [],
        })
        hello.update(task_id=None, target=None)
        challenge_response = await self.send(client, hello)
        challenge = challenge_response["result"]
        signed = "\0".join((
            PROTOCOL_VERSION,
            challenge["challenge_id"],
            challenge["session_id"],
            challenge["client_nonce"],
            challenge["server_nonce"],
        )).encode()
        proof = hmac.new(TOKEN.encode(), signed, hashlib.sha256).hexdigest()
        session_key = derive_session_key(TOKEN, signed, proof)
        prove = envelope("session.prove", payload={**{key: challenge[key] for key in (
            "challenge_id", "session_id", "client_nonce", "server_nonce",
        )}, "proof": proof})
        prove.update(task_id=None, target=None)
        # The client derives this before trusting the prove response. A local
        # service which doesn't know TOKEN cannot forge the server's proof.
        self.session_keys[id(client)] = session_key
        response = await self.send(client, prove)
        return response

    async def submit(self, client, task_id: str, task_type: str, value: dict, *, deadline_ms: int = 2_000) -> dict:
        payload = {"task_type": task_type, "input": value, "input_sha256": canonical_sha256(value)}
        request = envelope("task.submit", task_id=task_id, target=self.target, payload=payload)
        request["deadline_ms"] = deadline_ms
        return await self.send(client, request)

    async def test_chunked_task_submit_binds_order_and_digest_before_queueing(self) -> None:
        client = await self.open()
        await self.authenticate(client)

        async def summarize(value: dict, _target: dict) -> dict:
            return {"received_utf8_bytes": len(value["payload"].encode("utf-8"))}

        self.registry._handlers["model.validate"] = summarize
        oversized_id = str(uuid.uuid4())
        oversized = envelope("task.submit.begin", task_id=oversized_id, target=self.target, payload={
            "task_type": "model.validate",
            "input_bytes": MAX_TASK_INPUT_BYTES + 1,
            "input_sha256": "a" * 64,
        })
        oversized_response = await self.send(client, oversized)
        self.assertEqual(oversized_response["error"]["code"], "task_input_size_invalid")
        self.assertNotIn(oversized_id, self.server._tasks)

        value = {"payload": "板" * 400_000}
        raw_input = canonical_json(value, max_bytes=MAX_TASK_INPUT_BYTES)
        input_sha256 = hashlib.sha256(raw_input).hexdigest()
        task_id = str(uuid.uuid4())
        begin = envelope("task.submit.begin", task_id=task_id, target=self.target, payload={
            "task_type": "model.validate",
            "input_bytes": len(raw_input),
            "input_sha256": input_sha256,
        })
        begin_response = await self.send(client, begin)
        self.assertTrue(begin_response["result"]["ready"])
        chunk_bytes = begin_response["result"]["chunk_bytes"]
        chunks = [raw_input[offset:offset + chunk_bytes] for offset in range(0, len(raw_input), chunk_bytes)]
        received_bytes = 0
        for index, chunk in enumerate(chunks):
            request = envelope("task.submit.chunk", task_id=task_id, target=self.target, payload={
                "chunk_index": index,
                "chunk_base64": base64.b64encode(chunk).decode("ascii"),
            })
            acknowledgement = await self.send(client, request)
            received_bytes += len(chunk)
            self.assertEqual(acknowledgement["result"]["received_bytes"], received_bytes)
            self.assertEqual(acknowledgement["result"]["next_chunk_index"], index + 1)
        self.assertNotIn(task_id, self.server._tasks)

        commit = envelope("task.submit.commit", task_id=task_id, target=self.target, payload={
            "input_sha256": input_sha256,
        })
        accepted = await self.send(client, commit)
        self.assertEqual(accepted["status"], "accepted")
        task = self.server._tasks[task_id]
        await task.worker
        self.assertEqual(task.status, "succeeded")
        self.assertEqual(task.result, {"received_utf8_bytes": len(value["payload"].encode("utf-8"))})
        self.assertIn("transport.task_submit_chunked", self.server.capabilities())

    async def test_chunked_submit_failures_release_staging_and_recover(self) -> None:
        client = await self.open()
        await self.authenticate(client)

        async def summarize(value: dict, _target: dict) -> dict:
            return {"received_utf8_bytes": len(value["payload"].encode("utf-8"))}

        self.registry._handlers["model.validate"] = summarize
        value = {"payload": "x" * (MAX_TASK_INPUT_BYTES // 32)}
        raw_input = canonical_json(value, max_bytes=MAX_TASK_INPUT_BYTES)
        self.assertGreater(len(raw_input), 1_048_576)
        input_sha256 = hashlib.sha256(raw_input).hexdigest()

        async def begin_upload(task_id: str, target: dict | None = None) -> int:
            request = envelope("task.submit.begin", task_id=task_id, target=target or self.target, payload={
                "task_type": "model.validate",
                "input_bytes": len(raw_input),
                "input_sha256": input_sha256,
            })
            response = await self.send(client, request)
            self.assertEqual(response["status"], "succeeded", response.get("error"))
            self.assertTrue(response["result"]["ready"])
            return response["result"]["chunk_bytes"]

        async def push_chunk(task_id: str, index: int, chunk_bytes: int, target: dict | None = None) -> dict:
            start = index * chunk_bytes
            chunk = raw_input[start:start + chunk_bytes]
            return await self.send(client, envelope("task.submit.chunk", task_id=task_id,
                target=target or self.target, payload={
                    "chunk_index": index,
                    "chunk_base64": base64.b64encode(chunk).decode("ascii"),
                }))

        async def assert_protocol_error(response: dict, code: str, task_id: str) -> None:
            self.assertEqual(response["error"]["code"], code)
            self.assertNotIn(task_id, self.server._tasks)

        missing_id = str(uuid.uuid4())
        chunk_bytes = await begin_upload(missing_id)
        await push_chunk(missing_id, 0, chunk_bytes)
        missing_commit = await self.send(client, envelope("task.submit.commit", task_id=missing_id,
            target=self.target, payload={"input_sha256": input_sha256}))
        await assert_protocol_error(missing_commit, "upload_digest_mismatch", missing_id)

        order_id = str(uuid.uuid4())
        chunk_bytes = await begin_upload(order_id)
        order_error = await push_chunk(order_id, 1, chunk_bytes)
        await assert_protocol_error(order_error, "upload_chunk_order_invalid", order_id)

        duplicate_id = str(uuid.uuid4())
        chunk_bytes = await begin_upload(duplicate_id)
        first_chunk = await push_chunk(duplicate_id, 0, chunk_bytes)
        self.assertEqual(first_chunk["status"], "succeeded")
        duplicate_error = await push_chunk(duplicate_id, 0, chunk_bytes)
        await assert_protocol_error(duplicate_error, "upload_chunk_order_invalid", duplicate_id)

        extra_id = str(uuid.uuid4())
        chunk_bytes = await begin_upload(extra_id)
        chunk_count = (len(raw_input) + chunk_bytes - 1) // chunk_bytes
        for index in range(chunk_count):
            response = await push_chunk(extra_id, index, chunk_bytes)
            self.assertEqual(response["status"], "succeeded")
        extra_error = await push_chunk(extra_id, chunk_count, chunk_bytes)
        await assert_protocol_error(extra_error, "upload_chunk_invalid", extra_id)

        digest_id = str(uuid.uuid4())
        chunk_bytes = await begin_upload(digest_id)
        chunk_count = (len(raw_input) + chunk_bytes - 1) // chunk_bytes
        for index in range(chunk_count):
            response = await push_chunk(digest_id, index, chunk_bytes)
            self.assertEqual(response["status"], "succeeded")
        digest_error = await self.send(client, envelope("task.submit.commit", task_id=digest_id,
            target=self.target, payload={"input_sha256": hashlib.sha256(b"wrong digest").hexdigest()}))
        await assert_protocol_error(digest_error, "upload_digest_mismatch", digest_id)

        target_id = str(uuid.uuid4())
        chunk_bytes = await begin_upload(target_id)
        changed_target = deepcopy(self.target)
        changed_target["board"]["native_id"] = "different-board"
        changed_target = rehash_target(changed_target)
        target_error = await push_chunk(target_id, 0, chunk_bytes, changed_target)
        await assert_protocol_error(target_error, "target_mismatch", target_id)

        expired_id = str(uuid.uuid4())
        with patch("pcb_agent.ipc.service._TASK_SUBMIT_UPLOAD_TTL_SECONDS", 0.02):
            await begin_upload(expired_id)
        await asyncio.sleep(0.05)
        self.assertNotIn(expired_id, self.server._tasks)

        cancelled_id = str(uuid.uuid4())
        await begin_upload(cancelled_id)
        aborted = await self.send(client, envelope("task.submit.abort", task_id=cancelled_id,
            target=self.target, payload={}))
        self.assertEqual(aborted["result"], {"aborted": True})
        self.assertNotIn(cancelled_id, self.server._tasks)

        recovery_id = str(uuid.uuid4())
        chunk_bytes = await begin_upload(recovery_id)
        chunk_count = (len(raw_input) + chunk_bytes - 1) // chunk_bytes
        for index in range(chunk_count):
            response = await push_chunk(recovery_id, index, chunk_bytes)
            self.assertEqual(response["status"], "succeeded")
        self.assertNotIn(recovery_id, self.server._tasks)
        committed = await self.send(client, envelope("task.submit.commit", task_id=recovery_id,
            target=self.target, payload={"input_sha256": input_sha256}))
        self.assertEqual(committed["status"], "accepted")
        task = self.server._tasks[recovery_id]
        await task.worker
        self.assertEqual(task.status, "succeeded")
        self.assertEqual(task.result, {"received_utf8_bytes": len(value["payload"].encode("utf-8"))})

    async def test_origin_filter_and_loopback_bound_listener(self) -> None:
        self.assertEqual(self.server._server.sockets[0].getsockname()[0], "127.0.0.1")
        with self.assertRaises(InvalidStatus):
            await connect(self.uri, origin="https://untrusted.invalid", compression=None)

    async def test_unpaired_task_is_rejected_and_connection_closed(self) -> None:
        client = await self.open()
        response = await self.send(client, envelope("health.get", task_id=None, target=None))
        self.assertEqual(response["error"]["code"], "pairing_required")
        with self.assertRaises(Exception):
            await client.recv()

    async def test_authenticated_task_submit_status_and_idempotency(self) -> None:
        client = await self.open()
        self.assertTrue((await self.authenticate(client))["result"]["authenticated"])
        task_id = str(uuid.uuid4())
        data = {"schema_id": "pcb-agent-project-ir/1"}
        first = await self.submit(client, task_id, "model.validate", data)
        self.assertEqual(first["status"], "accepted")
        second = await self.submit(client, task_id, "model.validate", data)
        self.assertEqual(second["result"]["request_sha256"], first["result"]["request_sha256"])
        status = envelope("task.status", task_id=task_id, target=self.target, payload={"after_sequence": 0})
        response = await self.send(client, status)
        self.assertEqual(response["result"]["status"], "succeeded")
        self.assertEqual(response["result"]["result"], {"echo": data})
        self.assertGreaterEqual(response["result"]["last_sequence"], 3)

    async def test_eda_status_is_authenticated_fixed_and_redacted(self) -> None:
        client = await self.open()
        await self.authenticate(client)
        caller_thread = threading.get_ident()

        def status():
            self.assertNotEqual(threading.get_ident(), caller_thread)
            return {
                "connected": True,
                "version_match": True,
                "client_version": "4.1.126.e878aa07",
                "bridge_version": "4.1.126.e878aa07",
                "mode": "online",
            }

        with patch("pcb_agent.adapters.lceda.cli.OfficialCli.__init__", return_value=None), \
                patch("pcb_agent.adapters.lceda.cli.OfficialCli.read_only_status", side_effect=status):
            response = await self.send(client, envelope("eda.status.get", task_id=None, target=None))
        self.assertEqual(response["status"], "succeeded")
        self.assertEqual(response["result"], {
            "connected": True,
            "version_match": True,
            "client_version": "4.1.126.e878aa07",
            "bridge_version": "4.1.126.e878aa07",
            "mode": "online",
        })
        self.assertNotIn("endpoint", response["result"])
        for request in (
            envelope("eda.status.get", task_id=str(uuid.uuid4()), target=None),
            envelope("eda.status.get", task_id=None, target=self.target),
            envelope("eda.status.get", task_id=None, target=None, payload={"command": "session list"}),
        ):
            rejected = await self.send(client, request)
            self.assertEqual(rejected["error"]["code"], "invalid_request")

    async def test_eda_extension_status_is_authenticated_fixed_and_redacted(self) -> None:
        from pcb_agent.adapters.lceda.cli import CliError

        client = await self.open()
        await self.authenticate(client)
        caller_thread = threading.get_ident()
        summary = {"recognized": None, "session_count": 3, "inspected_sessions": 2, "complete": False}

        def status():
            self.assertNotEqual(threading.get_ident(), caller_thread)
            return summary

        with patch("pcb_agent.adapters.lceda.cli.OfficialCli.__init__", return_value=None), \
                patch("pcb_agent.adapters.lceda.cli.OfficialCli.read_only_extension_status", side_effect=status):
            response = await self.send(client, envelope("eda.extension.status.get", task_id=None, target=None))
        self.assertEqual(response["status"], "succeeded")
        self.assertEqual(response["result"], summary)
        self.assertNotIn("sessionId", response["result"])
        self.assertNotIn("path", response["result"])

        for request in (
            envelope("eda.extension.status.get", task_id=str(uuid.uuid4()), target=None),
            envelope("eda.extension.status.get", task_id=None, target=self.target),
            envelope("eda.extension.status.get", task_id=None, target=None, payload={"session_id": "manual"}),
        ):
            rejected = await self.send(client, request)
            self.assertEqual(rejected["error"]["code"], "invalid_request")

        with patch("pcb_agent.adapters.lceda.cli.OfficialCli.__init__", return_value=None), \
                patch("pcb_agent.adapters.lceda.cli.OfficialCli.read_only_extension_status",
                      side_effect=CliError("cli_timeout")):
            failed = await self.send(client, envelope("eda.extension.status.get", task_id=None, target=None))
        self.assertEqual(failed["error"], {"code": "eda_cli_timeout", "retryable": True})

    async def test_eda_capability_summary_is_authenticated_fixed_and_redacted(self) -> None:
        from pcb_agent.adapters.lceda.cli import CliError

        client = await self.open()
        await self.authenticate(client)
        summary = {
            "schema_version": "jlc-eda-cli-capabilities/1",
            "source": "installed_cli_api_reference",
            "capabilities": {"pcb_stackup_read": {"documented": True, "visibility": "beta"}},
        }
        with patch("pcb_agent.adapters.lceda.cli.OfficialCli.__init__", return_value=None), \
                patch("pcb_agent.adapters.lceda.cli.OfficialCli.read_only_capability_summary", return_value=summary):
            response = await self.send(client, envelope("eda.capabilities.get", task_id=None, target=None))
        self.assertEqual(response["status"], "succeeded")
        self.assertEqual(response["result"], summary)
        self.assertNotIn("remarks", str(response["result"]))
        self.assertNotIn("sessionId", response["result"])

        for request in (
            envelope("eda.capabilities.get", task_id=str(uuid.uuid4()), target=None),
            envelope("eda.capabilities.get", task_id=None, target=self.target),
            envelope("eda.capabilities.get", task_id=None, target=None, payload={"method": "invoke"}),
        ):
            rejected = await self.send(client, request)
            self.assertEqual(rejected["error"]["code"], "invalid_request")

        with patch("pcb_agent.adapters.lceda.cli.OfficialCli.__init__", return_value=None), \
                patch("pcb_agent.adapters.lceda.cli.OfficialCli.read_only_capability_summary",
                      side_effect=CliError("cli_timeout")):
            failed = await self.send(client, envelope("eda.capabilities.get", task_id=None, target=None))
        self.assertEqual(failed["error"], {"code": "eda_cli_timeout", "retryable": True})

    async def test_eda_status_cli_errors_are_stable_and_redacted(self) -> None:
        from pcb_agent.adapters.lceda.cli import CliError

        client = await self.open()
        await self.authenticate(client)
        for failure, expected in ((CliError("cli_timeout"), "eda_cli_timeout"),
                                  (RuntimeError("private path should not escape"), "eda_status_unavailable")):
            with self.subTest(expected=expected), patch(
                    "pcb_agent.adapters.lceda.cli.OfficialCli.__init__", return_value=None), patch(
                    "pcb_agent.adapters.lceda.cli.OfficialCli.read_only_status", side_effect=failure):
                response = await self.send(client, envelope("eda.status.get", task_id=None, target=None))
                self.assertEqual(response["error"], {"code": expected, "retryable": True})

    async def test_native_copy_registration_rpc_is_not_exposed(self) -> None:
        client = await self.open()
        authenticated = await self.authenticate(client)
        capabilities = authenticated["result"]["capabilities"]
        self.assertIn("model.validate", capabilities)
        self.assertNotIn("native-copy.get", capabilities)
        self.assertNotIn("project.read", capabilities)
        self.assertNotIn("eda.apply", capabilities)
        response = await self.send(client, envelope(
            "native-copy.get", task_id=None, target=self.target,
            payload={"host_session_id": "typed-by-user", "native_index": "C:/not-an-attestation.eprj3"}))
        self.assertEqual(response["error"]["code"], "invalid_request")

    async def test_exact_signed_message_retry_returns_cached_response(self) -> None:
        client = await self.open()
        await self.authenticate(client)
        request = envelope("health.get", task_id=None, target=None)
        first = await self.send(client, request)
        retry = await self.send(client, request)
        self.assertEqual(retry, first)

    async def test_authenticated_message_replayed_on_new_connection_fails_mac(self) -> None:
        first_client = await self.open()
        await self.authenticate(first_client)
        request = envelope("health.get", task_id=None, target=None)
        await self.send(first_client, request)
        signed_from_first_session = dict(request)

        second_client = await connect(self.uri, origin=ORIGIN, compression=None)
        await self.authenticate(second_client)
        response = await self.send(second_client, signed_from_first_session, sign=False)
        self.assertEqual(response["error"]["code"], "authentication_failed")
        with self.assertRaises(Exception):
            await second_client.recv()
        await second_client.close()

    async def test_authenticated_requests_require_valid_mac_and_reject_tampering(self) -> None:
        for mode in ("missing", "null", "bad", "tampered"):
            client = await self.open()
            await self.authenticate(client)
            request = envelope("health.get", task_id=None, target=None)
            if mode == "missing":
                request.pop("auth_mac")
            elif mode == "null":
                request["auth_mac"] = None
            elif mode == "bad":
                request["auth_mac"] = "0" * 64
            else:
                request["auth_mac"] = message_auth_mac(self.session_keys[id(client)], request)
                request["payload"] = {"tampered": True}
            response = await self.send(client, request, sign=False)
            self.assertEqual(response["error"]["code"], "authentication_failed", mode)
            with self.assertRaises(Exception):
                await client.recv()
            await client.close()

    async def test_message_mac_is_bound_to_the_authenticated_connection(self) -> None:
        first_client = await self.open()
        await self.authenticate(first_client)
        second_client = await connect(self.uri, origin=ORIGIN, compression=None)
        await self.authenticate(second_client)

        request = envelope("health.get", task_id=None, target=None)
        request["auth_mac"] = message_auth_mac(self.session_keys[id(first_client)], request)
        response = await self.send(second_client, request, sign=False)
        self.assertEqual(response["error"]["code"], "authentication_failed")
        with self.assertRaises(Exception):
            await second_client.recv()
        await second_client.close()

    async def test_same_message_id_with_different_valid_signed_request_is_replay(self) -> None:
        client = await self.open()
        await self.authenticate(client)
        request = envelope("health.get", task_id=None, target=None)
        first = await self.send(client, request)
        changed = dict(request, payload={"changed": True})
        changed["auth_mac"] = message_auth_mac(self.session_keys[id(client)], changed)
        response = await self.send(client, changed, sign=False)
        self.assertEqual(response["error"]["code"], "replay_rejected")
        self.assertNotEqual(response.get("result"), first.get("result"))

    async def test_idempotency_conflict_and_target_drift(self) -> None:
        client = await self.open()
        await self.authenticate(client)
        task_id = str(uuid.uuid4())
        await self.submit(client, task_id, "model.validate", {"a": 1})
        conflict = await self.submit(client, task_id, "model.validate", {"a": 2})
        self.assertEqual(conflict["error"]["code"], "idempotency_conflict")
        self.assertEqual(conflict["task_id"], task_id)
        altered = dict(self.target)
        altered["board"] = {"native_id": "wrong-board", "identity_sha256": "d" * 64}
        altered["target_sha256"] = target_digest(altered)
        drift = envelope("task.status", task_id=task_id, target=altered, payload={"after_sequence": 0})
        result = await self.send(client, drift)
        self.assertEqual(result["error"]["code"], "target_mismatch")
        self.assertEqual(result["task_id"], task_id)

    async def test_post_envelope_task_validation_error_preserves_task_id(self) -> None:
        client = await self.open()
        await self.authenticate(client)
        task_id = str(uuid.uuid4())
        value = {"input": {}}
        invalid_payload = {
            "task_type": [],
            "input": value["input"],
            "input_sha256": canonical_sha256(value["input"]),
        }
        response = await self.send(client, envelope("task.submit", task_id=task_id,
                                                     target=self.target, payload=invalid_payload))
        self.assertEqual(response["error"]["code"], "invalid_request")
        self.assertEqual(response["task_id"], task_id)

    async def test_target_validation_error_preserves_only_a_valid_task_uuid(self) -> None:
        client = await self.open()
        await self.authenticate(client)
        task_id = str(uuid.uuid4())
        bad_target = dict(self.target)
        bad_target["target_sha256"] = "d" * 64
        valid_uuid_request = envelope("task.submit", task_id=task_id, target=bad_target,
                                      payload={"task_type": "model.validate", "input": {},
                                               "input_sha256": canonical_sha256({})})
        response = await self.send(client, valid_uuid_request)
        self.assertEqual(response["error"]["code"], "target_mismatch")
        self.assertEqual(response["task_id"], task_id)

        invalid_id_request = envelope("task.submit", task_id="not-a-uuid", target=bad_target,
                                      payload={"task_type": "model.validate", "input": {},
                                               "input_sha256": canonical_sha256({})})
        response = await self.send(client, invalid_id_request)
        self.assertEqual(response["error"]["code"], "invalid_request")
        self.assertIsNone(response["task_id"])

        health = envelope("health.get", task_id=None, target=None)
        self.assertEqual((await self.send(client, health))["status"], "succeeded")

    async def test_offline_task_types_are_rejected_with_capability_error_and_task_id(self) -> None:
        client = await self.open()
        await self.authenticate(client)
        for task_type in ("geometry.evaluate", "g0.compare"):
            task_id = str(uuid.uuid4())
            response = await self.submit(client, task_id, task_type, {})
            with self.subTest(task_type=task_type):
                self.assertEqual(response["error"]["code"], "capability_unavailable")
                self.assertEqual(response["task_id"], task_id)

    async def test_authenticated_geometry_task_returns_bounded_relation(self) -> None:
        self.registry = default_task_registry()
        self.server.registry = self.registry
        client = await self.open()
        authenticated = await self.authenticate(client)
        self.assertIn("geometry.evaluate", authenticated["result"]["capabilities"])
        value = {
            "operation": "relation",
            "context": {"board_id": self.target["board"]["native_id"], "frame_id": "board", "unit": "mm"},
            "precision": {"quantum": "0.001", "tolerance": "0", "uncertainty": "0"},
            "a": {"kind": "capsule", "start": ["2", "5"], "end": ["8", "5"], "radius": "1"},
            "b": {"kind": "polygon", "outer": [["0", "0"], ["10", "0"], ["10", "10"], ["0", "10"]], "holes": []},
        }
        task_id = str(uuid.uuid4())
        accepted = await self.submit(client, task_id, "geometry.evaluate", value)
        self.assertIn(accepted["status"], {"accepted", "succeeded"})
        for _ in range(20):
            status = await self.send(client, envelope("task.status", task_id=task_id, target=self.target,
                                                      payload={"after_sequence": 0}))
            if status["result"]["status"] == "succeeded":
                break
            await asyncio.sleep(0.01)
        self.assertEqual(status["result"]["status"], "succeeded")
        self.assertEqual(status["result"]["result"]["relation"], "contains")
        self.assertEqual(status["result"]["result"]["scope"], "geometry_only_not_drc")

    async def test_geometry_task_returns_polygon_area_through_existing_handler(self) -> None:
        registry = default_task_registry()
        value = {
            "operation": "area",
            "context": {"board_id": self.target["board"]["native_id"], "frame_id": "board", "unit": "mm"},
            "polygon": {"kind": "polygon", "outer": [["0", "0"], ["10", "0"], ["10", "10"], ["0", "10"]],
                        "holes": [[["4", "4"], ["6", "4"], ["6", "6"], ["4", "6"]]]},
        }
        result = await registry.run("geometry.evaluate", value, self.target)
        self.assertEqual((result["area"], result["area_unit"]), ("96", "mm^2"))
        self.assertEqual(result["scope"], "geometry_only_not_drc")

    async def test_geometry_task_rejects_board_mismatch_and_hides_input(self) -> None:
        registry = default_task_registry()
        with self.assertRaises(KernelTaskError) as caught:
            await registry.run("geometry.evaluate", {"context": {"board_id": "private-board"}}, self.target)
        self.assertEqual(caught.exception.code, "target_mismatch")
        with self.assertRaises(KernelTaskError) as caught:
            await registry.run("geometry.evaluate", {"context": {"board_id": "opaque-board"}, "private": "secret"}, self.target)
        self.assertEqual(caught.exception.code, "geometry_invalid")

    async def test_bom_cost_task_requires_one_schematic_and_decimal_price_strings(self) -> None:
        registry = default_task_registry()
        target = dict(self.target)
        target["documents"] = [{"kind": "schematic", "native_id": "opaque-schematic",
                                "source_sha256": None, "capture_sha256": "d" * 64}]
        target = rehash_target(target)
        value = {
            "order_quantity": 10,
            "currency": "CNY",
            "budget": {"currency": "CNY", "amount": "6.00"},
            "lines": [{
                "reference": "R1",
                "original_part_number": "R-ORIG",
                "quantity_per_board": 1,
                "package": "0603",
                "candidates": [
                    {"part_number": "R-ORIG", "package": "0603",
                     "electrical_compatible": True, "package_compatible": True,
                     "temperature_ok": True, "power_ok": True, "manufacturing_ok": True,
                     "price": {"status": "observed", "currency": "CNY", "quantity": 1,
                               "unit_price": "1.20", "source": "fixture", "updated_at": "2026-12-11"},
                     "stock_quantity": 100, "lead_time_days": 5, "manufacturing_difficulty": 2},
                    {"part_number": "R-CHEAP", "package": "0603",
                     "electrical_compatible": True, "package_compatible": True,
                     "temperature_ok": True, "power_ok": True, "manufacturing_ok": True,
                     "price": {"status": "observed", "currency": "CNY", "quantity": 1,
                               "unit_price": "0.50", "source": "fixture", "updated_at": "2026-12-11"},
                     "stock_quantity": 1000, "lead_time_days": 2, "manufacturing_difficulty": 1},
                    {"part_number": "R-UNSAFE", "package": "0603",
                     "electrical_compatible": False, "package_compatible": True,
                     "temperature_ok": True, "power_ok": True, "manufacturing_ok": True,
                     "price": {"status": "observed", "currency": "CNY", "quantity": 1,
                               "unit_price": "0.01", "source": "fixture", "updated_at": "2026-12-11"},
                     "stock_quantity": 1000, "lead_time_days": 1, "manufacturing_difficulty": 1},
                    {"part_number": "R-SUPPLY", "package": "0603",
                     "electrical_compatible": True, "package_compatible": True,
                     "temperature_ok": True, "power_ok": True, "manufacturing_ok": True,
                     "price": {"status": "unknown", "reason": "not_quoted"},
                     "stock_quantity": 5000, "lead_time_days": 2, "manufacturing_difficulty": 1},
                ],
            }],
        }
        result = await registry.run("bom.cost.optimize", value, target)
        self.assertEqual(result["economic"]["items"][0]["selected_part_number"], "R-CHEAP")
        self.assertNotEqual(result["economic"]["items"][0]["selected_part_number"], "R-UNSAFE")
        self.assertEqual(result["economic"]["total_cost"]["total"], "5.00")
        self.assertEqual(result["original"]["items"][0]["cost"]["unit_price"], "1.20")
        self.assertEqual(result["budget_assessment"], {
            "currency": "CNY", "amount": "6.00",
            "scenarios": {
                "original": {"status": "over_budget", "reason": None},
                "economic": {"status": "within_budget", "reason": None},
                "stable_supply": {"status": "unknown", "reason": "total_cost_unknown"},
            },
        })

        invalid_number = deepcopy(value)
        invalid_number["lines"][0]["candidates"][0]["price"]["unit_price"] = 1.2
        with self.assertRaises(KernelTaskError) as caught:
            await registry.run("bom.cost.optimize", invalid_number, target)
        self.assertEqual(caught.exception.code, "bom_cost_input_invalid")

        invalid_budget = deepcopy(value)
        invalid_budget["budget"]["amount"] = 6.0
        with self.assertRaises(KernelTaskError) as caught:
            await registry.run("bom.cost.optimize", invalid_budget, target)
        self.assertEqual(caught.exception.code, "bom_cost_input_invalid")

        wrong_target = dict(target)
        wrong_target["documents"] = [{"kind": "schematic", "native_id": "one",
                                      "source_sha256": None, "capture_sha256": "e" * 64},
                                     {"kind": "schematic", "native_id": "two",
                                      "source_sha256": None, "capture_sha256": "f" * 64}]
        with self.assertRaises(KernelTaskError) as caught:
            await registry.run("bom.cost.optimize", value, rehash_target(wrong_target))
        self.assertEqual(caught.exception.code, "target_mismatch")

    async def test_manufacturing_cost_compare_uses_caller_facts_and_preserves_quote_status(self) -> None:
        self.registry = default_task_registry()
        self.server.registry = self.registry

        def board_spec() -> dict:
            return {
                "width_mm": "50", "height_mm": "30", "area_mm2": "1500",
                "layer_count": 4, "thickness_mm": "1.6", "surface_finish": "ENIG",
                "component_count": 20, "smt_sides": 2,
            }

        def quote(quote_status: str, unit_price: str | None = None) -> dict:
            if quote_status == "unknown":
                return {"status": quote_status, "reason": "caller_did_not_supply_quote"}
            return {
                "status": quote_status,
                "currency": "CNY",
                "source": "caller supplied test fact",
                "updated_at": "2026-12-18T00:00:00Z",
                "valid_until": "2026-12-31T23:59:59Z",
                "applicability": {
                    "layer_count": 4, "thickness_mm": "1.6", "surface_finish": "ENIG",
                    "max_width_mm": "80", "max_height_mm": "60", "max_area_mm2": "4000",
                    "max_components": 50, "max_smt_sides": 2,
                },
                "tiers": [{"quantity_break": 1, "unit_price": unit_price}],
            }

        value = {
            "order_quantity": 6,
            "as_of": "2026-12-19T10:00:00Z",
            "scenarios": [
                {"name": "observed", "board": board_spec(),
                 "fabrication_quote": quote("observed", "10.00")},
                {"name": "estimated", "board": board_spec(),
                 "fabrication_quote": quote("estimated", "9.00")},
                {"name": "unknown", "board": board_spec(),
                 "fabrication_quote": quote("unknown")},
            ],
        }

        client = await self.open()
        authenticated = await self.authenticate(client)
        self.assertIn("manufacturing.cost.compare", authenticated["result"]["capabilities"])
        task_id = str(uuid.uuid4())
        accepted = await self.submit(client, task_id, "manufacturing.cost.compare", value)
        self.assertIn(accepted["status"], {"accepted", "succeeded"})
        for _ in range(20):
            status = await self.send(client, envelope(
                "task.status", task_id=task_id, target=self.target, payload={"after_sequence": 0},
            ))
            if status["result"]["status"] == "succeeded":
                break
            await asyncio.sleep(0.01)
        self.assertEqual(status["result"]["status"], "succeeded")
        result = status["result"]["result"]

        self.assertEqual(result["input_facts_provenance"], "caller_supplied_not_supplier_authenticated")
        self.assertIs(result["eda_access"], False)
        self.assertEqual(result["design_writes"], 0)
        self.assertEqual({row["name"]: row["status"] for row in result["scenarios"]}, {
            "observed": "observed", "estimated": "estimated", "unknown": "unknown",
        })
        self.assertIsNone(next(row for row in result["scenarios"] if row["name"] == "unknown")["total"])

        invalid = deepcopy(value)
        invalid["scenarios"][0]["board"]["width_mm"] = 50.0
        with self.assertRaises(KernelTaskError) as caught:
            await self.registry.run("manufacturing.cost.compare", invalid, self.target)
        self.assertEqual(caught.exception.code, "manufacturing_cost_input_invalid")

        duplicate_pcb_target = deepcopy(self.target)
        duplicate_pcb_target["documents"].append({
            "kind": "pcb", "native_id": "second-pcb", "source_sha256": None,
            "capture_sha256": "d" * 64,
        })
        invalid_kind_target = deepcopy(self.target)
        invalid_kind_target["documents"][0]["kind"] = "schematic"
        for invalid_target in (rehash_target(duplicate_pcb_target), rehash_target(invalid_kind_target)):
            with self.assertRaises(KernelTaskError) as caught:
                await self.registry.run("manufacturing.cost.compare", value, invalid_target)
            self.assertEqual(caught.exception.code, "target_mismatch")

    async def test_bom_cost_task_selects_supplied_price_tier_and_rejects_malformed_tier(self) -> None:
        registry = default_task_registry()
        target = dict(self.target)
        target["documents"] = [{"kind": "schematic", "native_id": "opaque-schematic",
                                "source_sha256": None, "capture_sha256": "d" * 64}]
        target = rehash_target(target)
        value = {
            "order_quantity": 6,
            "lines": [{
                "reference": "R1", "original_part_number": "R-ORIG", "quantity_per_board": 2,
                "candidates": [{
                    "part_number": "R-ORIG", "electrical_compatible": True,
                    "package_compatible": True, "temperature_ok": True, "power_ok": True,
                    "manufacturing_ok": True,
                    "price": {"status": "unknown", "reason": "base_quote_unavailable"},
                    "price_tiers": [
                        {"status": "observed", "currency": "CNY", "quantity": 1,
                         "unit_price": "0.50", "source": "tier-1", "updated_at": "2026-12-11"},
                        {"status": "observed", "currency": "CNY", "quantity": 10,
                         "unit_price": "0.30", "source": "tier-10", "updated_at": "2026-12-11"},
                        {"status": "observed", "currency": "CNY", "quantity": 13,
                         "unit_price": "0.10", "source": "tier-13", "updated_at": "2026-12-11"},
                    ],
                }],
            }],
        }
        result = await registry.run("bom.cost.optimize", value, target)
        item = result["original"]["items"][0]
        self.assertEqual(item["quantity"], 12)
        self.assertEqual(item["cost"]["price_break_quantity"], 10)
        self.assertEqual(item["cost"]["unit_price"], "0.30")
        self.assertEqual(item["cost"]["source"], "tier-10")
        self.assertEqual(item["cost"]["total"], "3.60")

        malformed = deepcopy(value)
        malformed["lines"][0]["candidates"][0]["price_tiers"][1]["unit_price"] = 0.30
        with self.assertRaises(KernelTaskError) as caught:
            await registry.run("bom.cost.optimize", malformed, target)
        self.assertEqual(caught.exception.code, "bom_cost_input_invalid")

    async def test_bom_cost_task_applies_preferred_brands_only_as_tiebreakers(self) -> None:
        registry = default_task_registry()
        target = dict(self.target)
        target["documents"] = [{"kind": "schematic", "native_id": "opaque-schematic",
                                "source_sha256": None, "capture_sha256": "d" * 64}]
        target = rehash_target(target)
        price = {"status": "observed", "currency": "CNY", "quantity": 1,
                 "unit_price": "1.00", "source": "fixture", "updated_at": "2026-12-11"}
        value = {
            "order_quantity": 1,
            "preferred_brands": [" Preferred Co "],
            "lines": [{
                "reference": "U1", "original_part_number": "U-ORIG", "quantity_per_board": 1,
                "candidates": [
                    {"part_number": "U-ORIG", "brand": "Other Co", "electrical_compatible": True,
                     "package_compatible": True, "temperature_ok": True, "power_ok": True,
                     "manufacturing_ok": True, "price": price, "stock_quantity": 100,
                     "lead_time_days": 2, "manufacturing_difficulty": 1},
                    {"part_number": "U-PREFERRED", "brand": " preferred co ", "electrical_compatible": True,
                     "package_compatible": True, "temperature_ok": True, "power_ok": True,
                     "manufacturing_ok": True, "price": price, "stock_quantity": 100,
                     "lead_time_days": 2, "manufacturing_difficulty": 1},
                    {"part_number": "U-UNSAFE", "brand": "Preferred Co", "electrical_compatible": False,
                     "package_compatible": True, "temperature_ok": True, "power_ok": True,
                     "manufacturing_ok": True, "price": {**price, "unit_price": "0.01"},
                     "stock_quantity": 1000, "lead_time_days": 1, "manufacturing_difficulty": 1},
                ],
            }],
        }
        result = await registry.run("bom.cost.optimize", value, target)
        self.assertEqual(result["economic"]["items"][0]["selected_part_number"], "U-PREFERRED")
        self.assertEqual(result["stable_supply"]["items"][0]["selected_part_number"], "U-PREFERRED")

        invalid_preference_lists = (
            ["Preferred Co", " preferred co "], [" "], ["x" * 129], [str(index) for index in range(33)],
        )
        for invalid in invalid_preference_lists:
            malformed = deepcopy(value)
            malformed["preferred_brands"] = invalid
            with self.subTest(invalid=invalid[:2]), self.assertRaises(KernelTaskError) as caught:
                await registry.run("bom.cost.optimize", malformed, target)
            self.assertEqual(caught.exception.code, "bom_cost_input_invalid")

        malformed_candidate = deepcopy(value)
        malformed_candidate["lines"][0]["candidates"][0]["brand"] = "x" * 129
        with self.assertRaises(KernelTaskError) as caught:
            await registry.run("bom.cost.optimize", malformed_candidate, target)
        self.assertEqual(caught.exception.code, "bom_cost_input_invalid")

    async def test_deadline_and_cancel_are_terminal_and_replayable(self) -> None:
        client = await self.open()
        await self.authenticate(client)
        self.registry._handlers["model.validate"] = self.slow_handler
        task_id = str(uuid.uuid4())
        accepted = await self.submit(client, task_id, "model.validate", {"slow": True}, deadline_ms=120)
        self.assertEqual(accepted["status"], "accepted")
        await asyncio.sleep(0.3)
        status = await self.send(client, envelope("task.status", task_id=task_id, target=self.target,
                                                 payload={"after_sequence": 0}))
        self.assertEqual(status["result"]["status"], "failed")
        self.assertEqual(status["result"]["error"]["code"], "deadline_exceeded")

    async def test_cancel_before_worker_first_turn_reaches_terminal_state(self) -> None:
        task = _Task(
            task_id=str(uuid.uuid4()),
            request_sha256="a" * 64,
            task_type="model.validate",
            target=self.target,
            input={},
            deadline_at=asyncio.get_running_loop().time() + 10,
        )
        task.worker = asyncio.create_task(self.server._run_task(task))
        task.status = "cancel_requested"
        task.worker.add_done_callback(
            lambda worker: self.server._finalize_cancelled_before_start(task, worker)
        )
        task.worker.cancel()
        await asyncio.gather(task.worker, return_exceptions=True)
        await asyncio.sleep(0)
        self.assertEqual(task.status, "cancelled")
        self.assertEqual(task.events[-1].event_type, "cancelled")

    async def test_cancel_running_pure_task_reports_cancelled(self) -> None:
        client = await self.open()
        await self.authenticate(client)
        self.registry._handlers["model.validate"] = self.slow_handler
        task_id = str(uuid.uuid4())
        await self.submit(client, task_id, "model.validate", {"slow": True}, deadline_ms=10_000)
        await asyncio.sleep(0)
        cancelled = await self.send(client, envelope("task.cancel", task_id=task_id,
                                                     target=self.target, payload={}))
        self.assertIn(cancelled["result"]["status"], {"cancel_requested", "cancelled"})
        for _ in range(10):
            status = await self.send(client, envelope("task.status", task_id=task_id, target=self.target,
                                                      payload={"after_sequence": 0}))
            if status["result"]["status"] == "cancelled":
                break
            await asyncio.sleep(0.01)
        self.assertEqual(status["result"]["status"], "cancelled")

    async def test_model_validation_cancellation_waits_for_thread_exit(self) -> None:
        from pcb_agent.core.pcb_ir_v1 import AdapterVersion, build_ir, to_dict, validate_ir
        from tests.test_pcb_ir_v1 import project_fixture

        validate_ir_original = validate_ir
        typed_model = build_ir(project_fixture(), AdapterVersion("lceda", "4.1.126", "4.1.126", "1.6.31"))
        self.target = target_for_ir(typed_model)
        self.server.registry = default_task_registry()
        client = await self.open()
        await self.authenticate(client)

        for trigger in ("cancel", "deadline", "close_after_deadline"):
            with self.subTest(trigger=trigger):
                started = threading.Event()
                release = threading.Event()
                finished = threading.Event()

                def blocking_validation(model):
                    started.set()
                    try:
                        if not release.wait(5):
                            raise RuntimeError("validation_test_release_timeout")
                        return validate_ir_original(model)
                    finally:
                        finished.set()

                task_id = str(uuid.uuid4())
                closing = None
                with patch("pcb_agent.core.pcb_ir_v1.validate_ir", side_effect=blocking_validation):
                    try:
                        deadline_expired = trigger in {"deadline", "close_after_deadline"}
                        accepted = await self.submit(client, task_id, "model.validate", to_dict(typed_model),
                                                     deadline_ms=1_000 if deadline_expired else 10_000)
                        self.assertEqual(accepted["status"], "accepted")
                        self.assertTrue(await asyncio.to_thread(started.wait, 2))
                        task = self.server._tasks[task_id]
                        if deadline_expired:
                            await asyncio.sleep(1.1)
                            expected_status = "running"
                        if trigger == "cancel":
                            for _ in range(2):
                                response = await self.send(client, envelope("task.cancel", task_id=task_id,
                                                                            target=self.target))
                                self.assertEqual(response["result"]["status"], "cancel_requested")
                            expected_status = "cancel_requested"
                        status = await self.send(client, envelope("task.status", task_id=task_id,
                                                                 target=self.target, payload={"after_sequence": 0}))
                        self.assertEqual(status["result"]["status"], expected_status)
                        self.assertNotIn("result", status["result"])
                        self.assertFalse(task.terminal)
                        self.assertFalse(finished.is_set())
                        health = await self.send(client, envelope("health.get"))
                        self.assertTrue(health["result"]["ready"])
                        if trigger == "close_after_deadline":
                            transport = self.server._server
                            wait_closed = transport.wait_closed
                            transport_closing = asyncio.Event()
                            release_transport = asyncio.Event()

                            async def delayed_wait_closed():
                                transport_closing.set()
                                await release_transport.wait()
                                await wait_closed()

                            with patch.object(transport, "wait_closed", side_effect=delayed_wait_closed):
                                closing = asyncio.create_task(self.server.close())
                                try:
                                    await asyncio.wait_for(transport_closing.wait(), 2)
                                    self.assertFalse(closing.done())
                                    self.assertEqual(task.status, "cancel_requested")
                                    self.assertFalse(task.terminal)
                                    self.assertFalse(finished.is_set())
                                finally:
                                    release_transport.set()
                    finally:
                        release.set()
                        if closing is not None:
                            await asyncio.wait_for(closing, 2)
                        if task_id in self.server._tasks:
                            await asyncio.wait_for(asyncio.gather(self.server._tasks[task_id].worker,
                                                                  return_exceptions=True), 2)
                self.assertTrue(finished.is_set())
                self.assertEqual(task.status, "failed" if trigger == "deadline" else "cancelled")
                self.assertEqual(task.events[-1].event_type, task.status)
                self.assertEqual(sum(event.event_type == task.status for event in task.events), 1)
                self.assertIsNone(task.result)
                if trigger == "deadline":
                    self.assertEqual(task.error, ("deadline_exceeded", False))

    async def test_logs_and_client_errors_exclude_pairing_secret(self) -> None:
        stream = __import__("io").StringIO()
        handler = logging.StreamHandler(stream)
        logger = logging.getLogger("pcb_agent.ipc")
        logger.addHandler(handler)
        logger.setLevel(logging.INFO)
        try:
            client = await self.open()
            await self.authenticate(client)
            self.registry._handlers["model.validate"] = self.private_handler
            task_id = str(uuid.uuid4())
            await self.submit(client, task_id, "model.validate", {})
            await asyncio.sleep(0.05)
        finally:
            logger.removeHandler(handler)
        logs = stream.getvalue()
        self.assertNotIn(TOKEN, logs)
        self.assertNotIn("opaque-project", logs)
        self.assertIn("safe_code", logs)

    async def test_routing_handlers_reject_unbound_or_non_pcb_targets(self) -> None:
        registry = default_task_registry()
        targets = (
            {"board": {"native_id": "board"}, "documents": [{"kind": "schematic"}]},
            {"board": {"native_id": "board"}, "documents": [None]},
            {"board": None, "documents": [{"kind": "pcb", "native_id": "pcb"}]},
        )
        for task_type in ("routing.ir.plan", "routing.ir.retry", "routing.freerouting.candidate"):
            for target in targets:
                with self.subTest(task_type=task_type, target=target), self.assertRaises(KernelTaskError) as caught:
                    await registry.run(task_type, {}, target)
                self.assertEqual(caught.exception.code, "target_mismatch")

    async def test_fixed_default_handlers_delegate_to_model_and_geometry_core(self) -> None:
        from pcb_agent.core.pcb_ir_v1 import AdapterVersion, build_ir, to_dict
        from tests.test_pcb_ir_v1 import project_fixture

        registry = default_task_registry()
        typed_model = build_ir(project_fixture(), AdapterVersion("lceda", "4.1.126", "4.1.126", "1.6.31"))
        model = to_dict(typed_model)
        target = target_for_ir(typed_model)
        validated = await registry.run("model.validate", model, target)
        self.assertTrue(validated["valid"])
        self.assertEqual(validated["schema_id"], "pcb-agent-project-ir/1")
        self.assertEqual(validated["inventory"], {
            "boards": {"observed": 1, "expected": 1, "status": "complete"},
            "components": {"observed": 1, "expected": 1, "status": "complete"},
            "logical_pins": {"observed": 2, "expected": 2, "status": "complete"},
            "physical_pads": {"observed": 2, "expected": 2, "status": "complete"},
            "nets": {"observed": 1, "expected": 1, "status": "complete"},
            "explicit_nc": {"observed": 1, "expected": 1, "status": "complete"},
        })
        self.assertIs(validated["input_target_claims_matched"], True)
        self.assertFalse(validated["identity_sha256_revalidated"])
        self.assertIn("does not authenticate", validated["identity_caveat"])

        from pcb_agent.core.pcb_ir_v1 import build_ir
        project_without_board_coverage = replace(
            typed_model.project,
            coverage={key: value for key, value in typed_model.project.coverage.items() if key != "boards"},
        )
        model_without_board_coverage = build_ir(project_without_board_coverage, typed_model.adapter)
        partial = await registry.run(
            "model.validate", to_dict(model_without_board_coverage), target_for_ir(model_without_board_coverage),
        )
        self.assertEqual(partial["inventory"]["boards"], {
            "observed": 1, "expected": None, "status": "unknown",
        })
        self.assertEqual(registry.supports("model.validate"), True)
        self.assertTrue(registry.supports("geometry.evaluate"))
        self.assertFalse(registry.supports("g0.compare"))

        stale_digest = replace(typed_model, payload_sha256="0" * 64)
        invalid = await registry.run("model.validate", to_dict(stale_digest), target)
        self.assertFalse(invalid["valid"])
        payload_hash_diagnostic = next(
            row for row in invalid["diagnostics"] if row["code"] == "payload_hash_mismatch"
        )
        self.assertEqual(payload_hash_diagnostic["entity_type"], "project")
        self.assertEqual(payload_hash_diagnostic["entity_id"], typed_model.project.project_id)
        self.assertIn("Project payload does not match the declared canonical digest.", payload_hash_diagnostic["message"])

        variants = []
        changed = rehash_target({**target, "project": {**target["project"], "native_id": "wrong-project"}})
        variants.append(("project", changed))
        changed = rehash_target({**target, "board": {**target["board"], "native_id": "wrong-board"}})
        variants.append(("board", changed))
        changed = rehash_target({**target, "adapter_id": "wrong-adapter"})
        variants.append(("adapter", changed))
        changed = rehash_target({**target, "editor_version": "wrong-version"})
        variants.append(("editor_version", changed))
        changed_docs = [dict(row) for row in target["documents"]]
        changed_docs[1]["native_id"] = "wrong-pcb"
        variants.append(("pcb_document", rehash_target({**target, "documents": changed_docs})))
        changed_docs = [dict(row) for row in target["documents"]]
        changed_docs[0]["native_id"] = "unlinked-schematic"
        variants.append(("schematic_relation", rehash_target({**target, "documents": changed_docs})))
        changed_docs = [dict(row) for row in target["documents"]]
        changed_docs[0]["capture_sha256"] = "d" * 64
        variants.append(("evidence_capture", rehash_target({**target, "documents": changed_docs})))
        for field, value in (("adapter_id", "other-adapter"), ("editor_version", "other-version")):
            evidence = typed_model.project.title.evidence_refs[0]
            project = replace(typed_model.project, title=replace(
                typed_model.project.title,
                evidence_refs=(replace(evidence, **{field: value}),),
            ))
            model_with_bad_evidence = to_dict(build_ir(project, typed_model.adapter))
            with self.subTest(reason=f"evidence_{field}"), self.assertRaises(KernelTaskError) as mismatch:
                await registry.run("model.validate", model_with_bad_evidence, target)
            self.assertEqual(mismatch.exception.code, "target_mismatch")
        for reason, changed_project in (
            ("project_identity_document_type", replace(
                typed_model.project,
                identity=replace(typed_model.project.identity, document_type="workspace"),
            )),
            ("board_identity_document_type", replace(
                typed_model.project,
                boards=(replace(typed_model.project.boards[0],
                                identity=replace(typed_model.project.boards[0].identity,
                                                 document_type="worksheet")),),
            )),
        ):
            model_with_bad_identity_type = to_dict(build_ir(changed_project, typed_model.adapter))
            with self.subTest(reason=reason), self.assertRaises(KernelTaskError) as mismatch:
                await registry.run("model.validate", model_with_bad_identity_type, target)
            self.assertEqual(mismatch.exception.code, "target_mismatch")
        for reason, changed_target in variants:
            with self.subTest(reason=reason), self.assertRaises(KernelTaskError) as mismatch:
                await registry.run("model.validate", model, changed_target)
            self.assertEqual(mismatch.exception.code, "target_mismatch")

        geometry_input = {
            "operation": "relation",
            "context": {"board_id": "board-1", "frame_id": "board-frame", "unit": "mm"},
            "precision": {"quantum": "0.01", "tolerance": "0", "uncertainty": "0"},
            "a": {"kind": "circle", "center": ["0", "0"], "radius": "1"},
            "b": {"kind": "circle", "center": ["3", "0"], "radius": "1"},
        }
        from pcb_agent.core.geometry import evaluate_geometry

        relation = evaluate_geometry(geometry_input)
        self.assertEqual(relation["relation"], "disjoint")
        self.assertEqual(relation["scope"], "geometry_only_not_drc")


if __name__ == "__main__":
    unittest.main()
