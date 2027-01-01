"""Shared-token front for STeP Local Thai OCR in the Cloud Workspace (docs/receipts.md).

The OCR service itself (STeP-AI-Harness experiments/local-thai-ocr/app.py) trusts any caller that reaches its port.
On the server its port is published on 127.0.0.1 only, but every process on the machine can still reach loopback,
so this wrapper runs the same handler and first requires ``Authorization: Bearer <STEP_OCR_TOKEN>``. The Gateway is
the only holder of the token (gateway-host.env); Workspace runtimes never receive it.

- ``GET /api/health`` stays open for the container health check; it returns only which engines are installed.
- The token is read from the environment, at least 32 printable characters, compared in constant time, never logged.
- Without a valid token the service refuses to start.
"""

from __future__ import annotations

import hmac
import os
import sys
import urllib.parse

# app.py sits next to this file in the image (/app); STEP_OCR_APP_DIR points tests at another copy.
sys.path.insert(0, os.environ.get("STEP_OCR_APP_DIR") or os.path.dirname(os.path.abspath(__file__)))

import app  # noqa: E402  (the OCR service's own module)

OPEN_ROUTES = {("GET", "/api/health")}


def load_token() -> bytes:
    token = os.environ.get("STEP_OCR_TOKEN", "").strip()
    if not (32 <= len(token) <= 512) or any(not (0x21 <= ord(c) <= 0x7E) for c in token):
        raise SystemExit("STEP_OCR_TOKEN_REQUIRED: set a random token of 32+ printable characters (never commit it)")
    return ("Bearer " + token).encode("ascii")


EXPECTED = b""


class AuthHandler(app.Handler):
    def _trusted_request(self) -> bool:
        route = urllib.parse.urlparse(getattr(self, "path", "")).path
        if (self.command, route) not in OPEN_ROUTES:
            values = self.headers.get_all("Authorization", [])
            given = values[0].encode("latin-1", "replace") if len(values) == 1 else b""
            if not hmac.compare_digest(given, EXPECTED):
                self.close_connection = True
                self._send_json({"ok": False, "error": "unauthorized"}, 401)
                try:
                    length = min(max(int(self.headers.get("Content-Length", "0")), 0), 64 * 1024)
                except ValueError:
                    length = 0
                # Answer before dropping a posted body; never read or keep what an unauthorized caller sent.
                self._discard_unread_upload(length, timeout=0.25)
                return False
        return super()._trusted_request()


def main() -> None:
    global EXPECTED
    EXPECTED = load_token()
    app.Handler = AuthHandler  # app.main() builds its server from app.Handler
    app.main()


if __name__ == "__main__":
    main()
