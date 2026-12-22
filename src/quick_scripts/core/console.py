"""Neon green Rich console theme and structured terminal output helpers."""

from __future__ import annotations

import json
import sys
from collections.abc import Iterable, Mapping, Sequence
from typing import Any

from rich import box
from rich.console import Console
from rich.panel import Panel
from rich.table import Table
from rich.text import Text
from rich.theme import Theme

# Electric neon green palette
NEON_PRIMARY = "#39FF14"
NEON_SECONDARY = "#00E676"
NEON_MINT = "#B9F6CA"
NEON_DIM = "#2E7D32"
NEON_WARNING = "#FFEA00"
NEON_ERROR = "#FF1744"

NEON_THEME = Theme(
    {
        "neon": f"bold {NEON_PRIMARY}",
        "neon.accent": NEON_SECONDARY,
        "neon.border": NEON_PRIMARY,
        "neon.label": f"bold {NEON_MINT}",
        "neon.muted": NEON_DIM,
        "neon.success": f"bold {NEON_PRIMARY}",
        "neon.info": NEON_SECONDARY,
        "neon.warning": f"bold {NEON_WARNING}",
        "neon.error": f"bold {NEON_ERROR}",
    }
)


class NeonConsole:
    """Wrapper around Rich stdout/stderr consoles with a neon green aesthetic."""

    def __init__(
        self,
        *,
        stdout: Console | None = None,
        stderr: Console | None = None,
        no_color: bool = False,
    ) -> None:
        self.stdout = stdout or Console(theme=NEON_THEME, no_color=no_color, highlight=False)
        self.stderr = stderr or Console(
            theme=NEON_THEME, stderr=True, no_color=no_color, highlight=False
        )

    def header(self, title: str, subtitle: str | None = None, *, err: bool = False) -> None:
        """Render a neon-bordered banner header."""
        target = self.stderr if err else self.stdout
        body = Text(title, style="neon")
        if subtitle:
            body.append("\n")
            body.append(subtitle, style="neon.label")
        panel = Panel(
            body,
            border_style="neon.border",
            box=box.ROUNDED,
            padding=(0, 2),
        )
        target.print(panel)

    def success(self, message: str, *, err: bool = False) -> None:
        target = self.stderr if err else self.stdout
        target.print(f"[neon.success]✔[/neon.success] [neon]{message}[/neon]")

    def info(self, message: str, *, err: bool = False) -> None:
        target = self.stderr if err else self.stdout
        target.print(f"[neon.accent]▸[/neon.accent] {message}")

    def warning(self, message: str, *, err: bool = False) -> None:
        target = self.stderr if err else self.stdout
        target.print(f"[neon.warning]▲[/neon.warning] [neon.warning]{message}[/neon.warning]")

    def error(self, message: str, *, err: bool = True) -> None:
        target = self.stderr if err else self.stdout
        target.print(f"[neon.error]✖[/neon.error] [neon.error]{message}[/neon.error]")

    def kv_panel(
        self,
        title: str,
        items: Sequence[tuple[str, str]],
        *,
        border_style: str = "neon.border",
        err: bool = False,
    ) -> None:
        """Render key-value pairs inside a sleek neon-bordered panel."""
        target = self.stderr if err else self.stdout
        grid = Table.grid(padding=(0, 2))
        grid.add_column(style="neon.label", no_wrap=True)
        grid.add_column(style="white")
        for label, value in items:
            grid.add_row(label, value)
        target.print(
            Panel(
                grid,
                title=f"[neon]{title}[/neon]",
                title_align="left",
                border_style=border_style,
                box=box.ROUNDED,
                padding=(0, 1),
            )
        )

    def table(
        self,
        title: str,
        columns: Sequence[str],
        rows: Iterable[Sequence[str]],
        *,
        err: bool = False,
    ) -> None:
        """Render a neon-styled data table."""
        target = self.stderr if err else self.stdout
        table = Table(
            title=f"[neon]{title}[/neon]",
            box=box.ROUNDED,
            border_style="neon.border",
            header_style="neon",
            title_justify="left",
        )
        for index, col in enumerate(columns):
            table.add_column(col, style="neon.label" if index == 0 else "white")
        for row in rows:
            table.add_row(*row)
        target.print(table)

    def print_json(self, payload: Mapping[str, Any] | list[Any]) -> None:
        """Emit clean, machine-readable JSON to stdout without ANSI codes."""
        sys.stdout.write(json.dumps(payload, indent=2, ensure_ascii=False) + "\n")
        sys.stdout.flush()


console = NeonConsole()
