"""Build the Windows portable launcher bundle.

The build uses the reviewed Python runtime supplied by the caller.  PyInstaller
is a build dependency only; the generated bundle contains the launcher, the
deterministic PCB-Agent core, the native extension package, public examples,
and the applicable third-party notices.
"""
from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import sys
import zipfile


ROOT = Path(__file__).resolve().parents[1]
VERSION = json.loads((ROOT / "extension/extension.json").read_text(encoding="utf-8"))["version"]
EXAMPLES = (
    "valid-duplicate-pads.json",
    "wrong-pad-net.json",
    "missing-explicit-nc.json",
    "geometry-touching.json",
    "geometry-area.json",
    "geometry-point-distance.json",
    "pcb-ir-valid.json",
    "pcb-ir-measurement.json",
    "bom-cost-basic.json",
    "bom-cost-input.csv",
    "manufacturing-cost.synthetic.json",
    "placement-plan.synthetic.json",
    "placement-candidates.synthetic.json",
    "routing-plan.synthetic.json",
    "routing-ir-plan.synthetic.json",
    "autodesign.synthetic.json",
    "autodesign.multiterminal.synthetic.json",
    "autodesign-ir.synthetic.json",
    "autodesign-ir.multiterminal.synthetic.json",
    "kicad-pad-preview.kicad_pcb",
)


def _inside(path: Path, parent: Path) -> bool:
    return path.resolve().is_relative_to(parent.resolve())


def _copy_file(source: Path, target: Path) -> None:
    target.parent.mkdir(parents=True, exist_ok=True)
    shutil.copy2(source, target)


def _validate_eext(eext: Path) -> None:
    manifest = json.loads((ROOT / "extension/extension.json").read_text(encoding="utf-8"))
    with zipfile.ZipFile(eext) as archive:
        if json.loads(archive.read("extension.json")) != manifest:
            raise ValueError("extension_package_manifest_stale")
        for member in archive.namelist():
            if member.startswith("iframe/") and not member.endswith("/"):
                expected = ROOT / "extension" / member
                if not expected.is_file() or archive.read(member) != expected.read_bytes():
                    raise ValueError(f"extension_package_resource_stale:{member}")


def _run_pyinstaller(python: Path, work_root: Path, *, cli: bool = False) -> Path:
    dist = work_root / "dist"
    build = work_root / "build"
    spec = work_root / "spec"
    for path in (dist, build, spec):
        if path.exists():
            if not _inside(path, ROOT / "local"):
                raise ValueError("build_path_outside_local")
            shutil.rmtree(path)
    dist.mkdir(parents=True)
    build.mkdir(parents=True)
    spec.mkdir(parents=True)
    # Package import entry point instead of the module file itself.  Running a
    # package module as a PyInstaller script loses ``pcb_agent.ipc``'s parent
    # package and breaks its relative service import at startup.
    name = "PCB-Agent-CLI" if cli else "PCB-Agent"
    entry = work_root / "entry.py"
    entry.write_text(
        ("from pcb_agent.__main__ import main\n" if cli else
         "from pcb_agent.ipc.launcher import main\n") + "\nraise SystemExit(main())\n",
        encoding="utf-8",
    )
    command = [
        str(python), "-m", "PyInstaller", "--noconfirm", "--clean", "--onedir",
        "--console" if cli else "--windowed", "--name", name, "--paths", str(ROOT / "src"),
        "--distpath", str(dist), "--workpath", str(build), "--specpath", str(spec),
    ]
    # These resources are resolved relative to their modules at runtime.  The
    # adapter packages are namespace packages, so PyInstaller's --collect-data
    # may skip them; add the required files at their expected package paths.
    # PyInstaller uses ';' between source and destination on Windows.
    data_resources = (
        (ROOT / "src/pcb_agent/core/schemas", "pcb_agent/core/schemas"),
        (ROOT / "src/pcb_agent/ipc/protocol.schema.json", "pcb_agent/ipc"),
        (ROOT / "src/pcb_agent/adapters/lceda/actions", "pcb_agent/adapters/lceda/actions"),
    )
    for source, destination in data_resources:
        command.extend(("--add-data", f"{source};{destination}"))
    command.append(str(entry))
    subprocess.run(command, cwd=ROOT, check=True)
    app = dist / name
    if not (app / f"{name}.exe").is_file():
        raise FileNotFoundError("pyinstaller_output_missing")
    return app


