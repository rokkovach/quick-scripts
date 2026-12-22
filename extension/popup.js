import { forgetClip, getClips, rememberClip } from "./history.js";
import { setupUpdates } from "./updates.js";

const el = id => document.getElementById(id);
const input = el("input");
const output = el("output");
const copy = el("copy-result");
const download = el("download");
const extras = el("extras");
const access = { permissions: ["clipboardRead"] };
const incognito = chrome.extension.inIncognitoContext;
const MiB = 1024 ** 2;
const INPUT_PREVIEW = 128 * 1024;
const OUTPUT_PREVIEW = 48 * 1024;
const hints = {
  format: "Formatted JSON will appear here",
  minify: "Compact JSON will appear here",
  csv: "Use an object, an array of objects or a result array",
  anonymize: "Masked JSON will appear here",
  names: "Use an array of objects with name fields",
  "user-fields": "Use an object with a result array of users",
  "user-roles-csv": "Use a result array with userRoles groups",
};
let mode = "format";
let source = "";
let result = "";
let filename = "";
let worker, timer, noticeTimer;
let working = false;
let revision = 0;

function sizeLabel(bytes) {
  if (bytes < 1024) return bytes + " B";
  if (bytes < MiB) return (bytes / 1024).toFixed(1) + " KiB";
  return (bytes / MiB).toFixed(1) + " MiB";
}

function notice(message) {
  const box = el("notice");
  clearTimeout(noticeTimer);
  box.hidden = false;
  box.textContent = message;
  noticeTimer = setTimeout(() => { box.hidden = true; }, 2800);
}

function showText(text, error = false) {
  output.classList.toggle("error", error);
  output.hidden = !text;
  el("placeholder").hidden = !!text;
  output.textContent = text;
  output.scrollTop = 0;
}

// Color short previews using text nodes only. Never treat pasted content as HTML.
function preview(text) {
  showText(text.slice(0, OUTPUT_PREVIEW));
  if (mode.endsWith("csv") || text.length > 12_000) return;
  const fragment = document.createDocumentFragment();
  const tokens = /"(?:[^"\\]|\\.)*"|true|false|null|-?[\d.eE+-]+/g;
  let start = 0;
  for (const token of text.matchAll(tokens)) {
    const span = document.createElement("span");
    span.textContent = token[0];
    span.className = token[0][0] !== '"' ? "scalar" :
      text[token.index + token[0].length] === ":" ? "key" : "value";
    fragment.append(text.slice(start, token.index), span);
    start = token.index + token[0].length;
  }
  fragment.append(text.slice(start));
  output.replaceChildren(fragment);
}

function resetResult() {
  result = "";
  copy.disabled = download.disabled = true;
  el("metrics").textContent = "";
  showText("");
}

function displayInput(text) {
  source = text;
  const limited = text.length > INPUT_PREVIEW;
  input.readOnly = limited;
  const visible = limited ? text.slice(0, INPUT_PREVIEW) : text;
  if (input.value !== visible) input.value = visible;
  el("clear").hidden = !text;
  el("example").hidden = !!text;
  el("input-size").textContent = text ? sizeLabel(new Blob([text]).size) + (limited ? " · preview" : "") : "";
}

function processText(text, { auto = false, paste = false, delay = 0, name = "" } = {}) {
  const ticket = ++revision;
  clearTimeout(timer);
  if (working) {
    worker.terminate();
    worker = null;
    working = false;
  }
  resetResult();
  filename = name;
  if (!auto) displayInput(text);
  if (!text.trim()) return;
  el("metrics").textContent = "Processing…";
  timer = setTimeout(() => {
    worker ??= new Worker("worker.js", { type: "module" });
    working = true;
    worker.onmessage = ({ data }) => {
      if (ticket !== revision) return;
      working = false;
      if (data.skip || (auto && data.error)) {
        el("metrics").textContent = "";
        return;
      }
      if (auto) displayInput(text);
      if (data.error) {
        el("metrics").textContent = "Check input";
        showText(data.error, true);
        return;
      }
      result = data.result;
      preview(result);
      const clipped = result.length > OUTPUT_PREVIEW;
      const time = data.ms ? data.ms + " ms" : "<1 ms";
      el("metrics").textContent = (clipped ? "Preview · " : "") + sizeLabel(data.bytes) + " · " + time;
      copy.disabled = download.disabled = false;
      if (paste && mode !== "anonymize") rememberClip(text, "Pasted JSON");
    };
    worker.onerror = () => {
      working = false;
      worker?.terminate();
      worker = null;
      el("metrics").textContent = "";
      showText("Processing failed. Reopen Quick Scripts and try again.", true);
    };
    worker.postMessage({ text, mode, seed: el("seed").value, auto });
  }, delay);
}

