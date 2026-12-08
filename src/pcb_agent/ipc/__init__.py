"""Versioned, loopback-only IPC for the PCB-Agent calculation kernel.

The package implements only the small RFC 6455 subset needed by the
JLCEDA extension transport. It deliberately exposes no generic RPC, shell,
file-system, or EDA execution operation.
"""

from .protocol import (
    PROTOCOL_VERSION,
    ProtocolError,
    canonical_sha256,
    derive_session_key,
    message_auth_mac,
    target_digest,
    verify_message_auth_mac,
)
from .service import KernelServer, KernelTaskError, TaskRegistry, default_task_registry

__all__ = [
    "KernelServer",
    "KernelTaskError",
    "PROTOCOL_VERSION",
    "ProtocolError",
    "TaskRegistry",
    "canonical_sha256",
    "default_task_registry",
    "derive_session_key",
    "message_auth_mac",
    "target_digest",
    "verify_message_auth_mac",
]
