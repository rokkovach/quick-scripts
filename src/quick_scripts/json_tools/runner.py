"""Batch file runner for JSON processors with atomic exclusive output writes."""

from __future__ import annotations

import json
import time
from collections.abc import Sequence
from dataclasses import dataclass, field
from pathlib import Path

from quick_scripts.json_tools.base import BaseProcessor


@dataclass(frozen=True)
class FileOutcome:
    """Result of processing a single JSON file."""

    source: Path
    destination: Path | None = None
    error: str | None = None

    @property
    def ok(self) -> bool:
        return self.error is None


@dataclass
class BatchSummary:
    """Aggregated results for a batch JSON processing run."""

    outcomes: list[FileOutcome] = field(default_factory=list)

    @property
    def succeeded(self) -> list[FileOutcome]:
        return [o for o in self.outcomes if o.ok]

    @property
    def failed(self) -> list[FileOutcome]:
        return [o for o in self.outcomes if not o.ok]

    @property
    def has_failures(self) -> bool:
        return bool(self.failed)


class BatchJsonRunner:
    """Process one or more JSON files safely into an output directory."""

    def __init__(self, processor: BaseProcessor, *, keep_originals: bool = False) -> None:
        self.processor = processor
        self.keep_originals = keep_originals

    def process_file(self, source: Path, output_dir: Path) -> Path:
        """Process a single JSON file and save atomically without overwriting."""
        with source.open(encoding="utf-8") as input_file:
            data = json.load(input_file)

        result = self.processor.process(data)
        output_dir.mkdir(parents=True, exist_ok=True)
        timestamp = int(time.time())
        destination = output_dir / f"{source.stem}_{timestamp}{self.processor.extension}"

        counter = 1
        while True:
            try:
                output_file = destination.open("x", encoding="utf-8", newline="")
                break
            except FileExistsError:
                destination = (
                    output_dir
                    / f"{source.stem}_{timestamp}_{counter}{self.processor.extension}"
                )
                counter += 1

        try:
            with output_file:
                self.processor.write(result, output_file)
        except Exception:
            destination.unlink(missing_ok=True)
            raise

        if not self.keep_originals:
            source.unlink()
        return destination

    def run_files(self, sources: Sequence[Path], output_dir: Path) -> BatchSummary:
        """Run the processor across an explicit sequence of files."""
        summary = BatchSummary()
        output_dir.mkdir(parents=True, exist_ok=True)
        for source in sources:
            try:
                destination = self.process_file(source, output_dir)
            except Exception as exc:
                summary.outcomes.append(FileOutcome(source=source, error=str(exc)))
            else:
                summary.outcomes.append(
                    FileOutcome(source=source, destination=destination)
                )
        return summary

    def run_directory(self, input_dir: Path, output_dir: Path) -> BatchSummary:
        """Discover `*.json` in `input_dir` and process them into `output_dir`."""
        resolved_in = input_dir.resolve()
        resolved_out = output_dir.resolve()
        if resolved_in == resolved_out:
            raise ValueError("Input and output folders must be different.")

        resolved_in.mkdir(parents=True, exist_ok=True)
        resolved_out.mkdir(parents=True, exist_ok=True)
        sources = sorted(path for path in resolved_in.glob("*.json") if path.is_file())
        return self.run_files(sources, resolved_out)
