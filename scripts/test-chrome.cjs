// Run with Playwright and its Chromium browser, or set CHROME_BIN to Chrome for Testing.
const assert = require("node:assert/strict");
const { chromium } = require("playwright");
const { createHash } = require("node:crypto");
const { realpathSync, readFileSync } = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const folder = realpathSync(path.join(root, "extension"));
const id = createHash("sha256").update(folder, process.platform === "win32" ? "utf16le" : "utf8")
  .digest("hex").slice(0, 32).replace(/./g, c => String.fromCharCode(97 + parseInt(c, 16)));

async function exercise(browser) {
  let page = browser.pages()[0];
  const errors = [];
  browser.setDefaultTimeout(5000);
  browser.on("weberror", e => errors.push(e.error().message));
  browser.on("console", msg => { if (msg.type() === "error") errors.push(msg.text()); });
  // Keep the system clipboard untouched. Chrome storage, workers and downloads are real.
  await browser.addInitScript(() => {
    if (location.protocol !== "chrome-extension:") return;
    window.reads = 0;
    Object.defineProperty(navigator, "clipboard", { value: {
      async readText() { window.reads++; return window.sample ?? '{"pasted":true}'; },
      async writeText(text) { window.copied = text; },
    } });
    chrome.permissions.request = async () => true;
    chrome.permissions.contains = async () => true;
  });
  const click = selector => page.click(selector);
  const output = () => page.textContent("#output");
  const enterSample = () => page.fill("#input", JSON.stringify([
    { id: 1, name: "Ada", email: "ada@example.com" },
    { id: 2, name: "Sam", email: "sam@example.com" },
  ]));
  const ready = () => page.waitForSelector("#copy-result:enabled");
  async function shot(name) {
    if (process.env.QS_SCREENSHOTS) await page.locator("body").screenshot({
      path: path.join(process.env.QS_SCREENSHOTS, name + ".png"),
    });
  }
  async function checkDropTarget() {
    const layout = await page.evaluate(() => {
      const box = selector => document.querySelector(selector).getBoundingClientRect();
      const source = box("#source");
      const prompt = box("#welcome");
      const paste = box("#paste");
      const open = box("#open");
      const nav = document.querySelector("nav");
      const header = box("header");
      const body = box("body");
      const panel = box("#workspace");
      const gutter = panel.left - body.left;
      return {
        fits: nav.scrollWidth <= nav.clientWidth && document.body.scrollWidth <= 512 &&
          body.height <= 600 && header.height <= 36 &&
          box("nav").right < box("#history").left && box("nav").top === header.top,
        padded: gutter >= 14 && body.right - panel.right === gutter && body.bottom - panel.bottom === gutter &&
          header.top - body.top >= 10 && panel.top - header.bottom >= 10,
        spaced: prompt.top > source.top && prompt.bottom < paste.top && paste.bottom < source.bottom,
        aligned: paste.right < open.left && paste.top === open.top && paste.height === open.height && paste.width === open.width,
        clickable: document.elementFromPoint(prompt.x + prompt.width / 2, prompt.y + prompt.height / 2)?.id === "input",
      };
    });
    assert.deepEqual(layout, { fits: true, padded: true, spaced: true, aligned: true, clickable: true });
  }

  const url = "chrome-extension://" + id + "/popup.html";
  async function openPopup() {
    await page.goto(url);
    // The popup removes this attribute after loading preferences. Auto-paste
    // can immediately hide the rain again via CSS, so check the attribute.
    await page.waitForSelector("#rain:not([hidden])", { state: "attached" });
  }
  async function reopen() {
    const next = await browser.newPage();
    await page.close();
    page = next;
    await openPopup();
  }
  async function openSettings() {
    await click("#settings");
    // The permission check completes asynchronously before the preview opens.
    await page.waitForSelector("#preferences[open]");
  }
  async function reduceMotion() {
    await page.emulateMedia({ reducedMotion: "reduce" });
    // Wait for the media query to apply and any pending hover transitions to finish.
    await page.waitForFunction(() => matchMedia("(prefers-reduced-motion: reduce)").matches &&
      document.getAnimations().length === 0);
  }
  await openPopup();
  await page.waitForSelector("#input");
  await page.waitForSelector("#rain");
  assert.equal(await page.evaluate(() => window.reads), 0);
  assert.equal(page.workers().length, 0);
  const rainStates = () => page.locator("#rain").evaluate(rain =>
    rain.getAnimations({ subtree: true }).map(animation => animation.playState));
  await page.emulateMedia({ reducedMotion: "no-preference" });
  assert.deepEqual(await rainStates(), ["running", "running"]);
  assert.equal(await page.locator("#example, #private").count(), 0);
  assert.ok(await page.isHidden("footer"));
  assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).backgroundColor), "rgb(0, 0, 0)");
  assert.ok(await page.locator("#rain svg").evaluateAll(layers =>
    layers.every(layer => getComputedStyle(layer).animationTimingFunction === "linear")));
  const position = await page.locator("#rain svg").last().evaluate(svg => svg.getBoundingClientRect().top);
  await page.waitForFunction(y => document.querySelector("#rain svg:last-child").getBoundingClientRect().top !== y, position);
  await click("#layout");
  assert.deepEqual(await rainStates(), ["paused", "paused"]);
  await page.keyboard.press("Escape");
  assert.deepEqual(await rainStates(), ["running", "running"]);
  const visibleColumns = () => page.locator("#distant text:not([hidden]), #near text:not([hidden])").count();
  const waitForRate = rate => page.waitForFunction(rate => {
    const layers = document.getAnimations().filter(animation => animation.animationName === "fall");
    return layers.length === 2 && layers.every(animation => animation.playbackRate === rate);
  }, rate);
  const speed = "#rain-speed";
  const density = "#rain-density";
  const setRange = (id, value) => page.locator(id).fill(String(value));
  await openSettings();
  await waitForRate(1);
  assert.equal(await visibleColumns(), 40);
  await page.mouse.move(0, 0);
  await shot("rain-settings");
  await page.press(speed, "Home");
  assert.equal(await page.getAttribute(speed, "aria-valuetext"), "Paused");
  assert.equal(await page.locator("#rain-preview").evaluate(el => el.getAnimations({ subtree: true }).length), 0);
  await page.press(speed, "End");
  await waitForRate(2.5);
  await page.press(density, "End");
  assert.equal(await visibleColumns(), 50);
  await page.press(density, "Home");
  assert.equal(await visibleColumns(), 0);
  await setRange(density, 40);
  await setRange(speed, 0.6);
  await waitForRate(0.6);
  assert.equal(await visibleColumns(), 20);
  assert.equal(await page.textContent("#rain-speed-value"), "0.6×");
  assert.equal(await page.textContent("#rain-density-value"), "40%");
  // The Mac update check disables its button, which drops focus to the body.
  await page.evaluate(() => document.activeElement.blur());
  await page.keyboard.press("Escape");
  await page.waitForSelector("#preferences", { state: "hidden" });
  await waitForRate(0.6);
  await reopen();
  await waitForRate(0.6);
  assert.equal(await visibleColumns(), 20);
  assert.equal(page.workers().length, 0);
  await openSettings();
  assert.equal(await page.inputValue(speed), "0.6");
  assert.equal(await page.inputValue(density), "40");
  await reduceMotion();
  assert.ok(await page.isVisible("#motion-note"));
  await click("#reset-rain");
  assert.equal(await visibleColumns(), 40);
  assert.equal(await page.inputValue(speed), "1");
  await click("#preferences [data-close]");
  assert.deepEqual(await rainStates(), []);
  await checkDropTarget();
  await page.locator("#input").focus();
  await page.mouse.move(0, 0);
  await shot("empty");
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await enterSample();
  await ready();
  assert.ok(await page.isHidden("#rain"));
  assert.ok(await page.isVisible("footer"));
  assert.deepEqual(await rainStates(), []);
  assert.equal(JSON.parse(await output())[0].name, "Ada");
  await shot("format");
  await click("#layout");
  await shot("layout");
  await click('[name="density"][value="compact"]');
  await click('[name="indent"][value="4"]');
  await ready();
  assert.match(await output(), /^\[\n    \{/);
  await page.keyboard.press("Escape");
  await shot("compact");
  const divider = page.locator("#split");
  const before = await divider.boundingBox();
  await page.mouse.move(before.x + 100, before.y + 6);
  await page.mouse.down();
  await page.mouse.move(before.x + 100, before.y + 45, { steps: 4 });
  await page.mouse.up();
  assert.ok((await divider.boundingBox()).y > before.y + 30);
  await divider.press("Home");
  assert.equal(await page.evaluate(async () => (await chrome.storage.local.get("layout")).layout.split), 30);
  await reopen();
  await page.waitForSelector("html[data-density=compact]");
  assert.equal(await page.getAttribute("#split", "aria-valuenow"), "30");
  await reduceMotion();
  await shot("compact-start");
  await click("#layout");
  assert.ok(await page.locator("#layout-panel").evaluate(panel =>
    panel.getBoundingClientRect().bottom <= document.body.offsetHeight && panel.scrollHeight <= panel.clientHeight));
  await page.keyboard.press("Escape");
  assert.equal(page.workers().length, 0);
  await click('[data-tool="csv"]');
  await checkDropTarget();
  await shot("compact-csv");
  await click('[data-tool="format"]');
  await enterSample();
  await ready();
  assert.match(await output(), /^\[\n    \{/);
  await click("#layout");
  await click('[name="density"][value="roomy"]');
  await click('[name="indent"][value="tab"]');
  await ready();
  assert.ok((await output()).startsWith("[\n\t{"));
  await page.keyboard.press("Escape");
  await click('[data-tool="anonymize"]');
  await ready();
  await shot("roomy-mask");
  const bounds = await page.evaluate(() => [document.body.scrollWidth, document.body.offsetHeight]);
  assert.ok(bounds[0] <= 512 && bounds[1] <= 600, bounds.join("x"));
  await click("#clear");
  await click("#more");
  await click('[data-tool="hashmap"]');
  await checkDropTarget();
  assert.match(await page.textContent("#drop-title"), /Java HashMap/);
  assert.equal(await page.getAttribute("#input", "aria-label"), "Java HashMap input");
  await shot("hashmap-empty");
  await page.fill("#input", "{name=Jane Doe, info={team=Sales, active=true}, roles=[owner, admin]}");
  await ready();
  assert.match(await output(), /^\{\n\t"name"/);
  assert.deepEqual(JSON.parse(await output()), {
    name: "Jane Doe", info: { team: "Sales", active: true }, roles: ["owner", "admin"],
  });
  await click("#clear");
  await click("#more");
  await click('[data-tool="user-roles-csv"]');
  await checkDropTarget();
  await shot("roomy-roles");
  await click('[data-tool="format"]');
  await enterSample();
  await ready();
  await click("#layout");
  await click("#reset-layout");
  await page.keyboard.press("Escape");
  await ready();
  assert.equal(await page.getAttribute("#split", "aria-valuenow"), "40");
  await click('[data-tool="format"]');
  await ready();
  await click('[data-tool="csv"]');
  await ready();
  assert.match(await output(), /^id,name,email/);
  const saved = page.waitForEvent("download");
  await click("#download");
  const file = await saved;
  assert.match(file.suggestedFilename(), /csv$/);
  assert.match(readFileSync(await file.path(), "utf8"), /ada@example.com/);
  await click('[data-tool="anonymize"]');
  await ready();
  assert.doesNotMatch(await output(), /ada@example.com/);
  await shot("mask");
  await click("#more");
  await shot("tools");
  await click('[data-tool="names"]');
  await ready();
  assert.deepEqual(JSON.parse(await output()), { names: ["Ada", "Sam"] });
  await click('[data-tool="format"]');
  await click("#paste");
  await ready();
  assert.deepEqual(JSON.parse(await output()), { pasted: true });
  await page.keyboard.press("Control+Enter");
  await page.waitForFunction(() => window.copied);
  assert.equal(await page.evaluate(() => window.copied), await output());
  await page.waitForSelector("#notice:visible");
  assert.equal(await page.textContent("#notice"), "Copied to clipboard");
  assert.equal(await page.evaluate(async () => (await chrome.storage.session.get("clips")).clips.length), 2);
  assert.equal(await page.evaluate(async () => (await chrome.storage.local.get()).clips), undefined);
  await reopen();
  await click("#history");
  await page.waitForSelector(".clip");
  assert.equal(await page.locator(".clip").count(), 2);
  await shot("history");
  await click(".clip button:first-child");
  await ready();
  assert.deepEqual(JSON.parse(await output()), { pasted: true });

  // Pasting first in Format offers a shortcut without changing the source.
  const mapText = "{id=1042, name=Ada Lovelace, active=true, city=London}";
  const asJSON = JSON.stringify({ id: 1042, name: "Ada Lovelace", active: true, city: "London" }, null, 2);
  await page.evaluate(text => { window.sample = text; }, mapText);
  await click("#paste");
  await page.waitForSelector("#convert-map");
  assert.ok(await page.isDisabled("#copy-result"));
  await shot("hashmap-suggestion");
  await click("#convert-map");
  await ready();
  assert.equal(await page.inputValue("#input"), mapText);
  assert.equal(await page.textContent("#format"), "JSON");
  assert.equal(await output(), asJSON);
  await page.mouse.move(0, 0);
  await shot("hashmap");
  await click("#copy-result");
  await page.waitForFunction(text => window.copied === text, asJSON);
  await page.waitForFunction(async () => (await chrome.storage.session.get("clips")).clips.length === 4);
  await page.setInputFiles("#file", { name: "user.txt", mimeType: "text/plain", buffer: Buffer.from("{code=00042}") });
  await page.waitForFunction(() => document.getElementById("output").textContent.includes("00042"));
  const downloaded = page.waitForEvent("download");
  await click("#download");
  const converted = await downloaded;
  assert.equal(converted.suggestedFilename(), "user-hashmap.json");
  assert.deepEqual(JSON.parse(readFileSync(await converted.path(), "utf8")), { code: "00042" });
  await page.fill("#input", "{id=1, id=2}");
  await page.waitForSelector("#output.error");
  assert.match(await output(), /Duplicate key/);
  assert.ok(await page.isDisabled("#copy-result"));
  assert.ok(await page.isDisabled("#download"));
  await reopen();
  await click("#history");
  await page.locator(".clip button").filter({ hasText: "Pasted HashMap" }).click();
  await ready();
  assert.equal(await page.inputValue("#input"), mapText);
  assert.equal(await page.getAttribute('[data-tool="hashmap"]', "aria-pressed"), "true");
  assert.equal(await output(), asJSON);
  await click("#history");
  await page.locator(".clip button").filter({ hasText: "Pasted JSON" }).click();
  await ready();
  assert.equal(await page.getAttribute('[data-tool="format"]', "aria-pressed"), "true");
  assert.deepEqual(JSON.parse(await output()), { pasted: true });
  await openSettings();
  await shot("settings");
  await click("#remember");
  await click("#auto-paste");
  assert.equal(await page.evaluate(async () => (await chrome.storage.local.get()).autoPaste), true);
  await reopen();
  await ready();
  assert.equal(await page.evaluate(() => window.reads), 1);
  assert.equal(await page.evaluate(async () => (await chrome.storage.session.get()).clips), undefined);
  await browser.addInitScript(() => { window.sample = "{private=clipboard data}"; });
  await reopen();
  await page.waitForFunction(() => window.reads && !document.getElementById("metrics").textContent);
  assert.equal(await page.inputValue("#input"), "");
  assert.ok(await page.isHidden("#convert-map"));
  await page.fill("#input", "{bad");
  await page.waitForSelector("#output.error");
  await shot("error");
  assert.ok(await page.isDisabled("#copy-result"));
  await page.fill("#input", '{"x":"<img src=x onerror=alert()>"}');
  await ready();
  assert.equal(await page.locator("#output img").count(), 0);
  const large = JSON.stringify({ text: "x".repeat(1_500_000) });
  await page.setInputFiles("#file", { name: "large.json", mimeType: "application/json", buffer: Buffer.from(large) });
  await page.waitForFunction(() => document.getElementById("metrics").textContent.includes("Preview"));
  await click("#copy-result");
  assert.equal(await page.evaluate(() => JSON.parse(window.copied).text.length), 1_500_000);
  await click("#clear");
  assert.equal(await page.inputValue("#input"), "");
  assert.equal(await output(), "");
  assert.equal(page.workers().length, 0);
  await page.fill("#input", '[1,2,3]');
  await ready();
  assert.equal(page.workers().length, 1);
  const stopped = page.workers()[0].waitForEvent("close", { timeout: 5000 });
  await click("#clear");
  await stopped;
  assert.equal(page.workers().length, 0);
  await page.fill("#input", '{"currency":"€","glyph":"🌙"}');
  await ready();
  const expectedSize = Buffer.byteLength(await page.inputValue("#input")) + " B";
  assert.equal(await page.textContent("#input-size"), expectedSize);
  await page.workers()[0].waitForEvent("close", { timeout: 15_000 });
  assert.equal(page.workers().length, 0);
  assert.equal(JSON.parse(await output()).currency, "€");
  assert.deepEqual(errors, []);
  console.log("Chrome popup tests passed");
}

(async () => {
  const browser = await chromium.launchPersistentContext("", {
    channel: "chromium", executablePath: process.env.CHROME_BIN,
    headless: true, viewport: { width: 512, height: 600 }, deviceScaleFactor: 2,
    args: ["--disable-extensions-except=" + folder, "--load-extension=" + folder],
  });
  try { await exercise(browser); }
  finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
