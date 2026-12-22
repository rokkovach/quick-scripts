"""FTP/FTPES connection client, error classifier, and probe orchestration service."""

from __future__ import annotations

import ftplib
import socket
import ssl
import time
from typing import Any

from quick_scripts.ftps.diagnostics import DiagnosticsLogger
from quick_scripts.ftps.models import ConnectionConfig, EncryptionMode, TLSRequiredError


class FTPDiagnosticsMixin:
    """Trace ftplib operations without enabling its unfiltered stdout debugging."""

    diagnostics: DiagnosticsLogger

    def putcmd(self, line: str) -> None:
        command = line.partition(" ")[0].upper()
        self.diagnostics.log("ftp_send", command=command)
        super().putcmd(line)  # type: ignore[misc]

    def getline(self) -> str:
        line: str = super().getline()  # type: ignore[misc]
        self.diagnostics.log("ftp_receive", code=line[:3])
        return line

    def ntransfercmd(self, *args: Any, **kwargs: Any) -> tuple[socket.socket, int | None]:
        sock, size = super().ntransfercmd(*args, **kwargs)  # type: ignore[misc]
        if isinstance(sock, ssl.SSLSocket):
            self.diagnostics.tls_info(sock, "data")
        return sock, size


class DiagnosticFTP(FTPDiagnosticsMixin, ftplib.FTP):
    """Plaintext FTP transport with privacy-safe diagnostics."""


class DiagnosticFTP_TLS(FTPDiagnosticsMixin, ftplib.FTP_TLS):
    """Explicit-TLS FTP transport with privacy-safe diagnostics."""


class ErrorClassifier:
    """Map low-level network/TLS/FTP exceptions to static, privacy-safe error codes."""

    @staticmethod
    def classify(exc: Exception, stage: str) -> tuple[str, str]:
        if isinstance(exc, TLSRequiredError):
            return (
                "TLS_REQUIRED",
                "The FTP server does not support the required explicit TLS upgrade.",
            )
        if stage == "initialize" and isinstance(exc, (OSError, ValueError)):
            return (
                "TLS_CONFIGURATION_ERROR",
                "Could not initialize TLS; check the CA file if supplied.",
            )
        if isinstance(exc, ssl.SSLCertVerificationError):
            return (
                "TLS_CERTIFICATE_ERROR",
                "The FTP server TLS certificate could not be verified.",
            )
        if isinstance(exc, ssl.SSLError):
            return (
                "TLS_HANDSHAKE_FAILED",
                "The FTP TLS handshake failed; no plaintext retry was attempted.",
            )
        if isinstance(exc, ftplib.error_perm) and str(exc).startswith("530"):
            return "AUTHENTICATION_FAILED", "The server rejected the login."
        if isinstance(exc, socket.gaierror):
            return "DNS_ERROR", "The server hostname could not be resolved."
        if isinstance(exc, TimeoutError):
            return "TIMEOUT", "The connection or protocol operation timed out."
        if isinstance(exc, ConnectionRefusedError):
            return "CONNECTION_REFUSED", "The server refused the connection."
        if isinstance(exc, ftplib.Error) and stage == "tls_negotiation":
            return (
                "TLS_NEGOTIATION_FAILED",
                "The FTP server rejected the TLS upgrade; no login was attempted.",
            )
        if isinstance(exc, ftplib.Error):
            return "FTP_ERROR", "The FTP server rejected a protocol operation."
        if isinstance(exc, (OSError, EOFError)):
            return (
                "CONNECTION_FAILED",
                "A network connection failed or was closed by the server.",
            )
        return "CHECK_FAILED", "The connection check could not be completed."


