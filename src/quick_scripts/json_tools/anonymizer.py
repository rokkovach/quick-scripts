"""Structure-preserving deterministic JSON anonymizer processor."""

from __future__ import annotations

import ipaddress
import json
import math
import random
import re
import string
import uuid
from collections.abc import Callable
from typing import Any
from urllib.parse import parse_qsl, quote, unquote, urlencode, urlsplit, urlunsplit

from quick_scripts.json_tools.base import BaseProcessor, processor_registry

_MONTH = (
    r"(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?"
    r"|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?"
)
_WEEKDAY = r"(?:(?:mon|tue|wed|thu|fri|sat|sun)(?:day|sday|nesday|rsday|urday)?\.?,?\s)?"
_CLOCK = r"\d{1,2}:\d{2}(?::\d{2}(?:[.,]\d+)?)?(?:\s?[ap]\.?m\.?)?"
_ZONE = r"(?:\s?(?:z|utc|gmt|[+-]\d{2}(?::?\d{2})?))?"

DATE_PATTERNS = [
    re.compile(_WEEKDAY + date + r"(?:(?:t|,?\s)" + _CLOCK + r")?" + _ZONE, re.IGNORECASE)
    for date in (
        r"\d{4}-\d{2}-\d{2}",
        r"\d{4}/\d{1,2}/\d{1,2}",
        r"\d{1,2}[/.-]\d{1,2}[/.-](?:\d{4}|\d{2})",
        _MONTH + r"\s\d{1,2}(?:st|nd|rd|th)?,?\s\d{4}",
        r"\d{1,2}[\s-]" + _MONTH + r"[\s-](?:\d{4}|\d{2})",
    )
] + [re.compile(_CLOCK + _ZONE, re.IGNORECASE)]

DATE_KEY_WORD = re.compile(
    r"^(?:ts|at|on|when)$|date|time|epoch|created|updated|modified|deleted|expir",
    re.IGNORECASE,
)
DATE_KEY_SUFFIX = re.compile(r"(?:_at|At|_AT|_on|On|_ON)$")
NOT_DATE_KEY = re.compile(r"(?:_?by|_?id)$", re.IGNORECASE)

EMAIL_PATTERN = re.compile(
    r"(mailto:)?([^@\s]+)@([a-z0-9-]+(?:\.[a-z0-9-]+)+)", re.IGNORECASE
)
URL_PATTERN = re.compile(r"(?:[a-z][a-z0-9+.-]*://|www\.)\S+", re.IGNORECASE)
UUID_PATTERN = re.compile(
    r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}", re.IGNORECASE
)
HEX_PATTERN = re.compile(r"[0-9a-f]{8,}", re.IGNORECASE)
DOMAIN_PATTERN = re.compile(
    r"(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+"
    r"(?:com|net|org|edu|gov|io|co|ai|app|dev|biz|info|me|us|uk|ca|de|fr|eu|au|in|xyz|cloud|tech)",
    re.IGNORECASE,
)
POSIX_PATH_PATTERN = re.compile(r"(?:~|\.{1,2})?/\S.*")
WINDOWS_PATH_PATTERN = re.compile(r"[a-z]:\\.+", re.IGNORECASE)

FIRST_NAME_KEY = re.compile(r"first_?name|given_?name|forename", re.IGNORECASE)
LAST_NAME_KEY = re.compile(r"last_?name|sur_?name|family_?name", re.IGNORECASE)
FULL_NAME_KEY = re.compile(r"(?:full|display|contact|owner|person)_?name", re.IGNORECASE)

FIRST_NAMES = (
    "Alex", "Blake", "Casey", "Drew", "Emery", "Finley", "Harper", "Jordan", "Kai",
    "Logan", "Morgan", "Parker", "Quinn", "Riley", "Rowan", "Sage", "Skyler", "Taylor",
)
LAST_NAMES = (
    "Anderson", "Brooks", "Carter", "Diaz", "Ellis", "Foster", "Garcia", "Hayes", "Kim",
    "Lopez", "Nguyen", "Patel", "Reed", "Shaw", "Turner", "Walsh",
)

