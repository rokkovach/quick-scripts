"""Verify release packages without reading the user's data or running the installer."""

import os
import runpy
from pathlib import Path
from zipfile import ZipFile

import pytest

packager = runpy.run_path(str(Path(__file__).parents[1] / "scripts/package_extension.py"))
build = packager["build"]
extension_files = packager["EXTENSION_FILES"]


@pytest.fixture
def project(tmp_path: Path) -> Path:
    for name in extension_files:
        path = tmp_path / "extension" / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(name.encode())
    (tmp_path / "scripts").mkdir()
    (tmp_path / "scripts/mac_updater.py").write_bytes(b"raise AssertionError")
    (tmp_path / "scripts/mac_key.txt").write_bytes(b"public key")
    (tmp_path / "extension/private.js").write_bytes(b"exclude me")
    (tmp_path / "scripts/.env").write_bytes(b"exclude me")
    return tmp_path


def test_archives_are_reproducible_and_allowlisted(project: Path) -> None:
    build(project)
    dist = project / "dist"
    originals = {path.name: path.read_bytes() for path in dist.iterdir()}
    assert set(originals) == {"quick-scripts-chrome.zip", "quick-scripts-mac.zip"}
    os.utime(project / "extension/popup.js", (1, 1))
    build(project)
    assert {path.name: path.read_bytes() for path in dist.iterdir()} == originals

    with ZipFile(dist / "quick-scripts-chrome.zip") as chrome, ZipFile(
        dist / "quick-scripts-mac.zip"
    ) as mac:
        assert chrome.namelist() == sorted(extension_files)
        assert set(mac.namelist()) == {
            "Quick Scripts/Install.txt",
            "Quick Scripts/scripts/mac_key.txt",
            "Quick Scripts/scripts/mac_updater.py",
            *(f"Quick Scripts/extension/{name}" for name in extension_files),
        }
        assert b"python3 scripts/mac_updater.py install" in mac.read("Quick Scripts/Install.txt")
        for name in extension_files:
            assert chrome.read(name) == mac.read(f"Quick Scripts/extension/{name}") == name.encode()


def test_missing_or_symlinked_source_fails_before_writing(project: Path) -> None:
    source = project / "extension/popup.js"
    source.unlink()
    with pytest.raises(FileNotFoundError):
        build(project)
    source.symlink_to(project / "extension/private.js")
    with pytest.raises(ValueError, match="symlinks"):
        build(project)
    assert not (project / "dist").exists()
