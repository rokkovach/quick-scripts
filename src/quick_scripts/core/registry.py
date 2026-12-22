"""Generic registry for pluggable processors and tools."""

from __future__ import annotations

from collections.abc import Callable, Iterator
from dataclasses import dataclass
from typing import Generic, TypeVar

T = TypeVar("T")


@dataclass(frozen=True)
class RegisteredItem(Generic[T]):
    """Metadata and factory for a registered plugin."""

    name: str
    factory: Callable[[], T]
    description: str = ""


class Registry(Generic[T]):
    """Name-indexed registry that makes adding new features a single decorator."""

    def __init__(self) -> None:
        self._items: dict[str, RegisteredItem[T]] = {}

    def register(
        self, name: str, *, description: str = ""
    ) -> Callable[[Callable[[], T]], Callable[[], T]]:
        """Decorator to register a class or factory under `name`."""

        def decorator(factory: Callable[[], T]) -> Callable[[], T]:
            if name in self._items:
                raise ValueError(f"Item {name!r} is already registered.")
            doc = description or ((factory.__doc__ or "").strip().splitlines()[0] if factory.__doc__ else "")
            self._items[name] = RegisteredItem(name=name, factory=factory, description=doc)
            return factory

        return decorator

    def create(self, name: str) -> T:
        """Instantiate the registered item by name."""
        if name not in self._items:
            available = ", ".join(sorted(self._items))
            raise KeyError(f"Unknown item {name!r}. Available: {available}")
        return self._items[name].factory()

    def get(self, name: str) -> RegisteredItem[T]:
        return self._items[name]

    def names(self) -> tuple[str, ...]:
        return tuple(self._items.keys())

    def items(self) -> tuple[RegisteredItem[T], ...]:
        return tuple(self._items.values())

    def __contains__(self, name: str) -> bool:
        return name in self._items

    def __iter__(self) -> Iterator[str]:
        return iter(self._items)

    def __len__(self) -> int:
        return len(self._items)
