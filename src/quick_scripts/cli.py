"""Top-level Typer application entrypoint for Quick Scripts (`qs`)."""

from __future__ import annotations

from typing import Annotated

import typer

from quick_scripts import __version__
from quick_scripts.commands import register_commands
from quick_scripts.core.console import console

app = typer.Typer(
    name="qs",
    help=(
        "[bold #39FF14]⚡ Quick Scripts[/bold #39FF14] — "
        "[#B9F6CA]Extensible developer helper CLI toolkit.[/#B9F6CA]"
    ),
    no_args_is_help=True,
    rich_markup_mode="rich",
    pretty_exceptions_enable=False,
)


def _version_callback(value: bool) -> None:
    if value:
        console.header("⚡ Quick Scripts", f"Version {__version__}")
        raise typer.Exit()


@app.callback()
def root_callback(
    version: Annotated[
        bool,
        typer.Option(
            "--version",
            "-V",
            callback=_version_callback,
            is_eager=True,
            help="Show the CLI version and exit.",
        ),
    ] = False,
) -> None:
    """Quick Scripts root command."""


register_commands(app)


def main() -> None:
    """Console script entrypoint."""
    app()


if __name__ == "__main__":
    main()
