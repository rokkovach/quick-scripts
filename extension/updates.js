const HOST = "com.rokkovach.quick_scripts";
const DAY = 86_400_000;

export async function checkForUpdate(runtime, channel) {
  if (channel === "mac") {
    const reply = await runtime.sendNativeMessage(HOST, { action: "check" });
    if (reply.status === "current" && reply.version !== runtime.getManifest().version) {
      return { status: "reload", version: reply.version };
    }
    return reply;
  }
  if (channel === "chrome") {
    const check = await runtime.requestUpdateCheck();
    if (check.status === "update_available") return { status: "reload", version: check.version };
    return { status: check.status === "no_update" ? "current" : "throttled" };
  }
  return { status: "development" };
}

export async function installRelease(runtime, version) {
  const reply = await runtime.sendNativeMessage(HOST, { action: "install", version });
  if (reply.status === "installed" && reply.version === version) {
    return { status: "reload", version };
  }
  return { status: "error", message: reply.message || "Update failed. Check again." };
}

async function saveUpdate(api, result) {
  const update = { ...result, from: api.runtime.getManifest().version };
  await api.storage.local.set({ update });
}

// Only the optional Mac installer registers this module as a service worker.
// No polling, alarms, clipboard access, or network activity until opted in.
export async function onStartup(api) {
  const { runtime, storage } = api;
  const prefs = await storage.local.get({ autoUpdate: false, checkedAt: 0 });
  if (!prefs.autoUpdate || Date.now() - prefs.checkedAt < DAY) return;
  await storage.local.set({ checkedAt: Date.now() });
  try {
    let next = await checkForUpdate(runtime, "mac");
    if (next.status === "available") {
      if (!(await storage.local.get("autoUpdate")).autoUpdate) return;
      next = await installRelease(runtime, next.version);
    }
    await saveUpdate(api, next);
    if (next.status === "reload" && !(await runtime.getContexts({ contextTypes: ["POPUP", "TAB"] })).length) {
      runtime.reload();
    }
  } catch {
    await saveUpdate(api, { status: "error", message: "Automatic update failed. Check the Mac updater and retry." });
  }
}

if (typeof ServiceWorkerGlobalScope !== "undefined") {
  chrome.runtime.onStartup.addListener(() => onStartup(chrome));
}

export async function setupUpdates() {
  const el = id => document.getElementById(id);
  const manifest = chrome.runtime.getManifest();
  const native = manifest.permissions.includes("nativeMessaging");
  const unpacked = (await chrome.management.getSelf()).installType === "development";
  const channel = native ? "mac" : unpacked ? "development" : "chrome";
  const button = el("update");
  const auto = el("auto-update");
  const status = el("update-status");
  const badge = el("settings");
  el("version").textContent = "v" + manifest.version;
  el("instructions").hidden = !unpacked || native;
  if (channel === "development") {
    status.textContent = "Unpacked build. Set up the Mac updater once to install releases here. Reloading local files clears session history.";
    button.hidden = false;
    button.textContent = "Reload local files";
    button.onclick = () => chrome.runtime.reload();
    return;
  }

  let state = { status: "idle" };
  function show(next) {
    state = next;
    button.disabled = false;
    const pending = state.status === "available" || state.status === "reload";
    badge.classList.toggle("available", pending);
    button.textContent = state.status === "available" ? "Install v" + state.version
      : state.status === "reload" ? "Reload to apply" : "Check for updates";
    status.textContent = ({
      idle: native ? "Check GitHub for a new release, then install it here." : "Chrome installs updates automatically when idle.",
      current: "You're up to date.",
      available: "Version " + state.version + " is available from GitHub.",
      throttled: "Chrome has limited update checks. Try again later.",
      reload: "Version " + state.version + " is ready. Reloading clears open work and session history.",
      error: state.message,
    })[state.status] || "Could not check for updates. Try again.";
  }

  async function run() {
    if (button.disabled) return;
    if (state.status === "reload") return chrome.runtime.reload();
    button.disabled = true;
    const install = state.status === "available";
    status.textContent = install ? "Installing update…" : "Checking for updates…";
    try {
      const next = install
        ? await installRelease(chrome.runtime, state.version)
        : await checkForUpdate(chrome.runtime, channel);
      if (native) await saveUpdate(chrome, next);
      show(next);
    } catch {
      show({ status: "error", message: native
        ? "Cannot reach the Mac updater. Check the installation and try again."
        : "Chrome could not check for updates. Try again later." });
    }
  }

  if (native) {
    el("auto-label").hidden = el("auto-note").hidden = false;
    const { autoUpdate, update } = await chrome.storage.local.get(["autoUpdate", "update"]);
    auto.checked = !!autoUpdate;
    auto.onchange = () => chrome.storage.local.set({ autoUpdate: auto.checked });
    if (update?.from === manifest.version && update.status !== "current") state = update;
  }
  show(state);
  button.onclick = run;
  button.hidden = false;
}
