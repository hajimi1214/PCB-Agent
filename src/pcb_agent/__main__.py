"""Small command line surface for G0 evidence and native declaration checking."""
from __future__ import annotations

import argparse
import csv
from datetime import datetime, timezone
import hashlib
import io
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys

from pcb_agent.adapters.lceda.cli import (
    MAX_OUTPUT_BYTES, PCB_AGENT_EXTENSION_UUID,
    CliError, OfficialCli, parse_envelope,
)
from pcb_agent.adapters.lceda.runtime import FixedRuntime
from pcb_agent.adapters.lceda.g0_capture import (
    CaptureError, cli_audit_receipt, compare_capture, read_json_artifact,
    read_replay_reference, validate_comparison_input,
)
from pcb_agent.adapters.lceda.g0_runner import G0RunnerError, capture_g0
from pcb_agent.core.geometry import GeometryError, evaluate_geometry
from pcb_agent.core.placement import PlacementError, optimize_placement
from pcb_agent.core.placement_candidates import generate_placement_candidates
from pcb_agent.core.placement_from_schematic import generate_schematic_placement_candidates
from pcb_agent.core.model import Schematic, from_jsonable
from pcb_agent.core.pcb_ir_v1 import DiagnosticLevel, decode_ir, to_dict, validate_ir
from pcb_agent.core.routing import RoutingError, route_board
from pcb_agent.core.routing_candidates import RoutingCandidatesError, generate_routing_candidates
from pcb_agent.core.route_verifier import verify_route_candidate
from pcb_agent.core.routing_from_ir import RoutingIrError, decode_routing_ir_request, route_board_ir
from pcb_agent.core.routing_retry import decode_routing_retry_request, route_board_ir_with_grid_retries
from pcb_agent.core.autodesign import AutodesignError, run_autodesign
from pcb_agent.core.autodesign_from_ir import (
    AutodesignIrError, build_autodesign_problem, decode_autodesign_ir_request,
)
from pcb_agent.ipc.launcher import (
    analyze_offline_file, kicad_geometry_csv, kicad_inventory_csv, kicad_pad_details_csv,
    pcb_ir_inventory_csv, pcb_ir_measurement_points, read_only_cli_diagnostics,
    pcb_ir_point_distance_input, write_kicad_export_bundle,
)
from pcb_agent.ipc.bom_cost_task import run_bom_cost_task
from pcb_agent.ipc.manufacturing_cost_task import run_manufacturing_cost_task


PCB_AGENT_EXTERNAL_NAMESPACE = "pcbAgent_fc2772281b9343f9ad5a1fdcf366c810"
PCB_AGENT_OPEN_DASHBOARD_CODE = (
    f"return await external.{PCB_AGENT_EXTERNAL_NAMESPACE}.openDashboard();"
)
PANEL_RECOVERY_STEPS = {
    "start_eda": ("start_or_restart_eda", "rerun_panel_check"),
    "open_eda_window": ("open_one_eda_user_window", "rerun_panel_check"),
    "import_extension": (
        "deactivate_old_extension_if_needed", "import_current_version_package",
        "enable_extension", "enable_external_interactions", "restart_eda",
        "rerun_panel_check", "open_panel_if_registered",
    ),
    "check_session": ("open_one_eda_user_window", "rerun_panel_check"),
    "confirm_panel": ("confirm_panel_visible", "keep_not_verified_until_confirmed"),
    "check_panel_status": ("check_extension_runtime_logs", "rerun_panel_check"),
}
PANEL_RECOVERY_COMMANDS = {
    "start_eda": (
        "python -m pcb_agent panel-check --receipt local/panel-check.json",
    ),
    "open_eda_window": (
        "python -m pcb_agent panel-check --receipt local/panel-check.json",
    ),
    "import_extension": (
        "python -m pcb_agent panel-check --receipt local/panel-check.json",
        "python -m pcb_agent open-panel --receipt local/open-panel.json",
        "python -m pcb_agent host-check --receipt local/host-check.json",
    ),
    "check_session": (
        "python -m pcb_agent panel-check --receipt local/panel-check.json",
    ),
    "confirm_panel": (
        "python -m pcb_agent host-check --receipt local/host-check.json",
    ),
    "check_panel_status": (
        "python -m pcb_agent panel-check --receipt local/panel-check.json",
    ),
}


def _linked_path(path: Path) -> bool:
    try:
        attributes = path.lstat().st_file_attributes if os.name == "nt" else 0
    except FileNotFoundError:
        return False
    # is_junction was added in Python 3.12; reparse attributes also protect the
    # supported Python 3.11 Windows runtime from redirected output directories.
    return path.is_symlink() or bool(attributes & getattr(stat, "FILE_ATTRIBUTE_REPARSE_POINT", 0))


def _write_new_local(path: Path, value: dict) -> str:
    # Installed packages may be elsewhere; the invoking workspace owns evidence.
    workspace = Path.cwd().resolve(strict=True)
    local_lexical = workspace / "local"
    local = local_lexical.resolve()
    candidate = Path(os.path.abspath(path if path.is_absolute() else workspace / path))
    if _linked_path(local_lexical) or not candidate.is_relative_to(local_lexical):
        raise ValueError("evidence_must_remain_under_local")
    for parent in (candidate, *candidate.parents):
        if _linked_path(parent):
            raise ValueError("linked_evidence_path")
        if parent == workspace:
            break
    target = candidate.resolve()
    if not target.is_relative_to(local):
        raise ValueError("evidence_resolved_outside_local")
    target.parent.mkdir(parents=True, exist_ok=True)
    encoded = (json.dumps(value, ensure_ascii=False, indent=2, sort_keys=True, allow_nan=False) + "\n").encode()
    with target.open("xb") as stream:
        stream.write(encoded)
        stream.flush()
        os.fsync(stream.fileno())
    return hashlib.sha256(encoded).hexdigest()


def _write_new_local_bytes(path: Path, encoded: bytes) -> str:
    """Write a non-JSON artifact under local/ once, using the same boundary."""
    workspace = Path.cwd().resolve(strict=True)
    local_lexical = workspace / "local"
    local = local_lexical.resolve()
    candidate = Path(os.path.abspath(path if path.is_absolute() else workspace / path))
    if _linked_path(local_lexical) or not candidate.is_relative_to(local_lexical):
        raise ValueError("evidence_must_remain_under_local")
    for parent in (candidate, *candidate.parents):
        if _linked_path(parent):
            raise ValueError("linked_evidence_path")
        if parent == workspace:
            break
    target = candidate.resolve()
    if not target.is_relative_to(local):
        raise ValueError("evidence_resolved_outside_local")
    target.parent.mkdir(parents=True, exist_ok=True)
    with target.open("xb") as stream:
        stream.write(encoded)
        stream.flush()
        os.fsync(stream.fileno())
    return hashlib.sha256(encoded).hexdigest()


def _existing_local_directory(path: Path) -> Path:
    """Resolve an existing local/ output folder without following redirected paths."""
    workspace = Path.cwd().resolve(strict=True)
    local_lexical = workspace / "local"
    local = local_lexical.resolve()
    candidate = Path(os.path.abspath(path if path.is_absolute() else workspace / path))
    if _linked_path(local_lexical) or not candidate.is_relative_to(local_lexical):
        raise ValueError("output_directory_must_remain_under_local")
    for parent in (candidate, *candidate.parents):
        if _linked_path(parent):
            raise ValueError("linked_output_directory")
        if parent == workspace:
            break
    target = candidate.resolve(strict=True)
    if not target.is_relative_to(local) or not target.is_dir():
        raise ValueError("existing_local_output_directory_required")
    return target


def _bom_cost_csv(result: dict) -> bytes:
    def safe(value):
        if isinstance(value, str) and value.lstrip("\t\r ").startswith(("=", "+", "-", "@")):
            return "'" + value
        return value

    output = io.StringIO(newline="")
    writer = csv.writer(output, lineterminator="\r\n")
    writer.writerow(("schema_id", "scenario", "row_type", "reference", "original_part_number",
                     "selected_part_number", "quantity", "currency", "price_status", "unit_price",
                     "total", "source", "updated_at", "reason", "requires_user_confirmation"))
    for scenario_name in ("original", "economic", "stable_supply"):
        scenario = result.get(scenario_name) if isinstance(result, dict) else None
        if not isinstance(scenario, dict):
            continue
        total = scenario.get("total_cost") if isinstance(scenario.get("total_cost"), dict) else {}
        writer.writerow(tuple(safe(value) for value in ("pcb-agent-bom-cost/1", scenario_name, "summary", "", "", "",
                         "", total.get("currency") or "UNKNOWN", total.get("status", "unknown"),
                         "", total.get("total") or "", "", "", total.get("reason") or "",
                         scenario.get("requires_user_confirmation", False))))
        for item in scenario.get("items", ()):
            cost = item.get("cost") if isinstance(item.get("cost"), dict) else {}
            writer.writerow(tuple(safe(value) for value in ("pcb-agent-bom-cost/1", scenario_name, "item", item.get("reference", ""),
                             item.get("original_part_number", ""), item.get("selected_part_number", ""),
                             item.get("quantity", ""), cost.get("currency") or "UNKNOWN",
                             cost.get("status", "unknown"), cost.get("unit_price") or "",
                             cost.get("total") or "", cost.get("source") or "",
                             cost.get("updated_at") or "", item.get("reason") or "",
                             item.get("requires_user_confirmation", False))))
    return output.getvalue().encode("utf-8")


def _validated_point_distance_ir(value: object) -> dict:
    if not isinstance(value, dict):
        raise CaptureError("point_distance_requires_pcb_ir")
    if value.get("schema_id") == "pcb-agent-project-ir/1":
        pcb_ir = value
    elif value.get("schema_version") in {
        "pcb-agent-analysis-report/1", "pcb-agent-offline-analysis/1",
    } and isinstance(value.get("pcb_ir"), dict):
        pcb_ir = value["pcb_ir"]
    else:
        raise CaptureError("point_distance_requires_pcb_ir_or_analysis_report")

    try:
        model = decode_ir(json.dumps(pcb_ir, ensure_ascii=False, allow_nan=False), validate=False)
    except (TypeError, ValueError, RecursionError):
        raise CaptureError("point_distance_pcb_ir_invalid") from None
    if any(item.level == DiagnosticLevel.ERROR for item in validate_ir(model)):
        raise CaptureError("point_distance_pcb_ir_invalid")
    return to_dict(model)


def _parse_measurement_reference(value: str) -> tuple[str, str]:
    primitive_id, separator, endpoint = value.rpartition(":")
    if not separator or not primitive_id or endpoint not in {"start", "end", "center"}:
        raise CaptureError("point_distance_reference_invalid")
    return primitive_id, endpoint


def _pcb_ir_point_distance(input_artifact, board_id: str, point_a_ref: str,
                           point_b_ref: str, recorded_at: str) -> dict:
    pcb_ir = _validated_point_distance_ir(input_artifact.value)
    try:
        model = decode_ir(json.dumps(pcb_ir, ensure_ascii=False, allow_nan=False), validate=False)
    except (TypeError, ValueError, RecursionError):
        raise CaptureError("point_distance_pcb_ir_invalid") from None
    board_matches = [board for board in model.project.boards if board.board_id == board_id]
    if not board_matches:
        raise CaptureError("point_distance_board_not_found")
    if len(board_matches) != 1:
        raise CaptureError("point_distance_board_ambiguous")

    requested = (_parse_measurement_reference(point_a_ref), _parse_measurement_reference(point_b_ref))
    points = pcb_ir_measurement_points(pcb_ir, board_id)
    selected = []
    for primitive_id, endpoint in requested:
        matches = [point for point in points
                   if point["primitive_id"] == primitive_id and point["endpoint"] == endpoint]
        if not matches:
            raise CaptureError("point_distance_reference_unknown_or_unobserved")
        if len(matches) != 1:
            raise CaptureError("point_distance_reference_ambiguous")
        selected.append(matches[0])

    try:
        geometry_input, origin = pcb_ir_point_distance_input(
            pcb_ir, board_id, selected[0]["label"], selected[1]["label"],
        )
        result = evaluate_geometry(geometry_input)
    except GeometryError as error:
        raise CaptureError(f"point_distance_geometry_{error}") from None
    except ValueError:
        raise CaptureError("point_distance_frame_or_unit_mismatch") from None

    return {
        "schema_version": "pcb-agent-offline-analysis/1",
        "recorded_at": recorded_at,
        "analysis": "geometry_point_distance_from_pcb_ir",
        "status": "complete",
        "input_sha256": input_artifact.sha256,
        "input_size": input_artifact.size,
        "eda_access": False,
        "design_writes": 0,
        "input_project_identity_authenticated": False,
        "input": geometry_input,
        "input_origin": origin,
        "result": result,
    }


