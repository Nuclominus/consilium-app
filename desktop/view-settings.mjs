// The page's own view settings (theme, language, sidebar), kept in the app's data folder:
// the server takes a new port at every start, and the page's localStorage belongs to one port.
import { readFileSync, renameSync, writeFileSync } from "node:fs";

/** The localStorage keys the web UI uses in a plain browser. */
const KEYS = new Set(["consilium-theme", "consilium-lang", "consilium-sidebar", "consilium-sidebar-width", "consilium-sidebar-folded", "consilium-space", "consilium-session-panel", "consilium-voice-key"]);
const MAX_LENGTH = 100_000;
const valid = (key, value) => KEYS.has(key) && typeof value === "string" && value.length <= MAX_LENGTH;

/** `initial` stands in for what the file does not have. */
export function createViewSettings(file, initial = {}) {
  /** @type {Record<string, string>} */
  let values = { ...initial };
  try {
    const saved = Object.entries(JSON.parse(readFileSync(file, "utf8")) ?? {}).filter(([k, v]) => valid(k, v));
    values = { ...initial, ...Object.fromEntries(saved) };
  } catch {
    // First start, or a damaged file: the defaults.
  }
  return {
    all: () => ({ ...values }),
    /** Saves a value; null goes back to the default. */
    set(key, value) {
      if (value === null ? !(key in values) : !valid(key, value) || values[key] === value) return;
      if (value === null) delete values[key];
      else values[key] = value;
      try {
        writeFileSync(`${file}.tmp`, JSON.stringify(values) + "\n");
        renameSync(`${file}.tmp`, file);
      } catch {
        // Not saved: the choice lasts until the app quits.
      }
    },
  };
}
