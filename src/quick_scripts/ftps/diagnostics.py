"""Fail-closed diagnostics recorder that never retains secrets or server text."""

from __future__ import annotations

import json
import ssl
import sys
import time
from datetime import datetime, timezone
from typing import Any, TextIO

from quick_scripts.ftps.models import ConnectionConfig, ERROR_MESSAGES, FTP_COMMANDS, STAGES

_SIMPLE_EVENTS = frozenset({"disconnect", "socket_closed", "plaintext_fallback", "complete"})
_ALLOWED_TLS_VERSIONS = frozenset({"TLSv1.2", "TLSv1.3"})


class DiagnosticsLogger:
    """Allowlisted event logger for privacy-filtered FTP diagnostics."""

    def __init__(self, config: ConnectionConfig, *, stream: TextIO | None = None) -> None:
        self.config = config
        self._stream = stream
        self.started = time.monotonic()
        self.events: list[dict[str, Any]] = []

    def log(self, event: str, **details: Any) -> None:
        """Record an event only if its type and fields pass the strict allowlist."""
        safe = self._sanitize(event, details)
        if safe is None:
            return

        entry: dict[str, Any] = {
            "timestamp": datetime.now(timezone.utc).isoformat(timespec="milliseconds"),
            "elapsed_ms": round((time.monotonic() - self.started) * 1000),
            "event": event,
            **safe,
        }
        self.events.append(entry)
        if self.config.verbose:
            target = self._stream if self._stream is not None else sys.stderr
            print(
                f"[{entry['timestamp']} +{entry['elapsed_ms']}ms] {event}: "
                + json.dumps(safe),
                file=target,
                flush=True,
            )

    def tls_info(self, sock: ssl.SSLSocket, channel: str) -> None:
        self.log("tls", channel=channel, version=sock.version())

    @staticmethod
    def _sanitize(event: str, details: dict[str, Any]) -> dict[str, Any] | None:
        if event == "stage" and details.get("name") in STAGES:
            return {"name": details["name"]}
        if event == "ftp_send" and details.get("command") in FTP_COMMANDS:
            return {"command": details["command"]}
        if event == "ftp_receive":
            code = details.get("code")
            if (
                not isinstance(code, str)
                or len(code) != 3
                or any(c not in "0123456789" for c in code)
            ):
                return None
            return {"code": code}
        if event == "tls" and details.get("version") in _ALLOWED_TLS_VERSIONS:
            return {
                "version": details["version"],
                "channel": "data" if details.get("channel") == "data" else "control",
            }
        if event == "check_issue" and details.get("code") in ERROR_MESSAGES:
            stage = details.get("stage")
            return {
                "code": details["code"],
                "stage": stage if stage in STAGES else "initialize",
            }
        if event in _SIMPLE_EVENTS:
            return {}
        return None
