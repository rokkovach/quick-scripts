"""Base classes and shared registry for JSON processors."""

from __future__ import annotations

import csv
import json
from abc import ABC, abstractmethod
from typing import Any, TextIO

from quick_scripts.core.registry import Registry

processor_registry: Registry[BaseProcessor] = Registry()


class BaseProcessor(ABC):
    """Abstract base class for transforming parsed JSON and writing the output."""

    extension: str = ".json"

    @abstractmethod
    def process(self, data: Any) -> Any:
        """Transform parsed JSON data into an output structure."""

    def write(self, result: Any, output_file: TextIO) -> None:
        """Serialize the processed result to `output_file`."""
        json.dump(result, output_file, indent=2, ensure_ascii=False)
        output_file.write("\n")


class CsvProcessor(BaseProcessor):
    """Base class for processors that produce `(fieldnames, rows)` CSV output."""

    extension: str = ".csv"

    def write(
        self,
        result: tuple[list[str], list[dict[str, Any]]],
        output_file: TextIO,
    ) -> None:
        fieldnames, rows = result
        writer = csv.DictWriter(output_file, fieldnames=fieldnames)
        writer.writeheader()
        writer.writerows(rows)


def extract_result_records(data: Any) -> list[dict[str, Any]]:
    """Validate and return the list of object records under `data['result']`."""
    if not isinstance(data, dict) or not isinstance(data.get("result"), list):
        raise ValueError("Expected a JSON object with a 'result' array.")

    records = data["result"]
    if any(not isinstance(item, dict) for item in records):
        raise ValueError("Expected 'result' to be an array of objects.")
    return records
