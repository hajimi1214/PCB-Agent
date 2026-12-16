"""Conservative publication screening. Findings never include matched values.

This is a heuristic plus a file policy, not proof that arbitrary data is safe.
Migration reads immutable Git blobs and never executes source-repository code.
"""
from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path, PurePosixPath
import re
import subprocess
import sys


MAX_FILE_BYTES = 16 * 1024 * 1024
TEXT_SUFFIXES = {".py", ".js", ".ts", ".json", ".md", ".toml", ".yaml", ".yml", ".txt", ".xml", ".ini", ".cfg", ".sh", ".ps1"}
PRIVATE_SUFFIXES = {
    ".epro", ".epro2", ".eprj", ".eprj2", ".eprj3", ".epcb2", ".esch2", ".elibz", ".elibz2", ".elibu",
    ".kicad_pcb", ".kicad_sch", ".kicad_pro", ".kicad_mod", ".brd", ".sch", ".pcbdoc", ".schdoc",
    ".gbr", ".ger", ".gko", ".gto", ".gts", ".gtl", ".gbl", ".gbs", ".gbo", ".drl", ".xln", ".odb",
    ".pem", ".key", ".p12", ".pfx", ".p7b", ".p7c", ".db", ".sqlite", ".sqlite3", ".zip", ".7z", ".rar",
}
PUBLIC_SYNTHETIC_FILE_SHA256 = {
    "examples/kicad-pad-preview.kicad_pcb": "696ef579ea2e53d910be0e139040be6f3b2696b19191b2f275a824e5f1208c54",
}
RULES = {
    "private_key": re.compile(r"-----BEGIN (?:[A-Z0-9]+ )?PRIVATE KEY-----"),
    "github_token": re.compile(r"\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,})\b"),
    "provider_token": re.compile(r"\b(?:sk|rk)-[A-Za-z0-9_-]{24,}\b"),
    "aws_access_key": re.compile(r"\b(?:AKIA|ASIA)[A-Z0-9]{16}\b"),
    "bearer_credential": re.compile(r"\bBearer\s+[A-Za-z0-9._~+/-]{24,}", re.IGNORECASE),
    "credential_in_url": re.compile(r"https?://[^\s/:]+:[^\s/@]+@", re.IGNORECASE),
    "personal_windows_path": re.compile(r"[A-Za-z]:[\\/]+Users[\\/]+(?!Public(?:[\\/]|$)|Default(?:[\\/]|$)|<name>(?:[\\/]|$))[^\\/\s\"']+", re.IGNORECASE),
    "email_address_requires_review": re.compile(r"\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b"),
    "literal_secret_assignment": re.compile(r"(?:api[_-]?key|access[_-]?token|client[_-]?secret|password)\s*[=:]\s*[\"']([A-Za-z0-9_+./=-]{20,})[\"']", re.IGNORECASE),
}


def scan_bytes(relative_path: str, raw: bytes) -> list[dict]:
    path = PurePosixPath(relative_path.replace("\\", "/"))
    findings = []
    normalized_path = path.as_posix()
    is_public_synthetic_fixture = (
        normalized_path in PUBLIC_SYNTHETIC_FILE_SHA256 and
        hashlib.sha256(raw).hexdigest() == PUBLIC_SYNTHETIC_FILE_SHA256[normalized_path]
    )
    if (not is_public_synthetic_fixture and (
            any(part.casefold() in {"local", "raw", ".git", ".venv", "__pycache__", "snapshots", ".ssh", "credentials"} for part in path.parts)
            or path.suffix.casefold() in PRIVATE_SUFFIXES
            or (path.name.startswith(".env") and path.name != ".env.example")
            or path.name in {"id_rsa", "id_ed25519", "credentials", "cookies.txt"})):
        findings.append({"rule": "private_file_policy", "line": None})
    if len(raw) > MAX_FILE_BYTES:
        return findings + [{"rule": "oversized_unreviewed_file", "line": None}]
    try:
        text = raw.decode("utf-8-sig")
    except UnicodeError:
        return findings + [{"rule": "binary_requires_manual_review", "line": None}]
    placeholder_windows_path = "C:" + "\\" + "Users" + "\\" + "name" + "\\" + "project"
    placeholder_windows_line = (
        '{"code": "private details: ' + placeholder_windows_path.replace("\\", "\\\\") + '"},'
    )
    for line_number, line in enumerate(text.splitlines(), 1):
        for name, rule in RULES.items():
            matches = list(rule.finditer(line))
            if (name == "personal_windows_path" and
                    path.as_posix() == "tests/test_cli_error_code_normalization.py" and
                    line.strip() == placeholder_windows_line):
                matches = []
            if name == "email_address_requires_review":
                matches = [match for match in matches if
                           not match.group().casefold().endswith(("@users.noreply.github.com", "@example.com", "@example.org", "@example.invalid"))]
            if matches:
                findings.append({"rule": name, "line": line_number})
    return findings


