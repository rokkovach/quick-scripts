import { transform } from "./processors.js";

const MiB = 1024 ** 2;
const size = text => new Blob([text]).size;

self.onmessage = ({ data: { text, mode, seed, auto } }) => {
  const started = performance.now();
  try {
    if (text.length > 8 * MiB || size(text) > 8 * MiB) {
      throw new Error("Input exceeds 8 MiB. Try a smaller file.");
    }
    // Never display arbitrary clipboard text when the popup opens.
    if (auto) {
      if (!/^\s*[\[{]/.test(text)) return self.postMessage({ skip: true });
      try { JSON.parse(text.replace(/^\uFEFF/, "")); }
      catch { return self.postMessage({ skip: true }); }
    }
    const result = transform(text, mode, seed);
    const bytes = size(result);
    if (bytes > 32 * MiB) throw new Error("Result exceeds 32 MiB. Try a smaller input.");
    self.postMessage({ result, bytes, ms: Math.round(performance.now() - started) });
  } catch (error) {
    self.postMessage({ error: error.message });
  }
};