def _read_comparison_input(path: Path) -> dict:
    return validate_comparison_input(read_json_artifact(path).value)


def _read_reference_receipt(path: Path) -> dict:
    return read_replay_reference(path).value


def _sanitize_observation(action: str, value: object) -> dict:
    """Keep CLI observation useful while excluding native identities and paths."""
    if not isinstance(value, dict):
        return {"status": "unknown", "reason": "observation_value_invalid", "design_writes": 0}
    if value.get("ok") is not True:
        return {"status": value.get("status", "unknown"), "read_only": value.get("read_only", True),
                "reason": value.get("reason", "observation_unavailable"), "design_writes": 0}
    if action == "inspect_environment":
        mode = value.get("runtime_mode") if isinstance(value.get("runtime_mode"), dict) else {}
        caps = value.get("capabilities") if isinstance(value.get("capabilities"), dict) else {}
        return {
            "status": value.get("status", "observed"), "read_only": True,
            "version": value.get("version"), "is_client": value.get("is_client"),
            "is_jlceda_pro": value.get("is_jlceda_pro"),
            "runtime_mode": {key: mode.get(key) for key in ("online", "half_offline", "offline", "status")},
            "current_document_selected": isinstance(value.get("current_document"), dict),
            "capability_count": len(caps), "design_writes": 0,
        }
    boards = value.get("boards") if isinstance(value.get("boards"), list) else []
    pcbs = value.get("pcbs") if isinstance(value.get("pcbs"), list) else []
    schematics = value.get("schematics") if isinstance(value.get("schematics"), list) else []
    return {
        "status": value.get("status", "observed"), "read_only": True,
        "project_selected": isinstance(value.get("project"), dict),
        "current_document_selected": isinstance(value.get("current_document"), dict),
        "board_count": len(boards), "pcb_count": len(pcbs), "schematic_count": len(schematics),
        "design_writes": 0,
    }


def _derive_single_capture_target(value: object) -> dict[str, str]:
    """Derive one complete Board target without exposing its identities."""
    if not isinstance(value, dict) or value.get("ok") is not True:
        raise CaptureError("live_capture_project_unavailable")
    project = value.get("project")
    boards = value.get("boards")
    if not isinstance(project, dict) or not isinstance(project.get("uuid"), str):
        raise CaptureError("live_capture_project_identity_missing")
    if not isinstance(boards, list) or len(boards) != 1:
        raise CaptureError("live_capture_board_ambiguous")
    board = boards[0]
    pcb = board.get("pcb") if isinstance(board, dict) else None
    schematic = board.get("schematic") if isinstance(board, dict) else None
    pages = schematic.get("pages") if isinstance(schematic, dict) else None
    if (not isinstance(board, dict) or not isinstance(board.get("name"), str) or
            not isinstance(pcb, dict) or not isinstance(pcb.get("uuid"), str) or
            not isinstance(schematic, dict) or not isinstance(schematic.get("uuid"), str) or
            not isinstance(pages, list) or len(pages) != 1 or
            not isinstance(pages[0], dict) or not isinstance(pages[0].get("uuid"), str)):
        raise CaptureError("live_capture_target_incomplete")
    return {
        "project_uuid": project["uuid"], "board_name": board["name"],
        "pcb_uuid": pcb["uuid"], "schematic_uuid": schematic["uuid"],
        "page_uuid": pages[0]["uuid"],
    }


def _sanitize_capture_summary(value: object) -> dict:
    """Keep the public capture result useful without exposing private evidence refs."""
    if not isinstance(value, dict):
        raise CaptureError("live_capture_summary_invalid")
    counts = value.get("counts")
    if not isinstance(counts, dict) or any(
            not isinstance(key, str) or type(item) is not int or item < 0
            for key, item in counts.items()):
        raise CaptureError("live_capture_counts_invalid")
    boolean_fields = ("identity_verified", "source_chain_verified",
                      "library_owner_authenticated", "native_save_verified",
                      "independent_reopen_verified")
    if any(type(value.get(key)) is not bool for key in boolean_fields):
        raise CaptureError("live_capture_summary_invalid")
    unresolved_raw = value.get("unresolved_library_getters")
    unresolved = None
    if unresolved_raw is not None:
        keys = {"device", "footprint", "symbol"}
        if (not isinstance(unresolved_raw, dict) or set(unresolved_raw) != keys
                or any(type(unresolved_raw[key]) is not int or unresolved_raw[key] < 0 for key in keys)):
            raise CaptureError("live_capture_library_summary_invalid")
        unresolved = dict(unresolved_raw)
    digest_fields = ("capture_result_sha256", "input_sha256")
    if any(not isinstance(value.get(key), str) or len(value[key]) != 64
           for key in digest_fields):
        raise CaptureError("live_capture_summary_invalid")
    limitations = [
        "固定 CLI 只读声明捕获；不代表嘉立创 EDA 原生插件宿主验收。",
        "未执行设计写入、原生保存或独立会话重开。",
        "本地证据链证明被比较字节的来源关系，不认证当前 EDA 会话身份。",
        "器件库所有权、铜连通、DRC、制造和功能结果不在本次捕获范围内。",
    ]
    summary = {
        "schema_version": "pcb-agent-cli-live-capture-summary/1",
        "status": value.get("status"),
        "comparison_status": value.get("comparison_status"),
        "counts": dict(counts),
        **({"unresolved_library_getters": unresolved} if unresolved is not None else {}),
        **{key: value[key] for key in boolean_fields},
        **{key: value[key] for key in digest_fields},
        "limitations": limitations,
        "design_writes": 0,
        "eda_access": True,
    }
    if not isinstance(summary["status"], str) or not isinstance(summary["comparison_status"], str):
        raise CaptureError("live_capture_summary_invalid")
    return summary


def _has_nested_string(value, expected: str) -> bool:
    pending = [value]
    while pending:
        item = pending.pop()
        if isinstance(item, str) and item == expected:
            return True
        if isinstance(item, dict):
            pending.extend(item.values())
        elif isinstance(item, list):
            pending.extend(item)
    return False


def _dashboard_callback_registered(functions) -> bool | None:
    if not isinstance(functions, list) or any(not isinstance(item, dict) for item in functions):
        return None
    return any(
        _has_nested_string(item, PCB_AGENT_EXTENSION_UUID) and _has_nested_string(item, "openDashboard")
        for item in functions
    )


def _current_extension_filename() -> str | None:
    roots = (
        Path(__file__).resolve().parents[2],
        Path(sys.executable).resolve().parent.parent,
        Path(sys.executable).resolve().parent,
    )
    for root in roots:
        for manifest_path in (root / "extension" / "extension.json", root / "extension.json"):
            try:
                manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
            except (OSError, ValueError):
                continue
            name, version = manifest.get("name"), manifest.get("version")
            if (isinstance(name, str) and re.fullmatch(r"[a-z0-9][a-z0-9._-]{0,63}", name) and
                    isinstance(version, str) and re.fullmatch(r"[A-Za-z0-9._+-]{1,64}", version)):
                return f"{name}_v{version}.eext"
    return None


def _bundled_extension_filename() -> str | None:
    expected = _current_extension_filename()
    if expected is None:
        return None
    roots = (
        Path(sys.executable).resolve().parent.parent,
        Path(sys.executable).resolve().parent,
        Path(__file__).resolve().parents[2] / "extension" / "build" / "dist",
    )
    for root in roots:
        if (root / expected).is_file():
            return expected
    return expected


def _extension_recovery_steps(filename: str | None) -> str:
    package = filename or "当前版本 .eext"
    return (
        f"1) 在 EDA 高级 → 扩展管理器 → 已安装中停用旧 PCB-Agent（如有）；"
        f"2) 导入 {package}；3) 在已安装中启用 PCB-Agent 和外部交互权限；"
        "4) 完全退出并重新打开 EDA Pro；5) 重新运行 panel-check；"
        "6) 仅当 dashboard_callback_registered=true 时再运行 open-panel，并在界面确认面板。"
    )


def _panel_recovery(action: str, filename: str | None = None) -> dict:
    return {"action": action, "extension_filename": filename,
            "steps": list(PANEL_RECOVERY_STEPS[action]),
            "commands": list(PANEL_RECOVERY_COMMANDS[action])}


def _open_panel_result(status: str, reason_code: str, *, registered=None, requested=False,
                       session_count=0, next_step="检查 CLI 会话和扩展注册状态后重试") -> dict:
    return {
        "schema_version": "pcb-agent-open-panel/1",
        "status": status,
        "reason_code": reason_code,
        "callback_registered": registered,
        "live_user_session_count": session_count,
        "open_requested": requested,
        "panel_display_confirmed": False,
        "next_step": next_step,
        "eda_access": True,
        "design_writes": 0,
    }


def _safe_cli_error_code(error: CliError) -> str:
    """Expose a normalized machine code, never CLI prose or private details."""
    response = error.response
    payload = response.get("error") if isinstance(response, dict) else None
    candidates = (
        payload.get("code") if isinstance(payload, dict) else None,
        response.get("code") if isinstance(response, dict) else None,
    )
    for code in candidates:
        # CLI builds differ between nested ``error.code`` and top-level
        # ``code``. Accept only a single bounded token, then normalize common
        # separator/case variants into this project's stable snake-case codes.
        if not isinstance(code, str) or not re.fullmatch(r"[A-Za-z][A-Za-z0-9._-]{0,63}", code):
            continue
        normalized = re.sub(r"[._-]+", "_", re.sub(r"(?<=[a-z0-9])(?=[A-Z])", "_", code)).lower()
        if re.fullmatch(r"[a-z][a-z0-9_]{0,63}", normalized):
            return normalized
    if error.code == "cli_reported_failure":
        return "cli_reported_failure"
    return error.code


