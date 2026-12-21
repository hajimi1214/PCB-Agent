"""Verify and index a downloadable PCB-Agent extension candidate."""
from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path
import re
import zipfile


def verify(package: Path, manifest_path: Path, sdk_commit: str | None) -> dict:
    package = package.resolve()
    manifest_path = manifest_path.resolve()
    if package.suffix != ".eext" or not package.is_file():
        raise ValueError("eext_candidate_missing")
    with zipfile.ZipFile(package) as archive:
        names = archive.namelist()
        if len(names) != len(set(names)):
            raise ValueError("eext_candidate_duplicate_member")
        directories = sorted(name for name in names if name.endswith("/"))
        files = sorted(name for name in names if not name.endswith("/"))
        if directories != ["dist/", "iframe/"]:
            raise ValueError("eext_candidate_directory_contract")
        if "dist/index.js" not in files or "iframe/autodesign-review.js" not in files:
            raise ValueError("eext_candidate_review_module_missing")
        if "iframe/isolated-copy.js" not in files:
            raise ValueError("eext_candidate_isolated_copy_module_missing")
        if "iframe/native-writeback-guard.js" not in files:
            raise ValueError("eext_candidate_native_writeback_guard_missing")
        if "iframe/production-gate.js" not in files:
            raise ValueError("eext_candidate_production_gate_missing")
        if "iframe/independent-reopen.js" not in files:
            raise ValueError("eext_candidate_independent_reopen_missing")
        try:
            extension_manifest = json.loads(archive.read("extension.json"))
        except (KeyError, UnicodeDecodeError, json.JSONDecodeError) as error:
            raise ValueError("eext_candidate_manifest_invalid") from error
        name = extension_manifest.get("name")
        version = extension_manifest.get("version")
        if (not isinstance(name, str) or not re.fullmatch(r"[a-z0-9][a-z0-9._-]{0,63}", name) or
                not isinstance(version, str) or not re.fullmatch(r"[A-Za-z0-9._+-]{1,64}", version) or
                package.name != f"{name}_v{version}.eext"):
            raise ValueError("eext_candidate_filename_manifest_mismatch")
    digest = hashlib.sha256(package.read_bytes()).hexdigest()
    result = {
        "schema": "pcb-agent-eext-candidate/1",
        "package": package.name,
        "sha256": digest,
        "bytes": package.stat().st_size,
        "member_count": len(names),
        "directory_members": directories,
        "file_members": files,
        "extension_version": version,
        "review_module": "iframe/autodesign-review.js",
        "sdk_commit": sdk_commit if isinstance(sdk_commit, str) else "unknown",
    }
    manifest_path.parent.mkdir(parents=True, exist_ok=True)
    manifest_path.write_text(json.dumps(result, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return result


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--package", type=Path, required=True)
    parser.add_argument("--manifest", type=Path, required=True)
    parser.add_argument("--sdk-commit")
    args = parser.parse_args()
    result = verify(args.package, args.manifest, args.sdk_commit)
    print(json.dumps({key: result[key] for key in (
        "schema", "package", "sha256", "bytes", "member_count", "review_module", "sdk_commit")},
        ensure_ascii=False, sort_keys=True))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
