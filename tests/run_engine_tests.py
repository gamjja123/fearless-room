#!/usr/bin/env python3
"""Run the in-browser engine unit tests (tests/test.html) with headless Chromium."""
from __future__ import annotations

import functools
import http.server
import os
import socketserver
import sys
import threading

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)


def find_workspace(start: str) -> str:
    cur = start
    for _ in range(8):
        if os.path.isdir(os.path.join(cur, ".pw-browsers")) or os.path.isdir(os.path.join(cur, ".deps")):
            return cur
        cur = os.path.dirname(cur)
    return os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(start))))


WORKSPACE = find_workspace(ROOT)
os.environ.setdefault("PLAYWRIGHT_BROWSERS_PATH", os.path.join(WORKSPACE, ".pw-browsers"))
_deps = os.path.join(WORKSPACE, ".deps", "root", "usr", "lib", "x86_64-linux-gnu")
if os.path.isdir(_deps):
    os.environ["LD_LIBRARY_PATH"] = _deps + os.pathsep + os.environ.get("LD_LIBRARY_PATH", "")


class QuietHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *args):  # noqa: D401
        pass


def main() -> int:
    from playwright.sync_api import sync_playwright

    handler = functools.partial(QuietHandler, directory=ROOT)
    httpd = socketserver.ThreadingTCPServer(("127.0.0.1", 0), handler)
    httpd.daemon_threads = True
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    url = f"http://127.0.0.1:{httpd.server_address[1]}/tests/test.html"
    try:
        with sync_playwright() as p:
            browser = p.chromium.launch()
            page = browser.new_page()
            page.goto(url, wait_until="domcontentloaded")
            page.wait_for_function("() => window.__testResults !== undefined", timeout=30000)
            results = page.evaluate("() => window.__testResults")
            browser.close()
    finally:
        httpd.shutdown()

    print(f"engine tests: {results['passed']} passed, {results['failed']} failed")
    for f in results["failures"]:
        print("  FAIL:", f)
    return 0 if results["failed"] == 0 else 1


if __name__ == "__main__":
    raise SystemExit(main())
