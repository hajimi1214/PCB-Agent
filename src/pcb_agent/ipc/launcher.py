"""Visible launcher for the local read-only validation kernel."""
from __future__ import annotations

import asyncio
import csv
from collections import Counter
from datetime import datetime, timezone
from decimal import Decimal, InvalidOperation
import hashlib
import io
import json
import math
from pathlib import Path
from queue import Empty, Queue
import re
import shutil
import sys
import tempfile
import threading

from pcb_agent.adapters.lceda.cli import CliError, OfficialCli
from pcb_agent.adapters.lceda.runtime import FixedRuntime
from pcb_agent.adapters.lceda.g0_capture import COMPARISON_FIELDS, CaptureError, read_json_artifact
from pcb_agent.core.ir_inventory import pcb_ir_inventory
from pcb_agent.core.geometry import GeometryError, UNITS, evaluate_geometry
from pcb_agent.core.model import EvidenceStatus
from pcb_agent.core.pcb_ir_v1 import (
    DiagnosticLevel, PrimitiveKind, ShapeKind, decode_ir, to_dict, validate_ir,
)

from .geometry_canvas import geometry_canvas_scene
from .service import KernelServer, KernelTaskError
from .ir_canvas import pcb_ir_pose_scene


OFFLINE_EXAMPLES = {
    "geometry-touching.json",
    "geometry-area.json",
    "geometry-point-distance.json",
    "pcb-ir-valid.json",
    "pcb-ir-measurement.json",
    "autodesign-ir.multiterminal.synthetic.json",
    "bom-cost-input.csv",
    "kicad-pad-preview.kicad_pcb",
}

