// Personal chat only. A blocked or full localStorage must not take down the UI.
// Once a write fails for a key, prefer its tab-local value to a stale disk copy.
const fallback = new Map();
let warned = false;
function temporary(key,value) {
  fallback.set(key,value);
  if (!warned) {
    warned = true;
    globalThis.dispatchEvent?.(new Event('paw-temporary-draft'));
  }
}
export const drafts = {
  getItem(key) {
    if (fallback.has(key)) return fallback.get(key);
    try { return localStorage.getItem(key); } catch { return null; }
  },
  setItem(key,value) {
    try { localStorage.setItem(key,value); fallback.delete(key); }
    catch { temporary(key,value); }
  },
  removeItem(key) {
    try { localStorage.removeItem(key); fallback.delete(key); }
    catch { temporary(key,null); }
  }
};