def _git(repository: Path, *arguments: str) -> bytes:
    result = subprocess.run(["git", "-C", str(repository), *arguments], capture_output=True, check=False, timeout=60)
    if result.returncode:
        raise ValueError("Git source inspection failed; raw command output was suppressed.")
    return result.stdout


def audit_revision(repository: Path, revision: str) -> dict:
    commit = _git(repository, "rev-parse", "--verify", revision + "^{commit}").decode().strip()
    rows = []
    for record in _git(repository, "ls-tree", "-r", "--long", "-z", commit).split(b"\0"):
        if not record:
            continue
        metadata, name = record.split(b"\t", 1)
        mode, kind, object_id, size = metadata.decode("ascii").split()
        path = name.decode("utf-8")
        raw = _git(repository, "cat-file", "blob", object_id) if kind == "blob" else b""
        findings = scan_bytes(path, raw)
        if mode != "100644" and mode != "100755":
            findings.append({"rule": "linked_or_external_git_entry", "line": None})
        rows.append({"path": path, "git_blob": object_id, "bytes": len(raw),
                     "sha256": hashlib.sha256(raw).hexdigest(), "findings": findings})
    return {"schema_version": "publication-audit/1", "source_commit": commit,
            "file_count": len(rows), "finding_count": sum(len(row["findings"]) for row in rows),
            "flagged_files": sum(bool(row["findings"]) for row in rows), "files": rows,
            "scope": "Immutable committed files only; manual content and license review still required."}


def audit_worktree(root: Path) -> dict:
    # The path list comes from Git; local evidence and ignored CAD are excluded.
    names = _git(root, "ls-files", "--cached", "--others", "--exclude-standard", "-z").split(b"\0")
    rows = []
    for name in names:
        if not name:
            continue
        relative = name.decode("utf-8")
        path = root / relative
        if path.is_symlink() or not path.resolve().is_relative_to(root.resolve()) or not path.is_file():
            findings, raw = [{"rule": "linked_or_missing_worktree_file", "line": None}], b""
        else:
            raw = path.read_bytes()
            findings = scan_bytes(relative, raw)
        rows.append({"path": relative, "bytes": len(raw), "sha256": hashlib.sha256(raw).hexdigest(), "findings": findings})
    return {"schema_version": "publication-audit/1", "file_count": len(rows),
            "finding_count": sum(len(row["findings"]) for row in rows),
            "flagged_files": sum(bool(row["findings"]) for row in rows), "files": rows,
            "scope": "Current tracked and untracked nonignored files; heuristic screening is not a security guarantee."}


