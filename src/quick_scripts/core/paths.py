"""Workspace path resolution for installed CLI execution."""

from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path

ENV_HOME_VAR = "QS_HOME"


@dataclass(frozen=True)
class PathResolver:
    """Resolve input/output directories safely regardless of install location.

    Precedence:
        1. Explicit CLI flag (`--input-dir` / `--output-dir`).
        2. `QS_HOME` environment variable (if set).
        3. Current working directory (`Path.cwd()`).
    """

    base_dir: Path | None = None

    def workspace_dir(self) -> Path:
        if self.base_dir is not None:
            return self.base_dir.expanduser().resolve()
        env_home = os.environ.get(ENV_HOME_VAR)
        if env_home:
            return Path(env_home).expanduser().resolve()
        return Path.cwd().resolve()

    def input_dir(self, override: Path | None = None) -> Path:
        if override is not None:
            return override.expanduser().resolve()
        return self.workspace_dir() / "input"

    def output_dir(self, override: Path | None = None) -> Path:
        if override is not None:
            return override.expanduser().resolve()
        return self.workspace_dir() / "output"
