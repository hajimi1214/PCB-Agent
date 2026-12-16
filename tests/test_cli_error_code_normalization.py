from __future__ import annotations

import unittest

from pcb_agent.adapters.lceda.cli import CliError
from pcb_agent.__main__ import _safe_cli_error_code


class SafeCliErrorCodeTests(unittest.TestCase):
    def test_nested_and_top_level_machine_codes_normalize_to_snake_case(self):
        cases = (
            ("IFRAME.OPEN-FAILED", {"error": {"code": "IFRAME.OPEN-FAILED", "message": "private detail"}},
             "iframe_open_failed"),
            ("ExtensionNotFound", {"code": "ExtensionNotFound"}, "extension_not_found"),
        )
        for source, response, expected in cases:
            with self.subTest(source=source):
                self.assertEqual(
                    _safe_cli_error_code(CliError("cli_reported_failure", response=response)),
                    expected,
                )

    def test_prose_malformed_and_untrusted_error_fields_use_safe_fallback(self):
        responses = (
            {"error": {"code": "Extension could not open", "message": "private"}},
            {"code": "private details: C:\\Users\\<name>\\project"},
            {"error": "private runtime failure"},
            {"error": {"message": "private runtime failure"}},
            {"code": 404},
        )
        for response in responses:
            with self.subTest(response_type=type(response.get("error", response.get("code"))).__name__):
                self.assertEqual(
                    _safe_cli_error_code(CliError("cli_reported_failure", response=response)),
                    "cli_reported_failure",
                )

    def test_non_cli_failure_codes_remain_available_without_response(self):
        self.assertEqual(_safe_cli_error_code(CliError("cli_timeout")), "cli_timeout")


if __name__ == "__main__":
    unittest.main()
