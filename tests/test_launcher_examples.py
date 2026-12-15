from pathlib import Path
import tempfile
import unittest
from types import SimpleNamespace
from unittest.mock import Mock, patch

from pcb_agent.ipc import launcher


class Value:
    def set(self, value):
        self.value = value


class Button:
    def __init__(self):
        self.states = []

    def configure(self, **values):
        self.states.append(values)


class LauncherExampleTests(unittest.TestCase):
    def test_builtin_example_selects_packaged_file_and_runs_analysis(self):
        with tempfile.TemporaryDirectory() as directory:
            app = Path(directory)
            executable = app / "PCB-Agent.exe"
            executable.touch()
            example = app / "examples" / "geometry-touching.json"
            example.parent.mkdir()
            example.write_text('{"operation":"relation"}', encoding="utf-8")
            instance = SimpleNamespace(
                analysis_path=None,
                analysis_report={"old": True},
                analysis_file=Value(),
                analysis_run_button=Button(),
                analysis_export_button=Button(),
                analysis_status=Value(),
                ir_distance_source_report={"old": True},
                _display_kicad_pad_list=Mock(spec=launcher.KernelLauncher._display_kicad_pad_list),
                _display_kicad_net_list=Mock(spec=launcher.KernelLauncher._display_kicad_net_list),
                run_analysis=Mock(),
            )

            with patch.object(launcher.sys, "executable", str(executable)):
                launcher.KernelLauncher.run_builtin_example(instance, "geometry-touching.json")
                self.assertTrue(instance.analysis_path.samefile(example))
                self.assertTrue(Path(instance.analysis_file.value).samefile(example))

        self.assertIsNone(instance.analysis_report)
        self.assertIsNone(instance.ir_distance_source_report)
        instance._display_kicad_pad_list.assert_called_once_with(None, reset_search=True)
        instance._display_kicad_net_list.assert_called_once_with(None)
        self.assertEqual(instance.analysis_run_button.states, [{"state": "normal"}])
        self.assertEqual(instance.analysis_export_button.states, [{"state": "disabled"}])
        instance.run_analysis.assert_called_once_with()


if __name__ == "__main__":
    unittest.main()