def _request_dashboard_open(executable=None, runner=None) -> dict:
    """Request the registered dashboard API in one unambiguous user session."""
    try:
        cli = OfficialCli(executable)
        rows = cli.read_only_sessions_value()
    except (CliError, OSError, ValueError) as exc:
        code = exc.code if isinstance(exc, CliError) else "cli_sessions_unavailable"
        return _open_panel_result("unknown", code)

    # CLI sessions from tools are not a safe target. Refuse to choose among
    # multiple user sessions even if only one currently lists our callback.
    sessions = [
        row for row in rows
        if row.get("origin") == "user" and row.get("status") != "closed" and row.get("closed") is not True
    ]
    if not sessions:
        return _open_panel_result(
            "unavailable", "no_live_user_session", session_count=0,
            next_step="启动嘉立创 EDA Pro 并等待用户会话可见后，再运行 open-panel",
        )
    if len(sessions) != 1:
        return _open_panel_result(
            "ambiguous", "multiple_live_user_sessions", session_count=len(sessions),
            next_step="请在 EDA 中保留一个要操作的用户窗口后重试；PCB-Agent 不会关闭窗口",
        )

    session_id = cli._session_id_argument(sessions[0].get("sessionId"))
    if session_id is None:
        return _open_panel_result("unknown", "invalid_live_user_session", session_count=1)
    try:
        functions = cli.functions_for_session(session_id)
    except (CliError, OSError, ValueError) as exc:
        code = _safe_cli_error_code(exc) if isinstance(exc, CliError) else "functions_query_failed"
        return _open_panel_result("unknown", code, session_count=1)
    if not isinstance(functions, dict) or functions.get("ok") is not True:
        return _open_panel_result("unknown", "functions_envelope_unavailable", session_count=1)
    registered = _dashboard_callback_registered(functions.get("value"))
    if registered is None:
        return _open_panel_result("unknown", "invalid_functions_business_value", session_count=1)
    if registered is not True:
        return _open_panel_result(
            "unavailable", "dashboard_callback_not_registered", registered=False,
            session_count=1,
            next_step=_extension_recovery_steps(_bundled_extension_filename()),
        )

    invoke = subprocess.run if runner is None else runner
    try:
        process = invoke([
            cli.executable, "invoke", "--session", session_id,
            "--ext-uuid", PCB_AGENT_EXTENSION_UUID, "--code", PCB_AGENT_OPEN_DASHBOARD_CODE,
            "--timeout", "30000",
        ], shell=False, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
            timeout=35, check=False)
    except subprocess.TimeoutExpired:
        return _open_panel_result("unknown", "dashboard_invoke_timeout", registered=True,
                                  session_count=1,
                                  next_step="检查 EDA 面板是否响应；不要因超时重复触发多个面板")
    except (OSError, ValueError):
        return _open_panel_result("unknown", "dashboard_invoke_unavailable", registered=True,
                                  session_count=len(sessions))

    stdout = process.stdout
    if getattr(process, "returncode", None) != 0 or not isinstance(stdout, (bytes, bytearray)) \
            or len(stdout) > MAX_OUTPUT_BYTES:
        # Some CLI builds emit a structured failure envelope to stdout while
        # still returning a non-zero process status. Preserve only its bounded
        # error code; never copy the raw response or stderr into the receipt.
        if isinstance(stdout, (bytes, bytearray)) and 0 < len(stdout) <= MAX_OUTPUT_BYTES:
            try:
                parse_envelope(bytes(stdout))
            except CliError as exc:
                if exc.code == "cli_reported_failure":
                    return _open_panel_result(
                        "unknown", _safe_cli_error_code(exc), registered=True, session_count=1,
                        next_step="关闭扩展管理器后，从 EDA 顶部 PCB-Agent 菜单手动打开面板；"
                                  "若仍失败，请检查扩展运行日志",
                    )
        return _open_panel_result("unknown", "dashboard_invoke_failed", registered=True,
                                  session_count=1,
                                  next_step="关闭扩展管理器后，从 EDA 顶部 PCB-Agent 菜单手动打开面板；"
                                            "若仍失败，请检查扩展运行日志")
    try:
        response = parse_envelope(bytes(stdout))
    except CliError as exc:
        return _open_panel_result(
            "unknown", _safe_cli_error_code(exc), registered=True, session_count=1,
            next_step="关闭扩展管理器后，从 EDA 顶部 PCB-Agent 菜单手动打开面板；"
                      "若仍失败，请检查扩展运行日志",
        )
    if response.get("ok") is not True:
        return _open_panel_result("unknown", "dashboard_invoke_not_accepted", registered=True,
                                  session_count=1)
    business = response.get("value")
    if business is None:
        return _open_panel_result("unknown", "callback_return_unavailable", registered=True,
                                  session_count=1)
    if (not isinstance(business, dict) or
            set(business) != {"open_requested", "panel_display_confirmed"} or
            type(business.get("open_requested")) is not bool or
            business.get("panel_display_confirmed") is not False):
        return _open_panel_result("unknown", "invalid_dashboard_business_value", registered=True,
                                  session_count=1)
    return _open_panel_result(
        "open_requested_unconfirmed" if business["open_requested"] else "unavailable",
        "panel_display_not_confirmed" if business["open_requested"] else "dashboard_open_not_requested",
        registered=True, session_count=1, requested=business["open_requested"],
        next_step="在 EDA 界面确认面板状态并检查扩展日志",
    )


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="command", required=True)
    doctor = sub.add_parser("doctor", help="Query the official CLI without opening or modifying a project")
    doctor.add_argument("--executable", type=Path)
    doctor.add_argument("--receipt", type=Path, required=True)
    help_command = sub.add_parser("help", help="Read the built-in official CLI command reference")
    help_command.add_argument("--executable", type=Path)
    help_command.add_argument("--receipt", type=Path, required=True)
    sessions = sub.add_parser("sessions", help="List existing EDA sessions without opening or closing them")
    sessions.add_argument("--executable", type=Path)
    sessions.add_argument("--receipt", type=Path, required=True)
    extension_status = sub.add_parser(
        "extension-status", help="Check whether the CLI sees PCB-Agent registration in active sessions"
    )
    extension_status.add_argument("--executable", type=Path)
    extension_status.add_argument("--receipt", type=Path, required=True)
    open_panel = sub.add_parser(
        "open-panel", help="Request the PCB-Agent dashboard in one uniquely registered user EDA session"
    )
    open_panel.add_argument("--executable", type=Path, help="Optional lceda-pro executable")
    open_panel.add_argument("--receipt", type=Path, required=True, help="New result receipt under local/")
    panel_check = sub.add_parser(
        "panel-check", help="Check EDA and PCB-Agent registration, then request panel open when unambiguous"
    )
    panel_check.add_argument("--executable", type=Path, help="Optional lceda-pro executable")
    panel_check.add_argument("--receipt", type=Path, required=True, help="New sanitized report under local/")
    observe = sub.add_parser("observe", help="Run one fixed read-only observation action for an existing EDA session")
    observe.add_argument("action", choices=("inspect_environment", "inspect_project"))
    observe.add_argument("--session", required=True)
    observe.add_argument("--executable", type=Path)
    observe.add_argument("--receipt", type=Path, required=True)
    capture = sub.add_parser(
        "capture-project", help="Capture one uniquely linked current project through fixed read-only CLI actions"
    )
    capture.add_argument("--session", required=True)
    capture.add_argument("--executable", type=Path)
    capture.add_argument("--receipt", type=Path, required=True)
    capture.add_argument("--prefix", default="live-capture")
    capture.add_argument("--ir-output", type=Path, help="Optional private PCB-IR output under local/")
    capabilities = sub.add_parser(
        "capabilities", help="Query the fixed read-only API capabilities documented by the installed EDA CLI"
    )
    capabilities.add_argument("--executable", type=Path)
    capabilities.add_argument("--receipt", type=Path, required=True)
    docs = sub.add_parser("doc", help="Capture one exact installed API/format reference")
    docs.add_argument("kind", choices=("api", "format"))
    docs.add_argument("--class-name", required=True)
    docs.add_argument("--method-name")
    docs.add_argument("--executable", type=Path)
    docs.add_argument("--receipt", type=Path, required=True)
    compare = sub.add_parser("compare", help="Compare an offline SCH/PCB/live-pad declaration capture")
    compare.add_argument("--input", type=Path, required=True)
    compare.add_argument("--receipt", type=Path, required=True)
    compare.add_argument("--input-sha256")
    compare.add_argument("--expected-replay", type=Path,
                         help="A local source receipt with input_sha256 and expected_result_sha256 fields")
    compare.add_argument("--capture-manifest", type=Path,
                         help="Optional hash-bound source artifact manifest (not proof of live execution)")
    compare.add_argument("--source-root", type=Path, action="append", default=[],
                         help="Explicit additional authorized source directory; requires --capture-manifest")
    geometry = sub.add_parser("geometry", help="Evaluate two explicit shapes offline without opening EDA")
    geometry.add_argument("--input", type=Path, required=True, help="Bounded geometry request JSON")
    geometry.add_argument("--receipt", type=Path, required=True, help="New result receipt under local/")
    validate = sub.add_parser("validate-ir", help="Validate an offline PCB-IR V1 file without opening EDA")
    validate.add_argument("--input", type=Path, required=True, help="PCB-IR V1 JSON file")
    validate.add_argument("--receipt", type=Path,
                          help="New result receipt under local/ (default: local/ir-validation/<timestamp>.json)")
    inventory_csv = sub.add_parser("inventory-csv", help="Export a KiCad or validated PCB-IR inventory as CSV")
    inventory_csv.add_argument("--input", type=Path, required=True, help="KiCad .kicad_pcb or PCB-IR/report JSON")
    inventory_csv.add_argument("--output", type=Path, required=True, help="New CSV output under local/")
    inventory_csv.add_argument("--receipt", type=Path, required=True, help="New JSON receipt under local/")
    geometry_csv = sub.add_parser("geometry-csv", help="Export supported KiCad preview geometry as CSV")
    geometry_csv.add_argument("--input", type=Path, required=True, help="KiCad .kicad_pcb or analysis report JSON")
    geometry_csv.add_argument("--output", type=Path, required=True, help="New CSV output under local/")
    geometry_csv.add_argument("--receipt", type=Path, required=True, help="New JSON receipt under local/")
    pad_details_csv = sub.add_parser("pad-details-csv", help="Export source-declared KiCad Pad details as CSV")
    pad_details_csv.add_argument("--input", type=Path, required=True, help="KiCad .kicad_pcb or analysis report JSON")
    pad_details_csv.add_argument("--output", type=Path, required=True, help="New CSV output under local/")
    pad_details_csv.add_argument("--receipt", type=Path, required=True, help="New JSON receipt under local/")
    net_inventory_csv = sub.add_parser("net-inventory-csv", help="Export KiCad source-declared Net membership counts")
    net_inventory_csv.add_argument("--input", type=Path, required=True, help="KiCad .kicad_pcb or analysis report JSON")
    net_inventory_csv.add_argument("--output", type=Path, required=True, help="New CSV output under local/")
    net_inventory_csv.add_argument("--receipt", type=Path, required=True, help="New JSON receipt under local/")
    kicad_ir = sub.add_parser("export-kicad-ir", help="Convert a KiCad PCB source file to partial PCB-IR V1")
    kicad_ir.add_argument("--input", type=Path, required=True, help="KiCad .kicad_pcb source file")
    kicad_ir.add_argument("--output", type=Path, required=True, help="New PCB-IR JSON output under local/")
    kicad_ir.add_argument("--receipt", type=Path, required=True, help="New conversion receipt under local/")
    kicad_bundle = sub.add_parser("export-kicad-bundle", help="Export a partial KiCad analysis bundle offline")
    kicad_bundle.add_argument("--input", type=Path, required=True, help="KiCad .kicad_pcb file")
    kicad_bundle.add_argument("--output-dir", type=Path, required=True,
                              help="Existing output directory under local/")
    sub.add_parser("demo-kicad-bundle", help="Import the bundled synthetic KiCad board and export its analysis bundle")
    analyze = sub.add_parser("analyze", help="Analyze a KiCad PCB file, PCB-IR, prior report, or geometry JSON offline")
    analyze.add_argument("--input", type=Path, required=True, help="KiCad .kicad_pcb or supported JSON input")
    analyze.add_argument("--receipt", type=Path, required=True, help="New analysis report under local/")
    analyze.add_argument("--board-id", help="PCB-IR board_id for point-distance analysis")
    analyze.add_argument("--point-a", help="Observed/derived reference: <primitive_id>:start|end|center")
    analyze.add_argument("--point-b", help="Observed/derived reference: <primitive_id>:start|end|center")
    bom_cost = sub.add_parser("bom-cost", help="Run deterministic BOM cost optimization offline")
    bom_cost.add_argument("--input", type=Path, required=True, help="BOM cost optimizer JSON input")
    bom_cost.add_argument("--receipt", type=Path, required=True, help="New result receipt under local/")
    bom_cost.add_argument("--csv-output", type=Path, help="Optional scenario/item CSV output under local/")
    manufacturing_cost = sub.add_parser(
        "manufacturing-cost", help="Compare explicit PCB fabrication and SMT quotes for board scenarios"
    )
    manufacturing_cost.add_argument("--input", type=Path, required=True,
                                    help="Board scenarios, quantities, quote applicability and price tiers JSON")
    manufacturing_cost.add_argument("--receipt", type=Path, required=True,
                                    help="New cost comparison under local/")
    placement_plan = sub.add_parser(
        "placement-plan", help="Generate a deterministic, hard-legal PCB placement candidate offline"
    )
    placement_plan.add_argument("--input", type=Path, required=True, help="Explicit board/component/net facts JSON")
    placement_plan.add_argument("--receipt", type=Path, required=True, help="New candidate receipt under local/")
    placement_candidates = sub.add_parser(
        "placement-candidates", help="Generate balanced, connectivity, compact and stable placement alternatives"
    )
    placement_candidates.add_argument("--input", type=Path, required=True,
                                      help="Explicit board/component/net facts JSON")
    placement_candidates.add_argument("--receipt", type=Path, required=True,
                                      help="New candidate-set receipt under local/")
    schematic_candidates = sub.add_parser(
        "schematic-placement-candidates",
        help="Generate placement alternatives from one evidence-bearing schematic and explicit geometry"
    )
    schematic_candidates.add_argument("--input", type=Path, required=True,
                                      help="JSON with schematic and explicit placement_problem facts")
    schematic_candidates.add_argument("--receipt", type=Path, required=True,
                                      help="New candidate-set receipt under local/")
    routing_plan = sub.add_parser(
        "routing-plan", help="Generate a deterministic multilayer grid-routing candidate offline"
    )
    routing_plan.add_argument("--input", type=Path, required=True, help="Explicit board/layer/net/rule facts JSON")
    routing_plan.add_argument("--receipt", type=Path, required=True, help="New candidate receipt under local/")
    routing_candidates = sub.add_parser(
        "routing-candidates", help="Generate independently checked route alternatives for different objectives"
    )
    routing_candidates.add_argument("--input", type=Path, required=True,
                                    help="Explicit board/layer/net/rule facts JSON")
    routing_candidates.add_argument("--receipt", type=Path, required=True,
                                    help="New candidate-set receipt under local/")
    routing_ir_plan = sub.add_parser(
        "routing-ir-plan", help="Generate and independently check routes from typed PCB-IR"
    )
    routing_ir_plan.add_argument("--input", type=Path, required=True,
                                 help="JSON object with pcb_ir, board_id, and explicit grid_pitch_mm")
    routing_ir_plan.add_argument("--receipt", type=Path, required=True, help="New candidate receipt under local/")
    routing_ir_retry = sub.add_parser(
        "routing-ir-retry", help="Run bounded independently checked grid retries from typed PCB-IR"
    )
    routing_ir_retry.add_argument("--input", type=Path, required=True,
                                  help="JSON object with pcb_ir, board_id, grid_pitch_mm_candidates and optional rules")
    routing_ir_retry.add_argument("--receipt", type=Path, required=True, help="New retry candidate receipt under local/")
    autodesign = sub.add_parser("autodesign", help="Generate a deterministic layout-to-route design candidate offline")
    autodesign.add_argument("--input", type=Path, required=True, help="Explicit placement, pad, net and routing facts JSON")
    autodesign.add_argument("--receipt", type=Path, required=True, help="New design candidate receipt under local/")
    autodesign_ir = sub.add_parser(
        "autodesign-ir", help="Generate layout and route candidates from typed PCB-IR and explicit design facts"
    )
    autodesign_ir.add_argument("--input", type=Path, required=True,
                               help="JSON with pcb_ir, board_id, grid_pitch_mm and typed footprint/routing facts")
    autodesign_ir.add_argument("--receipt", type=Path, required=True,
                               help="New design candidate receipt under local/")
    host_check = sub.add_parser("host-check", help="Check installed EDA CLI and extension registration without project writes")
    host_check.add_argument("--executable", type=Path, help="Optional lceda-pro executable")
    host_check.add_argument("--receipt", type=Path, required=True, help="New sanitized report under local/")
    args = parser.parse_args(argv)
    if args.command == "analyze":
        point_distance_options = (args.board_id, args.point_a, args.point_b)
        if any(value is not None for value in point_distance_options) and not all(
                value is not None for value in point_distance_options):
            parser.error("--board-id, --point-a, and --point-b must be provided together")
    started_at = datetime.now(timezone.utc).isoformat()
    response, client, input_artifact, validation_receipt_path = None, None, None, None
    query = ({"kind": args.kind, "class_name": args.class_name, "method_name": args.method_name}
             if args.command == "doc" else
             {"scope": "fixed_read_only_api_capabilities"} if args.command == "capabilities" else {})
    try:
        if args.command == "open-panel":
            result = _request_dashboard_open(args.executable)
            result["generated_at"] = started_at
            digest = _write_new_local(args.receipt, result)
            summary = {key: value for key, value in result.items()
                       if key not in {"generated_at", "next_step"}}
            summary["receipt_sha256"] = digest
            summary["next_step"] = result["next_step"]
            print(json.dumps(summary, ensure_ascii=False, sort_keys=True))
            return 0 if result["open_requested"] else 2
        if args.command == "panel-check":
            diagnostics = read_only_cli_diagnostics(args.executable)
            doctor = diagnostics.get("doctor") if isinstance(diagnostics, dict) else None
            extension = diagnostics.get("extension_status") if isinstance(diagnostics, dict) else None
            cli_status = {
                "status": "observed" if isinstance(doctor, dict) else "unknown",
                "connected": doctor.get("connected") if isinstance(doctor, dict) else None,
                "version_match": doctor.get("version_match") if isinstance(doctor, dict) else None,
                "client_version": doctor.get("client_version") if isinstance(doctor, dict) else None,
                "bridge_version": doctor.get("bridge_version") if isinstance(doctor, dict) else None,
            }
            callback_registered = extension.get("dashboard_callback_registered") if isinstance(extension, dict) and \
                extension.get("complete") is True and type(extension.get("dashboard_callback_registered")) is bool else None
            inspected_sessions = extension.get("inspected_sessions") if isinstance(extension, dict) else None
            session_count = extension.get("session_count") if isinstance(extension, dict) else None
            if type(inspected_sessions) is int and inspected_sessions == 0:
                callback_registered = None
            if not isinstance(doctor, dict) or doctor.get("connected") is not True or \
                    doctor.get("version_match") is not True:
                opening = _open_panel_result(
                    "unavailable", "eda_cli_unavailable", registered=callback_registered,
                    next_step="启动或重启版本匹配的嘉立创 EDA Pro 后重新运行 panel-check",
                )
                recovery = _panel_recovery("start_eda")
            elif type(session_count) is int and session_count == 0:
                opening = _open_panel_result(
                    "unknown", "no_user_session", registered=None,
                    next_step="在 EDA 打开一个用户窗口后重新运行 panel-check；空会话清单不能判断扩展是否已安装",
                )
                recovery = _panel_recovery("open_eda_window")
            elif callback_registered is not True:
                extension_filename = _bundled_extension_filename() if callback_registered is False else None
                opening = _open_panel_result(
                    "unavailable" if callback_registered is False else "unknown",
                    "dashboard_callback_not_registered" if callback_registered is False
                    else "dashboard_callback_status_unknown",
                    registered=callback_registered,
                    next_step=(
                        _extension_recovery_steps(extension_filename)
                        if callback_registered is False and extension_filename else
                        "在 EDA 扩展管理器检查 PCB-Agent 安装和外部交互权限，再运行 panel-check。"
                        if callback_registered is False else
                        "先打开一个 EDA 用户窗口并重试；当前 CLI 没有足够会话信息判断扩展状态。"
                    ),
                )
                recovery = _panel_recovery(
                    "import_extension" if callback_registered is False else "check_session",
                    extension_filename)
            else:
                opening = _request_dashboard_open(args.executable)
                recovery = _panel_recovery(
                    "confirm_panel" if opening["open_requested"] else "check_panel_status")
            receipt = {
                "schema_version": "pcb-agent-panel-check/1",
                "generated_at": started_at,
                "cli": cli_status,
                "extension_registry": {
                    "status": "observed" if isinstance(extension, dict) and extension.get("complete") is True else "unknown",
                    "recognized": extension.get("recognized") if isinstance(extension, dict) else None,
                    "dashboard_callback_registered": callback_registered,
                    "session_count": extension.get("session_count") if isinstance(extension, dict) else None,
                    "inspected_sessions": extension.get("inspected_sessions") if isinstance(extension, dict) else None,
                },
                "panel_open": opening,
                "recovery": recovery,
                "panel_display_confirmed": False,
                "project_read": False,
                "design_writes": 0,
            }
            digest = _write_new_local(args.receipt, receipt)
            print(json.dumps({key: value for key, value in receipt.items()
                              if key not in {"generated_at"}} | {"receipt_sha256": digest},
                             ensure_ascii=False, sort_keys=True))
            return 0 if opening["open_requested"] else 2
        if args.command == "host-check":
            diagnostics = read_only_cli_diagnostics(args.executable)
            doctor = diagnostics.get("doctor")
            extension = diagnostics.get("extension_status")
            project = diagnostics.get("project_observation")
            extension_observed = isinstance(extension, dict) and (
                extension.get("recognized") is True or
                extension.get("recognized") is False and extension.get("complete") is True
            )
            current_capture_status = project.get("status") if isinstance(project, dict) else "unknown"
            current_capture_status = "observed" if current_capture_status == "observed" else "unavailable"
            callback_registered = (
                extension.get("dashboard_callback_registered")
                if isinstance(extension, dict) and extension.get("complete") is True else None
            )
            next_step = (
                "start_or_restart_client"
                if not isinstance(doctor, dict) or doctor.get("connected") is not True or
                doctor.get("version_match") is not True else
                "open_panel_diagnostics"
                if callback_registered is True else
                "open_panel_diagnostics"
                if isinstance(extension, dict) and extension.get("recognized") is True else
                "import_extension_then_open_panel"
            )
            next_step_text = {
                "start_or_restart_client": "启动或重启版本匹配的嘉立创 EDA Pro，再重新运行 host-check。",
                "open_panel_diagnostics": (
                    (
                        "CLI 已发现 PCB-Agent Dashboard 回调；先在 EDA 打开并选中工程，再打开面板运行宿主诊断。"
                        if current_capture_status != "observed" else
                        "CLI 已发现 PCB-Agent Dashboard 回调；先选中 PCB 或原理图文档，再打开面板运行宿主诊断。"
                        if not isinstance(project, dict) or project.get("current_document_selected") is not True else
                        "CLI 已发现 PCB-Agent Dashboard 回调；打开 PCB-Agent 面板运行并导出宿主诊断。"
                    )
                    if callback_registered is True else
                    "打开 PCB-Agent → 打开 PCB-Agent，在面板运行并导出宿主诊断。"
                ),
                "import_extension_then_open_panel": "通过高级 → 扩展管理器导入 .eext，再打开 PCB-Agent 面板。",
            }[next_step]
            receipt = {
                "schema_version": "pcb-agent-host-diagnostics/1",
                "generated_at": started_at,
                "status": "partial",
                "panel": {"active": False, "iframe_origin": None},
                "kernel": {"authenticated": False},
                "host_transport": {"status": "unknown", "reason": "requires_running_plugin_iframe"},
                "cli": ({
                    "status": "observed", "connected": doctor["connected"],
                    "version_match": doctor["version_match"], "client_version": doctor["client_version"],
                    "bridge_version": doctor["bridge_version"], "mode": doctor["mode"],
                } if isinstance(doctor, dict) else {"status": "unknown", "reason": "cli_status_unavailable"}),
                "extension_registry": ({
                    "status": "observed" if extension_observed else "unknown",
                    **({
                        "recognized": extension["recognized"], "complete": extension["complete"],
                        "dashboard_callback_registered": extension.get("dashboard_callback_registered"),
                        "session_count": extension["session_count"],
                        "inspected_sessions": extension["inspected_sessions"],
                    } if extension_observed else {"reason": "cli_extension_scan_incomplete"}),
                } if isinstance(extension, dict) else {
                    "status": "unknown", "reason": "cli_extension_status_unavailable",
                }),
                "current_project_capture": {
                    "status": current_capture_status,
                    "project_selected": project.get("project_selected") is True if isinstance(project, dict) else False,
                    "current_document_selected": project.get("current_document_selected") is True
                    if isinstance(project, dict) else False,
                    "document_type": "unknown",
                    "statistics": {key: {"status": "unknown"} for key in
                                   ("components", "logicalPins", "physicalPads", "nets")},
                    **({"reason": project["reason"]} if isinstance(project, dict) and
                       isinstance(project.get("reason"), str) else {}),
                },
                "next_step": next_step,
                "eda_access": True,
                "design_writes": 0,
                "identity_authenticated": False,
            }
            digest = _write_new_local(args.receipt, receipt)
            print(json.dumps({
                "schema_version": receipt["schema_version"], "status": receipt["status"],
                "cli_connected": doctor.get("connected") if isinstance(doctor, dict) else None,
                "version_match": doctor.get("version_match") if isinstance(doctor, dict) else None,
                "extension_recognized": extension.get("recognized") if isinstance(extension, dict) else None,
                "dashboard_callback_registered": extension.get("dashboard_callback_registered")
                if isinstance(extension, dict) else None,
                "project_observation": project.get("status") if isinstance(project, dict) else "unknown",
                "plugin_host_transport": receipt["host_transport"],
                "next_step": receipt["next_step"],
                "next_step_text": next_step_text,
                "receipt_sha256": digest, "eda_access": True, "design_writes": 0,
            }, ensure_ascii=False, sort_keys=True))
            return 0 if diagnostics.get("detected") is True else 2
        if args.command == "analyze":
            if args.board_id is not None:
                input_artifact = read_json_artifact(args.input)
                report = _pcb_ir_point_distance(
                    input_artifact, args.board_id, args.point_a, args.point_b, started_at,
                )
                digest = _write_new_local(args.receipt, report)
                print(json.dumps({
                    "status": report["status"], "analysis": report["analysis"],
                    "distance": report["result"]["distance"],
                    "distance_unit": report["result"]["distance_unit"],
                    "input_sha256": input_artifact.sha256, "receipt_sha256": digest,
                    "eda_access": False, "design_writes": 0,
                }, ensure_ascii=False, sort_keys=True))
                return 0
            report = analyze_offline_file(args.input)
            digest = _write_new_local(args.receipt, report)
            print(json.dumps({"status": report.get("status"), "analysis": report.get("analysis"),
                              "input_sha256": report.get("input_sha256", report.get("source_sha256")),
                              "receipt_sha256": digest,
                              "eda_access": False, "design_writes": 0}, sort_keys=True))
            return 0 if report.get("status") in {"valid", "complete", "partial", "observed"} else 1
        if args.command == "bom-cost":
            try:
                if args.input.suffix.lower() == ".csv":
                    from pcb_agent.ipc.bom_cost_csv import parse_bom_cost_input_csv

                    with args.input.open("rb") as stream:
                        csv_bytes = stream.read(4 * 1024 * 1024 + 1)
                    if len(csv_bytes) > 4 * 1024 * 1024:
                        raise ValueError("csv_size_limit")
                    input_value = parse_bom_cost_input_csv(csv_bytes.decode("utf-8-sig"))
                    input_sha256 = hashlib.sha256(csv_bytes).hexdigest()
                    input_size = len(csv_bytes)
                else:
                    input_artifact = read_json_artifact(args.input)
                    input_value = input_artifact.value
                    input_sha256 = input_artifact.sha256
                    input_size = input_artifact.size
                result = run_bom_cost_task(input_value)
            except (TypeError, ValueError, KeyError) as exc:
                raise CaptureError(f"bom_cost_{exc}") from None
            receipt = {
                "schema_version": "pcb-agent-bom-cost-result/1", "status": "complete",
                "recorded_at": started_at, "input_sha256": input_sha256, "input_size": input_size,
                "input": input_value, "result": result, "eda_access": False, "design_writes": 0,
                "verification_scope": "deterministic BOM candidate and price evidence optimization; no EDA or live pricing access",
            }
            digest = _write_new_local(args.receipt, receipt)
            csv_sha256 = None
            scenario_count = sum(name in result for name in ("original", "economic", "stable_supply"))
            if args.csv_output is not None:
                csv_sha256 = _write_new_local_bytes(args.csv_output, _bom_cost_csv(result))
            print(json.dumps({"status": "complete", "input_sha256": input_sha256,
                              "receipt_sha256": digest, "csv_sha256": csv_sha256,
                              "scenario_count": scenario_count,
                              "eda_access": False, "design_writes": 0}, sort_keys=True))
            return 0
        if args.command == "manufacturing-cost":
            input_artifact = read_json_artifact(args.input)
            try:
                result = run_manufacturing_cost_task(input_artifact.value)
            except (TypeError, ValueError, KeyError) as exc:
                code = str(exc)
                if not re.fullmatch(r"[a-z][a-z0-9_]{0,63}", code):
                    code = "input_invalid"
                raise CaptureError(f"manufacturing_cost_{code}") from None
            receipt = {
                "schema_version": "pcb-agent-manufacturing-cost-result/1",
                "status": "complete",
                "recorded_at": started_at,
                "input_sha256": input_artifact.sha256,
                "input_size": input_artifact.size,
                "input_facts_provenance": "caller_supplied_not_supplier_authenticated",
                "result": result,
                "eda_access": False,
                "design_writes": 0,
                "verification_scope": "quote arithmetic and applicability only; no live pricing, design change or manufacturing approval",
            }
            digest = _write_new_local(args.receipt, receipt)
            print(json.dumps({
                "status": "complete", "scenario_count": len(result["scenarios"]),
                "unknown_cost_count": sum(row["status"] == "unknown" for row in result["scenarios"]),
                "receipt_sha256": digest, "eda_access": False, "design_writes": 0,
            }, sort_keys=True))
            return 0
        if args.command == "autodesign":
            input_artifact = read_json_artifact(args.input)
            if not isinstance(input_artifact.value, dict):
                raise CaptureError("autodesign_input_object_required")
            try:
                result = run_autodesign(input_artifact.value)
            except (AutodesignError, TypeError, ValueError, ArithmeticError) as exc:
                code = exc.args[0] if isinstance(exc, AutodesignError) and exc.args else str(exc)
                if not re.fullmatch(r"[a-z][a-z0-9_]{0,63}", code):
                    code = "input_invalid"
                raise CaptureError(f"autodesign_{code}") from None
            receipt = {
                "schema_version": "pcb-agent-autodesign-receipt/1",
                "status": result.get("status", "candidate"),
                "recorded_at": started_at,
                "input_sha256": input_artifact.sha256,
                "input_size": input_artifact.size,
                "input_facts_provenance": "caller_supplied_not_eda_authenticated",
                "result": result,
                "eda_access": False,
                "design_writes": 0,
                "verification_scope": "deterministic layout-to-route candidate and independent grid verification; native DRC, electrical connectivity, manufacturing and EDA write-back not performed",
            }
            digest = _write_new_local(args.receipt, receipt)
            selected = result.get("selected") or {}
            print(json.dumps({
                "status": receipt["status"],
                "candidate_count": len(result.get("candidates", [])),
                "routing_status": (result.get("chosen") or {}).get("routing_status"),
                "independent_verification_status": (result.get("chosen") or {}).get("independent_verification_status"),
                "receipt_sha256": digest,
                "eda_access": False,
                "design_writes": 0,
            }, ensure_ascii=False, sort_keys=True))
            return 0
        if args.command == "autodesign-ir":
            input_artifact = read_json_artifact(args.input)
            try:
                board, rules, grid_pitch = decode_autodesign_ir_request(input_artifact.value)
                problem = build_autodesign_problem(board, rules, grid_pitch)
                result = run_autodesign(problem)
            except (AutodesignIrError, AutodesignError, TypeError, ValueError, ArithmeticError) as exc:
                code = getattr(exc, "code", None)
                if not isinstance(code, str) or not re.fullmatch(r"autodesign_[a-z0-9_]{1,64}", code):
                    code = "autodesign_ir_input_invalid"
                raise CaptureError(code) from None
            receipt = {
                "schema_version": "pcb-agent-autodesign-receipt/1",
                "status": result.get("status", "candidate"),
                "recorded_at": started_at,
                "input_sha256": input_artifact.sha256,
                "input_size": input_artifact.size,
                "input_facts_provenance": "provided_pcb_ir_and_caller_rules_not_live_eda_authenticated",
                "board_id": board.board_id,
                "result": result,
                "eda_access": False,
                "design_writes": 0,
                "verification_scope": "PCB-IR-derived layout and route candidates plus independent grid verification; no live EDA authentication, native DRC, electrical connectivity, manufacturing or write-back",
            }
            digest = _write_new_local(args.receipt, receipt)
            chosen = result.get("chosen") or {}
            selected = result.get("selected") or {}
            routing_summary = (selected.get("routing") or {}).get("summary")
            routing_summary = routing_summary if isinstance(routing_summary, dict) else {}
            pareto_ids = result.get("pareto_candidate_ids")
            print(json.dumps({
                "status": receipt["status"], "candidate_count": len(result.get("candidates", [])),
                "eligible_candidate_count": result.get("eligible_candidate_count"),
                "pareto_candidate_count": len(pareto_ids) if isinstance(pareto_ids, list) else None,
                "routing_status": chosen.get("routing_status"),
                "independent_verification_status": chosen.get("independent_verification_status"),
                "chosen_route_length_mm_estimate": routing_summary.get("length_mm_estimate"),
                "chosen_via_count": routing_summary.get("via_count"),
                "chosen_placement_objectives": (selected.get("placement_objectives")
                                                 if isinstance(selected.get("placement_objectives"), dict)
                                                 else None),
                "receipt_sha256": digest, "eda_access": False, "design_writes": 0,
            }, ensure_ascii=False, sort_keys=True))
            return 0 if chosen.get("independent_verification_status") == "pass" else 1
        if args.command in {"placement-plan", "placement-candidates", "routing-plan", "routing-candidates"}:
            input_artifact = read_json_artifact(args.input)
            if not isinstance(input_artifact.value, dict):
                raise CaptureError("design_plan_input_object_required")
            try:
                if args.command == "placement-plan":
                    result = optimize_placement(input_artifact.value)
                elif args.command == "placement-candidates":
                    result = generate_placement_candidates(input_artifact.value)
                elif args.command == "routing-candidates":
                    result = generate_routing_candidates(input_artifact.value)
                else:
                    result = route_board(input_artifact.value)
            except (PlacementError, RoutingError, RoutingCandidatesError) as exc:
                code = (exc.code if isinstance(exc, PlacementError) else
                        str(exc) if isinstance(exc, RoutingError) else exc.args[0])
                if not re.fullmatch(r"[a-z][a-z0-9_]{0,63}", code):
                    code = "design_plan_input_invalid"
                raise CaptureError(f"design_plan_{code}") from None
            placement_command = args.command in {"placement-plan", "placement-candidates"}
            independent_verification = (None if placement_command or args.command == "routing-candidates" else
                                        verify_route_candidate(input_artifact.value, result))
            plan_kind = ("placement" if args.command == "placement-plan" else
                         "placement_candidates" if args.command == "placement-candidates" else "routing")
            if args.command == "routing-candidates":
                plan_kind = "routing_candidates"
            receipt = {
                "schema_version": "pcb-agent-design-plan-receipt/1",
                "status": result.get("status", "candidate"),
                "plan_kind": plan_kind,
                "recorded_at": started_at,
                "input_sha256": input_artifact.sha256,
                "input_size": input_artifact.size,
                "input_facts_provenance": "caller_supplied_not_eda_authenticated",
                "result": result,
                "independent_grid_verification": independent_verification,
                "eda_access": False,
                "design_writes": 0,
                "verification_scope": "deterministic algorithm candidate only; native DRC, electrical connectivity, manufacturing and EDA write-back not performed",
            }
            digest = _write_new_local(args.receipt, receipt)
            summary = {"status": receipt["status"], "plan_kind": plan_kind,
                       "input_sha256": input_artifact.sha256, "receipt_sha256": digest,
                       "eda_access": False, "design_writes": 0}
            if args.command == "placement-plan":
                summary["feasible"] = result.get("feasible")
                summary["candidate_id"] = result.get("candidate_id")
            elif args.command == "placement-candidates":
                summary["candidate_count"] = result.get("candidate_count", 0)
                summary["pareto_candidate_count"] = len(result.get("pareto_candidate_ids", []))
            elif args.command == "routing-candidates":
                summary["candidate_count"] = result.get("summary", {}).get("unique_candidates", 0)
                summary["independently_verified_count"] = result.get("summary", {}).get(
                    "independently_verified_candidates", 0)
            else:
                summary["route_summary"] = result.get("summary")
                summary["independent_grid_verification"] = independent_verification.get("status")
            print(json.dumps(summary, ensure_ascii=False, sort_keys=True))
            return 0
        if args.command == "schematic-placement-candidates":
            input_artifact = read_json_artifact(args.input)
            request = input_artifact.value
            if (not isinstance(request, dict) or not isinstance(request.get("schematic"), dict) or
                    not isinstance(request.get("placement_problem"), dict)):
                raise CaptureError("schematic_placement_request_invalid")
            try:
                schematic = from_jsonable(Schematic, request["schematic"])
            except (TypeError, ValueError, KeyError, RecursionError):
                raise CaptureError("schematic_placement_document_invalid") from None
            try:
                result = generate_schematic_placement_candidates(schematic, request["placement_problem"])
            except (PlacementError, ValueError, TypeError, KeyError) as exc:
                code = exc.code if isinstance(exc, PlacementError) else str(exc)
                if not re.fullmatch(r"[a-z][a-z0-9_]{0,63}", code):
                    code = "schematic_placement_input_invalid"
                raise CaptureError(code) from None
            candidate_set = result["candidate_set"]
            receipt = {
                "schema_version": "pcb-agent-design-plan-receipt/1",
                "status": candidate_set["status"],
                "plan_kind": "placement_candidates_from_schematic",
                "recorded_at": started_at,
                "input_sha256": input_artifact.sha256,
                "input_size": input_artifact.size,
                "input_facts_provenance": "caller_supplied_schematic_and_geometry_not_eda_authenticated",
                "result": result,
                "input_project_identity_authenticated": False,
                "eda_access": False,
                "design_writes": 0,
                "verification_scope": "schematic-derived geometric placement candidates only; component envelopes and poses are explicit caller facts; native DRC, electrical connectivity, manufacturing and EDA write-back not performed",
            }
            digest = _write_new_local(args.receipt, receipt)
            print(json.dumps({
                "status": receipt["status"], "plan_kind": receipt["plan_kind"],
                "candidate_count": candidate_set["candidate_count"],
                "pareto_candidate_count": len(candidate_set["pareto_candidate_ids"]),
                "skipped_net_count": len(result["skipped_nets"]),
                "input_sha256": input_artifact.sha256, "receipt_sha256": digest,
                "eda_access": False, "design_writes": 0,
            }, ensure_ascii=False, sort_keys=True))
            return 0
        if args.command == "routing-ir-plan":
            input_artifact = read_json_artifact(args.input)
            request = input_artifact.value
            if (not isinstance(request, dict) or not isinstance(request.get("pcb_ir"), dict) or
                    not isinstance(request.get("board_id"), str) or
                    not isinstance(request.get("grid_pitch_mm"), str) or
                    ("rules" in request and not isinstance(request.get("rules"), dict))):
                raise CaptureError("routing_ir_request_invalid")
            try:
                ir = decode_ir(json.dumps(request["pcb_ir"], ensure_ascii=False,
                                          separators=(",", ":"), allow_nan=False))
            except (TypeError, ValueError, RecursionError):
                raise CaptureError("routing_ir_document_invalid") from None
            try:
                board, rules, grid_pitch = decode_routing_ir_request({
                    "pcb_ir": request["pcb_ir"], "board_id": request["board_id"],
                    "grid_pitch_mm": request["grid_pitch_mm"], "rules": request.get("rules", {}),
                })
                result = route_board_ir(board, grid_pitch_mm=grid_pitch, rules=rules or None)
            except RoutingIrError as exc:
                code = exc.code if re.fullmatch(r"[a-z][a-z0-9_]{0,63}", exc.code) else "routing_ir_candidate_invalid"
                raise CaptureError(code) from None
            status = result["status"]
            receipt = {
                "schema_version": "pcb-agent-design-plan-receipt/1",
                "status": status,
                "plan_kind": "routing_from_pcb_ir",
                "recorded_at": started_at,
                "input_sha256": input_artifact.sha256,
                "input_size": input_artifact.size,
                "pcb_ir_payload_sha256": ir.payload_sha256,
                "board_id": request["board_id"],
                "grid_pitch_mm": request["grid_pitch_mm"],
                "input_facts_provenance": "provided_pcb_ir_not_live_eda_authenticated",
                "result": result,
                "eda_access": False,
                "design_writes": 0,
                "verification_scope": "PCB-IR-derived grid-routing candidate plus independent grid check; native DRC, copper connectivity, manufacturing and EDA write-back not performed",
            }
            digest = _write_new_local(args.receipt, receipt)
            print(json.dumps({
                "status": status, "plan_kind": receipt["plan_kind"],
                "route_count": len(result["routes"]),
                "independent_grid_verification": result["independent_grid_verification"],
                "omitted_net_count": len(result["omitted_nets"]),
                "input_sha256": input_artifact.sha256, "receipt_sha256": digest,
                "eda_access": False, "design_writes": 0,
            }, ensure_ascii=False, sort_keys=True))
            return 0 if result["independent_grid_verification"] == "pass" else 1
        if args.command == "routing-ir-retry":
            input_artifact = read_json_artifact(args.input)
            request = input_artifact.value
            if (not isinstance(request, dict) or not isinstance(request.get("pcb_ir"), dict) or
                    not isinstance(request.get("board_id"), str) or
                    not isinstance(request.get("grid_pitch_mm_candidates"), list) or
                    ("rules" in request and not isinstance(request.get("rules"), dict))):
                raise CaptureError("routing_ir_retry_request_invalid")
            try:
                ir = decode_ir(json.dumps(request["pcb_ir"], ensure_ascii=False,
                                          separators=(",", ":"), allow_nan=False))
            except (TypeError, ValueError, RecursionError):
                raise CaptureError("routing_ir_document_invalid") from None
            try:
                retry_request = {**request, "rules": request.get("rules", {})}
                board, rules, pitches, ratline_pairs, ratline_capture = decode_routing_retry_request(retry_request)
                result = route_board_ir_with_grid_retries(
                    board, grid_pitch_mm_candidates=pitches, rules=rules or None,
                    ratline_pairs=ratline_pairs, ratline_capture=ratline_capture,
                )
            except RoutingIrError as exc:
                code = exc.code if re.fullmatch(r"[a-z][a-z0-9_]{0,63}", exc.code) else "routing_ir_retry_candidate_invalid"
                raise CaptureError(code) from None
            status = result["status"]
            receipt = {
                "schema_version": "pcb-agent-design-plan-receipt/1",
                "status": status,
                "plan_kind": "routing_from_pcb_ir_grid_retry",
                "recorded_at": started_at,
                "input_sha256": input_artifact.sha256,
                "input_size": input_artifact.size,
                "pcb_ir_payload_sha256": ir.payload_sha256,
                "board_id": request["board_id"],
                "grid_pitch_mm_candidates": request["grid_pitch_mm_candidates"],
                "input_facts_provenance": "provided_pcb_ir_not_live_eda_authenticated",
                "result": result,
                "eda_access": False,
                "design_writes": 0,
                "verification_scope": "bounded PCB-IR grid retries with independent grid checks; native DRC, copper connectivity, manufacturing and EDA write-back not performed",
            }
            digest = _write_new_local(args.receipt, receipt)
            retry = result.get("grid_retry") or {}
            print(json.dumps({
                "status": status, "plan_kind": receipt["plan_kind"],
                "trial_count": len(retry.get("trials", [])),
                "selected_grid_pitch_mm": result.get("selected_grid_pitch_mm"),
                "independent_grid_verification": result.get("independent_grid_verification"),
                "input_sha256": input_artifact.sha256, "receipt_sha256": digest,
                "eda_access": False, "design_writes": 0,
            }, ensure_ascii=False, sort_keys=True))
            return 0 if result.get("independent_grid_verification") == "pass" else 1
        if args.command == "compare":
            input_artifact = read_json_artifact(args.input)
            if args.input_sha256 is not None and args.input_sha256 != input_artifact.sha256:
                raise CaptureError("comparison_input_sha256_mismatch")
            if args.source_root and args.capture_manifest is None:
                raise CaptureError("capture_manifest_required_for_source_roots")
            artifact = compare_capture(
                input_artifact,
                reference=read_replay_reference(args.expected_replay) if args.expected_replay else None,
                manifest=read_json_artifact(args.capture_manifest) if args.capture_manifest else None,
                source_roots=tuple(args.source_root),
            )
            digest = _write_new_local(args.receipt, artifact)
            print(json.dumps({"status": artifact["status"], "counts": artifact["counts"],
                              "input_sha256": artifact["input_sha256"], "result_sha256": artifact["result_sha256"],
                              "expected_replay_matched": artifact["expected_replay_matched"],
                              "source_chain_verified": artifact["source_chain"] is not None,
                              "identity_verified": artifact["identity_checks"]["identity_verified"],
                              "receipt_sha256": digest, "design_writes": 0}, sort_keys=True))
            return 0 if artifact["status"] == "pass" else 1
        if args.command == "geometry":
            input_artifact = read_json_artifact(args.input)
            try:
                result = evaluate_geometry(input_artifact.value)
            except GeometryError as exc:
                raise CaptureError(f"geometry_{exc}") from None
            receipt = {
                "schema_version": "pcb-agent-geometry-result/1",
                "status": "complete",
                "recorded_at": started_at,
                "input_sha256": input_artifact.sha256,
                "input_size": input_artifact.size,
                "input": input_artifact.value,
                "result": result,
                "eda_access": False,
                "design_writes": 0,
            }
            digest = _write_new_local(args.receipt, receipt)
            print(json.dumps({"status": "complete",
                              **{key: result[key] for key in ("relation", "reason", "area", "area_unit") if key in result},
                              "algorithm": result["algorithm"],
                              "input_sha256": input_artifact.sha256, "receipt_sha256": digest,
                              "eda_access": False, "design_writes": 0}, ensure_ascii=False, sort_keys=True))
            return 0
        if args.command == "validate-ir":
            validation_receipt_path = args.receipt or Path("local/ir-validation") / (
                f"{datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%S.%fZ')}.json")
            input_artifact = read_json_artifact(args.input)
            try:
                serialized = json.dumps(input_artifact.value, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
                model = decode_ir(serialized, validate=False)
            except (TypeError, ValueError, RecursionError):
                raise CaptureError("pcb_ir_v1_decode_failed") from None
            diagnostics = validate_ir(model)
            rows = [{
                "level": item.level.value,
                "code": item.code,
                "message": item.message,
                **({"entity_type": item.entity_type} if item.entity_type is not None else {}),
                **({"entity_id": item.entity_id} if item.entity_id is not None else {}),
            } for item in diagnostics]
            errors = sum(item.level == DiagnosticLevel.ERROR for item in diagnostics)
            warnings = sum(item.level == DiagnosticLevel.WARNING for item in diagnostics)
            status = "invalid" if errors else "valid"
            receipt = {
                "schema_version": "pcb-agent-ir-validation/1",
                "status": status,
                "recorded_at": started_at,
                "input_sha256": input_artifact.sha256,
                "input_size": input_artifact.size,
                "pcb_ir_schema_id": model.schema_id,
                "pcb_ir_schema_version": model.schema_version,
                "diagnostic_count": len(rows),
                "error_count": errors,
                "warning_count": warnings,
                "diagnostics": rows,
                "verification_scope": "offline PCB-IR V1 structural and semantic validation; source execution and identity are not authenticated",
                "input_project_identity_authenticated": False,
                "eda_access": False,
                "design_writes": 0,
            }
            digest = _write_new_local(validation_receipt_path, receipt)
            print(json.dumps({"status": status, "diagnostic_count": len(rows), "error_count": errors,
                              "warning_count": warnings, "diagnostics": rows,
                              "input_sha256": input_artifact.sha256,
                              "input_project_identity_authenticated": False,
                              "receipt_path": str(validation_receipt_path),
                              "receipt_sha256": digest, "eda_access": False, "design_writes": 0},
                             ensure_ascii=False, sort_keys=True))
            return 1 if errors else 0
        if args.command == "inventory-csv":
            report = analyze_offline_file(args.input)
            inventory = report.get("inventory") if isinstance(report, dict) else None
            is_kicad = report.get("analysis") == "kicad_pcb_import" and report.get("status") == "partial"
            if not isinstance(inventory, dict) or not (
                    is_kicad or report.get("status") == "valid"):
                raise CaptureError("inventory_requires_kicad_import_or_valid_pcb_ir")
            input_sha256 = (report.get("input_sha256") or report.get("report_sha256") or report.get("source_sha256")) \
                if is_kicad else read_json_artifact(args.input).sha256
            csv_bytes = (kicad_inventory_csv(inventory) if is_kicad else
                         pcb_ir_inventory_csv(inventory)).encode("utf-8")
            output_sha256 = _write_new_local_bytes(args.output, csv_bytes)
            receipt = {
                "schema_version": "pcb-agent-inventory-csv/1", "status": "complete",
                "recorded_at": started_at, "input_sha256": input_sha256,
                "output_sha256": output_sha256, "input_analysis": report.get("analysis"),
                "input_analysis_status": report.get("status"),
                "rows": len(inventory), "eda_access": False, "design_writes": 0,
            }
            receipt_sha256 = _write_new_local(args.receipt, receipt)
            print(json.dumps({"status": "complete", "input_analysis_status": report.get("status"),
                              "input_sha256": input_sha256,
                              "output_sha256": output_sha256, "receipt_sha256": receipt_sha256,
                              "eda_access": False, "design_writes": 0}, sort_keys=True))
            return 0
        if args.command == "geometry-csv":
            report = analyze_offline_file(args.input)
            if report.get("analysis") != "kicad_pcb_import" or report.get("status") != "partial":
                raise CaptureError("geometry_csv_requires_kicad_partial_import")
            input_sha256 = (report.get("input_sha256") or report.get("report_sha256") or
                            report.get("source_sha256"))
            encoded = kicad_geometry_csv(report).encode("utf-8")
            output_sha256 = _write_new_local_bytes(args.output, encoded)
            preview = report.get("preview") if isinstance(report.get("preview"), dict) else {}
            object_count = sum(len(preview.get(key, [])) for key in ("outlines", "segments", "vias", "footprints")
                               if isinstance(preview.get(key), list))
            receipt = {
                "schema_version": "pcb-agent-kicad-geometry-csv/3", "status": "complete",
                "recorded_at": started_at, "input_sha256": input_sha256,
                "output_sha256": output_sha256, "input_analysis_status": report.get("status"),
                "rows": object_count, "eda_access": False, "design_writes": 0,
                "verification_scope": "partial KiCad source geometry preview; not PCB-IR, DRC, or EDA validation",
            }
            receipt_sha256 = _write_new_local(args.receipt, receipt)
            print(json.dumps({"status": "complete", "input_sha256": input_sha256,
                              "output_sha256": output_sha256, "receipt_sha256": receipt_sha256,
                              "rows": object_count, "eda_access": False, "design_writes": 0}, sort_keys=True))
            return 0
        if args.command == "pad-details-csv":
            report = analyze_offline_file(args.input)
            if report.get("analysis") != "kicad_pcb_import" or report.get("status") != "partial":
                raise CaptureError("pad_details_csv_requires_kicad_partial_import")
            input_sha256 = (report.get("input_sha256") or report.get("report_sha256") or
                            report.get("source_sha256"))
            preview = report.get("preview") if isinstance(report.get("preview"), dict) else {}
            pads = preview.get("pads") if isinstance(preview.get("pads"), list) else []
            encoded = kicad_pad_details_csv(report).encode("utf-8")
            output_sha256 = _write_new_local_bytes(args.output, encoded)
            receipt = {
                "schema_version": "pcb-agent-kicad-pad-details-csv/1", "status": "complete",
                "recorded_at": started_at, "input_sha256": input_sha256,
                "output_sha256": output_sha256, "input_analysis_status": report.get("status"),
                "rows": len(pads), "evidence_scope": "partial_preview",
                "verification_scope": "source-declared KiCad Pad details; local footprint frame only; not connectivity or EDA validation",
                "eda_access": False, "design_writes": 0,
            }
            receipt_sha256 = _write_new_local(args.receipt, receipt)
            print(json.dumps({"status": "complete", "input_sha256": input_sha256,
                              "output_sha256": output_sha256, "receipt_sha256": receipt_sha256,
                              "rows": len(pads), "evidence_scope": "partial_preview",
                              "eda_access": False, "design_writes": 0}, sort_keys=True))
            return 0
        if args.command == "net-inventory-csv":
            report = analyze_offline_file(args.input)
            if report.get("analysis") != "kicad_pcb_import" or report.get("status") != "partial":
                raise CaptureError("kicad_net_inventory_requires_partial_kicad_import")
            from pcb_agent.ipc.kicad_net_csv import kicad_net_inventory_csv

            preview = report.get("preview") if isinstance(report.get("preview"), dict) else {}
            nets = preview.get("net_inventory") if isinstance(preview.get("net_inventory"), list) else []
            input_sha256 = report.get("input_sha256") or report.get("report_sha256") or report.get("source_sha256")
            output_sha256 = _write_new_local_bytes(args.output, kicad_net_inventory_csv(report).encode("utf-8"))
            receipt = {
                "schema_version": "pcb-agent-kicad-net-inventory-csv/1", "status": "complete",
                "recorded_at": started_at, "input_sha256": input_sha256,
                "output_sha256": output_sha256, "input_analysis_status": report.get("status"),
                "rows": len(nets), "evidence_scope": "partial_preview",
                "verification_scope": "source-declared Net membership counts; not geometric connectivity, DRC, or EDA validation",
                "eda_access": False, "design_writes": 0,
            }
            receipt_sha256 = _write_new_local(args.receipt, receipt)
            print(json.dumps({"status": "complete", "input_sha256": input_sha256,
                              "output_sha256": output_sha256, "receipt_sha256": receipt_sha256,
                              "rows": len(nets), "evidence_scope": "partial_preview",
                              "eda_access": False, "design_writes": 0}, sort_keys=True))
            return 0
        if args.command == "export-kicad-ir":
            from pcb_agent.adapters.kicad.capture_ir import parse_kicad_pcb_to_ir

            source = args.input.read_bytes()
            try:
                model = parse_kicad_pcb_to_ir(source)
            except ValueError as exc:
                raise CaptureError(getattr(exc, "code", "kicad_pcb_ir_conversion_failed")) from None
            diagnostics = validate_ir(model)
            errors = [item for item in diagnostics if item.level == DiagnosticLevel.ERROR]
            if errors:
                raise CaptureError("kicad_pcb_ir_validation_failed")
            encoded = (json.dumps(to_dict(model), ensure_ascii=False, indent=2, sort_keys=True,
                                  allow_nan=False) + "\n").encode("utf-8")
            output_sha256 = _write_new_local_bytes(args.output, encoded)
            source_sha256 = hashlib.sha256(source).hexdigest()
            receipt = {
                "schema_version": "pcb-agent-kicad-ir-export/1",
                "status": "partial",
                "recorded_at": started_at,
                "source_sha256": source_sha256,
                "output_sha256": output_sha256,
                "pcb_ir_schema_id": model.schema_id,
                "pcb_ir_schema_version": model.schema_version,
                "board_count": len(model.project.boards),
                "component_count": sum(len(board.components) for board in model.project.boards),
                "pad_count": sum(sum(len(component.pads) for component in board.components) +
                                  len(board.unassigned_pads) for board in model.project.boards),
                "net_count": sum(len(board.nets) for board in model.project.boards),
                "diagnostic_count": len(diagnostics),
                "error_count": 0,
                "verification_scope": "partial KiCad source conversion to PCB-IR V1; no schematic, DRC, connectivity, or EDA validation",
                "input_project_identity_authenticated": False,
                "eda_access": False,
                "design_writes": 0,
            }
            receipt_sha256 = _write_new_local(args.receipt, receipt)
            print(json.dumps({"status": "partial", "source_sha256": source_sha256,
                              "output_sha256": output_sha256, "receipt_sha256": receipt_sha256,
                              "board_count": receipt["board_count"], "component_count": receipt["component_count"],
                              "pad_count": receipt["pad_count"], "net_count": receipt["net_count"],
                              "eda_access": False, "design_writes": 0}, sort_keys=True))
            return 0
        if args.command == "export-kicad-bundle":
            report = analyze_offline_file(args.input)
            if report.get("analysis") != "kicad_pcb_import" or report.get("status") != "partial":
                raise CaptureError("kicad_export_bundle_requires_partial_kicad_import")
            output_dir = _existing_local_directory(args.output_dir)
            bundle_path = write_kicad_export_bundle(report, output_dir, args.input)
            print(json.dumps({
                "schema_version": "pcb-agent-kicad-export-bundle/2",
                "status": "complete",
                "bundle_path": str(bundle_path),
                "partial_preview": True,
                "evidence_scope": "partial_preview",
                "eda_access": False,
                "design_writes": 0,
            }, ensure_ascii=False, sort_keys=True))
            return 0
        if args.command == "demo-kicad-bundle":
            source_candidates = (
                Path(sys.executable).resolve().parent / "examples" / "kicad-pad-preview.kicad_pcb",
                Path(sys.executable).resolve().parent.parent / "examples" / "kicad-pad-preview.kicad_pcb",
                Path(__file__).resolve().parents[2] / "examples" / "kicad-pad-preview.kicad_pcb",
            )
            source = next((candidate for candidate in source_candidates if candidate.is_file()), None)
            if source is None:
                raise CaptureError("bundled_kicad_demo_unavailable")
            run_root = Path.cwd() / "local" / "demo-runs"
            run_root.mkdir(parents=True, exist_ok=True)
            run_id = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S.%fZ")
            output_dir = run_root / run_id
            output_dir.mkdir()
            report = analyze_offline_file(source)
            if report.get("analysis") != "kicad_pcb_import" or report.get("status") != "partial":
                raise CaptureError("kicad_demo_import_incomplete")
            bundle_path = write_kicad_export_bundle(report, output_dir, source)
            manifest = json.loads((bundle_path / "manifest.json").read_text(encoding="utf-8"))
            print(json.dumps({
                "schema_version": "pcb-agent-kicad-demo/1",
                "status": "complete",
                "bundle_path": str(bundle_path),
                "bundle_files": manifest["files"],
                "evidence_scope": "synthetic_kicad_partial_preview",
                "eda_access": False,
                "design_writes": 0,
            }, ensure_ascii=False, sort_keys=True))
            return 0
        if args.command == "observe":
            started = datetime.now(timezone.utc).isoformat()
            evidence = Path("local/cli-observe") / f"{datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%S.%fZ')}"
            runtime = FixedRuntime(args.executable or ("lceda-pro"), evidence)
            value = runtime.invoke(args.action, args.session, {}, allow_read_only_failure=True)
            summary = _sanitize_observation(args.action, value)
            receipt = {"schema_version": "pcb-agent-cli-observation/1", "operation": args.action,
                       "recorded_at": started, "summary": summary, "observation": value,
                       "design_writes": 0}
            digest = _write_new_local(args.receipt, receipt)
            print(json.dumps({**summary, "receipt_sha256": digest}, ensure_ascii=False, sort_keys=True))
            return 0 if summary.get("status") in {"observed", "unavailable", "unsupported"} else 2
        if args.command == "capture-project":
            started = datetime.now(timezone.utc).isoformat()
            evidence = Path("local/cli-capture") / datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S.%fZ")
            runtime = FixedRuntime(args.executable or "lceda-pro", evidence)
            observed = runtime.invoke("inspect_project", args.session, {}, allow_read_only_failure=True)
            target = _derive_single_capture_target(observed)
            try:
                result = capture_g0(runtime, args.session, target, args.prefix, strict_counts=False)
            except G0RunnerError as exc:
                raise CaptureError(exc.code) from None
            summary = _sanitize_capture_summary(result)
            if args.ir_output is not None:
                from pcb_agent.adapters.lceda.capture_ir import capture_payload_to_ir

                artifact = read_json_artifact(runtime.directory / f"{args.prefix}-comparison-input.json")
                model = capture_payload_to_ir(artifact.value, editor_version=result.get("editor_version", "unknown"))
                if any(item.level == DiagnosticLevel.ERROR for item in validate_ir(model)):
                    raise CaptureError("capture_pcb_ir_validation_failed")
                summary["pcb_ir_sha256"] = _write_new_local(args.ir_output, to_dict(model))
            receipt = {"schema_version": "pcb-agent-cli-live-capture/1", "status": result["status"],
                       "recorded_at": started, "summary": summary, "design_writes": 0,
                       "eda_access": True}
            digest = _write_new_local(args.receipt, receipt)
            print(json.dumps({**summary, "receipt_sha256": digest}, ensure_ascii=False, sort_keys=True))
            return 0 if result.get("status") == "pass" else 1
        client = OfficialCli(args.executable)
        response = (client.doctor() if args.command == "doctor" else client.help() if args.command == "help" else
                    client.sessions() if args.command == "sessions" else
                    {"ok": True, "value": client.read_only_extension_status()}
                    if args.command == "extension-status" else
                    {"ok": True, "value": client.read_only_capability_summary()}
                    if args.command == "capabilities" else
                    client.documentation(args.kind, args.class_name, args.method_name))
        summary = {"status": "observed", "cli_ok": True, "design_writes": 0}
        if args.command == "doctor":
            value = response["value"]
            if (not isinstance(value, dict)
                    or any(type(value.get(key)) is not bool for key in ("connected", "versionMatch", "resultChannel"))
                    or (value.get("bridgeVersion") is not None and not isinstance(value["bridgeVersion"], str))):
                raise CliError("invalid_doctor_business_value")
            summary.update({key: value.get(key) for key in ("connected", "versionMatch", "resultChannel", "bridgeVersion")})
        elif args.command == "sessions":
            value = response["value"]
            if not isinstance(value, list) or any(not isinstance(row, dict) for row in value):
                raise CliError("invalid_session_business_value")
            summary["session_count"] = len(value)
            summary["sessions_left_unchanged"] = True
        elif args.command == "extension-status":
            value = response["value"]
            recognized = value.get("recognized") if isinstance(value, dict) else None
            session_count = value.get("session_count") if isinstance(value, dict) else None
            inspected = value.get("inspected_sessions") if isinstance(value, dict) else None
            complete = value.get("complete") if isinstance(value, dict) else None
            dashboard_callback_registered = value.get("dashboard_callback_registered") if isinstance(value, dict) else None
            if (recognized is not None and type(recognized) is not bool or
                    dashboard_callback_registered is not None and type(dashboard_callback_registered) is not bool or
                    type(session_count) is not int or session_count < 0 or
                    type(inspected) is not int or inspected < 0 or inspected > session_count or
                    type(complete) is not bool):
                raise CliError("invalid_extension_status_business_value")
            receipt = {
                "schema_version": "pcb-agent-cli-extension-status/1",
                "status": "unknown" if recognized is None else "observed" if complete else "partial",
                "recognized": recognized,
                "dashboard_callback_registered": dashboard_callback_registered,
                "session_count": session_count,
                "inspected_sessions": inspected,
                "complete": complete,
                "scope": "cli_session_function_registration_only_not_panel_or_project_validation",
                "eda_access": True,
                "design_writes": 0,
            }
            summary.update({key: receipt[key] for key in (
                "status", "recognized", "dashboard_callback_registered", "session_count",
                "inspected_sessions", "complete", "scope",
            )})
            summary.update(eda_access=True, design_writes=0)
            summary["receipt_sha256"] = _write_new_local(args.receipt, receipt)
            print(json.dumps(summary, ensure_ascii=False, sort_keys=True))
            return 0 if recognized is not None else 2
        elif args.command == "capabilities":
            value = response["value"]
            if not isinstance(value, dict) or value.get("schema_version") != "jlc-eda-cli-capabilities/1":
                raise CliError("invalid_capability_business_value")
            capabilities = value.get("capabilities")
            if not isinstance(capabilities, dict) or any(
                    not isinstance(item, dict) or item.get("documented") is not True
                    for item in capabilities.values()):
                raise CliError("invalid_capability_business_value")
            summary.update({"capability_count": len(capabilities), "capabilities": capabilities,
                            "source": value.get("source")})
        audit = cli_audit_receipt(operation=args.command, query=query, executable=client.executable,
                                  started_at=started_at, response=response, exit_code=0)
        summary["receipt_sha256"] = _write_new_local(args.receipt, audit)
        print(json.dumps(summary, ensure_ascii=False, sort_keys=True))
        return 0
    except (CliError, OSError, ValueError) as exc:
        code = exc.code if isinstance(exc, (CliError, CaptureError)) else (
            "receipt_already_exists" if isinstance(exc, FileExistsError) else "evidence_io_failed"
        )
        summary = {"status": "unknown", "reason_code": code, "design_writes": 0,
                   **({"eda_access": False, "input_project_identity_authenticated": False}
                      if args.command == "validate-ir" else {}),
                   **({"eda_access": False, "input_project_identity_authenticated": False}
                      if args.command == "export-kicad-ir" else {}),
                   **({"eda_access": False} if args.command == "export-kicad-bundle" else {})}
        if isinstance(exc, FileExistsError):
            summary.update(
                evidence_write_confirmed=False,
                next_step="回执文件已存在且不会覆盖；请指定一个新的 local/ 文件名后重试。",
                **({"eda_access": True} if args.command in {"panel-check", "open-panel", "host-check"} else {}),
            )
            print(json.dumps(summary, ensure_ascii=False, sort_keys=True))
            return 2
        if isinstance(exc, OSError) and args.command in {"panel-check", "host-check"}:
            summary.update(
                evidence_write_confirmed=False,
                next_step=("检查未完成或回执未保存。请确认 EDA CLI/Bridge 状态及工作目录下 local/ 可写，"
                           "再指定一个新的 --receipt local/<文件名>.json 重跑。"),
                eda_access=True,
            )
        if args.command == "validate-ir" and validation_receipt_path is not None:
            summary["receipt_path"] = str(validation_receipt_path)
        if args.command == "extension-status":
            failure = {
                "schema_version": "pcb-agent-cli-extension-status/1", "status": "unknown",
                "recognized": None, "session_count": None, "inspected_sessions": None,
                "dashboard_callback_registered": None,
                "complete": False,
                "scope": "cli_session_function_registration_only_not_panel_or_project_validation",
                "reason_code": code, "eda_access": True, "design_writes": 0,
            }
            try:
                summary["receipt_sha256"] = _write_new_local(args.receipt, failure)
            except (OSError, ValueError):
                summary["evidence_write_confirmed"] = False
            summary.update({key: failure[key] for key in (
                "status", "recognized", "dashboard_callback_registered", "session_count",
                "inspected_sessions", "complete", "scope",
            )})
            summary["eda_access"] = True
            print(json.dumps(summary, ensure_ascii=False, sort_keys=True))
            return 2
        elif isinstance(exc, CliError):
            failure = cli_audit_receipt(
                operation=args.command, query=query, executable=client.executable if client else "unresolved",
                started_at=started_at, response=exc.response if exc.response is not None else response,
                reason_code=exc.code, exit_code=exc.exit_code,
            )
            try:
                summary["receipt_sha256"] = _write_new_local(args.receipt, failure)
            except (OSError, ValueError):
                summary["evidence_write_confirmed"] = False
        elif isinstance(exc, CaptureError) and args.command == "analyze" and args.board_id is not None:
            failure = {
                "schema_version": "pcb-agent-offline-analysis/1",
                "recorded_at": started_at,
                "analysis": "geometry_point_distance_from_pcb_ir",
                "status": "invalid",
                "reason_code": exc.code,
                "input_sha256": input_artifact.sha256 if input_artifact else None,
                "input_size": input_artifact.size if input_artifact else None,
                "eda_access": False,
                "design_writes": 0,
                "input_project_identity_authenticated": False,
            }
            try:
                summary["receipt_sha256"] = _write_new_local(args.receipt, failure)
            except (OSError, ValueError):
                summary["evidence_write_confirmed"] = False
            summary.update({"status": "invalid", "analysis": failure["analysis"], "eda_access": False})
            print(json.dumps(summary, ensure_ascii=False, sort_keys=True))
            return 1
        elif isinstance(exc, CaptureError) and args.command == "geometry":
            failure = {"schema_version": "pcb-agent-geometry-result/1", "status": "unknown",
                       "reason_code": exc.code, "input_sha256": input_artifact.sha256 if input_artifact else None,
                       "input_size": input_artifact.size if input_artifact else None,
                       "recorded_at": datetime.now(timezone.utc).isoformat(), "eda_access": False,
                       "design_writes": 0}
            try:
                summary["receipt_sha256"] = _write_new_local(args.receipt, failure)
            except (OSError, ValueError):
                summary["evidence_write_confirmed"] = False
        elif isinstance(exc, CaptureError) and args.command == "validate-ir":
            failure = {"schema_version": "pcb-agent-ir-validation/1", "status": "unknown",
                       "reason_code": exc.code, "input_sha256": input_artifact.sha256 if input_artifact else None,
                       "input_size": input_artifact.size if input_artifact else None,
                       "recorded_at": datetime.now(timezone.utc).isoformat(),
                       "input_project_identity_authenticated": False, "eda_access": False,
                       "design_writes": 0}
            try:
                summary["receipt_sha256"] = _write_new_local(validation_receipt_path, failure)
            except (OSError, ValueError):
                summary["evidence_write_confirmed"] = False
        elif isinstance(exc, CaptureError) and args.command == "capture-project":
            failure = {
                "schema_version": "pcb-agent-cli-live-capture/1",
                "status": "unknown",
                "reason_code": exc.code,
                "recorded_at": datetime.now(timezone.utc).isoformat(),
                "read_only": True,
                "eda_access": True,
                "design_writes": 0,
                "verification_scope": "fixed CLI live declaration capture; not native plugin host acceptance",
            }
            try:
                summary["receipt_sha256"] = _write_new_local(args.receipt, failure)
            except (OSError, ValueError):
                summary["evidence_write_confirmed"] = False
            summary.update({"read_only": True, "eda_access": True})
            print(json.dumps(summary, sort_keys=True))
            return 1
        elif isinstance(exc, CaptureError) and args.command == "inventory-csv":
            failure = {
                "schema_version": "pcb-agent-inventory-csv/1", "status": "unknown",
                "reason_code": exc.code, "recorded_at": datetime.now(timezone.utc).isoformat(),
                "eda_access": False, "design_writes": 0,
            }
            try:
                summary["receipt_sha256"] = _write_new_local(args.receipt, failure)
            except (OSError, ValueError):
                summary["evidence_write_confirmed"] = False
            summary["eda_access"] = False
            print(json.dumps(summary, sort_keys=True))
            return 1
        elif isinstance(exc, CaptureError) and args.command == "geometry-csv":
            failure = {
                "schema_version": "pcb-agent-kicad-geometry-csv/3", "status": "unknown",
                "reason_code": exc.code, "recorded_at": datetime.now(timezone.utc).isoformat(),
                "eda_access": False, "design_writes": 0,
            }
            try:
                summary["receipt_sha256"] = _write_new_local(args.receipt, failure)
            except (OSError, ValueError):
                summary["evidence_write_confirmed"] = False
            summary["eda_access"] = False
            print(json.dumps(summary, sort_keys=True))
            return 1
        elif isinstance(exc, CaptureError) and args.command == "pad-details-csv":
            failure = {
                "schema_version": "pcb-agent-kicad-pad-details-csv/1", "status": "unknown",
                "reason_code": exc.code, "recorded_at": datetime.now(timezone.utc).isoformat(),
                "eda_access": False, "design_writes": 0,
            }
            try:
                summary["receipt_sha256"] = _write_new_local(args.receipt, failure)
            except (OSError, ValueError):
                summary["evidence_write_confirmed"] = False
            summary["eda_access"] = False
            print(json.dumps(summary, sort_keys=True))
            return 1
        elif isinstance(exc, CaptureError) and args.command == "net-inventory-csv":
            failure = {
                "schema_version": "pcb-agent-kicad-net-inventory-csv/1", "status": "unknown",
                "reason_code": exc.code, "recorded_at": datetime.now(timezone.utc).isoformat(),
                "eda_access": False, "design_writes": 0,
            }
            try:
                summary["receipt_sha256"] = _write_new_local(args.receipt, failure)
            except (OSError, ValueError):
                summary["evidence_write_confirmed"] = False
            summary["eda_access"] = False
            print(json.dumps(summary, sort_keys=True))
            return 1
        elif isinstance(exc, CaptureError) and args.command == "export-kicad-bundle":
            summary.update({"status": "invalid", "eda_access": False})
            print(json.dumps(summary, sort_keys=True))
            return 1
        elif isinstance(exc, CaptureError) and args.command == "demo-kicad-bundle":
            summary.update({"status": "unknown", "reason_code": exc.code,
                            "eda_access": False, "design_writes": 0})
            print(json.dumps(summary, sort_keys=True))
            return 1
        elif isinstance(exc, CaptureError) and args.command == "export-kicad-ir":
            failure = {
                "schema_version": "pcb-agent-kicad-ir-export/1",
                "status": "unknown",
                "reason_code": exc.code,
                "recorded_at": started_at,
                "input_project_identity_authenticated": False,
                "eda_access": False,
                "design_writes": 0,
            }
            try:
                summary["receipt_sha256"] = _write_new_local(args.receipt, failure)
            except (OSError, ValueError):
                summary["evidence_write_confirmed"] = False
            summary.update({"status": "unknown", "eda_access": False})
            print(json.dumps(summary, sort_keys=True))
            return 1
        elif isinstance(exc, CaptureError) and args.command in {"bom-cost", "manufacturing-cost"}:
            failure = {
                "schema_version": ("pcb-agent-bom-cost-result/1" if args.command == "bom-cost"
                                   else "pcb-agent-manufacturing-cost-result/1"),
                "status": "unknown",
                "reason_code": exc.code, "recorded_at": datetime.now(timezone.utc).isoformat(),
                "eda_access": False, "design_writes": 0,
            }
            try:
                summary["receipt_sha256"] = _write_new_local(args.receipt, failure)
            except (OSError, ValueError):
                summary["evidence_write_confirmed"] = False
            summary["eda_access"] = False
            print(json.dumps(summary, sort_keys=True))
            return 1
        elif isinstance(exc, CaptureError) and args.command in {
                "placement-plan", "placement-candidates", "schematic-placement-candidates",
                "routing-plan", "routing-candidates", "routing-ir-plan", "routing-ir-retry", "autodesign", "autodesign-ir"}:
            plan_kind = ("autodesign_from_pcb_ir" if args.command == "autodesign-ir" else
                         "autodesign" if args.command == "autodesign" else
                         "placement" if args.command == "placement-plan" else
                         "placement_candidates" if args.command == "placement-candidates" else
                         "placement_candidates_from_schematic" if args.command == "schematic-placement-candidates" else
                         "routing_candidates" if args.command == "routing-candidates" else
                         "routing_from_pcb_ir_grid_retry" if args.command == "routing-ir-retry" else
                         "routing_from_pcb_ir" if args.command == "routing-ir-plan" else "routing")
            failure = {
                "schema_version": "pcb-agent-design-plan-receipt/1",
                "status": "unknown",
                "plan_kind": plan_kind,
                "recorded_at": started_at,
                "input_sha256": input_artifact.sha256 if input_artifact else None,
                "input_size": input_artifact.size if input_artifact else None,
                "input_facts_provenance": "caller_supplied_not_eda_authenticated",
                "reason_code": exc.code,
                "result": None,
                "eda_access": False,
                "design_writes": 0,
                "verification_scope": "candidate generation did not complete; no native DRC or EDA write-back",
            }
            try:
                summary["receipt_sha256"] = _write_new_local(args.receipt, failure)
            except (OSError, ValueError):
                summary["evidence_write_confirmed"] = False
            summary.update(status="unknown", plan_kind=failure["plan_kind"],
                           reason_code=exc.code, eda_access=False, design_writes=0)
            print(json.dumps(summary, ensure_ascii=False, sort_keys=True))
            return 1
        elif isinstance(exc, CaptureError):
            failure = {"schema_version": "pcb-agent-g0-comparison-failure/1", "status": "unknown",
                       "reason_code": exc.code, "input_sha256": input_artifact.sha256 if input_artifact else None,
                       "input_size": input_artifact.size if input_artifact else None,
                       "recorded_at": datetime.now(timezone.utc).isoformat(), "design_writes": 0}
            try:
                summary["receipt_sha256"] = _write_new_local(args.receipt, failure)
            except (OSError, ValueError):
                summary["evidence_write_confirmed"] = False
        print(json.dumps(summary, sort_keys=True))
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
