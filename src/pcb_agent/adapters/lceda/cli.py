"""Bounded, shell-free access to official read-only CLI commands.

No arbitrary command, JavaScript, account setting or design write is exposed.
Returned values may contain private identities and belong in local evidence.
"""
from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor, as_completed
import json
import math
from pathlib import Path
import re
import shutil
import subprocess
import threading
from typing import Any


MAX_OUTPUT_BYTES = 2 * 1024 * 1024
IDENTIFIER = re.compile(r"[A-Za-z_][A-Za-z0-9_]{0,127}")
SESSION_ID = re.compile(r"[A-Za-z0-9][A-Za-z0-9._:-]{0,127}")
PCB_AGENT_EXTENSION_UUID = "fc2772281b9343f9ad5a1fdcf366c810"
MAX_DIAGNOSTIC_SESSIONS = 8
G1_CAPABILITY_QUERIES = (
    ("pcb_stackup_read", "PCB_Layer", "getStackup"),
    ("pcb_net_length_read", "PCB_Net", "getNetLength"),
    ("schematic_bom_export", "SCH_ManufactureData", "getBomFile"),
    ("pcb_bom_export", "PCB_ManufactureData", "getBomFile"),
    ("pcb_netlist_export", "PCB_ManufactureData", "getNetlistFile"),
    ("schematic_source_component_get", "SCH_SourcePrimitiveComponent", "get"),
)


class CliError(RuntimeError):
    """Stable error category without copying raw CLI output into exceptions."""

    def __init__(self, code: str, *, response: dict | None = None, exit_code: int | None = None):
        self.code = code
        self.response = response
        self.exit_code = exit_code
        super().__init__(code)


def _unique_object(pairs):
    value = {}
    for key, item in pairs:
        if key in value:
            raise CliError("duplicate_json_key")
        value[key] = item
    return value


def _reject_constant(_value):
    raise CliError("nonfinite_json_constant")


def parse_envelope(raw: bytes) -> dict[str, Any]:
    if not raw or len(raw) > MAX_OUTPUT_BYTES:
        raise CliError("invalid_output_size")
    try:
        value = json.loads(raw.decode("utf-8-sig"), object_pairs_hook=_unique_object, parse_constant=_reject_constant)
    except (UnicodeError, ValueError, RecursionError):
        raise CliError("invalid_json_envelope") from None
    if not isinstance(value, dict) or type(value.get("ok")) is not bool:
        raise CliError("missing_boolean_ok")
    stack = [(value, 0)]
    count = 0
    while stack:
        item, depth = stack.pop()
        count += 1
        if depth > 64 or count > 100_000:
            raise CliError("json_structure_limit_exceeded")
        if isinstance(item, float) and not math.isfinite(item):
            raise CliError("nonfinite_json_number")
        if isinstance(item, dict):
            stack.extend((child, depth + 1) for child in item.values())
        elif isinstance(item, list):
            stack.extend((child, depth + 1) for child in item)
    if value["ok"] is not True:
        raise CliError("cli_reported_failure", response=value)
    if "value" not in value:
        raise CliError("missing_business_value")
    return value


def parse_help_text(raw: bytes) -> dict[str, Any]:
    """Parse the installed CLI's bounded, human-readable ``--help`` output."""
    if not raw or len(raw) > MAX_OUTPUT_BYTES:
        raise CliError("invalid_help_output")
    try:
        text = raw.decode("utf-8-sig")
    except UnicodeError:
        raise CliError("invalid_help_output") from None
    lines = text.splitlines()
    first_line = next((line.strip() for line in lines if line.strip()), "")
    if not first_line or not text.strip():
        raise CliError("invalid_help_output")
    return {"ok": True, "value": {"format": "text", "first_line": first_line, "text": text}}


