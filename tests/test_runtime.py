"""Runtime policy regressions; subprocesses and EDA sessions are synthetic."""
import base64
from contextlib import contextmanager
import hashlib
import io
import json
from pathlib import Path
from types import SimpleNamespace
import subprocess
import tempfile
import unittest
from unittest.mock import patch

from pcb_agent.adapters.lceda.cli import CliError
from pcb_agent.adapters.lceda.runtime import ACTIONS, MAX_BYTES, MAX_CODE_BYTES, UPLOAD_CHUNK_BYTES, FixedRuntime, _not_linked, _read_reference


RUNTIME = "pcb_agent.adapters.lceda.runtime"
SYNTHETIC_SESSION = "synthetic-session-0001"
PROJECT = "a" * 32
PCB = "b" * 16


class SyntheticProcess:
    def __init__(self, envelope=None, *, raw=None, stderr=b"", status=0, timeout=False):
        self.stdout = io.BytesIO(raw if raw is not None else json.dumps(envelope).encode("utf-8"))
        self.stderr = io.BytesIO(stderr)
        self.status = status
        self.timeout = timeout
        self.wait_calls = 0
        self.kill_calls = 0

    def wait(self, timeout=None):
        self.wait_calls += 1
        if self.timeout and self.wait_calls == 1:
            raise subprocess.TimeoutExpired("synthetic-cli.exe", timeout)
        return self.status

    def kill(self):
        self.kill_calls += 1