def _write_notices(target: Path, python: Path) -> None:
    notices = target / "third-party"
    notices.mkdir(parents=True, exist_ok=True)
    pyinstaller = subprocess.check_output(
        [str(python), "-c", "from importlib.metadata import distribution; p=distribution('PyInstaller'); print(p.locate_file(f'{p.metadata[\"Name\"].lower()}-{p.version}.dist-info/licenses/COPYING.txt'))"],
        text=True,
        cwd=ROOT,
    ).strip()
    _copy_file(Path(pyinstaller), notices / "PyInstaller-COPYING.txt")
    runtime_root = Path(subprocess.check_output(
        [str(python), "-c", "import sys; print(sys.base_prefix)"], text=True, cwd=ROOT,
    ).strip())
    _copy_file(runtime_root / "LICENSE.txt", notices / "Python-LICENSE.txt")
    _copy_file(runtime_root / "tcl/tk8.6/license.terms", notices / "Tcl-Tk-license.terms")
    websockets_license = subprocess.check_output(
        [str(python), "-c", "from importlib.metadata import distribution; p=distribution('websockets'); print(p.locate_file(next(str(x) for x in p.files if str(x).lower().endswith('/license'))))"],
        text=True,
        cwd=ROOT,
    ).strip()
    _copy_file(Path(websockets_license), notices / "websockets-LICENSE")


def build(python: Path, output_dir: Path, eext: Path) -> Path:
    python = python.resolve(strict=True)
    output_dir = output_dir.resolve()
    local_root = (ROOT / "local").resolve()
    if not _inside(output_dir, local_root):
        raise ValueError("output_must_be_under_local")
    eext = eext.resolve(strict=True)
    _validate_eext(eext)
    work_root = local_root / "windows-build"
    app = _run_pyinstaller(python, work_root / "pyinstaller-gui")
    cli_app = _run_pyinstaller(python, work_root / "pyinstaller-cli", cli=True)

    target = output_dir / f"pcb-agent-portable-{VERSION}-windows"
    if target.exists():
        if not _inside(target, local_root):
            raise ValueError("portable_target_outside_local")
        shutil.rmtree(target)
    shutil.copytree(app, target)
    shutil.copytree(cli_app, target / "PCB-Agent-CLI")
    _copy_file(ROOT / "docs/preview-quickstart.md", target / "README.md")
    _copy_file(ROOT / "Start-PCB-Agent.cmd", target / "Start-PCB-Agent.cmd")
    _copy_file(eext, target / eext.name)
    for name in EXAMPLES:
        _copy_file(ROOT / "examples" / name, target / "examples" / name)
    _write_notices(target, python)

    executable = target / "PCB-Agent.exe"
    report = target / "self-check.json"
    if report.exists():
        report.unlink()
    subprocess.run([str(executable), "--self-check", "--self-check-output", str(report)], cwd=target, check=True)
    result = json.loads(report.read_text(encoding="utf-8"))
    if result.get("status") != "ok" or result.get("design_writes") != 0 or result.get("eda_access") is not False:
        raise ValueError("portable_self_check_failed")
    report.unlink()

    zip_path = output_dir / f"pcb-agent-portable-{VERSION}-windows.zip"
    if zip_path.exists():
        zip_path.unlink()
    with zipfile.ZipFile(zip_path, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        for path in sorted(target.rglob("*")):
            if path.is_file():
                archive.write(path, f"{target.name}/{path.relative_to(target).as_posix()}")
    digest = hashlib.sha256(zip_path.read_bytes()).hexdigest()
    print(json.dumps({
        "directory": str(target), "zip": str(zip_path), "bytes": zip_path.stat().st_size,
        "sha256": digest, "self_check": result, "executable": str(executable),
    }, ensure_ascii=False))
    return zip_path


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--python", type=Path, required=True, help="Python executable with PyInstaller installed")
    parser.add_argument("--eext", type=Path,
                        default=ROOT / "local/ci/official-eext/pcb-agent_v0.1.0.eext")
    parser.add_argument("--output-dir", type=Path, default=ROOT / "local/releases")
    args = parser.parse_args(argv)
    build(args.python, args.output_dir, args.eext)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
