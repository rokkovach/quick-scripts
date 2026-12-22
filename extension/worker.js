import { transform } from "./processors.js";

const MiB = 1024 ** 2;
const encoder = new TextEncoder();
let buffer;

// Most JSON is ASCII. For mixed text, measure UTF-8 bytes in a reusable
// buffer instead of materializing another copy of a multi-megabyte string.
function byteLength(text) {
  if (!/[^\x00-\x7f]/.test(text)) return text.length;
  buffer ??= new Uint8Array(32 * 1024);
  let bytes = 0;
  let offset = 0;
  while (offset < text.length) {
    const { read, written } = encoder.encodeInto(text.slice(offset), buffer);
    bytes += written;
    offset += read;
  }
  return bytes;
}

self.onmessage = ({ data: { text, mode, seed, auto, indent } }) => {
  const started = performance.now();
  let inputBytes;
  try {
    if (auto && !/^\s*[\[{]/.test(text)) return self.postMessage({ skip: true });
    inputBytes = byteLength(text);
    if (inputBytes > 8 * MiB) throw new Error("Input exceeds 8 MiB. Try a smaller file.");
    const result = transform(text, mode, seed, indent);
    const bytes = byteLength(result);
    if (bytes > 32 * MiB) throw new Error("Result exceeds 32 MiB. Try a smaller input.");
    self.postMessage({ result, bytes, inputBytes, ms: Math.round(performance.now() - started) });
  } catch (error) {
    // Invalid auto-pasted data must never be shown in the editor.
    self.postMessage(auto ? { skip: true } : { error: error.message, inputBytes });
  }
};
