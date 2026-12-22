"""Install and update a dedicated, unpacked Quick Scripts copy on macOS."""

import base64
import ctypes
import hashlib
import io
import json
import os
from pathlib import Path
import re
import shlex
import shutil
import stat
import struct
import sys
import tempfile
import urllib.request
from urllib.parse import urlsplit
import zipfile

HOST = "com.rokkovach.quick_scripts"
ORIGIN = "chrome-extension://bdodgmkhppfeneohfcecapcmlniejbjl/"
REPO = "rokkovach/quick-scripts"
API = f"https://api.github.com/repos/{REPO}/releases/latest"
ASSET = "quick-scripts-chrome.zip"
MAX_ZIP = 2 * 1024 * 1024
MAX_FILES = 80
MAX_TOTAL = 8 * 1024 * 1024
FILENAME = re.compile(
    r"manifest\.json|[A-Za-z0-9][A-Za-z0-9_-]*\.(?:html|css|js)|icons/[A-Za-z0-9_-]+\.png"
)
REQUIRED = {
    "manifest.json", "popup.html", "popup.css", "popup.js", "worker.js",
    "processors.js", "anonymizer.js", "history.js", "updates.js",
}
MANIFEST_KEYS = {
    "manifest_version", "name", "description", "version", "minimum_chrome_version", "incognito",
    "permissions", "optional_permissions", "icons", "action", "commands", "content_security_policy",
}
SUPPORT = Path.home() / "Library/Application Support"
APP = SUPPORT / "Quick Scripts"
REGISTRATION = SUPPORT / "Google/Chrome/NativeMessagingHosts" / f"{HOST}.json"
FRAME = struct.Struct("=I")


class UpdateError(Exception):
    """A fixed message safe to show in the popup."""


def require(condition, message="The release package failed validation."):
    if not condition:
        raise UpdateError(message)


def version(value):
    require(isinstance(value, str) and re.fullmatch(r"[0-9]{1,5}(?:\.[0-9]{1,5}){2}", value))
    parts = tuple(map(int, value.split(".")))
    require(0 < max(parts) <= 65535 and ".".join(map(str, parts)) == value)
    return parts


class GitHubRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        target = urlsplit(newurl)
        require(target.scheme == "https" and target.netloc in {
            "github.com", "api.github.com", "release-assets.githubusercontent.com",
            "objects.githubusercontent.com",
        })
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def download(url, limit):
    request = urllib.request.Request(url, headers={"User-Agent": "Quick-Scripts-Updater"})
    with urllib.request.build_opener(GitHubRedirect).open(request, timeout=12) as response:
        data = response.read(limit + 1)
    require(len(data) <= limit, "The release exceeds the size limit.")
    return data


def latest():
    release = json.loads(download(API, 256 * 1024))
    tag = release["tag_name"]
    require(not release["draft"] and not release["prerelease"] and tag.startswith("v"))
    version(tag[1:])
    assets = [asset for asset in release["assets"] if asset["name"] == ASSET]
    require(len(assets) == 1, "The Chrome package is missing. Try again later.")
    asset = assets[0]
    require(asset["state"] == "uploaded" and 0 < asset["size"] <= MAX_ZIP)
    require(re.fullmatch(r"sha256:[a-f0-9]{64}", asset.get("digest") or ""))
    return tag[1:], asset


def unpack(data):
    files = {}
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        entries = archive.infolist()
        require(len(entries) <= MAX_FILES and sum(e.file_size for e in entries) <= MAX_TOTAL)
        for entry in entries:
            name = entry.orig_filename
            if name == "icons/" and entry.is_dir():
                continue
            require(FILENAME.fullmatch(name) and name not in files)
            require(stat.S_IFMT(entry.external_attr >> 16) in (0, stat.S_IFREG))
            require(entry.compress_type in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED))
            files[name] = archive.read(entry)
    require(len({name.lower() for name in files}) == len(files))
    return files


def files_in(folder):
    """Read only ordinary package files. Never follow links or remove added user files."""
    changed = "The managed extension folder has local changes. Update canceled."
    require(folder.is_dir() and not folder.is_symlink(), changed)
    files = {}
    size = 0
    for path in folder.rglob("*"):
        name = path.relative_to(folder).as_posix()
        require(not path.is_symlink(), changed)
        if name == "icons" and path.is_dir():
            continue
        if (path.name == ".DS_Store" or name == ".installed.json") and path.is_file():
            continue
        require(path.is_file() and FILENAME.fullmatch(name), changed)
        size += path.stat().st_size
        require(size <= MAX_TOTAL and len(files) < MAX_FILES)
        files[name] = path.read_bytes()
    return files


def hashes(files):
    return {name: hashlib.sha256(data).hexdigest() for name, data in files.items()}


def stage(folder, files, key, expected=None):
    require(REQUIRED <= files.keys() and all(files[name] for name in REQUIRED))
    manifest = json.loads(files["manifest.json"])
    require(manifest.keys() <= MANIFEST_KEYS)
    require(manifest["manifest_version"] == 3 and manifest["name"] == "Quick Scripts")
    require(manifest["incognito"] == "split")
    require(manifest["permissions"] == ["storage"] and manifest["optional_permissions"] == ["clipboardRead"])
    require(manifest["action"]["default_popup"] == "popup.html")
    require(manifest["icons"] and all(files.get(icon) for icon in manifest["icons"].values()))
    version(manifest["version"])
    if expected is not None:
        require(manifest["version"] == expected)
    manifest["key"] = key
    manifest["permissions"].append("nativeMessaging")
    manifest["background"] = {"service_worker": "updates.js", "type": "module"}
    files = {**files, "manifest.json": json.dumps(manifest, indent=2).encode()}
    require(sum(map(len, files.values())) <= MAX_TOTAL)
    folder.mkdir()
    (folder / "icons").mkdir()
    for name, data in files.items():
        (folder / name).write_bytes(data)
    (folder / ".installed.json").write_text(json.dumps(hashes(files)))


