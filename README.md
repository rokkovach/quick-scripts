# Quick Scripts

Transform JSON or convert a Java HashMap to JSON in Chrome. Paste from your clipboard or open a file, pick a tool and copy the result. The extension runs locally and needs no account or build step. The companion Python CLI handles batch jobs and FTPS diagnostics.

[Download for macOS with updates](https://github.com/rokkovach/quick-scripts/releases/latest/download/quick-scripts-mac.zip) · [Download standalone Chrome extension](https://github.com/rokkovach/quick-scripts/releases/latest/download/quick-scripts-chrome.zip) · [Release notes](https://github.com/rokkovach/quick-scripts/releases)

<img src="docs/start.png" width="46%" align="top" alt="Quick Scripts with a JSON drop area, paste and open buttons"> <img src="docs/popup.png" width="46%" align="top" alt="Quick Scripts formatting two example records with numbered output">

## Install on macOS

Use this option for **updates from inside the extension**. It needs Google Chrome 120 or later and Python 3.9 or later. Pick a Python installation you plan to keep. The updater records its path.

1. Unzip the [Mac download](https://github.com/rokkovach/quick-scripts/releases/latest/download/quick-scripts-mac.zip). In Terminal, switch to the extracted `Quick Scripts` folder. A checkout of this repository also works.
2. Run `python3 scripts/mac_updater.py install` once. This creates a separate copy and registers a native messaging host for your user account.
3. In Chrome, open `chrome://extensions`, enable **Developer mode** and click **Load unpacked**.
4. Press **⌘⇧G**, paste `~/Library/Application Support/Quick Scripts/extension`, then select the folder. Pin Quick Scripts to the toolbar.

Open **Settings → Check for updates**. When a release is available, choose **Install** and **Reload to apply**. You only load the folder once. Reloading clears open work and session history.

You can also turn on **Auto-update when Chrome starts**. It checks at startup at most once every 24 hours, installs a newer stable release and reloads if no editor is open. Automatic updates start off.

### How the Mac updater works

Chrome restricts [external extension installation on macOS](https://developer.chrome.com/docs/extensions/how-to/distribute/install-extensions). The optional [native messaging host](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging) maintains its own unpacked copy. It receives a check request or a version to install. It has no clipboard function and runs only on demand.

The updater trusts releases published by `rokkovach/quick-scripts` on GitHub. It checks the archive against the SHA-256 digest reported by GitHub, validates the version, files, permissions and security policy, and swaps the extension directory atomically. The digest is supplied by the same service as the download. The updater refuses local edits, unexpected permissions and downgrades. Changes to the native helper itself require a fresh setup.

**Uninstall** by removing the extension in Chrome, then moving these two items to Trash. Check the folder for any files you added first.

- `~/Library/Application Support/Google/Chrome/NativeMessagingHosts/com.rokkovach.quick_scripts.json`
- `~/Library/Application Support/Quick Scripts`

## Standalone installation

For Chrome 120+ on macOS, Windows or Linux, unzip the [standalone package](https://github.com/rokkovach/quick-scripts/releases/latest/download/quick-scripts-chrome.zip) to a permanent folder. Enable **Developer mode** in `chrome://extensions`, click **Load unpacked** and select the folder containing `manifest.json`. From a checkout, select `extension/`.

This version needs no Python and has no background process. For updates, replace the contents of that same folder with a newer release and select **Settings → Reload local files**. A future Chrome Web Store installation can use [Chrome's automatic updates](https://developer.chrome.com/docs/extensions/develop/concepts/extensions-update-lifecycle) and the built-in manual check. There is no store listing yet.

## Use Quick Scripts

Open the popup with the toolbar icon or **Alt+Shift+J** (**Option+Shift+J** on Mac). Change conflicting shortcuts at `chrome://extensions/shortcuts`. Paste with **Ctrl+V** or **⌘V**, use **Paste**, or drop a file. Results update as you edit. Press **Ctrl+Enter** or **⌘Enter** to copy, or download a new file. Closing the popup discards the editor.

Open [**Settings → Code rain**](docs/settings.png) to preview the falling characters. Adjust speed from paused to 2.5× and density from 0% to 100%. Set density to zero to hide the characters. **Reset** restores 1× speed and 80% density. Your choices are saved on this device. The rain disappears while you edit and stays still when reduced motion is enabled.

**Adjust the layout** with the split-panel icon beside the history clock. Select Compact, Default or Roomy spacing. Set JSON indentation to two spaces, four spaces or tabs. Drag the divider to give either editor more room, or focus it and use the arrow keys. Double-click the divider to restore its original position. Preferences are saved on this device.

| Tool | Input and output |
| --- | --- |
| Format / Minify | Any JSON, with your chosen indentation or compact output. Large numeric IDs retain their digits. |
| JSON to CSV | An object, an array of objects, or an object containing a `result` array. Nested values stay JSON. |
| Mask | Replace values consistently within the document. Enter a seed for repeatable samples in the extension. |
| More → HashMap to JSON | Convert a Java map such as `{id=7, name=Ada}` to a JSON object. |
| More → Collect names | Extract `name` values from an array of objects. |
| More → User fields | Keep `id`, `email`, `firstName`, `lastName` and `userRoles` in a `result` array. |
| More → User roles CSV | Flatten `userRoles` groups into sorted columns, joining roles with a semicolon and space. |

**Review masked output before sharing.** Keys, dates, literals, some URL parts and other identifying details can survive masking. Python and Chrome use different random generators. The same seed can produce different samples across them.

Browser CSV exports add an apostrophe to formula-like strings and headers. JSON parsing uses the last occurrence of a duplicate object key. Processing supports up to 8 MiB input, 32 MiB output, 256 nesting levels and 2 million CSV data cells.

The processing worker starts on demand and stops on Clear, after large jobs or after 10 idle seconds. To keep rendering light, inputs over 32,768 UTF-16 code units switch to a read-only preview. Output previews show up to 24,576 code units. **Copy** and **Download** always use the full result.

### Java HashMap to JSON

Choose [**More → HashMap to JSON**](docs/hashmap.png) and paste the text printed by Java’s `Map.toString()`, or open a UTF-8 text file. If you paste a map into **Format** first, use **Convert HashMap to JSON** when it appears. The original text stays in the input pane.

For example, `{name=Ada Lovelace, team={id=7, active=true}, roles=[owner, editor]}` produces

```json
{
  "name": "Ada Lovelace",
  "team": {
    "id": 7,
    "active": true
  },
  "roles": [
    "owner",
    "editor"
  ]
}
```

Java’s printed map loses type information. The converter reads unquoted JSON numbers, `true`, `false` and `null` as literals. Codes such as `007` remain strings. Use double quotes for literal text such as `"true"`, for leading or trailing spaces, and for text containing commas, braces or brackets. An empty value such as `note=` becomes `""`. Duplicate keys produce an error. Check the result when the original text contains ambiguous separators.

## Clipboard and privacy

- Normal keyboard paste needs no extension clipboard permission. **Paste** or **Paste JSON on open** requests optional read access. Revoke it in Settings. Copy runs from a click or keyboard shortcut.
- **Paste JSON on open** is off by default. When enabled it reads the current text once on opening, accepts only JSON objects and arrays, and skips history for that read. There is no system-wide clipboard monitoring or access to older OS clipboard entries.
- **History** remembers up to eight distinct successful JSON or HashMap pastes and copied results, each up to 64 KiB, in [Chrome session memory](https://developer.chrome.com/docs/extensions/reference/api/storage#property-session). Selecting a pasted map reopens the converter. History starts on. Direct pastes in Mask mode skip history. Switching to Mask after a paste does not erase earlier clips. Forget individual entries, clear all or turn off history in Settings.
- Session history clears on extension reload, update or browser restart. History and paste on open are disabled in Incognito. Clearing extension history leaves the system clipboard and downloaded files alone.
- Settings and update status stay in local extension storage. The extension uses no analytics, content scripts or site access. JSON and clipboard text stay on the device. The optional helper contacts GitHub for releases.

## Python CLI

Install with Python 3.11+ and [uv](https://docs.astral.sh/uv/).

```sh
uv tool install --editable .
qs --help
qs json list
qs json run --processor csv --keep
qs json run --processor user-roles-csv --keep
qs json run data.json --processor anonymize --seed 42 --keep
qs ftps ftp.example.com
qs ftps ftp.example.com --user myuser --list
```

**Keep `--keep` to preserve your original files.** The CLI deletes each original after a successful conversion by default. Without explicit files, it reads `input/*.json` and writes timestamped results to `output/`. Set `QS_HOME` to change the base directory. Chrome leaves source files alone.

FTP and FTPES connectivity checks run in the CLI. The default requires explicit TLS. Enter the password at the prompt. Diagnostic reports omit server messages, credentials and directory listings. No FTP credentials go through the extension.

## Develop and release

```sh
uv sync --extra dev
uv run pytest
npm test                        # Node 22+, no runtime dependencies
python3 scripts/package_extension.py
```

For the browser smoke test, install Playwright locally with `npm install --no-save --package-lock=false playwright`, run `npx playwright install chromium`, then `npm run test:chrome`. The test uses a disposable browser profile, sample data and a simulated clipboard. Set `CHROME_BIN` to use an existing Chrome for Testing executable.

To add a CLI processor, subclass `BaseProcessor` or `CsvProcessor` and register it with `@processor_registry.register`. Register CLI commands in `src/quick_scripts/commands/__init__.py`. Browser transforms live in `extension/processors.js`.

For a new release, increment the three-part version in `extension/manifest.json`, run the tests and packaging command, then push the reviewed commit. Publish the matching `vX.Y.Z` tag as a stable GitHub release with both files from `dist/`. Keep the asset names `quick-scripts-chrome.zip` and `quick-scripts-mac.zip` unchanged. The Mac updater uses the standalone ZIP as its payload.
