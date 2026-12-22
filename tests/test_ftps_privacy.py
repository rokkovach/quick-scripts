"""Privacy regression and unit tests for the FTPS diagnostics package.

No external network requests are made.
"""

from __future__ import annotations

import ftplib
import io
import json
import socket
import ssl
import stat
from pathlib import Path
from unittest.mock import Mock, patch

import pytest
from typer.testing import CliRunner

from quick_scripts.cli import app
from quick_scripts.ftps import (
    ConnectionConfig,
    DiagnosticFTP,
    DiagnosticsLogger,
    EncryptionMode,
    ErrorClassifier,
    FTPConnectionClient,
    FTPProbeService,
    ReportRenderer,
    ReportWriter,
    TLSRequiredError,
)
from quick_scripts.ftps.models import ConfigValidationError

PRIVATE = (
    "private-user private-password private.internal 10.12.13.14 "
    "/home/private-user/confidential.txt"
)

runner = CliRunner()


def _config(**kwargs) -> ConnectionConfig:
    return ConnectionConfig(
        host="private.internal",
        username="private-user",
        password="private-password",
        **kwargs,
    )


def _assert_private_data_absent(value: object) -> None:
    text = value if isinstance(value, str) else json.dumps(value)
    for marker in PRIVATE.split():
        assert marker not in text
    for marker in (
        "Traceback (most recent call last)",
        "exception_type",
        "exception_message",
        "traceback",
    ):
        assert marker not in text


def _failed_probe(
    error: Exception, stage: str = "authenticate", verbose: bool = False
) -> dict:
    client = Mock(stage=stage)
    client.connect.side_effect = error
    service = FTPProbeService(client_factory=lambda _cfg, _diag: client)
    return service.probe(_config(verbose=verbose))


def test_only_allowlisted_event_fields_are_recorded() -> None:
    stderr = io.StringIO()
    diagnostics = DiagnosticsLogger(_config(verbose=True), stream=stderr)
    for event in ("environment", "configuration", "socket", "public_ip", "exception", "new_event"):
        diagnostics.log(event, secret=PRIVATE, traceback=PRIVATE)
    diagnostics.log("stage", name="authenticate", secret=PRIVATE)
    diagnostics.log("ftp_send", command="USER", argument=PRIVATE)
    diagnostics.log("ftp_send", command="USER " + PRIVATE)
    diagnostics.log("ftp_receive", code="530", reply=PRIVATE)
    diagnostics.log("ftp_receive", code=PRIVATE)
    diagnostics.log("tls", version="TLSv1.3", certificate=PRIVATE, server_hostname=PRIVATE)

    assert len(diagnostics.events) == 4
    _assert_private_data_absent(diagnostics.events)
    _assert_private_data_absent(stderr.getvalue())


def test_raw_server_reply_is_never_retained() -> None:
    transport = DiagnosticFTP()
    transport.diagnostics = DiagnosticsLogger(_config())
    transport.file = io.StringIO("530 " + PRIVATE + "\r\n")
    assert transport.getline() == "530 " + PRIVATE
    assert transport.diagnostics.events[0]["code"] == "530"
    _assert_private_data_absent(transport.diagnostics.events)
    transport.close()


@pytest.mark.parametrize(
    ("error", "expected_code"),
    [
        (ftplib.error_perm("530 " + PRIVATE), "AUTHENTICATION_FAILED"),
        (ssl.SSLCertVerificationError(PRIVATE), "TLS_CERTIFICATE_ERROR"),
        (socket.gaierror(PRIVATE), "DNS_ERROR"),
        (TimeoutError(PRIVATE), "TIMEOUT"),
        (TLSRequiredError(PRIVATE), "TLS_REQUIRED"),
        (ConnectionRefusedError(PRIVATE), "CONNECTION_REFUSED"),
        (RuntimeError(PRIVATE), "CHECK_FAILED"),
    ],
)
def test_failures_have_static_summaries_not_python_errors(
    error: Exception, expected_code: str
) -> None:
    renderer = ReportRenderer()
    result = _failed_probe(error, verbose=False)
    assert result["error"]["code"] == expected_code
    _assert_private_data_absent(result)
    rendered = renderer.render(result)
    _assert_private_data_absent(rendered)
    assert type(error).__name__ not in rendered


