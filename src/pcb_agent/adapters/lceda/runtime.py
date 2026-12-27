"""Hash-pinned official CLI actions with private, write-once dispatch evidence.

Only reviewed repository actions are executable. No caller-supplied JavaScript,
extension, shell, or automatic retry is accepted. Native save is a separate opt-in.
"""
from __future__ import annotations

import base64
from datetime import datetime, timezone
from decimal import Decimal, InvalidOperation
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import threading
from uuid import uuid4

from .cli import CliError, OfficialCli, parse_envelope


ACTIONS = Path(__file__).with_name("actions")
IDENTITY = re.compile(r"[0-9a-fA-F]{8,64}")
SESSION = re.compile(r"[A-Za-z0-9_-]{8,128}")
MAX_BYTES = 2 * 1024 * 1024
MAX_CODE_BYTES = 1024 * 1024
MAX_ARCHIVE_BYTES = 32 * 1024 * 1024
UPLOAD_CHUNK_BYTES = 128 * 1024
ACTION_FIELDS = {
    "inspect_environment": {"expected_document_uuid"},
    "inspect_project": {"expected_project_uuid", "expected_document_uuid"},
    "wait_project_ready": {"expected_project_uuid"},
    "capture_document_source_bytes": {
        "expected_project_uuid", "expected_document_uuid", "pcb_uuid", "schematic_uuid", "page_uuid"},
    "open_project_by_uuid": {"expected_project_uuid"},
    "open_project_pcb": {"expected_project_uuid", "pcb_uuid"},
    "open_project_schematic_page": {"expected_project_uuid", "board_name", "pcb_uuid", "schematic_uuid", "page_uuid"},
    "capture_native_netlist": {"expected_project_uuid", "expected_document_uuid", "pcb_uuid"},
    "capture_pcb_live_model": {"expected_project_uuid", "expected_document_uuid", "pcb_uuid"},
    "inspect_board_inputs": {"expected_project_uuid", "expected_document_uuid", "pcb_uuid", "schematic_uuid"},
    "capture_schematic_live_pins": {"expected_project_uuid", "expected_document_uuid", "pcb_uuid", "board_name", "schematic_uuid", "page_uuid"},
    "verify_component_library_bindings": {"expected_project_uuid", "expected_document_uuid", "pcb_uuid", "pairs"},
    "verify_imported_board": {"expected_project_uuid", "expected_document_uuid", "pcb_uuid", "source_board_name", "source_pcb_uuid", "source_schematic_uuid", "layout_board_name", "layout_schematic_uuid", "expected_enabled_signal_layer_ids"},
    "save_native_project": {"expected_project_uuid", "expected_document_uuid", "pcb_uuid"},
    "inspect_source_stability": {"expected_project_uuid", "expected_document_uuid"},
    "inspect_ratlines": {"expected_project_uuid", "expected_document_uuid", "pcb_uuid"},
    "inspect_drc": {"expected_project_uuid", "expected_document_uuid", "pcb_uuid", "run"},
    "import_local_epro2": {"source_path", "project_directory", "expected_source_sha256"},
    "create_board_from_schematic": {"expected_project_uuid", "source_board_name", "source_pcb_uuid", "schematic_uuid", "expected_component_count", "expected_schematic_component_count", "expected_pin_count", "expected_connectivity_signature_sha256"},
    "inspect_local_file": {"source_path", "expected_source_sha256"},
    "inspect_device_file": {"expected_project_uuid", "expected_document_uuid", "pcb_uuid", "device_uuid"},
    "import_archive_bytes": {"source_path", "project_directory", "expected_source_sha256", "expected_source_size"},
    "export_project_archive": {"expected_project_uuid", "output_path", "use_save_dialog"},
    "download_project_archive": {"expected_project_uuid", "transfer_id", "offset", "expected_archive_sha256"},
    "stage_archive_upload": {"expected_source_sha256", "expected_source_size", "transfer_id", "offset", "chunk_sha256", "chunk_base64"},
    "import_staged_archive": {"transfer_id", "source_path", "project_directory", "expected_source_sha256", "expected_source_size"},
}
OPTIONAL_FIELDS = {
    "inspect_environment": {"expected_document_uuid"},
    "inspect_project": {"expected_project_uuid", "expected_document_uuid"},
    "verify_imported_board": {"expected_enabled_signal_layer_ids"},
    "inspect_drc": {"run"},
}
WRITE_ACTIONS = frozenset({"verify_imported_board", "create_board_from_schematic", "save_native_project"})


def _now():
    return datetime.now(timezone.utc).isoformat()


def _encoded(value):
    return (json.dumps(value, ensure_ascii=False, sort_keys=True, indent=2, allow_nan=False) + "\n").encode("utf-8")


def _not_linked(path: Path):
    for node in (path, *path.parents):
        if node.is_symlink() or getattr(node, "is_junction", lambda: False)():
            raise CliError("linked_runtime_path")
        try:
            if getattr(node.lstat(), "st_file_attributes", 0) & 0x400:
                raise CliError("linked_runtime_path")
        except FileNotFoundError:
            continue


def _write_once(path: Path, value: dict):
    _not_linked(path)
    data = _encoded(value)
    with path.open("xb") as stream:
        stream.write(data)
        stream.flush()
        os.fsync(stream.fileno())
    return {"path": str(path), "size": len(data), "sha256": hashlib.sha256(data).hexdigest()}


def _read_reference(reference: dict):
    try:
        if not isinstance(reference, dict):
            raise CliError("runtime_reference_changed")
        size, digest = reference.get("size"), reference.get("sha256")
        if (type(size) is not int or not 0 < size <= MAX_BYTES or
                not isinstance(digest, str) or not re.fullmatch(r"[0-9a-f]{64}", digest)):
            raise CliError("runtime_reference_changed")
        path = Path(reference["path"])
        _not_linked(path)
        # References are recovery inputs too. Bound the read before trusting a
        # claimed digest; a replaced or growing file must not exhaust memory.
        with path.open("rb") as stream:
            raw = stream.read(size + 1)
        if len(raw) != size or hashlib.sha256(raw).hexdigest() != digest:
            raise CliError("runtime_reference_changed")
        value = json.loads(raw)
        if not isinstance(value, dict):
            raise CliError("runtime_reference_changed")
        return value
    except (OSError, ValueError, TypeError, KeyError, RecursionError):
        raise CliError("runtime_reference_changed") from None


