import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { nextClips } from "../extension/history.js";
import { checkForUpdate, installRelease, onStartup } from "../extension/updates.js";

test("session clips deduplicate, move to front and respect both limits", () => {
  let clips = [];
  for (let i = 0; i < 10; i++) clips = nextClips(clips, String(i), "Copied JSON");
  assert.deepEqual(clips.map(c => c.text), ["9","8","7","6","5","4","3","2"]);
  clips = nextClips(clips, "4", "Pasted JSON");
  assert.equal(clips[0].kind, "Pasted JSON");
  assert.equal(clips[0].text, "4");
  assert.deepEqual(clips.map(c => c.text), ["4","9","8","7","6","5","3","2"]);
  assert.equal(nextClips(clips, "é".repeat(32769), "Pasted JSON"), clips);
  assert.equal(nextClips(clips, "a".repeat(65536), "Copied CSV")[0].text.length, 65536);
});

test("plain build has no background, site access or required clipboard permission", () => {
  const manifest = JSON.parse(readFileSync(new URL("../extension/manifest.json", import.meta.url)));
  assert.equal(manifest.incognito, "split");
  assert.deepEqual(manifest.permissions, ["storage"]);
  assert.deepEqual(manifest.optional_permissions, ["clipboardRead"]);
  for (const key of ["background","host_permissions","content_scripts","externally_connectable"]) {
    assert.equal(manifest[key], undefined);
  }
  assert.match(manifest.content_security_policy.extension_pages, /connect-src 'none'/);
});

test("Chrome and plain unpacked channels never try native messaging", async () => {
  assert.deepEqual(await checkForUpdate({}, "development"), { status: "development" });
  for (const [status, expected] of [["no_update", "current"], ["throttled", "throttled"], ["update_available", "reload"]]) {
    const reply = await checkForUpdate({ requestUpdateCheck: async () => ({ status, version: "2.0.0" }) }, "chrome");
    assert.equal(reply.status, expected);
  }
});

function fixture() {
  const messages = [];
  const prefs = { autoUpdate: true, checkedAt: 0 };
  const runtime = {
    getManifest: () => ({ version: "0.1.0" }),
    sendNativeMessage: async (name, body) => {
      assert.equal(name, "com.rokkovach.quick_scripts");
      messages.push(body);
      return { status: body.action === "check" ? "available" : "installed", version: "0.2.0" };
    },
    getContexts: async () => [],
    reload: () => messages.push("reload"),
  };
  const storage = { local: { get: async () => prefs, set: async patch => Object.assign(prefs, patch) } };
  return { messages, prefs, runtime, storage };
}

test("automatic startup update is opt-in and limited to once a day", async () => {
  const api = fixture();
  api.prefs.autoUpdate = false;
  await onStartup(api);
  assert.deepEqual(api.messages, []);
  api.prefs.autoUpdate = true;
  await onStartup(api);
  await onStartup(api);
  assert.deepEqual(api.messages, [{ action: "check" }, { action: "install", version: "0.2.0" }, "reload"]);
  assert.equal(api.prefs.update.status, "reload");
});

test("background updates never interrupt an open editor and failed checks back off", async () => {
  const api = fixture();
  api.runtime.getContexts = async () => [{}];
  await onStartup(api);
  assert.equal(api.messages.length, 2);
  assert.equal(api.prefs.update.status, "reload");
  api.prefs.checkedAt = 0;
  let checks = 0;
  api.runtime.sendNativeMessage = async () => { checks++; throw Error("offline"); };
  await onStartup(api);
  await onStartup(api);
  assert.equal(checks, 1);
  assert.equal(api.prefs.update.status, "error");
});

test("manual update requires a matching release and detects a pending reload", async () => {
  const { runtime } = fixture();
  assert.equal((await installRelease(runtime, "0.3.0")).status, "error");
  runtime.sendNativeMessage = async () => ({ status: "current", version: "0.2.0" });
  assert.equal((await checkForUpdate(runtime, "mac")).status, "reload");
});
