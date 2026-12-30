"""Run a locally installed FreeRouting CLI as a bounded SES candidate backend."""
from __future__ import annotations

import asyncio
import base64
import binascii
import hashlib
import os
from pathlib import Path
import tempfile


MAX_ROUTING_FILE_BYTES = 650_000
MAX_PASSES = 2_000
ROUTING_TIMEOUT_SECONDS = 7_200


class FreeRoutingCandidateError(ValueError):
    def __init__(self, code: str) -> None:
        super().__init__(code)
        self.code = code


def _resolve_executable() -> Path:
    configured = os.environ.get("PCB_AGENT_FREEROUTING_EXECUTABLE")
    if configured:
        try:
            resolved = Path(configured).expanduser().resolve(strict=True)
        except (OSError, RuntimeError):
            raise FreeRoutingCandidateError("freerouting_candidate_executable_unavailable") from None
        if resolved.is_file():
            return resolved
        raise FreeRoutingCandidateError("freerouting_candidate_executable_unavailable")
    candidates = []
    if os.name == "nt":
        local_app_data = os.environ.get("LOCALAPPDATA")
        if local_app_data:
            candidates.extend((
                Path(local_app_data) / "freerouting" / "app" / "freerouting.exe",
                Path(local_app_data) / "freerouting" / "freerouting.exe",
            ))
    for candidate in candidates:
        try:
            resolved = candidate.resolve(strict=True)
        except (OSError, RuntimeError):
            continue
        if resolved.is_file():
            return resolved
    raise FreeRoutingCandidateError("freerouting_candidate_executable_unavailable")


def _decode_dsn(value: object) -> bytes:
    if not isinstance(value, str) or not value or len(value) > MAX_ROUTING_FILE_BYTES * 4 // 3 + 8:
        raise FreeRoutingCandidateError("freerouting_candidate_input_invalid")
    try:
        data = base64.b64decode(value, validate=True)
        text = data.decode("utf-8-sig")
    except (binascii.Error, UnicodeError, ValueError):
        raise FreeRoutingCandidateError("freerouting_candidate_input_invalid") from None
    if len(data) > MAX_ROUTING_FILE_BYTES:
        raise FreeRoutingCandidateError("freerouting_candidate_payload_limit_exceeded")
    if not text.lstrip().startswith("(pcb"):
        raise FreeRoutingCandidateError("freerouting_candidate_input_invalid")
    return data


def _complete_specctra_session(data: bytes) -> bool:
    try:
        text = data.decode("utf-8-sig")
    except UnicodeError:
        return False
    if not text.lstrip().startswith("(session"):
        return False
    depth = 0
    in_string = False
    escaped = False
    in_comment = False
    root_closed = False
    has_routes = False
    index = 0
    while index < len(text):
        character = text[index]
        if in_comment:
            if character in "\r\n":
                in_comment = False
            index += 1
            continue
        if in_string:
            if escaped:
                escaped = False
            elif character == "\\":
                escaped = True
            elif character == '"':
                in_string = False
            index += 1
            continue
        if character == ";":
            in_comment = True
            index += 1
            continue
        if character == '"':
            if root_closed:
                return False
            in_string = True
            index += 1
            continue
        if root_closed and not character.isspace():
            return False
        if character == "(":
            depth += 1
            if depth == 1:
                cursor = index + 1
                while cursor < len(text) and text[cursor].isspace():
                    cursor += 1
                token_end = cursor
                while token_end < len(text) and not text[token_end].isspace() and text[token_end] not in "()":
                    token_end += 1
                if text[cursor:token_end] != "session":
                    return False
            elif depth == 2:
                cursor = index + 1
                while cursor < len(text) and text[cursor].isspace():
                    cursor += 1
                token_end = cursor
                while token_end < len(text) and not text[token_end].isspace() and text[token_end] not in "()":
                    token_end += 1
                has_routes = has_routes or text[cursor:token_end] == "routes"
        elif character == ")":
            depth -= 1
            if depth < 0:
                return False
            if depth == 0:
                root_closed = True
        index += 1
    return depth == 0 and root_closed and not in_string and has_routes


