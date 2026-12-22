"""Data models, enums, and static privacy-safe lookup tables for FTPS diagnostics."""

from __future__ import annotations

import ftplib
import math
from dataclasses import dataclass, field
from enum import Enum


class EncryptionMode(str, Enum):
    """Supported FTP transport encryption modes."""

    EXPLICIT_TLS_REQUIRED = "explicit_tls_required"
    EXPLICIT_TLS_IF_AVAILABLE = "explicit_tls_if_available"
    NONE = "none"


class TLSRequiredError(ftplib.Error):
    """Raised when the server does not support the required explicit TLS upgrade."""


class ConfigValidationError(ValueError):
    """Raised when connection configuration fails validation (never echoes secrets)."""


STAGES: dict[str, str] = {
    "initialize": "Preparation",
    "dns_resolution": "DNS resolution",
    "connect": "Connection",
    "tls_negotiation": "TLS negotiation",
    "authenticate": "Authentication",
    "data_protection": "Data-channel protection",
    "change_directory": "Directory selection",
    "directory_listing": "Directory access",
    "disconnect": "Disconnect",
    "quit": "FTP logout",
    "complete": "Completed",
}

ERROR_MESSAGES: dict[str, str] = {
    "TLS_REQUIRED": "The server does not support the required explicit TLS upgrade.",
    "TLS_CONFIGURATION_ERROR": "TLS could not be configured. Check the CA file if supplied.",
    "TLS_CERTIFICATE_ERROR": "The server certificate could not be verified.",
    "TLS_HANDSHAKE_FAILED": "TLS negotiation failed. No unencrypted retry was attempted.",
    "AUTHENTICATION_FAILED": "The server rejected authentication.",
    "DNS_ERROR": "The server name could not be resolved.",
    "TIMEOUT": "A connection or protocol operation timed out.",
    "CONNECTION_REFUSED": "The server refused the connection.",
    "TLS_NEGOTIATION_FAILED": "The server rejected the TLS upgrade. No login was attempted.",
    "FTP_ERROR": "The server rejected a protocol operation.",
    "CONNECTION_FAILED": "The network connection failed or was closed.",
    "DISCONNECT_FAILED": "The connection could not be closed cleanly.",
    "CHECK_FAILED": "The connection check could not be completed.",
}

ENCRYPTION_LABELS: dict[str, str] = {
    EncryptionMode.EXPLICIT_TLS_REQUIRED.value: "FTPES - explicit TLS required",
    EncryptionMode.EXPLICIT_TLS_IF_AVAILABLE.value: (
        "Explicit TLS if available (unencrypted fallback allowed)"
    ),
    EncryptionMode.NONE.value: "Unencrypted FTP",
}

FTP_COMMANDS: frozenset[str] = frozenset(
    {"AUTH", "USER", "PASS", "ACCT", "PBSZ", "PROT", "CWD", "TYPE", "PASV", "EPSV", "LIST", "QUIT"}
)


@dataclass(frozen=True)
class ConnectionConfig:
    """Validated configuration for an FTP/FTPES connectivity probe."""

    host: str
    username: str | None = None
    password: str = field(default="", repr=False)
    port: int = 21
    timeout_seconds: float = 10.0
    encryption: EncryptionMode | str = EncryptionMode.EXPLICIT_TLS_REQUIRED
    ca_file: str | None = None
    directory: str | None = None
    list_directory: bool = False
    verbose: bool = False
    public_ip: bool = False

    def __post_init__(self) -> None:
        if isinstance(self.encryption, str) and not isinstance(self.encryption, EncryptionMode):
            object.__setattr__(self, "encryption", EncryptionMode(self.encryption))

    @property
    def encryption_value(self) -> str:
        return (
            self.encryption.value
            if isinstance(self.encryption, EncryptionMode)
            else str(self.encryption)
        )

    def validate(self) -> None:
        """Validate configuration without echoing sensitive values in error messages."""
        if not 1 <= self.port <= 65535:
            raise ConfigValidationError("--port must be between 1 and 65535")
        if not math.isfinite(self.timeout_seconds) or not 1 <= self.timeout_seconds <= 30:
            raise ConfigValidationError("--timeout must be a number from 1 to 30")
        if (self.list_directory or self.directory is not None) and not self.username:
            raise ConfigValidationError("--list and --directory require --user")
        if self.ca_file is not None and self.encryption == EncryptionMode.NONE:
            raise ConfigValidationError("--ca-file requires TLS encryption")
        if not self.host or any(c.isspace() or c in "/@?#\x00" for c in self.host):
            raise ConfigValidationError("Use a hostname or IP address, not a URL")
        if self.username is not None and not self.username.strip():
            raise ConfigValidationError("--user must not be empty")
        for attr in ("host", "username", "password", "directory"):
            value = getattr(self, attr)
            if value is not None and any(c in value for c in "\r\n\x00"):
                raise ConfigValidationError("An argument contains an invalid control character")