_PANEL_RECOVERY_STEPS = {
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
_PANEL_RECOVERY_COMMANDS = {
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

PCB_IR_INVENTORY_LABELS = (
    ("boards", "Board"),
    ("components", "器件"),
    ("logical_pins", "逻辑 Pin"),
    ("physical_pads", "物理 Pad"),
    ("nets", "Net"),
    ("explicit_nc", "显式 NC"),
)


def pcb_ir_inventory_csv(inventory: object) -> str:
    """Serialize the bounded inventory table without turning unknown into zero."""
    output = io.StringIO(newline="")
    writer = csv.writer(output, lineterminator="\r\n")
    writer.writerow(("schema_id", "object_type", "observed", "expected", "coverage"))
    labels = dict(PCB_IR_INVENTORY_LABELS)
    rows = inventory if isinstance(inventory, dict) else {}
    for key, label in PCB_IR_INVENTORY_LABELS:
        metric = rows.get(key) if isinstance(rows, dict) else None
        metric = metric if isinstance(metric, dict) else {}
        observed = metric.get("observed") if isinstance(metric.get("observed"), int) else "UNKNOWN"
        expected = metric.get("expected") if isinstance(metric.get("expected"), int) else "UNKNOWN"
        coverage = metric.get("status") if isinstance(metric.get("status"), str) else "unknown"
        writer.writerow(("pcb-agent-inventory/1", label, observed, expected, coverage))
    return output.getvalue()


def kicad_inventory_csv(inventory: object) -> str:
    """Export only the bounded native-file counts, keeping unsupported values explicit."""
    def safe(value: object) -> object:
        return "'" + value if isinstance(value, str) and value.lstrip("\t\r ").startswith(("=", "+", "-", "@")) else value

    output = io.StringIO(newline="")
    writer = csv.writer(output, lineterminator="\r\n")
    writer.writerow(("schema_id", "object_type", "count", "unknown", "reason"))
    rows = inventory if isinstance(inventory, dict) else {}
    for object_type, metric in rows.items():
        if not isinstance(object_type, str) or not isinstance(metric, dict):
            continue
        count = metric.get("count")
        unknown = metric.get("unknown") is True or not isinstance(count, int)
        reason = metric.get("reason") if isinstance(metric.get("reason"), str) else ""
        writer.writerow(tuple(safe(value) for value in (
            "pcb-agent-kicad-inventory/1", object_type,
            count if isinstance(count, int) else "UNKNOWN", unknown, reason,
        )))
    return output.getvalue()


def kicad_pad_details_csv(report: object) -> str:
    """Export source-declared pad geometry in its footprint-local frame."""
    report = report if isinstance(report, dict) else {}
    preview = report.get("preview") if isinstance(report.get("preview"), dict) else {}
    records = preview.get("pads") if isinstance(preview.get("pads"), list) else []
    output = io.StringIO(newline="")
    writer = csv.writer(output, lineterminator="\r\n")
    writer.writerow(("schema_id", "source_sha256", "row_index", "footprint_reference", "pad_number",
                     "pad_type", "shape", "coordinate_frame", "unit", "local_x", "local_y", "local_angle",
                     "width", "height", "layers", "declared_net_code", "declared_net_name",
                     "declared_net_status", "declared_net_reason", "geometry_status", "reason", "evidence_scope"))

    def text(value: object) -> str:
        if not isinstance(value, str):
            return ""
        return "'" + value if value.lstrip("\t\r ").startswith(("=", "+", "-", "@")) else value

    def number(value: object) -> str:
        if not isinstance(value, str):
            return ""
        try:
            return value if Decimal(value).is_finite() else ""
        except InvalidOperation:
            return ""

    source_sha256 = text(report.get("source_sha256"))
    for index, record in enumerate(records, 1):
        if not isinstance(record, dict):
            continue
        at = record.get("at") if isinstance(record.get("at"), dict) else {}
        size = record.get("size") if isinstance(record.get("size"), dict) else {}
        net = record.get("declared_net") if isinstance(record.get("declared_net"), dict) else {}
        layers = record.get("layers")
        writer.writerow((
            "pcb-agent-kicad-pad-details/1", source_sha256, index,
            text(record.get("reference")), text(record.get("number")), text(record.get("type")),
            text(record.get("shape")), text(record.get("position_frame")), text(preview.get("unit")),
            number(at.get("x")), number(at.get("y")), number(record.get("angle")),
            number(size.get("x")), number(size.get("y")),
            ";".join(text(layer) for layer in layers) if isinstance(layers, list) else "",
            text(net.get("code")), text(net.get("name")), text(net.get("status")), text(net.get("reason")),
            text(record.get("geometry_status")), text(record.get("reason")), "partial_preview",
        ))
    return output.getvalue()


def kicad_geometry_csv(report: object) -> str:
    """Export only the coordinate rows retained by the KiCad preview parser."""
    report = report if isinstance(report, dict) else {}
    preview = report.get("preview") if isinstance(report.get("preview"), dict) else {}
    output = io.StringIO(newline="")
    writer = csv.writer(output, lineterminator="\r\n")
    writer.writerow(("schema_id", "source_sha256", "object_type", "row_index", "frame_id", "unit",
                     "evidence_scope", "layer", "layers", "reference", "side", "x", "y",
                     "end_x", "end_y", "diameter", "angle", "net_code", "net_name",
                     "net_status", "net_semantics", "width", "width_status", "drill", "drill_status"))

    def text(value: object) -> str:
        if not isinstance(value, str):
            return ""
        return "'" + value if value.lstrip("\t\r ").startswith(("=", "+", "-", "@")) else value

    def number(value: object) -> str:
        if not isinstance(value, str):
            return ""
        try:
            return value if Decimal(value).is_finite() else ""
        except InvalidOperation:
            return ""

    source_sha256 = text(report.get("source_sha256"))
    frame_id = text(preview.get("frame_id"))
    unit = text(preview.get("unit"))

    def row(object_type: str, index: int, *, layer: str = "", layers: str = "", reference: str = "",
            side: str = "", x: object = None, y: object = None, end_x: object = None,
            end_y: object = None, diameter: object = None, angle: object = None, net: object = None,
            width: object = None, drill: object = None) -> None:
        net = net if isinstance(net, dict) else {}
        net_status = net.get("status") if net.get("status") in {"observed", "unconnected", "unknown"} else ""
        semantics = "declared_assignment_not_connectivity" if net_status else ""
        width_text, drill_text = number(width), number(drill)
        width_status = ("observed" if width_text else "unknown") if object_type == "track_segment" else ""
        drill_status = ("observed" if drill_text else "unknown") if object_type == "via" else ""
        writer.writerow(("pcb-agent-kicad-geometry/3", source_sha256, object_type, index, frame_id, unit,
                         "partial_preview", text(layer), text(layers), text(reference), text(side),
                         number(x), number(y), number(end_x), number(end_y), number(diameter), number(angle),
                         text(net.get("code")), text(net.get("name")), text(net_status), semantics,
                         width_text, width_status, drill_text, drill_status))

    def point(record: object, key: str) -> tuple[object, object]:
        value = record.get(key) if isinstance(record, dict) else None
        return (value.get("x"), value.get("y")) if isinstance(value, dict) else (None, None)

    for key, object_type in (("outlines", "board_outline_segment"), ("segments", "track_segment")):
        records = preview.get(key)
        if not isinstance(records, list):
            continue
        for index, record in enumerate(records, 1):
            start_x, start_y = point(record, "start")
            end_x, end_y = point(record, "end")
            row(object_type, index, layer="Edge.Cuts" if key == "outlines" else record.get("layer", "")
                if isinstance(record, dict) else "", x=start_x, y=start_y, end_x=end_x, end_y=end_y,
                net=record.get("declared_net") if key == "segments" and isinstance(record, dict) else None,
                width=record.get("width") if key == "segments" and isinstance(record, dict) else None)
    records = preview.get("vias")
    if isinstance(records, list):
        for index, record in enumerate(records, 1):
            x, y = point(record, "center")
            layers = record.get("layers") if isinstance(record, dict) else None
            layers_text = ";".join(text(value) for value in layers) if isinstance(layers, list) else ""
            row("via", index, layers=layers_text, x=x, y=y,
                diameter=record.get("diameter") if isinstance(record, dict) else None,
                net=record.get("declared_net") if isinstance(record, dict) else None,
                drill=record.get("drill") if isinstance(record, dict) else None)
    records = preview.get("footprints")
    if isinstance(records, list):
        for index, record in enumerate(records, 1):
            x, y = point(record, "at")
            row("footprint", index,
                reference=record.get("reference", "") if isinstance(record, dict) else "",
                side=record.get("side", "") if isinstance(record, dict) else "",
                x=x, y=y, angle=record.get("angle") if isinstance(record, dict) else None)
    return output.getvalue()


def write_kicad_export_bundle(report: object, output_dir: str | Path, source_path: str | Path) -> Path:
    """Re-read the unchanged KiCad source and write its partial analysis bundle."""
    if not isinstance(report, dict) or report.get("analysis") != "kicad_pcb_import" or \
            report.get("status") != "partial" or not isinstance(report.get("inventory"), dict) or \
            not isinstance(report.get("preview"), dict):
        raise ValueError("partial_kicad_import_report_required")
    expected_digest = report.get("source_sha256")
    if not isinstance(expected_digest, str) or len(expected_digest) != 64 or \
            any(char not in "0123456789abcdef" for char in expected_digest):
        raise ValueError("valid_source_sha256_required")
    from pcb_agent.adapters.kicad.pcb_import import MAX_INPUT_BYTES, parse_kicad_pcb

    try:
        with Path(source_path).open("rb") as stream:
            source = stream.read(MAX_INPUT_BYTES + 1)
    except (OSError, TypeError, ValueError):
        raise ValueError("kicad_source_unavailable") from None
    if len(source) > MAX_INPUT_BYTES:
        raise ValueError("kicad_source_size_limit_exceeded")
    digest = hashlib.sha256(source).hexdigest()
    if digest != expected_digest:
        raise ValueError("source_changed_since_import")

    report = parse_kicad_pcb(source)
    report.update(analysis="kicad_pcb_import", input_project_identity_authenticated=False)
    from pcb_agent.adapters.kicad.capture_ir import parse_kicad_pcb_to_ir

    model = parse_kicad_pcb_to_ir(source)
    if any(item.level == DiagnosticLevel.ERROR for item in validate_ir(model)):
        raise ValueError("kicad_pcb_ir_v1_invalid")
    pcb_ir_json = json.dumps(to_dict(model), ensure_ascii=False, indent=2, allow_nan=False) + "\n"
    root = Path(output_dir)
    if not root.is_dir():
        raise ValueError("existing_output_directory_required")

    target = root / f"pcb-agent-kicad-{digest[:12]}"
    if target.exists():
        raise FileExistsError(target)

    temporary = Path(tempfile.mkdtemp(prefix=f".{target.name}.", dir=root))
    try:
        export_report = dict(report)
        export_report["source_path"] = None
        from pcb_agent.ipc.kicad_net_csv import kicad_net_inventory_csv

        files = ("analysis.json", "inventory.csv", "geometry.csv", "pad-details.csv", "net-inventory.csv",
                 "pcb-ir-v1.json")
        (temporary / files[0]).write_text(
            json.dumps(export_report, ensure_ascii=False, indent=2, allow_nan=False) + "\n", encoding="utf-8",
        )
        (temporary / files[1]).write_text(kicad_inventory_csv(report["inventory"]), encoding="utf-8-sig", newline="")
        (temporary / files[2]).write_text(kicad_geometry_csv(report), encoding="utf-8-sig", newline="")
        (temporary / files[3]).write_text(kicad_pad_details_csv(report), encoding="utf-8-sig", newline="")
        (temporary / files[4]).write_text(kicad_net_inventory_csv(report), encoding="utf-8-sig", newline="")
        (temporary / files[5]).write_text(pcb_ir_json, encoding="utf-8")
        manifest = {
            "schema_version": "pcb-agent-kicad-export-bundle/2",
            "source_sha256": digest,
            "evidence_scope": "partial_preview",
            "files": list(files),
            "eda_access": False,
            "design_writes": 0,
        }
        (temporary / "manifest.json").write_text(
            json.dumps(manifest, ensure_ascii=False, indent=2, allow_nan=False) + "\n", encoding="utf-8",
        )
        temporary.rename(target)
    except BaseException:
        shutil.rmtree(temporary, ignore_errors=True)
        raise
    return target


def kicad_pcb_ir_v1_json(source_path: str | Path, expected_source_sha256: str) -> str:
    """Re-read an unchanged KiCad source and serialize its partial typed PCB-IR."""
    if not isinstance(expected_source_sha256, str) or len(expected_source_sha256) != 64 or \
            any(char not in "0123456789abcdef" for char in expected_source_sha256):
        raise ValueError("valid_source_sha256_required")

    from pcb_agent.adapters.kicad.pcb_import import MAX_INPUT_BYTES

    try:
        with Path(source_path).open("rb") as stream:
            source = stream.read(MAX_INPUT_BYTES + 1)
    except (OSError, TypeError, ValueError):
        raise ValueError("kicad_source_unavailable") from None
    if len(source) > MAX_INPUT_BYTES:
        raise ValueError("kicad_source_size_limit_exceeded")
    if hashlib.sha256(source).hexdigest() != expected_source_sha256:
        raise ValueError("source_changed_since_import")

    from pcb_agent.adapters.kicad.capture_ir import parse_kicad_pcb_to_ir

    model = parse_kicad_pcb_to_ir(source)
    if any(item.level == DiagnosticLevel.ERROR for item in validate_ir(model)):
        raise ValueError("kicad_pcb_ir_v1_invalid")
    return json.dumps(to_dict(model), ensure_ascii=False, indent=2, allow_nan=False) + "\n"


def pcb_ir_measurement_points(pcb_ir: object, board_id: str) -> list[dict]:
    """Return typed, evidence-backed track endpoints and via centers for one Board."""
    if not isinstance(pcb_ir, dict) or not isinstance(board_id, str):
        return []
    try:
        model = decode_ir(json.dumps(pcb_ir, ensure_ascii=False, allow_nan=False), validate=False)
    except (TypeError, ValueError, RecursionError):
        return []
    boards = [board for board in model.project.boards if board.board_id == board_id]
    if len(boards) != 1:
        return []
    board = boards[0]
    frames = {frame.frame_id: frame for frame in board.frames}
    primitive_counts: dict[str, int] = {}
    for primitive in board.primitives:
        primitive_counts[primitive.primitive_id] = primitive_counts.get(primitive.primitive_id, 0) + 1

    points = []
    for primitive in board.primitives:
        fact = primitive.geometry
        if primitive_counts[primitive.primitive_id] != 1 or fact is None or \
                fact.status not in (EvidenceStatus.OBSERVED, EvidenceStatus.DERIVED) or \
                fact.value is None or not fact.evidence_refs:
            continue
        geometry = fact.value
        frame = frames.get(geometry.frame_id)
        if frame is None:
            continue

        locations = []
        if primitive.kind == PrimitiveKind.TRACK and geometry.kind == ShapeKind.SEGMENT and len(geometry.points) == 2:
            locations = [("start", "走线起点", geometry.points[0]), ("end", "走线终点", geometry.points[1])]
        elif (primitive.kind == PrimitiveKind.VIA and geometry.kind in (ShapeKind.VIA, ShapeKind.CIRCLE)) or \
                (primitive.kind == PrimitiveKind.HOLE and geometry.kind == ShapeKind.CIRCLE):
            center = geometry.center
            if center is not None and center.status in (EvidenceStatus.OBSERVED, EvidenceStatus.DERIVED) and \
                    center.value is not None and center.evidence_refs:
                center_label = "过孔中心" if primitive.kind == PrimitiveKind.VIA else "圆形孔中心"
                locations = [("center", center_label, center.value)]

        for endpoint, endpoint_label, point in locations:
            if point.frame_id != geometry.frame_id or point.x.unit != point.y.unit or \
                    point.x.unit != frame.unit or not point.x.value.is_finite() or not point.y.value.is_finite():
                continue
            label = f"{primitive.primitive_id} · {endpoint_label}"
            points.append({
                "label": label,
                "primitive_id": primitive.primitive_id,
                "primitive_kind": primitive.kind.value,
                "endpoint": endpoint,
                "evidence_status": fact.status.value,
                "frame_id": geometry.frame_id,
                "unit": point.x.unit.value,
                "x": format(point.x.value, "f"),
                "y": format(point.y.value, "f"),
                "board_id": board.identity.native_id,
                "pcb_ir_board_id": board.board_id,
            })

    # Avoid presenting ambiguous choices if malformed input repeated a display label.
    labels = Counter(point["label"] for point in points)
    return [point for point in points if labels[point["label"]] == 1]


def pcb_ir_point_distance_input(pcb_ir: object, board_id: str, point_a_label: str,
                                point_b_label: str) -> tuple[dict, dict]:
    """Build the exact point-distance request and a compact, honest source note."""
    points = pcb_ir_measurement_points(pcb_ir, board_id)
    a = [point for point in points if point["label"] == point_a_label]
    b = [point for point in points if point["label"] == point_b_label]
    if len(a) != 1 or len(b) != 1:
        raise ValueError("请从同一已校验 Board 选择两个已知测量点。")
    first, second = a[0], b[0]
    if first["frame_id"] != second["frame_id"] or first["unit"] != second["unit"]:
        raise ValueError("两个测量点的坐标框架或单位不同，不能直接计算。")
    payload = {
        "operation": "point_distance",
        "context": {"board_id": first["board_id"], "frame_id": first["frame_id"], "unit": first["unit"]},
        "precision": {"quantum": "0.001", "tolerance": "0", "uncertainty": "0"},
        "points": [[first["x"], first["y"]], [second["x"], second["y"]]],
    }
    origin = {
        "kind": "pcb_ir_measurement_points",
        "pcb_ir_board_id": first["pcb_ir_board_id"],
        "board_id": first["board_id"],
        "frame_id": first["frame_id"],
        "unit": first["unit"],
        "physical_unit_verified": False,
        "points": [{key: point[key] for key in (
            "primitive_id", "primitive_kind", "endpoint", "evidence_status",
        )} for point in (first, second)],
    }
    if isinstance(pcb_ir.get("payload_sha256"), str):
        origin["pcb_ir_payload_sha256"] = pcb_ir["payload_sha256"]
    return payload, origin


def offline_example_path(filename: str) -> Path | None:
    if filename not in OFFLINE_EXAMPLES:
        return None
    roots = (
        Path(sys.executable).resolve().parent / "examples",
        Path(__file__).resolve().parents[3] / "examples",
    )
    return next((root / filename for root in roots if (root / filename).is_file()), None)


def _panel_check_receipt(value: object) -> dict | None:
    if not isinstance(value, dict) or value.get("schema_version") != "pcb-agent-panel-check/1":
        return None
    cli, extension, opening, recovery = (value.get("cli"), value.get("extension_registry"),
                                        value.get("panel_open"), value.get("recovery"))
    if not all(isinstance(item, dict) for item in (cli, extension, opening)):
        return None
    if recovery is None:
        callback = extension.get("dashboard_callback_registered")
        recovery_action = (
            "start_eda" if cli.get("connected") is not True else
            "confirm_panel" if callback is True else
            "import_extension" if callback is False else "open_eda_window"
        )
        recovery = {"action": recovery_action, "extension_filename": None,
                    "steps": list(_PANEL_RECOVERY_STEPS[recovery_action]),
                    "commands": list(_PANEL_RECOVERY_COMMANDS[recovery_action])}
    if not isinstance(recovery, dict):
        return None
    if recovery.get("action") not in {"start_eda", "open_eda_window", "import_extension", "check_session",
                                       "confirm_panel", "check_panel_status"}:
        return None
    expected_steps = _PANEL_RECOVERY_STEPS[recovery["action"]]
    if "steps" not in recovery:
        recovery = {**recovery, "steps": list(expected_steps)}
    if recovery.get("steps") != list(expected_steps):
        return None
    expected_commands = _PANEL_RECOVERY_COMMANDS[recovery["action"]]
    if "commands" not in recovery:
        recovery = {**recovery, "commands": list(expected_commands)}
    if recovery.get("commands") != list(expected_commands):
        return None
    extension_filename = recovery.get("extension_filename")
    if extension_filename is not None and (not isinstance(extension_filename, str) or
            not re.fullmatch(r"pcb-agent_v[A-Za-z0-9._+-]{1,64}\.eext", extension_filename)):
        return None
    if cli.get("status") not in {"observed", "unknown"} or extension.get("status") not in {"observed", "unknown"}:
        return None
    if any(cli.get(key) is not None and type(cli.get(key)) is not bool for key in ("connected", "version_match")):
        return None
    for key in ("client_version", "bridge_version"):
        if cli.get(key) is not None and (not isinstance(cli[key], str) or len(cli[key]) > 128):
            return None
    if extension.get("recognized") is not None and type(extension.get("recognized")) is not bool:
        return None
    if extension.get("dashboard_callback_registered") is not None and \
            type(extension.get("dashboard_callback_registered")) is not bool:
        return None
    for key in ("session_count", "inspected_sessions"):
        if extension.get(key) is not None and (type(extension[key]) is not int or extension[key] < 0):
            return None
    if extension.get("session_count") is not None and extension.get("inspected_sessions") is not None and \
            extension["inspected_sessions"] > extension["session_count"]:
        return None
    if opening.get("status") not in {"open_requested_unconfirmed", "unavailable", "ambiguous", "unknown"} or \
            type(opening.get("open_requested")) is not bool or type(opening.get("panel_display_confirmed")) is not bool or \
            opening.get("panel_display_confirmed") is not False or opening.get("design_writes") != 0:
        return None
    if type(value.get("panel_display_confirmed")) is not bool or value["panel_display_confirmed"] or \
            value.get("project_read") is not False or value.get("design_writes") != 0:
        return None
    live_sessions = opening.get("live_user_session_count")
    if type(live_sessions) is not int or live_sessions < 0:
        return None
    recorded_at = value.get("generated_at")
    if not isinstance(recorded_at, str) or len(recorded_at) > 40:
        return None
    return {
        "schema_version": value["schema_version"], "generated_at": recorded_at,
        "cli": {key: cli.get(key) for key in
                ("status", "connected", "version_match", "client_version", "bridge_version")},
        "extension_registry": {key: extension.get(key) for key in
                               ("status", "recognized", "dashboard_callback_registered", "session_count", "inspected_sessions")},
        "panel_open": {
            "status": opening["status"], "reason_code": opening.get("reason_code")
            if isinstance(opening.get("reason_code"), str) and len(opening["reason_code"]) <= 64 else "unknown",
            "callback_registered": opening.get("callback_registered")
            if type(opening.get("callback_registered")) is bool else None,
            "live_user_session_count": live_sessions,
            "open_requested": opening["open_requested"],
            "panel_display_confirmed": False,
        },
        "recovery": {"action": recovery["action"], "extension_filename": extension_filename,
                      "steps": list(expected_steps),
                      "commands": list(expected_commands)},
        "panel_display_confirmed": False, "project_read": False,
        "eda_access": True, "design_writes": 0,
    }


def _host_diagnostics_receipt(value: object) -> dict | None:
    if not isinstance(value, dict) or value.get("schema_version") != "pcb-agent-host-diagnostics/1":
        return None
    panel, kernel, cli = value.get("panel"), value.get("kernel"), value.get("cli")
    extension, capture = value.get("extension_registry"), value.get("current_project_capture")
    if not all(isinstance(item, dict) for item in (panel, kernel, cli, extension, capture)):
        return None
    origin = panel.get("iframe_origin")
    if type(panel.get("active")) is not bool or not (origin is None or isinstance(origin, str) and len(origin) <= 256):
        return None
    if type(kernel.get("authenticated")) is not bool:
        return None
    host_transport = value.get("host_transport")
    if host_transport is None:
        safe_host_transport = {"status": "unknown", "reason": "not_recorded"}
    elif not isinstance(host_transport, dict) or host_transport.get("status") not in (
            "connected", "unavailable", "unknown"):
        return None
    elif host_transport["status"] == "connected":
        if host_transport.get("transport") != "SYS_WebSocket" or \
                host_transport.get("evidence") != "authenticated_kernel_roundtrip" or kernel.get("authenticated") is not True:
            return None
        safe_host_transport = {
            "status": "connected", "transport": "SYS_WebSocket",
            "evidence": "authenticated_kernel_roundtrip",
        }
    elif host_transport["status"] == "unavailable":
        reason = host_transport.get("reason")
        allowed_reasons = {"eda_websocket_api_unavailable", "eda_websocket_methods_unavailable"}
        if reason not in allowed_reasons:
            return None
        safe_host_transport = {"status": "unavailable", "reason": reason}
    else:
        reason = host_transport.get("reason")
        allowed_reasons = {"host_transport_probe_failed", "kernel_transport_state_unknown",
                           "requires_running_plugin_iframe",
                           "kernel_transport_not_established"}
        if reason not in allowed_reasons:
            return None
        safe_host_transport = {"status": "unknown", "reason": reason}
    next_step = value.get("next_step")
    allowed_next_steps = {"start_or_restart_client", "open_panel_diagnostics",
                          "import_extension_then_open_panel"}
    if next_step is not None and next_step not in allowed_next_steps:
        return None
    if cli.get("status") not in ("observed", "unknown") or \
            extension.get("status") not in ("observed", "unknown"):
        return None
    if capture.get("status") not in ("observed", "unavailable") or not isinstance(capture.get("statistics"), dict):
        return None
    statistics = {}
    for key in ("components", "logicalPins", "physicalPads", "nets"):
        fact = capture["statistics"].get(key)
        if not isinstance(fact, dict) or fact.get("status") not in {"observed", "unknown"}:
            return None
        count = fact.get("count")
        if fact["status"] == "observed" and (type(count) is not int or count < 0):
            return None
        statistics[key] = {"status": fact["status"], **({"count": count} if fact["status"] == "observed" else {})}
    if value.get("status") not in ("complete", "partial") or value.get("design_writes") != 0 or \
            type(value.get("identity_authenticated")) is not bool or value["identity_authenticated"] or \
            value.get("eda_access") is not True:
        return None
    if value["status"] == "complete" and (cli["status"] != "observed" or
            extension["status"] != "observed" or extension.get("complete") is not True or
            capture["status"] != "observed" or
            (host_transport is not None and safe_host_transport["status"] != "connected")):
        return None
    generated_at = value.get("generated_at")
    if not isinstance(generated_at, str) or len(generated_at) > 40:
        return None
    safe_cli = {"status": cli["status"]}
    if cli["status"] == "observed":
        if type(cli.get("connected")) is not bool or type(cli.get("version_match")) is not bool or \
                cli.get("mode") not in ("online", "half_offline", "offline", "unknown"):
            return None
        safe_cli.update({key: cli[key] for key in ("connected", "version_match", "mode")})
        for key in ("client_version", "bridge_version"):
            if cli.get(key) is not None and (not isinstance(cli[key], str) or len(cli[key]) > 128):
                return None
            safe_cli[key] = cli.get(key)
    elif not isinstance(cli.get("reason"), str) or not cli["reason"] or len(cli["reason"]) > 64 or \
            any(char not in "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-" for char in cli["reason"]):
        return None
    safe_extension = {"status": extension["status"]}
    if extension["status"] == "observed":
        dashboard_callback_registered = extension.get("dashboard_callback_registered")
        if type(extension.get("recognized")) is not bool or type(extension.get("complete")) is not bool or \
                dashboard_callback_registered is not None and type(dashboard_callback_registered) is not bool or \
                any(type(extension.get(key)) is not int or extension[key] < 0
                    for key in ("session_count", "inspected_sessions")) or \
                extension["inspected_sessions"] > extension["session_count"]:
            return None
        safe_extension.update({key: extension[key] for key in
                               ("recognized", "complete", "session_count", "inspected_sessions")})
        safe_extension["dashboard_callback_registered"] = dashboard_callback_registered
    elif not isinstance(extension.get("reason"), str) or not extension["reason"] or len(extension["reason"]) > 64 or \
            any(char not in "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-" for char in extension["reason"]):
        return None
    document_type = capture.get("document_type")
    if document_type not in ("schematic", "pcb", "unknown"):
        return None
    safe_capture = {
        "status": capture["status"],
        "project_selected": capture.get("project_selected") is True,
        "current_document_selected": capture.get("current_document_selected") is True,
        "document_type": document_type,
        "statistics": statistics,
    }
    if capture.get("status") == "unavailable" and isinstance(capture.get("reason"), str) and \
            0 < len(capture["reason"]) <= 64 and all(
                char in "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-" for char in capture["reason"]):
        safe_capture["reason"] = capture["reason"]
    safe = {
        "schema_version": value["schema_version"], "generated_at": generated_at,
        "status": "partial" if host_transport is None and value["status"] == "complete" else value["status"],
        "panel": {"active": panel["active"], "iframe_origin": origin},
        "kernel": {"authenticated": kernel["authenticated"]}, "host_transport": safe_host_transport,
        "cli": safe_cli,
        "extension_registry": safe_extension, "current_project_capture": safe_capture,
        "eda_access": True, "design_writes": 0, "identity_authenticated": False,
    }
    if next_step is not None:
        safe["next_step"] = next_step
    return safe


def _host_diagnostics_next_step(details: dict) -> str | None:
    """Turn the saved host-check action into a concrete offline UI instruction."""
    action = details.get("next_step")
    if action == "start_or_restart_client":
        return "启动或重启版本匹配的嘉立创 EDA Pro 后重新检查"
    if action == "import_extension_then_open_panel":
        return "通过扩展管理器导入 PCB-Agent，再打开面板"
    if action != "open_panel_diagnostics":
        return None

    capture = details.get("current_project_capture")
    registry = details.get("extension_registry")
    callback_registered = isinstance(registry, dict) and registry.get("dashboard_callback_registered") is True
    if isinstance(capture, dict):
        if capture.get("project_selected") is not True:
            prefix = "CLI 已发现 PCB-Agent Dashboard 回调；" if callback_registered else ""
            return f"{prefix}先在 EDA 打开并选中工程，再打开 PCB-Agent 面板运行宿主诊断"
        if capture.get("current_document_selected") is not True:
            return "在 EDA 选中 PCB 或原理图文档，再打开 PCB-Agent 面板运行宿主诊断"
    return "打开 PCB-Agent 面板运行宿主诊断"


_AUTODESIGN_REVIEW_OBJECTIVES = (
    "via_count", "route_length_mm", "route_bend_count",
    "negotiated_congestion_penalty", "hpwl", "functional_group_spread",
    "movement_from_current", "placement_spread",
)
_AUTODESIGN_REPAIR_CATEGORIES = {
    "unrouted_nets", "pad_contact", "obstacle_clearance", "net_clearance",
    "via_constraint", "congestion", "route_integrity", "no_feasible_route",
}


def _autodesign_review_receipt(value: object) -> dict | None:
    if not isinstance(value, dict) or value.get("schema") != "pcb-agent-autodesign-review/1":
        return None
    expected = {
        "schema", "status", "source", "candidate_count",
        "eligible_candidate_count", "pareto_candidate_count",
        "pareto_candidate_ids", "selected", "selection", "gate", "limitations",
    }
    if (set(value) not in (expected, expected | {"repair_summary"}) or
            value.get("status") not in {"candidate", "infeasible"} or
            value.get("source") not in {"task_result", "imported_result", "unknown"}):
        return None
    counts = []
    for key in ("candidate_count", "eligible_candidate_count", "pareto_candidate_count"):
        count = value.get(key)
        if type(count) is not int or count < 0 or count > 10000:
            return None
        counts.append(count)
    pareto_ids = value.get("pareto_candidate_ids")
    if not isinstance(pareto_ids, list) or len(pareto_ids) != counts[2] or any(
            not isinstance(item, str) or not item or len(item) > 128 for item in pareto_ids):
        return None

    def candidate(candidate):
        if candidate is None:
            return None
        if not isinstance(candidate, dict) or set(candidate) != {
                "candidate_id", "eligible", "pareto_optimal", "routing_status",
                "independent_verification_status", "metrics"}:
            return None
        identity = candidate.get("candidate_id")
        if identity is not None and (not isinstance(identity, str) or len(identity) > 128):
            return None
        if (type(candidate.get("eligible")) is not bool or
                type(candidate.get("pareto_optimal")) is not bool or
                candidate.get("routing_status") not in {"routed", "partial", "unknown"} or
                candidate.get("independent_verification_status") not in {"pass", "fail", "partial", "unknown"}):
            return None
        metrics = candidate.get("metrics")
        if not isinstance(metrics, dict) or set(metrics) != set(_AUTODESIGN_REVIEW_OBJECTIVES) or any(
                item is not None and (not isinstance(item, str) or len(item) > 128) for item in metrics.values()):
            return None
        return {
            "candidate_id": identity, "eligible": candidate["eligible"],
            "pareto_optimal": candidate["pareto_optimal"],
            "routing_status": candidate["routing_status"],
            "independent_verification_status": candidate["independent_verification_status"],
            "metrics": {key: metrics[key] for key in _AUTODESIGN_REVIEW_OBJECTIVES},
        }

    selected = candidate(value.get("selected"))
    selection = value.get("selection")
    if (not isinstance(selection, dict) or
            set(selection) != {"policy", "objectives", "selected_candidate_id"} or
            not isinstance(selection.get("policy"), str) or len(selection["policy"]) > 128 or
            not isinstance(selection.get("objectives"), list) or
            any(item not in _AUTODESIGN_REVIEW_OBJECTIVES for item in selection["objectives"])):
        return None
    selected_id = selection.get("selected_candidate_id")
    if selected_id is not None and (not isinstance(selected_id, str) or len(selected_id) > 128):
        return None
    gate = value.get("gate")
    if not isinstance(gate, dict) or set(gate) != {
            "independent_verification", "native_drc", "electrical_connectivity",
            "manufacturing_validation", "eda_access", "design_writes"}:
        return None
    if (gate.get("independent_verification") not in {"pass", "fail", "partial", "unknown"} or
            gate.get("native_drc") != "not_performed" or
            gate.get("electrical_connectivity") != "not_performed" or
            gate.get("manufacturing_validation") != "not_performed" or
            gate.get("eda_access") is not False or gate.get("design_writes") != 0):
        return None
    limitations = value.get("limitations")
    if not isinstance(limitations, list) or not limitations or any(
            not isinstance(item, str) or not item or len(item) > 512 for item in limitations):
        return None
    repair_summary = value.get("repair_summary")
    if repair_summary is not None:
        if (not isinstance(repair_summary, dict) or set(repair_summary) != {
                "status", "source", "selected_from_repair", "attempted_count",
                "verified_count", "categories", "affected_net_count"} or
                repair_summary.get("status") not in {
                    "repair_selected", "baseline_retained", "repair_blocked",
                    "no_repair_needed", "unknown"} or
                repair_summary.get("source") not in {"baseline", "repair", "unknown"} or
                type(repair_summary.get("selected_from_repair")) is not bool or
                (repair_summary["selected_from_repair"] != (repair_summary["source"] == "repair"))):
            return None
        attempted = repair_summary.get("attempted_count")
        verified = repair_summary.get("verified_count")
        categories = repair_summary.get("categories")
        affected_count = repair_summary.get("affected_net_count")
        if (type(attempted) is not int or not 0 <= attempted <= 2 or
                type(verified) is not int or not 0 <= verified <= attempted or
                not isinstance(categories, list) or len(categories) > len(_AUTODESIGN_REPAIR_CATEGORIES) or
                any(not isinstance(item, str) or item not in _AUTODESIGN_REPAIR_CATEGORIES
                    for item in categories) or len(categories) != len(set(categories)) or
                (affected_count is not None and
                 (type(affected_count) is not int or not 0 <= affected_count <= 2048))):
            return None
        if (repair_summary["status"] == "repair_selected" and
                (repair_summary["source"] != "repair" or attempted == 0 or verified == 0)):
            return None
        if (repair_summary["source"] == "repair" and
                (repair_summary["status"] != "repair_selected" or
                 repair_summary["selected_from_repair"] is not True)):
            return None
        if (repair_summary["status"] == "baseline_retained" and attempted == 0) or (
                repair_summary["status"] == "no_repair_needed" and attempted != 0):
            return None
    return {
        "schema": value["schema"], "status": value["status"],
        "source": value["source"], "candidate_count": counts[0],
        "eligible_candidate_count": counts[1], "pareto_candidate_count": counts[2],
        "pareto_candidate_ids": list(pareto_ids), "selected": selected,
        "selection": {"policy": selection["policy"],
                       "objectives": list(selection["objectives"]),
                       "selected_candidate_id": selected_id},
        "gate": {key: gate[key] for key in (
            "independent_verification", "native_drc", "electrical_connectivity",
            "manufacturing_validation", "eda_access", "design_writes")},
        "repair_summary": (None if repair_summary is None else {
            "status": repair_summary["status"],
            "source": repair_summary["source"],
            "selected_from_repair": repair_summary["selected_from_repair"],
            "attempted_count": repair_summary["attempted_count"],
            "verified_count": repair_summary["verified_count"],
            "categories": list(repair_summary["categories"]),
            "affected_net_count": repair_summary["affected_net_count"],
        }),
        "limitations": list(limitations),
    }


def _design_report_receipt(value: object) -> dict | None:
    if not isinstance(value, dict) or value.get("schema") != "pcb-agent-design-report/1":
        return None
    expected = {
        "schema", "generated_at", "source", "task", "candidate_result",
        "manufacturing_cost_comparison", "evidence", "limitations",
    }
    if set(value) != expected or value.get("source") not in {"task_result", "imported_result", "unknown"}:
        return None
    generated_at = value.get("generated_at")
    if not isinstance(generated_at, str) or not generated_at or len(generated_at) > 128:
        return None
    task = value.get("task")
    if task is not None:
        task_keys = {"task_id", "task_type", "status", "input_sha256", "target_sha256", "result_sha256"}
        if not isinstance(task, dict) or set(task) != task_keys:
            return None
        if (not isinstance(task["task_id"], str) or not task["task_id"] or len(task["task_id"]) > 128 or
                task["task_type"] != "design.autoplan" or
                task["status"] not in {"accepted", "running", "succeeded", "failed", "cancelled", "outcome_unknown"}):
            return None
        for key in ("input_sha256", "target_sha256", "result_sha256"):
            digest = task[key]
            if digest is not None and (not isinstance(digest, str) or not re.fullmatch(r"[a-f0-9]{64}", digest)):
                return None
    candidate = value.get("candidate_result")
    if (not isinstance(candidate, dict) or candidate.get("schema") != "pcb-agent-autodesign/1" or
            candidate.get("status") not in {"candidate", "infeasible"}):
        return None
    for key in ("candidate_count", "eligible_candidate_count"):
        count = candidate.get(key)
        if type(count) is not int or count < 0 or count > 10000:
            return None
    pareto_ids = candidate.get("pareto_candidate_ids")
    if (not isinstance(pareto_ids, list) or len(pareto_ids) > 10000 or
            any(not isinstance(item, str) or not item or len(item) > 128 for item in pareto_ids)):
        return None
    evidence = value.get("evidence")
    evidence_keys = {
        "software_independent_verification", "eda_access", "design_writes", "native_drc",
        "electrical_connectivity", "manufacturing_validation", "save_reopen",
    }
    if (not isinstance(evidence, dict) or set(evidence) != evidence_keys or
            evidence.get("software_independent_verification") not in {"pass", "fail", "partial", "unknown"} or
            evidence.get("eda_access") is not False or evidence.get("design_writes") != 0 or
            any(evidence.get(key) != "not_performed" for key in (
                "native_drc", "electrical_connectivity", "manufacturing_validation", "save_reopen"))):
        return None
    limitations = value.get("limitations")
    if (not isinstance(limitations, list) or not limitations or len(limitations) > 32 or
            any(not isinstance(item, str) or not item or len(item) > 512 for item in limitations)):
        return None
    manufacturing = value.get("manufacturing_cost_comparison")
    if manufacturing is not None:
        if (not isinstance(manufacturing, dict) or set(manufacturing) != {"task_id", "result"} or
                not isinstance(manufacturing["task_id"], str) or not manufacturing["task_id"] or
                len(manufacturing["task_id"]) > 128 or not isinstance(manufacturing["result"], dict)):
            return None
    return {
        "schema": value["schema"], "generated_at": generated_at, "source": value["source"],
        "task": task, "candidate_result": candidate,
        "manufacturing_cost_comparison": manufacturing, "evidence": dict(evidence),
        "limitations": list(limitations),
    }


def analyze_offline_file(path: Path) -> dict:
    """Run the deterministic core on a user-selected, bounded offline input file."""
    if path.suffix.lower() == ".csv":
        report = {
            "schema_version": "pcb-agent-bom-cost-result/1",
            "recorded_at": datetime.now(timezone.utc).isoformat(),
            "analysis": "bom_cost_optimization",
            "status": "invalid",
            "eda_access": False,
            "design_writes": 0,
            "input_project_identity_authenticated": False,
        }
        try:
            from pcb_agent.ipc.bom_cost_csv import parse_bom_cost_input_csv
            from pcb_agent.ipc.bom_cost_task import run_bom_cost_task

            with path.open("rb") as stream:
                raw = stream.read(4 * 1024 * 1024 + 1)
            if len(raw) > 4 * 1024 * 1024:
                raise ValueError("invalid_csv_size")
            report["input_sha256"] = hashlib.sha256(raw).hexdigest()
            report["input_size"] = len(raw)
            bom_input = parse_bom_cost_input_csv(raw.decode("utf-8-sig"))
            result = run_bom_cost_task(bom_input)
            report.update(status="complete", input=bom_input, result=result)
        except (OSError, UnicodeError, TypeError, ValueError, KeyError, RecursionError):
            report["reason_code"] = "bom_cost_csv_import_invalid"
        return report
    if path.suffix.lower() == ".kicad_pcb":
        report = {
            "schema_version": "pcb-agent-kicad-pcb-import/2",
            "recorded_at": datetime.now(timezone.utc).isoformat(),
            "analysis": "kicad_pcb_import",
            "status": "unknown",
            "eda_access": False,
            "design_writes": 0,
            "input_project_identity_authenticated": False,
        }
        try:
            from pcb_agent.adapters.kicad.pcb_import import read_kicad_pcb_file

            imported = read_kicad_pcb_file(path)
        except (OSError, UnicodeError, ValueError, RecursionError) as error:
            report["reason_code"] = getattr(error, "code", "kicad_pcb_import_invalid")
            return report
        if not isinstance(imported, dict) or imported.get("schema_version") != report["schema_version"]:
            report["reason_code"] = "kicad_pcb_import_result_invalid"
            return report
        report.update(imported, recorded_at=report["recorded_at"], analysis="kicad_pcb_import",
                      input_project_identity_authenticated=False)
        return report
    report = {
        "schema_version": "pcb-agent-offline-analysis/1",
        "recorded_at": datetime.now(timezone.utc).isoformat(),
        "status": "unknown", "analysis": "unknown",
        "eda_access": False, "design_writes": 0,
        "input_project_identity_authenticated": False,
    }
    try:
        artifact = read_json_artifact(path)
        report.update(input_sha256=artifact.sha256, input_size=artifact.size)
        payload = artifact.value
        if (isinstance(payload, dict) and
                isinstance(payload.get("pcb_ir"), dict) and
                isinstance(payload.get("board_id"), str) and
                isinstance(payload.get("grid_pitch_mm_candidates"), list)):
            return _analyze_routing_retry_request(
                payload, input_sha256=artifact.sha256, input_size=artifact.size,
            )
        if isinstance(payload, dict) and payload.get("schema_version") == "pcb-agent-autodesign-preview/1":
            request = payload.get("input")
            return _analyze_autodesign_ir_request(
                request, report_reopened=True, source_receipt_sha256=artifact.sha256,
            )
        if isinstance(payload, dict) and all(
                key in payload for key in ("pcb_ir", "board_id", "grid_pitch_mm", "rules")):
            return _analyze_autodesign_ir_request(
                payload, input_sha256=artifact.sha256, input_size=artifact.size,
            )
        review = _autodesign_review_receipt(payload)
        if review is not None:
            report.update(
                schema_version="pcb-agent-autodesign-review/1", analysis="autodesign_review",
                status="observed", review=review, report_reopened=True,
                input_project_identity_authenticated=False,
            )
            return report
        if isinstance(payload, dict) and payload.get("schema") == "pcb-agent-autodesign-review/1":
            report.update(analysis="autodesign_review", status="invalid",
                          reason_code="autodesign_review_receipt_invalid", report_reopened=False)
            return report
        design_report = _design_report_receipt(payload)
        if design_report is not None:
            report.update(
                schema_version="pcb-agent-design-report/1", analysis="design_report",
                status="observed", design_report=design_report, report_reopened=True,
                input_project_identity_authenticated=False,
            )
            return report
        if isinstance(payload, dict) and payload.get("schema") == "pcb-agent-design-report/1":
            report.update(analysis="design_report", status="invalid",
                          reason_code="design_report_receipt_invalid", report_reopened=False)
            return report
        if (isinstance(payload, dict) and
                payload.get("schema_version") == "pcb-agent-design-plan-receipt/1" and
                payload.get("plan_kind") == "routing_from_pcb_ir_grid_retry"):
            result = payload.get("result")
            retry = result.get("grid_retry") if isinstance(result, dict) else None
            trials = retry.get("trials") if isinstance(retry, dict) else None
            if (not isinstance(result, dict) or result.get("schema") != "pcb-agent-routing-ir/1" or
                    not isinstance(retry, dict) or not isinstance(trials, list) or len(trials) > 3):
                report.update(analysis="routing_ir_retry", status="invalid",
                              reason_code="routing_ir_retry_receipt_invalid", report_reopened=False)
            else:
                report.update(schema_version="pcb-agent-routing-retry-preview/1",
                              analysis="routing_ir_retry", status="observed",
                              result=result, retry=retry, report_reopened=True,
                              input_project_identity_authenticated=False)
            return report
        source_report = None
        panel_check = _panel_check_receipt(payload)
        if panel_check is not None:
            report.update(
                schema_version="pcb-agent-panel-check/1", analysis="panel_check_report",
                status="observed" if panel_check["cli"]["status"] == "observed" and
                panel_check["extension_registry"]["status"] == "observed" else "partial",
                panel_check=panel_check, report_reopened=True,
                input_project_identity_authenticated=False,
            )
            return report
        if isinstance(payload, dict) and payload.get("schema_version") == "pcb-agent-panel-check/1":
            report.update(analysis="panel_check_report", status="invalid",
                          reason_code="panel_check_receipt_invalid", report_reopened=False)
            return report
        host_diagnostics = _host_diagnostics_receipt(payload)
        if host_diagnostics is not None:
            report.update(
                schema_version="pcb-agent-host-diagnostics/1", analysis="host_diagnostics_report",
                status="complete" if host_diagnostics["status"] == "complete" else "partial",
                host_diagnostics=host_diagnostics, report_reopened=True,
                input_project_identity_authenticated=False,
            )
            return report
        if isinstance(payload, dict) and payload.get("schema_version") == "pcb-agent-host-diagnostics/1":
            wrapped_host_diagnostics = _host_diagnostics_receipt(payload.get("host_diagnostics"))
            if wrapped_host_diagnostics is not None:
                report.update(
                    schema_version="pcb-agent-host-diagnostics/1", analysis="host_diagnostics_report",
                    status="complete" if wrapped_host_diagnostics["status"] == "complete" else "partial",
                    host_diagnostics=wrapped_host_diagnostics, report_reopened=True,
                    input_project_identity_authenticated=False,
                )
                return report
            report.update(analysis="host_diagnostics_report", status="invalid",
                          reason_code="host_diagnostics_receipt_invalid", report_reopened=False)
            return report
        if isinstance(payload, dict) and payload.get("schema_version") == "pcb-agent-bom-cost-result/1":
            from pcb_agent.ipc.bom_cost_task import run_bom_cost_task

            bom_input = payload.get("input")
            result = run_bom_cost_task(bom_input)
            report.update(
                schema_version="pcb-agent-bom-cost-result/1", analysis="bom_cost_optimization",
                status="complete", input=bom_input, result=result, report_reopened=True,
            )
            return report
        if isinstance(payload, dict) and payload.get("schema_version") in {
                "pcb-agent-kicad-pcb-import/1", "pcb-agent-kicad-pcb-import/2"}:
            report = dict(payload)
            report["analysis"] = "kicad_pcb_import"
            report["status"] = "partial"
            report["report_reopened"] = True
            report["source_file_reloaded"] = False
            report["report_sha256"] = artifact.sha256
            report["source_path"] = None
            report["eda_access"] = False
            report["design_writes"] = 0
            report["input_project_identity_authenticated"] = False
            return report
        if isinstance(payload, dict) and payload.get("schema_version") == "pcb-agent-analysis-report/1":
            source_report = payload
            payload = payload.get("pcb_ir")
            report["analysis"] = "pcb_analysis_report"
            report["source_report"] = {
                "scope": source_report.get("scope"),
                "read_only": source_report.get("read_only"),
                "design_writes": source_report.get("design_writes"),
                "limitations": source_report.get("limitations", []),
            }
        elif isinstance(payload, dict) and payload.get("schema_version") == "pcb-agent-offline-analysis/1":
            source_report = payload
            reopened_host_diagnostics = _host_diagnostics_receipt(source_report.get("host_diagnostics"))
            if reopened_host_diagnostics is not None:
                return {
                    "schema_version": "pcb-agent-host-diagnostics/1",
                    "analysis": "host_diagnostics_report",
                    "status": "complete" if reopened_host_diagnostics["status"] == "complete" else "partial",
                    "host_diagnostics": reopened_host_diagnostics,
                    "report_reopened": True,
                    "input_sha256": artifact.sha256,
                    "eda_access": False,
                    "design_writes": 0,
                    "input_project_identity_authenticated": False,
                }
            payload = payload.get("pcb_ir")
            if payload is None:
                geometry_input = source_report.get("input")
                if isinstance(geometry_input, dict) and geometry_input.get("operation") in (
                    "relation", "area", "point_distance",
                ):
                    payload = geometry_input
            report["analysis"] = "pcb_offline_analysis_report"
            report["source_report"] = {
                "analysis": source_report.get("analysis"),
                "eda_access": source_report.get("eda_access"),
                "design_writes": source_report.get("design_writes"),
            }
        elif isinstance(payload, dict) and payload.get("schema_version") == "pcb-agent-geometry-result/1":
            source_report = payload
            payload = source_report.get("input")
            report["analysis"] = "pcb_geometry_result"
            report["source_report"] = {
                "eda_access": source_report.get("eda_access"),
                "design_writes": source_report.get("design_writes"),
            }
        if isinstance(source_report, dict) and isinstance(source_report.get("capture_summary"), dict):
            from pcb_agent.__main__ import _sanitize_capture_summary

            report["capture_summary"] = _sanitize_capture_summary(source_report["capture_summary"])
        if isinstance(source_report, dict) and isinstance(source_report.get("input_origin"), dict):
            report["input_origin"] = source_report["input_origin"]
        if isinstance(payload, dict) and all(name in payload for name in COMPARISON_FIELDS):
            from pcb_agent.adapters.lceda.capture_ir import capture_payload_to_ir

            report["analysis"] = "native_capture_conversion"
            editor_version = payload.get("editor_version")
            if not isinstance(editor_version, str) or not editor_version.strip():
                editor_version = "unknown"
            try:
                payload = to_dict(capture_payload_to_ir(payload, editor_version=editor_version))
            except CaptureError:
                raise
            except (TypeError, ValueError, KeyError, RecursionError):
                report["reason_code"] = "capture_ir_conversion_failed"
                return report
        if isinstance(payload, dict) and payload.get("schema_id") == "pcb-agent-project-ir/1":
            if report["analysis"] == "unknown":
                report["analysis"] = "pcb_ir_validation"
            try:
                model = decode_ir(json.dumps(payload, ensure_ascii=False, allow_nan=False), validate=False)
            except (TypeError, ValueError, RecursionError):
                report["reason_code"] = "pcb_ir_v1_decode_failed"
                return report
            diagnostics = validate_ir(model)
            errors = sum(item.level == DiagnosticLevel.ERROR for item in diagnostics)
            warnings = sum(item.level == DiagnosticLevel.WARNING for item in diagnostics)
            inventory = pcb_ir_inventory(model) if errors == 0 else None
            pose_preview = pcb_ir_pose_scene(payload) if errors == 0 else {
                "status": "unknown", "items": [], "skipped_count": 0,
                "reason": "pcb_ir_validation_failed",
            }
            pose_previews = [{"board_id": board.board_id,
                              "scene": pcb_ir_pose_scene(payload, board_id=board.board_id)}
                             for board in model.project.boards] if errors == 0 else []
            report.update(
                status="invalid" if errors else "valid", error_count=errors, warning_count=warnings,
                pcb_ir=to_dict(model),
                inventory=inventory,
                pose_preview=pose_preview,
                pose_previews=pose_previews,
                selected_board_id=pose_previews[0]["board_id"] if len(pose_previews) == 1 else None,
                diagnostics=[{
                    "level": item.level.value, "code": item.code, "message": item.message,
                    **({"entity_type": item.entity_type} if item.entity_type is not None else {}),
                    **({"entity_id": item.entity_id} if item.entity_id is not None else {}),
                } for item in diagnostics],
            )
        elif isinstance(payload, dict) and payload.get("operation") in ("relation", "area", "point_distance"):
            report["analysis"] = f"geometry_{payload['operation']}"
            report.update(result=evaluate_geometry(payload), status="complete", input=payload)
        else:
            report["reason_code"] = "unsupported_analysis_input"
    except CaptureError as error:
        report["reason_code"] = error.code
    except GeometryError as error:
        report["reason_code"] = f"geometry_{error}"
    return report


def _analyze_routing_retry_request(
    request: object, *, input_sha256: object = None, input_size: object = None,
) -> dict:
    """Run a bounded PCB-IR routing retry request in the offline launcher."""
    report = {
        "schema_version": "pcb-agent-routing-retry-preview/1",
        "recorded_at": datetime.now(timezone.utc).isoformat(),
        "analysis": "routing_ir_retry",
        "status": "invalid",
        "input": request,
        "eda_access": False,
        "design_writes": 0,
        "input_project_identity_authenticated": False,
        "verification_scope": (
            "bounded PCB-IR grid retries with independent grid verification; "
            "native DRC, electrical connectivity, manufacturing and EDA write-back not performed"
        ),
    }
    if isinstance(input_sha256, str):
        report["input_sha256"] = input_sha256
    if isinstance(input_size, int) and not isinstance(input_size, bool):
        report["input_size"] = input_size
    try:
        from pcb_agent.core.routing_retry import (
            decode_routing_retry_request, route_board_ir_with_grid_retries,
        )
        board, rules, pitches, ratline_pairs, ratline_capture = decode_routing_retry_request(request)
        result = route_board_ir_with_grid_retries(
            board, grid_pitch_mm_candidates=pitches, rules=rules or None,
            ratline_pairs=ratline_pairs, ratline_capture=ratline_capture,
        )
    except (ValueError, TypeError, ArithmeticError, RecursionError) as error:
        code = getattr(error, "code", None)
        report["reason_code"] = (
            code if isinstance(code, str) and code.startswith("routing_ir_")
            else "routing_ir_retry_input_invalid"
        )
        return report
    retry = result.get("grid_retry") if isinstance(result, dict) else None
    selected = retry.get("selected_grid_pitch_mm") if isinstance(retry, dict) else None
    selected_candidate = selected is not None and retry.get("selection_status") in {
        "verified_candidate_selected", "verified_ratline_pair_candidate_selected",
    }
    result_status = ("complete" if selected_candidate and result.get("status") == "candidate"
                     else "partial_candidate" if selected_candidate else "infeasible")
    report.update(
        status=result_status,
        board_id=board.board_id,
        result=result,
        retry=retry,
        selected_grid_pitch_mm=selected,
    )
    return report


def _analyze_autodesign_ir_request(
    request: object, *, input_sha256: object = None, input_size: object = None,
    report_reopened: bool = False, source_receipt_sha256: str | None = None,
) -> dict:
    """Generate and independently verify an offline PCB-IR design candidate."""
    report = {
        "schema_version": "pcb-agent-autodesign-preview/1",
        "recorded_at": datetime.now(timezone.utc).isoformat(),
        "analysis": "autodesign_from_pcb_ir",
        "status": "invalid",
        "input": request,
        "report_reopened": report_reopened,
        "eda_access": False,
        "design_writes": 0,
        "input_project_identity_authenticated": False,
        "verification_scope": (
            "PCB-IR-derived layout and route candidates with independent grid verification; "
            "no live EDA authentication, native DRC, electrical connectivity, manufacturing validation or write-back"
        ),
    }
    if isinstance(input_sha256, str):
        report["input_sha256"] = input_sha256
    if isinstance(input_size, int) and not isinstance(input_size, bool):
        report["input_size"] = input_size
    if source_receipt_sha256 is not None:
        report["source_receipt_sha256"] = source_receipt_sha256
    if report_reopened:
        report["recomputed_from_saved_input"] = True
    if isinstance(request, dict):
        try:
            canonical_request = json.dumps(
                request, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False,
            ).encode("utf-8")
            report["request_sha256"] = hashlib.sha256(canonical_request).hexdigest()
        except (TypeError, ValueError, RecursionError):
            report["reason_code"] = "autodesign_ir_input_invalid"
            return report
    from pcb_agent.core.autodesign import AutodesignError, run_autodesign
    from pcb_agent.core.autodesign_from_ir import (
        AutodesignIrError, build_autodesign_problem, decode_autodesign_ir_request,
    )
    try:
        board, rules, grid_pitch = decode_autodesign_ir_request(request)
        result = run_autodesign(build_autodesign_problem(board, rules, grid_pitch))
    except (AutodesignIrError, AutodesignError, TypeError, ValueError, ArithmeticError, RecursionError) as error:
        code = getattr(error, "code", None)
        report["reason_code"] = (code if isinstance(code, str) and code.startswith("autodesign_")
                                     else "autodesign_ir_input_invalid")
        return report
    selected = result.get("selected")
    chosen = result.get("chosen")
    verified = isinstance(chosen, dict) and chosen.get("independent_verification_status") == "pass"
    report.update(
        status="complete" if verified else "infeasible",
        board_id=board.board_id,
        result=result,
        candidate_count=len(result.get("candidates", [])),
        eligible_candidate_count=result.get("eligible_candidate_count", 0),
        pareto_candidate_count=len(result.get("pareto_candidate_ids", [])),
        selected_candidate_id=(selected.get("placement_candidate_id")
                               if isinstance(selected, dict) else None),
    )
    return report


def save_offline_report(path: Path, report: dict, *, input_path: Path) -> None:
    if path.resolve() == input_path.resolve():
        raise ValueError("report_must_not_overwrite_input")
    with path.open("x", encoding="utf-8") as stream:
        stream.write(json.dumps(report, ensure_ascii=False, indent=2, allow_nan=False) + "\n")


def read_only_cli_diagnostics(executable: str | Path | None = None) -> dict:
    """Return a bounded, path-free snapshot of the installed EDA CLI.

    The adapter already limits the command set and strips endpoint/session
    identities.  The launcher adds the same product boundary to the GUI
    result: documented capabilities are observations, never write permission.
    """
    report = {
        "schema_version": "pcb-agent-cli-diagnostics/1",
        "status": "unknown",
        "detected": None,
        "doctor": None,
        "capabilities": None,
        "extension_status": {
            "recognized": None,
            "session_count": None,
            "inspected_sessions": None,
            "complete": None,
            "dashboard_callback_registered": None,
        },
        "project_observation": {"status": "unknown", "design_writes": 0},
        "errors": [],
        "design_writes": 0,
    }
    try:
        resolved = str(executable) if executable is not None else (
            shutil.which("lceda-pro") or shutil.which("easyeda-pro")
        )
        if not resolved:
            report["detected"] = False
            report["errors"].append("official_executable_required")
            return report
        client = OfficialCli(resolved)
    except CliError as error:
        report["detected"] = False
        report["errors"].append(error.code)
        return report
    except (OSError, ValueError):
        report["detected"] = False
        report["errors"].append("official_executable_unavailable")
        return report

    report["detected"] = True
    try:
        report["doctor"] = client.read_only_status()
    except CliError as error:
        report["errors"].append(error.code)
    except (OSError, ValueError):
        report["errors"].append("cli_status_unavailable")
    try:
        summary = client.read_only_capability_summary()
        if isinstance(summary, dict) and summary.get("schema_version") == "jlc-eda-cli-capabilities/1":
            capabilities = summary.get("capabilities")
            if isinstance(capabilities, dict):
                report["capabilities"] = capabilities
            else:
                report["errors"].append("invalid_capability_summary")
        else:
            report["errors"].append("invalid_capability_summary")
    except CliError as error:
        report["errors"].append(error.code)
    except (OSError, ValueError):
        report["errors"].append("cli_capabilities_unavailable")
    try:
        extension_status = client.read_only_extension_status()
        if isinstance(extension_status, dict) and {
            "recognized", "session_count", "inspected_sessions", "complete",
        }.issubset(extension_status):
            recognized = extension_status["recognized"]
            complete = extension_status["complete"]
            report["extension_status"] = {
                "recognized": recognized if complete is True and (type(recognized) is bool or recognized is None) else None,
                "session_count": extension_status["session_count"]
                if isinstance(extension_status["session_count"], int)
                and not isinstance(extension_status["session_count"], bool)
                and extension_status["session_count"] >= 0 else None,
                "inspected_sessions": extension_status["inspected_sessions"]
                if isinstance(extension_status["inspected_sessions"], int)
                and not isinstance(extension_status["inspected_sessions"], bool)
                and extension_status["inspected_sessions"] >= 0 else None,
                "complete": complete if type(complete) is bool or complete is None else None,
                "dashboard_callback_registered": extension_status.get("dashboard_callback_registered")
                if type(extension_status.get("dashboard_callback_registered")) is bool
                or extension_status.get("dashboard_callback_registered") is None else None,
            }
        elif isinstance(extension_status, dict):
            report["errors"].append("invalid_extension_status")
    except CliError as error:
        report["errors"].append(error.code)
    except (OSError, ValueError):
        report["errors"].append("cli_extension_status_unavailable")

    report["project_observation"] = observe_unique_user_project(resolved)

    report["status"] = "observed" if report["doctor"] is not None or report["capabilities"] is not None else "unknown"
    return report


def observe_unique_user_project(executable: str | Path | None = None) -> dict:
    """Read the project tree only when the CLI sees one user session."""
    report = {"status": "unknown", "read_only": True, "design_writes": 0}
    try:
        client = OfficialCli(executable)
        sessions = client.read_only_sessions_value()
    except CliError as error:
        return {**report, "reason": error.code}
    candidates = [row for row in sessions if row.get("origin") == "user"]
    if not candidates:
        return {**report, "status": "unavailable", "reason": "no_active_user_session"}
    if len(candidates) != 1:
        return {**report, "status": "ambiguous", "reason": "multiple_active_user_sessions"}
    session = client._session_id_argument(candidates[0].get("sessionId"))
    if session is None:
        return {**report, "reason": "invalid_session_id"}
    try:
        evidence = Path("local/launcher-observe") / datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S.%fZ")
        runtime = FixedRuntime(executable or client.executable, evidence)
        value = runtime.invoke("inspect_project", session, {}, allow_read_only_failure=True)
    except CliError as error:
        return {**report, "reason": error.code}
    if not isinstance(value, dict):
        return {**report, "reason": "observation_value_invalid"}
    if value.get("ok") is not True:
        status = value.get("status")
        status = status if status in ("unavailable", "ambiguous") else "unknown"
        reason = "current_project_unavailable" if status == "unavailable" else \
            "project_tree_ambiguous" if status == "ambiguous" else "observation_unavailable"
        return {**report, "status": status, "reason": reason}
    boards = value.get("boards") if isinstance(value.get("boards"), list) else []
    pcbs = value.get("pcbs") if isinstance(value.get("pcbs"), list) else []
    schematics = value.get("schematics") if isinstance(value.get("schematics"), list) else []
    return {"status": value.get("status", "observed"), "read_only": True,
            "project_selected": isinstance(value.get("project"), dict),
            "current_document_selected": isinstance(value.get("current_document"), dict),
            "board_count": len(boards), "pcb_count": len(pcbs),
            "schematic_count": len(schematics),
            "observed_fields": {
                "project_tree": "observed",
                "board_pcb_schematic_links": "observed",
                "components_pins_pads_nets": "unknown",
                "connectivity": "unknown",
            },
            "limitation": value.get(
                "limitation",
                "工程树只读观察；器件、Pin、Pad、Net 和连通性尚未从当前工程捕获。",
            ),
            "design_writes": 0}


def _safe_project_observation(report: object) -> dict:
    """Keep only fixed project-tree counts and explicit data-coverage labels."""
    if not isinstance(report, dict):
        return {"status": "unknown", "read_only": True, "design_writes": 0}
    status = report.get("status")
    if status not in ("observed", "unavailable", "ambiguous", "unknown"):
        status = "unknown"
    safe = {"status": status, "read_only": True, "design_writes": 0}
    if status != "observed":
        reason = report.get("reason")
        safe["reason"] = reason if isinstance(reason, str) and reason in {
            "no_active_user_session", "multiple_active_user_sessions", "invalid_session_id",
            "current_project_unavailable", "project_tree_ambiguous", "observation_unavailable",
            "executable_unavailable", "cli_timeout", "cli_reported_failure", "invalid_json_envelope",
        } else "observation_unavailable"
        return safe
    for key in ("project_selected", "current_document_selected"):
        if type(report.get(key)) is bool:
            safe[key] = report[key]
    for key in ("board_count", "pcb_count", "schematic_count"):
        value = report.get(key)
        safe[key] = value if type(value) is int and value >= 0 else None
    fields = report.get("observed_fields")
    safe["observed_fields"] = {
        key: fields[key] if isinstance(fields, dict) and fields.get(key) in ("observed", "unknown") else "unknown"
        for key in ("project_tree", "board_pcb_schematic_links", "components_pins_pads_nets", "connectivity")
    }
    safe["limitation"] = "Current CLI observation covers only project/Board/document inventory; component and connectivity detail remains unknown."
    return safe


def sanitized_cli_diagnostics_report(report: dict) -> dict:
    """Return a path/session-free CLI snapshot suitable for saving or reuse."""
    allowed_doctor = ("connected", "version_match", "client_version", "bridge_version", "mode")
    doctor = report.get("doctor") if isinstance(report, dict) else None
    capabilities = report.get("capabilities") if isinstance(report, dict) else None
    extension_status = report.get("extension_status") if isinstance(report, dict) else None
    project_observation = report.get("project_observation") if isinstance(report, dict) else None
    safe = {
        "schema_version": "pcb-agent-cli-diagnostics-export/1",
        "status": report.get("status", "unknown") if isinstance(report, dict) else "unknown",
        "detected": report.get("detected") if isinstance(report, dict) else None,
        "doctor": {key: doctor.get(key) for key in allowed_doctor} if isinstance(doctor, dict) else None,
        "capabilities": {
            str(name): {"visibility": item.get("visibility", "unknown")}
            for name, item in capabilities.items()
            if isinstance(name, str) and isinstance(item, dict)
        } if isinstance(capabilities, dict) else None,
        "extension_status": {
            "recognized": extension_status.get("recognized"),
            "session_count": extension_status.get("session_count"),
            "inspected_sessions": extension_status.get("inspected_sessions"),
            "complete": extension_status.get("complete"),
            "dashboard_callback_registered": extension_status.get("dashboard_callback_registered")
            if type(extension_status.get("dashboard_callback_registered")) is bool
            or extension_status.get("dashboard_callback_registered") is None else None,
        } if isinstance(extension_status, dict) else None,
        "project_observation": _safe_project_observation(project_observation),
        "plugin_host_transport": {
            "status": "unknown", "reason": "requires_running_plugin_iframe",
        },
        "errors": [item for item in report.get("errors", []) if isinstance(item, str)]
        if isinstance(report, dict) and isinstance(report.get("errors"), list) else [],
        "design_writes": 0,
    }
    return safe


def save_cli_diagnostics_report(path: Path, report: dict) -> None:
    """Write the already-sanitized CLI summary to a new file only."""
    safe = sanitized_cli_diagnostics_report(report)
    with path.open("x", encoding="utf-8") as stream:
        stream.write(json.dumps(safe, ensure_ascii=False, indent=2, allow_nan=False) + "\n")


def save_project_observation_report(path: Path, report: dict) -> None:
    """Export only the path-free, read-only project-tree summary."""
    allowed = (
        "status", "read_only", "project_selected", "current_document_selected",
        "board_count", "pcb_count", "schematic_count", "observed_fields",
        "limitation", "design_writes",
    )
    safe = {key: report.get(key) for key in allowed} if isinstance(report, dict) else {}
    safe["schema_version"] = "pcb-agent-project-observation-export/1"
    with path.open("x", encoding="utf-8") as stream:
        stream.write(json.dumps(safe, ensure_ascii=False, indent=2, allow_nan=False) + "\n")


class KernelRunner:
    def __init__(self, origin: str = "", *, port: int = 49_621):
        self.origin = origin
        self.port = port
        self.events: Queue = Queue()
        self.stop_requested = threading.Event()
        self.thread = threading.Thread(target=self._run, name="pcb-agent-kernel", daemon=True)

    def start(self):
        self.thread.start()

    def stop(self):
        self.stop_requested.set()

    def _run(self):
        try:
            asyncio.run(self._serve())
        except KernelTaskError as error:
            self.events.put(("error", error.code))
        except ValueError:
            self.events.put(("error", "invalid_origin"))
        except Exception:
            self.events.put(("error", "kernel_start_failed"))
        finally:
            self.events.put(("stopped", None))

    async def _serve(self):
        server = KernelServer(allowed_origins=[self.origin], port=self.port)
        try:
            await server.start()
            self.events.put(("ready", (server.bound_port, server.pairing_token)))
            while not self.stop_requested.is_set():
                await asyncio.sleep(0.1)
        finally:
            await server.close()


def _kernel_start_error_message(error_code: str) -> str:
    if error_code == "service_port_unavailable":
        return (
            "本地内核无法启动：127.0.0.1:49621 已被占用。先检查是否已有 PCB-Agent 启动器在运行；"
            "若有，请切回该窗口并使用它当前显示的配对码。若无法确认占用者或配对码来源，"
            "不要终止该进程，也不要复用该配对码。确认自己启动的旧内核已停止后，再重试。"
        )
    if error_code == "invalid_origin":
        return "Origin 无效。请输入完整来源地址，不带路径、尾部斜杠或通配符。"
    return f"本地内核启动失败（{error_code}）。"


class KernelLauncher:
    def __init__(self, root):
        import tkinter as tk
        from tkinter import ttk

        self.root = root
        self.runner = None
        self.token = None
        self.closing = False
        self.background_events: Queue = Queue()
        self.background_jobs: set[str] = set()
        root.title("PCB-Agent 本地计算")
        root.minsize(720, 560)
        root.rowconfigure(0, weight=1)
        root.columnconfigure(0, weight=1)
        root.protocol("WM_DELETE_WINDOW", self.close)
        notebook = ttk.Notebook(root)
        self.notebook = notebook
        notebook.grid(sticky="nsew", padx=12, pady=12)
        offline = ttk.Frame(notebook, padding=16)
        self.offline_analysis_tab = offline
        notebook.add(offline, text="离线工程分析")
        self._build_offline_analysis(offline)
        frame = ttk.Frame(notebook, padding=20)
        notebook.add(frame, text="EDA 插件内核连接")
        ttk.Label(frame, text="PCB-Agent 本地内核", font=("Microsoft YaHei UI", 15, "bold")).grid(sticky="w")
        ttk.Label(frame, text="启动本地确定性计算内核（model.validate、geometry.evaluate、bom.cost.optimize）；不会启动或控制 EDA。",
                  wraplength=520).grid(sticky="w", pady=(10, 12))

        self.origin = tk.StringVar(value="")
        ttk.Label(frame, text="允许连接的 EDA Origin").grid(sticky="w")
        self.origin_entry = ttk.Entry(frame, textvariable=self.origin, width=64)
        self.origin_entry.grid(sticky="ew", pady=(4, 0))

        buttons = ttk.Frame(frame)
        buttons.grid(sticky="w", pady=14)
        self.start_button = ttk.Button(buttons, text="启动只读内核", command=self.start)
        self.start_button.grid(row=0, column=0, padx=(0, 8))
        self.copy_button = ttk.Button(buttons, text="复制配对码", command=self.copy_token, state="disabled")
        self.copy_button.grid(row=0, column=1, padx=(0, 8))
        self.stop_button = ttk.Button(buttons, text="停止内核", command=self.stop, state="disabled")
        self.stop_button.grid(row=0, column=2)

        self.status = tk.StringVar(value="尚未启动。仅监听本机 127.0.0.1:49621。")
        ttk.Label(frame, textvariable=self.status, wraplength=520).grid(sticky="w")
        self.manual_token = tk.StringVar(value="")
        self.manual_token_frame = ttk.Frame(frame)
        ttk.Label(self.manual_token_frame, text="剪贴板不可用，请选中下方配对码手动复制：").grid(sticky="w")
        ttk.Entry(self.manual_token_frame, textvariable=self.manual_token, width=64,
                  state="readonly").grid(sticky="ew", pady=(4, 0))
        self.manual_token_frame.grid_remove()
        ttk.Label(frame, text="没有可信的当前 IFrame 工程绑定；CLI 会话或手填身份不授权写入。"
                        "停止内核不会关闭任何 EDA 窗口。配对码只保存在本次进程内存。",
                  wraplength=520).grid(sticky="w", pady=(12, 0))
        cli_frame = ttk.LabelFrame(frame, text="嘉立创 EDA CLI 只读诊断", padding=10)
        cli_frame.grid(sticky="ew", pady=(18, 0))
        cli_frame.columnconfigure(1, weight=1)
        self.eda_executable = tk.StringVar(value="")
        ttk.Button(cli_frame, text="选择 EDA 程序", command=self.choose_eda_executable).grid(
            row=0, column=0, sticky="w", pady=(0, 10),
        )
        ttk.Entry(cli_frame, textvariable=self.eda_executable).grid(
            row=0, column=1, columnspan=2, sticky="ew", pady=(0, 10),
        )
        self.cli_diagnostics_button = ttk.Button(
            cli_frame, text="读取 CLI 诊断", command=self.query_cli_diagnostics,
        )
        self.cli_diagnostics_button.grid(row=1, column=0, sticky="nw", padx=(0, 10))
        self.cli_diagnostics_export_button = ttk.Button(
            cli_frame, text="导出诊断摘要 JSON", command=self.export_cli_diagnostics, state="disabled",
        )
        self.cli_diagnostics_export_button.grid(row=1, column=1, sticky="nw")
        self.cli_diagnostics_status = tk.StringVar(value="尚未查询；只读检查不会修改 EDA。")
        ttk.Label(cli_frame, textvariable=self.cli_diagnostics_status, wraplength=480).grid(
            row=1, column=2, sticky="w",
        )
        self.cli_diagnostics_output = tk.StringVar(value="检测状态、Bridge 版本、运行模式和能力目录均未知。")
        self.cli_diagnostics_report = None
        ttk.Label(cli_frame, textvariable=self.cli_diagnostics_output, wraplength=650).grid(
            row=2, column=0, columnspan=3, sticky="w", pady=(8, 0),
        )
        self.project_observation_button = ttk.Button(
            cli_frame, text="只读读取唯一活动工程", command=self.observe_current_project,
        )
        self.project_observation_button.grid(row=3, column=0, sticky="nw", pady=(10, 0))
        self.project_observation_export_button = ttk.Button(
            cli_frame, text="导出工程观察 JSON", command=self.export_project_observation, state="disabled",
        )
        self.project_observation_export_button.grid(row=3, column=1, sticky="nw", pady=(10, 0))
        self.project_observation_status = tk.StringVar(value="工程信息尚未读取；仅唯一用户会话可执行固定只读检查。")
        self.project_observation_report = None
        ttk.Label(cli_frame, textvariable=self.project_observation_status, wraplength=650).grid(
            row=4, column=0, columnspan=3, sticky="w", pady=(10, 0),
        )
        self.live_capture_button = ttk.Button(
            cli_frame, text="只读采集并分析当前工程", command=self.capture_current_project,
        )
        self.live_capture_button.grid(row=5, column=0, sticky="nw", pady=(10, 0))
        self.live_capture_status = tk.StringVar(value="仅唯一用户 EDA 会话；关联文档可能切换焦点，不修改设计。")
        ttk.Label(cli_frame, textvariable=self.live_capture_status, wraplength=650).grid(
            row=6, column=0, columnspan=3, sticky="w", pady=(10, 0),
        )
        root.after(100, self.poll)

    def _build_offline_analysis(self, frame):
        import tkinter as tk
        from tkinter import ttk
        from tkinter.scrolledtext import ScrolledText

        self.analysis_path = None
        self.analysis_report = None
        self.ir_distance_source_report = None
        self.ir_distance_points = {}
        frame.columnconfigure(0, weight=1)
        frame.rowconfigure(4, weight=1)
        ttk.Label(frame, text="打开文件 → 运行分析 → 导出结果", font=("Microsoft YaHei UI", 14, "bold")).grid(sticky="w")
        ttk.Label(frame, text="支持只读 KiCad PCB、PCB-IR、分析报告、几何 JSON，以及原生面板导出的 BOM 成本草稿 CSV；无需 EDA、Origin 或网络连接。",
                  wraplength=650).grid(sticky="w", pady=(8, 12))
        self.analysis_file = tk.StringVar(value="尚未选择输入文件")
        ttk.Label(frame, textvariable=self.analysis_file, wraplength=650).grid(sticky="w")
        controls = ttk.Frame(frame)
        controls.grid(sticky="w", pady=12)
        ttk.Button(controls, text="打开 PCB/JSON/BOM CSV", command=self.open_analysis_file).grid(row=0, column=0, padx=(0, 8))
        self.analysis_run_button = ttk.Button(controls, text="运行分析", command=self.run_analysis, state="disabled")
        self.analysis_run_button.grid(row=0, column=1, padx=(0, 8))
        self.analysis_export_button = ttk.Button(controls, text="导出结果 JSON", command=self.export_analysis, state="disabled")
        self.analysis_export_button.grid(row=0, column=2)
        self.analysis_inventory_csv_button = ttk.Button(
            controls, text="导出工程清单 CSV", command=self.export_inventory_csv, state="disabled",
        )
        self.analysis_inventory_csv_button.grid(row=0, column=3, padx=(8, 0))
        self.analysis_bom_csv_button = ttk.Button(
            controls, text="导出 BOM 方案 CSV", command=self.export_bom_cost_csv, state="disabled",
        )
        self.analysis_bom_csv_button.grid(row=2, column=2, sticky="w", padx=(8, 0), pady=(8, 0))
        self.analysis_geometry_csv_button = ttk.Button(
            controls, text="导出 PCB 几何 CSV", command=self.export_geometry_csv, state="disabled",
        )
        self.analysis_geometry_csv_button.grid(row=1, column=0, columnspan=3, sticky="w", pady=(8, 0))
        self.analysis_bundle_button = ttk.Button(
            controls, text="导出 KiCad 分析包", command=self.export_kicad_analysis_bundle, state="disabled",
        )
        self.analysis_bundle_button.grid(row=3, column=0, columnspan=3, sticky="w", pady=(8, 0))
        self.analysis_ir_button = ttk.Button(
            controls, text="导出 KiCad → PCB-IR V1", command=self.export_kicad_pcb_ir_v1, state="disabled",
        )
        self.analysis_ir_button.grid(row=3, column=3, columnspan=3, sticky="w", padx=(8, 0), pady=(8, 0))
        ttk.Button(controls, text="运行几何示例", command=lambda: self.run_builtin_example("geometry-touching.json")).grid(
            row=0, column=4, padx=(8, 0),
        )
        ttk.Button(controls, text="运行 PCB-IR 示例", command=lambda: self.run_builtin_example("pcb-ir-valid.json")).grid(
            row=0, column=5, padx=(8, 0),
        )
        ttk.Button(controls, text="运行带孔面积示例", command=lambda: self.run_builtin_example("geometry-area.json")).grid(
            row=1, column=3, columnspan=2, sticky="w", padx=(8, 0), pady=(8, 0),
        )
        ttk.Button(controls, text="运行点间距离示例", command=lambda: self.run_builtin_example("geometry-point-distance.json")).grid(
            row=1, column=5, sticky="w", padx=(8, 0), pady=(8, 0),
        )
        ttk.Button(controls, text="运行 PCB-IR 测距示例", command=lambda: self.run_builtin_example("pcb-ir-measurement.json")).grid(
            row=2, column=0, sticky="w", padx=(0, 8), pady=(8, 0),
        )
        ttk.Button(controls, text="运行 BOM 成本 CSV 示例", command=lambda: self.run_builtin_example("bom-cost-input.csv")).grid(
            row=2, column=1, sticky="w", padx=(8, 0), pady=(8, 0),
        )
        ttk.Button(controls, text="运行 KiCad PCB 示例", command=lambda: self.run_builtin_example("kicad-pad-preview.kicad_pcb")).grid(
            row=2, column=3, sticky="w", padx=(8, 0), pady=(8, 0),
        )
        ttk.Button(
            controls, text="运行多端 PCB-IR 自动设计示例",
            command=lambda: self.run_builtin_example("autodesign-ir.multiterminal.synthetic.json"),
        ).grid(row=4, column=0, columnspan=3, sticky="w", pady=(8, 0))
        self.analysis_results = ttk.Notebook(frame)
        self.analysis_results.grid(sticky="nsew")
        self.inventory_tab = ttk.Frame(self.analysis_results, padding=12)
        self.inventory_tab.rowconfigure(0, weight=1)
        self.inventory_tab.columnconfigure(0, weight=1)
        self.analysis_results.add(self.inventory_tab, text="工程清单")
        self.inventory_tree = ttk.Treeview(
            self.inventory_tab, columns=("observed", "expected", "coverage"), show="tree headings", height=7,
        )
        self.inventory_tree.heading("#0", text="对象")
        self.inventory_tree.heading("observed", text="已捕获")
        self.inventory_tree.heading("expected", text="预期总数")
        self.inventory_tree.heading("coverage", text="完整性")
        self.inventory_tree.column("#0", width=160, stretch=True)
        self.inventory_tree.column("observed", width=100, anchor="center", stretch=False)
        self.inventory_tree.column("expected", width=100, anchor="center", stretch=False)
        self.inventory_tree.column("coverage", width=120, anchor="center", stretch=False)
        self.inventory_tree.grid(sticky="nsew")
        self.inventory_status = tk.StringVar(value="运行并通过 PCB-IR 校验后显示。")
        ttk.Label(self.inventory_tab, textvariable=self.inventory_status, wraplength=650).grid(
            sticky="w", pady=(8, 0),
        )
        self.kicad_pads_tab = ttk.Frame(self.analysis_results, padding=8)
        self.kicad_pads_tab.rowconfigure(1, weight=1)
        self.kicad_pads_tab.columnconfigure(0, weight=1)
        self.analysis_results.add(self.kicad_pads_tab, text="KiCad Pad 清单")
        pad_search = ttk.Frame(self.kicad_pads_tab)
        pad_search.grid(row=0, column=0, sticky="ew", pady=(0, 6))
        ttk.Label(pad_search, text="搜索位号 / Pad / Net").pack(side="left", padx=(0, 6))
        self.kicad_pad_search = tk.StringVar(value="")
        self.kicad_pad_search_entry = ttk.Entry(pad_search, textvariable=self.kicad_pad_search)
        self.kicad_pad_search_entry.pack(side="left", fill="x", expand=True)
        self.kicad_pad_search_entry.bind("<KeyRelease>", lambda _event: self._display_kicad_pad_list())
        pad_table = ttk.Frame(self.kicad_pads_tab)
        pad_table.grid(row=1, column=0, sticky="nsew")
        pad_table.rowconfigure(0, weight=1)
        pad_table.columnconfigure(0, weight=1)
        pad_columns = ("reference", "number", "type", "shape", "size", "layers", "net", "net_status",
                       "coordinate_frame", "local_position", "geometry_status")
        self.kicad_pad_tree = ttk.Treeview(pad_table, columns=pad_columns, show="headings", height=9)
        pad_headings = {
            "reference": "位号", "number": "Pad 号", "type": "类型", "shape": "形状",
            "size": "尺寸", "layers": "图层", "net": "声明 Net", "net_status": "Net 状态",
            "coordinate_frame": "坐标系", "local_position": "封装局部坐标", "geometry_status": "几何状态",
        }
        for column, heading in pad_headings.items():
            self.kicad_pad_tree.heading(column, text=heading)
            self.kicad_pad_tree.column(column, width=105, stretch=True)
        self.kicad_pad_tree.column("reference", width=70, stretch=False)
        self.kicad_pad_tree.column("number", width=60, stretch=False)
        self.kicad_pad_tree.column("net_status", width=80, stretch=False)
        self.kicad_pad_tree.column("coordinate_frame", width=90, stretch=False)
        self.kicad_pad_tree.column("geometry_status", width=80, stretch=False)
        pad_vertical = ttk.Scrollbar(pad_table, orient="vertical", command=self.kicad_pad_tree.yview)
        pad_horizontal = ttk.Scrollbar(pad_table, orient="horizontal", command=self.kicad_pad_tree.xview)
        self.kicad_pad_tree.configure(yscrollcommand=pad_vertical.set, xscrollcommand=pad_horizontal.set)
        self.kicad_pad_tree.grid(row=0, column=0, sticky="nsew")
        self.kicad_pad_tree.bind("<<TreeviewSelect>>", lambda _event: self._display_geometry_preview())
        pad_vertical.grid(row=0, column=1, sticky="ns")
        pad_horizontal.grid(row=1, column=0, sticky="ew")
        self.kicad_pad_status = tk.StringVar(value="运行 KiCad PCB 只读解析后显示；Pad 坐标保持封装局部系。")
        ttk.Label(self.kicad_pads_tab, textvariable=self.kicad_pad_status, wraplength=650).grid(
            row=2, column=0, sticky="w", pady=(6, 0),
        )
        self.kicad_nets_tab = ttk.Frame(self.analysis_results, padding=8)
        self.kicad_nets_tab.rowconfigure(0, weight=1)
        self.kicad_nets_tab.columnconfigure(0, weight=1)
        self.analysis_results.add(self.kicad_nets_tab, text="KiCad Net 清单")
        net_columns = ("code", "name", "status", "pads", "segments", "arcs", "vias")
        self.kicad_net_tree = ttk.Treeview(self.kicad_nets_tab, columns=net_columns, show="headings", height=9)
        for column, heading in zip(net_columns, ("Net 编号", "文件声明名称", "状态", "Pad", "走线段", "圆弧", "过孔")):
            self.kicad_net_tree.heading(column, text=heading)
            self.kicad_net_tree.column(column, width=100, stretch=True)
        self.kicad_net_tree.column("code", width=80, stretch=False)
        self.kicad_net_tree.column("status", width=90, stretch=False)
        net_vertical = ttk.Scrollbar(self.kicad_nets_tab, orient="vertical", command=self.kicad_net_tree.yview)
        net_horizontal = ttk.Scrollbar(self.kicad_nets_tab, orient="horizontal", command=self.kicad_net_tree.xview)
        self.kicad_net_tree.configure(yscrollcommand=net_vertical.set, xscrollcommand=net_horizontal.set)
        self.kicad_net_tree.grid(row=0, column=0, sticky="nsew")
        self.kicad_net_tree.bind("<<TreeviewSelect>>", lambda _event: self._display_geometry_preview())
        self.kicad_net_tree.bind("<Double-1>", lambda _event: self._show_kicad_net_geometry())
        self.kicad_net_tree.bind("<Return>", lambda _event: self._show_kicad_net_geometry())
        net_vertical.grid(row=0, column=1, sticky="ns")
        net_horizontal.grid(row=1, column=0, sticky="ew")
        self.kicad_net_status = tk.StringVar(value="运行 KiCad PCB 只读解析后显示；仅统计源文件声明的对象归属。")
        ttk.Label(self.kicad_nets_tab, textvariable=self.kicad_net_status, wraplength=650).grid(
            row=2, column=0, sticky="w", pady=(6, 0),
        )
        net_actions = ttk.Frame(self.kicad_nets_tab)
        net_actions.grid(row=3, column=0, sticky="w", pady=(6, 0))
        ttk.Button(net_actions, text="查看所选 Net 几何", command=self._show_kicad_net_geometry).pack(side="left")
        ttk.Button(net_actions, text="清除 Net 高亮", command=self._clear_kicad_net_highlight).pack(side="left", padx=6)
        self.geometry_tab = ttk.Frame(self.analysis_results, padding=8)
        self.geometry_tab.columnconfigure(0, weight=1)
        self.analysis_results.add(self.geometry_tab, text="几何示意")
        ttk.Label(
            self.geometry_tab,
            text="手动点距试算（坐标由用户输入，未证明来自 EDA）：",
        ).grid(row=0, column=0, sticky="w", pady=(0, 4))
        manual_distance = ttk.Frame(self.geometry_tab)
        manual_distance.grid(row=1, column=0, sticky="ew", pady=(0, 6))
        self.manual_distance_values = {
            name: tk.StringVar(value="") for name in ("ax", "ay", "bx", "by")
        }
        for column, (label, name) in enumerate((("A X", "ax"), ("A Y", "ay"), ("B X", "bx"), ("B Y", "by"))):
            ttk.Label(manual_distance, text=label).grid(row=0, column=column * 2, padx=(0, 3))
            ttk.Entry(manual_distance, textvariable=self.manual_distance_values[name], width=10).grid(
                row=0, column=column * 2 + 1, padx=(0, 8),
            )
        ttk.Label(manual_distance, text="单位").grid(row=0, column=8, padx=(0, 3))
        self.manual_distance_unit = tk.StringVar(value="mm")
        ttk.Combobox(
            manual_distance, textvariable=self.manual_distance_unit,
            values=tuple(UNITS), state="readonly", width=7,
        ).grid(row=0, column=9, padx=(0, 8))
        ttk.Button(manual_distance, text="计算并预览", command=self._run_manual_point_distance).grid(
            row=0, column=10,
        )
        self.manual_distance_status = tk.StringVar(value="输入两个点后计算；此试算不会读取或修改 EDA。")
        ttk.Label(self.geometry_tab, textvariable=self.manual_distance_status, wraplength=650).grid(
            row=2, column=0, sticky="w", pady=(0, 4),
        )
        self.ir_distance_frame = ttk.LabelFrame(
            self.geometry_tab, text="从已校验 PCB-IR 选择测量点", padding=6,
        )
        self.ir_distance_frame.grid(row=3, column=0, sticky="ew", pady=(4, 8))
        self.ir_distance_frame.columnconfigure(1, weight=1)
        ttk.Label(self.ir_distance_frame, text="Board").grid(row=0, column=0, sticky="w", padx=(0, 6))
        self.ir_distance_board_select = ttk.Combobox(self.ir_distance_frame, state="disabled", width=28)
        self.ir_distance_board_select.grid(row=0, column=1, sticky="ew")
        ttk.Label(self.ir_distance_frame, text="点 A").grid(row=1, column=0, sticky="w", padx=(0, 6), pady=(4, 0))
        self.ir_distance_point_a_select = ttk.Combobox(self.ir_distance_frame, state="disabled")
        self.ir_distance_point_a_select.grid(row=1, column=1, sticky="ew", pady=(4, 0))
        ttk.Label(self.ir_distance_frame, text="点 B").grid(row=2, column=0, sticky="w", padx=(0, 6), pady=(4, 0))
        self.ir_distance_point_b_select = ttk.Combobox(self.ir_distance_frame, state="disabled")
        self.ir_distance_point_b_select.grid(row=2, column=1, sticky="ew", pady=(4, 0))
        self.ir_distance_button = ttk.Button(
            self.ir_distance_frame, text="计算两个已知点的距离", command=self._run_ir_point_distance,
            state="disabled",
        )
        self.ir_distance_button.grid(row=0, column=2, rowspan=3, padx=(8, 0))
        self.ir_distance_status = tk.StringVar(
            value="仅使用同一 Board/frame/unit 的 observed/derived 走线端点或圆心；坐标物理单位与 EDA 来源仍未验证。",
        )
        ttk.Label(self.ir_distance_frame, textvariable=self.ir_distance_status, wraplength=620).grid(
            row=3, column=0, columnspan=3, sticky="w", pady=(6, 0),
        )
        self.ir_distance_board_select.bind("<<ComboboxSelected>>", self._select_ir_distance_board)
        self.ir_distance_point_a_select.bind("<<ComboboxSelected>>", self._select_ir_distance_point_a)
        self.ir_distance_point_b_select.bind("<<ComboboxSelected>>", lambda _event: self._update_ir_distance_button())

        self.geometry_tab.rowconfigure(5, weight=1)
        self.geometry_canvas = tk.Canvas(self.geometry_tab, width=640, height=260,
                                         background="#f8fafc", highlightthickness=0)
        self.geometry_canvas.grid(row=5, column=0, sticky="nsew")
        self.geometry_preview_status = tk.StringVar(value="运行几何分析后显示输入图形；支持点、圆、矩形包围盒、线段与多边形环。")
        ttk.Label(self.geometry_tab, textvariable=self.geometry_preview_status,
                  wraplength=650).grid(row=6, column=0, sticky="w", pady=(8, 0))
        self.geometry_canvas.bind("<Configure>", lambda _event: self._display_geometry_preview())
        self.ir_pose_tab = ttk.Frame(self.analysis_results, padding=8)
        self.ir_pose_tab.rowconfigure(1, weight=1)
        self.ir_pose_tab.columnconfigure(0, weight=1)
        self.analysis_results.add(self.ir_pose_tab, text="PCB-IR 元件位置")
        board_controls = ttk.Frame(self.ir_pose_tab)
        board_controls.grid(sticky="ew", pady=(0, 8))
        ttk.Label(board_controls, text="Board").pack(side="left", padx=(0, 8))
        self.ir_board_select = ttk.Combobox(board_controls, state="disabled", width=42)
        self.ir_board_select.pack(side="left", fill="x", expand=True)
        self.ir_board_select.bind("<<ComboboxSelected>>", self._select_ir_pose_board)
        self.ir_pose_canvas = tk.Canvas(self.ir_pose_tab, width=640, height=260,
                                        background="#f8fafc", highlightthickness=0)
        self.ir_pose_canvas.grid(sticky="nsew")
        self.ir_pose_status = tk.StringVar(value="运行有效 PCB-IR 校验后，若有同一 Board frame 的 typed pose 即显示位置示意。")
        ttk.Label(self.ir_pose_tab, textvariable=self.ir_pose_status,
                  wraplength=650).grid(sticky="w", pady=(8, 0))
        self.autodesign_tab = ttk.Frame(self.analysis_results, padding=8)
        self.autodesign_tab.rowconfigure(1, weight=1)
        self.autodesign_tab.columnconfigure(0, weight=1)
        self.analysis_results.add(self.autodesign_tab, text="自动设计候选")
        self.autodesign_status = tk.StringVar(value="运行 PCB-IR 自动设计示例或打开已有结果 JSON 后显示候选与指标。")
        ttk.Label(self.autodesign_tab, textvariable=self.autodesign_status, wraplength=700).grid(
            row=0, column=0, sticky="w", pady=(0, 8),
        )
        candidate_columns = (
            "candidate", "eligibility", "pareto", "verification", "vias", "route_length",
            "hpwl", "movement", "spread",
        )
        self.autodesign_candidate_tree = ttk.Treeview(
            self.autodesign_tab, columns=candidate_columns, show="headings", height=8,
        )
        for column, heading in zip(candidate_columns, (
            "候选 ID", "硬约束", "Pareto", "独立网格", "过孔", "估算线长 (mm)",
            "HPWL", "姿态移动", "布局分散",
        )):
            self.autodesign_candidate_tree.heading(column, text=heading)
            self.autodesign_candidate_tree.column(column, width=110, stretch=True)
        self.autodesign_candidate_tree.column("candidate", width=185, stretch=True)
        self.autodesign_candidate_tree.grid(row=1, column=0, sticky="nsew")
        ttk.Label(
            self.autodesign_tab,
            text="表中布局/布线指标用于比较软件候选，越低越优；网格验证不等于原生 DRC、电气连通、制造检查或 EDA 写入。",
            wraplength=700,
        ).grid(row=2, column=0, sticky="w", pady=(8, 0))
        self.analysis_json_tab = ttk.Frame(self.analysis_results)
        self.analysis_json_tab.rowconfigure(0, weight=1)
        self.analysis_json_tab.columnconfigure(0, weight=1)
        self.analysis_results.add(self.analysis_json_tab, text="结果 JSON")
        self.ir_pose_canvas.bind("<Configure>", lambda _event: self._display_ir_pose_preview())
        self.analysis_output = ScrolledText(self.analysis_json_tab, width=86, height=16,
                                           wrap="word", state="disabled")
        self.analysis_output.grid(sticky="nsew")
        self.analysis_status = tk.StringVar(value="可选择原生捕获对照、插件导出的 PCB-IR 文件，或包内 examples/geometry-touching.json。")
        ttk.Label(frame, textvariable=self.analysis_status, wraplength=650).grid(sticky="w", pady=(10, 0))
        ttk.Label(frame, text="离线结果仅描述输入文件；不认证 EDA 来源，不代替 DRC、电气或制造验证。",
                  wraplength=650).grid(sticky="w", pady=(8, 0))

    def _run_manual_point_distance(self):
        raw = {name: variable.get().strip() for name, variable in self.manual_distance_values.items()}
        payload = {
            "operation": "point_distance",
            "context": {
                "board_id": "manual-coordinate-preview",
                "frame_id": "manual-coordinate-preview",
                "unit": self.manual_distance_unit.get(),
            },
            "precision": {"quantum": "0.001", "tolerance": "0", "uncertainty": "0"},
            "points": [[raw["ax"], raw["ay"]], [raw["bx"], raw["by"]]],
        }
        self.analysis_path = None
        self.analysis_report = None
        self.ir_distance_source_report = None
        if hasattr(self, "_display_autodesign_candidates"):
            self._display_autodesign_candidates(None)
        self._display_kicad_pad_list(None, reset_search=True)
        self._display_kicad_net_list(None)
        self._update_ir_distance_controls(reset=True)
        self.analysis_file.set("手动坐标输入（未证明来自 EDA）")
        self.analysis_run_button.configure(state="disabled")
        try:
            result = evaluate_geometry(payload)
        except GeometryError as error:
            message = f"坐标输入无效，无法计算：{error}。请检查十进制坐标与单位。"
            self.analysis_export_button.configure(state="disabled")
            self.analysis_inventory_csv_button.configure(state="disabled")
            if hasattr(self, "analysis_geometry_csv_button"):
                self.analysis_geometry_csv_button.configure(state="disabled")
            if hasattr(self, "analysis_bundle_button"):
                self.analysis_bundle_button.configure(state="disabled")
            self._display_analysis("")
            self._display_inventory(None)
            self._display_geometry_preview()
            self._display_ir_board_choices()
            self._display_ir_pose_preview()
            self.manual_distance_status.set(message)
            self.analysis_status.set(message)
            return

        self.analysis_path = Path("manual-coordinate-input.json")
        report = {
            "schema_version": "pcb-agent-offline-analysis/1",
            "recorded_at": datetime.now(timezone.utc).isoformat(),
            "analysis": "geometry_point_distance",
            "eda_access": False, "design_writes": 0,
            "input_project_identity_authenticated": False,
            "input": payload,
        }
        report.update(status="complete", result=result)
        self.manual_distance_status.set("手动坐标计算完成；输入只作为几何试算，不代表工程捕获数据。")
        self._show_analysis_report(report)

    def open_analysis_file(self):
        from tkinter import filedialog

        selected = filedialog.askopenfilename(
            parent=self.root, title="选择 KiCad PCB、分析 JSON 或 BOM 成本草稿 CSV",
            filetypes=[("PCB、JSON 与 BOM CSV", ("*.kicad_pcb", "*.json", "*.csv")),
                       ("KiCad PCB", "*.kicad_pcb"), ("JSON 文件", "*.json"), ("BOM 草稿 CSV", "*.csv")],
        )
        if not selected:
            return
        self.analysis_path = Path(selected)
        self.analysis_report = None
        self.ir_distance_source_report = None
        if hasattr(self, "_display_autodesign_candidates"):
            self._display_autodesign_candidates(None)
        self._display_kicad_pad_list(None, reset_search=True)
        self._display_kicad_net_list(None)
        self._update_ir_distance_controls(reset=True)
        self.analysis_file.set(str(self.analysis_path))
        self.analysis_run_button.configure(state="normal")
        self.analysis_export_button.configure(state="disabled")
        self.analysis_inventory_csv_button.configure(state="disabled")
        self.analysis_bom_csv_button.configure(state="disabled")
        if hasattr(self, "analysis_geometry_csv_button"):
            self.analysis_geometry_csv_button.configure(state="disabled")
        if hasattr(self, "analysis_bundle_button"):
            self.analysis_bundle_button.configure(state="disabled")
        if hasattr(self, "analysis_ir_button"):
            self.analysis_ir_button.configure(state="disabled")
        self._display_analysis("")
        self._display_inventory(None)
        self._display_geometry_preview()
        self._display_ir_board_choices()
        self._display_ir_pose_preview()
        self.analysis_status.set("已选择文件。点击“运行分析”调用确定性计算核心。")

    def run_builtin_example(self, filename: str):
        path = offline_example_path(filename)
        if path is None:
            self.analysis_status.set("内置示例不可用；可直接打开支持的 PCB、JSON 或 BOM CSV 文件。")
            return
        self.analysis_path = path
        self.analysis_report = None
        self.ir_distance_source_report = None
        if hasattr(self, "_display_autodesign_candidates"):
            self._display_autodesign_candidates(None)
        self._display_kicad_pad_list(None, reset_search=True)
        self._display_kicad_net_list(None)
        self.analysis_file.set(str(path))
        self.analysis_run_button.configure(state="normal")
        self.analysis_export_button.configure(state="disabled")
        self.run_analysis()

    def _display_analysis(self, text):
        self.analysis_output.configure(state="normal")
        self.analysis_output.delete("1.0", "end")
        self.analysis_output.insert("1.0", text)
        self.analysis_output.configure(state="disabled")

    def _display_inventory(self, inventory):
        for row in self.inventory_tree.get_children():
            self.inventory_tree.delete(row)
        if not isinstance(inventory, dict):
            self.inventory_status.set("未通过 PCB-IR 校验，不显示工程统计。")
            return
        if "footprints" in inventory:
            for key, label in (("footprints", "封装"), ("pads", "焊盘"), ("nets", "网络"),
                               ("tracks", "走线与圆弧"), ("vias", "过孔"), ("zones", "覆铜"),
                               ("board_outline_segments", "板框直线段")):
                metric = inventory.get(key)
                if not isinstance(metric, dict):
                    continue
                count = metric.get("count")
                self.inventory_tree.insert(
                    "", "end", text=label,
                    values=(count if isinstance(count, int) else "未知", "未知",
                            "部分" if isinstance(count, int) else "未知"),
                )
            self.inventory_status.set(
                "数量来自 KiCad 源文件的有限解析子集；不表示 PCB-IR 完整清单或工程验证。"
            )
            return
        coverage_labels = {
            "complete": "完整", "partial": "部分", "unknown": "未知",
            "unsupported": "不支持", "not_applicable": "不适用",
        }
        for key, label in PCB_IR_INVENTORY_LABELS:
            metric = inventory.get(key)
            if not isinstance(metric, dict):
                continue
            observed = metric.get("observed")
            expected = metric.get("expected")
            coverage = metric.get("status", "unknown")
            self.inventory_tree.insert(
                "", "end", text=label,
                values=(observed if isinstance(observed, int) else "未知",
                        expected if isinstance(expected, int) else "未知",
                        coverage_labels.get(coverage, "未知")),
            )
        self.inventory_status.set("数量基于 PCB-IR 保留记录；只有 coverage 完整时，已捕获数才等于工程总数。")

    def _display_kicad_pad_list(self, report=None, *, reset_search=False):
        tree = getattr(self, "kicad_pad_tree", None)
        search_var = getattr(self, "kicad_pad_search", None)
        status_var = getattr(self, "kicad_pad_status", None)
        if tree is None or search_var is None or status_var is None:
            return
        if reset_search:
            search_var.set("")
        if report is None:
            report = getattr(self, "analysis_report", None) or {}
        preview = report.get("preview") if report.get("analysis") == "kicad_pcb_import" else None
        pads = preview.get("pads", []) if isinstance(preview, dict) else []
        pads = [pad for pad in pads if isinstance(pad, dict)] if isinstance(pads, list) else []
        query = search_var.get().strip().casefold()
        for item in tree.get_children():
            tree.delete(item)

        def text(value):
            return str(value) if isinstance(value, (str, int, float)) and value != "" else "未知"

        def point(value):
            if not isinstance(value, dict) or value.get("x") is None or value.get("y") is None:
                return "未知"
            return f"{text(value.get('x'))}, {text(value.get('y'))}"

        visible = 0
        for pad in pads:
            net = pad.get("declared_net") if isinstance(pad.get("declared_net"), dict) else {}
            net_status = net.get("status") if net.get("status") in {"observed", "unknown"} else "unknown"
            net_name = net.get("name") if net_status == "observed" else None
            search_fields = (pad.get("reference"), pad.get("number"), net_name)
            if query and not any(query in str(value).casefold() for value in search_fields if value is not None):
                continue
            layers = pad.get("layers")
            layer_text = ", ".join(str(layer) for layer in layers if isinstance(layer, str)) \
                if isinstance(layers, list) and any(isinstance(layer, str) for layer in layers) else "未知"
            frame = "封装局部" if pad.get("position_frame") == "footprint_local" else "未知"
            tree.insert("", "end", values=(
                text(pad.get("reference")), text(pad.get("number")), text(pad.get("type")),
                text(pad.get("shape")), point(pad.get("size")), layer_text,
                text(net_name) if net_status == "observed" else "未知",
                "已观察" if net_status == "observed" else "未知",
                frame, point(pad.get("at")),
                "已观察" if pad.get("geometry_status") == "observed" else "未知",
            ))
            visible += 1
        status = f"显示 {visible}/{len(pads)} 个 Pad；声明 Net 与缺失字段按原始 unknown 保留。"
        if pads:
            status += " 坐标仅为封装局部坐标，不转换为板坐标。"
        status_var.set(status if pads else "当前结果没有可显示的 KiCad Pad 记录。")

    def _display_kicad_net_list(self, report=None):
        tree = getattr(self, "kicad_net_tree", None)
        status_var = getattr(self, "kicad_net_status", None)
        if tree is None or status_var is None:
            return
        if report is None:
            report = getattr(self, "analysis_report", None) or {}
        preview = report.get("preview") if report.get("analysis") == "kicad_pcb_import" else None
        records = preview.get("net_inventory", []) if isinstance(preview, dict) else []
        records = [record for record in records if isinstance(record, dict)] if isinstance(records, list) else []
        for item in tree.get_children():
            tree.delete(item)
        unknown = 0
        for record in records:
            observed = record.get("status") == "observed"
            unknown += not observed
            code = record.get("net_code") if isinstance(record.get("net_code"), str) else \
                record.get("native_id") if isinstance(record.get("native_id"), str) else "未知"
            name = record.get("declared_name") if isinstance(record.get("declared_name"), str) else "未知"
            if code == "0" and name == "":
                name = "（未连接声明）"
            counts = tuple(str(value) if isinstance(value, int) and not isinstance(value, bool) and value >= 0
                           else "未知" for value in (
                               record.get("pad_count"), record.get("track_segment_count"),
                               record.get("track_arc_count"), record.get("via_count"),
                           ))
            tree.insert("", "end", values=(code, name, "已观察" if observed else "未知", *counts))
        status = f"显示 {len(records)} 条 Net 声明，其中 {unknown} 条归属未知。"
        if records:
            status += "数量仅按文件中的 Net 编号统计 Pad/走线段/圆弧/过孔记录，不代表实际电气连通或 DRC。"
        status_var.set(status if records else "当前结果没有可显示的 KiCad Net 声明。")

    def _display_geometry_preview(self):
        self.geometry_canvas.delete("all")
        report = self.analysis_report or {}
        if report.get("analysis") == "kicad_pcb_import":
            self._display_kicad_pcb_preview(report.get("preview"))
            return
        payload = report.get("input")
        if payload is None:
            self.geometry_preview_status.set("尚无可预览的几何输入；支持点、圆、矩形包围盒、线段与多边形环。")
            return
        scene = geometry_canvas_scene(payload, max(160, self.geometry_canvas.winfo_width()),
                                      max(160, self.geometry_canvas.winfo_height()))
        if scene["status"] != "preview":
            self.geometry_preview_status.set(f"几何示意未知：{scene['reason']}。计算结果仍以“结果 JSON”为准。")
            return
        for item in scene["items"]:
            color = "#64748b" if item["label"] == "A-B" else "#b45309" if item["label"] == "B" else "#2563eb"
            if item["kind"] == "polygon":
                for index, ring in enumerate(item["rings"]):
                    self.geometry_canvas.create_line(*ring, *ring[:2], fill=color, width=2,
                                                     dash=(4, 3) if index else ())
            elif item["kind"] == "segment":
                self.geometry_canvas.create_line(*item["coordinates"], fill=color, width=3)
            elif item["kind"] == "circle":
                self.geometry_canvas.create_oval(*item["coordinates"], outline=color, width=2)
            elif item["kind"] == "point":
                x, y = item["coordinates"]
                self.geometry_canvas.create_oval(x - 4, y - 4, x + 4, y + 4, fill=color, outline=color)
                self.geometry_canvas.create_text(x + 8, y - 8, text=item["label"], anchor="sw", fill=color)
            else:
                self.geometry_canvas.create_rectangle(*item["coordinates"], outline=color, width=2)
        unit = payload.get("context", {}).get("unit", "unknown")
        if payload.get("operation") == "point_distance":
            legend = "A 蓝点 · B 棕点 · 灰线为点间测量线"
        else:
            legend = "蓝色外环 · 虚线洞区" if payload.get("operation") == "area" else "A 蓝色 · B 棕色"
        self.geometry_preview_status.set(
            f"{legend}；输入单位 {unit}，Y 轴向上，统一缩放。仅为输入示意，不代表 DRC 或工程来源验证。"
        )

    def _selected_kicad_net_code(self):
        tree = getattr(self, "kicad_net_tree", None)
        if tree is None:
            return None
        selected = tree.selection()
        if len(selected) != 1:
            return None
        values = tree.item(selected[0], "values")
        if not isinstance(values, (tuple, list)) or len(values) < 3 or values[2] != "已观察":
            return None
        code = str(values[0])
        return code if (code.isascii() and code.isdigit() and code != "0") or code.startswith("name:") else None

    def _show_kicad_net_geometry(self):
        if self._selected_kicad_net_code() is None:
            self.kicad_net_status.set("请选择已观察的非零 Net；未知归属和未连接声明不作为同一网络高亮。")
            return
        self._display_geometry_preview()
        self.analysis_results.select(self.geometry_tab)

    def _clear_kicad_net_highlight(self):
        selected = self.kicad_net_tree.selection()
        if selected:
            self.kicad_net_tree.selection_remove(*selected)
        self._display_geometry_preview()

    def _display_kicad_pcb_preview(self, preview):
        if not isinstance(preview, dict):
            self.geometry_preview_status.set("PCB 文件预览不可用；请查看结果 JSON 中的解析限制。")
            return
        outlines = preview.get("outlines", [])
        segments = preview.get("segments")
        vias = preview.get("vias")
        footprints = preview.get("footprints")
        pads = preview.get("pads", [])
        bounds = preview.get("bounds")
        if not all(isinstance(rows, list) for rows in (outlines, segments, vias, footprints)) or \
                not isinstance(pads, list) or not isinstance(bounds, dict):
            self.geometry_preview_status.set("KiCad 原生几何预览字段不完整；未知数据不会绘制。")
            return
        def xy(point):
            return float(point["x"]), float(point["y"])

        try:
            min_x, min_y, max_x, max_y = (float(bounds[key]) for key in ("min_x", "min_y", "max_x", "max_y"))
            coordinates = [coordinate for row in segments
                           for point in (row["start"], row["end"]) for coordinate in xy(point)]
            coordinates += [coordinate for row in outlines
                            for point in (row["start"], row["end"]) for coordinate in xy(point)]
            coordinates += [coordinate for row in vias + footprints
                            for point in ([row["center"]] if "center" in row else [row["at"]])
                            for coordinate in xy(point)]
            if not all(math.isfinite(value) for value in (min_x, min_y, max_x, max_y, *coordinates)) or \
                    min_x > max_x or min_y > max_y:
                raise ValueError
        except (KeyError, TypeError, ValueError):
            self.geometry_preview_status.set("KiCad 原生几何坐标无效；请查看结果 JSON。")
            return
        width = max(160, self.geometry_canvas.winfo_width())
        height = max(160, self.geometry_canvas.winfo_height())
        margin = 20
        span_x, span_y = max(max_x - min_x, 1e-12), max(max_y - min_y, 1e-12)
        scale = min((width - 2 * margin) / span_x, (height - 2 * margin) / span_y)

        def project(point):
            x, y = xy(point)
            return margin + (x - min_x) * scale, margin + (y - min_y) * scale

        selected_net = self._selected_kicad_net_code()

        def matches_net(row):
            net = row.get("declared_net")
            identity = net.get("native_id") or net.get("code") if isinstance(net, dict) else None
            return selected_net is not None and isinstance(net, dict) and \
                net.get("status") == "observed" and identity == selected_net

        for row in outlines:
            start, end = project(row["start"]), project(row["end"])
            self.geometry_canvas.create_line(*start, *end, fill="#111827", width=2)
        for row in segments:
            start, end = project(row["start"]), project(row["end"])
            color = "#2563eb" if row.get("layer") == "F.Cu" else "#b45309"
            matched = matches_net(row)
            if selected_net is not None:
                color = "#f59e0b" if matched else "#cbd5e1"
            self.geometry_canvas.create_line(*start, *end, fill=color, width=4 if matched else 2)
        for row in vias:
            x, y = project(row["center"])
            radius = min(8, max(2, float(row.get("diameter", 0)) * scale / 2))
            matched = matches_net(row)
            color = "#7c3aed" if selected_net is None else "#f59e0b" if matched else "#cbd5e1"
            self.geometry_canvas.create_oval(x - radius, y - radius, x + radius, y + radius,
                                             fill="#fff", outline=color, width=3 if matched else 2)
        selected_reference = self._selected_kicad_pad_reference()
        selected_reference_count = sum(footprint.get("reference") == selected_reference
                                       for footprint in footprints) if selected_reference is not None else 0
        for row in footprints:
            x, y = project(row["at"])
            color = "#0f766e" if row.get("side") == "front" else "#be123c" if row.get("side") == "back" else "#64748b"
            matches_selected = selected_reference_count == 1 and row.get("reference") == selected_reference
            radius = 5 if matches_selected else 2
            marker_color = "#f59e0b" if matches_selected else color
            self.geometry_canvas.create_oval(x - radius, y - radius, x + radius, y + radius,
                                             fill=marker_color, outline=marker_color, width=2 if matches_selected else 1)
        inventory = (self.analysis_report or {}).get("inventory", {})
        count = lambda key: inventory.get(key, {}).get("count") if isinstance(inventory.get(key), dict) else None
        labels = [f"{label} {value if isinstance(value, int) else '未知'}"
                  for key, label in (("tracks", "走线/圆弧"), ("vias", "过孔"),
                                     ("footprints", "封装"), ("pads", "焊盘"),
                                     ("board_outline_segments", "板框直线段"))
                  if key in inventory for value in (count(key),)]
        observed_pads = sum(1 for row in pads if isinstance(row, dict) and row.get("geometry_status") == "observed")
        status = (
            f"KiCad 原始 PCB 几何示意：{' · '.join(labels)}；单位 {preview.get('unit', 'unknown')}。"
            "深色线仅为源文件中的可解析 Edge.Cuts 直线，不闭合补线；曲线和复杂轮廓不显示。"
            f"Pad 局部几何可导出 {observed_pads}/{len(pads)} 条；不转换到板坐标或绘制在图中。"
            "未解析姿态和复杂区域；不代表 PCB-IR、DRC、电气、制造或嘉立创 EDA 验收。"
        )
        if selected_reference is not None:
            if selected_reference_count == 1:
                status += f" 已选 Pad 所属封装 {selected_reference} 的中心已高亮；Pad 坐标仍为封装局部系。"
            elif selected_reference_count > 1:
                status += f" 所选 Pad 的位号 {selected_reference} 对应多个封装记录，未高亮以避免歧义。"
        if selected_net is not None:
            status += (f" Net {selected_net}：高亮 {sum(matches_net(row) for row in segments)} 段走线、"
                       f"{sum(matches_net(row) for row in vias)} 个过孔；仅对应文件声明，不证明铜连接。")
        self.geometry_preview_status.set(status)

    def _selected_kicad_pad_reference(self):
        tree = getattr(self, "kicad_pad_tree", None)
        if tree is None:
            return None
        selected = tree.selection()
        if len(selected) != 1:
            return None
        values = tree.item(selected[0], "values")
        if not isinstance(values, (tuple, list)) or not values:
            return None
        reference = values[0]
        return reference if isinstance(reference, str) and reference not in {"", "未知"} else None

    def _display_ir_board_choices(self):
        report = self.analysis_report or {}
        choices = report.get("pose_previews", []) if report.get("status") == "valid" else []
        board_ids = tuple(row["board_id"] for row in choices)
        self.ir_board_select.configure(values=board_ids, state="readonly" if board_ids else "disabled")
        selected = report.get("selected_board_id")
        self.ir_board_select.set(selected if selected in board_ids else "请选择 Board" if board_ids else "")

    def _select_ir_pose_board(self, _event=None):
        report = self.analysis_report or {}
        if report.get("status") != "valid":
            return
        selected = self.ir_board_select.get()
        matches = [row for row in report.get("pose_previews", []) if row["board_id"] == selected]
        if len(matches) != 1:
            return
        report["selected_board_id"] = selected
        report["pose_preview"] = matches[0]["scene"]
        self._display_analysis(json.dumps(report, ensure_ascii=False, indent=2))
        self._display_ir_pose_preview()

    def _display_ir_pose_preview(self):
        self.ir_pose_canvas.delete("all")
        scene = (self.analysis_report or {}).get("pose_preview")
        if not isinstance(scene, dict) or scene.get("status") != "preview":
            reason = scene.get("reason", "pcb_ir_pose_unavailable") if isinstance(scene, dict) else "尚无 PCB-IR 校验结果"
            self.ir_pose_status.set(f"没有可绘制的 typed PCB-IR 器件位置：{reason}。请查看“结果 JSON”；unknown 原始坐标不会被提升为板坐标。")
            return
        for item in scene["items"]:
            x, y = item["x"], item["y"]
            if item["direction_x"] is not None and item["direction_y"] is not None:
                self.ir_pose_canvas.create_line(x, y, item["direction_x"], item["direction_y"],
                                                fill="#146b8c", width=2, arrow="last")
            self.ir_pose_canvas.create_oval(x - 4, y - 4, x + 4, y + 4,
                                            fill="#fff", outline="#146b8c", width=2)
            self.ir_pose_canvas.create_text(x + 8, y - 8, anchor="sw", text=item["reference"],
                                            fill="#273844", font=("Segoe UI", 9))
        oriented = sum(item["direction_x"] is not None for item in scene["items"])
        self.ir_pose_status.set(
            f"Board {scene.get('board_id') or '未知'} · 显示 {len(scene['items'])} 个 typed pose（方向 {oriented} 个）· 同一 frame {scene['frame_id']} · 单位 {scene['unit']}；"
            f"跳过 {scene['skipped_count']} 个 unknown/不匹配器件。仅为坐标示意，不表示捕获身份认证、DRC 或制造验证。"
        )

    def _update_ir_distance_controls(self, *, reset=False):
        report = getattr(self, "ir_distance_source_report", None) or {}
        pcb_ir = report.get("pcb_ir")
        project = pcb_ir.get("project", {}) if isinstance(pcb_ir, dict) else {}
        boards = project.get("boards", []) if report.get("status") == "valid" and isinstance(project, dict) else []
        if not isinstance(boards, list):
            boards = []
        board_ids = tuple(board.get("board_id") for board in boards if isinstance(board.get("board_id"), str))
        self.ir_distance_board_select.configure(values=board_ids, state="readonly" if board_ids else "disabled")
        selected = self.ir_distance_board_select.get()
        if reset or selected not in board_ids:
            selected = board_ids[0] if len(board_ids) == 1 else ""
        self.ir_distance_board_select.set(selected)
        self._select_ir_distance_board()

    def _select_ir_distance_board(self, _event=None):
        report = getattr(self, "ir_distance_source_report", None) or {}
        pcb_ir = report.get("pcb_ir") if report.get("status") == "valid" else None
        board_id = self.ir_distance_board_select.get()
        points = pcb_ir_measurement_points(pcb_ir, board_id)
        labels = tuple(point["label"] for point in points)
        self.ir_distance_points = {point["label"]: point for point in points}
        self.ir_distance_point_a_select.configure(values=labels, state="readonly" if labels else "disabled")
        self.ir_distance_point_b_select.configure(values=labels, state="readonly" if labels else "disabled")
        self.ir_distance_point_a_select.set("")
        self.ir_distance_point_b_select.set("")
        self._update_ir_distance_button()
        if not board_id:
            message = "请先选择一个 PCB-IR Board；多板坐标不会合并。"
        elif points:
            message = (
                f"Board {board_id}：找到 {len(points)} 个有证据的走线端点/圆心。"
                "只比较相同 frame/unit；坐标物理单位和来源身份仍未验证，不代表板边间距或 DRC。"
            )
        else:
            message = "当前 Board 没有可用的 observed/derived 走线端点或圆心；未知、候选、重复 ID 和 frame/unit 不一致的数据不会用于计算。"
        self.ir_distance_status.set(message)

    def _select_ir_distance_point_a(self, _event=None):
        first = getattr(self, "ir_distance_points", {}).get(self.ir_distance_point_a_select.get())
        compatible = tuple(
            point["label"] for point in getattr(self, "ir_distance_points", {}).values()
            if first is not None and point["label"] != first["label"] and
            point["frame_id"] == first["frame_id"] and point["unit"] == first["unit"]
        )
        previous = self.ir_distance_point_b_select.get()
        self.ir_distance_point_b_select.configure(values=compatible, state="readonly" if compatible else "disabled")
        self.ir_distance_point_b_select.set(previous if previous in compatible else "")
        self._update_ir_distance_button()

    def _update_ir_distance_button(self):
        points = getattr(self, "ir_distance_points", {})
        first = points.get(self.ir_distance_point_a_select.get())
        second = points.get(self.ir_distance_point_b_select.get())
        compatible = first is not None and second is not None and \
            first["label"] != second["label"] and first["frame_id"] == second["frame_id"] and \
            first["unit"] == second["unit"]
        self.ir_distance_button.configure(state="normal" if compatible else "disabled")

    def _run_ir_point_distance(self):
        report = getattr(self, "ir_distance_source_report", None) or {}
        if report.get("status") != "valid" or not isinstance(report.get("pcb_ir"), dict):
            self.ir_distance_status.set("请先打开并校验 PCB-IR。")
            return
        try:
            payload, origin = pcb_ir_point_distance_input(
                report["pcb_ir"], self.ir_distance_board_select.get(),
                self.ir_distance_point_a_select.get(), self.ir_distance_point_b_select.get(),
            )
            result = evaluate_geometry(payload)
        except (GeometryError, ValueError) as error:
            self.ir_distance_status.set(f"点距计算未完成：{error}。请重新选择同一 Board/frame/unit 的已知点。")
            return
        self.analysis_report = {
            "schema_version": "pcb-agent-offline-analysis/1",
            "recorded_at": datetime.now(timezone.utc).isoformat(),
            "analysis": "geometry_point_distance_from_pcb_ir",
            "status": "complete",
            "eda_access": False,
            "design_writes": 0,
            "input_project_identity_authenticated": False,
            "input": payload,
            "input_origin": origin,
            "result": result,
        }
        self._show_analysis_report(self.analysis_report)

    def run_analysis(self):
        if self.analysis_path is None:
            return
        report = analyze_offline_file(self.analysis_path)
        self._show_analysis_report(report)
        summary = report.get("capture_summary")
        if isinstance(summary, dict) and isinstance(summary.get("comparison_status"), str):
            self.analysis_status.set(
                f"{self.analysis_status.get()} 保存时 CLI 声明比较 "
                f"{summary['comparison_status']}（未重新采集）。"
            )

    def _show_analysis_report(self, report):
        keep_measurement_source = report.get("analysis") == "geometry_point_distance_from_pcb_ir" and \
            isinstance(getattr(self, "ir_distance_source_report", None), dict) and \
            isinstance(self.ir_distance_source_report.get("pcb_ir"), dict)
        if not keep_measurement_source:
            self.ir_distance_source_report = report if report.get("status") == "valid" and \
                isinstance(report.get("pcb_ir"), dict) else None
        self.analysis_report = report
        self._display_analysis(json.dumps(report, ensure_ascii=False, indent=2))
        self._display_inventory(report.get("inventory"))
        self._display_kicad_pad_list(report, reset_search=report.get("analysis") != "kicad_pcb_import")
        self._display_kicad_net_list(report)
        self._display_autodesign_candidates(report)
        self._display_geometry_preview()
        self._display_ir_board_choices()
        self._display_ir_pose_preview()
        if not keep_measurement_source:
            self._update_ir_distance_controls(reset=True)
        if report.get("analysis", "").startswith("geometry_") or report.get("analysis") == "kicad_pcb_import" or \
                (report.get("status") == "valid" and len(self.ir_distance_points) >= 2):
            self.analysis_results.select(self.geometry_tab)
        elif report.get("inventory"):
            self.analysis_results.select(self.inventory_tab)
        elif report.get("pose_preview", {}).get("status") == "preview":
            self.analysis_results.select(self.ir_pose_tab)
        elif report.get("analysis") == "autodesign_from_pcb_ir":
            autodesign_tab = getattr(self, "autodesign_tab", None)
            if autodesign_tab is not None:
                self.analysis_results.select(autodesign_tab)
        else:
            self.analysis_results.select(self.analysis_json_tab)
        self.analysis_export_button.configure(state="normal")
        bom_csv_button = getattr(self, "analysis_bom_csv_button", None)
        if bom_csv_button is not None:
            bom_csv_button.configure(
                state="normal" if report.get("analysis") == "bom_cost_optimization" and
                report.get("status") == "complete" and isinstance(report.get("result"), dict) else "disabled",
            )
        self.analysis_inventory_csv_button.configure(
            state="normal" if isinstance(report.get("inventory"), dict) and (
                (report.get("analysis") == "kicad_pcb_import" and report.get("status") == "partial") or
                (report.get("analysis") != "kicad_pcb_import" and report.get("status") == "valid")
            ) else "disabled",
        )
        geometry_csv_button = getattr(self, "analysis_geometry_csv_button", None)
        if geometry_csv_button is not None:
            geometry_csv_button.configure(
                state="normal" if report.get("analysis") == "kicad_pcb_import" and
                report.get("status") == "partial" and isinstance(report.get("preview"), dict) else "disabled",
            )
        bundle_button = getattr(self, "analysis_bundle_button", None)
        if bundle_button is not None:
            digest = report.get("source_sha256")
            source_path = getattr(self, "analysis_path", None)
            bundle_ready = isinstance(digest, str) and len(digest) == 64 and all(
                char in "0123456789abcdef" for char in digest
            )
            bundle_button.configure(
                state="normal" if report.get("analysis") == "kicad_pcb_import" and
                report.get("status") == "partial" and isinstance(report.get("inventory"), dict) and
                isinstance(report.get("preview"), dict) and bundle_ready and isinstance(source_path, Path) and
                source_path.suffix.lower() == ".kicad_pcb" else "disabled",
            )
        ir_button = getattr(self, "analysis_ir_button", None)
        if ir_button is not None:
            source_path = getattr(self, "analysis_path", None)
            ir_button.configure(
                state="normal" if report.get("analysis") == "kicad_pcb_import" and
                report.get("status") == "partial" and isinstance(report.get("source_sha256"), str) and
                isinstance(source_path, Path) and source_path.suffix.lower() == ".kicad_pcb"
                else "disabled",
            )
        if report["analysis"] in {"pcb_ir_validation", "pcb_analysis_report", "pcb_offline_analysis_report", "native_capture_conversion"} \
                and report["status"] in {"valid", "invalid"}:
            if isinstance(report.get("capture_summary"), dict):
                state = "本次模型校验通过" if report["status"] == "valid" else "本次模型校验不通过"
            else:
                state = "结构/语义校验通过" if report["status"] == "valid" else "结构/语义校验不通过"
            self.analysis_status.set(f"{state}：{report['error_count']} 个错误，{report['warning_count']} 个警告。")
        elif report["analysis"] == "kicad_pcb_import" and report["status"] == "partial":
            inventory = report.get("inventory", {})
            visible = " · ".join(
                f"{name} {value if isinstance(value, int) else '未知'}"
                for key, name in (("footprints", "封装"), ("pads", "焊盘"),
                                  ("nets", "网络"), ("tracks", "走线/圆弧"),
                                  ("vias", "过孔"), ("zones", "覆铜"))
                if isinstance((metric := inventory.get(key)), dict)
                for value in (metric.get("count"),)
            )
            self.analysis_status.set(
                f"已只读导入 KiCad PCB（部分解析）：{visible}。这是源文件示意，不认证 EDA 来源/物理坐标或 DRC。"
            )
        elif report["analysis"] == "kicad_pcb_import":
            self.analysis_status.set(f"KiCad PCB 尚无法解析：{report.get('reason_code', 'unknown')}。未修改源文件。")
        elif report.get("analysis") == "bom_cost_optimization" and report.get("status") == "complete":
            result = report["result"]

            def total_text(name):
                total = result.get(name, {}).get("total_cost", {})
                amount = total.get("total")
                if total.get("status") == "unknown" or amount is None:
                    return "成本未知"
                return f"{total.get('currency') or '未知币种'} {amount}"

            self.analysis_status.set(
                f"BOM 成本方案：原始 {total_text('original')} · 经济 {total_text('economic')} · "
                f"稳定供应 {total_text('stable_supply')}。导入价格未经联网核实；替换仍需用户确认。"
            )
        elif report.get("analysis") == "autodesign_from_pcb_ir":
            self.analysis_status.set(self._autodesign_analysis_status(report))
        elif report.get("analysis") == "host_diagnostics_report" and report.get("status") in {"complete", "partial"}:
            details = report["host_diagnostics"]
            capture = details["current_project_capture"]
            next_step = _host_diagnostics_next_step(details)
            self.analysis_status.set(
                f"已重新打开{'完整' if report['status'] == 'complete' else '部分'}联调回执："
                f"{capture['document_type']} · 工程已选择 {'是' if capture['project_selected'] else '否'}。"
                + (f"下一步：{next_step}。" if next_step else "")
                + "这是保存的诊断快照，不会重新连接 EDA 或重新采集工程。"
            )
        elif report.get("analysis") == "panel_check_report" and report.get("status") in {"observed", "partial"}:
            details = report["panel_check"]
            cli = details["cli"]
            extension = details["extension_registry"]
            opening = details["panel_open"]
            recovery = details["recovery"]
            recovery_text = {
                "start_or_restart_eda": "启动或重启匹配版本的 EDA",
                "open_one_eda_user_window": "在 EDA 中打开一个用户窗口",
                "deactivate_old_extension_if_needed": "在“已安装”中停用旧 PCB-Agent（如有）",
                "import_current_version_package":
                    f"在“扩展管理器 → 导入”选择 {recovery['extension_filename'] or '当前版本包'}",
                "enable_extension": "在“已安装”中启用 PCB-Agent",
                "enable_external_interactions": "仅在该扩展设置中启用外部交互权限",
                "restart_eda": "完全退出并重新打开 EDA Pro",
                "rerun_panel_check": "重新运行 panel-check",
                "open_panel_if_registered":
                    "仅当回调已注册时运行 open-panel，并在 EDA 界面确认",
                "run_host_check":
                    "面板显示后运行 host-check，导出脱敏宿主诊断",
                "confirm_panel_visible": "在 EDA 界面确认面板已显示",
                "keep_not_verified_until_confirmed": "确认前保持 NOT VERIFIED",
                "check_extension_runtime_logs": "查看扩展运行日志中的安全错误码",
            }
            recovery_steps = [recovery_text[step] for step in recovery["steps"]]
            recovery_summary = " → ".join(recovery_steps)
            command_summary = "；命令顺序：" + " → ".join(recovery.get("commands", ()))
            self.analysis_status.set(
                f"已重新打开面板检查快照：EDA CLI {'已连接' if cli.get('connected') else '未确认连接'} · "
                f"PCB-Agent 回调 {'已注册' if extension.get('dashboard_callback_registered') else '未注册/未知'} · "
                f"面板请求 {'已发出' if opening.get('open_requested') else '未发出'}。恢复顺序：{recovery_summary}。"
                f"{command_summary}。"
                "面板显示与真实工程读取未验证；这是保存的检查快照，重开不会重新连接 EDA。"
            )
        elif report.get("analysis") == "autodesign_review" and report.get("status") == "observed":
            review = report["review"]
            selected = review.get("selected") or {}
            self.analysis_status.set(
                f"已重新打开脱敏自动设计审核包：候选 {review['candidate_count']} 个 · "
                f"可行 {review['eligible_candidate_count']} 个 · Pareto {review['pareto_candidate_count']} 个 · "
                f"选中独立复核 {selected.get('independent_verification_status', 'unknown')}。"
                "这是软件候选审核，不是原生 DRC、电气、制造、保存重开或工程写回验收；写入 0。"
            )
        elif report.get("analysis") == "design_report" and report.get("status") == "observed":
            design_report = report["design_report"]
            candidate = design_report["candidate_result"]
            evidence = design_report["evidence"]
            self.analysis_status.set(
                f"已重新打开候选设计报告：候选 {candidate['candidate_count']} 个 · "
                f"可行 {candidate['eligible_candidate_count']} 个 · "
                f"软件独立复核 {evidence['software_independent_verification']}。"
                "这是软件候选报告，不是原生 DRC、电气、制造、保存重开或工程写回验收；写入 0。"
            )
        elif report.get("analysis") == "routing_ir_retry" and report.get("status") in {
                "observed", "complete", "infeasible"}:
            retry = report.get("retry") or {}
            trials = retry.get("trials") if isinstance(retry, dict) else ()
            selected = retry.get("selected_grid_pitch_mm") if isinstance(retry, dict) else None
            self.analysis_status.set(
                f"PCB-IR 路由重试 {len(trials) if isinstance(trials, list) else '未知'} 个 trial · "
                f"择优网格 {selected or '无'}。这是软件候选和独立网格复核结果，未执行原生 DRC、制造验证或 EDA 写入。"
            )
        elif report["status"] == "complete":
            result = report["result"]
            if "area" in result:
                self.analysis_status.set(f"单多边形面积：{result['area']} {result['area_unit']}（外环减孔），不是制造报价。")
            elif "distance" in result:
                if report.get("input_origin", {}).get("kind") == "pcb_ir_measurement_points":
                    self.analysis_status.set(
                        f"PCB-IR 已知点距离：{result['distance']} {result['distance_unit']}；"
                        "坐标物理单位/来源身份未验证，不是边缘间距或 DRC。"
                    )
                else:
                    self.analysis_status.set(f"点间距离：{result['distance']} {result['distance_unit']}；仅几何测量，不是 DRC 或边缘间距。")
            else:
                self.analysis_status.set(f"几何计算完成：关系 {result['relation']}。")
        else:
            self.analysis_status.set(f"无法判定：{report.get('reason_code', 'unknown')}。输入文件未修改。")

    def _display_autodesign_candidates(self, report):
        tree = getattr(self, "autodesign_candidate_tree", None)
        status = getattr(self, "autodesign_status", None)
        if tree is None:
            return
        for item in tree.get_children():
            tree.delete(item)
        if not isinstance(report, dict) or report.get("analysis") != "autodesign_from_pcb_ir":
            if status is not None:
                status.set("运行 PCB-IR 自动设计示例或打开已有结果 JSON 后显示候选与指标。")
            return
        result = report.get("result")
        candidates = result.get("candidates") if isinstance(result, dict) else None
        candidates = candidates if isinstance(candidates, list) else []
        selected_id = report.get("selected_candidate_id")
        visible_candidates = candidates[:300]
        for candidate in visible_candidates:
            if not isinstance(candidate, dict):
                continue
            objectives = candidate.get("placement_objectives")
            objectives = objectives if isinstance(objectives, dict) else {}
            routing = candidate.get("routing")
            routing = routing if isinstance(routing, dict) else {}
            summary = routing.get("summary")
            summary = summary if isinstance(summary, dict) else {}
            verification = routing.get("independent_verification")
            verification = verification if isinstance(verification, dict) else {}
            candidate_id = candidate.get("placement_candidate_id")
            display_id = str(candidate_id or "未知")
            if candidate_id == selected_id:
                display_id += " · 已选"
            tree.insert("", "end", values=(
                display_id,
                "可行" if candidate.get("eligible") is True else "拒绝",
                "是" if candidate.get("pareto_optimal") is True else "否",
                verification.get("status", "unknown"),
                summary.get("via_count", "未知"),
                summary.get("length_mm_estimate", "未知"),
                objectives.get("hpwl", "未知"),
                objectives.get("movement_from_current", "未知"),
                objectives.get("placement_spread", "未知"),
            ))
        if status is None:
            return
        if candidates:
            status.set(
                f"板 {report.get('board_id', '未知')} · 显示 {len(visible_candidates)}/{len(candidates)} 个候选 · "
                f"{report.get('eligible_candidate_count', 0)} 个满足当前软件硬约束 · "
                f"{report.get('pareto_candidate_count', 0)} 个 Pareto 候选。"
                "输入的 PCB-IR/规则由调用方提供，未认证为实时 EDA 工程。"
            )
        else:
            status.set(f"没有可显示的候选：{report.get('reason_code', report.get('status', 'unknown'))}。")

    @staticmethod
    def _autodesign_analysis_status(report):
        result = report.get("result") if isinstance(report.get("result"), dict) else {}
        selected = result.get("selected") if isinstance(result.get("selected"), dict) else {}
        routing = selected.get("routing") if isinstance(selected.get("routing"), dict) else {}
        summary = routing.get("summary") if isinstance(routing.get("summary"), dict) else {}
        prefix = (
            f"PCB-IR 离线自动设计：候选 {report.get('candidate_count', 0)} · "
            f"可行 {report.get('eligible_candidate_count', 0)} · "
            f"Pareto {report.get('pareto_candidate_count', 0)} · "
        )
        if report.get("status") == "complete":
            outcome = (
                f"独立网格通过；选中线长 {summary.get('length_mm_estimate', '未知')} mm / "
                f"过孔 {summary.get('via_count', '未知')}"
            )
        elif report.get("status") == "infeasible":
            outcome = "没有通过独立网格复核的可行候选"
        else:
            outcome = f"输入无效：{report.get('reason_code', 'unknown')}"
        return f"{prefix}{outcome}。未调用 EDA、未写入工程。"

    def export_analysis(self):
        from tkinter import filedialog

        if self.analysis_report is None or self.analysis_path is None:
            return
        selected = filedialog.asksaveasfilename(
            parent=self.root, title="导出离线分析结果（新文件）", defaultextension=".json",
            initialfile=f"{self.analysis_path.stem}-analysis.json", filetypes=[("JSON 文件", "*.json")],
        )
        if not selected:
            return
        try:
            save_offline_report(Path(selected), self.analysis_report, input_path=self.analysis_path)
        except FileExistsError:
            self.analysis_status.set("导出文件已存在；请选择新文件名，原文件未覆盖。")
        except (OSError, ValueError):
            self.analysis_status.set("无法导出；请选择可写的新文件，且不要选择输入文件。")
        else:
            self.analysis_status.set(f"已导出分析结果：{selected}")

    def export_inventory_csv(self):
        from tkinter import filedialog

        inventory = (self.analysis_report or {}).get("inventory")
        report = self.analysis_report or {}
        is_kicad = report.get("analysis") == "kicad_pcb_import" and report.get("status") == "partial"
        if not isinstance(inventory, dict) or (not is_kicad and report.get("status") != "valid"):
            self.analysis_status.set("请先运行部分 KiCad 清单解析，或校验有效 PCB-IR。")
            return
        selected = filedialog.asksaveasfilename(
            parent=self.root, title="导出工程清单 CSV（新文件）", defaultextension=".csv",
            initialfile="kicad-pcb-inventory.csv" if is_kicad else "pcb-agent-inventory.csv",
            filetypes=[("CSV 文件", "*.csv")],
        )
        if not selected:
            return
        try:
            with Path(selected).open("x", encoding="utf-8", newline="") as stream:
                stream.write(kicad_inventory_csv(inventory) if is_kicad else pcb_ir_inventory_csv(inventory))
        except FileExistsError:
            self.analysis_status.set("导出文件已存在；请选择新文件名，原文件未覆盖。")
        except OSError:
            self.analysis_status.set("无法导出工程清单；请选择可写的新文件。")
        else:
            self.analysis_status.set(f"已导出脱敏工程清单 CSV：{selected}")

    def export_bom_cost_csv(self):
        from tkinter import filedialog

        report = self.analysis_report or {}
        result = report.get("result")
        if report.get("analysis") != "bom_cost_optimization" or report.get("status") != "complete" or \
                not isinstance(result, dict):
            self.analysis_status.set("请先导入 BOM 成本草稿 CSV 并完成方案计算。")
            return
        selected = filedialog.asksaveasfilename(
            parent=self.root, title="导出 BOM 成本方案 CSV（新文件）", defaultextension=".csv",
            initialfile=f"{self.analysis_path.stem}-bom-cost.csv" if self.analysis_path else "bom-cost.csv",
            filetypes=[("CSV 文件", "*.csv")],
        )
        if not selected:
            return
        try:
            from pcb_agent.__main__ import _bom_cost_csv

            with Path(selected).open("xb") as stream:
                stream.write(_bom_cost_csv(result))
        except FileExistsError:
            self.analysis_status.set("导出文件已存在；请选择新文件名，原文件未覆盖。")
        except (OSError, TypeError, ValueError):
            self.analysis_status.set("无法导出 BOM 成本方案；请选择可写的新文件。")
        else:
            self.analysis_status.set(f"已导出 BOM 三方案与价格证据 CSV：{selected}")

    def export_geometry_csv(self):
        from tkinter import filedialog

        report = self.analysis_report or {}
        if report.get("analysis") != "kicad_pcb_import" or report.get("status") != "partial":
            self.analysis_status.set("请先运行 KiCad 原生 PCB 的只读部分解析。")
            return
        selected = filedialog.asksaveasfilename(
            parent=self.root, title="导出 KiCad 源几何 CSV（新文件）", defaultextension=".csv",
            initialfile=f"{self.analysis_path.stem}-geometry.csv" if self.analysis_path else "kicad-pcb-geometry.csv",
            filetypes=[("CSV 文件", "*.csv")],
        )
        if not selected:
            return
        try:
            with Path(selected).open("x", encoding="utf-8", newline="") as stream:
                stream.write(kicad_geometry_csv(report))
        except FileExistsError:
            self.analysis_status.set("导出文件已存在；请选择新文件名，原文件未覆盖。")
        except OSError:
            self.analysis_status.set("无法导出 KiCad 几何 CSV；请选择可写的新文件。")
        else:
            self.analysis_status.set(f"已导出部分解析的源几何 CSV：{selected}")

    def export_kicad_analysis_bundle(self):
        from tkinter import filedialog

        report = self.analysis_report or {}
        if report.get("analysis") != "kicad_pcb_import" or report.get("status") != "partial":
            self.analysis_status.set("请先运行 KiCad PCB 的只读部分解析。")
            return
        selected = filedialog.askdirectory(
            parent=self.root, title="选择 KiCad 分析包的现有输出目录", mustexist=True,
        )
        if not selected:
            return
        try:
            bundle_path = write_kicad_export_bundle(report, selected, self.analysis_path)
        except FileExistsError:
            self.analysis_status.set("该 KiCad 源文件已有分析包；请选其他输出目录。")
        except (OSError, TypeError, ValueError) as error:
            if str(error) == "source_changed_since_import":
                self.analysis_status.set("KiCad 源文件在导入后已变更；请重新运行分析再导出。")
                return
            self.analysis_status.set("无法导出 KiCad 分析包；请检查输出目录并确认分析报告有效。")
        else:
            self.analysis_status.set(f"已导出部分解析的 KiCad 分析包：{bundle_path}")

    def export_kicad_pcb_ir_v1(self):
        from tkinter import filedialog

        report = self.analysis_report or {}
        source_path = self.analysis_path
        digest = report.get("source_sha256")
        if report.get("analysis") != "kicad_pcb_import" or report.get("status") != "partial" or \
                not isinstance(source_path, Path) or source_path.suffix.lower() != ".kicad_pcb" or \
                not isinstance(digest, str):
            self.analysis_status.set("请先对原始 KiCad PCB 文件运行只读分析。")
            return
        selected = filedialog.asksaveasfilename(
            parent=self.root, title="导出部分 PCB-IR V1（新文件）", defaultextension=".json",
            initialfile=f"{source_path.stem}-pcb-ir-v1.json", filetypes=[("JSON 文件", "*.json")],
        )
        if not selected:
            return
        try:
            payload = kicad_pcb_ir_v1_json(source_path, digest)
            with Path(selected).open("x", encoding="utf-8", newline="") as stream:
                stream.write(payload)
        except FileExistsError:
            self.analysis_status.set("导出文件已存在；请选择新文件名，原文件未覆盖。")
        except ValueError as error:
            if str(error) == "source_changed_since_import":
                self.analysis_status.set("KiCad 源文件在导入后已变更；请重新运行分析再导出。")
            else:
                self.analysis_status.set("无法生成 PCB-IR V1；请确认原始 KiCad 文件仍可读取且转换结果有效。")
        except OSError:
            self.analysis_status.set("无法写入 PCB-IR V1；请选择可写的新文件。")
        else:
            self.analysis_status.set(
                f"已导出 PCB-IR V1（partial）；未捕获字段保留 unknown，不代表 EDA/DRC/制造验证：{selected}"
            )

    def query_cli_diagnostics(self):
        executable = self._selected_eda_executable()
        self._start_background_job(
            "cli-diagnostics", self.cli_diagnostics_button, self.cli_diagnostics_status,
            "正在查询 CLI 只读诊断…",
            (lambda: read_only_cli_diagnostics(executable)) if executable else read_only_cli_diagnostics,
        )

    def choose_eda_executable(self):
        from tkinter import filedialog

        selected = filedialog.askopenfilename(
            parent=self.root, title="选择嘉立创 EDA Pro 程序", filetypes=[("EDA 程序", "*.exe")],
        )
        if selected:
            self.eda_executable.set(selected)

    def _selected_eda_executable(self):
        field = getattr(self, "eda_executable", None)
        return field.get().strip() or None if field is not None else None

    def _start_background_job(self, name, button, status, message, operation):
        if name in self.background_jobs:
            return
        self.background_jobs.add(name)
        button.configure(state="disabled")
        status.set(message)

        def run():
            try:
                result = operation()
            except Exception:
                if name == "cli-diagnostics":
                    result = {
                        "status": "unknown", "detected": None, "doctor": None,
                        "capabilities": None, "errors": ["background_operation_failed"],
                        "design_writes": 0,
                    }
                else:
                    result = {
                        "status": "unknown", "reason": "background_operation_failed",
                        "design_writes": 0,
                    }
            self.background_events.put((name, result))

        threading.Thread(target=run, name=f"pcb-agent-{name}", daemon=True).start()

    def _drain_background_events(self):
        while True:
            try:
                name, report = self.background_events.get_nowait()
            except Empty:
                return
            self.background_jobs.discard(name)
            if name == "cli-diagnostics":
                self.cli_diagnostics_button.configure(state="normal")
                self._show_cli_diagnostics(report)
            elif name == "project-observation":
                self.project_observation_button.configure(state="normal")
                self._show_project_observation(report)
            elif name == "live-capture-analysis":
                self.live_capture_button.configure(state="normal")
                self._show_live_capture_analysis(report)

    def _show_cli_diagnostics(self, report):
        self.cli_diagnostics_report = report
        self.cli_diagnostics_export_button.configure(state="normal")
        errors = report["errors"]
        if report["status"] == "unknown":
            self.cli_diagnostics_status.set(
                f"CLI 状态未知（{', '.join(errors) or 'unknown'}）；未执行任何设计写入。"
            )
        elif errors:
            self.cli_diagnostics_status.set(
                f"CLI 只读诊断部分可用；{', '.join(errors)}；未执行任何设计写入。"
            )
        else:
            self.cli_diagnostics_status.set("CLI 只读诊断完成；未执行任何设计写入。")
        doctor = report["doctor"] or {}
        capability_rows = report["capabilities"] or {}
        extension_status = report.get("extension_status") or {}
        recognized = extension_status.get("recognized")
        recognized_text = "已识别" if recognized is True else "未识别" if recognized is False else "未知"
        dashboard_registered = extension_status.get("dashboard_callback_registered")
        dashboard_registered_text = "已观察" if dashboard_registered is True else (
            "未观察" if dashboard_registered is False else "未知"
        )
        project = _safe_project_observation(report.get("project_observation"))
        if project["status"] == "observed":
            counts = "/".join(str(project[key]) if isinstance(project.get(key), int) else "unknown"
                               for key in ("board_count", "pcb_count", "schematic_count"))
            project_text = f"工程树 Board/PCB/原理图 {counts}；器件/Pin/Pad/Net unknown"
        else:
            project_text = f"工程树={project['status']}({project.get('reason', 'unknown')})"
        capability_text = ", ".join(
            f"{name}({item.get('visibility', 'unknown')})"
            for name, item in sorted(capability_rows.items())
            if isinstance(item, dict)
        ) or "unknown"
        self.cli_diagnostics_output.set(
            " · ".join((
                f"检测到={report['detected'] if report['detected'] is not None else 'unknown'}",
                f"连接={doctor.get('connected', 'unknown')}",
                f"版本匹配={doctor.get('version_match', 'unknown')}",
                f"客户端={doctor.get('client_version', 'unknown')}",
                f"Bridge={doctor.get('bridge_version', 'unknown')}",
                f"模式={doctor.get('mode', 'unknown')}",
                f"PCB-Agent 扩展={recognized_text}",
                f"CLI 菜单回调注册={dashboard_registered_text}",
                project_text,
                f"文档化能力({len(capability_rows)})={capability_text}",
                "design_writes=0",
            ))
        )

    def export_cli_diagnostics(self):
        from tkinter import filedialog

        if self.cli_diagnostics_report is None:
            self.cli_diagnostics_status.set("请先读取 CLI 诊断，再导出摘要。")
            return
        selected = filedialog.asksaveasfilename(
            parent=self.root, title="导出 CLI 诊断摘要（新文件）", defaultextension=".json",
            initialfile="pcb-agent-cli-diagnostics.json", filetypes=[("JSON 文件", "*.json")],
        )
        if not selected:
            return
        try:
            save_cli_diagnostics_report(Path(selected), self.cli_diagnostics_report)
        except FileExistsError:
            self.cli_diagnostics_status.set("导出文件已存在；请选择新文件名，原文件未覆盖。")
        except OSError:
            self.cli_diagnostics_status.set("无法导出诊断摘要；请选择可写的新文件。")
        else:
            self.cli_diagnostics_status.set(f"已导出脱敏 CLI 诊断摘要：{selected}")

    def observe_current_project(self):
        executable = self._selected_eda_executable()
        self._start_background_job(
            "project-observation", self.project_observation_button, self.project_observation_status,
            "正在只读检查唯一活动工程…",
            (lambda: observe_unique_user_project(executable)) if executable else observe_unique_user_project,
        )

    def capture_current_project(self):
        from pcb_agent.ipc.project_capture import capture_unique_user_project

        executable = self._selected_eda_executable()
        self._start_background_job(
            "live-capture-analysis", self.live_capture_button, self.live_capture_status,
            "正在通过固定 CLI 只读动作采集唯一活动工程…关联文档可能切换焦点。",
            lambda: capture_unique_user_project(executable),
        )

    def _show_live_capture_analysis(self, report):
        analysis = report.get("analysis") if isinstance(report, dict) else None
        if isinstance(analysis, dict) and analysis.get("analysis") == "native_capture_conversion":
            self.analysis_path = Path(report["analysis_path"])
            self.analysis_file.set("当前工程固定 CLI 只读捕获（本机 local/）")
            self.analysis_run_button.configure(state="normal")
            self._show_analysis_report(analysis)
            self.notebook.select(self.offline_analysis_tab)
            summary = report.get("capture_summary", {})
            counts = summary.get("counts", {}) if isinstance(summary, dict) else {}
            details = " / ".join(
                f"{label} {counts.get(key, '未知')}" for key, label in (
                    ("components", "器件"), ("pins", "Pin"), ("pads", "Pad"),
                    ("nets", "Net"), ("no_connects", "NC"),
                )
            )
            unresolved = summary.get("unresolved_library_getters")
            if isinstance(unresolved, dict):
                labels = (("device", "Device"), ("footprint", "Footprint"), ("symbol", "Symbol"))
                unresolved_text = "库查询未解析影响的器件数 " + " / ".join(
                    f"{label} {unresolved.get(key, 0)}" for key, label in labels
                )
            else:
                unresolved_text = ""
            self.live_capture_status.set(
                f"本次模型校验 {analysis.get('status', 'unknown')}；当前声明比较 "
                f"{summary.get('comparison_status', 'unknown')}；{details}；"
                f"{unresolved_text + '；' if unresolved_text else ''}设计写入 0。"
            )
            self.analysis_status.set(
                self.analysis_status.get() + " 此读取路径不验证原生插件宿主运行。"
            )
        else:
            status = report.get("status", "unknown") if isinstance(report, dict) else "unknown"
            reason = report.get("reason", "unknown") if isinstance(report, dict) else "unknown"
            self.live_capture_status.set(
                f"采集状态 {status}（{reason}）；未切换或关闭会话，未执行设计写入。"
            )

    def _show_project_observation(self, report):
        self.project_observation_report = report
        self.project_observation_export_button.configure(state="normal")
        if report.get("status") == "observed":
            self.project_observation_status.set(
                f"已只读读取当前工程：Board {report['board_count']}，PCB {report['pcb_count']}，"
                f"原理图 {report['schematic_count']}；工程树已观察，器件/Pin/Pad/Net 未读取；design_writes=0。"
            )
        else:
            self.project_observation_status.set(
                f"工程状态 {report.get('status', 'unknown')}（{report.get('reason', 'unknown')}）；"
                "没有切换会话或修改工程。"
            )

    def export_project_observation(self):
        from tkinter import filedialog

        if self.project_observation_report is None:
            self.project_observation_status.set("请先读取当前工程，再导出观察摘要。")
            return
        selected = filedialog.asksaveasfilename(
            parent=self.root, title="导出工程观察摘要（新文件）", defaultextension=".json",
            initialfile="pcb-agent-project-observation.json", filetypes=[("JSON 文件", "*.json")],
        )
        if not selected:
            return
        try:
            save_project_observation_report(Path(selected), self.project_observation_report)
        except FileExistsError:
            self.project_observation_status.set("导出文件已存在；请选择新文件名，原文件未覆盖。")
        except OSError:
            self.project_observation_status.set("无法导出工程观察摘要；请选择可写的新文件。")
        else:
            self.project_observation_status.set(f"已导出脱敏工程观察摘要：{selected}")

    def start(self):
        if self.runner is not None:
            return
        origin = self.origin.get().strip()
        if not origin:
            self.status.set("请先从插件面板复制当前 IFrame Origin 并粘贴到此处，再启动内核。")
            return
        if origin == "null":
            self.status.set("当前 IFrame Origin 为 null（不透明来源），本机内核无法接受；请在提供可信非 null Origin 的扩展环境中使用。")
            return
        self.runner = KernelRunner(origin)
        self.token = None
        self.start_button.configure(state="disabled")
        self.copy_button.configure(state="disabled")
        self.stop_button.configure(state="normal")
        self.origin_entry.configure(state="disabled")
        self.status.set("正在启动只读模型校验内核…")
        self.runner.start()

    def copy_token(self):
        if self.token is None or self.closing:
            return
        try:
            self.root.clipboard_clear()
            self.root.clipboard_append(self.token)
        except Exception:
            self.manual_token.set(self.token)
            self.manual_token_frame.grid(sticky="ew", pady=(8, 0))
            self.status.set("系统剪贴板不可用；请从下方选中配对码手动复制。配对码仅用于本次进程。")
            return
        self._clear_manual_token()
        self.status.set("内核配对码已复制；仅用于本次内核进程。")

    def _clear_manual_token(self):
        self.manual_token.set("")
        self.manual_token_frame.grid_remove()

    def stop(self):
        if self.runner is not None:
            self.runner.stop()
            self.token = None
            self._clear_manual_token()
            self.copy_button.configure(state="disabled")
            self.stop_button.configure(state="disabled")
            self.status.set("正在停止内核…EDA 窗口不受影响。")

    def close(self):
        self.closing = True
        if self.runner is None:
            self.root.destroy()
        else:
            self.stop()

    def poll(self):
        self._drain_background_events()
        if self.runner is not None:
            try:
                while True:
                    event, value = self.runner.events.get_nowait()
                    if event == "ready" and not self.runner.stop_requested.is_set():
                        port, self.token = value
                        self.copy_button.configure(state="normal")
                        self.stop_button.configure(state="normal")
                        self.status.set(f"本地内核已启动：127.0.0.1:{port}；开放 PCB-IR 校验、几何试算与 BOM 成本优化。")
                    elif event == "error":
                        self.status.set(_kernel_start_error_message(value))
                    elif event == "stopped":
                        self.runner = None
                        self.token = None
                        self._clear_manual_token()
                        self.copy_button.configure(state="disabled")
                        self.stop_button.configure(state="disabled")
                        self.start_button.configure(state="normal")
                        self.origin_entry.configure(state="normal")
                        if self.status.get().startswith("正在停止"):
                            self.status.set("本地内核已停止；EDA 窗口不受影响。")
                        break
            except Empty:
                pass
        if self.closing and self.runner is None:
            self.root.destroy()
        else:
            self.root.after(100, self.poll)


def main(argv=None):
    cli_commands = {
        "analyze", "inventory-csv", "geometry-csv", "pad-details-csv", "net-inventory-csv",
        "export-kicad-bundle", "bom-cost", "manufacturing-cost",
        "placement-plan", "placement-candidates", "routing-plan", "routing-candidates", "routing-ir-plan", "routing-ir-retry",
        "validate-ir", "geometry", "capture-project", "observe", "extension-status", "open-panel", "panel-check", "demo-kicad-bundle",
        "host-check",
    }
    arguments = list(sys.argv[1:] if argv is None else argv)
    if arguments and arguments[0] in cli_commands:
        # Keep the portable executable's GUI entry point, while exposing the
        # existing bounded offline CLI without importing it during module load.
        from pcb_agent.__main__ import main as cli_main

        return cli_main(arguments)

    import argparse

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--self-check", action="store_true", help="Run a headless deterministic core check")
    parser.add_argument("--self-check-output", type=Path, help="Write a new self-check result JSON file")
    args = parser.parse_args(arguments)
    if args.self_check:
        result = evaluate_geometry({
            "operation": "relation",
            "context": {"board_id": "self-check", "frame_id": "board", "unit": "mm"},
            "precision": {"quantum": "0.001", "tolerance": "0", "uncertainty": "0"},
            "a": {"kind": "circle", "center": ["0", "0"], "radius": "1"},
            "b": {"kind": "circle", "center": ["2", "0"], "radius": "1"},
        })
        area_result = evaluate_geometry({
            "operation": "area",
            "context": {"board_id": "self-check", "frame_id": "board", "unit": "mm"},
            "polygon": {"kind": "polygon",
                        "outer": [["0", "0"], ["10", "0"], ["10", "10"], ["0", "10"]],
                        "holes": [[["4", "4"], ["6", "4"], ["6", "6"], ["4", "6"]]]},
        })
        passed = result["relation"] == "touching" and area_result["area"] == "96"
        report = {"status": "ok" if passed else "failed",
                  "geometry_relation": result["relation"],
                  "geometry_area": area_result["area"], "area_unit": area_result["area_unit"],
                  "eda_access": False, "design_writes": 0}
        if args.self_check_output is not None:
            with args.self_check_output.open("x", encoding="utf-8") as stream:
                stream.write(json.dumps(report) + "\n")
        if sys.stdout is not None:
            print(json.dumps(report))
        return 0 if report["status"] == "ok" else 1

    import tkinter as tk

    root = tk.Tk()
    KernelLauncher(root)
    root.mainloop()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
