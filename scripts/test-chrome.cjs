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
  const page = browser.pages()[0];
  const errors = [];
  page.setDefaultTimeout(5000);
  page.on("pageerror", e => errors.push(e.message));
  page.on("console", msg => { if (msg.type() === "error") errors.push(msg.text()); });
  // Keep the system clipboard untouched. Chrome storage, workers and downloads are real.
  await page.addInitScript(() => {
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
  const ready = () => page.waitForSelector("#copy-result:enabled");
  async function shot(name) {
    if (process.env.QS_SCREENSHOTS) await page.locator("body").screenshot({
      path: path.join(process.env.QS_SCREENSHOTS, name + ".png"),
    });
  }

  await page.goto("chrome-extension://" + id + "/popup.html");
  await page.waitForSelector("#input");
  assert.equal(await page.evaluate(() => window.reads), 0);
  await shot("empty");
  await click("#example");
  await ready();
  assert.equal(JSON.parse(await output())[0].name, "Ada");
  await shot("format");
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
  await page.waitForFunction(async () => (await chrome.storage.session.get("clips")).clips?.length === 2);
  assert.equal(await page.evaluate(async () => (await chrome.storage.local.get()).clips), undefined);
  await page.reload();
  await click("#history");
  await page.waitForSelector(".clip");
  await shot("history");
  await click(".clip button:first-child");
  await ready();
  assert.deepEqual(JSON.parse(await output()), { pasted: true });
  await click("#settings");
  await shot("settings");
  await click("#remember");
  await click("#auto-paste");
  await page.waitForFunction(async () => (await chrome.storage.local.get()).autoPaste);
  await page.reload();
  await ready();
  assert.equal(await page.evaluate(() => window.reads), 1);
  assert.equal(await page.evaluate(async () => (await chrome.storage.session.get()).clips), undefined);
  await page.addInitScript(() => { window.sample = "{private clipboard data"; });
  await page.reload();
  await page.waitForFunction(() => window.reads && !document.getElementById("metrics").textContent);
  assert.equal(await page.inputValue("#input"), "");
  await page.fill("#input", "{bad");
  await page.waitForSelector("#output.error");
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
  assert.deepEqual(errors, []);
  console.log("Chrome popup tests passed");
}

(async () => {
  const browser = await chromium.launchPersistentContext("", {
    channel: "chromium", executablePath: process.env.CHROME_BIN,
    headless: true, viewport: { width: 506, height: 600 }, deviceScaleFactor: 2,
    args: ["--disable-extensions-except=" + folder, "--load-extension=" + folder],
  });
  try { await exercise(browser); }
  finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
