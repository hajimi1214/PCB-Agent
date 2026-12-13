"""CSV export for source-declared KiCad PCB net memberships."""
from __future__ import annotations

import csv
import io
from typing import Any


_COUNT_FIELDS = ("pad_count", "track_segment_count", "track_arc_count", "via_count")


def kicad_net_inventory_csv(report: dict) -> str:
    """Export native net declarations and object membership claims, not connectivity."""
    preview = report.get("preview") if isinstance(report, dict) else None
    rows = preview.get("net_inventory") if isinstance(preview, dict) else None
    rows = rows if isinstance(rows, list) else []
    output = io.StringIO(newline="")
    writer = csv.writer(output, lineterminator="\r\n")
    writer.writerow(("schema_id", "net_code", "native_id", "declared_name", "status", "pad_count",
                     "track_segment_count", "track_arc_count", "via_count", "evidence_scope"))

    def safe(value: Any) -> str:
        text = value if isinstance(value, str) else "UNKNOWN"
        return "'" + text if text.lstrip("\t\r ").startswith(("=", "+", "-", "@")) else text

    for row in rows:
        if not isinstance(row, dict):
            continue
        code, name = row.get("net_code"), row.get("declared_name")
        counts = [row.get(field) for field in _COUNT_FIELDS]
        status = row.get("status")
        observed = (
            status == "observed" and isinstance(code, str) and code.isascii() and code.isdigit()
            and isinstance(name, str)
            and all(isinstance(count, int) and not isinstance(count, bool) and count >= 0 for count in counts)
        )
        count_cells = counts if observed else [
            count if isinstance(count, int) and not isinstance(count, bool) and count >= 0 else "UNKNOWN"
            for count in counts
        ]
        writer.writerow((
            "pcb-agent-kicad-net-inventory/2",
            safe(code) if isinstance(code, str) else "UNKNOWN",
            safe(row.get("native_id")) if isinstance(row.get("native_id"), str) else "UNKNOWN",
            safe(name) if isinstance(name, str) else "UNKNOWN",
            "observed" if observed else "unknown",
            *count_cells,
            "partial_preview",
        ))
    return output.getvalue()