class RuntimeContractTests(unittest.TestCase):
    @contextmanager
    def runtime(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory).resolve()
            with patch(RUNTIME + ".Path.cwd", return_value=root):
                client = FixedRuntime("synthetic-cli.exe", root / "local" / "runtime-tests", timeout=1)
                yield client

    def assert_code(self, code, callback):
        with self.assertRaises(CliError) as raised:
            callback()
        self.assertEqual(raised.exception.code, code)

    def artifacts(self, client, suffix):
        return [json.loads(path.read_bytes()) for path in client.directory.glob("*" + suffix)]

    def target(self):
        return {"expected_project_uuid": PROJECT, "expected_document_uuid": PCB, "pcb_uuid": PCB}

    def registered_copy(self, client, *, session=SYNTHETIC_SESSION):
        root = client.workspace / "local" / "g0" / "native-project"
        root.mkdir(parents=True)
        index = root / "native.eprj3"
        index.write_bytes(b"synthetic native index")
        ownership = client.persist(session + ".ownership.json", {
            "schema_version": "pcb-agent-session-ownership/1", "session_id": session,
            "origin": "cli", "headless": True, "opened_blank": True})
        client.owned_sessions.add(session)
        client.ownership_receipts[session] = ownership
        client._register_import({"ok": True, "project_uuid": PROJECT}, session, "c" * 64, root)
        return root, index, client.native_copies[PROJECT]

    def recoverable_copy(self, client, *, linked_creation=False, imported=False):
        root, index, registration = self.registered_copy(client)
        dispatch = "1" * 32
        attempt = {"schema_version": "pcb-agent-runtime-dispatch/1", "dispatch_id": dispatch,
                   "operation": "open_owned_blank_session", "arguments": ["open", "--headless"],
                   "automatic_retry": False, "timeout_seconds": 1,
                   "started_at": "2026-12-07T00:00:00+00:00"}
        result = {**attempt, "finished_at": "2026-12-07T00:00:01+00:00", "process_exit_code": 0,
                  "envelope": {"ok": True, "value": {
                      "sessionId": SYNTHETIC_SESSION, "headless": True, "path": ""}}}
        creation = {"attempt": client.persist(dispatch + ".attempt.json", attempt),
                    "result": client.persist(dispatch + ".result.json", result)}
        ownership = client.persist("recoverable.ownership.json", {
            "schema_version": "pcb-agent-session-ownership/1", "session_id": SYNTHETIC_SESSION,
            "origin": "cli", "headless": True, "opened_blank": True,
            "claimed_at": "2026-12-07T00:00:02+00:00",
            **({"creation_receipts": creation} if linked_creation else {})})
        client.persist("owned-session.json", {"session_id": SYNTHETIC_SESSION, "ownership_receipt": ownership})
        if imported:
            source = client.workspace / "local/g0/exported-cloud-g0.epro2"
            value = {"ok": True, "project_uuid": PROJECT, "local_only": True, "cloud_upload": False,
                     "project_directory": str(root), "source_sha256": "c" * 64, "source_size": 12,
                     "transfer_id": "2" * 32}
            arguments = {"source_path": str(source), "project_directory": str(root),
                         "expected_source_sha256": "c" * 64, "expected_source_size": 12,
                         "transfer_id": "2" * 32}
            script = client.directory / "recovery.import-staged.js"
            script.write_bytes((ACTIONS / "import_staged_archive.js").read_bytes())
            digest = hashlib.sha256(script.read_bytes()).hexdigest()
            started = client.persist("recovery.upload-start.json", {
                "schema_version": "pcb-agent-archive-upload/1", "session_id": SYNTHETIC_SESSION,
                "arguments": arguments, "automatic_retry": False, "commit_action_sha256": digest})
            ready = client.persist("recovery.upload-ready.json", {
                "schema_version": "pcb-agent-archive-upload-ready/1", "archive_sha256": "c" * 64,
                "archive_size": 12, "transfer_id": "2" * 32, "automatic_retry": False,
                "upload_start_receipt": started})
            dispatch = "3" * 32
            attempt = {"schema_version": "pcb-agent-runtime-dispatch/1", "dispatch_id": dispatch,
                       "operation": "import_staged_archive", "session_id": SYNTHETIC_SESSION,
                       "automatic_retry": False, "action_sha256": digest, "upload_ready_receipt": ready,
                       "arguments": ["invoke", "--session", SYNTHETIC_SESSION, "--ext-uuid", "eda",
                                     "--code-file", str(script), "--args", json.dumps(arguments), "--timeout", "1000"]}
            client.persist(dispatch + ".attempt.json", attempt)
            client.persist(dispatch + ".result.json", {**attempt, "process_exit_code": 0,
                           "envelope": {"ok": True, "value": value}})
            client._register_import(value, SYNTHETIC_SESSION, "c" * 64, root)
            registration = client.native_copies[PROJECT]
        restarted = FixedRuntime("synthetic-cli.exe", client.workspace / "local" / "restarted-evidence", timeout=1)
        row = {"sessionId": SYNTHETIC_SESSION, "origin": "cli", "headless": True,
               "status": "ready", "path": str(index)}
        return restarted, root, index, registration, client.directory / "owned-session.json", row

    def pending_native_open(self, client):
        old, fresh = "old-session-0000001", "fresh-session-00001"
        root, index, registration = self.registered_copy(client, session=old)
        dispatch = "6" * 32
        attempt = {"schema_version": "pcb-agent-runtime-dispatch/1", "dispatch_id": dispatch,
                   "operation": "open_registered_native_copy", "arguments": ["open", "--path", str(index), "--headless"],
                   "registration_receipt": registration["registration_receipt"], "automatic_retry": False,
                   "timeout_seconds": 1, "started_at": "2026-12-07T00:00:00+00:00"}
        result = {**attempt, "finished_at": "2026-12-07T00:00:01+00:00", "process_exit_code": 0,
                  "envelope": {"ok": True, "value": {"sessionId": fresh, "headless": True, "path": str(index)}}}
        creation = {"attempt": client.persist(dispatch + ".attempt.json", attempt),
                    "result": client.persist(dispatch + ".result.json", result)}
        ownership = client.persist("pending-native-open.session-ownership.json", {
            "schema_version": "pcb-agent-session-ownership/1", "session_id": fresh,
            "origin": "cli", "headless": True, "opened_blank": False, "index": str(index),
            "previous_registration": registration["registration_receipt"],
            "creation_receipts": creation, "claimed_at": "2026-12-07T00:00:02+00:00"})
        restarted = FixedRuntime("synthetic-cli.exe", client.workspace / "local" / "pending-open-recovery", timeout=1)
        rows = [{"sessionId": old, "origin": "cli", "headless": True, "status": "closed"},
                {"sessionId": fresh, "origin": "cli", "headless": True, "status": "ready", "path": str(index)}]
        return restarted, root, index, registration, Path(ownership["path"]), rows

    def owned_blank_archive(self, client, data, *, source_name="exported-cloud-g0.epro2"):
        source = client.workspace / "local/g0" / source_name
        source.parent.mkdir(parents=True)
        source.write_bytes(data)
        ownership = client.persist("chunk-import.ownership.json", {
            "schema_version": "pcb-agent-session-ownership/1", "session_id": SYNTHETIC_SESSION,
            "origin": "cli", "headless": True, "opened_blank": True})
        client.owned_sessions.add(SYNTHETIC_SESSION)
        client.ownership_receipts[SYNTHETIC_SESSION] = ownership
        return source, source.parent / "native-project", hashlib.sha256(data).hexdigest()

    def local_blank_environment(self):
        return {"ok": True, "is_client": True, "is_jlceda_pro": True, "current_document": None,
                "runtime_mode": {"online": False, "half_offline": True, "offline": False}}

    def successful_native_save(self):
        return {"ok": True, "status": "pcb_save_returned_true", "project_uuid": PROJECT, "pcb_uuid": PCB,
                "native_save_dispatched": True, "native_save_returned": True, "source_unchanged": True,
                "geometry_mutation_requested": False, "design_geometry_mutated": False,
                "source_check": {"design_source_match": True}}

    def successful_project_ready(self):
        return {"ok": True, "status": "ready", "read_only": True, "project_uuid": PROJECT,
                "wait_timeout_ms": 30000, "project_ready_returned": True}

    def synthetic_archive_dispatch(self, client, data, destination, calls, *, stage_change=None,
                                   commit_change=None, stage_error=None, commit_error=None):
        """Validate the data-only dispatch while supplying synthetic EDA replies."""
        received = bytearray()
        transfer_id = None
        def execute(command, operation, **kwargs):
            nonlocal transfer_id
            calls.append(operation)
            if operation == "inspect_environment":
                return {"ok": True, "value": self.local_blank_environment()}
            if operation == "stage_archive_upload":
                # The resource-wide unknown fence must exist before even chunk 0.
                lock_files = list((client.workspace / "local/g0-runtime/operation-locks").rglob("*.attempt.json"))
                self.assertEqual(len(lock_files), 1)
                script = Path(command[command.index("--code-file") + 1]).read_bytes()
                self.assertLessEqual(len(script), MAX_CODE_BYTES)
                first, suffix = script.split(b"\n", 1)
                prefix = b"const __PINNED_UPLOAD_ARGS__="
                self.assertTrue(first.startswith(prefix))
                args = json.loads(first[len(prefix):-1])
                self.assertEqual(suffix, (ACTIONS / "stage_archive_upload.js").read_bytes())
                self.assertEqual(command[command.index("--args") + 1], "{}")
                block = base64.b64decode(args["chunk_base64"], validate=True)
                self.assertLessEqual(len(block), UPLOAD_CHUNK_BYTES)
                self.assertEqual(args["offset"], len(received))
                self.assertEqual(args["chunk_sha256"], hashlib.sha256(block).hexdigest())
                self.assertEqual(kwargs["evidence"]["action_sha256"], hashlib.sha256(script).hexdigest())
                self.assertEqual(args["expected_source_size"], len(data))
                self.assertEqual(args["expected_source_sha256"], hashlib.sha256(data).hexdigest())
                if transfer_id is None:
                    transfer_id = args["transfer_id"]
                self.assertEqual(args["transfer_id"], transfer_id)
                if stage_error:
                    raise CliError(stage_error)
                received.extend(block)
                value = {"ok": True, "status": "ready" if len(received) == len(data) else "staging",
                         "transfer_id": transfer_id, "source_sha256": args["expected_source_sha256"],
                         "source_size": len(data), "chunk_sha256": args["chunk_sha256"],
                         "bytes_received": len(received)}
                return {"ok": True, "value": {**value, **(stage_change or {})}}
            if operation == "import_staged_archive":
                self.assertEqual(bytes(received), data)
                args = json.loads(command[command.index("--args") + 1])
                self.assertEqual(args["transfer_id"], transfer_id)
                self.assertEqual(args["expected_source_size"], len(data))
                self.assertEqual(Path(args["project_directory"]), destination)
                self.assertEqual(Path(command[command.index("--code-file") + 1]).read_bytes(),
                                 (ACTIONS / "import_staged_archive.js").read_bytes())
                if commit_error:
                    raise CliError(commit_error)
                value = {"ok": True, "project_uuid": PROJECT, "source_sha256": hashlib.sha256(data).hexdigest(),
                         "source_size": len(data), "transfer_id": transfer_id, "local_only": True,
                         "cloud_upload": False, "project_directory": str(destination)}
                value.update(commit_change or {})
                if value.get("ok") is True:
                    destination.mkdir()
                    (destination / "project.eprj3").write_bytes(b"synthetic native import")
                return {"ok": True, "value": value}
            self.fail("unexpected dedicated archive dispatch: " + operation)
        return execute

    def test_fixed_source_matches_manifest_and_hashes_composed_verifier(self):
        with self.runtime() as client:
            source, digest = client.action_source("capture_pcb_live_model")
            self.assertEqual(digest, client.manifest["capture_pcb_live_model"]["sha256"])
            self.assertEqual(len(source), client.manifest["capture_pcb_live_model"]["size"])
            verifier, digest = client.action_source("verify_imported_board")
            expected = (ACTIONS / "schematic_import_validation.js").read_bytes() + b"\n" + (
                ACTIONS / "verify_imported_board.js").read_bytes()
            self.assertEqual(verifier, expected)
            self.assertEqual(digest, hashlib.sha256(expected).hexdigest())

    def test_changed_source_hash_is_rejected_before_dispatch(self):
        with self.runtime() as client:
            client.manifest = {**client.manifest, "capture_pcb_live_model": {
                **client.manifest["capture_pcb_live_model"], "sha256": "0" * 64}}
            with patch.object(client, "_execute") as execute:
                self.assert_code("fixed_action_hash_mismatch", lambda: client.invoke(
                    "capture_pcb_live_model", SYNTHETIC_SESSION, self.target()))
            execute.assert_not_called()

    def test_unknown_action_and_caller_code_are_rejected_before_dispatch(self):
        with self.runtime() as client, patch.object(client, "_execute") as execute:
            for action, arguments in (("evaluate", {}), ("capture_pcb_live_model", {**self.target(), "code": "return true"}),
                                      ("capture_pcb_live_model", {**self.target(), "ext_uuid": "other"})):
                with self.subTest(action=action, extra=set(arguments) - set(self.target())):
                    self.assert_code("runtime_action_arguments_not_allowlisted", lambda: client.invoke(
                        action, SYNTHETIC_SESSION, arguments))
            execute.assert_not_called()

    def test_session_and_explicit_target_values_reject_control_or_wrong_identity(self):
        with self.runtime() as client, patch.object(client, "_execute") as execute:
            for session in ("", "short", "session\n--code", "x" * 129):
                with self.subTest(session=session):
                    self.assert_code("invalid_runtime_session", lambda: client.invoke(
                        "capture_pcb_live_model", session, self.target()))
            for identity in ("", "project-name", "a" * 65, 123, None):
                with self.subTest(identity=identity):
                    args = {**self.target(), "expected_project_uuid": identity}
                    self.assert_code("invalid_runtime_target_identity", lambda: client.invoke(
                        "capture_pcb_live_model", SYNTHETIC_SESSION, args))
            execute.assert_not_called()

    def test_save_and_recomputed_drc_require_literal_true_opt_in(self):
        with self.runtime() as client, patch.object(client, "_execute") as execute:
            for opt_in in (False, 1, "true", None):
                with self.subTest(opt_in=opt_in):
                    self.assert_code("native_save_opt_in_required", lambda: client.invoke(
                        "verify_imported_board", SYNTHETIC_SESSION, {}, allow_save=opt_in))
                    self.assert_code("native_save_opt_in_required", lambda: client.invoke(
                        "save_native_project", SYNTHETIC_SESSION, self.target(), allow_save=opt_in))
                    self.assert_code("native_drc_opt_in_required", lambda: client.invoke(
                        "inspect_drc", SYNTHETIC_SESSION, {**self.target(), "run": True}, allow_drc=opt_in))
            execute.assert_not_called()

    def test_required_action_fields_are_rejected_before_dispatch(self):
        with self.runtime() as client, patch.object(client, "_execute") as execute:
            for action, arguments, options in (
                    ("capture_pcb_live_model", {"expected_project_uuid": PROJECT}, {}),
                    ("open_project_by_uuid", {}, {}),
                    ("verify_imported_board", {}, {"allow_save": True}),
                    ("save_native_project", {}, {"allow_save": True}),
                    ("create_board_from_schematic", {}, {"allow_write": True}),
                    ("export_project_archive", {"expected_project_uuid": PROJECT}, {}),
                    ("download_project_archive", {"expected_project_uuid": PROJECT}, {}),
                    ("inspect_drc", {"expected_project_uuid": PROJECT}, {"allow_drc": True})):
                with self.subTest(action=action):
                    self.assert_code("runtime_action_required_arguments_missing", lambda: client.invoke(
                        action, SYNTHETIC_SESSION, arguments, **options))
            execute.assert_not_called()

    def test_capture_document_source_bytes_accepts_only_its_five_target_fields(self):
        action = "capture_document_source_bytes"
        fields = {"expected_project_uuid": PROJECT, "expected_document_uuid": PCB, "pcb_uuid": PCB,
                  "schematic_uuid": "c" * 16, "page_uuid": "d" * 16}
        with self.runtime() as client:
            def execute(command, operation, **_kwargs):
                self.assertEqual(operation, action)
                self.assertEqual(json.loads(command[command.index("--args") + 1]), fields)
                return {"ok": True, "value": {"ok": True}}
            with patch.object(client, "_execute", side_effect=execute):
                self.assertEqual(client.invoke(action, SYNTHETIC_SESSION, fields), {"ok": True})

        with self.runtime() as client, patch.object(client, "action_source") as source, \
                patch.object(client, "_execute") as execute:
            for missing in fields:
                with self.subTest(missing=missing):
                    self.assert_code("runtime_action_required_arguments_missing", lambda: client.invoke(
                        action, SYNTHETIC_SESSION, {key: value for key, value in fields.items() if key != missing}))
            self.assert_code("runtime_action_arguments_not_allowlisted", lambda: client.invoke(
                action, SYNTHETIC_SESSION, {**fields, "extra": "not allowed"}))
            source.assert_not_called()
            execute.assert_not_called()

    def test_inspect_device_file_dispatches_readonly_without_write_capabilities(self):
        action = "inspect_device_file"
        observed = {"ok": True, "status": "device_file_observed", "read_only": True}
        targets = [{**self.target(), "device_uuid": "c" * 32}]
        for length in (8, 64):
            targets.append({"expected_project_uuid": "a" * length,
                            "expected_document_uuid": "b" * length, "pcb_uuid": "b" * length,
                            "device_uuid": "c" * length})
        for fields in targets:
            with self.subTest(identity_length=len(fields["device_uuid"])), self.runtime() as client, \
                    patch.object(client, "action_source", wraps=client.action_source) as source, \
                    patch.object(client, "_execute", return_value={"ok": True, "value": observed}) as execute, \
                    patch.object(client, "_require_registered_copy") as registered, \
                    patch.object(client, "_reserve_write") as reserve:
                self.assertEqual(client.invoke(action, SYNTHETIC_SESSION, fields), observed)
                source.assert_called_once_with(action)
                execute.assert_called_once()
                command, operation = execute.call_args.args
                self.assertEqual(operation, action)
                self.assertEqual(json.loads(command[command.index("--args") + 1]), fields)
                self.assertEqual(Path(command[command.index("--code-file") + 1]).read_bytes(),
                                 (ACTIONS / "inspect_device_file.js").read_bytes())
                self.assertFalse(execute.call_args.kwargs["evidence"]["native_save_requested"])
                registered.assert_not_called()
                reserve.assert_not_called()

    def test_inspect_device_file_missing_target_field_rejects_before_action_read(self):
        fields = {**self.target(), "device_uuid": "c" * 32}
        with self.runtime() as client, patch.object(client, "action_source") as source, \
                patch.object(client, "_execute") as execute:
            for missing in fields:
                with self.subTest(missing=missing):
                    arguments = {key: value for key, value in fields.items() if key != missing}
                    self.assert_code("runtime_action_required_arguments_missing", lambda: client.invoke(
                        "inspect_device_file", SYNTHETIC_SESSION, arguments))
                    source.assert_not_called()
                    execute.assert_not_called()

    def test_inspect_device_file_invalid_target_field_rejects_before_action_read(self):
        fields = {**self.target(), "device_uuid": "c" * 32}
        invalid_values = (None, True, 123, [], {}, "", "not-a-uuid", "a" * 7, "a" * 65,
                          "g" * 16, "a" * 16 + "\n", "a" * 16 + "\x00")
        with self.runtime() as client, patch.object(client, "action_source") as source, \
                patch.object(client, "_execute") as execute:
            for field in fields:
                for invalid in invalid_values:
                    with self.subTest(field=field, invalid=invalid):
                        arguments = {**fields, field: invalid}
                        self.assert_code("invalid_runtime_target_identity", lambda: client.invoke(
                            "inspect_device_file", SYNTHETIC_SESSION, arguments))
                        source.assert_not_called()
                        execute.assert_not_called()

    def test_inspect_device_file_extra_argument_rejects_before_action_read(self):
        fields = {**self.target(), "device_uuid": "c" * 32}
        with self.runtime() as client, patch.object(client, "action_source") as source, \
                patch.object(client, "_execute") as execute:
            for key, value in (("library_uuid", "system"), ("run", True),
                               ("code", "return true"), ("extra", "not allowed")):
                with self.subTest(extra=key):
                    self.assert_code("runtime_action_arguments_not_allowlisted", lambda: client.invoke(
                        "inspect_device_file", SYNTHETIC_SESSION, {**fields, key: value}))
                    source.assert_not_called()
                    execute.assert_not_called()

    def test_explicit_write_opt_in_does_not_adopt_unowned_or_unregistered_sessions(self):
        verify = {"expected_project_uuid": PROJECT, "expected_document_uuid": PCB, "pcb_uuid": PCB,
                  "source_board_name": "Board", "source_pcb_uuid": PCB,
                  "source_schematic_uuid": "c" * 16, "layout_board_name": "Layout",
                  "layout_schematic_uuid": "d" * 16, "expected_enabled_signal_layer_ids": []}
        drc = {**self.target(), "run": True}
        with self.runtime() as client, patch.object(client, "_execute") as execute:
            self.assert_code("native_write_requires_registered_owned_copy", lambda: client.invoke(
                "verify_imported_board", SYNTHETIC_SESSION, verify, allow_save=True))
            self.assert_code("native_write_requires_registered_owned_copy", lambda: client.invoke(
                "inspect_drc", SYNTHETIC_SESSION, drc, allow_drc=True))
            self.assert_code("native_write_requires_registered_owned_copy", lambda: client.invoke(
                "save_native_project", SYNTHETIC_SESSION, self.target(), allow_save=True))
            execute.assert_not_called()

    def test_invoke_stages_exact_fixed_source_and_serialized_target_without_shell(self):
        with self.runtime() as client:
            process = SyntheticProcess({"ok": True, "value": {"ok": True, "status": "observed"}})
            def spawn(command, **kwargs):
                self.assertEqual(command[0], "synthetic-cli.exe")
                self.assertEqual(command[1:3], ["invoke", "--session"])
                self.assertEqual(command[command.index("--ext-uuid") + 1], "eda")
                self.assertNotIn("--code", command)
                source = Path(command[command.index("--code-file") + 1]).read_bytes()
                self.assertEqual(source, (ACTIONS / "capture_pcb_live_model.js").read_bytes())
                self.assertEqual(json.loads(command[command.index("--args") + 1]), self.target())
                self.assertFalse(kwargs["shell"])
                self.assertEqual(kwargs["stdin"], subprocess.DEVNULL)
                self.assertEqual(len(self.artifacts(client, ".attempt.json")), 1)
                return process
            with patch(RUNTIME + ".subprocess.Popen", side_effect=spawn) as popen:
                value = client.invoke("capture_pcb_live_model", SYNTHETIC_SESSION, self.target())
            self.assertEqual(value, {"ok": True, "status": "observed"})
            self.assertEqual(popen.call_count, 1)
            receipt = self.artifacts(client, ".result.json")[0]
            self.assertFalse(receipt["automatic_retry"])
            self.assertFalse(receipt["native_save_requested"])
            self.assertEqual(receipt["session_id"], SYNTHETIC_SESSION)
            self.assertEqual(receipt["action_sha256"], client.manifest["capture_pcb_live_model"]["sha256"])

    def test_outer_success_does_not_certify_failed_or_missing_business_result(self):
        for business in ({"ok": False, "status": "unavailable"}, {"ok": 1}, True, None):
            with self.subTest(business=business), self.runtime() as client:
                process = SyntheticProcess({"ok": True, "value": business})
                with patch(RUNTIME + ".subprocess.Popen", return_value=process):
                    self.assert_code("runtime_business_result_not_confirmed", lambda: client.invoke(
                        "capture_pcb_live_model", SYNTHETIC_SESSION, self.target()))
                receipt = self.artifacts(client, ".result.json")[0]
                self.assertEqual(receipt["envelope"]["value"], business)

    def test_transport_failure_preserves_attempt_and_failure_without_retry(self):
        raw_values = ((b'{"ok":false,"value":{"reason":"synthetic"}}', "cli_reported_failure"),
                      (b'{"ok":true,"value":{', "invalid_json_envelope"),
                      (b'{"ok":1,"value":{}}', "missing_boolean_ok"))
        for raw, code in raw_values:
            with self.subTest(code=code), self.runtime() as client:
                process = SyntheticProcess(raw=raw)
                with patch(RUNTIME + ".subprocess.Popen", return_value=process) as popen:
                    self.assert_code(code, lambda: client.invoke(
                        "capture_pcb_live_model", SYNTHETIC_SESSION, self.target()))
                self.assertEqual(popen.call_count, 1)
                self.assertEqual(len(self.artifacts(client, ".attempt.json")), 1)
                failure = self.artifacts(client, ".failure.json")[0]
                self.assertEqual(failure["error"], code)
                self.assertEqual(failure["outcome"], "unknown")
                self.assertFalse(failure["automatic_retry"])
                self.assertEqual(self.artifacts(client, ".result.json"), [])

    def test_cli_business_failure_response_is_preserved_for_caller(self):
        response = {"ok": False, "value": {"reason": "synthetic-private-response"}}
        with self.runtime() as client, patch(RUNTIME + ".subprocess.Popen", return_value=SyntheticProcess(response)):
            with self.assertRaises(CliError) as raised:
                client._execute(["session", "list"], "session_inventory")
            self.assertEqual(raised.exception.code, "cli_reported_failure")
            self.assertEqual(raised.exception.response, response)
            self.assertEqual(raised.exception.exit_code, 0)
            failure = self.artifacts(client, ".failure.json")[0]
            self.assertEqual(failure["envelope"], response)

    def test_timeout_is_unknown_and_never_automatically_replayed(self):
        with self.runtime() as client:
            process = SyntheticProcess(raw=b"", timeout=True)
            with patch(RUNTIME + ".subprocess.Popen", return_value=process) as popen:
                self.assert_code("runtime_timeout_outcome_unknown", lambda: client.invoke(
                    "capture_pcb_live_model", SYNTHETIC_SESSION, self.target()))
            self.assertEqual(popen.call_count, 1)
            self.assertEqual(process.kill_calls, 1)
            failure = self.artifacts(client, ".failure.json")[0]
            self.assertEqual(failure["outcome"], "unknown")
            self.assertFalse(failure["automatic_retry"])

    def test_nonzero_exit_and_output_overflow_cannot_return_success(self):
        with self.runtime() as client:
            process = SyntheticProcess({"ok": True, "value": {"ok": True}}, status=7)
            with patch(RUNTIME + ".subprocess.Popen", return_value=process):
                self.assert_code("runtime_nonzero_exit_outcome_unknown", lambda: client.invoke(
                    "capture_pcb_live_model", SYNTHETIC_SESSION, self.target()))
        with self.runtime() as client:
            process = SyntheticProcess(raw=b"x" * 65)
            with patch(RUNTIME + ".MAX_BYTES", 64), patch(RUNTIME + ".subprocess.Popen", return_value=process):
                self.assert_code("runtime_output_limit_outcome_unknown", lambda: client.invoke(
                    "capture_pcb_live_model", SYNTHETIC_SESSION, self.target()))
            self.assertGreaterEqual(process.kill_calls, 1)

    def test_evidence_is_local_write_once_and_not_path_injected(self):
        with self.runtime() as client:
            reference = client.persist("capture.json", {"observed": True})
            data = Path(reference["path"]).read_bytes()
            self.assertEqual(reference["size"], len(data))
            self.assertEqual(reference["sha256"], hashlib.sha256(data).hexdigest())
            with self.assertRaises(FileExistsError):
                client.persist("capture.json", {"observed": False})
            for name in ("../escape.json", "nested/escape.json", "", "/absolute.json"):
                with self.subTest(name=name):
                    self.assert_code("invalid_runtime_artifact_name", lambda: client.persist(name, {}))
            outside = client.directory.parent.parent / "outside"
            self.assert_code("runtime_evidence_must_be_local", lambda: FixedRuntime("synthetic-cli.exe", outside))

    def test_content_addressed_reference_rejects_missing_or_non_record_payloads(self):
        with self.runtime() as client:
            for value in (None, [], {"path": str(client.directory / "absent.json"), "size": 0, "sha256": "0" * 64}):
                with self.subTest(value=value):
                    self.assert_code("runtime_reference_changed", lambda: _read_reference(value))
            path = client.directory / "array.json"
            data = b"[]"
            path.write_bytes(data)
            self.assert_code("runtime_reference_changed", lambda: _read_reference({
                "path": str(path), "size": len(data), "sha256": hashlib.sha256(data).hexdigest()}))

    def test_content_addressed_reference_bounds_reads_before_digest_or_json_parsing(self):
        with self.runtime() as client:
            reference = client.persist("bounded-reference.json", {"observed": True})
            for changed in ({"size": True}, {"size": MAX_BYTES + 1}, {"size": -1},
                            {"sha256": "not-a-digest"}, {"sha256": None}):
                with self.subTest(changed=changed), patch(RUNTIME + ".Path.open") as opened:
                    self.assert_code("runtime_reference_changed", lambda: _read_reference({**reference, **changed}))
                opened.assert_not_called()

            class GrowingReader(io.BytesIO):
                requested = None

                def read(self, size=-1):
                    self.requested = size
                    return super().read(size)

            # A valid declaration cannot cause an unbounded read if its file
            # changes after the reference was written.
            stream = GrowingReader(Path(reference["path"]).read_bytes() + b"extra bytes")
            with patch(RUNTIME + ".Path.open", return_value=stream):
                self.assert_code("runtime_reference_changed", lambda: _read_reference(reference))
            self.assertEqual(stream.requested, reference["size"] + 1)

    def test_windows_reparse_attribute_is_rejected_without_junction_api(self):
        fake_stat = SimpleNamespace(st_file_attributes=0x400)
        with patch(RUNTIME + ".Path.is_symlink", return_value=False), \
                patch(RUNTIME + ".Path.lstat", return_value=fake_stat):
            self.assert_code("linked_runtime_path", lambda: _not_linked(Path("synthetic-link")))

    def test_session_inventory_rejects_non_list_or_non_record_values(self):
        with self.runtime() as client:
            for value in (None, {}, ["session"], [None]):
                with self.subTest(value=value), patch.object(client, "_execute", return_value={"ok": True, "value": value}):
                    self.assert_code("invalid_session_inventory", client.sessions)

    def test_open_blank_claims_only_fresh_cli_owned_headless_session(self):
        with self.runtime() as client, patch.object(client, "sessions", side_effect=[[], [{
                "sessionId": SYNTHETIC_SESSION, "origin": "cli", "headless": True}]]), \
                patch.object(client, "_execute", return_value={"ok": True, "value": {"sessionId": SYNTHETIC_SESSION}}) as execute:
            self.assertEqual(client.open_blank(), SYNTHETIC_SESSION)
            self.assertIn(SYNTHETIC_SESSION, client.owned_sessions)
            execute.assert_called_once_with(["open", "--headless"], "open_owned_blank_session")

    def test_open_blank_refuses_reused_session_and_user_or_visible_sessions(self):
        with self.runtime() as client, patch.object(client, "sessions", return_value=[{"sessionId": SYNTHETIC_SESSION}]), \
                patch.object(client, "_execute", return_value={"ok": True, "value": {"sessionId": SYNTHETIC_SESSION}}):
            self.assert_code("fresh_session_identity_not_confirmed", client.open_blank)
            self.assertEqual(client.owned_sessions, set())
        for origin, headless in (("user", True), ("cli", False), ("cli", None)):
            with self.subTest(origin=origin, headless=headless), self.runtime() as client, \
                    patch.object(client, "sessions", side_effect=[[], [{"sessionId": SYNTHETIC_SESSION, "origin": origin, "headless": headless}]]), \
                    patch.object(client, "_execute", return_value={"ok": True, "value": {"sessionId": SYNTHETIC_SESSION}}):
                self.assert_code("owned_headless_session_not_confirmed", client.open_blank)
                self.assertEqual(client.owned_sessions, set())

    def test_open_blank_does_not_claim_a_closed_returned_session(self):
        with self.runtime() as client, patch.object(client, "sessions", side_effect=[[], [{
                "sessionId": SYNTHETIC_SESSION, "origin": "cli", "headless": True, "status": "closed"}]]), \
                patch.object(client, "_execute", return_value={"ok": True, "value": {"sessionId": SYNTHETIC_SESSION}}):
            self.assert_code("owned_headless_session_not_confirmed", client.open_blank)
            self.assertNotIn(SYNTHETIC_SESSION, client.owned_sessions)

    def test_registration_and_ownership_receipts_bind_writes_to_unchanged_copy(self):
        session_row = {"sessionId": SYNTHETIC_SESSION, "origin": "cli", "headless": True,
                       "path": ""}
        with self.runtime() as client:
            _root, index, registration = self.registered_copy(client)
            session_row["path"] = str(index)
            with patch.object(client, "sessions", return_value=[session_row]), \
                    patch.object(client, "invoke", return_value={"ok": True}):
                client._require_registered_copy(SYNTHETIC_SESSION, PROJECT)
            receipt_path = Path(registration["registration_receipt"]["path"])
            receipt_path.write_bytes(receipt_path.read_bytes() + b"tampered")
            with patch.object(client, "sessions", return_value=[session_row]):
                self.assert_code("runtime_reference_changed", lambda: client._require_registered_copy(
                    SYNTHETIC_SESSION, PROJECT))
        with self.runtime() as client:
            root, index, registration = self.registered_copy(client)
            session_row["path"] = str(index)
            registration["source_archive_sha256"] = "e" * 64
            with patch.object(client, "sessions", return_value=[session_row]):
                self.assert_code("native_copy_registration_receipt_changed", lambda: client._require_registered_copy(
                    SYNTHETIC_SESSION, PROJECT))
            registration["source_archive_sha256"] = "c" * 64
            (root / "changed.bin").write_bytes(b"unregistered file")
            with patch.object(client, "sessions", return_value=[session_row]):
                self.assert_code("registered_native_copy_changed", lambda: client._require_registered_copy(
                    SYNTHETIC_SESSION, PROJECT))

    def test_g1_runtime_uses_configured_local_copy_and_explicit_cli_visible_session(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory).resolve()
            native_root = root / "local" / "g1" / "native-project"
            with patch(RUNTIME + ".Path.cwd", return_value=root):
                client = FixedRuntime("synthetic-cli.exe", root / "local" / "g1-runtime",
                                      native_root=native_root, headless_sessions=False)
            session = SYNTHETIC_SESSION
            ownership = client.persist("visible.ownership.json", {
                "schema_version": "pcb-agent-session-ownership/1", "session_id": session,
                "origin": "cli", "headless": False, "opened_blank": False,
                "index": str(native_root / "native.eprj3")})
            client.owned_sessions.add(session)
            client.ownership_receipts[session] = ownership
            native_root.mkdir(parents=True)
            index = native_root / "native.eprj3"
            index.write_bytes(b"synthetic G1 native index")
            client._register_import({"ok": True, "project_uuid": PROJECT}, session, "c" * 64, native_root)
            registration = client.native_copies[PROJECT]
            self.assertEqual(Path(registration["native_root"]), native_root)
            self.assertEqual(client._read_registered_copy(registration["registration_receipt"])[1], native_root)
            with patch.object(client, "sessions", return_value=[{
                    "sessionId": session, "origin": "cli", "headless": False,
                    "status": "ready", "path": str(index)}]):
                self.assertEqual(client._require_owned_session(session)["headless"], False)

    def test_runtime_native_root_must_stay_inside_ignored_local_directory(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory).resolve()
            with patch(RUNTIME + ".Path.cwd", return_value=root):
                self.assert_code("native_copy_must_remain_under_local", lambda: FixedRuntime(
                    "synthetic-cli.exe", root / "local" / "evidence", native_root=root / "source-project"))
                self.assert_code("visible_session_requires_g1_copy", lambda: FixedRuntime(
                    "synthetic-cli.exe", root / "local" / "evidence",
                    native_root=root / "local" / "g0" / "native-project", headless_sessions=False))

    def test_g1_runtime_opens_an_explicitly_owned_visible_cli_session(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory).resolve()
            row = {"sessionId": SYNTHETIC_SESSION, "origin": "cli", "headless": False}
            with patch(RUNTIME + ".Path.cwd", return_value=root):
                client = FixedRuntime("synthetic-cli.exe", root / "local" / "g1-runtime",
                                      native_root=root / "local" / "g1" / "native-project",
                                      headless_sessions=False)
            with patch.object(client, "sessions", side_effect=[[], [row]]), \
                    patch.object(client, "_execute", return_value={"ok": True, "value": {
                        "sessionId": SYNTHETIC_SESSION}}) as execute:
                self.assertEqual(client.open_blank(), SYNTHETIC_SESSION)
                execute.assert_called_once_with(["open"], "open_owned_blank_session")
            receipt = _read_reference(client.ownership_receipts[SYNTHETIC_SESSION])
            self.assertIs(receipt["headless"], False)

    def test_visible_copy_clones_selected_native_directory_and_registers_the_opened_path(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory).resolve()
            source = root / "source-project"
            source.mkdir()
            index = source / "native.eprj3"
            index.write_bytes(b"native project index")
            (source / "pcb").mkdir()
            (source / "pcb" / "board.epcb2").write_bytes(b"native board document")
            native_root = root / "local" / "g1" / "native-copy-test"
            with patch(RUNTIME + ".Path.cwd", return_value=root):
                client = FixedRuntime("synthetic-cli.exe", root / "local" / "g1-runtime",
                                      native_root=native_root, headless_sessions=False)
            session = SYNTHETIC_SESSION
            row = {"sessionId": session, "origin": "cli", "headless": False,
                   "status": "ready", "path": str(native_root / "native.eprj3")}
            observed = {"ok": True, "read_only": True, "status": "observed",
                        "project": {"uuid": PROJECT}, "current_document": None,
                        "boards": [{"project_uuid": PROJECT, "pcb": {"uuid": PCB},
                                    "schematic": {"uuid": "c" * 16}}]}
            def invoke(name, _session, _arguments):
                return ({"ok": True, "read_only": True, "status": "ready", "project_uuid": PROJECT,
                         "wait_timeout_ms": 30000, "project_ready_returned": True}
                        if name == "wait_project_ready" else observed)

            with patch.object(client, "sessions", side_effect=[[], [row]]), \
                    patch.object(client, "_execute", return_value={"ok": True, "value": {
                        "sessionId": session}}) as execute, patch.object(client, "invoke", side_effect=invoke):
                result = client.create_visible_native_copy(index)
            copied_index = native_root / "native.eprj3"
            self.assertEqual(result["session_id"], session)
            self.assertEqual(Path(result["native_index"]), copied_index)
            self.assertEqual(copied_index.read_bytes(), index.read_bytes())
            self.assertEqual((native_root / "pcb" / "board.epcb2").read_bytes(), b"native board document")
            self.assertEqual(client.native_copies[PROJECT]["session_id"], session)
            self.assertIn("--path", execute.call_args.args[0])
            self.assertNotIn("--headless", execute.call_args.args[0])

    def test_visible_copy_refuses_a_source_project_open_in_an_existing_session(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory).resolve()
            source = root / "source-project"
            source.mkdir()
            index = source / "native.eprj3"
            index.write_bytes(b"native project index")
            with patch(RUNTIME + ".Path.cwd", return_value=root):
                client = FixedRuntime("synthetic-cli.exe", root / "local" / "g1-runtime",
                                      native_root=root / "local" / "g1" / "native-copy-test",
                                      headless_sessions=False)
            row = {"sessionId": "other-session-0001", "origin": "user", "headless": False,
                   "status": "ready", "path": str(index)}
            with patch.object(client, "sessions", return_value=[row]), patch.object(client, "_execute") as execute:
                self.assert_code("native_copy_source_open_in_session",
                                 lambda: client.create_visible_native_copy(index))
                execute.assert_not_called()
            self.assertFalse(client.native_root.exists())

    def test_registered_write_requires_inventory_to_report_exact_native_index(self):
        for path_kind in ("absent", "different", "relative", "directory", "legacy_field", "null"):
            with self.subTest(path_kind=path_kind), self.runtime() as client:
                _root, index, _registration = self.registered_copy(client)
                row = {"sessionId": SYNTHETIC_SESSION, "origin": "cli", "headless": True}
                if path_kind == "different":
                    row["path"] = str(index.parent / "other.eprj3")
                elif path_kind == "relative":
                    row["path"] = "local/g0/native-project/native.eprj3"
                elif path_kind == "directory":
                    row["path"] = str(index.parent)
                elif path_kind == "legacy_field":
                    row["projectPath"] = str(index)
                elif path_kind == "null":
                    row["path"] = None
                with patch.object(client, "sessions", return_value=[row]), \
                        patch.object(client, "_execute") as execute:
                    self.assert_code("native_copy_session_path_changed", lambda: client._require_registered_copy(
                        SYNTHETIC_SESSION, PROJECT))
                execute.assert_not_called()

    def test_ownership_receipt_and_live_session_inventory_must_still_match(self):
        row = {"sessionId": SYNTHETIC_SESSION, "origin": "cli", "headless": True}
        with self.runtime() as client:
            self.registered_copy(client)
            with patch.object(client, "sessions", return_value=[row]):
                self.assertEqual(client._require_owned_session(SYNTHETIC_SESSION), row)
            reference = client.ownership_receipts[SYNTHETIC_SESSION]
            Path(reference["path"]).write_bytes(b"{}")
            with patch.object(client, "sessions", return_value=[row]):
                self.assert_code("runtime_reference_changed", lambda: client._require_owned_session(
                    SYNTHETIC_SESSION))

        for changed in ({**row, "origin": "user"}, {**row, "headless": False}, {**row, "closed": True}):
            with self.subTest(changed=changed), self.runtime() as client:
                self.registered_copy(client)
                with patch.object(client, "sessions", return_value=[changed]):
                    self.assert_code("native_session_ownership_changed", lambda: client._require_owned_session(
                        SYNTHETIC_SESSION))

    def test_unknown_write_fence_blocks_replay_across_runtime_instances_and_actions(self):
        with self.runtime() as client:
            root = client.workspace / "local" / "g0" / "native-project"
            root.mkdir(parents=True)
            client._reserve_write(root, action="inspect_drc", source_sha256="a" * 64,
                                  project=PROJECT, arguments={"run": True})
            second_runtime = FixedRuntime("synthetic-cli.exe", client.workspace / "local" / "other-evidence")
            with self.assertRaises(CliError) as raised:
                second_runtime._reserve_write(root, action="verify_imported_board", source_sha256="b" * 64,
                                              project=PROJECT, arguments={"different": True})
            self.assertEqual(raised.exception.code, "native_write_previous_outcome_unconfirmed")

    def test_confirmed_fence_chain_allows_next_write_and_detects_modified_history(self):
        with self.runtime() as client:
            root = client.workspace / "local" / "g0" / "native-project"
            root.mkdir(parents=True)
            registration = client.persist("registered-copy.json", {"schema_version": "synthetic-registration/1"})
            first = client._reserve_write(root, action="first", source_sha256="a" * 64,
                                          project=PROJECT, arguments={})
            client._confirm_write(first, {"ok": True}, registration)
            second = client._reserve_write(root, action="second", source_sha256="a" * 64,
                                           project=PROJECT, arguments={})
            self.assertTrue(Path(second["path"]).exists())
            confirmation = Path(first["confirmation_path"])
            confirmation.write_bytes(confirmation.read_bytes() + b"changed")
            self.assert_code("native_write_fence_history_invalid", lambda: client._reserve_write(
                root, action="third", source_sha256="a" * 64, project=PROJECT, arguments={}))

    def test_write_fence_rejects_orphan_files_and_atomic_reservation_collisions(self):
        with self.runtime() as client:
            root = client.workspace / "local/g0/native-project"
            root.mkdir(parents=True)
            first = client._reserve_write(root, action="first", source_sha256="a" * 64,
                                          project=PROJECT, arguments={})
            Path(first["path"]).unlink()
            Path(first["confirmation_path"]).write_bytes(b"{}")
            self.assert_code("native_write_fence_history_invalid", lambda: client._reserve_write(
                root, action="second", source_sha256="a" * 64, project=PROJECT, arguments={}))

        with self.runtime() as client:
            root = client.workspace / "local/g0/native-project"
            root.mkdir(parents=True)
            with patch(RUNTIME + "._write_once", side_effect=FileExistsError):
                self.assert_code("native_write_concurrent_attempt_blocked", lambda: client._reserve_write(
                    root, action="first", source_sha256="a" * 64, project=PROJECT, arguments={}))

    def test_unknown_business_result_or_failed_registration_never_confirms_write(self):
        for mode in ("business_false", "registration_failed"):
            with self.subTest(mode=mode), self.runtime() as client:
                _root, index, _registration = self.registered_copy(client)
                row = {"sessionId": SYNTHETIC_SESSION, "origin": "cli", "headless": True,
                       "path": str(index)}
                args = {**self.target(), "run": True}
                def execute(_command, operation, **_kwargs):
                    if operation == "inspect_project":
                        return {"ok": True, "value": {"ok": True}}
                    return {"ok": True, "value": {"ok": mode != "business_false"}}
                with patch.object(client, "sessions", return_value=[row]), \
                        patch.object(client, "action_source", return_value=(b"fixed action", "a" * 64)), \
                        patch.object(client, "_execute", side_effect=execute):
                    if mode == "registration_failed":
                        with patch.object(client, "_register_import", side_effect=CliError("synthetic_registration_failure")):
                            self.assert_code("synthetic_registration_failure", lambda: client.invoke(
                                "inspect_drc", SYNTHETIC_SESSION, args, allow_drc=True))
                    else:
                        self.assert_code("runtime_business_result_not_confirmed", lambda: client.invoke(
                            "inspect_drc", SYNTHETIC_SESSION, args, allow_drc=True))
                    self.assert_code("native_write_previous_outcome_unconfirmed", lambda: client.invoke(
                        "inspect_drc", SYNTHETIC_SESSION, args, allow_drc=True))
                self.assertEqual(list((client.workspace / "local/g0-runtime/operation-locks").rglob("*.confirmed.json")), [])

    def test_successful_write_registers_updated_copy_before_confirming_next_operation(self):
        with self.runtime() as client:
            _root, index, original = self.registered_copy(client)
            original_reference = original["registration_receipt"]
            row = {"sessionId": SYNTHETIC_SESSION, "origin": "cli", "headless": True,
                   "path": str(index)}
            def execute(_command, operation, **_kwargs):
                return {"ok": True, "value": {"ok": True, "observed_action": operation}}
            with patch.object(client, "sessions", return_value=[row]), \
                    patch.object(client, "action_source", return_value=(b"fixed action", "a" * 64)), \
                    patch.object(client, "_execute", side_effect=execute):
                for _ in range(2):
                    result = client.invoke("inspect_drc", SYNTHETIC_SESSION, {**self.target(), "run": True}, allow_drc=True)
                    self.assertTrue(result["ok"])
            self.assertNotEqual(client.native_copies[PROJECT]["registration_receipt"], original_reference)
            confirmations = list((client.workspace / "local/g0-runtime/operation-locks").rglob("*.confirmed.json"))
            self.assertEqual(len(confirmations), 2)
            for path in confirmations:
                receipt = json.loads(path.read_bytes())
                registered = receipt["registration_receipt"]
                raw = Path(registered["path"]).read_bytes()
                self.assertEqual(hashlib.sha256(raw).hexdigest(), registered["sha256"])

    def test_unknown_transport_write_stays_fenced_without_replay(self):
        with self.runtime() as client:
            root, index, _registration = self.registered_copy(client)
            row = {"sessionId": SYNTHETIC_SESSION, "origin": "cli", "headless": True,
                   "path": str(index)}
            args = {**self.target(), "run": True}
            def execute(command, operation, **_kwargs):
                if operation == "inspect_project":
                    return {"ok": True, "value": {"ok": True}}
                raise CliError("runtime_timeout_outcome_unknown")
            with patch.object(client, "sessions", return_value=[row]), \
                    patch.object(client, "action_source", return_value=(b"fixed action", "a" * 64)), \
                    patch.object(client, "_execute", side_effect=execute) as dispatched:
                self.assert_code("runtime_timeout_outcome_unknown", lambda: client.invoke(
                    "inspect_drc", SYNTHETIC_SESSION, args, allow_drc=True))
                self.assert_code("native_write_previous_outcome_unconfirmed", lambda: client.invoke(
                    "inspect_drc", SYNTHETIC_SESSION, args, allow_drc=True))
            write_dispatches = [call for call in dispatched.call_args_list if call.args[1] == "inspect_drc"]
            self.assertEqual(len(write_dispatches), 1)
            lock_dirs = list((client.workspace / "local/g0-runtime/operation-locks").glob("*"))
            self.assertEqual(len(list(lock_dirs[0].glob("*.attempt.json"))), 1)
            self.assertEqual(list(lock_dirs[0].glob("*.confirmed.json")), [])

    def test_pinned_archive_over_cli_script_limit_fails_before_ownership_or_dispatch(self):
        with self.runtime() as client:
            source = client.workspace / "local" / "g0" / "source-project.epro2"
            source.parent.mkdir(parents=True)
            data = b"x" * 800_000
            source.write_bytes(data)
            destination = source.parent / "native-project"
            with patch.object(client, "action_source", return_value=(b"fixed template", "a" * 64)), \
                    patch.object(client, "_execute") as execute:
                self.assert_code("pinned_archive_exceeds_cli_code_limit", lambda: client.import_pinned_archive(
                    SYNTHETIC_SESSION, source, hashlib.sha256(data).hexdigest(), destination, allow_write=True))
            execute.assert_not_called()
            self.assertFalse(destination.exists())
            self.assertFalse((client.workspace / "local/g0-runtime/operation-locks").exists())

    def test_pinned_import_accepts_only_two_sources_and_registers_fixed_target(self):
        for source_name in ("source-project.epro2", "exported-cloud-g0.epro2"):
            with self.subTest(source_name=source_name), self.runtime() as client:
                source = client.workspace / "local/g0" / source_name
                source.parent.mkdir(parents=True)
                data = b"synthetic small archive"
                source.write_bytes(data)
                destination = source.parent / "native-project"
                ownership = client.persist("import-ownership.json", {
                    "schema_version": "pcb-agent-session-ownership/1", "session_id": SYNTHETIC_SESSION,
                    "origin": "cli", "headless": True})
                client.owned_sessions.add(SYNTHETIC_SESSION)
                client.ownership_receipts[SYNTHETIC_SESSION] = ownership
                def execute(command, operation, **_kwargs):
                    if operation == "inspect_environment":
                        return {"ok": True, "value": self.local_blank_environment()}
                    self.assertEqual(operation, "import_pinned_archive")
                    staged = Path(command[command.index("--code-file") + 1]).read_bytes()
                    self.assertTrue(staged.startswith(b"const __PINNED_ARCHIVE_B64__="))
                    self.assertTrue(staged.endswith(b"fixed import template"))
                    destination.mkdir()
                    (destination / "project.eprj3").write_bytes(b"native project")
                    return {"ok": True, "value": {"ok": True, "project_uuid": PROJECT}}
                with patch.object(client, "sessions", return_value=[{
                        "sessionId": SYNTHETIC_SESSION, "origin": "cli", "headless": True}]), \
                        patch.object(client, "action_source", return_value=(b"fixed import template", "a" * 64)), \
                        patch.object(client, "_execute", side_effect=execute):
                    value = client.import_pinned_archive(SYNTHETIC_SESSION, source, hashlib.sha256(data).hexdigest(),
                                                         destination, allow_write=True)
                self.assertTrue(value["ok"])
                self.assertEqual(client.native_copies[PROJECT]["native_root"], str(destination))
                self.assertEqual(len(list((client.workspace / "local/g0-runtime/operation-locks").rglob("*.confirmed.json"))), 1)

    def test_pinned_import_requires_strict_local_mode_before_dispatch_or_fence(self):
        for change in ({"is_client": 1}, {"is_jlceda_pro": None}, {"online": None}, {"online": True},
                       {"half_offline": True, "offline": True}, {"half_offline": False, "offline": False},
                       {"half_offline": None}, {"offline": None}):
            with self.subTest(change=change), self.runtime() as client:
                source, destination, digest = self.owned_blank_archive(client, b"synthetic pinned archive")
                environment = self.local_blank_environment()
                for key, value in change.items():
                    (environment if key.startswith("is_") else environment["runtime_mode"])[key] = value
                operations = []
                def execute(_command, operation, **_kwargs):
                    operations.append(operation)
                    return {"ok": True, "value": environment}
                with patch.object(client, "sessions", return_value=[{
                        "sessionId": SYNTHETIC_SESSION, "origin": "cli", "headless": True}]), \
                        patch.object(client, "action_source", return_value=(
                            (ACTIONS / "import_archive_bytes.js").read_bytes(),
                            hashlib.sha256((ACTIONS / "import_archive_bytes.js").read_bytes()).hexdigest())), \
                        patch.object(client, "_execute", side_effect=execute):
                    self.assert_code("archive_import_local_mode_not_confirmed", lambda: client.import_pinned_archive(
                        SYNTHETIC_SESSION, source, digest, destination, allow_write=True))
                self.assertEqual(operations, ["inspect_environment"])
                self.assertFalse(destination.exists())
                self.assertFalse(list(client.directory.glob("*.pinned-import.js")))
                self.assertFalse((client.workspace / "local/g0-runtime/operation-locks").exists())

    def test_pinned_import_unknown_native_outcome_remains_fenced_without_replay(self):
        for mode in ("timeout", "mode_changed"):
            with self.subTest(mode=mode), self.runtime() as client:
                source, destination, digest = self.owned_blank_archive(client, b"synthetic pinned archive")
                operations = []
                def execute(_command, operation, **_kwargs):
                    operations.append(operation)
                    if operation == "inspect_environment":
                        return {"ok": True, "value": self.local_blank_environment()}
                    if mode == "timeout":
                        raise CliError("runtime_timeout_outcome_unknown")
                    return {"ok": True, "value": {"ok": False, "status": "outcome_unknown",
                            "project_may_exist": True, "import_dispatched": True, "retry_allowed": False}}
                with patch.object(client, "sessions", return_value=[{
                        "sessionId": SYNTHETIC_SESSION, "origin": "cli", "headless": True}]), \
                        patch.object(client, "action_source", return_value=(
                            (ACTIONS / "import_archive_bytes.js").read_bytes(),
                            hashlib.sha256((ACTIONS / "import_archive_bytes.js").read_bytes()).hexdigest())), \
                        patch.object(client, "_execute", side_effect=execute):
                    self.assert_code("runtime_timeout_outcome_unknown" if mode == "timeout" else
                                     "runtime_business_result_not_confirmed", lambda: client.import_pinned_archive(
                                         SYNTHETIC_SESSION, source, digest, destination, allow_write=True))
                    self.assert_code("native_write_previous_outcome_unconfirmed", lambda: client.import_pinned_archive(
                        SYNTHETIC_SESSION, source, digest, destination, allow_write=True))
                self.assertEqual(operations.count("import_pinned_archive"), 1)
                self.assertFalse(client.native_copies)
                locks = client.workspace / "local/g0-runtime/operation-locks"
                self.assertEqual(len(list(locks.rglob("*.attempt.json"))), 1)
                self.assertFalse(list(locks.rglob("*.confirmed.json")))

    def test_chunked_import_stages_bounded_data_then_commits_and_registers_once(self):
        data = bytes(range(256)) * 1025
        for source_name in ("source-project.epro2", "exported-cloud-g0.epro2"):
            with self.subTest(source_name=source_name), self.runtime() as client:
                source, destination, digest = self.owned_blank_archive(client, data, source_name=source_name)
                calls = []
                with patch.object(client, "sessions", return_value=[{
                        "sessionId": SYNTHETIC_SESSION, "origin": "cli", "headless": True}]), \
                        patch.object(client, "_execute", side_effect=self.synthetic_archive_dispatch(
                            client, data, destination, calls)):
                    result = client.import_chunked_archive(SYNTHETIC_SESSION, source, digest, destination, allow_write=True)
                self.assertTrue(result["ok"])
                self.assertEqual(calls.count("stage_archive_upload"), 3)
                self.assertEqual(calls.count("import_staged_archive"), 1)
                self.assertEqual(calls.count("inspect_environment"), 2)
                self.assertEqual(len(self.artifacts(client, ".upload-start.json")), 1)
                self.assertEqual(len(list(client.directory.glob("*.chunk-*.json"))), 3)
                self.assertEqual(len(self.artifacts(client, ".upload-completed.json")), 1)
                self.assertEqual(client.native_copies[PROJECT]["source_archive_sha256"], digest)
                confirmed = list((client.workspace / "local/g0-runtime/operation-locks").rglob("*.confirmed.json"))
                self.assertEqual(len(confirmed), 1)

    def test_chunked_import_private_actions_cannot_bypass_dedicated_entry(self):
        with self.runtime() as client, patch.object(client, "_execute") as execute:
            for name in ("stage_archive_upload", "import_staged_archive"):
                self.assert_code("chunked_archive_requires_dedicated_entry", lambda: client.invoke(
                    name, SYNTHETIC_SESSION, {}))
            execute.assert_not_called()

    def test_chunked_import_rejects_optin_targets_hash_and_size_before_dispatch(self):
        with self.runtime() as client:
            source, destination, digest = self.owned_blank_archive(client, b"small archive")
            with patch.object(client, "_execute") as execute:
                for optin in (False, 1, "true", None):
                    self.assert_code("chunked_import_explicit_write_required", lambda: client.import_chunked_archive(
                        SYNTHETIC_SESSION, source, digest, destination, allow_write=optin))
                self.assert_code("chunked_import_target_not_fresh", lambda: client.import_chunked_archive(
                    SYNTHETIC_SESSION, source.parent / "other.epro2", digest, destination, allow_write=True))
                self.assert_code("chunked_import_target_not_fresh", lambda: client.import_chunked_archive(
                    SYNTHETIC_SESSION, source, digest, destination.parent / "other-copy", allow_write=True))
                self.assert_code("chunked_import_archive_hash_mismatch", lambda: client.import_chunked_archive(
                    SYNTHETIC_SESSION, source, "0" * 64, destination, allow_write=True))
                source.write_bytes(b"")
                self.assert_code("chunked_import_archive_hash_mismatch", lambda: client.import_chunked_archive(
                    SYNTHETIC_SESSION, source, hashlib.sha256(b"").hexdigest(), destination, allow_write=True))
                source.write_bytes(b"12345")
                with patch(RUNTIME + ".MAX_ARCHIVE_BYTES", 4):
                    self.assert_code("chunked_import_archive_hash_mismatch", lambda: client.import_chunked_archive(
                        SYNTHETIC_SESSION, source, hashlib.sha256(b"12345").hexdigest(), destination, allow_write=True))
                execute.assert_not_called()
            self.assertFalse((client.workspace / "local/g0-runtime/operation-locks").exists())

    def test_chunked_import_refuses_unowned_nonblank_online_or_unknown_modes(self):
        for mode in ("unowned", "nonblank", "online", "unknown", "numeric_boolean", "both_local_modes"):
            with self.subTest(mode=mode), self.runtime() as client:
                source, destination, digest = self.owned_blank_archive(client, b"small archive")
                environment = self.local_blank_environment()
                if mode == "unowned":
                    client.owned_sessions.clear()
                elif mode == "nonblank":
                    environment["current_document"] = {"uuid": PCB}
                elif mode == "online":
                    environment["runtime_mode"]["online"] = True
                elif mode == "unknown":
                    environment.pop("runtime_mode")
                elif mode == "numeric_boolean":
                    environment["runtime_mode"]["half_offline"] = 1
                else:
                    environment["runtime_mode"]["offline"] = True
                expected = ("native_operation_requires_owned_session" if mode == "unowned" else
                            "archive_import_session_not_blank" if mode == "nonblank" else
                            "archive_import_local_mode_not_confirmed")
                with patch.object(client, "sessions", return_value=[{
                        "sessionId": SYNTHETIC_SESSION, "origin": "cli", "headless": True}]), \
                        patch.object(client, "_execute", return_value={"ok": True, "value": environment}) as execute:
                    self.assert_code(expected, lambda: client.import_chunked_archive(
                        SYNTHETIC_SESSION, source, digest, destination, allow_write=True))
                self.assertFalse(any(call.args[1] in {"stage_archive_upload", "import_staged_archive"}
                                     for call in execute.call_args_list))
                self.assertFalse((client.workspace / "local/g0-runtime/operation-locks").exists())

    def test_chunked_import_bad_ack_or_unknown_chunk_never_commits_or_replays(self):
        for mutation, code in (({"bytes_received": True}, "chunked_archive_acknowledgement_mismatch"),
                               ({"source_sha256": "0" * 64}, "chunked_archive_acknowledgement_mismatch"),
                               ({"transfer_id": "0" * 32}, "chunked_archive_acknowledgement_mismatch"),
                               ({"chunk_sha256": "0" * 64}, "chunked_archive_acknowledgement_mismatch"),
                               ({"status": "staging"}, "chunked_archive_acknowledgement_mismatch"),
                               ({"ok": False}, "runtime_business_result_not_confirmed"),
                               (None, "runtime_timeout_outcome_unknown")):
            with self.subTest(mutation=mutation), self.runtime() as client:
                data = b"small archive"
                source, destination, digest = self.owned_blank_archive(client, data)
                calls = []
                dispatch = self.synthetic_archive_dispatch(client, data, destination, calls,
                    stage_change=mutation, stage_error=code if mutation is None else None)
                with patch.object(client, "sessions", return_value=[{
                        "sessionId": SYNTHETIC_SESSION, "origin": "cli", "headless": True}]), \
                        patch.object(client, "_execute", side_effect=dispatch):
                    self.assert_code(code, lambda: client.import_chunked_archive(
                        SYNTHETIC_SESSION, source, digest, destination, allow_write=True))
                    self.assert_code("native_write_previous_outcome_unconfirmed", lambda: client.import_chunked_archive(
                        SYNTHETIC_SESSION, source, digest, destination, allow_write=True))
                self.assertEqual(calls.count("stage_archive_upload"), 1)
                self.assertNotIn("import_staged_archive", calls)
                self.assertEqual(list((client.workspace / "local/g0-runtime/operation-locks").rglob("*.confirmed.json")), [])

    def test_chunked_import_unknown_or_failed_commit_keeps_resource_fenced(self):
        for mode in ("timeout", "business_false", "wrong_hash", "wrong_transfer", "cloud_upload", "register_failure"):
            with self.subTest(mode=mode), self.runtime() as client:
                data = b"small archive"
                source, destination, digest = self.owned_blank_archive(client, data)
                calls = []
                change = {"business_false": {"ok": False}, "wrong_hash": {"source_sha256": "0" * 64},
                          "wrong_transfer": {"transfer_id": "0" * 32}, "cloud_upload": {"cloud_upload": True}}.get(mode)
                dispatch = self.synthetic_archive_dispatch(client, data, destination, calls, commit_change=change,
                    commit_error="runtime_timeout_outcome_unknown" if mode == "timeout" else None)
                expected = ("runtime_timeout_outcome_unknown" if mode == "timeout" else
                            "runtime_business_result_not_confirmed" if mode == "business_false" else
                            "synthetic_registration_failure" if mode == "register_failure" else
                            "chunked_archive_commit_identity_mismatch")
                with patch.object(client, "sessions", return_value=[{
                        "sessionId": SYNTHETIC_SESSION, "origin": "cli", "headless": True}]), \
                        patch.object(client, "_execute", side_effect=dispatch):
                    if mode == "register_failure":
                        with patch.object(client, "_register_import", side_effect=CliError("synthetic_registration_failure")):
                            self.assert_code(expected, lambda: client.import_chunked_archive(
                                SYNTHETIC_SESSION, source, digest, destination, allow_write=True))
                    else:
                        self.assert_code(expected, lambda: client.import_chunked_archive(
                            SYNTHETIC_SESSION, source, digest, destination, allow_write=True))
                self.assertEqual(calls.count("import_staged_archive"), 1)
                self.assertEqual(list((client.workspace / "local/g0-runtime/operation-locks").rglob("*.confirmed.json")), [])

    def test_chunked_import_stops_after_later_chunk_timeout_and_refuses_new_transfer(self):
        with self.runtime() as client:
            data = b"x" * (UPLOAD_CHUNK_BYTES * 2 + 1)
            source, destination, digest = self.owned_blank_archive(client, data)
            calls = []
            synthetic = self.synthetic_archive_dispatch(client, data, destination, calls)
            def dispatch(command, operation, **kwargs):
                if operation == "stage_archive_upload" and calls.count(operation) == 1:
                    calls.append(operation)
                    raise CliError("runtime_timeout_outcome_unknown")
                return synthetic(command, operation, **kwargs)
            with patch.object(client, "sessions", return_value=[{
                    "sessionId": SYNTHETIC_SESSION, "origin": "cli", "headless": True}]), \
                    patch.object(client, "_execute", side_effect=dispatch):
                self.assert_code("runtime_timeout_outcome_unknown", lambda: client.import_chunked_archive(
                    SYNTHETIC_SESSION, source, digest, destination, allow_write=True))
                self.assert_code("native_write_previous_outcome_unconfirmed", lambda: client.import_chunked_archive(
                    SYNTHETIC_SESSION, source, digest, destination, allow_write=True))
            self.assertEqual(calls.count("stage_archive_upload"), 2)
            self.assertNotIn("import_staged_archive", calls)
            self.assertEqual(len(list(client.directory.glob("*.chunk-*.json"))), 1)

    def test_chunked_import_rechecks_local_mode_and_fresh_destination_before_commit(self):
        for drift in ("mode", "destination"):
            with self.subTest(drift=drift), self.runtime() as client:
                data = b"small archive"
                source, destination, digest = self.owned_blank_archive(client, data)
                calls = []
                synthetic = self.synthetic_archive_dispatch(client, data, destination, calls)
                def dispatch(command, operation, **kwargs):
                    if operation == "inspect_environment" and calls.count(operation) == 1:
                        calls.append(operation)
                        environment = self.local_blank_environment()
                        if drift == "mode":
                            environment["runtime_mode"]["online"] = True
                        else:
                            destination.mkdir()
                        return {"ok": True, "value": environment}
                    return synthetic(command, operation, **kwargs)
                expected = ("archive_import_local_mode_not_confirmed" if drift == "mode" else
                            "chunked_import_target_changed_during_upload")
                with patch.object(client, "sessions", return_value=[{
                        "sessionId": SYNTHETIC_SESSION, "origin": "cli", "headless": True}]), \
                        patch.object(client, "_execute", side_effect=dispatch):
                    self.assert_code(expected, lambda: client.import_chunked_archive(
                        SYNTHETIC_SESSION, source, digest, destination, allow_write=True))
                self.assertNotIn("import_staged_archive", calls)
                self.assertEqual(list((client.workspace / "local/g0-runtime/operation-locks").rglob("*.confirmed.json")), [])

    def test_export_is_design_readonly_and_restricts_output_and_dialog_parameters(self):
        with self.runtime() as client:
            output = client.workspace / "local/g0/exported-cloud-g0.epro2"
            output.parent.mkdir(parents=True)
            args = {"expected_project_uuid": PROJECT, "output_path": str(output), "use_save_dialog": False}
            with patch.object(client, "action_source", return_value=(b"fixed export", "a" * 64)), \
                    patch.object(client, "_execute", return_value={"ok": True, "value": {"ok": True}}) as execute:
                self.assertTrue(client.invoke("export_project_archive", SYNTHETIC_SESSION, args)["ok"])
            execute.assert_called_once()
            self.assertEqual(client.owned_sessions, set())
            self.assertFalse((client.workspace / "local/g0-runtime/operation-locks").exists())
            with patch.object(client, "_execute") as execute:
                for flag in (1, None, "false"):
                    with self.subTest(flag=flag):
                        self.assert_code("invalid_runtime_export_dialog_flag", lambda: client.invoke(
                            "export_project_archive", SYNTHETIC_SESSION, {**args, "use_save_dialog": flag}))
                self.assert_code("runtime_export_output_path_not_allowlisted", lambda: client.invoke(
                    "export_project_archive", SYNTHETIC_SESSION, {**args, "output_path": str(output.parent / "other.epro2")}))
                self.assert_code("invalid_runtime_export_output_path", lambda: client.invoke(
                    "export_project_archive", SYNTHETIC_SESSION, {**args, "output_path": None}))
                output.write_bytes(b"existing archive")
                self.assert_code("runtime_export_output_already_exists", lambda: client.invoke(
                    "export_project_archive", SYNTHETIC_SESSION, args))
                execute.assert_not_called()

    def test_archive_download_validates_transfer_offset_hash_before_dispatch(self):
        with self.runtime() as client:
            args = {"expected_project_uuid": PROJECT, "transfer_id": "d" * 32,
                    "offset": 0, "expected_archive_sha256": None}
            with patch.object(client, "action_source", return_value=(b"fixed download", "a" * 64)), \
                    patch.object(client, "_execute", return_value={"ok": True, "value": {"ok": True}}) as execute:
                self.assertTrue(client.invoke("download_project_archive", SYNTHETIC_SESSION, args)["ok"])
                self.assertTrue(client.invoke("download_project_archive", SYNTHETIC_SESSION, {
                    **args, "offset": 32 * 1024 * 1024, "expected_archive_sha256": "a" * 64})["ok"])
            self.assertEqual(execute.call_count, 2)
            self.assertEqual(client.owned_sessions, set())
            self.assertFalse((client.workspace / "local/g0-runtime/operation-locks").exists())
            with patch.object(client, "_execute") as execute:
                for transfer in (None, "A" * 32, "a" * 31, "a" * 33, "a" * 31 + "/"):
                    with self.subTest(transfer=transfer):
                        self.assert_code("invalid_runtime_archive_transfer_id", lambda: client.invoke(
                            "download_project_archive", SYNTHETIC_SESSION, {**args, "transfer_id": transfer}))
                for offset in (True, None, "0", 0.0, -1, 32 * 1024 * 1024 + 1):
                    with self.subTest(offset=offset):
                        self.assert_code("invalid_runtime_archive_offset", lambda: client.invoke(
                            "download_project_archive", SYNTHETIC_SESSION, {**args, "offset": offset}))
                self.assert_code("runtime_archive_hash_required_after_prepare", lambda: client.invoke(
                    "download_project_archive", SYNTHETIC_SESSION, {**args, "offset": 1}))
                for digest in (True, 0, "A" * 64, "b" * 63, "b" * 65):
                    with self.subTest(digest=digest):
                        self.assert_code("invalid_runtime_target_hash", lambda: client.invoke(
                            "download_project_archive", SYNTHETIC_SESSION, {**args, "expected_archive_sha256": digest}))
                execute.assert_not_called()

    def test_open_native_copy_requires_closed_original_and_opens_exact_fresh_headless_path(self):
        old = "old-session-0000001"
        fresh = "fresh-session-00001"
        with self.runtime() as client:
            root, index, registration = self.registered_copy(client, session=old)
            before = [{"sessionId": old, "origin": "cli", "headless": True, "status": "closed"}]
            after = before + [{"sessionId": fresh, "origin": "cli", "headless": True,
                               "path": str(index)}]
            def execute(command, operation, **kwargs):
                if operation == "open_registered_native_copy":
                    self.assertEqual(command, ["open", "--path", str(index), "--headless"])
                    self.assertEqual(kwargs["evidence"]["registration_receipt"], registration["registration_receipt"])
                    return {"ok": True, "value": {"sessionId": fresh}}
                if operation == "inspect_project":
                    return {"ok": True, "value": {"ok": True, "project": {"uuid": PROJECT}}}
                if operation == "wait_project_ready":
                    return {"ok": True, "value": self.successful_project_ready()}
                self.fail("unexpected runtime dispatch")
            with patch.object(client, "sessions", side_effect=[before, after, after]), \
                    patch.object(client, "action_source", return_value=(b"fixed inspect", "a" * 64)), \
                    patch.object(client, "_execute", side_effect=execute):
                self.assertEqual(client.open_native_copy(registration["registration_receipt"]), fresh)
            self.assertIn(fresh, client.owned_sessions)
            self.assertEqual(client.native_copies[PROJECT]["session_id"], fresh)
            self.assertTrue(client.native_copies[PROJECT]["import_business_result"]["independent_reopen_observed"])
            self.assertEqual(len(self.artifacts(client, ".native-reopen.json")), 1)

    def test_restore_owned_session_authenticates_legacy_or_hash_linked_creation_and_registered_path(self):
        for linked in (False, True):
            with self.subTest(linked=linked), self.runtime() as client:
                restarted, _root, _index, registration, wrapper, row = self.recoverable_copy(
                    client, linked_creation=linked)
                with patch.object(restarted, "sessions", return_value=[row]), \
                        patch.object(restarted, "invoke", return_value={"ok": True, "project": {"uuid": PROJECT}}) as inspect:
                    self.assertEqual(restarted.restore_owned_session(wrapper, registration["registration_receipt"]),
                                     SYNTHETIC_SESSION)
                inspect.assert_called_once_with("inspect_project", SYNTHETIC_SESSION, {"expected_project_uuid": PROJECT})
                self.assertIn(SYNTHETIC_SESSION, restarted.owned_sessions)
                self.assertEqual(restarted.native_copies[PROJECT]["registration_receipt"], registration["registration_receipt"])
                receipt = self.artifacts(restarted, ".session-restored.json")[0]
                self.assertTrue(receipt["exact_native_index_verified"])
                self.assertFalse(receipt["cleanup_only"])
                with patch.object(restarted, "sessions", return_value=[row]), \
                        patch.object(restarted, "invoke", return_value={"ok": True}):
                    restarted._require_registered_copy(SYNTHETIC_SESSION, PROJECT)

    def test_restore_refuses_gui_closed_duplicate_or_inexact_inventory_without_claim(self):
        for mode in ("user", "visible", "numeric_headless", "closed", "missing", "duplicate", "null", "relative",
                     "directory", "different", "legacy_field"):
            with self.subTest(mode=mode), self.runtime() as client:
                restarted, root, _index, registration, wrapper, row = self.recoverable_copy(client)
                rows = [row]
                if mode == "user":
                    row["origin"] = "user"
                elif mode == "visible":
                    row["headless"] = False
                elif mode == "numeric_headless":
                    row["headless"] = 1
                elif mode == "closed":
                    row["closed"] = True
                elif mode == "missing":
                    rows = []
                elif mode == "duplicate":
                    rows.append(dict(row))
                elif mode == "null":
                    row["path"] = None
                elif mode == "relative":
                    row["path"] = "local/g0/native-project/native.eprj3"
                elif mode == "directory":
                    row["path"] = str(root)
                elif mode == "different":
                    row["path"] = str(root / "other.eprj3")
                else:
                    row["projectPath"] = row.pop("path")
                code = ("owned_session_restore_inventory_mismatch" if mode in {
                    "user", "visible", "numeric_headless", "closed", "missing", "duplicate"}
                    else "native_copy_session_path_changed")
                with patch.object(restarted, "sessions", return_value=rows), patch.object(restarted, "invoke") as inspect:
                    self.assert_code(code, lambda: restarted.restore_owned_session(wrapper, registration["registration_receipt"]))
                inspect.assert_not_called()
                self.assertFalse(restarted.owned_sessions)
                self.assertFalse(restarted.native_copies)

    def test_restore_refuses_missing_ambiguous_or_inconsistent_creation_dispatch(self):
        for mode in ("missing", "ambiguous", "wrong_args", "nonzero", "wrong_session", "visible", "failure", "future_claim"):
            with self.subTest(mode=mode), self.runtime() as client:
                restarted, _root, _index, registration, wrapper, row = self.recoverable_copy(client)
                attempt_path = client.directory / ("1" * 32 + ".attempt.json")
                result_path = client.directory / ("1" * 32 + ".result.json")
                result = json.loads(result_path.read_bytes())
                if mode == "missing":
                    result_path.unlink()
                elif mode == "ambiguous":
                    result["dispatch_id"] = "4" * 32
                    client.persist("4" * 32 + ".result.json", result)
                elif mode == "failure":
                    client.persist("1" * 32 + ".failure.json", {"outcome": "unknown"})
                else:
                    if mode == "wrong_args":
                        attempt = json.loads(attempt_path.read_bytes())
                        attempt["arguments"] = ["open", "--path", "unowned.eprj3", "--headless"]
                        attempt_path.write_text(json.dumps(attempt), encoding="utf-8")
                    elif mode == "nonzero":
                        result["process_exit_code"] = 1
                    elif mode == "wrong_session":
                        result["envelope"]["value"]["sessionId"] = "other-session-0001"
                    elif mode == "visible":
                        result["envelope"]["value"]["headless"] = False
                    elif mode == "future_claim":
                        result["finished_at"] = "2026-12-07T00:00:03+00:00"
                    result_path.write_text(json.dumps(result), encoding="utf-8")
                expected = ("owned_session_creation_not_unique" if mode in {"missing", "ambiguous", "wrong_session"}
                            else "owned_session_creation_invalid")
                with patch.object(restarted, "sessions", return_value=[row]), patch.object(restarted, "invoke") as inspect:
                    self.assert_code(expected, lambda: restarted.restore_owned_session(wrapper, registration["registration_receipt"]))
                inspect.assert_not_called()
                self.assertFalse(restarted.owned_sessions)

    def test_restore_refuses_changed_receipts_manifest_or_project_without_retaining_claim(self):
        for mode in ("ownership", "manifest", "project", "business_false", "path_drift", "manifest_during_inspection"):
            with self.subTest(mode=mode), self.runtime() as client:
                restarted, root, _index, registration, wrapper, row = self.recoverable_copy(client, linked_creation=True)
                if mode == "ownership":
                    (client.directory / "recoverable.ownership.json").write_bytes(b"{}")
                elif mode == "manifest":
                    (root / "unexpected.bin").write_bytes(b"new")
                def inspect(*_args, **_kwargs):
                    if mode == "manifest_during_inspection":
                        (root / "unexpected.bin").write_bytes(b"new")
                    if mode == "path_drift":
                        row["path"] = None
                    return {"ok": mode != "business_false", "project": {"uuid": "d" * 32 if mode == "project" else PROJECT}}
                expected = ("runtime_reference_changed" if mode == "ownership" else
                            "registered_native_copy_changed" if mode in {"manifest", "manifest_during_inspection"} else
                            "native_copy_session_path_changed" if mode == "path_drift" else "owned_session_restore_project_mismatch")
                with patch.object(restarted, "sessions", return_value=[row]), patch.object(restarted, "invoke", side_effect=inspect):
                    self.assert_code(expected, lambda: restarted.restore_owned_session(wrapper, registration["registration_receipt"]))
                self.assertFalse(restarted.owned_sessions)
                self.assertFalse(restarted.ownership_receipts)
                self.assertFalse(restarted.native_copies)
                self.assertFalse(self.artifacts(restarted, ".session-restored.json"))

    def test_restore_creation_fallback_does_not_search_other_evidence_directories(self):
        with self.runtime() as client:
            restarted, _root, _index, registration, wrapper, row = self.recoverable_copy(client)
            elsewhere = client.workspace / "local" / "unrelated"
            elsewhere.mkdir()
            for suffix in ("attempt", "result"):
                source = client.directory / ("1" * 32 + "." + suffix + ".json")
                source.rename(elsewhere / source.name)
            with patch.object(restarted, "sessions", return_value=[row]), patch.object(restarted, "invoke"):
                self.assert_code("owned_session_creation_not_unique", lambda: restarted.restore_owned_session(
                    wrapper, registration["registration_receipt"]))
            self.assertFalse(restarted.owned_sessions)

    def test_cleanup_restore_requires_explicit_null_path_and_cannot_gain_native_write_capability(self):
        with self.runtime() as client:
            restarted, root, _index, registration, wrapper, row = self.recoverable_copy(client, imported=True)
            row["path"] = None
            with patch.object(restarted, "sessions", return_value=[row]), \
                    patch.object(restarted, "invoke", return_value={"ok": True, "project": {"uuid": PROJECT}}):
                self.assertEqual(restarted.restore_owned_session(wrapper, registration["registration_receipt"], cleanup_only=True),
                                 SYNTHETIC_SESSION)
            self.assertIn(SYNTHETIC_SESSION, restarted.cleanup_only_sessions)
            self.assertFalse(restarted.native_copies)
            receipt = self.artifacts(restarted, ".session-restored.json")[0]
            self.assertTrue(receipt["inventory_path_is_null"])
            self.assertFalse(receipt["exact_native_index_verified"])
            with patch.object(restarted, "_execute") as execute:
                self.assert_code("owned_session_cleanup_only", lambda: restarted._require_registered_copy(SYNTHETIC_SESSION, PROJECT))
                self.assert_code("owned_session_cleanup_only", lambda: restarted.invoke("inspect_project", SYNTHETIC_SESSION,
                                                                                         {"expected_project_uuid": PROJECT}))
                self.assert_code("owned_session_cleanup_only", lambda: restarted._register_import(
                    {"ok": True, "project_uuid": PROJECT}, SYNTHETIC_SESSION, "c" * 64, root))
                execute.assert_not_called()
            with patch.object(restarted, "sessions", side_effect=[[row], []]), \
                    patch.object(restarted, "_execute", return_value={"ok": True, "value": True}):
                restarted.close_owned(SYNTHETIC_SESSION)
            self.assertFalse(restarted.cleanup_only_sessions)
            self.assertFalse(restarted.owned_sessions)

    def test_cleanup_restore_rejects_missing_or_any_non_null_path(self):
        for path in ("missing", "", "relative.eprj3", "absolute", False, 0):
            with self.subTest(path=path), self.runtime() as client:
                restarted, _root, index, registration, wrapper, row = self.recoverable_copy(client, imported=True)
                if path == "missing":
                    row.pop("path")
                else:
                    row["path"] = str(index) if path == "absolute" else path
                with patch.object(restarted, "sessions", return_value=[row]), patch.object(restarted, "invoke") as inspect:
                    self.assert_code("owned_session_cleanup_path_not_unbound", lambda: restarted.restore_owned_session(
                        wrapper, registration["registration_receipt"], cleanup_only=True))
                inspect.assert_not_called()
                self.assertFalse(restarted.owned_sessions)

    def test_cleanup_restore_rejects_missing_ambiguous_or_changed_import_evidence(self):
        for mode in ("missing", "ambiguous", "pending", "wrong_source", "wrong_root", "wrong_project", "business_false", "modified_script"):
            with self.subTest(mode=mode), self.runtime() as client:
                restarted, _root, _index, registration, wrapper, row = self.recoverable_copy(client, imported=True)
                row["path"] = None
                result_path = client.directory / ("3" * 32 + ".result.json")
                result = json.loads(result_path.read_bytes())
                if mode == "missing":
                    result_path.unlink()
                elif mode == "ambiguous":
                    result["dispatch_id"] = "5" * 32
                    client.persist("5" * 32 + ".result.json", result)
                elif mode == "pending":
                    attempt = json.loads((client.directory / ("3" * 32 + ".attempt.json")).read_bytes())
                    attempt["dispatch_id"] = "5" * 32
                    client.persist("5" * 32 + ".attempt.json", attempt)
                elif mode == "modified_script":
                    (client.directory / "recovery.import-staged.js").write_bytes(b"unreviewed")
                else:
                    field, replacement = {"wrong_source": ("source_sha256", "d" * 64),
                                          "wrong_root": ("project_directory", str(client.workspace)),
                                          "wrong_project": ("project_uuid", "e" * 32),
                                          "business_false": ("ok", False)}[mode]
                    result["envelope"]["value"][field] = replacement
                    result_path.write_text(json.dumps(result), encoding="utf-8")
                code = ("owned_session_import_not_unique" if mode in {"missing", "ambiguous", "pending"}
                        else "owned_session_import_invalid")
                with patch.object(restarted, "sessions", return_value=[row]), patch.object(restarted, "invoke") as inspect:
                    self.assert_code(code, lambda: restarted.restore_owned_session(
                        wrapper, registration["registration_receipt"], cleanup_only=True))
                inspect.assert_not_called()
                self.assertFalse(restarted.owned_sessions)

    def test_cleanup_restore_verifies_historical_upload_hash_chain_after_action_update(self):
        with self.runtime() as client:
            restarted, _root, _index, registration, wrapper, row = self.recoverable_copy(client, imported=True)
            row["path"] = None
            with patch.object(restarted, "action_source", side_effect=AssertionError("historical source must not execute")), \
                    patch.object(restarted, "sessions", return_value=[row]), \
                    patch.object(restarted, "invoke", return_value={"ok": True, "project": {"uuid": PROJECT}}):
                restarted.restore_owned_session(wrapper, registration["registration_receipt"], cleanup_only=True)
            self.assertIn(SYNTHETIC_SESSION, restarted.cleanup_only_sessions)

    def test_cleanup_restore_refuses_changed_upload_chain_reference(self):
        for changed in ("recovery.upload-start.json", "recovery.upload-ready.json"):
            with self.subTest(changed=changed), self.runtime() as client:
                restarted, _root, _index, registration, wrapper, row = self.recoverable_copy(client, imported=True)
                row["path"] = None
                (client.directory / changed).write_bytes(b"{}")
                with patch.object(restarted, "sessions", return_value=[row]), patch.object(restarted, "invoke") as inspect:
                    self.assert_code("runtime_reference_changed", lambda: restarted.restore_owned_session(
                        wrapper, registration["registration_receipt"], cleanup_only=True))
                inspect.assert_not_called()
                self.assertFalse(restarted.owned_sessions)

    def test_native_save_succeeds_only_with_unchanged_full_manifest_and_new_registration(self):
        with self.runtime() as client:
            root, index, original = self.registered_copy(client)
            old_ref = original["registration_receipt"]
            row = {"sessionId": SYNTHETIC_SESSION, "origin": "cli", "headless": True, "path": str(index)}
            value = self.successful_native_save()
            operations = []
            def execute(command, operation, **kwargs):
                operations.append(operation)
                if operation == "inspect_project":
                    return {"ok": True, "value": {"ok": True, "project": {"uuid": PROJECT}}}
                self.assertEqual(operation, "save_native_project")
                self.assertEqual(json.loads(command[command.index("--args") + 1]), self.target())
                self.assertEqual(Path(command[command.index("--code-file") + 1]).read_bytes(),
                                 (ACTIONS / "save_native_project.js").read_bytes())
                self.assertTrue(kwargs["evidence"]["native_save_requested"])
                self.assertTrue(kwargs["evidence"]["before_save_receipt"])
                self.assertEqual(len(list((client.workspace / "local/g0-runtime/operation-locks").rglob("*.attempt.json"))), 1)
                return {"ok": True, "value": value}
            with patch.object(client, "sessions", return_value=[row]), patch.object(client, "_execute", side_effect=execute):
                self.assertEqual(client.invoke("save_native_project", SYNTHETIC_SESSION, self.target(), allow_save=True), value)
            new = client.native_copies[PROJECT]
            self.assertNotEqual(new["registration_receipt"], old_ref)
            self.assertEqual(new["files"], original["files"])
            self.assertEqual(client._native_manifest(root), original["files"])
            self.assertEqual(operations, ["inspect_project", "save_native_project", "inspect_project"])
            before = self.artifacts(client, ".native-save-before.json")[0]
            after = self.artifacts(client, ".native-save-after.json")[0]
            self.assertEqual(before["files"], after["files"])
            self.assertTrue(after["manifest_unchanged"])
            confirmation = json.loads(next((client.workspace / "local/g0-runtime/operation-locks").rglob("*.confirmed.json")).read_bytes())
            self.assertEqual(confirmation["registration_receipt"], new["registration_receipt"])
            self.assertEqual(new["import_business_result"]["last_confirmed_write"], "save_native_project")

    def test_native_save_rejects_document_mismatch_before_any_dispatch(self):
        with self.runtime() as client, patch.object(client, "_execute") as execute:
            self.assert_code("native_save_document_identity_mismatch", lambda: client.invoke(
                "save_native_project", SYNTHETIC_SESSION, {**self.target(), "expected_document_uuid": "c" * 16}, allow_save=True))
            execute.assert_not_called()

    def test_native_save_rejects_incomplete_business_confirmation_without_confirming_fence(self):
        for changed in ({"status": "observed"}, {"project_uuid": "c" * 32}, {"pcb_uuid": "d" * 16},
                        {"native_save_dispatched": False}, {"native_save_returned": 1}, {"source_unchanged": False},
                        {"geometry_mutation_requested": True}, {"design_geometry_mutated": None},
                        {"source_check": {}}, {"source_check": {"design_source_match": 1}}):
            with self.subTest(changed=changed), self.runtime() as client:
                _root, index, original = self.registered_copy(client)
                row = {"sessionId": SYNTHETIC_SESSION, "origin": "cli", "headless": True, "path": str(index)}
                def execute(_command, operation, **_kwargs):
                    if operation == "inspect_project":
                        return {"ok": True, "value": {"ok": True}}
                    return {"ok": True, "value": {**self.successful_native_save(), **changed}}
                with patch.object(client, "sessions", return_value=[row]), patch.object(client, "_execute", side_effect=execute):
                    self.assert_code("native_save_result_not_confirmed_outcome_unknown", lambda: client.invoke(
                        "save_native_project", SYNTHETIC_SESSION, self.target(), allow_save=True))
                self.assertEqual(client.native_copies[PROJECT], original)
                self.assertFalse(list((client.workspace / "local/g0-runtime/operation-locks").rglob("*.confirmed.json")))
                self.assertEqual(len(self.artifacts(client, ".native-save-after.json")), 1)

    def test_native_save_retains_unknown_fence_for_any_manifest_change(self):
        for mode in ("header", "member_added", "member_removed"):
            with self.subTest(mode=mode), self.runtime() as client:
                root, index, original = self.registered_copy(client)
                row = {"sessionId": SYNTHETIC_SESSION, "origin": "cli", "headless": True, "path": str(index)}
                extra = root / "other.epcb2"
                if mode == "member_removed":
                    extra.write_bytes(b"original")
                    client._register_import({"ok": True, "project_uuid": PROJECT}, SYNTHETIC_SESSION, "c" * 64, root)
                    original = client.native_copies[PROJECT]
                calls = []
                def execute(_command, operation, **_kwargs):
                    calls.append(operation)
                    if operation == "inspect_project":
                        return {"ok": True, "value": {"ok": True}}
                    if mode == "header":
                        index.write_bytes(b"even a header-only disk change remains unknown")
                    elif mode == "member_added":
                        extra.write_bytes(b"new")
                    else:
                        extra.unlink()
                    return {"ok": True, "value": self.successful_native_save()}
                with patch.object(client, "sessions", return_value=[row]), patch.object(client, "_execute", side_effect=execute):
                    self.assert_code("native_save_manifest_changed_outcome_unknown", lambda: client.invoke(
                        "save_native_project", SYNTHETIC_SESSION, self.target(), allow_save=True))
                self.assertEqual(client.native_copies[PROJECT], original)
                self.assertFalse(list((client.workspace / "local/g0-runtime/operation-locks").rglob("*.confirmed.json")))
                after = self.artifacts(client, ".native-save-after.json")[0]
                self.assertFalse(after["manifest_unchanged"])
                self.assertEqual(calls, ["inspect_project", "save_native_project"])

    def test_native_save_does_not_retry_timeout_or_confirm_registration_failure(self):
        for mode in ("timeout", "registration"):
            with self.subTest(mode=mode), self.runtime() as client:
                _root, index, original = self.registered_copy(client)
                row = {"sessionId": SYNTHETIC_SESSION, "origin": "cli", "headless": True, "path": str(index)}
                calls = []
                def execute(_command, operation, **_kwargs):
                    calls.append(operation)
                    if operation == "inspect_project":
                        return {"ok": True, "value": {"ok": True}}
                    if mode == "timeout":
                        raise CliError("runtime_timeout_outcome_unknown")
                    return {"ok": True, "value": self.successful_native_save()}
                with patch.object(client, "sessions", return_value=[row]), patch.object(client, "_execute", side_effect=execute), \
                        patch.object(client, "_register_import", side_effect=CliError("synthetic_registration_failure")):
                    self.assert_code("runtime_timeout_outcome_unknown" if mode == "timeout" else "synthetic_registration_failure",
                                     lambda: client.invoke("save_native_project", SYNTHETIC_SESSION, self.target(), allow_save=True))
                    self.assert_code("native_write_previous_outcome_unconfirmed", lambda: client.invoke(
                        "save_native_project", SYNTHETIC_SESSION, self.target(), allow_save=True))
                self.assertEqual(calls.count("save_native_project"), 1)
                self.assertEqual(client.native_copies[PROJECT], original)
                self.assertFalse(list((client.workspace / "local/g0-runtime/operation-locks").rglob("*.confirmed.json")))

    def test_native_save_rejects_manifest_drift_during_final_registration(self):
        with self.runtime() as client:
            root, index, original = self.registered_copy(client)
            row = {"sessionId": SYNTHETIC_SESSION, "origin": "cli", "headless": True, "path": str(index)}
            original_register = client._register_import
            registrations = list(client.directory.glob("*.copy-registration.json"))
            calls = []
            def execute(_command, operation, **_kwargs):
                calls.append(operation)
                return {"ok": True, "value": (self.successful_native_save() if operation == "save_native_project"
                                                else {"ok": True, "project": {"uuid": PROJECT}})}
            def drift_before_register(*args, **kwargs):
                self.assertEqual(kwargs["expected_files"], original["files"])
                (root / "late-member.epcb2").write_bytes(b"changed after the final read-back")
                return original_register(*args, **kwargs)
            with patch.object(client, "sessions", return_value=[row]), patch.object(client, "_execute", side_effect=execute), \
                    patch.object(client, "_register_import", side_effect=drift_before_register):
                self.assert_code("native_save_manifest_changed_outcome_unknown", lambda: client.invoke(
                    "save_native_project", SYNTHETIC_SESSION, self.target(), allow_save=True))
            self.assertEqual(calls, ["inspect_project", "save_native_project", "inspect_project"])
            self.assertEqual(client.native_copies[PROJECT], original)
            self.assertEqual(list(client.directory.glob("*.copy-registration.json")), registrations)
            self.assertFalse(list((client.workspace / "local/g0-runtime/operation-locks").rglob("*.confirmed.json")))

    def test_finish_pending_open_waits_and_registers_same_session_without_opening_another(self):
        with self.runtime() as client:
            restarted, root, _index, original, ownership_path, rows = self.pending_native_open(client)
            ownership_bytes = ownership_path.read_bytes()
            operations = []
            def execute(command, operation, **_kwargs):
                operations.append(operation)
                self.assertEqual(command[command.index("--session") + 1], rows[1]["sessionId"])
                self.assertEqual(json.loads(command[command.index("--args") + 1]), {"expected_project_uuid": PROJECT})
                return {"ok": True, "value": (self.successful_project_ready() if operation == "wait_project_ready"
                                                else {"ok": True, "project": {"uuid": PROJECT}})}
            client._reserve_write(root, action="prior_unknown_write", source_sha256="c" * 64,
                                  project=PROJECT, arguments={"synthetic": True})
            with patch.object(restarted, "sessions", return_value=rows), patch.object(restarted, "_execute", side_effect=execute):
                self.assertEqual(restarted.finish_open_registered_copy(ownership_path, original["registration_receipt"]),
                                 rows[1]["sessionId"])
            self.assertEqual(operations, ["wait_project_ready", "inspect_project"])
            self.assertEqual(ownership_path.read_bytes(), ownership_bytes)
            self.assertEqual(restarted._native_manifest(root), original["files"])
            registered = restarted.native_copies[PROJECT]
            self.assertEqual(registered["session_id"], rows[1]["sessionId"])
            self.assertNotEqual(registered["registration_receipt"], original["registration_receipt"])
            self.assertTrue(registered["import_business_result"]["independent_reopen_observed"])
            receipt = self.artifacts(restarted, ".native-reopen.json")[0]
            self.assertTrue(receipt["recovered_pending_open"])
            self.assertEqual(receipt["new_registration"], registered["registration_receipt"])
            self.assertEqual(receipt["readiness_receipt"], registered["import_business_result"]["native_reopen_readiness"])
            locks = client.workspace / "local/g0-runtime/operation-locks"
            self.assertEqual(len(list(locks.rglob("*.attempt.json"))), 1)
            self.assertFalse(list(locks.rglob("*.confirmed.json")))

    def test_finish_pending_open_rejects_ownership_and_creation_mismatch_before_any_read(self):
        for mode in ("blank_origin", "visible", "old_session", "wrong_index", "wrong_previous", "creation_registration", "creation_path"):
            with self.subTest(mode=mode), self.runtime() as client:
                restarted, _root, index, original, ownership_path, _rows = self.pending_native_open(client)
                ownership = json.loads(ownership_path.read_bytes())
                if mode == "blank_origin":
                    ownership["opened_blank"] = True
                elif mode == "visible":
                    ownership["headless"] = 1
                elif mode == "old_session":
                    ownership["session_id"] = original["session_id"]
                elif mode == "wrong_index":
                    ownership["index"] = str(index.parent)
                elif mode == "wrong_previous":
                    ownership["previous_registration"] = {**original["registration_receipt"], "sha256": "d" * 64}
                else:
                    attempt_path = Path(ownership["creation_receipts"]["attempt"]["path"])
                    result_path = Path(ownership["creation_receipts"]["result"]["path"])
                    attempt, result = json.loads(attempt_path.read_bytes()), json.loads(result_path.read_bytes())
                    if mode == "creation_registration":
                        attempt["registration_receipt"] = {**original["registration_receipt"], "sha256": "d" * 64}
                        result["registration_receipt"] = attempt["registration_receipt"]
                    else:
                        result["envelope"]["value"]["path"] = str(index.parent)
                    for name, path, value in (("attempt", attempt_path, attempt), ("result", result_path, result)):
                        raw = json.dumps(value).encode("utf-8")
                        path.write_bytes(raw)
                        ownership["creation_receipts"][name] = {"path": str(path), "size": len(raw),
                                                               "sha256": hashlib.sha256(raw).hexdigest()}
                ownership_path.write_text(json.dumps(ownership), encoding="utf-8")
                code = ("native_reopen_recovery_ownership_invalid" if mode in {"blank_origin", "visible"} else
                        "native_reopen_recovery_creation_mismatch" if mode == "creation_registration" else
                        "owned_session_creation_invalid" if mode == "creation_path" else
                        "native_reopen_recovery_registration_mismatch")
                with patch.object(restarted, "sessions") as inventory, patch.object(restarted, "invoke") as invoke:
                    self.assert_code(code, lambda: restarted.finish_open_registered_copy(
                        ownership_path, original["registration_receipt"]))
                inventory.assert_not_called()
                invoke.assert_not_called()
                self.assertFalse(restarted.owned_sessions)
                self.assertFalse(restarted.native_copies)

    def test_finish_pending_open_rejects_changed_or_ambiguous_inventory(self):
        for mode in ("missing", "duplicate", "gui", "visible", "null_path", "wrong_path", "closed", "old_live", "other_live"):
            with self.subTest(mode=mode), self.runtime() as client:
                restarted, _root, index, original, ownership_path, rows = self.pending_native_open(client)
                if mode == "missing":
                    rows.pop()
                elif mode == "duplicate":
                    rows.append(dict(rows[1]))
                elif mode == "gui":
                    rows[1]["origin"] = "user"
                elif mode == "visible":
                    rows[1]["headless"] = False
                elif mode == "null_path":
                    rows[1]["path"] = None
                elif mode == "wrong_path":
                    rows[1]["path"] = str(index.parent)
                elif mode == "closed":
                    rows[1]["status"] = "closed"
                elif mode == "old_live":
                    rows[0]["status"] = "ready"
                else:
                    rows.append({"sessionId": "other-session-00001", "origin": "user", "headless": False, "path": str(index)})
                code = ("native_reopen_requires_old_session_closed" if mode == "old_live" else
                        "native_reopen_path_already_live" if mode == "other_live" else
                        "native_reopen_session_path_not_confirmed")
                with patch.object(restarted, "sessions", return_value=rows), patch.object(restarted, "invoke") as invoke:
                    self.assert_code(code, lambda: restarted.finish_open_registered_copy(
                        ownership_path, original["registration_receipt"]))
                invoke.assert_not_called()
                self.assertFalse(restarted.owned_sessions)
                self.assertFalse(restarted.native_copies)

    def test_finish_pending_open_requires_literal_ready_and_matching_project_before_granting_ownership(self):
        for changed in ({"ok": False}, {"status": "unavailable"}, {"read_only": 1}, {"project_uuid": "e" * 32},
                        {"wait_timeout_ms": 30000.0}, {"project_ready_returned": 1}, {"inspect_project": "wrong"}):
            with self.subTest(changed=changed), self.runtime() as client:
                restarted, _root, _index, original, ownership_path, rows = self.pending_native_open(client)
                calls = []
                def invoke(name, _session, _arguments):
                    calls.append(name)
                    return ({**self.successful_project_ready(), **changed} if name == "wait_project_ready" else
                            {"ok": True, "project": {"uuid": "e" * 32}})
                with patch.object(restarted, "sessions", return_value=rows), patch.object(restarted, "invoke", side_effect=invoke):
                    self.assert_code("native_reopen_project_identity_not_confirmed" if "inspect_project" in changed else
                                     "native_reopen_project_ready_not_confirmed", lambda: restarted.finish_open_registered_copy(
                                         ownership_path, original["registration_receipt"]))
                self.assertEqual(calls, ["wait_project_ready", "inspect_project"] if "inspect_project" in changed else ["wait_project_ready"])
                self.assertFalse(restarted.owned_sessions)
                self.assertFalse(restarted.native_copies)
                self.assertFalse(self.artifacts(restarted, ".copy-registration.json"))

    def test_finish_pending_open_rechecks_evidence_manifest_and_inventory_after_readiness(self):
        for mode in ("ownership", "creation", "registration", "manifest", "path"):
            with self.subTest(mode=mode), self.runtime() as client:
                restarted, root, _index, original, ownership_path, rows = self.pending_native_open(client)
                ownership = json.loads(ownership_path.read_bytes())
                def invoke(name, _session, _arguments):
                    if name == "wait_project_ready":
                        return self.successful_project_ready()
                    if mode == "manifest":
                        (root / "late.epcb2").write_bytes(b"modified during inspection")
                    elif mode == "path":
                        rows[1]["path"] = None
                    else:
                        path = (ownership_path if mode == "ownership" else
                                Path(ownership["creation_receipts"]["result"]["path"]) if mode == "creation" else
                                Path(original["registration_receipt"]["path"]))
                        path.write_bytes(b"{}")
                    return {"ok": True, "project": {"uuid": PROJECT}}
                code = ("registered_native_copy_changed" if mode == "manifest" else
                        "native_reopen_session_path_not_confirmed" if mode == "path" else "runtime_reference_changed")
                with patch.object(restarted, "sessions", return_value=rows), patch.object(restarted, "invoke", side_effect=invoke):
                    self.assert_code(code, lambda: restarted.finish_open_registered_copy(
                        ownership_path, original["registration_receipt"]))
                self.assertFalse(restarted.owned_sessions)
                self.assertFalse(restarted.native_copies)

    def test_finish_pending_open_rolls_back_claim_if_final_registration_detects_manifest_drift(self):
        with self.runtime() as client:
            restarted, root, _index, original, ownership_path, rows = self.pending_native_open(client)
            original_register = restarted._register_import
            def register(*args, **kwargs):
                (root / "late.epcb2").write_bytes(b"modified after inspection")
                return original_register(*args, **kwargs)
            def invoke(name, _session, _arguments):
                return (self.successful_project_ready() if name == "wait_project_ready" else
                        {"ok": True, "project": {"uuid": PROJECT}})
            with patch.object(restarted, "sessions", return_value=rows), patch.object(restarted, "invoke", side_effect=invoke), \
                    patch.object(restarted, "_register_import", side_effect=register):
                self.assert_code("native_registration_manifest_changed_outcome_unknown", lambda: restarted.finish_open_registered_copy(
                    ownership_path, original["registration_receipt"]))
            self.assertFalse(restarted.owned_sessions)
            self.assertFalse(restarted.ownership_receipts)
            self.assertFalse(restarted.native_copies)
            self.assertFalse(self.artifacts(restarted, ".copy-registration.json"))

    def test_open_native_copy_refuses_live_original_changed_copy_and_other_native_root(self):
        old = "old-session-0000001"
        with self.runtime() as client:
            _root, index, registration = self.registered_copy(client, session=old)
            live = [{"sessionId": old, "origin": "cli", "headless": True, "path": str(index)}]
            with patch.object(client, "sessions", return_value=live), patch.object(client, "_execute") as execute:
                self.assert_code("native_reopen_requires_old_session_closed", lambda: client.open_native_copy(
                    registration["registration_receipt"]))
                execute.assert_not_called()
            index.write_bytes(b"changed index")
            with patch.object(client, "sessions", return_value=[]):
                self.assert_code("registered_native_copy_changed", lambda: client.open_native_copy(
                    registration["registration_receipt"]))

        with self.runtime() as client:
            alternate = client.workspace / "local" / "g0" / "other-copy"
            alternate.mkdir(parents=True)
            index = alternate / "project.eprj3"
            index.write_bytes(b"synthetic")
            forged = {"schema_version": "pcb-agent-native-copy/1", "project_uuid": PROJECT,
                      "session_id": old, "native_root": str(alternate), "index": str(index),
                      "source_archive_sha256": "c" * 64,
                      "files": client._native_manifest(alternate),
                      "import_business_result": {"ok": True, "project_uuid": PROJECT}}
            reference = client.persist("other-copy-registration.json", forged)
            with patch.object(client, "sessions", return_value=[]), patch.object(client, "_execute") as execute:
                self.assert_code("native_reopen_target_not_isolated_copy", lambda: client.open_native_copy(reference))
                execute.assert_not_called()

    def test_open_native_copy_refuses_reused_fresh_wrong_path_and_closed_new_sessions(self):
        old = "old-session-0000001"
        fresh = "fresh-session-00001"
        for mode in ("reused", "wrong_path", "closed", "same_path_live"):
            with self.subTest(mode=mode), self.runtime() as client:
                _root, index, registration = self.registered_copy(client, session=old)
                before = [{"sessionId": old, "origin": "cli", "headless": True, "status": "closed"}]
                if mode == "reused":
                    before.append({"sessionId": fresh, "status": "closed"})
                if mode == "same_path_live":
                    before.append({"sessionId": fresh, "path": str(index), "origin": "user"})
                row = {"sessionId": fresh, "origin": "cli", "headless": True,
                       "path": str(index.parent / "other.eprj3" if mode == "wrong_path" else index)}
                if mode == "closed":
                    row["status"] = "closed"
                expected = ("fresh_session_identity_not_confirmed" if mode == "reused" else
                            "native_reopen_path_already_live" if mode == "same_path_live" else
                            "native_reopen_session_path_not_confirmed")
                with patch.object(client, "sessions", side_effect=[before, before + [row]]), \
                        patch.object(client, "_execute", return_value={"ok": True, "value": {"sessionId": fresh}}):
                    self.assert_code(expected, lambda: client.open_native_copy(registration["registration_receipt"]))
                self.assertNotIn(fresh, client.owned_sessions)

    def test_open_native_copy_detects_manifest_change_during_reopen(self):
        old, fresh = "old-session-0000001", "fresh-session-00001"
        with self.runtime() as client:
            _root, index, registration = self.registered_copy(client, session=old)
            after = [{"sessionId": fresh, "origin": "cli", "headless": True, "path": str(index)}]
            def opening(_command, _operation, **_kwargs):
                index.write_bytes(b"changed by reopen")
                return {"ok": True, "value": {"sessionId": fresh}}
            with patch.object(client, "sessions", side_effect=[[], after]), \
                    patch.object(client, "_execute", side_effect=opening):
                self.assert_code("native_copy_changed_during_reopen", lambda: client.open_native_copy(
                    registration["registration_receipt"]))
            self.assertNotIn(fresh, client.owned_sessions)

    def test_close_never_dispatches_for_unowned_or_changed_user_session(self):
        with self.runtime() as client, patch.object(client, "_execute") as execute:
            self.assert_code("refuse_close_unowned_session", lambda: client.close_owned(SYNTHETIC_SESSION))
            execute.assert_not_called()
            client.owned_sessions.add(SYNTHETIC_SESSION)
            with patch.object(client, "sessions", return_value=[{"sessionId": SYNTHETIC_SESSION, "origin": "user", "headless": False}]):
                self.assert_code("refuse_close_changed_session", lambda: client.close_owned(SYNTHETIC_SESSION))
            execute.assert_not_called()
            self.assertIn(SYNTHETIC_SESSION, client.owned_sessions)

    def test_close_keeps_ownership_when_business_result_or_liveness_is_unknown(self):
        row = {"sessionId": SYNTHETIC_SESSION, "origin": "cli", "headless": True}
        for value in (False, None):
            with self.subTest(value=value), self.runtime() as client:
                client.owned_sessions.add(SYNTHETIC_SESSION)
                with patch.object(client, "sessions", return_value=[row]), \
                        patch.object(client, "_execute", return_value={"ok": True, "value": value}):
                    self.assert_code("owned_session_close_not_confirmed", lambda: client.close_owned(SYNTHETIC_SESSION))
                self.assertIn(SYNTHETIC_SESSION, client.owned_sessions)
        with self.runtime() as client:
            client.owned_sessions.add(SYNTHETIC_SESSION)
            with patch.object(client, "sessions", side_effect=[[row], [row]]), \
                    patch.object(client, "_execute", return_value={"ok": True, "value": True}):
                self.assert_code("owned_session_still_live_after_close", lambda: client.close_owned(SYNTHETIC_SESSION))
            self.assertIn(SYNTHETIC_SESSION, client.owned_sessions)

    def test_close_releases_ownership_only_after_independent_closed_inventory(self):
        row = {"sessionId": SYNTHETIC_SESSION, "origin": "cli", "headless": True}
        for after in ([], [{**row, "status": "closed"}], [{**row, "closed": True}]):
            with self.subTest(after=after), self.runtime() as client:
                client.owned_sessions.add(SYNTHETIC_SESSION)
                with patch.object(client, "sessions", side_effect=[[row], after]), \
                        patch.object(client, "_execute", return_value={"ok": True, "value": True}) as execute:
                    client.close_owned(SYNTHETIC_SESSION)
                execute.assert_called_once_with(["session", "close", "--session", SYNTHETIC_SESSION,
                                                 "--destroy", "true"], "close_owned_session")
                self.assertNotIn(SYNTHETIC_SESSION, client.owned_sessions)


if __name__ == "__main__":
    unittest.main()