KEEP_LITERALS = frozenset(
    {"", "true", "false", "null", "none", "nil", "undefined", "yes", "no", "y", "n", "n/a", "na"}
)
DOC_IPV4_NETWORKS = ("192.0.2", "198.51.100", "203.0.113")
DOC_IPV6_PREFIX = 0x20010DB8 << 96


def is_date_key(key: str | None) -> bool:
    """Guess from the key name whether a number holds a date, e.g. createdAt."""
    if not key or NOT_DATE_KEY.search(key):
        return False
    return bool(DATE_KEY_WORD.search(key) or DATE_KEY_SUFFIX.search(key))


@processor_registry.register(
    "anonymize",
    description="Replace every value with a type-preserving, referentially consistent fake.",
)
class JsonAnonymizerProcessor(BaseProcessor):
    """Replace every value with a fake of the same type while preserving structure."""

    def __init__(self, seed: int | None = None) -> None:
        self.random = random.Random(seed)
        self._fakes: dict[tuple[str, Any], Any] = {}
        self.string_handlers: list[Callable[[str, str | None], str | None]] = [
            self._keep_literal,
            self._keep_date,
            self._fake_json_string,
            self._fake_email,
            self._fake_url,
            self._fake_uuid,
            self._fake_ip,
            self._fake_domain,
            self._fake_file_path,
            self._fake_hex,
            self._fake_person_name,
        ]

    def process(self, data: Any) -> Any:
        return self.anonymize(data)

    def anonymize(self, value: Any, key: str | None = None) -> Any:
        """Return a fake copy of value; `key` is the nearest object key used as a hint."""
        if isinstance(value, dict):
            return {name: self.anonymize(item, name) for name, item in value.items()}
        if isinstance(value, list):
            return [self.anonymize(item, key) for item in value]
        if isinstance(value, str):
            for handler in self.string_handlers:
                fake = handler(value, key)
                if fake is not None:
                    return fake
            return self._mask(value)
        if value is None or isinstance(value, bool):
            return value
        if is_date_key(key):
            return value
        if isinstance(value, int):
            return self._remember("int", value, lambda: int(self._scramble(str(value))))
        if isinstance(value, float):
            return self._fake_float(value)
        return value

    def _keep_literal(self, value: str, key: str | None) -> str | None:
        return value if value.strip().lower() in KEEP_LITERALS else None

    def _keep_date(self, value: str, key: str | None) -> str | None:
        text = value.strip()
        if any(pattern.fullmatch(text) for pattern in DATE_PATTERNS):
            return value
        if is_date_key(key) and text.isdigit():
            return value
        return None

    def _fake_json_string(self, value: str, key: str | None) -> str | None:
        if not value.lstrip().startswith(("{", "[")):
            return None
        try:
            parsed = json.loads(value)
        except ValueError:
            return None
        return json.dumps(self.anonymize(parsed, key), ensure_ascii=False)

    def _fake_email(self, value: str, key: str | None) -> str | None:
        match = EMAIL_PATTERN.fullmatch(value)
        if not match:
            return None
        prefix, local, domain = match.groups()
        return f"{prefix or ''}{self._mask(local)}@{self._fake_host(domain)}"

    def _fake_url(self, value: str, key: str | None) -> str | None:
        if not URL_PATTERN.fullmatch(value):
            return None
        has_scheme = "://" in value
        parts = urlsplit(value if has_scheme else f"//{value}")

        netloc = self._fake_host(parts.hostname) if parts.hostname else ""
        try:
            if parts.port:
                netloc += f":{parts.port}"
        except ValueError:
            pass
        if parts.username:
            credentials = self._mask(parts.username)
            if parts.password:
                credentials += f":{self._mask(parts.password)}"
            netloc = f"{credentials}@{netloc}"

        path = quote(self._mask_path(unquote(parts.path)), safe="/")
        query = urlencode(
            [
                (name, self._mask(item))
                for name, item in parse_qsl(parts.query, keep_blank_values=True)
            ]
        )
        url = urlunsplit((parts.scheme, netloc, path, query, self._mask(parts.fragment)))
        return url if has_scheme else url.removeprefix("//")

    def _fake_uuid(self, value: str, key: str | None) -> str | None:
        if not UUID_PATTERN.fullmatch(value):
            return None

        def make() -> str:
            fake = str(uuid.UUID(int=self.random.getrandbits(128), version=4))
            return fake.upper() if value.isupper() else fake

        return self._remember("uuid", value, make)

    def _fake_ip(self, value: str, key: str | None) -> str | None:
        try:
            address = ipaddress.ip_address(value)
        except ValueError:
            return None

        def make() -> str:
            if address.version == 4:
                network = self.random.choice(DOC_IPV4_NETWORKS)
                return f"{network}.{self.random.randint(1, 254)}"
            return str(ipaddress.IPv6Address(DOC_IPV6_PREFIX | self.random.getrandbits(96)))

        return self._remember("ip", value, make)

    def _fake_domain(self, value: str, key: str | None) -> str | None:
        return self._fake_host(value) if DOMAIN_PATTERN.fullmatch(value) else None

    def _fake_file_path(self, value: str, key: str | None) -> str | None:
        if WINDOWS_PATH_PATTERN.fullmatch(value):
            return value[:3] + self._mask_path(value[3:], "\\")
        if POSIX_PATH_PATTERN.fullmatch(value):
            return self._mask_path(value)
        return None

    def _fake_hex(self, value: str, key: str | None) -> str | None:
        if not HEX_PATTERN.fullmatch(value) or value.isdigit() or value.isalpha():
            return None

        def make() -> str:
            fake = "".join(self.random.choices("0123456789abcdef", k=len(value)))
            return fake.upper() if value.isupper() else fake

        return self._remember("hex", value, make)

    def _fake_person_name(self, value: str, key: str | None) -> str | None:
        if not key:
            return None
        if FIRST_NAME_KEY.search(key):
            return self._remember(
                "first_name", value, lambda: self.random.choice(FIRST_NAMES)
            )
        if LAST_NAME_KEY.search(key):
            return self._remember(
                "last_name", value, lambda: self.random.choice(LAST_NAMES)
            )
        if FULL_NAME_KEY.search(key):
            return self._remember(
                "full_name",
                value,
                lambda: f"{self.random.choice(FIRST_NAMES)} {self.random.choice(LAST_NAMES)}",
            )
        return None

    def _fake_float(self, value: float) -> float:
        if not math.isfinite(value):
            return value
        mantissa, e, exponent = repr(value).partition("e")
        return self._remember(
            "float", value, lambda: float(self._scramble(mantissa) + e + exponent)
        )

    def _fake_host(self, host: str) -> str:
        prefix, domain = (
            ("www.", host[4:]) if host.lower().startswith("www.") else ("", host)
        )
        return prefix + self._remember(
            "host",
            domain.lower(),
            lambda: "".join(self.random.choices(string.ascii_lowercase, k=8))
            + ".example.com",
        )

    def _mask_path(self, path: str, separator: str = "/") -> str:
        segments = []
        for segment in path.split(separator):
            stem, _dot, extension = segment.rpartition(".")
            if stem and extension.isalnum() and len(extension) <= 5:
                segments.append(f"{self._mask(stem)}.{extension}")
            else:
                segments.append(self._mask(segment))
        return separator.join(segments)

    def _mask(self, text: str) -> str:
        return self._remember("text", text, lambda: self._scramble(text))

    def _scramble(self, text: str) -> str:
        result = []
        in_number = False
        for char in text:
            if char.isdecimal():
                if in_number:
                    result.append(self.random.choice(string.digits))
                else:
                    result.append(
                        "0" if char == "0" else self.random.choice("123456789")
                    )
                in_number = True
                continue
            if char.isalpha():
                letter = self.random.choice(string.ascii_lowercase)
                result.append(letter.upper() if char.isupper() else letter)
            else:
                result.append(char)
            in_number = False
        return "".join(result)

    def _remember(self, kind: str, original: Any, make: Callable[[], Any]) -> Any:
        cache_key = (kind, original)
        if cache_key not in self._fakes:
            self._fakes[cache_key] = make()
        return self._fakes[cache_key]
