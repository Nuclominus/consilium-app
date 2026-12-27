import { host } from "./host.js";

/** The desktop app's saved values; undefined in a plain browser, where localStorage keeps them. */
const saved = host.viewSettings && host.saveViewSetting ? new Map<string, string>(Object.entries(host.viewSettings)) : undefined;

function put(key: string, value: string | null): void {
  if (value === null) saved?.delete(key);
  else saved?.set(key, value);
}

const watchers = new Map<string, () => void>();
host.onViewSetting?.((key, value) => {
  put(key, value);
  watchers.get(key)?.();
});

/** Calls back when another window saves this setting. */
export function watchSetting(key: string, changed: () => void): void {
  watchers.set(key, changed);
}

export function readSetting(key: string): string | null {
  if (saved) return saved.get(key) ?? null;
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

/** Saves a view setting; null goes back to the default. */
export function saveSetting(key: string, value: string | null): void {
  if (saved) {
    put(key, value);
    host.saveViewSetting?.(key, value);
    return;
  }
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    // Private mode: the choice lasts until reload.
  }
}