def install(source, app, registration):
    require(not os.path.lexists(app) and not os.path.lexists(registration),
            "An installation path already exists. Move the old installation first.")
    key = (source / "scripts/mac_key.txt").read_text().strip()
    digest = hashlib.sha256(base64.b64decode(key, validate=True)).hexdigest()[:32]
    extension_id = "".join(chr(ord("a") + int(digit, 16)) for digit in digest)
    require(ORIGIN == f"chrome-extension://{extension_id}/", "Incorrect extension key.")
    app.mkdir(mode=0o700, parents=True)
    try:
        stage(app / "extension", files_in(source / "extension"), key)
        helper = app / "mac_updater.py"
        shutil.copyfile(__file__, helper)
        launcher = app / "launch"
        command = shlex.join([sys.executable, "-I", str(helper)])
        launcher.write_text(f'#!/bin/sh\nexec {command} "$@"\n')
        launcher.chmod(0o700)
        registration.parent.mkdir(parents=True, exist_ok=True)
        config = {
            "name": HOST, "description": "Quick Scripts updater", "type": "stdio",
            "path": str(launcher), "allowed_origins": [ORIGIN],
        }
        # Publish only a complete registration, without replacing an existing host.
        with tempfile.TemporaryDirectory(dir=registration.parent) as temp:
            staged = Path(temp) / registration.name
            staged.write_text(json.dumps(config))
            os.link(staged, registration)
    except Exception:
        shutil.rmtree(app)
        raise


def swap(staged, current):
    # macOS renamex_np(RENAME_SWAP) swaps both directories atomically or leaves both alone.
    rename = ctypes.CDLL(None, use_errno=True).renamex_np
    rename.argtypes = [ctypes.c_char_p, ctypes.c_char_p, ctypes.c_uint]
    if rename(os.fsencode(staged), os.fsencode(current), 0x00000002):
        raise UpdateError("Could not replace the extension. The old version is intact.")


def handle(request, app):
    checking = request == {"action": "check"}
    require(checking or (isinstance(request, dict) and request.keys() == {"action", "version"}
                         and request["action"] == "install"), "Unknown update request.")
    if not checking:
        version(request["version"])
    current = app / "extension"
    require(not app.is_symlink() and not current.is_symlink())
    for path in (current / "manifest.json", current / ".installed.json"):
        require(not path.is_symlink() and path.is_file())
    manifest = json.loads((current / "manifest.json").read_bytes())
    installed = manifest["version"]
    offered, asset = latest()
    newer = version(offered) > version(installed)
    if checking:
        return ({"status": "available", "version": offered} if newer
                else {"status": "current", "version": installed})
    require(newer and request["version"] == offered, "Release changed. Check for updates again.")
    data = download(f"https://github.com/{REPO}/releases/download/v{offered}/{ASSET}", MAX_ZIP)
    require(len(data) == asset["size"] and "sha256:" + hashlib.sha256(data).hexdigest() == asset["digest"])
    files = unpack(data)
    require(REQUIRED <= files.keys())
    require(json.loads(files["manifest.json"]).get("content_security_policy") ==
            manifest["content_security_policy"], "The new release changes the browser security policy.")
    with tempfile.TemporaryDirectory(dir=app) as temp:
        staged = Path(temp) / "extension"
        stage(staged, files, manifest["key"], offered)
        require(hashes(files_in(current)) == json.loads((current / ".installed.json").read_bytes()),
                "The managed extension has local edits. Update canceled.")
        swap(staged, current)
    return {"status": "installed", "version": offered}


def serve():
    import fcntl

    try:
        stream = sys.stdin.buffer
        size, = FRAME.unpack(stream.read(FRAME.size))
        require(0 < size <= 1024, "Invalid update request.")
        raw = stream.read(size)
        require(len(raw) == size, "Incomplete update request.")
        with Path(__file__).open("rb") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            result = handle(json.loads(raw), APP)
    except UpdateError as error:
        result = {"status": "error", "message": str(error)}
    except BlockingIOError:
        result = {"status": "error", "message": "An update is already running."}
    except Exception:
        result = {"status": "error", "message": "Could not verify the GitHub release. Try again later."}
    encoded = json.dumps(result).encode()
    sys.stdout.buffer.write(FRAME.pack(len(encoded)) + encoded)


if __name__ == "__main__":
    if sys.platform != "darwin":
        sys.exit("This optional updater requires macOS.")
    if sys.argv[1:] == ["install"]:
        try:
            install(Path(__file__).resolve().parents[1], APP, REGISTRATION)
        except UpdateError as error:
            sys.exit(str(error))
        print("In chrome://extensions enable Developer mode, then choose Load unpacked and select")
        print(APP / "extension")
    elif sys.argv[1:2] == [ORIGIN] and Path(__file__).resolve().parent == APP.resolve():
        serve()
    else:
        sys.exit("Usage: python3 scripts/mac_updater.py install")
