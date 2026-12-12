"""Coverage-aware summary of the retained PCB-IR inventory."""
from __future__ import annotations

from typing import Any

from .pcb_ir_v1 import Coverage, CoverageStatus


def pcb_ir_inventory(model: Any) -> dict[str, dict[str, int | str | None]]:
    """Summarize retained records without treating missing coverage as zero."""
    project = model.project
    boards = project.boards
    project_board_coverage = project.coverage.get("boards")

    def summarize(observed: int, coverage_rows: list[Coverage | None],
                  expected_rows: list[Coverage | None]) -> dict[str, int | str | None]:
        if not coverage_rows or any(row is None for row in coverage_rows):
            status = "unknown"
        else:
            statuses = [row.status for row in coverage_rows]
            if all(item == CoverageStatus.COMPLETE for item in statuses):
                status = "complete"
            elif all(item == CoverageStatus.NOT_APPLICABLE for item in statuses):
                status = "not_applicable"
            elif any(item == CoverageStatus.UNKNOWN for item in statuses):
                status = "unknown"
            elif any(item == CoverageStatus.UNSUPPORTED for item in statuses):
                status = "unsupported"
            else:
                status = "partial"
        expected = (
            sum(row.expected for row in expected_rows if row is not None)
            if expected_rows and all(row is not None and row.expected is not None for row in expected_rows)
            else 0 if observed == 0 and status in ("complete", "not_applicable")
            else None
        )
        return {"observed": observed, "expected": expected, "status": status}

    board_coverages = [board.coverage for board in boards]
    schematic_rows = project.schematics
    schematic_pages = [page for document in schematic_rows for page in document.pages]
    schematic_page_coverage = [page.coverage.get("components") for page in schematic_pages]
    schematic_components = [component for page in schematic_pages for component in page.components]
    pin_coverage = [component.coverage.get("pins") for component in schematic_components]

    return {
        "boards": summarize(
            len(boards), [project_board_coverage], [project_board_coverage],
        ),
        "components": summarize(
            sum(len(board.components) for board in boards),
            [project_board_coverage, *(row.get("components") for row in board_coverages)],
            [row.get("components") for row in board_coverages],
        ),
        "logical_pins": summarize(
            sum(len(component.pins) for component in schematic_components),
            [project.coverage.get("schematics"), *(document.coverage.get("pages") for document in schematic_rows),
             *schematic_page_coverage, *pin_coverage],
            pin_coverage,
        ),
        "physical_pads": summarize(
            sum(sum(len(component.pads) for component in board.components) +
                len(board.unassigned_pads or ()) for board in boards),
            [project_board_coverage, *(row.get("pads") for row in board_coverages)],
            [row.get("pads") for row in board_coverages],
        ),
        "nets": summarize(
            sum(len(board.nets) for board in boards),
            [project_board_coverage, *(row.get("nets") for row in board_coverages)],
            [row.get("nets") for row in board_coverages],
        ),
        "explicit_nc": summarize(
            sum(len(board.no_connects) for board in boards),
            [project_board_coverage, *(row.get("no_connects") for row in board_coverages)],
            [row.get("no_connects") for row in board_coverages],
        ),
    }
