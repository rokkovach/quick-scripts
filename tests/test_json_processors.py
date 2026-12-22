"""Unit tests for all built-in JSON processors and anonymizer."""

from __future__ import annotations

import io
import json
import uuid

import pytest

from quick_scripts.json_tools import (
    JsonAnonymizerProcessor,
    JsonToCsvProcessor,
    NameCollectorProcessor,
    UserFieldFilterProcessor,
    UserRolesCsvProcessor,
    is_date_key,
    processor_registry,
)


def test_all_builtin_processors_are_registered() -> None:
    names = set(processor_registry.names())
    assert {"csv", "anonymize", "names", "user-fields", "user-roles-csv"}.issubset(names)


def test_json_to_csv_handles_array_result_and_single_object() -> None:
    proc = JsonToCsvProcessor()
    fieldnames, rows = proc.process(
        [
            {"id": 1, "name": "Alice", "meta": {"admin": True}, "empty": None},
            {"id": 2, "extra": [1, 2]},
        ]
    )
    assert fieldnames == ["id", "name", "meta", "empty", "extra"]
    assert rows[0]["meta"] == '{"admin": true}'
    assert rows[0]["empty"] == ""
    assert rows[1]["extra"] == "[1, 2]"

    buf = io.StringIO()
    proc.write((fieldnames, rows), buf)
    lines = buf.getvalue().splitlines()
    assert lines[0] == "id,name,meta,empty,extra"

    # Single object support
    fn_single, rows_single = proc.process({"a": "hello", "b": 42})
    assert fn_single == ["a", "b"]
    assert rows_single == [{"a": "hello", "b": "42"}]

    # Wrapped result array support
    fn_res, rows_res = proc.process({"result": [{"k": "v"}]})
    assert fn_res == ["k"]
    assert rows_res == [{"k": "v"}]


def test_name_collector() -> None:
    proc = NameCollectorProcessor()
    out = proc.process([{"name": "Alpha"}, {"other": 1}, {"name": "Beta"}])
    assert out == {"names": ["Alpha", "Beta"]}

    with pytest.raises(ValueError, match="array of objects"):
        proc.process({"not": "a list"})


def test_user_field_filter() -> None:
    proc = UserFieldFilterProcessor()
    data = {
        "result": [
            {
                "id": "u1",
                "email": "a@example.com",
                "firstName": "Ada",
                "lastName": "Lovelace",
                "userRoles": {"app": ["admin"]},
                "secretToken": "should-be-dropped",
            }
        ]
    }
    filtered = proc.process(data)
    assert filtered["result"] == [
        {
            "id": "u1",
            "email": "a@example.com",
            "firstName": "Ada",
            "lastName": "Lovelace",
            "userRoles": {"app": ["admin"]},
        }
    ]


def test_user_roles_csv() -> None:
    proc = UserRolesCsvProcessor()
    data = {
        "result": [
            {
                "id": "1",
                "email": "a@example.com",
                "firstName": "Ada",
                "lastName": "L",
                "userRoles": {"billing": ["viewer", "editor"], "core": ["admin"]},
            },
            {
                "id": "2",
                "email": "b@example.com",
                "firstName": "Bob",
                "lastName": "S",
                "userRoles": None,
            },
        ]
    }
    fieldnames, rows = proc.process(data)
    assert fieldnames == [
        "id",
        "email",
        "firstName",
        "lastName",
        "userRoles_billing",
        "userRoles_core",
    ]
    assert rows[0]["userRoles_billing"] == "viewer; editor"
    assert rows[0]["userRoles_core"] == "admin"
    assert "userRoles_billing" not in rows[1]


def test_anonymizer_preserves_structure_types_dates_and_referential_integrity() -> None:
    proc = JsonAnonymizerProcessor(seed=42)
    sample = {
        "id": "550e8400-e29b-41d4-a716-446655440000",
        "sameId": "550e8400-e29b-41d4-a716-446655440000",
        "email": "alice@corp.io",
        "website": "https://portal.corp.io/users/42?tab=profile",
        "ip": "10.20.30.40",
        "createdAt": "2026-10-21T14:30:00Z",
        "updatedAt": 1760000000000,
        "firstName": "Alice",
        "lastName": "Smith",
        "active": True,
        "notes": None,
        "count": 1234,
        "embedded": json.dumps({"email": "bob@corp.io"}),
    }

    fake = proc.process(sample)

    # Referential integrity for identical values
    assert fake["id"] == fake["sameId"]
    assert fake["id"] != sample["id"]
    uuid.UUID(fake["id"])  # still valid UUID

    # Emails & URLs anonymized to example.com
    assert fake["email"].endswith(".example.com")
    assert "alice" not in fake["email"]
    assert ".example.com" in fake["website"]

    # IP moved to RFC 5737 documentation range
    assert fake["ip"].startswith(("192.0.2.", "198.51.100.", "203.0.113."))

    # Dates, booleans, nulls preserved
    assert fake["createdAt"] == sample["createdAt"]
    assert fake["updatedAt"] == sample["updatedAt"]
    assert fake["active"] is True
    assert fake["notes"] is None

    # Int keeps type and digit count
    assert isinstance(fake["count"], int)
    assert len(str(fake["count"])) == 4

    # Embedded JSON string anonymized
    embedded = json.loads(fake["embedded"])
    assert embedded["email"].endswith(".example.com")


def test_is_date_key_heuristics() -> None:
    assert is_date_key("createdAt") is True
    assert is_date_key("updated_at") is True
    assert is_date_key("createdBy") is False
    assert is_date_key("user_id") is False
    assert is_date_key(None) is False
