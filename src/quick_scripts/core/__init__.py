"""Core infrastructure for Quick Scripts (console theme, paths, registries)."""

from quick_scripts.core.console import NEON_THEME, NeonConsole, console
from quick_scripts.core.paths import PathResolver
from quick_scripts.core.registry import RegisteredItem, Registry

__all__ = [
    "NEON_THEME",
    "NeonConsole",
    "PathResolver",
    "RegisteredItem",
    "Registry",
    "console",
]