async def generate_candidate(value: object) -> dict:
    if (not isinstance(value, dict) or set(value) != {"dsn_base64", "max_passes"} or
            type(value.get("max_passes")) is not int or
            not 1 <= value["max_passes"] <= MAX_PASSES):
        raise FreeRoutingCandidateError("freerouting_candidate_input_invalid")
    dsn = _decode_dsn(value.get("dsn_base64"))
    executable = _resolve_executable()
    with tempfile.TemporaryDirectory(prefix="pcb-agent-freerouting-") as temporary_directory:
        temporary = Path(temporary_directory)
        input_path = temporary / "board.dsn"
        output_path = temporary / "candidate.ses"
        try:
            input_path.write_bytes(dsn)
        except OSError:
            raise FreeRoutingCandidateError("freerouting_candidate_staging_failed") from None
        command = [
            str(executable),
            "-de", str(input_path),
            "-do", str(output_path),
            "--gui.enabled=false",
            "--usage_and_diagnostic_data.disable_analytics=true",
            f"--router.autorouter.max_passes={value['max_passes']}",
        ]
        environment_names = {
            "APPDATA", "HOME", "LOCALAPPDATA", "PATH", "PROGRAMDATA",
            "SYSTEMROOT", "TEMP", "TMP", "USERPROFILE", "WINDIR",
        }
        environment = {
            key: value for key, value in os.environ.items() if key.upper() in environment_names
        }
        for key in ("APPDATA", "HOME", "LOCALAPPDATA", "TEMP", "TMP", "USERPROFILE"):
            environment[key] = str(temporary)
        environment["FREEROUTING__USAGE_AND_DIAGNOSTIC_DATA__DISABLE_ANALYTICS"] = "true"
        options = {
            "cwd": str(temporary),
            "stdin": asyncio.subprocess.DEVNULL,
            "stdout": asyncio.subprocess.DEVNULL,
            "stderr": asyncio.subprocess.DEVNULL,
            "env": environment,
        }
        if os.name == "nt":
            options["creationflags"] = 0x08000000
        try:
            process = await asyncio.create_subprocess_exec(*command, **options)
        except (OSError, ValueError):
            raise FreeRoutingCandidateError("freerouting_candidate_executable_unavailable") from None
        try:
            return_code = await asyncio.wait_for(process.wait(), timeout=ROUTING_TIMEOUT_SECONDS)
        except asyncio.TimeoutError:
            try:
                if process.returncode is None:
                    process.kill()
                    await process.wait()
            except (OSError, ProcessLookupError):
                pass
            raise FreeRoutingCandidateError("freerouting_candidate_timeout") from None
        except asyncio.CancelledError:
            try:
                if process.returncode is None:
                    process.kill()
                    await process.wait()
            except (OSError, ProcessLookupError):
                pass
            raise
        if (return_code != 0 or output_path.is_symlink() or not output_path.is_file() or
                output_path.resolve().parent != temporary.resolve()):
            raise FreeRoutingCandidateError("freerouting_candidate_engine_failed")
        try:
            output_size = output_path.stat().st_size
            if output_size < 1 or output_size > MAX_ROUTING_FILE_BYTES:
                raise FreeRoutingCandidateError("freerouting_candidate_payload_limit_exceeded")
            ses = output_path.read_bytes()
            if len(ses) != output_size:
                raise FreeRoutingCandidateError("freerouting_candidate_output_invalid")
        except OSError:
            raise FreeRoutingCandidateError("freerouting_candidate_engine_failed") from None
    if not _complete_specctra_session(ses):
        raise FreeRoutingCandidateError("freerouting_candidate_output_invalid")
    return {
        "schema": "pcb-agent-freerouting-candidate/1",
        "status": "candidate_ready",
        "algorithm": "freerouting_local_cli",
        "engine_version": "unknown",
        "input_dsn_sha256": hashlib.sha256(dsn).hexdigest(),
        "output_ses_sha256": hashlib.sha256(ses).hexdigest(),
        "input_bytes": len(dsn),
        "output_bytes": len(ses),
        "max_passes": value["max_passes"],
        "ses_base64": base64.b64encode(ses).decode("ascii"),
        "analytics_disable_requested": True,
        "independent_verification": "not_performed",
        "native_drc": "not_performed",
        "eda_written": False,
    }
