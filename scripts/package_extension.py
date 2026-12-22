"""Build the Chrome release and optional macOS installer from the same files."""

from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

EXTENSION_FILES = (
    "manifest.json",
    "popup.html",
    "popup.css",
    "popup.js",
    "worker.js",
    "processors.js",
    "anonymizer.js",
    "history.js",
    "updates.js",
    "icons/16.png",
    "icons/32.png",
    "icons/48.png",
    "icons/128.png",
)

INSTALL = """Quick Scripts for macOS

1. In Terminal, open this Quick Scripts folder and run the following command
   with Python 3.9 or later from a permanent installation.

   python3 scripts/mac_updater.py install

2. Visit chrome://extensions in Google Chrome and enable Developer mode.
3. Click Load unpacked. Press Command+Shift+G and enter the installed folder

   ~/Library/Application Support/Quick Scripts/extension

4. Open Quick Scripts in the Chrome toolbar. Use Settings to check for and
   install releases from github.com/rokkovach/quick-scripts.
"""


def read_source(root: Path, name: str) -> bytes:
    path = root / name
    if path.resolve(strict=True) != path or not path.is_file():
        raise ValueError(f"Expected a regular file without symlinks at {name}")
    return path.read_bytes()


def write_zip(path: Path, files: dict[str, bytes]) -> None:
    with ZipFile(path, "w") as archive:
        for name, data in sorted(files.items()):
            # Keep source timestamps, platform and umask out of the archive.
            entry = ZipInfo(name, date_time=(1980, 1, 1, 0, 0, 0))
            entry.create_system = 3
            entry.external_attr = 0o100644 << 16
            archive.writestr(entry, data, compress_type=ZIP_DEFLATED)


def build(root: Path) -> None:
    root = root.resolve()
    extension = {name: read_source(root, f"extension/{name}") for name in EXTENSION_FILES}
    mac = {f"Quick Scripts/extension/{name}": data for name, data in extension.items()}
    for name in ("scripts/mac_updater.py", "scripts/mac_key.txt"):
        mac[f"Quick Scripts/{name}"] = read_source(root, name)
    mac["Quick Scripts/Install.txt"] = INSTALL.encode()

    dist = root / "dist"
    dist.mkdir(exist_ok=True)
    with TemporaryDirectory(dir=dist) as staging:
        chrome_zip = Path(staging) / "quick-scripts-chrome.zip"
        mac_zip = Path(staging) / "quick-scripts-mac.zip"
        write_zip(chrome_zip, extension)
        write_zip(mac_zip, mac)
        for archive in (chrome_zip, mac_zip):
            archive.replace(dist / archive.name)
            print(f"Built dist/{archive.name}")


if __name__ == "__main__":
    build(Path(__file__).resolve().parents[1])