def test_directory_contents_are_discarded() -> None:
    cfg = _config(
        encryption=EncryptionMode.NONE,
        list_directory=True,
        directory="/confidential",
    )
    client = FTPConnectionClient(cfg, DiagnosticsLogger(cfg))
    client.ftp = Mock(spec=ftplib.FTP)
    client.ftp.retrlines.side_effect = lambda _cmd, callback: callback(PRIVATE)
    with patch("quick_scripts.ftps.client.socket.getaddrinfo", return_value=[]):
        checks = client.connect()

    assert checks["data_connection_tested"] is True
    assert "directory_listing" not in checks
    _assert_private_data_absent(checks)


def test_saved_report_is_english_private_and_owner_only(tmp_path: Path) -> None:
    result = _failed_probe(ftplib.error_perm("530 " + PRIVATE))
    writer = ReportWriter()
    path = writer.write(result, tmp_path / "output")

    assert path.name.startswith("ftp_log_")
    assert stat.S_IMODE(path.stat().st_mode) == 0o600
    text = path.read_text(encoding="utf-8")
    assert "FTP / FTPES CONNECTION REPORT" in text
    assert "CONNECTION TIMELINE" in text
    assert "The server rejected authentication." in text
    _assert_private_data_absent(text)


def test_config_validation_rejects_bad_inputs() -> None:
    with pytest.raises(ConfigValidationError):
        ConnectionConfig(host="ftp://example.com").validate()
    with pytest.raises(ConfigValidationError):
        ConnectionConfig(host="example.com", port=70000).validate()
    with pytest.raises(ConfigValidationError):
        ConnectionConfig(host="example.com", timeout_seconds=99).validate()
    with pytest.raises(ConfigValidationError):
        ConnectionConfig(host="example.com", list_directory=True).validate()
    with pytest.raises(ConfigValidationError):
        ConnectionConfig(
            host="example.com", encryption=EncryptionMode.NONE, ca_file="ca.pem"
        ).validate()


def test_cli_json_omits_absolute_local_paths() -> None:
    result = _failed_probe(ftplib.error_perm("530 " + PRIVATE))
    with (
        patch.object(FTPProbeService, "probe", return_value=result),
        patch.object(
            ReportWriter,
            "write",
            return_value=Path("/home/private-user/output/ftp_log_test.txt"),
        ),
    ):
        res = runner.invoke(app, ["ftps", "private.internal", "--json", "--public-ip"])

    assert res.exit_code == 1
    payload = json.loads(res.stdout)
    assert payload["log_file"] == "output/ftp_log_test.txt"
    _assert_private_data_absent(res.output)


def test_report_write_error_does_not_expose_local_path() -> None:
    result = _failed_probe(ftplib.error_perm("530 " + PRIVATE))
    with (
        patch.object(FTPProbeService, "probe", return_value=result),
        patch.object(ReportWriter, "write", side_effect=PermissionError(PRIVATE)),
    ):
        res = runner.invoke(app, ["ftps", "private.internal", "--json"])

    assert res.exit_code == 1
    # Extract the JSON object from stdout (stderr error message may be mixed if not separated)
    json_end = res.output.rfind("}") + 1
    payload = json.loads(res.output[:json_end])
    assert payload["log_error"]["code"] == "LOG_WRITE_FAILED"
    _assert_private_data_absent(res.output)


def test_invalid_arguments_do_not_echo_values() -> None:
    res = runner.invoke(app, ["ftps", "private.internal", "--port", "private-password"])
    assert res.exit_code == 2
    _assert_private_data_absent(res.output)


def test_error_classifier_tls_initialization_error() -> None:
    code, _msg = ErrorClassifier.classify(OSError("missing ca"), "initialize")
    assert code == "TLS_CONFIGURATION_ERROR"
