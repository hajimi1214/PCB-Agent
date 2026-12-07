"""Run a read-only live G0 capture through the fixed JLCEDA actions.

Example target documents contain private identities and must remain below
``local/``. The command prints only aggregate counts and content hashes.
"""
from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import re
import sys


def _workspace() -> Path:
    return Path(__file__).resolve().parents[1]


def _local_file(workspace: Path, value: str) -> Path:
    path = Path(value)
    if not path.is_absolute():
        path = workspace / path
    _reject_linked(path)
    path = path.resolve(strict=True)
    if not path.is_relative_to(workspace / "local"):
        raise InputError("target_must_be_under_local")
    if path.suffix.casefold() != ".json":
        raise InputError("target_file_must_be_json")
    return path


def _output_directory(workspace: Path, value: str) -> Path:
    path = Path(value)
    if not path.is_absolute():
        path = workspace / path
    lexical = Path(path.absolute())
    _reject_linked(lexical)
    if lexical.exists() or lexical.is_symlink():
        raise InputError("output_directory_must_be_new")
    parent = lexical.parent.resolve(strict=True)
    if not parent.is_relative_to(workspace / "local"):
        raise InputError("output_directory_must_be_under_local")
    return lexical


class InputError(ValueError):
    def __init__(self, code: str):
        self.code = code
        super().__init__(code)


def _reject_linked(path: Path) -> None:
    for node in (path, *path.parents):
        if node.is_symlink() or getattr(node, "is_junction", lambda: False)():
            raise InputError("linked_g0_input_or_output")
        try:
            if getattr(node.lstat(), "st_file_attributes", 0) & 0x400:
                raise InputError("linked_g0_input_or_output")
        except FileNotFoundError:
            pass


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--executable", required=True, type=Path,
                        help="Exact installed JLCEDA Pro CLI executable")
    parser.add_argument("--session", required=True,
                        help="Explicit live EDA session id; this command only performs read actions")
    parser.add_argument("--target", required=True,
                        help="Private JSON identity file beneath ignored local/")
    parser.add_argument("--output", required=True,
                        help="New, empty evidence directory beneath ignored local/")
    parser.add_argument("--prefix", default="capture",
                        help="Evidence filename prefix; no identities are printed")
    parser.add_argument("--timeout", type=float, default=55,
                        help="Per-action CLI timeout in seconds (default: 55)")
    parser.add_argument("--device-file-index", action="store_true",
                        help="Explicit capture/2 Device file index evidence route; preserves getter failures")
    args = parser.parse_args(argv)

    workspace = _workspace()
    previous_directory = Path.cwd()
    try:
        if not re.fullmatch(r"[A-Za-z0-9_-]{8,128}", args.session):
            raise InputError("invalid_session_identity")
        target_path = _local_file(workspace, args.target)
        output = _output_directory(workspace, args.output)
        if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,64}", args.prefix):
            raise InputError("invalid_evidence_prefix")
        sys.path.insert(0, str(workspace / "src"))
        from pcb_agent.adapters.lceda.g0_capture import read_json_artifact
        from pcb_agent.adapters.lceda.g0_runner import capture_g0
        from pcb_agent.adapters.lceda.runtime import FixedRuntime

        target = read_json_artifact(target_path).value
        executable = args.executable.absolute()
        os.chdir(workspace)
        runtime = FixedRuntime(executable, output, timeout=args.timeout)
        runtime.persist("target-identity.json", target)
        receipt = capture_g0(runtime, args.session, target, args.prefix, device_file_index=args.device_file_index)
        print(json.dumps(receipt, ensure_ascii=False, sort_keys=True))
        return 0 if receipt["status"] == "pass" else 1
    except Exception as exc:
        code = getattr(exc, "code", None)
        if not isinstance(code, str):
            code = "g0_runner_failed"
        print(json.dumps({"status": "unknown", "reason_code": code, "design_writes": 0}, sort_keys=True))
        return 2
    finally:
        os.chdir(previous_directory)


if __name__ == "__main__":
    raise SystemExit(main())
