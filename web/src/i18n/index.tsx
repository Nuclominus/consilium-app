import { useEffect, useState } from "preact/hooks";
import { host } from "../host";
import { readSetting, saveSetting, watchSetting } from "../viewSettings";
import { uk, type Entry } from "./uk";

/**
 * Interface language. The source strings are English and double as keys: `t("New question")`
 * returns the Ukrainian line from uk.ts when the language is Ukrainian, and the key itself in English.
 * A missing translation falls back to English; test/i18n.test.ts keeps uk.ts complete.
 */
export type Lang = "uk" | "en";

const KEY = "consilium-lang";
const EVENT = "consilium-lang";

function stored(): Lang | null {
  const v = readSetting(KEY);
  return v === "uk" || v === "en" ? v : null;
}

/** Ukrainian until the person picks English: the app was Ukrainian-only before. */
let current: Lang = stored() ?? "uk";

export const lang = (): Lang => current;

/** BCP 47 tag for dates and numbers. */
export const locale = (): string => (current === "uk" ? "uk-UA" : "en-US");

function fill(s: string, vars?: Record<string, string | number>): string {
  return vars ? s.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m)) : s;
}

/** Translate an English source string; `{name}` placeholders are filled from vars. */
export function t(en: string, vars?: Record<string, string | number>): string {
  if (current === "en") return fill(en, vars);
  const e = uk[en];
  return fill(typeof e === "string" ? e : Array.isArray(e) ? e[0] : en, vars);
}

/** Ukrainian noun form for a count: the one, few and many forms, as for 1, 2 and 5. */
function ukForm(n: number): 0 | 1 | 2 {
  const d = n % 10;
  const dd = n % 100;
  if (d === 1 && dd !== 11) return 0;
  if (d >= 2 && d <= 4 && (dd < 12 || dd > 14)) return 1;
  return 2;
}

/**
 * A phrase with a count: `tn(n, "{n} file", "{n} files")`. The Ukrainian entry under the singular
 * is a [one, few, many] triple. `{n}` is filled with the count.
 */
export function tn(n: number, one: string, other: string, vars?: Record<string, string | number>): string {
  const all = { n, ...vars };
  if (current === "en") return fill(n === 1 ? one : other, all);
  const e: Entry | undefined = uk[one];
  if (Array.isArray(e)) return fill(e[ukForm(n)], all);
  return fill(typeof e === "string" ? e : n === 1 ? one : other, all);
}

function apply(next: Lang): void {
  current = next;
  document.documentElement.lang = next;
  host.setLanguage?.(next);
  window.dispatchEvent(new CustomEvent(EVENT, { detail: next }));
}

/** Call once before the first render. */
export function initLang(): void {
  apply(current);
  watchSetting(KEY, () => stored() !== current && apply(stored() ?? "uk"));
}

export function setLang(next: Lang): void {
  saveSetting(KEY, next);
  apply(next);
}

/** Re-renders the caller when the language changes; the app root uses it so the whole tree follows. */
export function useLang(): Lang {
  const [value, set] = useState<Lang>(current);
  useEffect(() => {
    const on = (e: Event) => set((e as CustomEvent<Lang>).detail);
    window.addEventListener(EVENT, on);
    return () => window.removeEventListener(EVENT, on);
  }, []);
  return value;
}
