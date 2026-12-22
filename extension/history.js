const MAX_BYTES = 64 * 1024;

export function nextClips(clips, text, kind) {
  if (!text || text.length > MAX_BYTES || new Blob([text]).size > MAX_BYTES) return clips;
  return [{ text, kind }, ...clips.filter(clip => clip.text !== text)].slice(0, 8);
}

export async function getClips() {
  const { clips } = await chrome.storage.session.get({ clips: [] });
  return clips;
}

// Serialize read-modify-write across open popup windows, including Clear all.
export function rememberClip(text, kind) {
  if (text.length > MAX_BYTES || chrome.extension.inIncognitoContext) return;
  return navigator.locks.request("quick-scripts-history", async () => {
    const { remember } = await chrome.storage.local.get({ remember: true });
    if (!remember) return;
    const clips = await getClips();
    const next = nextClips(clips, text, kind);
    if (clips !== next) await chrome.storage.session.set({ clips: next });
  });
}

export function forgetClip(text) {
  return navigator.locks.request("quick-scripts-history", async () => {
    if (text === undefined) await chrome.storage.session.remove("clips");
    else await chrome.storage.session.set({ clips: (await getClips()).filter(c => c.text !== text) });
  });
}
