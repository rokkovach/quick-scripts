"""Exercise the native host in temporary homes against synthetic GitHub releases."""

import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import shutil
import stat
import subprocess
import sys
import zipfile

import pytest

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("mac_updater", ROOT / "scripts/mac_updater.py")
host = importlib.util.module_from_spec(spec)
spec.loader.exec_module(host)

CHECK = {"action": "check"}
INSTALL = {"action": "install", "version": "1.1.0"}


@pytest.fixture(autouse=True)
def offline(monkeypatch):
    def blocked(*args):
        pytest.fail("Unexpected network request")

    monkeypatch.setattr(host, "download", blocked)


def package(version="1.1.0", **changes):
    manifest = json.loads((ROOT / "extension/manifest.json").read_text())
    manifest.update(version=version, **changes)
    return {
        **{name: b"mock" for name in host.REQUIRED},
        "manifest.json": json.dumps(manifest).encode(),
        "popup.html": b"<html></html>",
        "popup.js": version.encode(),
        **{icon: b"mock" for icon in manifest["icons"].values()},
    }


@pytest.fixture
def paths(tmp_path):
    source = tmp_path / "source"
    (source / "scripts").mkdir(parents=True)
    shutil.copy(ROOT / "scripts/mac_key.txt", source / "scripts")
    (source / "extension/icons").mkdir(parents=True)
    for name, blob in package("1.0.0").items():
        (source / "extension" / name).write_bytes(blob)
    support = tmp_path / "Library/Application Support"
    app = support / "Quick Scripts"
    registration = support / "Google/Chrome/NativeMessagingHosts" / f"{host.HOST}.json"
    host.install(source, app, registration)
    return source, app, registration


def archive(files):
    stream = io.BytesIO()
    with zipfile.ZipFile(stream, "w", zipfile.ZIP_DEFLATED) as output:
        for name, data in files.items():
            output.writestr(name, data)
    return stream.getvalue()


def release(monkeypatch, files, tag="v1.1.0", **asset_changes):
    data = archive(files)
    asset = {"name": host.ASSET, "size": len(data), "state": "uploaded",
             "digest": "sha256:" + hashlib.sha256(data).hexdigest()}
    asset.update(asset_changes)
    metadata = {"tag_name": tag, "prerelease": False, "draft": False, "assets": [asset]}
    requested = []

    def download(url, limit):
        requested.append(url)
        if url == host.API:
            return json.dumps(metadata).encode()
        assert url == f"https://github.com/{host.REPO}/releases/download/{tag}/{host.ASSET}"
        return data

    monkeypatch.setattr(host, "download", download)
    return requested


def test_install_restricts_origin_and_protects_existing_files(paths):
    source, app, registration = paths
    config = json.loads(registration.read_text())
    assert config["allowed_origins"] == [host.ORIGIN]
    assert Path(config["path"]).is_file()
    managed = json.loads((app / "extension/manifest.json").read_text())
    assert managed["permissions"] == ["storage", "nativeMessaging"]
    assert managed["background"] == {"service_worker": "updates.js", "type": "module"}
    assert managed["key"] == (source / "scripts/mac_key.txt").read_text().strip()
    assert host.files_in(source / "extension") == package("1.0.0")
    with pytest.raises(host.UpdateError):
        host.install(source, app, registration)
    assert config == json.loads(registration.read_text())


@pytest.mark.skipif(sys.platform != "darwin", reason="macOS host launcher")
def test_native_framing_and_origin(paths, tmp_path):
    _, app, _ = paths
    launcher = str(app / "launch")
    payload = b'{"action":"other"}'
    message = host.FRAME.pack(len(payload)) + payload
    env = {**os.environ, "HOME": str(tmp_path)}
    response = subprocess.check_output([launcher, host.ORIGIN], input=message, env=env)
    assert host.FRAME.unpack(response[:4]) == (len(response) - 4,)
    assert json.loads(response[4:])["status"] == "error"
    assert subprocess.run([launcher, "wrong"], input=message, env=env).returncode != 0


