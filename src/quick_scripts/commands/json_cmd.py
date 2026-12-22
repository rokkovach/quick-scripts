"""Typer sub-app for JSON batch processing, transformation, and anonymization."""

from __future__ import annotations

from pathlib import Path
from typing import Annotated

import typer

from quick_scripts.core.console import console
from quick_scripts.core.paths import PathResolver
from quick_scripts.json_tools import (
    BatchJsonRunner,
    JsonAnonymizerProcessor,
    processor_registry,
)

json_app = typer.Typer(
    help="[#39FF14]Batch-process, filter, convert, or anonymize JSON files.[/#39FF14]",
    no_args_is_help=True,
    rich_markup_mode="rich",
)


@json_app.command("list")
def list_processors() -> None:
    """List all registered JSON processors."""
    rows = []
    for item in processor_registry.items():
        instance = item.factory()
        rows.append((item.name, instance.extension, item.description))
    console.table(
        "Registered JSON Processors",
        ["Processor", "Output", "Description"],
        rows,
    )


@json_app.command("run")
def run_json_processor(
    files: Annotated[
        list[Path] | None,
        typer.Argument(
            help="Optional explicit JSON file(s). If omitted, processes all *.json in --input-dir.",
        ),
    ] = None,
    processor: Annotated[
        str,
        typer.Option(
            "--processor",
            "-p",
            help="Processor name (run `qs json list` to see all options).",
        ),
    ] = "csv",
    input_dir: Annotated[
        Path | None,
        typer.Option("--input-dir", "-i", help="Input folder (default: ./input or $QS_HOME/input)."),
    ] = None,
    output_dir: Annotated[
        Path | None,
        typer.Option(
            "--output-dir",
            "-o",
            help="Output folder (default: ./output or $QS_HOME/output).",
        ),
    ] = None,
    keep: Annotated[
        bool,
        typer.Option("--keep", "-k", help="Keep original input files instead of deleting after save."),
    ] = False,
    seed: Annotated[
        int | None,
        typer.Option("--seed", help="Optional random seed (used by the `anonymize` processor)."),
    ] = None,
) -> None:
    """Process JSON files using the selected processor and save timestamped results."""
    if processor not in processor_registry:
        available = ", ".join(processor_registry.names())
        console.error(f"Unknown processor '{processor}'. Available: {available}")
        raise typer.Exit(code=2)

    proc_instance = (
        JsonAnonymizerProcessor(seed=seed)
        if processor == "anonymize" and seed is not None
        else processor_registry.create(processor)
    )

    resolver = PathResolver()
    resolved_output = resolver.output_dir(output_dir)
    runner = BatchJsonRunner(proc_instance, keep_originals=keep)

    try:
        if files:
            summary = runner.run_files(files, resolved_output)
        else:
            resolved_input = resolver.input_dir(input_dir)
            summary = runner.run_directory(resolved_input, resolved_output)
    except (OSError, ValueError) as exc:
        console.error(str(exc))
        raise typer.Exit(code=1) from None

    if not summary.outcomes:
        target = resolver.input_dir(input_dir)
        console.warning(f"No .json files found in {target}")
        raise typer.Exit(code=0)

    rows = []
    for outcome in summary.outcomes:
        if outcome.ok and outcome.destination is not None:
            rows.append(
                (
                    outcome.source.name,
                    "[neon.success]OK[/neon.success]",
                    str(outcome.destination),
                )
            )
        else:
            rows.append(
                (
                    outcome.source.name,
                    "[neon.error]FAILED[/neon.error]",
                    outcome.error or "Unknown error",
                )
            )

    console.table(
        f"JSON Processor: {processor}",
        ["Source", "Status", "Output / Error"],
        rows,
    )

    if summary.has_failures:
        console.error(
            f"Completed with {len(summary.failed)} failure(s) and {len(summary.succeeded)} succeeded."
        )
        raise typer.Exit(code=1)

    console.success(f"Processed {len(summary.succeeded)} file(s) with '{processor}'.")
