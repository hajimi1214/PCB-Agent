"""Screen-only projection of observed typed PCB-IR component poses."""
from __future__ import annotations

from decimal import Decimal, localcontext
import math


_LENGTH_UNITS = frozenset({"mm", "mil", "um", "inch"})
_ANGLE_CONVENTION = "counterclockwise_from_x"


def pcb_ir_pose_scene(payload: dict, width: int = 640, height: int = 260, *, board_id: str | None = None) -> dict:
    """Project observed component poses from one board frame onto a screen."""
    if not isinstance(payload, dict):
        return _unknown("ir_unavailable")
    if not isinstance(width, int) or isinstance(width, bool) or width < 1 or \
            not isinstance(height, int) or isinstance(height, bool) or height < 1:
        return _unknown("canvas_size_invalid")

    project = payload.get("project")
    boards = project.get("boards") if isinstance(project, dict) else None
    if board_id is not None:
        matches = [board for board in boards if isinstance(board, dict) and board.get("board_id") == board_id] \
            if isinstance(boards, list) else []
        if len(matches) != 1:
            return _unknown("board_selection_ambiguous" if matches else "board_selection_not_found")
        boards = matches
    if not isinstance(boards, list) or len(boards) != 1 or not isinstance(boards[0], dict):
        reason = "board_selection_ambiguous" if isinstance(boards, list) and len(boards) > 1 else "board_unavailable"
        skipped = []
        for board in boards if isinstance(boards, list) else []:
            if isinstance(board, dict) and isinstance(board.get("components"), list):
                skipped.extend(_skip(component, "board_selection_ambiguous")
                               for component in board["components"] if isinstance(component, dict))
        return _unknown(reason, skipped)

    board = boards[0]
    frames = board.get("frames")
    components = board.get("components")
    if not isinstance(frames, list) or not isinstance(components, list):
        return _unknown("board_pose_data_unavailable")

    candidates = []
    skipped = []
    for component in components:
        if not isinstance(component, dict):
            skipped.append({"reference": "?", "reason": "component_invalid"})
            continue
        pose_fact = component.get("pose")
        reference = _reference(component)
        if not isinstance(pose_fact, dict) or pose_fact.get("status") != "observed":
            skipped.append({"reference": reference, "reason": "pose_not_observed"})
            continue

        pose = pose_fact.get("value")
        if not isinstance(pose, dict):
            skipped.append({"reference": reference, "reason": "pose_value_missing"})
            continue
        position = pose.get("position")
        if not isinstance(position, dict):
            skipped.append({"reference": reference, "reason": "pose_position_missing"})
            continue
        frame_id = position.get("frame_id")
        if not isinstance(frame_id, str) or not frame_id.strip():
            skipped.append({"reference": reference, "reason": "board_frame_id_invalid"})
            continue
        matching_frames = [frame for frame in frames
                           if isinstance(frame, dict) and frame.get("frame_id") == frame_id]
        if len(matching_frames) != 1 or matching_frames[0].get("kind") != "board":
            skipped.append({"reference": reference, "reason": "board_frame_invalid"})
            continue

        frame_unit = matching_frames[0].get("unit")
        if not isinstance(frame_unit, str) or frame_unit not in _LENGTH_UNITS:
            skipped.append({"reference": reference, "reason": "board_frame_unit_unknown"})
            continue
        x = _quantity(position.get("x"), frame_unit)
        y = _quantity(position.get("y"), frame_unit)
        if x is None or y is None:
            skipped.append({"reference": reference, "reason": "pose_coordinate_invalid"})
            continue
        angle = _decimal(pose.get("angle_degrees"))
        side = pose.get("side")
        mirror = pose.get("mirrored_x")
        orientation_known = (
            angle is not None and pose.get("angle_convention") == _ANGLE_CONVENTION and
            isinstance(side, dict) and side.get("status") == "observed" and side.get("value") == "top" and
            isinstance(mirror, dict) and mirror.get("status") == "observed" and mirror.get("value") is False
        )
        candidates.append({"reference": reference, "frame_id": frame_id,
                           "unit": frame_unit, "x": x, "y": y,
                           "angle": angle if orientation_known else None})

    if not candidates:
        return _unknown("no_usable_observed_pose", skipped)

    frames_and_units = {(item["frame_id"], item["unit"]) for item in candidates}
    if len(frames_and_units) != 1:
        skipped.extend({"reference": item["reference"], "reason": "pose_frame_or_unit_mismatch"}
                       for item in candidates)
        return _unknown("pose_frame_or_unit_ambiguous", skipped)

    with localcontext() as context:
        context.prec = 192
        min_x = min(item["x"] for item in candidates)
        min_y = min(item["y"] for item in candidates)
        max_x = max(item["x"] for item in candidates)
        max_y = max(item["y"] for item in candidates)
        span_x = max_x - min_x
        span_y = max_y - min_y
        margin = Decimal(24)
        drawable_width = max(Decimal(width) - 2 * margin, Decimal(1))
        drawable_height = max(Decimal(height) - 2 * margin, Decimal(1))
        scale = min(drawable_width / (span_x or Decimal(1)),
                    drawable_height / (span_y or Decimal(1)))
        center_x = (min_x + max_x) / 2
        center_y = (min_y + max_y) / 2
        marker_length = min(Decimal(width), Decimal(height)) / 12
        items = []
        for item in candidates:
            screen_x = width / 2 + float((item["x"] - center_x) * scale)
            screen_y = height / 2 - float((item["y"] - center_y) * scale)
            row = {
                "reference": item["reference"],
                "x": screen_x,
                "y": screen_y,
                "direction_x": None,
                "direction_y": None,
            }
            if item["angle"] is not None:
                angle = math.radians(float(item["angle"] % Decimal(360)))
                row["direction_x"] = screen_x + float(marker_length) * math.cos(angle)
                row["direction_y"] = screen_y - float(marker_length) * math.sin(angle)
            items.append(row)

    return {
        "status": "preview",
        "board_id": board.get("board_id"),
        "frame_id": candidates[0]["frame_id"],
        "unit": candidates[0]["unit"],
        "bounds": {"min_x": str(min_x), "min_y": str(min_y),
                   "max_x": str(max_x), "max_y": str(max_y)},
        "items": items,
        "skipped_count": len(skipped),
        "skipped": skipped,
    }


def _quantity(value: object, frame_unit: str) -> Decimal | None:
    if not isinstance(value, dict) or not isinstance(value.get("unit"), str) or \
            value["unit"] not in _LENGTH_UNITS or value["unit"] != frame_unit:
        return None
    return _decimal(value.get("value"))


def _decimal(value: object) -> Decimal | None:
    if not isinstance(value, str):
        return None
    try:
        number = Decimal(value)
    except Exception:
        return None
    return number if number.is_finite() else None


def _reference(component: dict) -> str:
    fact = component.get("reference")
    if isinstance(fact, dict) and fact.get("status") == "observed" and \
            isinstance(fact.get("value"), str) and fact["value"].strip():
        return fact["value"]
    component_id = component.get("component_id")
    return component_id if isinstance(component_id, str) and component_id else "?"


def _skip(component: dict, reason: str) -> dict:
    return {"reference": _reference(component), "reason": reason}


def _unknown(reason: str, skipped: list[dict] | None = None) -> dict:
    rows = skipped or []
    return {"status": "unknown", "reason": reason, "frame_id": None, "unit": None,
            "bounds": None, "items": [], "skipped_count": len(rows), "skipped": rows}
