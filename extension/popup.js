import { forgetClip, getClips, rememberClip } from "./history.js";
import { setupUpdates } from "./updates.js";

const el = id => document.getElementById(id);
const input = el("input");
const output = el("output");
const copy = el("copy-result");
const download = el("download");
const extras = el("extras");
const convertMap = el("convert-map");
const preferences = el("preferences");
const access = { permissions: ["clipboardRead"] };
const incognito = chrome.extension.inIncognitoContext;
const MiB = 1024 ** 2;
const INPUT_PREVIEW = 32 * 1024;
const OUTPUT_PREVIEW = 24 * 1024;
const hints = {
  format: "Formatted JSON will appear here",
  minify: "Compact JSON will appear here",
  csv: "Use an object or array of objects",
  anonymize: "Masked JSON will appear here",
  hashmap: "{name=Ada, active=true}",
  names: "Use an array with name fields",
  "user-fields": "Use a result array of users",
  "user-roles-csv": "Use a result array with userRoles",
};
let mode = "format";
let source = "";
let result = "";
let filename = "";
let worker, timer, idleTimer, noticeTimer;
let working = false;
let revision = 0;
const defaults = { density: "standard", indent: 2, split: 40 };
let layout = { ...defaults };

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
  noticeTimer = setTimeout(() => { box.hidden = true; }, 2000);
}

function showText(text, error = false) {
  output.classList.toggle("error", error);
  output.classList.remove("numbered");
  output.hidden = !text;
  el("placeholder").hidden = !!text;
  output.textContent = text;
  output.scrollTop = 0;
}

// Number and highlight small previews with text nodes only. Bound the number
// of tokens too, since even a short array may hold thousands of tiny values.
function preview(text) {
  const visible = text.slice(0, OUTPUT_PREVIEW);
  if (mode.endsWith("csv") || text.length > 12_000) return showText(visible);
  const tokens = /"(?:[^"\\]|\\.)*"|true|false|null|-?[\d.eE+-]+|\n/g;
  const matches = text.match(tokens);
  if (!matches || matches.length > 512) return showText(visible);
  const fragment = document.createDocumentFragment();
  function line() {
    const marker = document.createElement("span");
    marker.className = "line";
    marker.ariaHidden = "true";
    fragment.append(marker);
  }
  line();
  let start = 0;
  for (const token of matches) {
    const pos = text.indexOf(token, start);
    if (pos > start) fragment.append(text.slice(start, pos));
    start = pos + token.length;
    if (token === "\n") {
      fragment.append("\n");
      line();
    } else {
      const span = document.createElement("span");
      span.textContent = token;
      span.className = token[0] !== '"' ? "scalar" : text[start] === ":" ? "key" : "value";
      fragment.append(span);
    }
  }
  fragment.append(text.slice(start));
  output.replaceChildren(fragment);
  output.className = "numbered";
  output.hidden = false;
  output.scrollTop = 0;
  el("placeholder").hidden = true;
}

function displayInput(text) {
  source = text;
  document.body.classList.toggle("empty", !text);
  const limited = text.length > INPUT_PREVIEW;
  input.readOnly = limited;
  const visible = limited ? text.slice(0, INPUT_PREVIEW) : text;
  if (input.value !== visible) {
    input.value = visible;
    input.scrollTop = 0;
  }
  el("clear").hidden = !text;
  el("input-size").textContent = "";
}

function releaseWorker() {
  clearTimeout(idleTimer);
  worker?.terminate();
  worker = null;
  working = false;
}

