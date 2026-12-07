"""Small command line surface for G0 evidence and native declaration checking."""
from __future__ import annotations

import argparse
import hashlib
import json
import os
from pathlib import Path

from pcb_agent.adapters.lceda.cli import CliError, OfficialCli
from pcb_agent.adapters.lceda.connectivity import compare_native_connectivity


def _write_new_local(path: Path, value: dict) -> str:
    # Installed packages may be elsewhere; the invoking workspace owns evidence.
    local = (Path.cwd() / "local").resolve()
    target = path.resolve()
    if not target.is_relative_to(local) or path.is_symlink():
        raise ValueError("evidence_must_remain_under_local")
    for parent in (local, *target.parents):
        if parent.is_symlink() or (hasattr(parent, "is_junction") and parent.is_junction()):
            raise ValueError("linked_evidence_path")
        if parent == Path.cwd().resolve():
            break
    target.parent.mkdir(parents=True, exist_ok=True)
    encoded = (json.dumps(value, ensure_ascii=False, indent=2, sort_keys=True, allow_nan=False) + "\n").encode()
    with target.open("xb") as stream:
        stream.write(encoded)
        stream.flush()
        os.fsync(stream.fileno())
    return hashlib.sha256(encoded).hexdigest()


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
    docs = sub.add_parser("doc", help="Capture one exact installed API/format reference")
    docs.add_argument("kind", choices=("api", "format"))
    docs.add_argument("--class-name", required=True)
    docs.add_argument("--method-name")
    docs.add_argument("--executable", type=Path)
    docs.add_argument("--receipt", type=Path, required=True)
    compare = sub.add_parser("compare", help="Compare an offline SCH/PCB/live-pad declaration capture")
    compare.add_argument("--input", type=Path, required=True)
    compare.add_argument("--receipt", type=Path, required=True)
    args = parser.parse_args(argv)
    try:
        if args.command == "compare":
            if not 0 < args.input.stat().st_size <= 8 * 1024 * 1024:
                raise ValueError("comparison_input_size_invalid")
            payload = json.loads(args.input.read_bytes())
            names = ("schematic_netlist", "pcb_netlist", "physical_components", "physical_pads", "schematic_pins", "library_bindings")
            if (not isinstance(payload, dict) or any(key not in payload for key in names)
                    or any(not isinstance(payload[key], dict) for key in names[:2])
                    or any(not isinstance(payload[key], list) for key in names[2:])):
                raise ValueError("comparison_input_shape_invalid")
            result = compare_native_connectivity(*(payload[key] for key in names))
            digest = _write_new_local(args.receipt, result)
            print(json.dumps({"status": result["status"], "counts": result["counts"],
                              "receipt_sha256": digest, "design_writes": 0}, sort_keys=True))
            return 0 if result["status"] == "pass" else 1
        client = OfficialCli(args.executable)
        response = (client.doctor() if args.command == "doctor" else client.help() if args.command == "help" else
                    client.sessions() if args.command == "sessions" else
                    client.documentation(args.kind, args.class_name, args.method_name))
        digest = _write_new_local(args.receipt, response)
        summary = {"status": "observed", "cli_ok": True, "receipt_sha256": digest, "design_writes": 0}
        if args.command == "doctor":
            value = response["value"]
            if not isinstance(value, dict):
                raise CliError("invalid_doctor_business_value")
            summary.update({key: value.get(key) for key in ("connected", "versionMatch", "resultChannel", "bridgeVersion")})
        elif args.command == "sessions":
            value = response["value"]
            if not isinstance(value, list):
                raise CliError("invalid_session_business_value")
            summary["session_count"] = len(value)
            summary["sessions_left_unchanged"] = True
        print(json.dumps(summary, ensure_ascii=False, sort_keys=True))
        return 0
    except (CliError, OSError, ValueError) as exc:
        summary = {"status": "unknown", "reason_code": exc.code if isinstance(exc, CliError) else "evidence_io_failed", "design_writes": 0}
        if isinstance(exc, CliError):
            failure = {"status": "unknown", "operation": args.command, "reason_code": exc.code,
                       "exit_code": exc.exit_code, "envelope": exc.response, "design_writes": 0}
            if args.command == "doc":
                failure["query"] = {"kind": args.kind, "class_name": args.class_name, "method_name": args.method_name}
            try:
                summary["receipt_sha256"] = _write_new_local(args.receipt, failure)
            except (OSError, ValueError):
                summary["evidence_write_confirmed"] = False
        print(json.dumps(summary, sort_keys=True))
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
