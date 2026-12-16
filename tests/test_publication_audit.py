from pathlib import Path
import importlib.util
import json
import subprocess
import tempfile
import unittest


ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("publication_audit", ROOT / "tools/audit_publication.py")
audit = importlib.util.module_from_spec(spec)
spec.loader.exec_module(audit)


class PublicationAuditTests(unittest.TestCase):
    def test_secret_findings_never_return_credential_values(self):
        secret = "gh" + "p_" + "Q" * 38
        findings = audit.scan_bytes("config.py", ("token = '" + secret + "'\n").encode())
        self.assertIn("github_token", [item["rule"] for item in findings])
        self.assertNotIn(secret, json.dumps(findings))

    def test_private_cad_and_account_paths_are_flagged(self):
        self.assertIn("private_file_policy", [item["rule"] for item in audit.scan_bytes("local/design.epro2", b"{}")])
        self.assertIn("private_file_policy", [item["rule"] for item in audit.scan_bytes("deliverables/reference.kicad_pcb", b"synthetic")])
        self.assertIn("private_file_policy", [item["rule"] for item in audit.scan_bytes("research/topic/snapshots/page.html", b"synthetic")])
        public_fixture = ROOT / "examples/kicad-pad-preview.kicad_pcb"
        self.assertEqual(audit.scan_bytes("examples/kicad-pad-preview.kicad_pcb", public_fixture.read_bytes()), [])
        self.assertIn("private_file_policy", [item["rule"] for item in audit.scan_bytes(
            "examples/kicad-pad-preview.kicad_pcb", public_fixture.read_bytes() + b"\n",
        )])
        path = "C:" + "\\" + "Users" + "\\" + "synthetic-user" + "\\" + "project"
        self.assertIn("personal_windows_path", [item["rule"] for item in audit.scan_bytes("config.txt", path.encode())])
        placeholder = "C:" + "\\" + "Users" + "\\" + "<name>" + "\\" + "project"
        self.assertNotIn("personal_windows_path", [item["rule"] for item in audit.scan_bytes(
            "tests/test_cli_error_code_normalization.py", placeholder.encode(),
        )])

    def test_email_review_excludes_github_noreply_and_reserved_examples(self):
        addresses = "audit@example.invalid user@users.noreply.github.com"
        self.assertEqual(audit.scan_bytes("notice.txt", addresses.encode()), [])
        address = "person" + "@" + "private-domain.net"
        self.assertEqual(audit.scan_bytes("notice.txt", address.encode())[0]["rule"], "email_address_requires_review")

    def test_history_scan_detects_deleted_secret_blob_without_returning_it(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            def git(*args):
                subprocess.run(["git", "-C", str(root), "-c", "user.name=PublicationAuditTest",
                                "-c", "user.email=audit@example.invalid", *args],
                               check=True, capture_output=True)
            git("init")
            credential = "gh" + "p_" + "Z" * 38
            (root / "removed.txt").write_text(credential, encoding="utf-8")
            git("add", "removed.txt")
            git("commit", "-m", "Add synthetic history fixture")
            (root / "removed.txt").unlink()
            (root / "safe.txt").write_text("safe\n", encoding="utf-8")
            git("add", "-A")
            git("commit", "-m", "Remove synthetic history fixture")
            report = audit.audit_history(root)
            self.assertEqual(report["reachable_blob_count"], 2)
            self.assertIn("github_token", [row["rule"] for row in report["findings"]])
            self.assertNotIn(credential, json.dumps(report))
            self.assertEqual(audit.audit_revision(root, "HEAD")["finding_count"], 0)


if __name__ == "__main__":
    unittest.main()