def audit_history(repository: Path) -> dict:
    """Scan every blob reachable from local refs, including deleted history."""
    refs = _git(repository, "for-each-ref", "--format=%(refname) %(objectname)").decode().splitlines()
    entries: dict[str, set[str]] = {}
    for record in _git(repository, "rev-list", "--objects", "--all").decode("utf-8", "replace").splitlines():
        parts = record.split(" ", 1)
        if not parts or not re.fullmatch(r"[0-9a-f]{40,64}", parts[0]):
            continue
        entries.setdefault(parts[0], set()).add(parts[1] if len(parts) == 2 else "")
    object_ids = list(entries)
    process = subprocess.Popen(["git", "-C", str(repository), "cat-file", "--batch"],
                               stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    assert process.stdin is not None and process.stdout is not None
    rows = []
    blob_count = 0
    try:
        for object_id in object_ids:
            # One request at a time prevents a full stdin pipe from deadlocking
            # against cat-file's full stdout pipe on a large source object.
            process.stdin.write((object_id + "\n").encode("ascii"))
            process.stdin.flush()
            header = process.stdout.readline().decode("ascii", "replace").strip().split()
            if len(header) != 3 or header[0] != object_id or not header[2].isdigit():
                raise ValueError("Git history object stream is malformed.")
            size = int(header[2])
            is_blob = header[1] == "blob"
            if size > MAX_FILE_BYTES:
                remaining = size
                while remaining:
                    chunk = process.stdout.read(min(remaining, 64 * 1024))
                    if not chunk:
                        raise ValueError("Git history object was truncated.")
                    remaining -= len(chunk)
                raw = None
            else:
                raw = process.stdout.read(size)
                if len(raw) != size:
                    raise ValueError("Git history object was truncated.")
            if process.stdout.read(1) != b"\n":
                raise ValueError("Git history object terminator is invalid.")
            if not is_blob:
                continue
            blob_count += 1
            paths = entries[object_id] or {""}
            path_findings = ({path: [{"rule": "oversized_unreviewed_file", "line": None}] for path in paths}
                             if raw is None else {path: scan_bytes(path, raw) for path in paths})
            merged: dict[tuple[str, int | None], list[str]] = {}
            for path, findings in path_findings.items():
                for finding in findings:
                    merged.setdefault((finding["rule"], finding["line"]), []).append(path)
            for (rule, line), matching_paths in merged.items():
                rows.append({"git_blob": object_id, "bytes": size,
                             "paths": sorted(set(matching_paths)), "rule": rule, "line": line})
        process.stdin.close()
        status = process.wait(timeout=30)
        if status:
            raise ValueError("Git history scan failed; raw command output was suppressed.")
    finally:
        if process.poll() is None:
            process.kill()
            process.wait()
        process.stdout.close()
        if not process.stdin.closed:
            process.stdin.close()
    metadata = _git(repository, "log", "--all", "--format=%ae%x00%ce").decode("utf-8", "replace")
    author_emails = set()
    non_noreply = set()
    for record in metadata.splitlines():
        for value in record.split("\0"):
            value = value.strip()
            if "@" not in value or " " in value:
                continue
            author_emails.add(value.casefold())
            if not value.casefold().endswith("@users.noreply.github.com"):
                non_noreply.add(value.casefold())
    return {"schema_version": "publication-audit-history/1", "refs": refs,
            "reachable_object_count": len(entries), "reachable_blob_count": blob_count,
            "finding_count": len(rows), "findings": rows,
            "commit_identity_summary": {"distinct_emails": len(author_emails),
                "non_github_noreply_emails": len(non_noreply)},
            "scope": "All objects reachable from current local refs, including deleted file content; credentials are never included in the report."}


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source-repo", type=Path)
    parser.add_argument("--ref", default="HEAD")
    parser.add_argument("--root", type=Path, default=Path(__file__).resolve().parents[1])
    parser.add_argument("--report", required=True, type=Path)
    parser.add_argument("--history", action="store_true", help="Scan every object reachable from source refs")
    args = parser.parse_args(argv)
    report = (audit_history(args.source_repo) if args.history and args.source_repo else
              audit_revision(args.source_repo, args.ref) if args.source_repo else audit_worktree(args.root))
    target = args.report.resolve()
    local = (args.root / "local").resolve()
    if not target.is_relative_to(local):
        parser.error("Full publication reports must remain under the ignored local directory.")
    target.parent.mkdir(parents=True, exist_ok=True)
    data = (json.dumps(report, ensure_ascii=False, indent=2, sort_keys=True) + "\n").encode()
    with target.open("xb") as stream:
        stream.write(data)
    print(json.dumps({key: report[key] for key in
        ("file_count", "finding_count", "flagged_files", "reachable_object_count", "reachable_blob_count", "commit_identity_summary")
        if key in report}, sort_keys=True))
    return 1 if report["finding_count"] else 0


if __name__ == "__main__":
    sys.exit(main())