class FTPConnectionClient:
    """Manage a single FTP/FTPES diagnostic session."""

    def __init__(self, config: ConnectionConfig, diagnostics: DiagnosticsLogger) -> None:
        self.config = config
        self.diagnostics = diagnostics
        self.ftp: DiagnosticFTP | DiagnosticFTP_TLS = self._build_transport(config)
        self.ftp.diagnostics = diagnostics
        self.tls_enabled = False
        self.safe_to_quit = True
        self._stage = "initialize"
        self.stage = "connect"

    @staticmethod
    def _build_transport(config: ConnectionConfig) -> DiagnosticFTP | DiagnosticFTP_TLS:
        if config.encryption == EncryptionMode.NONE:
            return DiagnosticFTP()
        context = ssl.create_default_context()
        context.minimum_version = ssl.TLSVersion.TLSv1_2
        if config.ca_file is not None:
            context.load_verify_locations(cafile=config.ca_file)
        return DiagnosticFTP_TLS(context=context)

    @property
    def stage(self) -> str:
        return self._stage

    @stage.setter
    def stage(self, value: str) -> None:
        self._stage = value
        self.diagnostics.log("stage", name=value)

    def connect(self) -> dict[str, Any]:
        cfg = self.config
        self.stage = "dns_resolution"
        socket.getaddrinfo(cfg.host, cfg.port, type=socket.SOCK_STREAM)
        self.stage = "connect"
        self.ftp.connect(cfg.host, cfg.port, timeout=cfg.timeout_seconds)

        if isinstance(self.ftp, ftplib.FTP_TLS):
            self._negotiate_tls()

        checks: dict[str, Any] = {
            "connected": True,
            "authenticated": False,
            "tls_enabled": self.tls_enabled,
            "tls_version": (
                self.ftp.sock.version()
                if self.tls_enabled and isinstance(self.ftp.sock, ssl.SSLSocket)
                else None
            ),
            "tls_certificate_verified": self.tls_enabled,
            "ftp_data_protection": "not_tested",
        }

        if cfg.username is not None:
            self._authenticate_and_verify(checks)
        return checks

    def _negotiate_tls(self) -> None:
        assert isinstance(self.ftp, ftplib.FTP_TLS)
        self.stage = "tls_negotiation"
        # Once AUTH is accepted, handshake failure leaves the channel unusable.
        self.safe_to_quit = False
        try:
            self.ftp.auth()
        except ftplib.error_perm as exc:
            self.safe_to_quit = True
            if str(exc)[:3] not in {"500", "502", "504"}:
                raise
            if self.config.encryption == EncryptionMode.EXPLICIT_TLS_REQUIRED:
                raise TLSRequiredError("Explicit FTP TLS is not supported.") from None
            self.diagnostics.log("plaintext_fallback")
        else:
            self.tls_enabled = True
            self.safe_to_quit = True
            if isinstance(self.ftp.sock, ssl.SSLSocket):
                self.diagnostics.tls_info(self.ftp.sock, "control")

    def _authenticate_and_verify(self, checks: dict[str, Any]) -> None:
        cfg = self.config
        assert cfg.username is not None
        self.stage = "authenticate"
        if isinstance(self.ftp, ftplib.FTP_TLS):
            # AUTH was already attempted; don't repeat it after a permitted fallback.
            self.ftp.login(cfg.username, cfg.password, secure=False)
        else:
            self.ftp.login(cfg.username, cfg.password)
        checks["authenticated"] = True

        if self.tls_enabled and isinstance(self.ftp, ftplib.FTP_TLS):
            self.stage = "data_protection"
            self.ftp.prot_p()
        checks["ftp_data_protection"] = "private" if self.tls_enabled else "clear"

        if cfg.directory is not None:
            self.stage = "change_directory"
            self.ftp.cwd(cfg.directory)
        if cfg.list_directory:
            self.stage = "directory_listing"
            self.ftp.retrlines("LIST", lambda _line: None)
            checks["data_connection_tested"] = True

    def close(self) -> None:
        self.diagnostics.log("disconnect", safe_to_quit=self.safe_to_quit)
        try:
            if self.ftp.sock is not None and self.safe_to_quit:
                try:
                    self.ftp.quit()
                except Exception:
                    self.diagnostics.log("check_issue", stage="quit", code="DISCONNECT_FAILED")
        finally:
            self.ftp.close()
            self.diagnostics.log("socket_closed", channel="control")


class FTPProbeService:
    """High-level service that runs a complete connectivity probe and returns a safe dict."""

    def __init__(
        self,
        client_factory: type[FTPConnectionClient] = FTPConnectionClient,
        classifier: ErrorClassifier | None = None,
    ) -> None:
        self._client_factory = client_factory
        self._classifier = classifier or ErrorClassifier()

    def probe(self, config: ConnectionConfig) -> dict[str, Any]:
        started = time.monotonic()
        diagnostics = DiagnosticsLogger(config)
        client: FTPConnectionClient | None = None
        result: dict[str, Any] = {
            "success": False,
            "destination": {
                "port": config.port,
                "type": "ftp",
                "encryption": config.encryption_value,
            },
        }
        try:
            client = self._client_factory(config, diagnostics)
            result["checks"] = client.connect()
            result["success"] = True
            result["stage"] = "complete"
            result["message"] = (
                "Connected, authenticated, and closed the connection."
                if config.username is not None
                else "Connection probe completed; login was not tested."
            )
            if not result["checks"]["tls_enabled"]:
                result["warnings"] = [
                    "FTP connected without TLS; credentials were sent without encryption."
                    if config.username is not None
                    else "FTP connected without TLS."
                ]
        except Exception as exc:
            stage = client.stage if client is not None else "initialize"
            code, message = self._classifier.classify(exc, stage)
            result["stage"] = stage
            result["error"] = {"code": code, "message": message}
            diagnostics.log("check_issue", code=code, stage=stage)
        finally:
            try:
                if client is not None:
                    client.close()
            except Exception:
                diagnostics.log("check_issue", code="DISCONNECT_FAILED", stage="disconnect")
                if result["success"]:
                    result["success"] = False
                    result.pop("message", None)
                    result["stage"] = "disconnect"
                    result["error"] = {
                        "code": "DISCONNECT_FAILED",
                        "message": "The client could not close cleanly.",
                    }

        result["elapsed_ms"] = round((time.monotonic() - started) * 1000)
        diagnostics.log(
            "complete",
            success=result["success"],
            elapsed_total_ms=result["elapsed_ms"],
        )
        result["diagnostics"] = diagnostics.events
        return result