@pytest.mark.skipif(sys.platform != "darwin", reason="requires atomic macOS directory swap")
def test_complete_update_and_recheck(paths, monkeypatch):
    source, app, _ = paths
    requests = release(monkeypatch, package())
    assert host.handle(CHECK, app) == {"status": "available", "version": "1.1.0"}
    assert requests == [host.API]
    assert host.handle(INSTALL, app) == {"status": "installed", "version": "1.1.0"}
    assert host.handle(CHECK, app) == {"status": "current", "version": "1.1.0"}
    assert (app / "extension/popup.js").read_text() == "1.1.0"
    assert (source / "extension/popup.js").read_text() == "1.0.0"
    assert "nativeMessaging" in json.loads((app / "extension/manifest.json").read_text())["permissions"]


def test_stale_requests_never_download_code(paths, monkeypatch):
    _, app, _ = paths
    requests = release(monkeypatch, package("0.9.9"), tag="v0.9.9")
    assert host.handle(CHECK, app) == {"status": "current", "version": "1.0.0"}
    with pytest.raises(host.UpdateError):
        host.handle({"action": "install", "version": "0.9.9"}, app)
    assert requests == [host.API, host.API]
    requests = release(monkeypatch, package("1.2.0"), tag="v1.2.0")
    with pytest.raises(host.UpdateError):
        host.handle(INSTALL, app)
    assert requests == [host.API]


@pytest.mark.parametrize("changes", [
    {"digest": None}, {"digest": "sha256:" + "0" * 64}, {"size": host.MAX_ZIP + 1},
])
def test_rejects_bad_metadata(paths, monkeypatch, changes):
    _, app, _ = paths
    release(monkeypatch, package(), **changes)
    with pytest.raises(host.UpdateError):
        host.handle(INSTALL, app)
    assert (app / "extension/popup.js").read_text() == "1.0.0"


@pytest.mark.parametrize("changes", [
    {"version": "1.2.0"}, {"permissions": ["storage", "tabs"]},
    {"incognito": "spanning"},
    {"host_permissions": ["https://example.com/*"]}, {"background": {"service_worker": "popup.js"}},
    {"content_security_policy": {"extension_pages": "script-src 'self'; object-src 'none';"}},
])
def test_rejects_wrong_manifest(paths, monkeypatch, changes):
    _, app, _ = paths
    release(monkeypatch, package(**changes))
    with pytest.raises(host.UpdateError):
        host.handle(INSTALL, app)
    assert (app / "extension/popup.js").read_text() == "1.0.0"


def test_missing_modules_and_stylesheet_rejected(paths, monkeypatch):
    _, app, _ = paths
    for name in ("worker.js", "popup.css", "popup.js", "history.js", "anonymizer.js",
                 "processors.js", "updates.js", "icons/128.png"):
        files = package()
        del files[name]
        release(monkeypatch, files)
        with pytest.raises(host.UpdateError):
            host.handle(INSTALL, app)
        assert (app / "extension/popup.js").read_text() == "1.0.0"


@pytest.mark.skipif(sys.platform == "win32", reason="requires symlink creation")
def test_refuses_symlinks_in_managed_copy(paths, monkeypatch):
    source, app, _ = paths
    release(monkeypatch, package())
    for name in ("popup.js", "manifest.json"):
        target = app / "extension" / name
        target.unlink()
        target.symlink_to(source / "extension" / name)
        with pytest.raises(host.UpdateError):
            host.handle(INSTALL, app)
        assert target.is_symlink()
    assert host.files_in(source / "extension") == package("1.0.0")


def test_rejects_invalid_paths_links_and_zip_bombs():
    link = zipfile.ZipInfo("popup.js")
    link.external_attr = (stat.S_IFLNK | 0o777) << 16
    for files in ({"../outside.js": b"x"}, {"/absolute.js": b"x"}, {link: b"/elsewhere"},
                  {"popup.js": b"a", "Popup.js": b"b"}, {"popup.js": b"x" * (host.MAX_TOTAL + 1)}):
        with pytest.raises(host.UpdateError):
            host.unpack(archive(files))


def test_local_edits_and_extra_fields_block_install(paths, monkeypatch):
    _, app, _ = paths
    with pytest.raises(host.UpdateError):
        host.handle({**INSTALL, "url": "https://example.com"}, app)
    release(monkeypatch, package())
    edited = app / "extension/popup.js"
    edited.write_bytes(b"edited")
    with pytest.raises(host.UpdateError, match="local edits"):
        host.handle(INSTALL, app)
    assert edited.read_bytes() == b"edited"
