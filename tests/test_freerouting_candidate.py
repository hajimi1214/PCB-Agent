from __future__ import annotations

import asyncio
import base64
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from pcb_agent.adapters.freerouting_candidate import (
    FreeRoutingCandidateError, generate_candidate,
)
from pcb_agent.ipc.service import KernelTaskError, default_task_registry


SESSION = b"(session test (routes (network_out)))\n"


class _Process:
    def __init__(self, return_code: int = 0):
        self.returncode = return_code

    async def wait(self):
        return self.returncode

    def kill(self):
        self.returncode = -9


class FreeRoutingCandidateTests(unittest.IsolatedAsyncioTestCase):
    async def test_runs_local_cli_without_shell_and_returns_candidate_only_ses(self):
        with tempfile.TemporaryDirectory() as directory:
            executable = Path(directory) / "freerouting.exe"
            executable.write_bytes(b"fixture executable marker")
            command_rows = []

            async def fake_create(*command, **options):
                command_rows.append((command, options))
                output = Path(command[command.index("-do") + 1])
                output.write_bytes(SESSION)
                return _Process()

            value = {
                "dsn_base64": base64.b64encode(b"(pcb test)\n").decode("ascii"),
                "max_passes": 12,
            }
            with patch.dict(os.environ, {"PCB_AGENT_FREEROUTING_EXECUTABLE": str(executable)}), \
                    patch("pcb_agent.adapters.freerouting_candidate.asyncio.create_subprocess_exec", fake_create):
                result = await generate_candidate(value)

        self.assertEqual(len(command_rows), 1)
        command, options = command_rows[0]
        self.assertIn("--gui.enabled=false", command)
        self.assertIn("--usage_and_diagnostic_data.disable_analytics=true", command)
        self.assertIn("--router.autorouter.max_passes=12", command)
        self.assertEqual(options["stdin"], asyncio.subprocess.DEVNULL)
        self.assertNotIn("shell", options)
        self.assertEqual(result["schema"], "pcb-agent-freerouting-candidate/1")
        self.assertEqual(result["status"], "candidate_ready")
        self.assertEqual(base64.b64decode(result["ses_base64"]), SESSION)
        self.assertFalse(result["eda_written"])
        self.assertEqual(result["native_drc"], "not_performed")

    async def test_rejects_bad_dsn_before_starting_external_process(self):
        with patch("pcb_agent.adapters.freerouting_candidate.asyncio.create_subprocess_exec") as create:
            with self.assertRaises(FreeRoutingCandidateError) as raised:
                await generate_candidate({"dsn_base64": base64.b64encode(b"not dsn").decode("ascii"),
                                          "max_passes": 10})
        self.assertEqual(raised.exception.code, "freerouting_candidate_input_invalid")
        create.assert_not_called()

    async def test_rejects_malformed_engine_output(self):
        with tempfile.TemporaryDirectory() as directory:
            executable = Path(directory) / "freerouting.exe"
            executable.write_bytes(b"fixture executable marker")

            async def fake_create(*command, **_options):
                Path(command[command.index("-do") + 1]).write_bytes(b"(session incomplete")
                return _Process()

            with patch.dict(os.environ, {"PCB_AGENT_FREEROUTING_EXECUTABLE": str(executable)}), \
                    patch("pcb_agent.adapters.freerouting_candidate.asyncio.create_subprocess_exec", fake_create):
                with self.assertRaises(FreeRoutingCandidateError) as raised:
                    await generate_candidate({"dsn_base64": base64.b64encode(b"(pcb test)").decode("ascii"),
                                              "max_passes": 10})
        self.assertEqual(raised.exception.code, "freerouting_candidate_output_invalid")

    async def test_reports_missing_local_cli_without_fallback_to_shell(self):
        with patch.dict(os.environ, {"PCB_AGENT_FREEROUTING_EXECUTABLE": str(Path(tempfile.gettempdir()) / "missing-fr.exe")}):
            with self.assertRaises(FreeRoutingCandidateError) as raised:
                await generate_candidate({"dsn_base64": base64.b64encode(b"(pcb test)").decode("ascii"),
                                          "max_passes": 10})
        self.assertEqual(raised.exception.code, "freerouting_candidate_executable_unavailable")

    async def test_registered_ipc_task_routes_only_to_local_candidate_handler(self):
        registry = default_task_registry()
        self.assertTrue(registry.supports("routing.freerouting.candidate"))
        self.assertTrue(registry.cancellation_safe("routing.freerouting.candidate"))
        with patch.dict(
                os.environ,
                {"PCB_AGENT_FREEROUTING_EXECUTABLE": str(Path(tempfile.gettempdir()) / "missing-fr.exe")},
        ):
            with self.assertRaises(KernelTaskError) as raised:
                await registry.run(
                    "routing.freerouting.candidate",
                    {"dsn_base64": base64.b64encode(b"(pcb test)").decode("ascii"),
                     "max_passes": 10},
                    {"board": {}, "documents": [{"kind": "pcb"}]},
                )
        self.assertEqual(raised.exception.code, "freerouting_candidate_executable_unavailable")


if __name__ == "__main__":
    unittest.main()
