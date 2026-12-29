#!/usr/bin/env python3
"""
Offline unit tests for stdlib-only `inspect_http.py` using a local loopback HTTP server.
Zero external network access and zero third-party dependencies.
"""

from __future__ import annotations

import http.server
import socketserver
import sys
import threading
import time
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))

import inspect_http as ih  # noqa: E402


class _FixtureHandler(http.server.BaseHTTPRequestHandler):
    def log_message(self, format: str, *args) -> None:  # noqa: A002
        return  # silence test output

    def do_GET(self) -> None:  # noqa: N802
        if self.path == "/good":
            body = (
                "<html><head><title>Acme Logistics Lagos</title>"
                "<style>.h{display:none}</style></head><body>"
                "<!-- 2019 legacy comment MUST NOT appear -->"
                "<h1>Freight &amp; Dispatch Services</h1>"
                "<p>We manage commercial delivery and warehousing across Lagos, Nigeria.</p>"
                "<div aria-hidden='true'>hidden aria secret text</div>"
                "<div style='display:none'>hidden style text</div>"
                "<script>var secret='2018 script string';</script>"
                "<a href='mailto:hello@acmelogistics.example'>Email</a>"
                "<a href='tel:+2348012345678'>Call</a>"
                "<a href='https://wa.me/2348012345678'>WhatsApp</a>"
                "</body></html>"
            ).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
        elif self.path == "/malformed":
            body = b"<html><head><title>Broken<div><h1>Unclosed Heading<p>Some real visible company information about operations & services."
            self.send_response(200)
            self.send_header("Content-Type", "text/html")
            self.end_headers()
            self.wfile.write(body)
        elif self.path == "/empty":
            self.send_response(200)
            self.send_header("Content-Type", "text/html")
            self.send_header("Content-Length", "0")
            self.end_headers()
        elif self.path == "/thin":
            body = b"<html><body>Loading...</body></html>"
            self.send_response(200)
            self.send_header("Content-Type", "text/html")
            self.end_headers()
            self.wfile.write(body)
        elif self.path == "/json":
            body = b'{"ok": true}'
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(body)
        elif self.path == "/large":
            body = (b"<html><body>" + (b"A" * 5000) + b"</body></html>")
            self.send_response(200)
            self.send_header("Content-Type", "text/html")
            self.end_headers()
            self.wfile.write(body)
        elif self.path == "/redirect":
            self.send_response(301)
            self.send_header("Location", "/good")
            self.end_headers()
        elif self.path == "/notfound":
            self.send_response(404)
            self.end_headers()
            self.wfile.write(b"Not found")
        elif self.path == "/error":
            self.send_response(500)
            self.end_headers()
            self.wfile.write(b"Server error")
        elif self.path == "/slow":
            time.sleep(1.2)
            try:
                self.send_response(200)
                self.end_headers()
                self.wfile.write(b"<html><body>Too slow</body></html>")
            except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError, OSError):
                pass
        elif self.path == "/minimal":
            body = b"<p>Plain paragraph with enough visible words describing Lagos business operations today.</p>"
            self.send_response(200)
            self.send_header("Content-Type", "text/html")
            self.end_headers()
            self.wfile.write(body)
        else:
            self.send_response(404)
            self.end_headers()


class _ThreadedTCPServer(socketserver.ThreadingMixIn, socketserver.TCPServer):
    allow_reuse_address = True
    daemon_threads = True