class FixedRuntime:
    def __init__(self, executable: str | Path, evidence_directory: Path, *, timeout: float = 55,
                 native_root: str | Path | None = None, headless_sessions: bool = True):
        if type(headless_sessions) is not bool:
            raise CliError("invalid_runtime_session_mode")
        client = OfficialCli(executable, timeout=timeout)
        self.executable, self.timeout = client.executable, client.timeout
        workspace = Path.cwd().resolve(strict=True)
        directory = Path(os.path.abspath(evidence_directory))
        if not directory.is_relative_to(workspace / "local"):
            raise CliError("runtime_evidence_must_be_local")
        _not_linked(directory)
        if not directory.resolve().is_relative_to(workspace / "local"):
            raise CliError("runtime_evidence_resolved_outside_local")
        directory.mkdir(parents=True, exist_ok=True)
        self.directory = directory
        self.workspace = workspace
        self.native_root = Path(os.path.abspath(
            workspace / "local/g0/native-project" if native_root is None else native_root))
        _not_linked(self.native_root)
        if (not self.native_root.is_relative_to(workspace / "local") or
                self.native_root == workspace / "local"):
            raise CliError("native_copy_must_remain_under_local")
        if not headless_sessions and not self.native_root.is_relative_to(workspace / "local/g1"):
            raise CliError("visible_session_requires_g1_copy")
        self.headless_sessions = headless_sessions
        self.owned_sessions: set[str] = set()
        self.ownership_receipts: dict[str, dict] = {}
        self.cleanup_only_sessions: set[str] = set()
        self.native_copies: dict[str, dict] = {}
        self._last_dispatch_receipts: dict | None = None
        self.manifest = json.loads((ACTIONS / "manifest.json").read_text(encoding="utf-8"))

    def _native_manifest(self, directory: Path):
        _not_linked(directory)
        if not directory.resolve(strict=True).is_relative_to(self.workspace / "local"):
            raise CliError("native_copy_must_remain_under_local")
        rows = []
        for path in sorted(directory.rglob("*")):
            _not_linked(path)
            if path.is_file():
                raw = path.read_bytes()
                rows.append({"path": path.relative_to(directory).as_posix(), "size": len(raw),
                             "sha256": hashlib.sha256(raw).hexdigest()})
        if not rows:
            raise CliError("native_copy_has_no_files")
        return rows

    def _register_import(self, value: dict, session: str, source_sha256: str, destination: Path, *,
                         expected_files: list[dict] | None = None):
        if session in self.cleanup_only_sessions:
            raise CliError("owned_session_cleanup_only")
        if session not in self.owned_sessions or session not in self.ownership_receipts:
            raise CliError("native_registration_requires_owned_session")
        if not isinstance(source_sha256, str) or not re.fullmatch(r"[0-9a-f]{64}", source_sha256):
            raise CliError("native_import_source_hash_invalid")
        _not_linked(destination)
        if destination.resolve() != self.native_root.resolve():
            raise CliError("native_registration_target_not_isolated_copy")
        indices = list(destination.rglob("*.eprj3"))
        if len(indices) != 1 or not indices[0].is_file() or not indices[0].stat().st_size:
            raise CliError("native_import_index_not_unique")
        project = value.get("project_uuid")
        if not isinstance(project, str) or not IDENTITY.fullmatch(project):
            raise CliError("native_import_project_identity_invalid")
        files = self._native_manifest(destination)
        if expected_files is not None and files != expected_files:
            raise CliError("native_registration_manifest_changed_outcome_unknown")
        registration = {"schema_version": "pcb-agent-native-copy/1", "project_uuid": project,
                        "session_id": session, "native_root": str(destination), "index": str(indices[0]),
                        "source_archive_sha256": source_sha256, "files": files,
                        "import_business_result": value, "registered_at": _now()}
        reference = self.persist(uuid4().hex + ".copy-registration.json", registration)
        self.native_copies[project] = {**registration, "registration_receipt": reference}

    def _require_owned_session(self, session: str):
        if session in self.cleanup_only_sessions:
            raise CliError("owned_session_cleanup_only")
        if session not in self.owned_sessions or session not in self.ownership_receipts:
            raise CliError("native_operation_requires_owned_session")
        ownership = _read_reference(self.ownership_receipts[session])
        if (ownership.get("session_id") != session or ownership.get("origin") != "cli" or
                ownership.get("headless") is not self.headless_sessions):
            raise CliError("native_session_ownership_receipt_changed")
        rows = [row for row in self.sessions() if row.get("sessionId") == session]
        if (len(rows) != 1 or rows[0].get("origin") != "cli" or
                rows[0].get("headless") is not self.headless_sessions
                or rows[0].get("status") == "closed" or rows[0].get("closed") is True):
            raise CliError("native_session_ownership_changed")
        return rows[0]

    def _require_owned_blank(self, session: str):
        self._require_owned_session(session)
        # inspect_environment positively represents an empty current document;
        # the import action additionally refuses any current project.
        value = self.invoke("inspect_environment", session, {})
        if "current_document" not in value or value["current_document"] is not None:
            raise CliError("archive_import_session_not_blank")
        return value

    def _require_owned_blank_local(self, session: str):
        environment = self._require_owned_blank(session)
        mode = environment.get("runtime_mode")
        if (environment.get("is_client") is not True or environment.get("is_jlceda_pro") is not True or
                not isinstance(mode, dict) or mode.get("online") is not False or
                not ((mode.get("half_offline") is True and mode.get("offline") is False) or
                     (mode.get("half_offline") is False and mode.get("offline") is True))):
            raise CliError("archive_import_local_mode_not_confirmed")
        return environment

    def _require_registered_copy(self, session: str, project: str):
        if session in self.cleanup_only_sessions:
            raise CliError("owned_session_cleanup_only")
        registration = self.native_copies.get(project)
        if session not in self.owned_sessions or not registration or registration["session_id"] != session:
            raise CliError("native_write_requires_registered_owned_copy")
        ref = registration["registration_receipt"]
        path = Path(ref["path"])
        _not_linked(path)
        persisted = _read_reference(ref)
        if persisted != {key: value for key, value in registration.items() if key != "registration_receipt"}:
            raise CliError("native_copy_registration_receipt_changed")
        if self._native_manifest(Path(registration["native_root"])) != registration["files"]:
            raise CliError("registered_native_copy_changed")
        row = self._require_owned_session(session)
        if not self._session_matches_index(row, registration["index"]):
            raise CliError("native_copy_session_path_changed")
        self.invoke("inspect_project", session, {"expected_project_uuid": project})

    @staticmethod
    def _same_resolved_path(left: str | Path, right: str | Path):
        try:
            left, right = Path(left), Path(right)
            if not left.is_absolute() or not right.is_absolute():
                return False
            _not_linked(left)
            _not_linked(right)
            return left.resolve(strict=True) == right.resolve(strict=True)
        except (CliError, OSError, TypeError, ValueError):
            return False

    def _session_matches_index(self, row: dict, index: str | Path):
        # CLI 4.1.126 reports `path`, not `projectPath`. Never infer a native
        # project from a title, a directory, or a relative path in the inventory.
        path = row.get("path")
        try:
            return (isinstance(path, str) and Path(path).suffix.casefold() == ".eprj3" and
                    Path(path).is_file() and self._same_resolved_path(path, index))
        except (OSError, ValueError):
            return False

    def _local_reference(self, reference: dict):
        try:
            if not isinstance(reference, dict):
                raise CliError("runtime_reference_changed")
            path = Path(reference["path"])
            _not_linked(path)
            if not path.is_absolute() or not path.resolve(strict=True).is_relative_to(self.workspace / "local"):
                raise CliError("owned_session_evidence_must_be_local")
            if (type(reference["size"]) is not int or not 0 < reference["size"] <= MAX_BYTES or
                    path.stat().st_size != reference["size"]):
                raise CliError("runtime_reference_changed")
            return _read_reference(reference)
        except (KeyError, TypeError, OSError, ValueError):
            raise CliError("runtime_reference_changed") from None

    def _local_snapshot(self, path: Path):
        try:
            _not_linked(path)
            if not path.is_absolute() or not path.resolve(strict=True).is_relative_to(self.workspace / "local"):
                raise CliError("owned_session_evidence_must_be_local")
            with path.open("rb") as stream:
                raw = stream.read(MAX_BYTES + 1)
            reference = {"path": str(path), "size": len(raw), "sha256": hashlib.sha256(raw).hexdigest()}
            return self._local_reference(reference), reference
        except (OSError, TypeError, ValueError):
            raise CliError("runtime_reference_changed") from None

    def _creation_evidence(self, session: str, ownership: dict, directory: Path):
        """Authenticate a CLI creation from its immutable attempt/result pair.

        Old ownership receipts predate explicit creation references. Their only
        fallback is a unique matching result in that receipt's own directory;
        scanning other runtime directories could accidentally adopt a session.
        """
        references = ownership.get("creation_receipts")
        if references is None:
            paths = sorted(directory.glob("*.result.json"))
            if len(paths) > 4096:
                raise CliError("owned_session_creation_not_unique")
            candidates = []
            for path in paths:
                result, reference = self._local_snapshot(path)
                envelope = result.get("envelope")
                value = envelope.get("value") if isinstance(envelope, dict) else None
                if (result.get("operation") in {"open_owned_blank_session", "open_registered_native_copy"} and
                        isinstance(value, dict) and value.get("sessionId") == session):
                    candidates.append((result, reference))
            if len(candidates) != 1:
                raise CliError("owned_session_creation_not_unique")
            result, result_ref = candidates[0]
            dispatch = result.get("dispatch_id")
            if not isinstance(dispatch, str) or not re.fullmatch(r"[0-9a-f]{32}", dispatch):
                raise CliError("owned_session_creation_invalid")
            attempt, attempt_ref = self._local_snapshot(directory / (dispatch + ".attempt.json"))
            references = {"attempt": attempt_ref, "result": result_ref}
        else:
            if not isinstance(references, dict) or set(references) != {"attempt", "result"}:
                raise CliError("owned_session_creation_invalid")
            attempt = self._local_reference(references["attempt"])
            result = self._local_reference(references["result"])
        try:
            dispatch = attempt["dispatch_id"]
            operation = "open_owned_blank_session" if ownership["opened_blank"] else "open_registered_native_copy"
            headless_args = ["--headless"] if self.headless_sessions else []
            arguments = (["open", *headless_args] if ownership["opened_blank"] else
                         ["open", "--path", ownership["index"], *headless_args])
            attempt_path, result_path = (Path(references[key]["path"]) for key in ("attempt", "result"))
            envelope = result["envelope"]
            value = envelope["value"]
            started, finished, claimed = (datetime.fromisoformat(stamp) for stamp in
                                          (attempt["started_at"], result["finished_at"], ownership["claimed_at"]))
            if (not isinstance(dispatch, str) or not re.fullmatch(r"[0-9a-f]{32}", dispatch) or
                    attempt_path.name != dispatch + ".attempt.json" or result_path.name != dispatch + ".result.json" or
                    attempt_path.parent.resolve() != result_path.parent.resolve() or
                    attempt_path.parent.resolve() != directory.resolve() or
                    (attempt_path.parent / (dispatch + ".failure.json")).exists() or
                    attempt.get("schema_version") != "pcb-agent-runtime-dispatch/1" or
                    attempt.get("operation") != operation or attempt.get("arguments") != arguments or
                    attempt.get("automatic_retry") is not False or
                    any(result.get(key) != item for key, item in attempt.items()) or
                    type(result.get("process_exit_code")) is not int or result["process_exit_code"] != 0 or
                    not isinstance(envelope, dict) or envelope.get("ok") is not True or
                    not isinstance(value, dict) or value.get("sessionId") != session or
                    value.get("headless") is not self.headless_sessions or
                    (ownership["opened_blank"] and value.get("path") != "") or
                    (not ownership["opened_blank"] and not self._session_matches_index(value, ownership["index"])) or
                    any(stamp.tzinfo is None for stamp in (started, finished, claimed)) or not started <= finished <= claimed):
                raise CliError("owned_session_creation_invalid")
        except (KeyError, TypeError, ValueError, OSError):
            raise CliError("owned_session_creation_invalid") from None
        return references

    def _reserve_write(self, native_root: Path, *, action: str, source_sha256: str,
                       project: str | None, arguments: dict):
        """Keep a durable resource-wide fence until the exact write is confirmed.

        A different action, arguments, session or runtime instance cannot bypass
        an unknown operation on this same native directory. Completed attempts
        remain immutable and form an ordered hash chain; nothing is unlocked.
        """
        _not_linked(native_root)
        root = native_root.resolve()
        if not root.is_relative_to(self.workspace / "local"):
            raise CliError("native_write_target_outside_local")
        resource_key = hashlib.sha256(os.path.normcase(str(root)).encode("utf-8")).hexdigest()
        base = self.workspace / "local" / f"{self.native_root.parent.name}-runtime" / "operation-locks" / resource_key
        _not_linked(base)
        base.mkdir(parents=True, exist_ok=True)
        entries = list(base.iterdir())
        attempts = sorted(base.glob("*.attempt.json"))
        expected_names = {f"{index:08d}.{suffix}.json"
                          for index in range(len(attempts)) for suffix in ("attempt", "confirmed")}
        if ({path.name for path in entries} - expected_names or
                {path.name for path in attempts} != {f"{index:08d}.attempt.json" for index in range(len(attempts))} or
                any(not path.is_file() for path in entries)):
            raise CliError("native_write_fence_history_invalid")
        previous = None
        for index, path in enumerate(attempts):
            _not_linked(path)
            try:
                raw = path.read_bytes()
                attempt = json.loads(raw)
            except (OSError, UnicodeError, ValueError, RecursionError):
                raise CliError("native_write_fence_history_invalid") from None
            attempt_sha = hashlib.sha256(raw).hexdigest()
            confirmation = base / f"{index:08d}.confirmed.json"
            if not confirmation.is_file():
                raise CliError("native_write_previous_outcome_unconfirmed")
            _not_linked(confirmation)
            try:
                confirmed_raw = confirmation.read_bytes()
                confirmed = json.loads(confirmed_raw)
            except (OSError, UnicodeError, ValueError, RecursionError):
                raise CliError("native_write_fence_history_invalid") from None
            if not isinstance(attempt, dict) or attempt.get("schema_version") != "pcb-agent-native-operation/1":
                raise CliError("native_write_fence_history_invalid")
            if not isinstance(confirmed, dict) or confirmed.get("schema_version") != "pcb-agent-native-operation-confirmation/1":
                raise CliError("native_write_fence_history_invalid")
            if (attempt.get("resource_key") != resource_key or attempt.get("native_root") != str(root) or
                    attempt.get("previous_confirmation_sha256") != previous or
                    confirmed.get("attempt_sha256") != attempt_sha or confirmed.get("outcome") != "confirmed"):
                raise CliError("native_write_fence_history_invalid")
            registration = confirmed.get("registration_receipt")
            if not isinstance(registration, dict):
                raise CliError("native_write_fence_history_invalid")
            _read_reference(registration)
            previous = hashlib.sha256(confirmed_raw).hexdigest()
        if len(attempts) >= 4096:
            raise CliError("native_write_fence_history_limit")
        attempt = {"schema_version": "pcb-agent-native-operation/1", "resource_key": resource_key,
                   "native_root": str(root), "action": action, "source_archive_sha256": source_sha256,
                   "project_uuid": project, "arguments": arguments, "started_at": _now(),
                   "previous_confirmation_sha256": previous, "outcome": "unknown_until_confirmed"}
        path = base / f"{len(attempts):08d}.attempt.json"
        try:
            reference = _write_once(path, attempt)
        except FileExistsError:
            raise CliError("native_write_concurrent_attempt_blocked") from None
        return {**reference, "confirmation_path": str(base / f"{len(attempts):08d}.confirmed.json")}

    def _confirm_write(self, fence: dict, value: dict, registration: dict):
        _read_reference(fence)
        _read_reference(registration)
        _write_once(Path(fence["confirmation_path"]), {
            "schema_version": "pcb-agent-native-operation-confirmation/1", "outcome": "confirmed",
            "attempt_sha256": fence["sha256"], "confirmed_at": _now(),
            "business_result_sha256": hashlib.sha256(_encoded(value)).hexdigest(),
            "registration_receipt": registration})

    def persist(self, name: str, value: dict):
        if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,127}", name):
            raise CliError("invalid_runtime_artifact_name")
        path = self.directory / name
        return _write_once(path, value)

    def _execute(self, arguments: list[str], operation: str, *, evidence: dict | None = None):
        self._last_dispatch_receipts = None
        dispatch = uuid4().hex
        attempt = {"schema_version": "pcb-agent-runtime-dispatch/1", "operation": operation,
                   "dispatch_id": dispatch, "started_at": _now(), "arguments": arguments,
                   "timeout_seconds": self.timeout, "automatic_retry": False, **(evidence or {})}
        attempt_reference = self.persist(dispatch + ".attempt.json", attempt)
        buffers = {"stdout": bytearray(), "stderr": bytearray()}
        total, guard, overflow = [0], threading.Lock(), threading.Event()
        process = None
        try:
            process = subprocess.Popen([self.executable, *arguments], shell=False,
                                       stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE)

            def consume(name, stream):
                try:
                    while block := stream.read(65536):
                        with guard:
                            total[0] += len(block)
                            if total[0] > MAX_BYTES:
                                overflow.set()
                            else:
                                buffers[name].extend(block)
                        if overflow.is_set():
                            process.kill()
                            return
                except (OSError, ValueError):
                    pass

            readers = [threading.Thread(target=consume, args=(name, stream), daemon=True)
                       for name, stream in (("stdout", process.stdout), ("stderr", process.stderr))]
            for reader in readers:
                reader.start()
            try:
                status = process.wait(timeout=self.timeout)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait(timeout=3)
                raise CliError("runtime_timeout_outcome_unknown") from None
            finally:
                for reader in readers:
                    reader.join(timeout=1)
                if not any(reader.is_alive() for reader in readers):
                    process.stdout.close()
                    process.stderr.close()
            if overflow.is_set():
                raise CliError("runtime_output_limit_outcome_unknown")
            if any(reader.is_alive() for reader in readers):
                raise CliError("runtime_output_incomplete_outcome_unknown")
            try:
                envelope = parse_envelope(bytes(buffers["stdout"]))
            except CliError as exc:
                exc.exit_code = status
                raise
            if status != 0:
                raise CliError("runtime_nonzero_exit_outcome_unknown", response=envelope, exit_code=status)
            receipt = {**attempt, "finished_at": _now(), "process_exit_code": status,
                       "envelope": envelope, "stdout_sha256": hashlib.sha256(buffers["stdout"]).hexdigest(),
                       "stderr_sha256": hashlib.sha256(buffers["stderr"]).hexdigest()}
            result_reference = self.persist(dispatch + ".result.json", receipt)
            self._last_dispatch_receipts = {"attempt": attempt_reference, "result": result_reference}
            return envelope
        except (CliError, OSError, subprocess.SubprocessError) as exc:
            code = exc.code if isinstance(exc, CliError) else "runtime_process_error_outcome_unknown"
            self.persist(dispatch + ".failure.json", {**attempt, "finished_at": _now(), "error": code,
                         "envelope": getattr(exc, "response", None), "outcome": "unknown",
                         "stdout_sha256": hashlib.sha256(buffers["stdout"]).hexdigest()})
            raise CliError(code, response=getattr(exc, "response", None),
                           exit_code=getattr(exc, "exit_code", None)) from None

    def sessions(self):
        value = self._execute(["session", "list"], "session_inventory")["value"]
        if not isinstance(value, list) or any(not isinstance(row, dict) for row in value):
            raise CliError("invalid_session_inventory")
        return value

    def open_blank(self):
        before = self.sessions()
        known = {row.get("sessionId") for row in before}
        headless_args = ["--headless"] if self.headless_sessions else []
        envelope = self._execute(["open", *headless_args], "open_owned_blank_session")
        creation = self._last_dispatch_receipts
        value = envelope["value"]
        session = value.get("sessionId") if isinstance(value, dict) else None
        if not isinstance(session, str) or not SESSION.fullmatch(session) or session in known:
            raise CliError("fresh_session_identity_not_confirmed")
        after = self.sessions()
        rows = [row for row in after if row.get("sessionId") == session]
        if (len(rows) != 1 or rows[0].get("origin") != "cli" or
                rows[0].get("headless") is not self.headless_sessions
                or rows[0].get("status") == "closed" or rows[0].get("closed") is True):
            raise CliError("owned_headless_session_not_confirmed")
        reference = self.persist(uuid4().hex + ".session-ownership.json", {
            "schema_version": "pcb-agent-session-ownership/1", "session_id": session,
            "origin": "cli", "headless": self.headless_sessions, "opened_blank": True, "claimed_at": _now(),
            **({"creation_receipts": creation} if creation else {})})
        self.ownership_receipts[session] = reference
        self.owned_sessions.add(session)
        return session

    def create_visible_native_copy(self, source_index: str | Path):
        """Copy one selected native project under local/g1 and register its visible CLI session."""
        if self.headless_sessions or not self.native_root.is_relative_to(self.workspace / "local/g1"):
            raise CliError("visible_session_requires_g1_copy")
        try:
            source_index = Path(source_index).absolute()
            _not_linked(source_index)
            source_index = source_index.resolve(strict=True)
            source_root = source_index.parent
            _not_linked(source_root)
            if source_index.suffix.casefold() != ".eprj3" or not source_index.is_file():
                raise CliError("native_copy_source_index_invalid")
            if self.native_root.exists() or source_root == self.native_root or source_root.is_relative_to(self.native_root):
                raise CliError("native_copy_target_not_fresh")
            source_manifest = self._external_manifest(source_root)
            index_relative = source_index.relative_to(source_root).as_posix()
            if (index_relative not in {row["path"] for row in source_manifest} or
                    sum(row["path"].casefold().endswith(".eprj3") for row in source_manifest) != 1):
                raise CliError("native_copy_source_index_invalid")
        except (OSError, ValueError, RecursionError):
            raise CliError("native_copy_source_invalid") from None

        before = self.sessions()
        if any(self._session_matches_index(row, source_index) for row in before
               if row.get("status") != "closed" and row.get("closed") is not True):
            raise CliError("native_copy_source_open_in_session")
        copy_id = uuid4().hex
        copy_attempt = self.persist(copy_id + ".native-copy.attempt.json", {
            "schema_version": "pcb-agent-native-copy-attempt/1", "source_index": str(source_index),
            "destination": str(self.native_root), "source_files": source_manifest,
            "overwrite": False, "started_at": _now()})
        try:
            shutil.copytree(source_root, self.native_root, copy_function=shutil.copy2)
            copied_manifest = self._native_manifest(self.native_root)
            source_after = self._external_manifest(source_root)
            indices = list(self.native_root.rglob("*.eprj3"))
            copied_index = self.native_root / index_relative
            if source_after != source_manifest or copied_manifest != source_manifest or len(indices) != 1 or indices[0] != copied_index:
                raise CliError("native_copy_clone_mismatch")
        except Exception as exc:
            self.persist(copy_id + ".native-copy.failure.json", {
                "schema_version": "pcb-agent-native-copy-failure/1", "attempt": copy_attempt,
                "error_code": exc.code if isinstance(exc, CliError) else "native_copy_clone_failed",
                "finished_at": _now()})
            if isinstance(exc, CliError):
                raise
            raise CliError("native_copy_clone_failed") from None
        clone_receipt = self.persist(copy_id + ".native-copy.result.json", {
            "schema_version": "pcb-agent-native-copy-result/1", "attempt": copy_attempt,
            "source_files": source_manifest, "copied_files": copied_manifest,
            "source_unchanged": True, "finished_at": _now()})

        known_sessions = {row.get("sessionId") for row in before}
        envelope = self._execute(["open", "--path", str(copied_index)], "open_registered_native_copy",
                                 evidence={"source_index": str(source_index), "copied_index": str(copied_index),
                                           "source_files": source_manifest, "clone_receipt": clone_receipt})
        value = envelope["value"]
        session = value.get("sessionId") if isinstance(value, dict) else None
        if not isinstance(session, str) or not SESSION.fullmatch(session) or session in known_sessions:
            raise CliError("fresh_session_identity_not_confirmed")
        rows = [row for row in self.sessions() if row.get("sessionId") == session]
        if (len(rows) != 1 or rows[0].get("origin") != "cli" or rows[0].get("headless") is not False or
                rows[0].get("status") == "closed" or rows[0].get("closed") is True or
                not self._session_matches_index(rows[0], copied_index)):
            raise CliError("native_reopen_session_path_not_confirmed")
        ownership = self.persist(uuid4().hex + ".session-ownership.json", {
            "schema_version": "pcb-agent-session-ownership/1", "session_id": session,
            "origin": "cli", "headless": False, "opened_blank": False,
            "index": str(copied_index), "claimed_at": _now(),
            **({"creation_receipts": self._last_dispatch_receipts} if self._last_dispatch_receipts else {})})
        self.ownership_receipts[session] = ownership
        self.owned_sessions.add(session)
        first_observation = self.invoke("inspect_project", session, {})
        project = first_observation.get("project") if isinstance(first_observation, dict) else None
        if (not isinstance(first_observation, dict) or first_observation.get("ok") is not True or
                first_observation.get("read_only") is not True or first_observation.get("status") != "observed" or
                not isinstance(project, dict) or not isinstance(project.get("uuid"), str) or
                not IDENTITY.fullmatch(project["uuid"])):
            raise CliError("native_copy_project_identity_not_confirmed")
        self._wait_for_project(session, project["uuid"])
        observed = self.invoke("inspect_project", session, {})
        project = observed.get("project") if isinstance(observed, dict) else None
        current = observed.get("current_document") if isinstance(observed, dict) else None
        boards = observed.get("boards") if isinstance(observed, dict) else None
        if (not isinstance(observed, dict) or observed.get("ok") is not True or
                observed.get("read_only") is not True or observed.get("status") != "observed" or
                not isinstance(project, dict) or not isinstance(project.get("uuid"), str) or
                not IDENTITY.fullmatch(project["uuid"]) or not isinstance(boards, list)):
            raise CliError("native_copy_project_identity_not_confirmed")
        if current is not None and (not isinstance(current, dict) or
                                    current.get("project_uuid") != project["uuid"]):
            raise CliError("native_copy_project_identity_not_confirmed")
        source_sha256 = hashlib.sha256(_encoded({"files": source_manifest})).hexdigest()
        import_result = {"ok": True, "project_uuid": project["uuid"], "project_directory": str(self.native_root),
                         "source_sha256": source_sha256, "source_kind": "native_project_copy",
                         "local_only": True, "cloud_upload": False, "clone_receipt": clone_receipt}
        self._register_import(import_result, session, source_sha256, self.native_root)
        return {"session_id": session, "native_root": str(self.native_root), "native_index": str(copied_index),
                "project_uuid": project["uuid"], "registration_receipt": self.native_copies[project["uuid"]][
                    "registration_receipt"], "observed_project": observed}

    @staticmethod
    def _external_manifest(directory: Path):
        rows = []
        for path in sorted(directory.rglob("*")):
            _not_linked(path)
            if path.is_file():
                raw = path.read_bytes()
                rows.append({"path": path.relative_to(directory).as_posix(), "size": len(raw),
                             "sha256": hashlib.sha256(raw).hexdigest()})
        if not rows:
            raise CliError("native_copy_source_empty")
        return rows

    def _read_registered_copy(self, registration_reference: dict):
        try:
            if not isinstance(registration_reference, dict):
                raise CliError("native_copy_registration_invalid")
            raw_receipt_path = Path(registration_reference["path"])
            _not_linked(raw_receipt_path)
            receipt_path = raw_receipt_path.resolve(strict=True)
            if not receipt_path.is_relative_to(self.workspace / "local"):
                raise CliError("native_copy_registration_must_be_local")
            registration = self._local_reference(registration_reference)
            if registration.get("schema_version") != "pcb-agent-native-copy/1":
                raise CliError("native_copy_registration_schema_invalid")
            root, index = Path(registration["native_root"]), Path(registration["index"])
            _not_linked(root)
            _not_linked(index)
            if not root.is_absolute() or root.resolve(strict=True) != self.native_root.resolve():
                raise CliError("native_reopen_target_not_isolated_copy")
            if not isinstance(registration.get("session_id"), str) or not SESSION.fullmatch(registration["session_id"]):
                raise CliError("native_copy_registration_session_invalid")
            if (not index.is_absolute() or not index.resolve(strict=True).is_relative_to(root.resolve(strict=True)) or
                    index.suffix.casefold() != ".eprj3" or not index.is_file() or not index.stat().st_size):
                raise CliError("native_copy_index_invalid")
            indices = list(root.rglob("*.eprj3"))
            if len(indices) != 1 or indices[0].resolve() != index.resolve():
                raise CliError("native_copy_index_invalid")
            project = registration["project_uuid"]
            if not isinstance(project, str) or not IDENTITY.fullmatch(project):
                raise CliError("native_copy_registration_project_invalid")
            if (not isinstance(registration.get("source_archive_sha256"), str) or
                    not re.fullmatch(r"[0-9a-f]{64}", registration["source_archive_sha256"]) or
                    not isinstance(registration.get("import_business_result"), dict)):
                raise CliError("native_copy_registration_invalid")
            if self._native_manifest(root) != registration["files"]:
                raise CliError("registered_native_copy_changed")
        except (KeyError, TypeError, OSError, ValueError):
            raise CliError("native_copy_registration_invalid") from None
        return registration, root, index, project

    def _import_cleanup_evidence(self, directory: Path, session: str, registration: dict):
        """An initially blank session may retain path=null after a local import.

        This proves only that this task may close that imported session. It can
        never substitute for the exact index binding required by native writes.
        """
        candidates = []
        paths = sorted(directory.glob("*.result.json"))
        if len(paths) > 4096:
            raise CliError("owned_session_import_not_unique")
        for path in paths:
            result, reference = self._local_snapshot(path)
            if result.get("operation") == "import_staged_archive" and result.get("session_id") == session:
                candidates.append((result, reference))
        attempts = []
        for path in sorted(directory.glob("*.attempt.json")):
            attempt, reference = self._local_snapshot(path)
            if attempt.get("operation") == "import_staged_archive" and attempt.get("session_id") == session:
                attempts.append(reference)
        if len(candidates) != 1 or len(attempts) != 1:
            raise CliError("owned_session_import_not_unique")
        result, result_ref = candidates[0]
        try:
            dispatch = result["dispatch_id"]
            if not isinstance(dispatch, str) or not re.fullmatch(r"[0-9a-f]{32}", dispatch):
                raise CliError("owned_session_import_invalid")
            attempt, attempt_ref = self._local_snapshot(directory / (dispatch + ".attempt.json"))
            if attempts[0] != attempt_ref:
                raise CliError("owned_session_import_not_unique")
            envelope = result["envelope"]
            value, args = envelope["value"], attempt["arguments"]
            if not isinstance(args, list) or len(args) != 11:
                raise CliError("owned_session_import_invalid")
            arguments = json.loads(args[8])
            script = Path(args[6])
            _not_linked(script)
            ready_ref = attempt["upload_ready_receipt"]
            ready = self._local_reference(ready_ref)
            start_ref = ready["upload_start_receipt"]
            start = self._local_reference(start_ref)
            digest = attempt.get("action_sha256")
            # Recovery authenticates the script used by that historical import.
            # Comparing it to today's action would reject a valid receipt after
            # any reviewed action update. Historical source is never executed.
            if (not isinstance(digest, str) or not re.fullmatch(r"[0-9a-f]{64}", digest) or
                    not script.is_file() or not 0 < script.stat().st_size <= MAX_CODE_BYTES):
                raise CliError("owned_session_import_invalid")
            if (result_ref["path"] != str(directory / (dispatch + ".result.json")) or
                    (directory / (dispatch + ".failure.json")).exists() or
                    attempt.get("schema_version") != "pcb-agent-runtime-dispatch/1" or
                    attempt.get("operation") != "import_staged_archive" or attempt.get("session_id") != session or
                    attempt.get("automatic_retry") is not False or
                    any(result.get(key) != item for key, item in attempt.items()) or
                    type(result.get("process_exit_code")) is not int or result["process_exit_code"] != 0 or
                    envelope.get("ok") is not True or not isinstance(value, dict) or value.get("ok") is not True or
                    value != registration["import_business_result"] or
                    value.get("project_uuid") != registration["project_uuid"] or
                    value.get("source_sha256") != registration["source_archive_sha256"] or
                    value.get("local_only") is not True or value.get("cloud_upload") is not False or
                    not self._same_resolved_path(value.get("project_directory"), registration["native_root"]) or
                    args[:6] != ["invoke", "--session", session, "--ext-uuid", "eda", "--code-file"] or
                    args[7] != "--args" or args[9] != "--timeout" or
                    not script.is_absolute() or script.parent.resolve() != directory.resolve() or
                    hashlib.sha256(script.read_bytes()).hexdigest() != digest or
                    any(Path(ref["path"]).parent.resolve() != directory.resolve() for ref in (ready_ref, start_ref)) or
                    ready.get("schema_version") != "pcb-agent-archive-upload-ready/1" or
                    start.get("schema_version") != "pcb-agent-archive-upload/1" or
                    ready.get("automatic_retry") is not False or start.get("automatic_retry") is not False or
                    ready.get("archive_sha256") != registration["source_archive_sha256"] or
                    ready.get("archive_size") != value.get("source_size") or
                    ready.get("transfer_id") != value.get("transfer_id") or
                    start.get("session_id") != session or start.get("arguments") != arguments or
                    start.get("commit_action_sha256") != digest or
                    not isinstance(arguments, dict) or
                    set(arguments) != ACTION_FIELDS["import_staged_archive"] or
                    arguments.get("source_path") not in {
                        str(self.workspace / "local/g0/source-project.epro2"),
                        str(self.workspace / "local/g0/exported-cloud-g0.epro2")} or
                    arguments.get("expected_source_sha256") != registration["source_archive_sha256"] or
                    arguments.get("transfer_id") != value.get("transfer_id") or
                    not isinstance(value.get("transfer_id"), str) or
                    not re.fullmatch(r"[0-9a-f]{32}", value["transfer_id"]) or
                    type(value.get("source_size")) is not int or not 0 < value["source_size"] <= MAX_ARCHIVE_BYTES or
                    type(arguments.get("expected_source_size")) is not int or
                    arguments.get("expected_source_size") != value["source_size"] or
                    not self._same_resolved_path(arguments.get("project_directory"), registration["native_root"])):
                raise CliError("owned_session_import_invalid")
        except (KeyError, TypeError, ValueError, OSError, AttributeError):
            raise CliError("owned_session_import_invalid") from None
        return {"attempt": attempt_ref, "result": result_ref, "upload_ready": ready_ref, "upload_start": start_ref}

    def restore_owned_session(self, owned_session_path: Path, registration_reference: dict, *, cleanup_only: bool = False):
        """Recover a persisted task-owned session without adopting GUI sessions.

        Normal recovery requires the native index in CLI's absolute `path`.
        Explicit cleanup-only recovery requires the observed JSON-null path of
        an originally blank imported session, granting only close_owned.
        """
        if not isinstance(owned_session_path, Path) or type(cleanup_only) is not bool:
            raise CliError("owned_session_restore_arguments_invalid")
        wrapper, wrapper_ref = self._local_snapshot(owned_session_path)
        session = wrapper.get("session_id")
        if not isinstance(session, str) or not SESSION.fullmatch(session):
            raise CliError("owned_session_restore_identity_invalid")
        if session in self.owned_sessions or session in self.ownership_receipts:
            raise CliError("owned_session_already_claimed")
        ownership_ref = wrapper.get("ownership_receipt")
        ownership = self._local_reference(ownership_ref)
        if (ownership.get("schema_version") != "pcb-agent-session-ownership/1" or
                ownership.get("session_id") != session or ownership.get("origin") != "cli" or
                ownership.get("headless") is not self.headless_sessions or
                type(ownership.get("opened_blank")) is not bool):
            raise CliError("owned_session_restore_identity_invalid")
        directory = Path(ownership_ref["path"]).parent
        if owned_session_path.parent.resolve() != directory.resolve():
            raise CliError("owned_session_evidence_directory_mismatch")
        # The caller supplies a wrapper, not a license to search unrelated
        # evidence trees. Its direct references are the recovery trust boundary.
        creation = self._creation_evidence(session, ownership, directory)
        registration, root, index, project = self._read_registered_copy(registration_reference)
        if Path(registration_reference["path"]).parent.resolve() != directory.resolve():
            raise CliError("owned_session_evidence_directory_mismatch")
        if (registration["session_id"] != session or
                registration["import_business_result"].get("project_uuid") != project or
                registration["import_business_result"].get("ok") is not True):
            raise CliError("owned_session_registration_identity_mismatch")
        if not ownership["opened_blank"] and not self._same_resolved_path(ownership.get("index"), index):
            raise CliError("owned_session_registration_identity_mismatch")
        imports = None
        if cleanup_only:
            if ownership["opened_blank"] is not True:
                raise CliError("owned_session_cleanup_requires_blank_origin")
            imports = self._import_cleanup_evidence(directory, session, registration)

        def current_inventory():
            rows = [row for row in self.sessions() if row.get("sessionId") == session]
            if (len(rows) != 1 or rows[0].get("origin") != "cli" or
                    rows[0].get("headless") is not self.headless_sessions or
                    rows[0].get("status") == "closed" or rows[0].get("closed") is True):
                raise CliError("owned_session_restore_inventory_mismatch")
            if cleanup_only:
                if "path" not in rows[0] or rows[0]["path"] is not None:
                    raise CliError("owned_session_cleanup_path_not_unbound")
            elif not self._session_matches_index(rows[0], index):
                raise CliError("native_copy_session_path_changed")
            return rows[0]

        current_inventory()
        observed = self.invoke("inspect_project", session, {"expected_project_uuid": project})
        if (not isinstance(observed, dict) or observed.get("ok") is not True or
                not isinstance(observed.get("project"), dict) or observed["project"].get("uuid") != project):
            raise CliError("owned_session_restore_project_mismatch")
        row = current_inventory()
        # Read-only inspection can race another process. Recheck every input
        # before granting any capability; a failed recovery leaves no claim.
        self._local_reference(wrapper_ref)
        self._local_reference(ownership_ref)
        for pair in (creation, imports):
            if pair:
                for reference in pair.values():
                    self._local_reference(reference)
        self._read_registered_copy(registration_reference)
        self.persist(uuid4().hex + ".session-restored.json", {
            "schema_version": "pcb-agent-session-restoration/1", "session_id": session,
            "wrapper_receipt": wrapper_ref, "ownership_receipt": ownership_ref,
            "creation_receipts": creation, "registration_receipt": registration_reference,
            "import_receipts": imports, "cleanup_only": cleanup_only, "restored_at": _now(),
            "inventory_path_sha256": hashlib.sha256(_encoded(row["path"])).hexdigest(),
            "inventory_path_is_null": row["path"] is None,
            "exact_native_index_verified": not cleanup_only,
            "project_identity_verified": True, "manifest_verified": True})
        self.ownership_receipts[session] = ownership_ref
        self.owned_sessions.add(session)
        if cleanup_only:
            self.cleanup_only_sessions.add(session)
        else:
            self.native_copies[project] = {**registration, "registration_receipt": registration_reference}
        return session

    def _wait_for_project(self, session: str, project: str):
        ready = self.invoke("wait_project_ready", session, {"expected_project_uuid": project})
        if (not isinstance(ready, dict) or ready.get("ok") is not True or ready.get("status") != "ready" or
                ready.get("read_only") is not True or ready.get("project_uuid") != project or
                type(ready.get("wait_timeout_ms")) is not int or ready["wait_timeout_ms"] != 30000 or
                ready.get("project_ready_returned") is not True):
            raise CliError("native_reopen_project_ready_not_confirmed")
        return ready

    def _reopened_inventory(self, session: str, previous_session: str, index: Path):
        rows = self.sessions()
        live = [row for row in rows if row.get("status") != "closed" and row.get("closed") is not True]
        current = [row for row in rows if row.get("sessionId") == session]
        if any(row.get("sessionId") == previous_session for row in live):
            raise CliError("native_reopen_requires_old_session_closed")
        if (len(current) != 1 or current[0].get("origin") != "cli" or
                current[0].get("headless") is not self.headless_sessions or
                current[0].get("status") == "closed" or current[0].get("closed") is True or
                not self._session_matches_index(current[0], index)):
            raise CliError("native_reopen_session_path_not_confirmed")
        if any(row.get("sessionId") != session and self._session_matches_index(row, index) for row in live):
            raise CliError("native_reopen_path_already_live")
        return current[0]

    def finish_open_registered_copy(self, ownership_path: Path, registration_reference: dict):
        """Finish an already-created native open after an initial readiness race.

        This authenticates the original open and performs only read operations;
        it must never create a replacement session or forge an old registration.
        """
        if not isinstance(ownership_path, Path):
            raise CliError("native_reopen_recovery_arguments_invalid")
        ownership, ownership_ref = self._local_snapshot(ownership_path)
        session = ownership.get("session_id")
        if (ownership.get("schema_version") != "pcb-agent-session-ownership/1" or
                not isinstance(session, str) or not SESSION.fullmatch(session) or
                ownership.get("origin") != "cli" or ownership.get("headless") is not self.headless_sessions or
                ownership.get("opened_blank") is not False):
            raise CliError("native_reopen_recovery_ownership_invalid")
        if session in self.owned_sessions or session in self.ownership_receipts:
            raise CliError("owned_session_already_claimed")
        registration, root, index, project = self._read_registered_copy(registration_reference)
        if (ownership.get("previous_registration") != registration_reference or
                not self._same_resolved_path(ownership.get("index"), index) or
                registration["session_id"] == session or
                registration["import_business_result"].get("ok") is not True or
                registration["import_business_result"].get("project_uuid") != project):
            raise CliError("native_reopen_recovery_registration_mismatch")
        creation = self._creation_evidence(session, ownership, ownership_path.parent)
        attempt = self._local_reference(creation["attempt"])
        if attempt.get("registration_receipt") != registration_reference:
            raise CliError("native_reopen_recovery_creation_mismatch")
        self._reopened_inventory(session, registration["session_id"], index)
        ready = self._wait_for_project(session, project)
        observed = self.invoke("inspect_project", session, {"expected_project_uuid": project})
        if (not isinstance(observed, dict) or observed.get("ok") is not True or
                not isinstance(observed.get("project"), dict) or observed["project"].get("uuid") != project):
            raise CliError("native_reopen_project_identity_not_confirmed")
        self._reopened_inventory(session, registration["session_id"], index)
        # Read-only readiness calls can race other processes. Authenticate all
        # original evidence and the entire copy again before granting ownership.
        self._local_reference(ownership_ref)
        for reference in creation.values():
            self._local_reference(reference)
        self._read_registered_copy(registration_reference)
        ready_ref = self.persist(uuid4().hex + ".native-reopen-ready.json", {
            "schema_version": "pcb-agent-native-reopen-readiness/1", "session_id": session,
            "previous_registration": registration_reference, "ownership_receipt": ownership_ref,
            "creation_receipts": creation, "ready_observation": ready, "project_tree_observation": observed,
            "exact_path_verified": True, "manifest_verified": True, "recovered_pending_open": True,
            "observed_at": _now()})
        self.ownership_receipts[session] = ownership_ref
        self.owned_sessions.add(session)
        try:
            self._register_import({**registration["import_business_result"], "independent_reopen_observed": True,
                                   "native_reopen_readiness": ready_ref},
                                  session, registration["source_archive_sha256"], root,
                                  expected_files=registration["files"])
        except (CliError, OSError, ValueError):
            self.ownership_receipts.pop(session, None)
            self.owned_sessions.discard(session)
            raise
        self.persist(uuid4().hex + ".native-reopen.json", {
            "previous_registration": registration_reference,
            "new_registration": self.native_copies[project]["registration_receipt"],
            "ownership_receipt": ownership_ref, "readiness_receipt": ready_ref,
            "old_session_id": registration["session_id"], "new_session_id": session,
            "exact_path_verified": True, "recovered_pending_open": True, "project_tree_observation": observed})
        return session

    def open_native_copy(self, registration_reference: dict):
        """Open one registered copy in a fresh, independent CLI-owned session."""
        registration, root, index, project = self._read_registered_copy(registration_reference)
        before = self.sessions()
        known = {row.get("sessionId") for row in before}
        live = [row for row in before if row.get("status") != "closed" and row.get("closed") is not True]
        if any(row.get("sessionId") == registration["session_id"] for row in live):
            raise CliError("native_reopen_requires_old_session_closed")
        if any(self._session_matches_index(row, index) for row in live):
            raise CliError("native_reopen_path_already_live")
        headless_args = ["--headless"] if self.headless_sessions else []
        envelope = self._execute(["open", "--path", str(index), *headless_args], "open_registered_native_copy",
                                 evidence={"registration_receipt": registration_reference})
        creation = self._last_dispatch_receipts
        value = envelope["value"]
        session = value.get("sessionId") if isinstance(value, dict) else None
        if not isinstance(session, str) or not SESSION.fullmatch(session) or session in known:
            raise CliError("fresh_session_identity_not_confirmed")
        after = self.sessions()
        rows = [row for row in after if row.get("sessionId") == session]
        if (len(rows) != 1 or rows[0].get("origin") != "cli" or
                rows[0].get("headless") is not self.headless_sessions
                or rows[0].get("status") == "closed" or rows[0].get("closed") is True
                or not self._session_matches_index(rows[0], index)):
            raise CliError("native_reopen_session_path_not_confirmed")
        if self._native_manifest(root) != registration["files"]:
            raise CliError("native_copy_changed_during_reopen")
        ownership = self.persist(uuid4().hex + ".session-ownership.json", {
            "schema_version": "pcb-agent-session-ownership/1", "session_id": session,
            "origin": "cli", "headless": self.headless_sessions, "opened_blank": False,
            "index": str(index), "previous_registration": registration_reference, "claimed_at": _now(),
            **({"creation_receipts": creation} if creation else {})})
        self.ownership_receipts[session] = ownership
        self.owned_sessions.add(session)
        ready = self._wait_for_project(session, project)
        observed = self.invoke("inspect_project", session, {"expected_project_uuid": project})
        if (not isinstance(observed, dict) or observed.get("ok") is not True or
                not isinstance(observed.get("project"), dict) or observed["project"].get("uuid") != project):
            raise CliError("native_reopen_project_identity_not_confirmed")
        self._reopened_inventory(session, registration["session_id"], index)
        self._read_registered_copy(registration_reference)
        self._register_import({**registration["import_business_result"], "independent_reopen_observed": True},
                              session, registration["source_archive_sha256"], root, expected_files=registration["files"])
        self.persist(uuid4().hex + ".native-reopen.json", {
            "previous_registration": registration_reference, "new_registration": self.native_copies[project]["registration_receipt"],
            "old_session_id": registration["session_id"], "new_session_id": session,
            "exact_path_verified": True, "ready_observation": ready, "project_tree_observation": observed})
        return session

    def close_owned(self, session: str):
        if session not in self.owned_sessions:
            raise CliError("refuse_close_unowned_session")
        rows = [row for row in self.sessions() if row.get("sessionId") == session]
        if (len(rows) != 1 or rows[0].get("origin") != "cli" or
                rows[0].get("headless") is not self.headless_sessions):
            raise CliError("refuse_close_changed_session")
        result = self._execute(["session", "close", "--session", session, "--destroy", "true"], "close_owned_session")
        if result.get("value") is False or result.get("value") is None:
            raise CliError("owned_session_close_not_confirmed")
        after = [row for row in self.sessions() if row.get("sessionId") == session and
                 row.get("status") != "closed" and row.get("closed") is not True]
        if after:
            raise CliError("owned_session_still_live_after_close")
        self.owned_sessions.remove(session)
        self.ownership_receipts.pop(session, None)
        self.cleanup_only_sessions.discard(session)
        return result

    def action_source(self, name: str):
        if name not in ACTION_FIELDS:
            raise CliError("runtime_action_not_allowlisted")
        names = (["schematic_import_validation", name] if name == "verify_imported_board" else [name])
        pieces = []
        for item in names:
            path = ACTIONS / (item + ".js")
            _not_linked(path)
            raw = path.read_bytes()
            record = self.manifest[item]
            if len(raw) != record["size"] or hashlib.sha256(raw).hexdigest() != record["sha256"]:
                raise CliError("fixed_action_hash_mismatch")
            pieces.append(raw)
        raw = b"\n".join(pieces)
        if not 0 < len(raw) <= 256 * 1024:
            raise CliError("fixed_action_size_invalid")
        raw.decode("utf-8-sig")
        return raw, hashlib.sha256(raw).hexdigest()

    def import_pinned_archive(self, session: str, source: Path, expected_sha256: str,
                              destination: Path, *, allow_write: bool = False):
        """Construct the official File from hash-checked data when filesystem reads fail.

        The data prefix is only a JSON-encoded Base64 constant. The executable
        suffix is still a manifest-pinned action; no caller code is accepted.
        """
        import base64
        if allow_write is not True or not isinstance(session, str) or not SESSION.fullmatch(session):
            raise CliError("pinned_import_explicit_write_required")
        workspace = self.workspace
        source, destination = source.absolute(), destination.absolute()
        _not_linked(source)
        _not_linked(destination)
        allowed_sources = {workspace / "local/g0/source-project.epro2", workspace / "local/g0/exported-cloud-g0.epro2"}
        if (source not in allowed_sources or destination != self.native_root or destination.exists()):
            raise CliError("pinned_import_target_not_fresh")
        with source.open("rb") as stream:
            data = stream.read(100 * 1024 * 1024 + 1)
        if (not isinstance(expected_sha256, str) or not re.fullmatch(r"[0-9a-f]{64}", expected_sha256)
                or not 0 < len(data) <= 100 * 1024 * 1024
                or hashlib.sha256(data).hexdigest() != expected_sha256):
            raise CliError("pinned_import_archive_hash_mismatch")
        template, template_sha = self.action_source("import_archive_bytes")
        prefix = "const __PINNED_ARCHIVE_B64__=" + json.dumps(base64.b64encode(data).decode("ascii")) + ";\n"
        staged = prefix.encode("ascii") + template
        if len(staged) > MAX_CODE_BYTES:
            raise CliError("pinned_archive_exceeds_cli_code_limit")
        self._require_owned_blank_local(session)
        script = self.directory / (uuid4().hex + ".pinned-import.js")
        with script.open("xb") as stream:
            stream.write(staged)
        arguments = {"source_path": str(source), "project_directory": str(destination),
                     "expected_source_sha256": expected_sha256, "expected_source_size": len(data)}
        fence = self._reserve_write(destination, action="import_pinned_archive", source_sha256=expected_sha256,
                                    project=None, arguments=arguments)
        envelope = self._execute(["invoke", "--session", session, "--ext-uuid", "eda", "--code-file", str(script),
                                  "--args", json.dumps(arguments, separators=(",", ":")),
                                  "--timeout", str(int(self.timeout * 1000))], "import_pinned_archive",
                                 evidence={"action_sha256": hashlib.sha256(staged).hexdigest(),
                                           "reviewed_template_sha256": template_sha,
                                           "archive_sha256": expected_sha256, "archive_size": len(data),
                                           "session_id": session, "local_only_requested": True})
        value = envelope["value"]
        if not isinstance(value, dict) or value.get("ok") is not True:
            raise CliError("runtime_business_result_not_confirmed", response=envelope)
        self._register_import(value, session, expected_sha256, destination)
        self._confirm_write(fence, value, self.native_copies[value["project_uuid"]]["registration_receipt"])
        return value

    def import_chunked_archive(self, session: str, source: Path, expected_sha256: str,
                               destination: Path, *, allow_write: bool = False):
        """Upload fixed JSON constants, then import the verified archive once.

        The resource fence is reserved before uploading. A transport error,
        invalid acknowledgement or failed import leaves the outcome unknown;
        neither chunks nor the commit are retried after any such result.
        """
        if allow_write is not True or not isinstance(session, str) or not SESSION.fullmatch(session):
            raise CliError("chunked_import_explicit_write_required")
        if not isinstance(source, Path) or not isinstance(destination, Path):
            raise CliError("chunked_import_target_not_fresh")
        source, destination = source.absolute(), destination.absolute()
        _not_linked(source)
        _not_linked(destination)
        allowed_sources = {self.workspace / "local/g0/source-project.epro2",
                           self.workspace / "local/g0/exported-cloud-g0.epro2"}
        if (source not in allowed_sources or destination != self.native_root or
                destination.exists()):
            raise CliError("chunked_import_target_not_fresh")
        try:
            with source.open("rb") as stream:
                data = stream.read(MAX_ARCHIVE_BYTES + 1)
        except OSError:
            raise CliError("chunked_import_archive_unreadable") from None
        if (not isinstance(expected_sha256, str) or not re.fullmatch(r"[0-9a-f]{64}", expected_sha256) or
                not 0 < len(data) <= MAX_ARCHIVE_BYTES or hashlib.sha256(data).hexdigest() != expected_sha256):
            raise CliError("chunked_import_archive_hash_mismatch")
        stage_template, stage_sha = self.action_source("stage_archive_upload")
        commit_source, commit_sha = self.action_source("import_staged_archive")
        # Hash pinning both actions precedes the first fence or remote upload.
        self._require_owned_blank_local(session)
        transfer_id = uuid4().hex
        arguments = {"transfer_id": transfer_id, "source_path": str(source),
                     "project_directory": str(destination), "expected_source_sha256": expected_sha256,
                     "expected_source_size": len(data)}
        fence = self._reserve_write(destination, action="import_chunked_archive", source_sha256=expected_sha256,
                                    project=None, arguments=arguments)
        started = self.persist(transfer_id + ".upload-start.json", {
            "schema_version": "pcb-agent-archive-upload/1", "session_id": session,
            "arguments": arguments, "fence": fence, "started_at": _now(), "automatic_retry": False,
            "stage_template_sha256": stage_sha, "commit_action_sha256": commit_sha})
        chunks = []
        for offset in range(0, len(data), UPLOAD_CHUNK_BYTES):
            block = data[offset:offset + UPLOAD_CHUNK_BYTES]
            chunk_sha = hashlib.sha256(block).hexdigest()
            chunk_args = {"expected_source_sha256": expected_sha256, "expected_source_size": len(data),
                          "transfer_id": transfer_id, "offset": offset, "chunk_sha256": chunk_sha,
                          "chunk_base64": base64.b64encode(block).decode("ascii")}
            # Only JSON data is prefixed; executable bytes remain manifest-pinned.
            prefix = "const __PINNED_UPLOAD_ARGS__=" + json.dumps(
                chunk_args, ensure_ascii=True, allow_nan=False, separators=(",", ":")) + ";\n"
            staged = prefix.encode("ascii") + stage_template
            if len(staged) > MAX_CODE_BYTES:
                raise CliError("chunked_archive_script_exceeds_cli_code_limit")
            script = self.directory / (uuid4().hex + ".upload-chunk.js")
            _not_linked(script)
            with script.open("xb") as stream:
                stream.write(staged)
                stream.flush()
                os.fsync(stream.fileno())
            evidence = {"action_sha256": hashlib.sha256(staged).hexdigest(),
                        "reviewed_template_sha256": stage_sha, "archive_sha256": expected_sha256,
                        "archive_size": len(data), "transfer_id": transfer_id, "offset": offset,
                        "chunk_size": len(block), "chunk_sha256": chunk_sha,
                        "session_id": session, "upload_start_receipt": started, "automatic_retry": False}
            envelope = self._execute([
                "invoke", "--session", session, "--ext-uuid", "eda", "--code-file", str(script),
                "--args", "{}", "--timeout", str(int(self.timeout * 1000))],
                "stage_archive_upload", evidence=evidence)
            value = envelope["value"]
            if not isinstance(value, dict) or value.get("ok") is not True:
                raise CliError("runtime_business_result_not_confirmed", response=envelope)
            if (value.get("transfer_id") != transfer_id or value.get("source_sha256") != expected_sha256 or
                    type(value.get("bytes_received")) is not int or value["bytes_received"] != offset + len(block) or
                    value.get("chunk_sha256") != chunk_sha or type(value.get("source_size")) is not int or
                    value["source_size"] != len(data) or
                    value.get("status") != ("ready" if offset + len(block) == len(data) else "staging")):
                raise CliError("chunked_archive_acknowledgement_mismatch", response=envelope)
            chunks.append(self.persist(transfer_id + f".chunk-{offset:08d}.json", {
                "schema_version": "pcb-agent-archive-upload-chunk/1", **evidence,
                "bytes_received": value["bytes_received"], "business_result": value, "confirmed_at": _now()}))
        # Upload cannot authorize a commit if the session or desktop mode drifted.
        self._require_owned_blank_local(session)
        _not_linked(destination)
        if destination.exists():
            raise CliError("chunked_import_target_changed_during_upload")
        ready = self.persist(transfer_id + ".upload-ready.json", {
            "schema_version": "pcb-agent-archive-upload-ready/1", "upload_start_receipt": started,
            "archive_sha256": expected_sha256, "archive_size": len(data),
            "chunk_receipts": chunks, "transfer_id": transfer_id, "automatic_retry": False})
        script = self.directory / (uuid4().hex + ".import-staged.js")
        _not_linked(script)
        with script.open("xb") as stream:
            stream.write(commit_source)
            stream.flush()
            os.fsync(stream.fileno())
        envelope = self._execute([
            "invoke", "--session", session, "--ext-uuid", "eda", "--code-file", str(script),
            "--args", json.dumps(arguments, ensure_ascii=True, separators=(",", ":")),
            "--timeout", str(int(self.timeout * 1000))], "import_staged_archive",
            evidence={"action_sha256": commit_sha, "archive_sha256": expected_sha256, "archive_size": len(data),
                      "transfer_id": transfer_id, "session_id": session, "upload_ready_receipt": ready,
                      "local_only_requested": True, "automatic_retry": False})
        value = envelope["value"]
        if not isinstance(value, dict) or value.get("ok") is not True:
            raise CliError("runtime_business_result_not_confirmed", response=envelope)
        if (value.get("source_sha256") != expected_sha256 or type(value.get("source_size")) is not int or
                value["source_size"] != len(data) or value.get("transfer_id") != transfer_id or
                value.get("local_only") is not True or value.get("cloud_upload") is not False or
                not isinstance(value.get("project_directory"), str) or
                not self._same_resolved_path(value["project_directory"], destination)):
            raise CliError("chunked_archive_commit_identity_mismatch", response=envelope)
        self._register_import(value, session, expected_sha256, destination)
        registration = self.native_copies[value["project_uuid"]]["registration_receipt"]
        self._confirm_write(fence, value, registration)
        self.persist(transfer_id + ".upload-completed.json", {
            "schema_version": "pcb-agent-archive-upload-completion/1", "upload_ready_receipt": ready,
            "registration_receipt": registration, "fence": fence, "completed_at": _now()})
        return value

    def invoke(self, name: str, session: str, arguments: dict, *, allow_save: bool = False,
               allow_write: bool = False, allow_drc: bool = False,
               allow_read_only_failure: bool = False):
        if isinstance(session, str) and session in self.cleanup_only_sessions:
            raise CliError("owned_session_cleanup_only")
        if not isinstance(name, str) or not isinstance(session, str) or not SESSION.fullmatch(session):
            raise CliError("invalid_runtime_session")
        if not isinstance(arguments, dict) or name not in ACTION_FIELDS or set(arguments) - ACTION_FIELDS[name]:
            raise CliError("runtime_action_arguments_not_allowlisted")
        if name == "import_archive_bytes":
            raise CliError("pinned_archive_requires_dedicated_entry")
        if name in {"stage_archive_upload", "import_staged_archive"}:
            raise CliError("chunked_archive_requires_dedicated_entry")
        if name in {"verify_imported_board", "save_native_project"} and allow_save is not True:
            raise CliError("native_save_opt_in_required")
        if name in {"import_local_epro2", "create_board_from_schematic"} and allow_write is not True:
            raise CliError("native_write_opt_in_required")
        if arguments.get("run") is True and allow_drc is not True:
            raise CliError("native_drc_opt_in_required")
        if name in {"import_local_epro2"}:
            raise CliError("archive_import_requires_dedicated_entry")
        required = ACTION_FIELDS[name] - OPTIONAL_FIELDS.get(name, set())
        if required - set(arguments):
            raise CliError("runtime_action_required_arguments_missing")
        for key, value in arguments.items():
            if key.endswith("_uuid") and (not isinstance(value, str) or not IDENTITY.fullmatch(value)):
                raise CliError("invalid_runtime_target_identity")
            if key.endswith("_name") and (not isinstance(value, str) or not 0 < len(value) <= 256):
                raise CliError("invalid_runtime_target_name")
            if (key.endswith("_sha256") and
                    not (name == "download_project_archive" and key == "expected_archive_sha256" and value is None) and
                    (not isinstance(value, str) or not re.fullmatch(r"[0-9a-f]{64}", value))):
                raise CliError("invalid_runtime_target_hash")
        if name == "save_native_project" and arguments["expected_document_uuid"] != arguments["pcb_uuid"]:
            raise CliError("native_save_document_identity_mismatch")
        if name == "download_project_archive":
            if not isinstance(arguments["transfer_id"], str) or not re.fullmatch(r"[0-9a-f]{32}", arguments["transfer_id"]):
                raise CliError("invalid_runtime_archive_transfer_id")
            offset, expected_hash = arguments["offset"], arguments["expected_archive_sha256"]
            if type(offset) is not int or not 0 <= offset <= MAX_ARCHIVE_BYTES:
                raise CliError("invalid_runtime_archive_offset")
            if expected_hash is None:
                if offset != 0:
                    raise CliError("runtime_archive_hash_required_after_prepare")
            elif not isinstance(expected_hash, str) or not re.fullmatch(r"[0-9a-f]{64}", expected_hash):
                raise CliError("invalid_runtime_target_hash")
        if "run" in arguments and type(arguments["run"]) is not bool:
            raise CliError("invalid_runtime_drc_run")
        if name == "export_project_archive":
            if type(arguments["use_save_dialog"]) is not bool:
                raise CliError("invalid_runtime_export_dialog_flag")
            output = arguments["output_path"]
            if not isinstance(output, str) or not output or "\x00" in output:
                raise CliError("invalid_runtime_export_output_path")
            path = Path(output)
            if path != self.workspace / "local/g0/exported-cloud-g0.epro2":
                raise CliError("runtime_export_output_path_not_allowlisted")
            _not_linked(path)
            if path.exists():
                raise CliError("runtime_export_output_already_exists")
        if name == "create_board_from_schematic":
            if any(type(arguments[key]) is not int or not 0 < arguments[key] <= maximum for key, maximum in (
                    ("expected_component_count", 1000), ("expected_schematic_component_count", 1000),
                    ("expected_pin_count", 100000))):
                raise CliError("invalid_runtime_expected_inventory")
        writes = name in WRITE_ACTIONS or name == "inspect_drc" and arguments.get("run") is True
        if writes:
            self._require_registered_copy(session, arguments.get("expected_project_uuid"))
        arg_bytes = json.dumps(arguments, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode("utf-8")
        if len(arg_bytes) > 32768:
            raise CliError("runtime_arguments_too_large")
        source, digest = self.action_source(name)
        source_path = self.directory / (uuid4().hex + ".fixed.js")
        with source_path.open("xb") as stream:
            stream.write(source)
        fence, before_save = None, None
        if writes:
            registration = self.native_copies[arguments["expected_project_uuid"]]
            if name == "save_native_project":
                before_save = self.persist(uuid4().hex + ".native-save-before.json", {
                    "schema_version": "pcb-agent-native-save-before/1", "session_id": session,
                    "project_uuid": arguments["expected_project_uuid"], "action_sha256": digest,
                    "registration_receipt": registration["registration_receipt"],
                    "files": registration["files"], "captured_at": _now()})
            fence = self._reserve_write(Path(registration["native_root"]), action=name,
                                        source_sha256=registration["source_archive_sha256"],
                                        project=arguments["expected_project_uuid"], arguments=arguments)
        envelope = self._execute(["invoke", "--session", session, "--ext-uuid", "eda",
                                  "--code-file", str(source_path), "--args", arg_bytes.decode("utf-8"),
                                  "--timeout", str(int(self.timeout * 1000))], name,
                                 evidence={"action_sha256": digest, "session_id": session,
                                           "native_save_requested": name in {"verify_imported_board", "save_native_project"},
                                           **({"before_save_receipt": before_save} if before_save else {})})
        value = envelope["value"]
        if (not isinstance(value, dict) or value.get("ok") is not True) and not (
                allow_read_only_failure and name in {"inspect_environment", "inspect_project"}
                and isinstance(value, dict)):
            raise CliError("runtime_business_result_not_confirmed", response=envelope)
        after_save = None
        if name == "save_native_project":
            registration = self.native_copies[arguments["expected_project_uuid"]]
            files = self._native_manifest(Path(registration["native_root"]))
            after_save = self.persist(uuid4().hex + ".native-save-after.json", {
                "schema_version": "pcb-agent-native-save-after/1", "session_id": session,
                "project_uuid": arguments["expected_project_uuid"], "before_save_receipt": before_save,
                "files": files, "manifest_unchanged": files == registration["files"],
                "business_result": value, "captured_at": _now()})
            if (value.get("status") != "pcb_save_returned_true" or
                    value.get("project_uuid") != arguments["expected_project_uuid"] or
                    value.get("pcb_uuid") != arguments["pcb_uuid"] or
                    value.get("native_save_dispatched") is not True or value.get("native_save_returned") is not True or
                    value.get("source_unchanged") is not True or value.get("geometry_mutation_requested") is not False or
                    value.get("design_geometry_mutated") is not False or
                    not isinstance(value.get("source_check"), dict) or value["source_check"].get("design_source_match") is not True):
                raise CliError("native_save_result_not_confirmed_outcome_unknown", response=envelope)
            # This first integration permits no disk-byte changes, including
            # DOCHEAD header fields. A broader semantic allowance needs independent
            # per-file evidence; PCB-source equality alone cannot grant it.
            if files != registration["files"]:
                raise CliError("native_save_manifest_changed_outcome_unknown", response=envelope)
            self._require_registered_copy(session, arguments["expected_project_uuid"])
        if writes:
            old = self.native_copies[arguments["expected_project_uuid"]]
            try:
                self._register_import({**old["import_business_result"], "last_confirmed_write": name,
                                       **({"native_save_before": before_save, "native_save_after": after_save} if before_save else {})}, session,
                                      old["source_archive_sha256"], Path(old["native_root"]),
                                      expected_files=old["files"] if name == "save_native_project" else None)
            except CliError as exc:
                if name == "save_native_project" and exc.code == "native_registration_manifest_changed_outcome_unknown":
                    raise CliError("native_save_manifest_changed_outcome_unknown") from None
                raise
            self._confirm_write(fence, value, self.native_copies[arguments["expected_project_uuid"]]["registration_receipt"])
        return value
