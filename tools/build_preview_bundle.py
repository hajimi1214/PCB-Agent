"""Bundle the native extension and local kernel for a Windows preview handoff."""
from __future__ import annotations

import argparse
import json
from pathlib import Path
import subprocess
import zipfile


ROOT = Path(__file__).resolve().parents[1]


def build_bundle(eext: Path, output_dir: Path) -> Path:
    manifest = json.loads((ROOT / "extension/extension.json").read_text(encoding="utf-8"))
    version = manifest["version"]
    # A handoff must contain the current UI, rather than a stale package left by an earlier build.
    with zipfile.ZipFile(eext) as archive:
        if json.loads(archive.read("extension.json")) != manifest:
            raise ValueError("Extension manifest differs from the current source; rebuild the .eext first.")
        for member in archive.namelist():
            if member.startswith("iframe/") and not member.endswith("/"):
                if archive.read(member) != (ROOT / "extension" / member).read_bytes():
                    raise ValueError(f"Extension resource is stale: {member}; rebuild the .eext first.")

    sources = subprocess.check_output(
        ["git", "ls-files", "-z", "--", "src/pcb_agent"], cwd=ROOT,
    ).decode("utf-8").split("\0")
    files = {path: ROOT / path for path in sources if path}
    files.update({
        "pyproject.toml": ROOT / "pyproject.toml",
        "README.md": ROOT / "docs/preview-quickstart.md",
        "Start-PCB-Agent.cmd": ROOT / "Start-PCB-Agent.cmd",
        "tools/start-kernel.ps1": ROOT / "tools/start-kernel.ps1",
        f"pcb-agent_v{version}.eext": eext,
    })
    for name in ("valid-duplicate-pads", "wrong-pad-net", "missing-explicit-nc", "geometry-touching", "geometry-area", "geometry-point-distance", "pcb-ir-valid", "pcb-ir-measurement", "bom-cost-basic", "autodesign-ir.multiterminal.synthetic"):
        relative = f"examples/{name}.json"
        files[relative] = ROOT / relative
    for name in ("bom-cost-input.csv", "kicad-pad-preview.kicad_pcb"):
        relative = f"examples/{name}"
        files[relative] = ROOT / relative

    output_dir.mkdir(parents=True, exist_ok=True)
    target = output_dir / f"pcb-agent-preview-{version}-windows.zip"
    prefix = f"pcb-agent-preview-{version}"
    with zipfile.ZipFile(target, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        for name, path in sorted(files.items()):
            archive.write(path, f"{prefix}/{name}")
    return target


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--eext", type=Path,
                        default=ROOT / "local/ci/official-eext/pcb-agent_v0.1.0.eext")
    parser.add_argument("--output-dir", type=Path, default=ROOT / "local/releases")
    args = parser.parse_args()
    target = build_bundle(args.eext.resolve(), args.output_dir.resolve())
    print(json.dumps({"bundle": str(target), "bytes": target.stat().st_size}, ensure_ascii=False))


if __name__ == "__main__":
    main()