class TestInspectHttp(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.server = _ThreadedTCPServer(("127.0.0.1", 0), _FixtureHandler)
        cls.port = cls.server.server_address[1]
        cls.base = f"http://127.0.0.1:{cls.port}"
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls) -> None:
        cls.server.shutdown()
        cls.server.server_close()

    def test_01_successful_html_and_hidden_comment_exclusion(self) -> None:
        res = ih.inspect_url(f"{self.base}/good")
        self.assertEqual(res["status"], "ok_with_content")
        self.assertEqual(res["http_status"], 200)
        self.assertTrue(res["content_is_untrusted_data"])
        ex = res["extracted"]
        self.assertEqual(ex["title"], "Acme Logistics Lagos")
        self.assertIn("Freight & Dispatch Services", ex["headings"])
        self.assertIn("hello@acmelogistics.example", ex["public_emails_seen"])
        self.assertIn("+2348012345678", ex["tel_links"])
        self.assertTrue(any("wa.me/2348012345678" in x for x in ex["whatsapp_links"]))
        self.assertFalse(ex["has_static_form"])
        self.assertIn("unverified", ex["static_form_note"].lower())

        txt = ex["visible_text_excerpt"]
        for forbidden in ("2019 legacy comment", "hidden aria secret", "hidden style text", "2018 script string"):
            self.assertNotIn(forbidden, txt)

    def test_02_redirect_chain_recorded(self) -> None:
        res = ih.inspect_url(f"{self.base}/redirect")
        self.assertEqual(res["status"], "ok_with_content")
        self.assertEqual(res["http_status"], 200)
        self.assertTrue(res["final_url"].endswith("/good"))
        self.assertEqual(len(res["redirect_chain"]), 1)
        self.assertEqual(res["redirect_chain"][0]["status"], 301)

    def test_03_http_errors_and_invalid_scheme(self) -> None:
        r404 = ih.inspect_url(f"{self.base}/notfound")
        self.assertEqual(r404["status"], "inaccessible")
        self.assertEqual(r404["http_status"], 404)

        r500 = ih.inspect_url(f"{self.base}/error")
        self.assertEqual(r500["status"], "inaccessible")
        self.assertEqual(r500["http_status"], 500)

        rfile = ih.inspect_url("file:///etc/passwd")
        self.assertEqual(rfile["status"], "inaccessible")

    def test_04_timeout_returns_inspection_failure(self) -> None:
        res = ih.inspect_url(f"{self.base}/slow", timeout=0.2)
        self.assertEqual(res["status"], "inspection_failure")
        self.assertIn("timeout", (res["reason"] or "").lower())

    def test_05_malformed_html_handled_gracefully(self) -> None:
        res = ih.inspect_url(f"{self.base}/malformed")
        self.assertEqual(res["status"], "ok_with_content")
        self.assertIn("visible company information", res["extracted"]["visible_text_excerpt"])

    def test_06_oversized_response_truncated(self) -> None:
        res = ih.inspect_url(f"{self.base}/large", max_bytes=1024)
        self.assertTrue(res["truncated"])
        self.assertEqual(res["bytes_read"], 1024)
        self.assertIn("truncated", (res["reason"] or "").lower())

    def test_07_empty_thin_and_non_html_responses(self) -> None:
        for path in ("/empty", "/thin", "/json"):
            res = ih.inspect_url(f"{self.base}{path}")
            self.assertEqual(res["status"], "ok_no_useful_content", path)

    def test_08_missing_optional_metadata(self) -> None:
        res = ih.inspect_url(f"{self.base}/minimal")
        self.assertEqual(res["status"], "ok_with_content")
        self.assertEqual(res["extracted"]["title"], "")
        self.assertEqual(res["extracted"]["headings"], [])
        self.assertEqual(res["extracted"]["public_emails_seen"], [])
        self.assertFalse(res["extracted"]["has_static_form"])

    def test_09_stdlib_only_no_third_party_imports(self) -> None:
        src = (HERE / "inspect_http.py").read_text(encoding="utf-8").lower()
        for line in src.splitlines():
            stripped = line.strip()
            if stripped.startswith("import ") or stripped.startswith("from "):
                for bad in ("bs4", "beautifulsoup", "requests", "httpx", "aiohttp", "selenium", "playwright", "scrapy"):
                    self.assertNotIn(bad, stripped, f"Forbidden import in: {stripped}")

    def test_10_batch_summary_counts(self) -> None:
        out = ih.inspect_batch([f"{self.base}/good", f"{self.base}/empty", f"{self.base}/notfound"])
        self.assertTrue(out["stdlib_only"])
        self.assertEqual(out["total_checked"], 3)
        self.assertEqual(out["counts"]["ok_with_content"], 1)
        self.assertEqual(out["counts"]["ok_no_useful_content"], 1)
        self.assertEqual(out["counts"]["inaccessible"], 1)


if __name__ == "__main__":
    unittest.main(verbosity=2)
