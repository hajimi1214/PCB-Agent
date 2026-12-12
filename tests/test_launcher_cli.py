from __future__ import annotations

import sys
import unittest
from unittest.mock import patch

from pcb_agent.ipc.launcher import main


class PortableLauncherCliTests(unittest.TestCase):
    def test_offline_commands_delegate_without_gui(self):
        commands = (
            ["analyze", "--input", "input.json", "--receipt", "local/result.json"],
            ["geometry-csv", "--input", "board.kicad_pcb", "--output", "local/geometry.csv",
             "--receipt", "local/geometry.json"],
        )
        with patch("pcb_agent.__main__.main", return_value=7) as cli_main, \
                patch("pcb_agent.ipc.launcher.KernelLauncher") as gui:
            for arguments in commands:
                with self.subTest(command=arguments[0]):
                    cli_main.reset_mock()
                    self.assertEqual(main(arguments), 7)
                    cli_main.assert_called_once_with(arguments)

        gui.assert_not_called()

    def test_fixed_read_only_eda_commands_delegate_without_gui(self):
        commands = (
            ["capture-project", "--session", "session-1", "--receipt", "local/capture.json",
             "--ir-output", "local/project-ir.json"],
            ["observe", "inspect_project", "--session", "session-1", "--receipt", "local/observe.json"],
        )
        with patch("pcb_agent.__main__.main") as cli_main, \
                patch("pcb_agent.ipc.launcher.KernelLauncher") as gui:
            for arguments in commands:
                with self.subTest(command=arguments[0]):
                    cli_main.reset_mock()
                    self.assertEqual(main(arguments), cli_main.return_value)
                    cli_main.assert_called_once_with(arguments)

        gui.assert_not_called()

    def test_self_check_remains_headless_without_importing_tk(self):
        with patch.dict(sys.modules, {"tkinter": None}), \
                patch("pcb_agent.ipc.launcher.KernelLauncher") as gui:
            result = main(["--self-check"])

        self.assertEqual(result, 0)
        gui.assert_not_called()


if __name__ == "__main__":
    unittest.main()
