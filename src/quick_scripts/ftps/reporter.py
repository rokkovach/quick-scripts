"""English privacy-filtered report renderer and owner-only file writer."""

from __future__ import annotations

import os
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from quick_scripts.ftps.models import ENCRYPTION_LABELS, ERROR_MESSAGES, STAGES


class ReportRenderer:
    """Render privacy-filtered probe results into an email-ready English report."""

    @staticmethod
    def warnings_for(result: dict[str, Any]) -> list[str]:
        warnings: list[str] = []
        checks = result.get("checks", {})
        if result.get("warnings"):
            warnings.append(
                "Unencrypted FTP connection. "
                + (
                    "Credentials were transmitted without encryption."
                    if checks.get("authenticated")
                    else "TLS was not enabled."
                )
            )
        if result["success"] and not checks.get("authenticated"):
            warnings.append("Authentication was not tested.")
        if result["success"] and not checks.get("data_connection_tested"):
            warnings.append("The data connection was not tested. Use --list to test it.")
        if any(
            e["event"] == "check_issue" and e["stage"] == "quit"
            for e in result["diagnostics"]
        ):
            warnings.append(
                "FTP logout was unsuccessful; the underlying connection was closed."
            )
        return warnings

    def render(self, result: dict[str, Any]) -> str:
        lines: list[str] = []

        def section(title: str) -> None:
            lines.extend(["", title.upper(), "-" * 76])

        def detail(label: str, value: Any) -> None:
            if isinstance(value, bool):
                value = "Yes" if value else "No"
            lines.append(f"  {label:<30} {value}")

        events = result["diagnostics"]
        destination = result["destination"]
        lines.extend(["FTP / FTPES CONNECTION REPORT", "=" * 76])
        detail("Started (UTC)", events[0]["timestamp"] if events else "Not available")
        detail("Result", "PASSED" if result["success"] else "FAILED")
        detail("Server identity", "Omitted for privacy")
        detail("Port", destination["port"])
        detail("Encryption mode", ENCRYPTION_LABELS[destination["encryption"]])
        detail("Duration", f"{result['elapsed_ms']} ms")
        detail("Final stage", STAGES[result["stage"]])

        if "error" in result:
            detail("Status code", result["error"]["code"])
            detail("Summary", ERROR_MESSAGES[result["error"]["code"]])

        checks = result.get("checks", {})
        if checks:
            section("Check results")
            detail("Authentication passed", checks["authenticated"])
            detail("TLS version", checks["tls_version"] or "Not enabled")
            detail("Certificate verified", checks["tls_certificate_verified"])
            detail(
                "Data-channel protection",
                {
                    "private": "Encrypted (PROT P)",
                    "clear": "Unencrypted",
                    "not_tested": "Not tested",
                }[checks["ftp_data_protection"]],
            )
            detail("Data connection tested", checks.get("data_connection_tested", False))

        warnings = self.warnings_for(result)
        if warnings:
            section("Notes")
            lines.extend(f"  - {warning}" for warning in warnings)

        section("Connection timeline")
        for event in events:
            text = self._format_event(event)
            if text is None:
                continue
            prefix = f"  {event['timestamp']}  +{event['elapsed_ms']:>6} ms  "
            lines.append(prefix + text)

        lines.extend(["", "=" * 76, ""])
        return "\n".join(lines)

    @staticmethod
    def _format_event(event: dict[str, Any]) -> str | None:
        kind = event["event"]
        if kind == "stage":
            return STAGES[event["name"]]
        if kind == "ftp_send":
            return f"Client command: {event['command']} (arguments omitted)"
        if kind == "ftp_receive":
            return f"Server reply: {event['code']} (message omitted)"
        if kind == "tls":
            return f"TLS established: {event['version']} ({event['channel']} channel)"
        if kind == "check_issue":
            return f"{STAGES[event['stage']]}: {ERROR_MESSAGES[event['code']]}"
        return {
            "disconnect": "Closing connection",
            "socket_closed": "Connection closed",
            "plaintext_fallback": "WARNING: switching to unencrypted FTP",
            "complete": "Check completed",
        }.get(kind)


class ReportWriter:
    """Persist rendered FTPS reports atomically with owner-only (0o600) permissions."""

    def __init__(self, renderer: ReportRenderer | None = None) -> None:
        self._renderer = renderer or ReportRenderer()

    def write(self, result: dict[str, Any], output_dir: Path) -> Path:
        output_dir.mkdir(parents=True, exist_ok=True)
        timestamp = datetime.now(timezone.utc).strftime("%Y%m%d_%H%M%S_%f_UTC")
        content = self._renderer.render(result)
        counter = 0
        while True:
            suffix = f"_{counter}" if counter else ""
            path = output_dir / f"ftp_log_{timestamp}{suffix}.txt"
            try:
                fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
                break
            except FileExistsError:
                counter += 1
        with os.fdopen(fd, "w", encoding="utf-8") as log_file:
            log_file.write(content)
        return path
