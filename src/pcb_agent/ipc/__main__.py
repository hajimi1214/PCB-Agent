"""User-launched local kernel service entry point.

The launcher prints the one-time pairing token only to its interactive
standard output. It is never included in application logs, URLs, files, or
process arguments; a product UI may later replace this console display.
"""
from __future__ import annotations

import argparse
import asyncio
import json
import sys

from .service import KernelServer


def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="pcb-agent-kernel")
    parser.add_argument("--port", type=int, default=49_621)
    parser.add_argument(
        "--origin",
        action="append",
        required=True,
        help="Exact trusted extension origin. Must be confirmed for the installed EDA build.",
    )
    return parser


async def _run(port: int, origins: list[str]) -> None:
    service = KernelServer(allowed_origins=origins, port=port)
    await service.start()
    # This is the launcher UI channel: deliberately not sent through logging.
    print(json.dumps({
        "event": "kernel_ready",
        "url": f"ws://127.0.0.1:{service.bound_port}/",
        "protocol": "pcb-agent-ipc/1",
        "pairing_token": service.pairing_token,
    }, ensure_ascii=False), flush=True)
    try:
        await asyncio.Future()
    finally:
        await service.close()


def main() -> None:
    args = _parser().parse_args()
    # Pairing material is shown only in a user-visible terminal. This prevents
    # accidental leakage when launched by a service manager or with redirected
    # stdout/stderr, where output is commonly captured into logs.
    if not sys.stdin.isatty() or not sys.stdout.isatty():
        raise SystemExit("interactive_terminal_required")
    try:
        asyncio.run(_run(args.port, args.origin))
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
