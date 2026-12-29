"""Build and verify the PCB-Agent extension with the pinned official SDK."""
from __future__ import annotations

import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import zipfile


ROOT = Path(__file__).resolve().parents[1]
SDK_VERSION = "1.6.31"
SDK_COMMIT = "53b8e442452a064418e84ed0abf91f789e3160e2"
SDK_FRAMEWORK = {
    "build/dev.ts": "a9f6ff3da70ee17af9703a04c4986a43bf93a31c45a41faaa09dce8836bc345b",
    "build/packaged.ts": "c28f6dd4c7b777cd8e1bc83edcb640b3903a980cb8476b1961ffd724cf7d27ce",
    "build/update.ts": "e30e128e0b9aca1e80db9b86a28957557e18108bceb2826024460be77144dbec",
    "build/utils.ts": "2b6a3b52b0b2b0381fac0b9b68ce00ff05643753c76c4a157304b3009e76beb7",
    "config/esbuild.common.ts": "7852b30c09482327a4dbc594a13853c15c26f7fe97cd4ed781d503c605d27075",
    "config/esbuild.prod.ts": "89f6dab4af6cd2c22efe8c9afb6d41bd0624cc48cfef29e893b52f724043c801",
}
PACKAGE_FILES = (
    "extension.json",
    "iframe/index.html",
    "iframe/panel.css",
    "iframe/panel.js",
    "iframe/capture.js",
    "iframe/preview.js",
    "iframe/autodesign-preview.js",
    "iframe/autodesign-review.js",
    "iframe/board-outline-preview.js",
    "iframe/board-outline-area.js",
    "iframe/ipc.js",
    "iframe/pcb-ir.js",
    "iframe/tasks.js",
    "iframe/design-apply.js",
    "iframe/native-writeback-guard.js",
    "iframe/isolated-copy.js",
    "iframe/design-input-preflight.js",
    "iframe/host-preflight.js",
    "iframe/schematic-layout.js",
    "iframe/netlist-gate.js",
    "iframe/native-netlist-compare.js",
    "iframe/production-gate.js",
    "iframe/independent-reopen.js",
    "iframe/drc.js",
    "iframe/ratlines.js",
    "iframe/native-routing.js",
    "iframe/ratline-endpoint-selection.js",
    "iframe/geometry-preview.js",
    "iframe/inventory-filter.js",
    "iframe/net-name-compare.js",
    "iframe/net-name-compare-csv.js",
    "iframe/component-inventory-csv.js",
    "iframe/component-snapshot-diff.js",
    "iframe/component-snapshot-diff-csv.js",
    "iframe/bom-export.js",
    "iframe/bom-capture-coverage.js",
    "iframe/bom-footprint-compare.js",
    "iframe/bom-cost-csv.js",
    "iframe/bom-cost-input-csv.js",
    "iframe/stackup-layer-crosswalk.js",
    "iframe/stackup-layer-crosswalk-csv.js",
    "iframe/board-inventory-csv.js",
    "iframe/task-inventory-csv.js",
    "iframe/footprint-pad-csv.js",
    "iframe/footprint-pad-match.js",
    "iframe/footprint-pad-match-csv.js",
    "iframe/footprint-preview.js",
    "iframe/schematic-pin-net-csv.js",
    "iframe/schematic-nc-csv.js",
    "iframe/component-rollup.js",
    "iframe/component-rollup-csv.js",
    "iframe/pin-pad-candidates.js",
    "iframe/pin-pad-candidate-csv.js",
    "dist/index.js",
)
EXTENSION_SOURCE_FILES = PACKAGE_FILES[:-1] + ("src/index.ts",)


def sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def normalize_archive(source: Path, target: Path) -> str:
    """Pin ZIP metadata and ordering so the official builder output is reproducible."""
    with zipfile.ZipFile(source) as archive:
        source_names = archive.namelist()
        names = [name for name in source_names if not name.endswith("/")]
        if len(names) != len(set(names)):
            raise RuntimeError("Official SDK package contains duplicate file members.")
        if set(names) != set(PACKAGE_FILES):
            raise RuntimeError(f"Official SDK package members differ: {sorted(names)}")
        directories = [name for name in source_names if name.endswith("/")]
        if set(directories) != {"dist/", "iframe/"}:
            raise RuntimeError(f"Official SDK package directory members differ: {sorted(directories)}")
        contents = {name: archive.read(name) for name in names}

    with zipfile.ZipFile(target, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as archive:
        ordered_names = ["extension.json", "dist/", "dist/index.js", "iframe/"] + sorted(
            name for name in contents if name.startswith("iframe/"))
        for name in ordered_names:
            info = zipfile.ZipInfo(name, date_time=(1980, 1, 1, 0, 0, 0))
            info.compress_type = zipfile.ZIP_DEFLATED
            info.create_system = 3
            info.external_attr = (0o40775 if name.endswith("/") else 0o100644) << 16
            if name.endswith("/"):
                archive.writestr(info, b"", compress_type=zipfile.ZIP_DEFLATED, compresslevel=9)
                continue
            archive.writestr(info, contents[name], compress_type=zipfile.ZIP_DEFLATED, compresslevel=9)
    return sha256(target.read_bytes())


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--sdk-root", type=Path, required=True)
    parser.add_argument("--expected-sdk-commit", default=None)
    parser.add_argument("--extension-root", type=Path, default=ROOT / "extension")
    parser.add_argument("--output-dir", type=Path, default=ROOT / "local" / "ci" / "official-eext")
    args = parser.parse_args()

    sdk_root = args.sdk_root.resolve()
    extension_root = args.extension_root.resolve()
    output_dir = args.output_dir.resolve()
    local_root = (ROOT / "local").resolve()
    if sdk_root in (local_root, extension_root) or not sdk_root.is_relative_to(local_root):
        raise SystemExit("SDK checkout must be a separate directory under the ignored local/ tree.")
    if not (sdk_root / "build" / "packaged.ts").is_file():
        raise SystemExit("SDK checkout is missing the official build/packaged.ts entry point.")
    if args.expected_sdk_commit is not None:
        if args.expected_sdk_commit != SDK_COMMIT:
            raise SystemExit("Requested SDK commit differs from the pinned official SDK revision.")
        checkout_root = Path(subprocess.check_output(
            ["git", "-C", str(sdk_root), "rev-parse", "--show-toplevel"], text=True,
        ).strip()).resolve()
        actual_commit = subprocess.check_output(
            ["git", "-C", str(sdk_root), "rev-parse", "HEAD"], text=True,
        ).strip()
        if checkout_root != sdk_root or actual_commit != SDK_COMMIT:
            raise SystemExit("SDK checkout does not match the pinned official Git commit.")

    sdk_package = json.loads((sdk_root / "package.json").read_text(encoding="utf-8"))
    sdk_manifest = json.loads((sdk_root / ".sdk-manifest.json").read_text(encoding="utf-8"))
    if sdk_package.get("version") != SDK_VERSION or sdk_manifest.get("version") != SDK_VERSION:
        raise SystemExit(f"Expected official EasyEDA SDK {SDK_VERSION}.")
    if sdk_manifest.get("frameworkFiles") != SDK_FRAMEWORK:
        raise SystemExit("Official SDK framework manifest differs from the pinned 1.6.31 manifest.")
    for relative, expected_hash in SDK_FRAMEWORK.items():
        actual_hash = sha256((sdk_root / relative).read_bytes())
        if actual_hash != expected_hash:
            raise SystemExit(f"Pinned SDK framework file hash mismatch: {relative}")

    manifest_path = extension_root / "extension.json"
    extension_manifest_bytes = manifest_path.read_bytes()
    extension_manifest = json.loads(extension_manifest_bytes)
    extension_name = extension_manifest.get("name", "extension")
    extension_version = extension_manifest.get("version", "1.0.0")
    package_name = f"{extension_name}_v{extension_version}.eext"
    uuid = extension_manifest.get("uuid", "")
    if len(uuid) != 32 or any(char not in "0123456789abcdef" for char in uuid):
        raise SystemExit("PCB-Agent extension.json must retain its stable lowercase extension UUID.")

    # This staging checkout is under ignored local/; replace only app input trees.
    for directory in (sdk_root / "iframe", sdk_root / "src"):
        if directory.exists():
            shutil.rmtree(directory)
        directory.mkdir(parents=True)
    for relative in EXTENSION_SOURCE_FILES:
        source = extension_root / relative
        if not source.is_file():
            raise SystemExit(f"Extension package input is missing: {relative}")
        target = sdk_root / relative
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(source, target)
    panel_builder = extension_root / "scripts" / "build-panel.mjs"
    subprocess.run(["node", str(panel_builder), str(sdk_root / "iframe" / "index.html")],
                   cwd=extension_root, check=True, capture_output=True, text=True)

    # Allowlist the extension payload; never package SDK checkout, config or license files.
    (sdk_root / ".edaignore").write_text(
        "*\n!extension.json\n!iframe/\n!iframe/**\n!dist/\n!dist/index.js\n",
        encoding="utf-8",
        newline="\n",
    )

    npm = "npm.cmd" if os.name == "nt" else "npm"
    official_output = sdk_root / "build" / "dist" / package_name
    output_dir.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="pcb-agent-official-eext-") as temporary:
        temporary_root = Path(temporary)
        normalized_hashes = []
        for index in (1, 2):
            subprocess.run([npm, "run", "build"], cwd=sdk_root, check=True)
            if (sdk_root / "extension.json").read_bytes() != extension_manifest_bytes:
                raise SystemExit("Official SDK packager unexpectedly changed extension.json.")
            if not official_output.is_file():
                raise SystemExit("Official SDK did not produce its expected .eext package.")
            normalized = temporary_root / f"build-{index}.eext"
            normalized_hashes.append(normalize_archive(official_output, normalized))
            with zipfile.ZipFile(normalized) as archive:
                for relative in EXTENSION_SOURCE_FILES:
                    if relative == "src/index.ts":
                        continue
                    expected_contents = (sdk_root / relative).read_bytes() if relative == "iframe/index.html" else (extension_root / relative).read_bytes()
                    if archive.read(relative) != expected_contents:
                        raise SystemExit(f"Packaged source member differs from PCB-Agent input: {relative}")
                if archive.read("dist/index.js") != (sdk_root / "dist" / "index.js").read_bytes():
                    raise SystemExit("Packaged dist/index.js differs from the official SDK build output.")
        if normalized_hashes[0] != normalized_hashes[1]:
            raise SystemExit("Repeated normalized official SDK builds are not byte-for-byte reproducible.")

        final_package = output_dir / package_name
        shutil.copyfile(temporary_root / "build-2.eext", final_package)

    print(json.dumps({
        "sdk_version": SDK_VERSION,
        "sdk_commit": SDK_COMMIT if args.expected_sdk_commit is not None else "manifest-hash-verified",
        "sdk_framework_files_verified": len(SDK_FRAMEWORK),
        "package": str(final_package.relative_to(ROOT)).replace("\\", "/"),
        "package_sha256": sha256(final_package.read_bytes()),
        "package_bytes": final_package.stat().st_size,
        "package_members": len(PACKAGE_FILES) + 2,
        "reproducible": True,
    }, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