class OfficialCli:
    def __init__(self, executable: str | Path | None = None, timeout: float = 30):
        resolved = str(executable) if executable else (shutil.which("lceda-pro") or shutil.which("easyeda-pro"))
        if not resolved or any(char in resolved for char in "\x00\r\n"):
            raise CliError("official_executable_required")
        if Path(resolved).suffix.casefold() in {".cmd", ".bat", ".ps1", ".sh"}:
            raise CliError("shell_wrapper_not_supported")
        if type(timeout) not in {int, float} or not math.isfinite(timeout) or not 0 < timeout <= 120:
            raise CliError("invalid_timeout")
        self.executable = resolved
        self.timeout = float(timeout)

    def _run_readonly(self, arguments: list[str]) -> dict[str, Any]:
        fixed = arguments in (["--help"], ["doctor"], ["session", "list"], ["mode", "query"])
        documentation = arguments[:2] in (["doc", "api"], ["doc", "format"])
        functions = len(arguments) == 3 and arguments[:2] == ["functions", "--session"] and \
            isinstance(arguments[2], str) and SESSION_ID.fullmatch(arguments[2]) is not None
        if not (fixed or documentation or functions):
            raise CliError("command_not_allowlisted")
        try:
            process = subprocess.Popen([self.executable, *arguments], shell=False, stdin=subprocess.DEVNULL,
                                       stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        except (OSError, ValueError):
            raise CliError("executable_unavailable") from None
        buffers = {"stdout": bytearray(), "stderr": bytearray()}
        size, lock, overflow = [0], threading.Lock(), threading.Event()

        def consume(name, pipe):
            try:
                while True:
                    chunk = pipe.read(65536)
                    if not chunk:
                        break
                    with lock:
                        size[0] += len(chunk)
                        if size[0] > MAX_OUTPUT_BYTES:
                            overflow.set()
                        else:
                            buffers[name].extend(chunk)
                    if overflow.is_set():
                        process.kill()
                        break
            except (OSError, ValueError):
                pass

        readers = [threading.Thread(target=consume, args=(name, pipe), daemon=True)
                   for name, pipe in (("stdout", process.stdout), ("stderr", process.stderr))]
        for reader in readers:
            reader.start()
        try:
            status = process.wait(timeout=self.timeout)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait(timeout=3)
            raise CliError("cli_timeout") from None
        finally:
            for reader in readers:
                reader.join(timeout=1)
            if not any(reader.is_alive() for reader in readers):
                process.stdout.close()
                process.stderr.close()
        if any(reader.is_alive() for reader in readers):
            raise CliError("output_stream_incomplete")
        if overflow.is_set():
            raise CliError("output_limit_exceeded")
        try:
            response = parse_help_text(bytes(buffers["stdout"])) if arguments == ["--help"] \
                else parse_envelope(bytes(buffers["stdout"]))
        except CliError as exc:
            exc.exit_code = status
            raise
        if status != 0:
            raise CliError("nonzero_cli_exit", response=response, exit_code=status)
        return response

    def doctor(self) -> dict[str, Any]:
        return self._run_readonly(["doctor"])

    def run_mode(self) -> str:
        value = self._run_readonly(["mode", "query"]).get("value")
        mode = value.get("mode") if isinstance(value, dict) else None
        normalized = mode.casefold() if isinstance(mode, str) else ""
        return normalized if normalized in {"online", "half_offline", "offline"} else "unknown"

    def read_only_status(self) -> dict[str, Any]:
        """Return only bounded client health facts; omit endpoint and session paths."""
        value = self.doctor().get("value")
        if not isinstance(value, dict) or type(value.get("connected")) is not bool \
                or type(value.get("versionMatch")) is not bool:
            raise CliError("invalid_doctor_status")
        bridge_version = value.get("bridgeVersion")
        if bridge_version is not None and (not isinstance(bridge_version, str)
                                           or not re.fullmatch(r"[A-Za-z0-9._+-]{1,128}", bridge_version)):
            raise CliError("invalid_doctor_status")
        help_value = self.help().get("value")
        first_line = help_value.get("first_line") if isinstance(help_value, dict) else None
        version_match = re.fullmatch(r"(?:JLCEDA|EasyEDA) Pro ([A-Za-z0-9._+-]{1,128})", first_line or "")
        return {
            "connected": value["connected"],
            "version_match": value["versionMatch"],
            "client_version": version_match.group(1) if version_match else None,
            "bridge_version": bridge_version,
            "mode": self.run_mode(),
        }

    def help(self) -> dict[str, Any]:
        return self._run_readonly(["--help"])

    def sessions(self) -> dict[str, Any]:
        return self._run_readonly(["session", "list"])

    def read_only_sessions_value(self) -> list[dict[str, Any]]:
        value = self.sessions()["value"]
        if not isinstance(value, list) or any(not isinstance(row, dict) for row in value):
            raise CliError("invalid_session_business_value")
        return value

    @staticmethod
    def _session_id_argument(value: Any) -> str | None:
        if type(value) is int and value > 0:
            return str(value)
        if isinstance(value, str) and SESSION_ID.fullmatch(value):
            return value
        return None

    def functions_for_session(self, session_id: Any) -> dict[str, Any]:
        argument = self._session_id_argument(session_id)
        if argument is None:
            raise CliError("invalid_session_id")
        return self._run_readonly(["functions", "--session", argument])

    @staticmethod
    def _contains_extension_uuid(value: Any) -> bool:
        pending = [value]
        while pending:
            item = pending.pop()
            if item == PCB_AGENT_EXTENSION_UUID and isinstance(item, str):
                return True
            if isinstance(item, dict):
                if PCB_AGENT_EXTENSION_UUID in item:
                    return True
                pending.extend(item.values())
            elif isinstance(item, list):
                pending.extend(item)
        return False

    @staticmethod
    def _contains_string(value: Any, expected: str) -> bool:
        pending = [value]
        while pending:
            item = pending.pop()
            if item == expected and isinstance(item, str):
                return True
            if isinstance(item, dict):
                pending.extend(item.values())
            elif isinstance(item, list):
                pending.extend(item)
        return False

    def read_only_extension_status(self) -> dict[str, Any]:
        """Summarize whether the CLI sees PCB-Agent without returning session identities."""
        sessions = self.read_only_sessions_value()
        queryable_sessions = [row for row in sessions if row.get("status") != "closed"]
        inspected = queryable_sessions[:MAX_DIAGNOSTIC_SESSIONS]
        complete = len(queryable_sessions) <= MAX_DIAGNOSTIC_SESSIONS
        failed = False
        callback_shape_ambiguous = False
        recognized = False
        dashboard_callback_registered = False
        requests = []
        for row in inspected:
            session_id = self._session_id_argument(row.get("sessionId"))
            if session_id is None:
                failed = True
                continue
            requests.append(session_id)

        with ThreadPoolExecutor(max_workers=MAX_DIAGNOSTIC_SESSIONS,
                                thread_name_prefix="lceda-readonly-diagnostic") as pool:
            futures = [pool.submit(self.functions_for_session, session_id) for session_id in requests]
            for future in as_completed(futures):
                try:
                    value = future.result().get("value")
                    if not isinstance(value, list):
                        failed = True
                        continue
                    # The CLI returns a list of registration items. Keep the
                    # UUID/callback association within one item: independent
                    # recursive searches across the entire list can combine
                    # PCB-Agent's UUID with another extension's callback.
                    if any(not isinstance(item, dict) for item in value):
                        # A non-object entry has no reliable registration-item
                        # boundary, so a complete scan still cannot establish
                        # whether a callback belongs to PCB-Agent.
                        callback_shape_ambiguous = True
                    has_extension = any(self._contains_extension_uuid(item) for item in value)
                    if has_extension:
                        recognized = True
                        if any(
                            isinstance(item, dict) and
                            self._contains_extension_uuid(item) and
                            self._contains_string(item, "openDashboard")
                            for item in value
                        ):
                            dashboard_callback_registered = True
                except Exception:
                    failed = True

        scan_complete = complete and not failed
        return {
            # No queried sessions means registration was not observed either
            # way; a complete empty scan is not evidence of non-installation.
            "recognized": True if recognized else None if failed or not inspected else False,
            "dashboard_callback_registered": (
                dashboard_callback_registered
                if scan_complete and inspected and not callback_shape_ambiguous else None
            ),
            "session_count": len(sessions),
            "inspected_sessions": len(requests),
            "complete": scan_complete,
        }

    def read_only_capability_summary(self) -> dict[str, Any]:
        """Summarize a fixed set of G1 APIs documented by the installed CLI.

        A positive result means only that this CLI's API reference documents
        the method; it is not a runtime call test or write authorization.
        """
        capabilities: dict[str, dict[str, Any]] = {}
        for capability_id, class_name, method_name in G1_CAPABILITY_QUERIES:
            response = self.documentation("api", class_name, method_name)
            value = response.get("value")
            if not isinstance(value, dict) or not isinstance(value.get("title"), str) or \
                    not value["title"].strip():
                raise CliError("invalid_capability_documentation", response=response)
            visibility = value.get("visibility")
            if not isinstance(visibility, str) or not re.fullmatch(r"[a-z_]{1,32}", visibility):
                raise CliError("invalid_capability_documentation", response=response)
            capabilities[capability_id] = {
                "documented": True,
                "visibility": visibility,
            }
        return {
            "schema_version": "jlc-eda-cli-capabilities/1",
            "source": "installed_cli_api_reference",
            "capabilities": capabilities,
        }

    def documentation(self, kind: str, class_name: str, method_name: str | None = None) -> dict[str, Any]:
        if kind not in {"api", "format"} or not IDENTIFIER.fullmatch(class_name):
            raise CliError("invalid_documentation_query")
        args = ["doc", kind, "--class-name", class_name]
        if method_name is not None:
            if kind != "api" or not IDENTIFIER.fullmatch(method_name):
                raise CliError("invalid_documentation_method")
            args += ["--method-name", method_name]
        return self._run_readonly(args)
