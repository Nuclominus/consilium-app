import { readFileSync } from "node:fs";

let version: string | undefined;

/** The app's version. package.json sits one level up from src/ and dist/, in the repo and in the app bundle alike. */
export function appVersion(): string {
  try {
    version ??= (JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string }).version;
  } catch {
    // A consilium must not fail over its version number.
  }
  return version ?? "0.0.0";
}
