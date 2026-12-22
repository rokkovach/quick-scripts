"""Built-in JSON-to-JSON and JSON-to-CSV processors."""

from __future__ import annotations

import json
from collections.abc import Sequence
from typing import Any

from quick_scripts.json_tools.base import (
    BaseProcessor,
    CsvProcessor,
    extract_result_records,
    processor_registry,
)


@processor_registry.register(
    "csv",
    description="Convert JSON objects/arrays into CSV rows (nested values stay JSON).",
)
class JsonToCsvProcessor(CsvProcessor):
    """One CSV row per object, with a column for every top-level key found."""

    def process(self, data: Any) -> tuple[list[str], list[dict[str, Any]]]:
        if isinstance(data, list):
            if any(not isinstance(item, dict) for item in data):
                raise ValueError("Expected a JSON array of objects.")
            records = data
        elif isinstance(data, dict) and isinstance(data.get("result"), list):
            records = extract_result_records(data)
        elif isinstance(data, dict):
            records = [data]
        else:
            raise ValueError("Expected a JSON object or an array of objects.")

        fieldnames = list(dict.fromkeys(key for record in records for key in record))
        rows = [
            {key: self._cell(value) for key, value in record.items()}
            for record in records
        ]
        return fieldnames, rows

    @staticmethod
    def _cell(value: Any) -> str:
        if value is None:
            return ""
        if isinstance(value, str):
            return value
        return json.dumps(value, ensure_ascii=False)


@processor_registry.register(
    "names",
    description='Collect "name" values from each object in a top-level array.',
)
class NameCollectorProcessor(BaseProcessor):
    """Collect top-level names, skipping objects without a name key."""

    def process(self, data: Any) -> dict[str, list[Any]]:
        if not isinstance(data, list) or any(not isinstance(item, dict) for item in data):
            raise ValueError("Expected a JSON array of objects.")
        return {"names": [item["name"] for item in data if "name" in item]}


@processor_registry.register(
    "user-fields",
    description="Keep id, email, firstName, lastName, and userRoles per user.",
)
class UserFieldFilterProcessor(BaseProcessor):
    """Keep only the requested user fields from each record in `result`."""

    DEFAULT_FIELDS: tuple[str, ...] = ("id", "email", "firstName", "lastName", "userRoles")

    def __init__(self, fields: Sequence[str] = DEFAULT_FIELDS) -> None:
        self.fields = tuple(fields)

    def process(self, data: Any) -> dict[str, list[dict[str, Any]]]:
        return {
            "result": [
                {field: item[field] for field in self.fields if field in item}
                for item in extract_result_records(data)
            ]
        }


@processor_registry.register(
    "user-roles-csv",
    description="Flatten user records and userRoles_<group> columns into CSV.",
)
class UserRolesCsvProcessor(CsvProcessor):
    """Build CSV headers and flatten each user's role groups into columns."""

    FIELDS: list[str] = ["id", "email", "firstName", "lastName"]

    def process(self, data: Any) -> tuple[list[str], list[dict[str, Any]]]:
        role_fields: set[str] = set()
        rows: list[dict[str, Any]] = []
        for index, item in enumerate(extract_result_records(data)):
            user_roles = item.get("userRoles")
            if user_roles is None:
                user_roles = {}
            if not isinstance(user_roles, dict):
                raise ValueError(f"Expected result[{index}].userRoles to be an object.")

            row = {field: item.get(field, "") for field in self.FIELDS}
            for group, roles in user_roles.items():
                if not isinstance(roles, list) or any(
                    not isinstance(role, str) for role in roles
                ):
                    raise ValueError(
                        f"Expected result[{index}].userRoles[{group!r}] "
                        "to be an array of strings."
                    )
                column = f"userRoles_{group}"
                role_fields.add(column)
                row[column] = "; ".join(roles)
            rows.append(row)

        return self.FIELDS + sorted(role_fields), rows
