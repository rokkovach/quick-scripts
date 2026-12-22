"""Typer command for privacy-filtered FTP / FTPES connectivity diagnostics."""

from __future__ import annotations

import getpass
import os
import sys
from pathlib import Path
from typing import Annotated, Any

import typer
from typer.core import TyperCommand

from quick_scripts.core.console import console
from quick_scripts.core.paths import PathResolver
from quick_scripts.ftps import (
    ConnectionConfig,
    EncryptionMode,
    ERROR_MESSAGES,
    FTPProbeService,
    ReportRenderer,
    ReportWriter,
    STAGES,
)
from quick_scripts.ftps.models import ConfigValidationError

_STATIC_USAGE_ERROR = (
    "Invalid arguments. Use --help for options; check port, timeout, and required flags."
)


class PrivateTyperCommand(TyperCommand):
    """Typer command that never echoes raw CLI argument values on usage errors."""

    def parse_args(self, ctx: Any, args: list[str]) -> list[str]:
        try:
            return super().parse_args(ctx, args)
        except Exception as exc:
            if getattr(exc, "exit_code", None) == 2:
                console.error(_STATIC_USAGE_ERROR, err=True)
                ctx.exit(2)
            raise


def _resolve_password(
    username: str | None,
    password_flag: str | None,
) -> str:
    if not username:
        return ""
    password = (
        password_flag
        if password_flag is not None
        else os.environ.get("FTP_PASSWORD")
    )
    if password is None:
        if not sys.stdin.isatty():
            raise ConfigValidationError(
                "Use --password or FTP_PASSWORD when running non-interactively"
            )
        password = getpass.getpass("FTP password: ", stream=sys.stderr)
    if any(c in password for c in "\r\n\x00"):
        raise ConfigValidationError("The password contains an invalid control character")
    return password


def _render_terminal_summary(result: dict[str, Any], renderer: ReportRenderer) -> None:
    is_ok = bool(result["success"])
    err = not is_ok

    if is_ok:
        rows = [
            ("Status", f"[neon.success]PASSED[/neon.success] ({result['elapsed_ms']} ms)"),
            ("Stage", STAGES[result["stage"]]),
            ("Port", str(result["destination"]["port"])),
            ("TLS", str(result.get("checks", {}).get("tls_version") or "Not enabled")),
            ("Report", result["log_file"]),
        ]
        console.kv_panel("FTPS Connection Check", rows, border_style="neon.border", err=err)
    else:
        code = result["error"]["code"]
        rows = [
            ("Status", f"[neon.error]FAILED[/neon.error] [{code}]"),
            ("Stage", STAGES[result["stage"]]),
            ("Summary", ERROR_MESSAGES[code]),
            ("Report", result["log_file"]),
        ]
        console.kv_panel("FTPS Connection Check", rows, border_style="neon.error", err=err)

    for warning in renderer.warnings_for(result):
        console.warning(warning, err=err)


def run_ftps_check(
    host: Annotated[
        str,
        typer.Argument(help="Server hostname or IP address (without ftp://)."),
    ],
    port: Annotated[
        int,
        typer.Option("--port", help="FTP port (1-65535)."),
    ] = 21,
    user: Annotated[
        str | None,
        typer.Option("--user", "--username", help="Username; omit to skip authentication."),
    ] = None,
    password: Annotated[
        str | None,
        typer.Option(
            "--password",
            help="Password; overrides FTP_PASSWORD and the prompt.",
        ),
    ] = None,
    timeout: Annotated[
        float,
        typer.Option(
            "--timeout",
            "--timeout-seconds",
            help="Timeout per socket operation, 1-30 seconds.",
        ),
    ] = 10.0,
    encryption: Annotated[
        EncryptionMode,
        typer.Option("--encryption", help="Encryption mode."),
    ] = EncryptionMode.EXPLICIT_TLS_REQUIRED,
    ca_file: Annotated[
        str | None,
        typer.Option("--ca-file", help="PEM CA bundle for server certificate verification."),
    ] = None,
    list_directory: Annotated[
        bool,
        typer.Option(
            "--list",
            help="Test a passive data connection; directory contents are discarded.",
        ),
    ] = False,
    directory: Annotated[
        str | None,
        typer.Option("--directory", help="Remote directory to select after login (not logged)."),
    ] = None,
    output_dir: Annotated[
        Path | None,
        typer.Option("--output-dir", help="Folder for saved reports (default: ./output)."),
    ] = None,
    json_output: Annotated[
        bool,
        typer.Option("--json", help="Print privacy-filtered JSON with the report location."),
    ] = False,
    verbose: Annotated[
        bool,
        typer.Option("--verbose", help="Also print privacy-filtered progress to stderr."),
    ] = False,
    quiet: Annotated[
        bool,
        typer.Option("--quiet", help="Show only the summary (default)."),
    ] = False,
    public_ip: Annotated[
        bool,
        typer.Option(
            "--public-ip",
            hidden=True,
            help="Deprecated: ignored; public-IP lookup is disabled for privacy.",
        ),
    ] = False,
) -> None:
    """Check FTP / FTPES connectivity and save a privacy-filtered English report."""
    if verbose and quiet:
        console.error(_STATIC_USAGE_ERROR, err=True)
        raise typer.Exit(code=2)
    if password is not None and not user:
        console.error(_STATIC_USAGE_ERROR, err=True)
        raise typer.Exit(code=2)

    try:
        resolved_password = _resolve_password(user, password)
        config = ConnectionConfig(
            host=host,
            username=user,
            password=resolved_password,
            port=port,
            timeout_seconds=timeout,
            encryption=encryption,
            ca_file=ca_file,
            directory=directory,
            list_directory=list_directory,
            verbose=verbose,
            public_ip=public_ip,
        )
        config.validate()
    except ConfigValidationError:
        console.error(_STATIC_USAGE_ERROR, err=True)
        raise typer.Exit(code=2) from None
    except EOFError:
        console.error("The FTP password could not be read.", err=True)
        raise typer.Exit(code=1) from None
    except KeyboardInterrupt:
        console.warning("Cancelled.", err=True)
        raise typer.Exit(code=130) from None

    service = FTPProbeService()
    renderer = ReportRenderer()
    writer = ReportWriter(renderer=renderer)
    target_output_dir = PathResolver().output_dir(output_dir)

    try:
        result = service.probe(config)
        try:
            saved_path = writer.write(result, target_output_dir)
            # Never expose the local user's home directory in terminal or JSON output.
            result["log_file"] = str(Path("output") / saved_path.name)
        except OSError:
            if json_output:
                result["log_error"] = {
                    "code": "LOG_WRITE_FAILED",
                    "message": "The report could not be saved.",
                }
                console.print_json(result)
            console.error(
                "The report could not be saved. Check write access to the output folder.",
                err=True,
            )
            raise typer.Exit(code=1) from None

        if json_output:
            console.print_json(result)
        else:
            _render_terminal_summary(result, renderer)

        raise typer.Exit(code=0 if result["success"] else 1)
    except typer.Exit:
        raise
    except KeyboardInterrupt:
        console.warning("Cancelled.", err=True)
        raise typer.Exit(code=130) from None
    except Exception:
        console.error(
            "The check could not be completed. No technical error details were recorded.",
            err=True,
        )
        raise typer.Exit(code=1) from None


def register_ftps_command(app: typer.Typer) -> None:
    """Register the `ftps` command with privacy-safe argument error handling."""
    app.command(
        name="ftps",
        cls=PrivateTyperCommand,
        help="[#39FF14]Probe FTP / FTPES connectivity with privacy-filtered reporting.[/#39FF14]",
    )(run_ftps_check)