function processText(text, { auto = false, paste = false, delay = 0, name = "" } = {}) {
  const ticket = ++revision;
  clearTimeout(timer);
  clearTimeout(idleTimer);
  if (working || !text) releaseWorker();
  result = "";
  copy.disabled = download.disabled = true;
  convertMap.hidden = true;
  convertMap.onclick = null;
  el("metrics").textContent = "";
  showText("");
  filename = name;
  if (!auto) displayInput(text);
  if (!text) return;
  el("metrics").textContent = "Processing…";
  timer = setTimeout(() => {
    worker ??= new Worker("worker.js", { type: "module" });
    working = true;
    worker.onmessage = ({ data }) => {
      if (ticket !== revision) return;
      working = false;
      worker.onmessage = worker.onerror = null;
      // Small, consecutive edits reuse a warm worker. Drop large heaps immediately.
      if (text.length > 256 * 1024 || data.bytes > MiB || data.skip) releaseWorker();
      else idleTimer = setTimeout(releaseWorker, 10_000);
      if (data.skip) {
        el("metrics").textContent = "";
        return;
      }
      if (auto) displayInput(text);
      el("input-size").textContent = sizeLabel(data.inputBytes) + (input.readOnly ? " · preview" : "");
      if (data.error) {
        // Offer an explicit conversion for pasted maps. Keep Format strict and
        // never reinterpret text read automatically from the clipboard.
        if (mode === "format" && data.error.startsWith("Invalid JSON") &&
            /^\s*\{[^{}[\],:=]+=/.test(text.slice(0, 512))) {
          el("metrics").textContent = "Looks like a Java HashMap";
          el("placeholder").hidden = true;
          convertMap.hidden = false;
          convertMap.onclick = () => chooseTool("hashmap", text, { paste, name });
          return;
        }
        el("metrics").textContent = "Check input";
        showText(data.error, true);
        return;
      }
      result = data.result;
      preview(result);
      const time = data.ms ? data.ms + " ms" : "<1 ms";
      const clipped = result.length > OUTPUT_PREVIEW;
      el("metrics").textContent = (clipped ? "Preview · " : "") + sizeLabel(data.bytes) + " · " + time;
      copy.disabled = download.disabled = false;
      if (paste && mode !== "anonymize" && el("remember").checked) {
        const kind = mode === "hashmap" ? "Pasted HashMap" : "Pasted JSON";
        rememberClip(text, kind)?.catch(() => notice("Could not save this paste to history."));
      }
    };
    worker.onerror = () => {
      if (ticket !== revision) return;
      releaseWorker();
      el("metrics").textContent = "";
      showText("Processing failed. Reopen Quick Scripts and try again.", true);
    };
    worker.postMessage({ text, mode, seed: el("seed").value, auto, indent: layout.indent });
  }, delay);
}

const splitter = el("split");
const workspace = el("workspace");
function setSplit(percent) {
  layout.split = Math.max(30, Math.min(68, Math.round(percent)));
  workspace.style.setProperty("--split", layout.split + "%");
  splitter.setAttribute("aria-valuenow", layout.split);
}

function updateLayout(next, save = true) {
  const { density, indent, split } = { ...defaults, ...next };
  const changeIndent = layout.indent !== indent;
  layout = { density, indent, split };
  document.documentElement.dataset.density = layout.density;
  setSplit(layout.split);
  for (const option of document.querySelectorAll(".options input")) {
    const selection = layout[option.name];
    option.checked = option.value === (selection === "\t" ? "tab" : String(selection));
  }
  if (save) chrome.storage.local.set({ layout });
  if (changeIndent && source && mode !== "minify" && !mode.endsWith("csv")) {
    processText(source, { name: filename });
  }
}

el("layout-panel").onchange = ({ target }) => {
  const value = target.name !== "indent" ? target.value :
    target.value === "tab" ? "\t" : Number(target.value);
  updateLayout({ ...layout, [target.name]: value });
};
el("reset-layout").onclick = () => updateLayout(defaults);
splitter.ondblclick = () => updateLayout({ ...layout, split: defaults.split });
splitter.onkeydown = event => {
  const step = event.shiftKey ? 10 : 2;
  const positions = { ArrowUp: layout.split - step, ArrowDown: layout.split + step,
    Home: 30, End: 68, Enter: defaults.split };
  if (!Object.hasOwn(positions, event.key)) return;
  event.preventDefault();
  setSplit(positions[event.key]);
  chrome.storage.local.set({ layout });
};
splitter.onpointerdown = event => {
  if (event.button !== 0 || !event.isPrimary) return;
  const origin = event.clientY;
  const start = layout.split;
  const height = workspace.clientHeight;
  splitter.setPointerCapture(event.pointerId);
  splitter.onpointermove = move => setSplit(start + (move.clientY - origin) / height * 100);
};
splitter.onlostpointercapture = () => {
  splitter.onpointermove = null;
  chrome.storage.local.set({ layout });
};

function chooseTool(tool, text = source, options = { name: filename }) {
  mode = tool;
  const buttons = document.querySelectorAll("[data-tool]");
  for (const button of buttons) button.setAttribute("aria-pressed", button.dataset.tool === tool);
  const other = extras.querySelector('[aria-pressed="true"]');
  el("more").setAttribute("aria-pressed", !!other);
  el("more").querySelector("span").textContent = other?.dataset.label || other?.textContent || "More";
  extras.hidePopover();
  const map = tool === "hashmap";
  el("drop-title").textContent = map ? "Drop a Java HashMap here" : "Drop JSON here";
  el("input-label").textContent = map ? "HashMap" : "Input";
  input.setAttribute("aria-label", map ? "Java HashMap input" : "JSON input");
  el("mask-tools").hidden = mode !== "anonymize";
  el("format").textContent = mode.endsWith("csv") ? "CSV" : "JSON";
  el("placeholder").textContent = hints[tool];
  const specialized = !!other || tool === "csv";
  el("hint").hidden = specialized;
  el("shape").hidden = !specialized;
  el("shape").textContent = hints[tool];
  processText(text, options);
  if (!text) input.focus();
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

async function readFile(file) {
  if (!file) return;
  if (file.size > 8 * MiB) return notice("Files can be up to 8 MiB.");
  const ticket = revision;
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer());
    if (ticket === revision) processText(text, { name: file.name.replace(/\.(?:json|txt|log|map)$/i, "") });
  } catch {
    notice("Could not read the file. Choose a UTF-8 text file.");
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
  } catch {
    return notice("Could not copy. Download the result instead.");
  }
  if (kind && el("remember").checked) {
    try { await rememberClip(text, kind); }
    catch { return notice("Copied. Could not save to history."); }
  }
  notice("Copied to clipboard");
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

if (!navigator.platform.startsWith("Mac")) {
  el("shortcut").textContent = "Ctrl ↵";
  el("paste-mod").textContent = "Ctrl";
}
document.onkeydown = event => {
  if (event.key === "Escape" && preferences.open) {
    event.preventDefault();
    preferences.close();
  } else if (event.key === "Enter" && (event.ctrlKey || event.metaKey) && !document.querySelector("dialog[open]")) {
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
    entries.length ? "Select JSON or a HashMap to reuse it. History clears when Chrome restarts." :
    "Paste JSON or a HashMap, or copy a result. Clips over 64 KiB are skipped.";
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
      if (kind === "Pasted HashMap") return chooseTool("hashmap", text, {});
      if (mode === "hashmap") return chooseTool("format", text, {});
      processText(text);
    };
    const remove = document.createElement("button");
    remove.textContent = "Forget";
    remove.onclick = async () => { await forgetClip(text); renderHistory(); };
    row.append(restore, recopy, remove);
    el("clips").append(row);
  }
}

