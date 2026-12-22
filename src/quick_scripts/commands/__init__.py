"""CLI command registration for Quick Scripts.

To add a new tool:
    1. Create a module under `quick_scripts/commands/`.
    2. Register it in `register_commands` below.
"""

from __future__ import annotations

import typer

from quick_scripts.commands.ftps import register_ftps_command
from quick_scripts.commands.json_cmd import json_app


def register_commands(app: typer.Typer) -> None:
    """Attach all subcommands and sub-apps to the root Typer application."""
    register_ftps_command(app)
    app.add_typer(
        json_app,
        name="json",
        help="[#39FF14]Process, filter, convert, or anonymize JSON files.[/#39FF14]",
    )
