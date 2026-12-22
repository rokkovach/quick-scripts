"""Unit tests for the generic plugin Registry and PathResolver."""

from __future__ import annotations

from pathlib import Path

import pytest

from quick_scripts.core.paths import ENV_HOME_VAR, PathResolver
from quick_scripts.core.registry import Registry


class _DummyTool:
    """A dummy tool for testing."""


def test_registry_register_create_and_list() -> None:
    reg: Registry[_DummyTool] = Registry()

    @reg.register("dummy")
    class ConcreteDummy(_DummyTool):
        """First line docstring becomes description."""

    assert "dummy" in reg
    assert len(reg) == 1
    assert reg.names() == ("dummy",)
    assert isinstance(reg.create("dummy"), ConcreteDummy)
    assert reg.get("dummy").description == "First line docstring becomes description."


def test_registry_duplicate_raises() -> None:
    reg: Registry[_DummyTool] = Registry()
    reg.register("dup")(_DummyTool)
    with pytest.raises(ValueError, match="already registered"):
        reg.register("dup")(_DummyTool)


def test_registry_unknown_raises_key_error() -> None:
    reg: Registry[_DummyTool] = Registry()
    reg.register("known")(_DummyTool)
    with pytest.raises(KeyError, match="known"):
        reg.create("missing")


def test_path_resolver_precedence(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.chdir(tmp_path)
    monkeypatch.delenv(ENV_HOME_VAR, raising=False)

    resolver = PathResolver()
    assert resolver.input_dir() == (tmp_path / "input").resolve()
    assert resolver.output_dir() == (tmp_path / "output").resolve()

    env_dir = tmp_path / "env_home"
    monkeypatch.setenv(ENV_HOME_VAR, str(env_dir))
    assert resolver.input_dir() == (env_dir / "input").resolve()

    explicit = tmp_path / "custom_out"
    assert resolver.output_dir(explicit) == explicit.resolve()