el("history-panel").onclose = () => el("clips").replaceChildren();
el("history").onclick = async () => {
  await renderHistory();
  el("history-panel").showModal();
};
el("clear-history").onclick = async () => { await forgetClip(); renderHistory(); };
el("remember").onchange = async event => {
  const remember = event.target.checked;
  await Promise.all([chrome.storage.local.set({ remember }), remember || forgetClip()]);
};
const speed = el("rain-speed");
const density = el("rain-density");
// Start on opposite sides, with the first distant column inside the preview.
const strips = [
  { strip: el("distant"), start: 4 },
  { strip: el("near"), start: 20 },
];

function showRainValue(slider, label) {
  slider.style.setProperty("--fill", (slider.valueAsNumber / Number(slider.max)) * 100 + "%");
  slider.setAttribute("aria-valuetext", label);
  el(slider.id + "-value").value = label;
  document.body.classList.toggle("rain-still", !speed.valueAsNumber || !density.valueAsNumber);
}

// Keep the two CSS transforms on the compositor. Updating playback rate preserves
// the current position when the slider moves, including in the live preview.
function applySpeed() {
  const rate = speed.valueAsNumber;
  showRainValue(speed, rate ? rate.toFixed(1) + "×" : "Paused");
  for (const layer of document.querySelectorAll(".rain svg")) {
    for (const animation of layer.getAnimations()) animation.updatePlaybackRate(rate);
  }
}

// CSS creates fresh animations when the popup switches views or motion resumes.
document.addEventListener("animationstart", event => {
  if (event.animationName === "fall" && speed.valueAsNumber !== 1) {
    for (const animation of event.target.getAnimations()) animation.updatePlaybackRate(speed.valueAsNumber);
  }
});

function applyDensity() {
  const percent = density.valueAsNumber;
  showRainValue(density, percent + "%");
  // A stride coprime to the 25 columns spreads gaps across each strip.
  for (const { strip, start } of strips) {
    const count = strip.children.length;
    const visible = Math.round(count * percent / 100);
    for (let i = 0; i < count; i++) {
      const rank = ((i + count - start) * 9) % count;
      strip.children[i].toggleAttribute("hidden", rank >= visible);
    }
  }
}

function saveRain() {
  chrome.storage.local.set({ rain: { speed: speed.valueAsNumber, density: density.valueAsNumber } });
}

function setRain({ speed: rate, density: percent } = {}) {
  speed.value = Number.isFinite(rate) ? rate : speed.defaultValue;
  density.value = Number.isFinite(percent) ? percent : density.defaultValue;
  applyDensity();
  applySpeed();
}

speed.oninput = applySpeed;
density.oninput = applyDensity;
speed.onchange = density.onchange = saveRain;
el("reset-rain").onclick = () => { setRain(); saveRain(); };
preferences.onclose = () => el("settings").focus();
el("settings").onclick = async () => {
  el("revoke").hidden = !await chrome.permissions.contains(access);
  preferences.show();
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
const prefs = await chrome.storage.local.get({ remember: true, autoPaste: false, layout: defaults, rain: {} });
setRain(prefs.rain ?? {});
// Avoid a flash at full density while Chrome is reading the saved preferences.
el("rain").hidden = false;
updateLayout(prefs.layout, false);
el("remember").checked = prefs.remember && !incognito;
if (!incognito && !prefs.remember) await forgetClip();
el("remember").disabled = el("auto-paste").disabled = incognito;
if (!incognito && prefs.autoPaste && await chrome.permissions.contains(access)) {
  el("auto-paste").checked = true;
  if (!revision) readClipboard(true);
}
