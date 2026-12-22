"""Unit tests for BatchJsonRunner and Typer CLI commands."""

from __future__ import annotations

import json
from pathlib import Path

import pytest
from typer.testing import CliRunner

from quick_scripts.cli import app
from quick_scripts.json_tools import BatchJsonRunner, JsonToCsvProcessor

runner = CliRunner()


def test_batch_runner_deletes_originals_by_default(tmp_path: Path) -> None:
    in_dir = tmp_path / "input"
    out_dir = tmp_path / "output"
    in_dir.mkdir()
    src = in_dir / "users.json"
    src.write_text(json.dumps([{"id": 1, "name": "Ada"}]), encoding="utf-8")

    batch = BatchJsonRunner(JsonToCsvProcessor(), keep_originals=False)
    summary = batch.run_directory(in_dir, out_dir)

    assert not summary.has_failures
    assert len(summary.succeeded) == 1
    assert not src.exists()
    dest = summary.succeeded[0].destination
    assert dest is not None and dest.exists() and dest.suffix == ".csv"


def test_batch_runner_keep_originals_and_exclusive_collision_naming(tmp_path: Path) -> None:
    in_dir = tmp_path / "input"
    out_dir = tmp_path / "output"
    in_dir.mkdir()
    src = in_dir / "sample.json"
    src.write_text(json.dumps({"k": "v"}), encoding="utf-8")

    batch = BatchJsonRunner(JsonToCsvProcessor(), keep_originals=True)
    first = batch.process_file(src, out_dir)
    second = batch.process_file(src, out_dir)

    assert src.exists()
    assert first != second
    assert first.exists() and second.exists()


def test_batch_runner_rejects_same_input_and_output_dir(tmp_path: Path) -> None:
    batch = BatchJsonRunner(JsonToCsvProcessor())
    with pytest.raises(ValueError, match="must be different"):
        batch.run_directory(tmp_path, tmp_path)


def test_batch_runner_records_failures_without_deleting_bad_file(tmp_path: Path) -> None:
    in_dir = tmp_path / "input"
    out_dir = tmp_path / "output"
    in_dir.mkdir()
    bad = in_dir / "broken.json"
    bad.write_text("{invalid json", encoding="utf-8")

    batch = BatchJsonRunner(JsonToCsvProcessor(), keep_originals=False)
    summary = batch.run_directory(in_dir, out_dir)

    assert summary.has_failures
    assert len(summary.failed) == 1
    assert bad.exists()


def test_cli_version_and_json_list() -> None:
    ver = runner.invoke(app, ["--version"])
    assert ver.exit_code == 0
    assert "Quick Scripts" in ver.output

    listed = runner.invoke(app, ["json", "list"])
    assert listed.exit_code == 0
    assert "anonymize" in listed.output
    assert "user-roles-csv" in listed.output


def test_cli_json_run_explicit_file_with_seed(tmp_path: Path) -> None:
    src = tmp_path / "data.json"
    out_dir = tmp_path / "out"
    src.write_text(json.dumps({"email": "real@corp.com"}), encoding="utf-8")

    res = runner.invoke(
        app,
        [
            "json",
            "run",
            str(src),
            "--processor",
            "anonymize",
            "--output-dir",
            str(out_dir),
            "--keep",
            "--seed",
            "7",
        ],
    )
    assert res.exit_code == 0
    assert src.exists()
    outputs = list(out_dir.glob("data_*.json"))
    assert len(outputs) == 1
    data = json.loads(outputs[0].read_text(encoding="utf-8"))
    assert data["email"].endswith(".example.com")


def test_cli_json_run_unknown_processor() -> None:
    res = runner.invoke(app, ["json", "run", "--processor", "does-not-exist"])
    assert res.exit_code == 2
    assert "Unknown processor" in res.output