function chooseTool(tool) {
  mode = tool;
  const buttons = document.querySelectorAll("[data-tool]");
  for (const button of buttons) button.setAttribute("aria-pressed", button.dataset.tool === tool);
  const other = extras.querySelector('[aria-pressed="true"]');
  el("more").setAttribute("aria-pressed", !!other);
  el("more").querySelector("span").textContent = other?.textContent || "More";
  extras.hidePopover();
  el("mask-tools").hidden = mode !== "anonymize";
  el("format").textContent = mode.endsWith("csv") ? "CSV" : "JSON";
  el("placeholder").querySelector("span").textContent = hints[tool];
  processText(source, { name: filename });
}

for (const button of document.querySelectorAll("[data-tool]")) {
  button.onclick = () => chooseTool(button.dataset.tool);
}
el("seed").oninput = () => processText(source, { delay: 120, name: filename });
input.oninput = event => {
  const paste = event.inputType === "insertFromPaste";
  processText(input.value, { paste, delay: paste ? 0 : 140 });
};
input.onpaste = event => {
  const text = event.clipboardData.getData("text/plain");
  if (text.length > INPUT_PREVIEW || input.readOnly) {
    event.preventDefault();
    if (text.length > 8 * MiB) return notice("Input exceeds 8 MiB.");
    processText(text, { paste: true });
  }
};
el("clear").onclick = () => { processText(""); input.focus(); };
el("example").onclick = () => {
  const people = [
    { id: 1, name: "Ada", email: "ada@example.com" },
    { id: 2, name: "Sam", email: "sam@example.com" },
  ];
  if (mode.startsWith("user-")) {
    processText(JSON.stringify({ result: people.map(({ id, name, email }) => ({
      id, firstName: name, email, userRoles: { team: [id === 1 ? "admin" : "editor"] },
    })) }));
  } else processText(JSON.stringify(people));
};

async function readFile(file) {
  if (!file) return;
  if (file.size > 8 * MiB) return notice("Files can be up to 8 MiB.");
  const ticket = revision;
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer());
    if (ticket === revision) processText(text, { name: file.name.replace(/\.json$/i, "") });
  } catch {
    notice("Could not read the file. Choose a UTF-8 JSON file.");
  }
}

el("open").onclick = () => el("file").click();
el("file").onchange = event => {
  readFile(event.target.files[0]);
  event.target.value = "";
};
document.ondragover = event => {
  if (!event.dataTransfer.types.includes("Files")) return;
  event.preventDefault();
  el("source").classList.add("drag");
};
document.ondragleave = event => {
  if (!event.relatedTarget) el("source").classList.remove("drag");
};
document.ondrop = event => {
  el("source").classList.remove("drag");
  if (!event.dataTransfer.files.length) return;
  event.preventDefault();
  if (event.dataTransfer.files.length > 1) return notice("Drop one file at a time.");
  readFile(event.dataTransfer.files[0]);
};

async function readClipboard(auto = false) {
  const ticket = revision;
  try {
    if (!auto && !await chrome.permissions.request(access)) throw new Error();
    const text = await navigator.clipboard.readText();
    if (revision !== ticket) return;
    if (!text.trim() || text.length > 8 * MiB) {
      if (!auto) notice(text.trim() ? "Input exceeds 8 MiB." : "Clipboard has no text.");
      return;
    }
    processText(text, { auto, paste: !auto });
  } catch {
    if (!auto) { input.focus(); notice("Use your paste shortcut in the input box."); }
  }
}

