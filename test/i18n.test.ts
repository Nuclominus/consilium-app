import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { uk } from "../web/src/i18n/uk.js";

const WEB = path.join(import.meta.dirname, "..", "web", "src");

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return e.name === "i18n" ? [] : sources(p);
    return /\.tsx?$/.test(e.name) ? [p] : [];
  });
}

const files = sources(WEB).map((p) => ({ p: path.relative(WEB, p), text: readFileSync(p, "utf8") }));

/** The literal first arguments of t("…") and tn(n, "…", "…") calls. */
function keys(text: string): { key: string; plural: boolean }[] {
  const out: { key: string; plural: boolean }[] = [];
  for (const m of text.matchAll(/\bt\(\s*"((?:[^"\\]|\\.)*)"/g)) out.push({ key: JSON.parse(`"${m[1]}"`) as string, plural: false });
  for (const m of text.matchAll(/\btn\([^,]+,\s*"((?:[^"\\]|\\.)*)"/g)) out.push({ key: JSON.parse(`"${m[1]}"`) as string, plural: true });
  return out;
}

describe("interface translations", () => {
  it("has a Ukrainian entry for every string the web UI translates", () => {
    const missing = files.flatMap(({ p, text }) => keys(text).filter(({ key, plural }) => (plural ? !Array.isArray(uk[key]) : typeof uk[key] !== "string")).map(({ key }) => `${p}: ${key}`));
    expect(missing).toEqual([]);
  });

  it("keeps the same placeholders in both languages", () => {
    const names = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(",");
    const bad = Object.entries(uk).filter(([en, v]) => (Array.isArray(v) ? v : [v]).some((x) => names(x) !== names(en)));
    expect(bad).toEqual([]);
  });

  it("leaves no Ukrainian text in the web UI outside the dictionaries", () => {
    // Report headings and names are matched in either language, so those patterns may hold Cyrillic.
    const stray = files.flatMap(({ p, text }) => text.split("\n").map((line, i) => ({ p, line, n: i + 1 })))
      .filter(({ line }) => /\p{Script=Cyrillic}/u.test(line) && !/_(HEADING|PATTERN) = \//.test(line))
      .map(({ p, n, line }) => `${p}:${n}: ${line.trim()}`);
    expect(stray).toEqual([]);
  });

  it("gives every built-in panel its own English name", () => {
    const presets = readFileSync(path.join(WEB, "i18n", "presets.ts"), "utf8");
    const en = new Map([...presets.matchAll(/^ {2}"([^"]+)": "([^"]+)",$/gm)].map((m) => [m[1]!, m[2]!]));
    const dir = path.join(import.meta.dirname, "..", "presets", "panels");
    const names = readdirSync(dir).map((f) => /^name: (.+)$/m.exec(readFileSync(path.join(dir, f), "utf8"))![1]!);
    const shown = names.map((n) => en.get(n) ?? n);
    expect(shown.filter((n, i) => shown.indexOf(n) !== i)).toEqual([]);
  });
});
