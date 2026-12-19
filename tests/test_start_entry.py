from __future__ import annotations

import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest
import venv


@unittest.skipUnless(os.name == "nt", "Windows batch entry point")
class StartEntryTests(unittest.TestCase):
    def test_source_cli_routes_arguments_and_preserves_exit_status(self):
        with tempfile.TemporaryDirectory(prefix="pcb entry ") as directory:
            root = Path(directory)
            entry = root / "Start-PCB-Agent.cmd"
            shutil.copy2(Path(__file__).resolve().parents[1] / entry.name, entry)
            entry_bytes = entry.read_bytes()
            self.assertIn(b"\r\n", entry_bytes)
            self.assertNotIn(b"\n", entry_bytes.replace(b"\r\n", b""))
            env = dict(os.environ)

            def run(*args):
                return subprocess.run(
                    ["cmd.exe", "/d", "/c", "call", str(entry), *args], cwd=root, env=env,
                    capture_output=True, text=True, timeout=15,
                )

            missing = run("analyze", "--input", "board input.json")
            self.assertEqual(missing.returncode, 2, missing.stdout + missing.stderr)
            self.assertIn("py -3 -m venv .venv", missing.stdout)
            missing_cost = run("manufacturing-cost", "--input", "quotes.json",
                               "--receipt", "local/cost.json")
            self.assertEqual(missing_cost.returncode, 2, missing_cost.stdout + missing_cost.stderr)
            self.assertIn("py -3 -m venv .venv", missing_cost.stdout)
            missing_retry = run("routing-ir-retry", "--input", "retry.json",
                                "--receipt", "local/retry.json")
            self.assertEqual(missing_retry.returncode, 2, missing_retry.stdout + missing_retry.stderr)
            self.assertIn("py -3 -m venv .venv", missing_retry.stdout)
            unknown = run("not-a-command")
            self.assertEqual(unknown.returncode, 2)
            self.assertIn("Unsupported command", unknown.stdout)

            venv.EnvBuilder(with_pip=False).create(root / ".venv")
            package = root / "fixture" / "pcb_agent"
            package.mkdir(parents=True)
            (package / "__init__.py").write_text("", encoding="utf-8")
            (package / "__main__.py").write_text(
                "import json, sys\nprint(json.dumps(sys.argv[1:]))\nsys.exit(7)\n",
                encoding="utf-8",
            )
            env["PYTHONPATH"] = str(package.parent)
            args = ["routing-ir-retry", "--input", "retry.json", "--receipt", "local/result file.json"]
            routed = run(*args)
            self.assertEqual(routed.returncode, 7, routed.stdout + routed.stderr)
            self.assertEqual(json.loads(routed.stdout), args)


if __name__ == "__main__":
    unittest.main()