el("paste").onclick = () => readClipboard();
async function writeClipboard(text, kind) {
  try {
    await navigator.clipboard.writeText(text);
    notice("Copied to clipboard");
    if (kind) rememberClip(text, kind);
  } catch {
    notice("Could not copy. Download the result instead.");
  }
}
copy.onclick = () => writeClipboard(result, "Copied " + el("format").textContent);
download.onclick = () => {
  const csv = mode.endsWith("csv");
  const url = URL.createObjectURL(new Blob([result], { type: csv ? "text/csv" : "application/json" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = (filename || "quick-scripts") + "-" + mode + (csv ? ".csv" : ".json");
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
};

if (!navigator.platform.startsWith("Mac")) el("shortcut").textContent = "Ctrl ↵";
document.onkeydown = event => {
  if (event.key === "Enter" && (event.ctrlKey || event.metaKey) && !document.querySelector("dialog[open]")) {
    event.preventDefault();
    copy.click();
  }
};
for (const button of document.querySelectorAll("[data-close]")) {
  button.onclick = () => button.closest("dialog").close();
}

async function renderHistory() {
  const entries = incognito || !el("remember").checked ? [] : await getClips();
  el("clips").replaceChildren();
  el("clear-history").disabled = !entries.length;
  el("history-note").textContent = incognito ? "History is off in Incognito." :
    !el("remember").checked ? "Turn on recent clips in Settings to use history." :
    entries.length ? "Select JSON to reuse it, or copy a clip. History clears when Chrome restarts." :
    "Paste JSON or copy a result to keep it here for this session. Clips over 64 KiB are skipped.";
  for (const { text, kind } of entries) {
    const row = document.createElement("div");
    row.className = "clip";
    const restore = document.createElement("button");
    const caption = document.createElement("small");
    caption.textContent = kind + " · " + sizeLabel(new Blob([text]).size);
    const snippet = document.createElement("code");
    snippet.textContent = text.trim().slice(0, 100);
    restore.append(caption, snippet);
    const recopy = document.createElement("button");
    recopy.textContent = "Copy";
    recopy.onclick = () => {
      el("history-panel").close();
      writeClipboard(text);
    };
    restore.onclick = () => {
      if (kind.endsWith("CSV")) return recopy.click();
      el("history-panel").close();
      processText(text);
    };
    const remove = document.createElement("button");
    remove.textContent = "Forget";
    remove.onclick = async () => { await forgetClip(text); renderHistory(); };
    row.append(restore, recopy, remove);
    el("clips").append(row);
  }
}

el("history").onclick = async () => {
  await renderHistory();
  el("history-panel").showModal();
};
el("clear-history").onclick = async () => { await forgetClip(); renderHistory(); };
el("remember").onchange = async event => {
  const remember = event.target.checked;
  await Promise.all([chrome.storage.local.set({ remember }), remember || forgetClip()]);
};
el("settings").onclick = async () => {
  el("revoke").hidden = !await chrome.permissions.contains(access);
  el("preferences").showModal();
};
el("auto-paste").onchange = async event => {
  const autoPaste = event.target.checked && await chrome.permissions.request(access);
  event.target.checked = autoPaste;
  el("revoke").hidden = !await chrome.permissions.contains(access);
  await chrome.storage.local.set({ autoPaste });
};
el("revoke").onclick = async () => {
  await chrome.permissions.remove(access);
  el("auto-paste").checked = false;
  el("revoke").hidden = true;
  await chrome.storage.local.set({ autoPaste: false });
};

setupUpdates();
const prefs = await chrome.storage.local.get({ remember: true, autoPaste: false });
el("remember").checked = prefs.remember && !incognito;
if (!incognito && !prefs.remember) await forgetClip();
el("remember").disabled = el("auto-paste").disabled = incognito;
if (!incognito && prefs.autoPaste && await chrome.permissions.contains(access)) {
  el("auto-paste").checked = true;
  if (!revision) readClipboard(true);
}
