"""Read one unambiguous user project through fixed CLI actions for the launcher.

Opening its linked PCB and schematic documents can change the EDA focus. This
is a CLI observation path, not evidence that the native plugin IFrame belongs
to that session; it never modifies design data.
"""
from __future__ import annotations

from datetime import datetime, timezone
from pathlib import Path

from pcb_agent.adapters.lceda.cli import CliError, OfficialCli
from pcb_agent.adapters.lceda.g0_runner import G0RunnerError, capture_g0
from pcb_agent.adapters.lceda.runtime import FixedRuntime
from pcb_agent.adapters.lceda.g0_capture import CaptureError


def capture_unique_user_project(executable: str | Path | None = None) -> dict:
    """Capture the only user session, then analyze its declaration input.

    An absent or ambiguous user session does not open, switch, or close any
    session. Capture inputs, analysis, and action evidence remain under local/.
    """
    try:
        from pcb_agent.__main__ import _derive_single_capture_target, _sanitize_capture_summary
        from pcb_agent.ipc.launcher import analyze_offline_file, save_offline_report

        client = OfficialCli(executable)
        sessions = client.read_only_sessions_value()
        candidates = [row for row in sessions if row.get("origin") == "user"]
        if not candidates:
            return {"status": "unavailable", "reason": "no_active_user_session",
                    "eda_access": True, "design_writes": 0}
        if len(candidates) != 1:
            return {"status": "ambiguous", "reason": "multiple_active_user_sessions",
                    "eda_access": True, "design_writes": 0}
        session = client._session_id_argument(candidates[0].get("sessionId"))
        if session is None:
            raise CaptureError("live_capture_session_identity_invalid")

        evidence = Path("local/launcher-capture") / datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S.%fZ")
        runtime = FixedRuntime(executable or client.executable, evidence)
        observed = runtime.invoke("inspect_project", session, {}, allow_read_only_failure=True)
        target = _derive_single_capture_target(observed)
        result = capture_g0(runtime, session, target, "live-capture", strict_counts=False)
        capture_summary = _sanitize_capture_summary(result)

        input_path = runtime.directory / "live-capture-comparison-input.json"
        report = analyze_offline_file(input_path)
        report["capture_summary"] = capture_summary
        analysis_path = runtime.directory / "pcb-agent-offline-analysis.json"
        save_offline_report(analysis_path, report, input_path=input_path)
        return {
            "status": "captured",
            "analysis_path": str(analysis_path),
            "analysis": report,
            "capture_summary": capture_summary,
            "eda_access": True,
            "design_writes": 0,
        }
    except CliError as error:
        reason = error.code
    except CaptureError as error:
        reason = error.code
    except G0RunnerError as error:
        reason = error.code
    except OSError:
        reason = "capture_io_failed"
    except (TypeError, ValueError, KeyError, RecursionError):
        reason = "capture_processing_failed"
    return {"status": "unknown", "reason": reason, "eda_access": True, "design_writes": 0}
