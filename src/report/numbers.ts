import { fencedBlocks } from "./fences.js";

/** One key number of a report, as the moderator lists it. */
export interface ReportNumber {
  /** Exactly as written in the report: "182 400 $", "30–40%". */
  text: string;
  meaning: string;
  /** A link, a file, a participant's letter or "moderator". */
  source?: string;
  formula?: string;
}

export type NumberState = "mismatch" | "none" | "named" | "ok";

export type NumberReason =
  /** The formula gives this number, or another one. */
  | "adds_up"
  | "differs"
  /** The number is in the text of the named file. */
  | "in_file"
  | "in_question"
  /** The source is one of the session's, but its text was not compared. */
  | "link_unopened"
  | "file_unread"
  | "cited"
  | "maybe_question"
  /** The source is one of the session's, but the number is not in it. */
  | "not_in_file"
  | "not_in_question"
  | "estimate"
  | "not_in_answer"
  | "unknown_source"
  | "moderator"
  | "no_source";

export interface CheckedNumber extends ReportNumber {
  state: NumberState;
  reason: NumberReason;
  /** The number the formula gives, written the way the report writes this one. */
  result?: string;
  /** What the source turned out to be. */
  origin?: { kind: "link" | "file" | "seat" | "question" | "text"; ref: string };
}

/** A number the person replaced in the report with the result of its formula. */
export interface NumberFix {
  from: string;
  to: string;
  meaning: string;
  formula: string;
  at: string;
  places: number;
}

export const MAX_NUMBERS = 12;

const clean = (v: unknown, max: number): string => (typeof v === "string" || typeof v === "number" ? String(v).replace(/\s+/g, " ").trim().slice(0, max) : "");

function toNumbers(json: unknown): ReportNumber[] | null {
  const list = json && typeof json === "object" ? (json as { numbers?: unknown }).numbers : undefined;
  if (!Array.isArray(list)) return null;
  const out: ReportNumber[] = [];
  for (const x of list as unknown[]) {
    if (!x || typeof x !== "object" || out.length >= MAX_NUMBERS) continue;
    const { text, meaning, source, formula } = x as Record<string, unknown>;
    const n = clean(text, 60).replace(/[*_`\\]/g, "").trim();
    if (!/\d/.test(n)) continue;
    const from = clean(source, 400);
    const how = clean(formula, 200);
    out.push({ text: n, meaning: clean(meaning, 200), ...(from ? { source: from } : {}), ...(how ? { formula: how } : {}) });
  }
  return out;
}

const parseJson = (s: string): unknown => {
  try {
    return JSON.parse(s.trim());
  } catch {
    return undefined;
  }
};

/** The moderator's list in an answer that is nothing but the list. */
export function parseNumbers(answer: string): ReportNumber[] | null {
  for (const b of fencedBlocks(answer).reverse()) {
    const found = toNumbers(parseJson(b.body));
    if (found) return found;
  }
  return toNumbers(parseJson(answer.slice(answer.indexOf("{"), answer.lastIndexOf("}") + 1)));
}

/**
 * Takes the list of numbers off the end of the moderator's answer. A broken list goes too, so that
 * its remains never show in the report; `numbers` is absent then.
 */
export function splitNumbers(answer: string): { report: string; numbers?: ReportNumber[] } {
  const lines = answer.replace(/\r\n?/g, "\n").split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    const fence = /^\s*(`{3,}|~{3,})\s*(?:json)?\s*$/i.exec(lines[i]!);
    const fenced = /^\s*(`{3,}|~{3,})/.test(lines.slice(0, i).findLast((l) => l.trim()) ?? "");
    const bare = !fence && !fenced && /^\s*\{\s*("numbers"|$)/.test(lines[i]!);
    if (!fence && !bare) continue;
    const start = fence ? i + 1 : i;
    if (!/^\s*\{\s*"numbers"\s*:/.test(lines.slice(start, start + 4).join("\n"))) continue;
    const closing = fence ? lines.findIndex((l, k) => k >= start && l.trim().startsWith(fence[1]!)) : -1;
    const end = closing < 0 ? lines.length : closing;
    const body = lines.slice(start, end).join("\n");
    const numbers = toNumbers(parseJson(fence ? body : body.slice(0, body.lastIndexOf("}") + 1)));
    const report = [...lines.slice(0, i), ...lines.slice(closing < 0 ? end : end + 1)].join("\n").trim();
    return { report, ...(numbers ? { numbers } : {}) };
  }
  return { report: answer };
}

const SPACE = "[ \\u00a0\\u202f\\u2009]";
const NUMBER = new RegExp(`\\d{1,3}(?:${SPACE}\\d{3})+(?!\\d)(?:[.,]\\d+)?|\\d{1,3}(?:,\\d{3})+(?!\\d)(?:\\.\\d+)?|\\d{1,3}(?:\\.\\d{3}){2,}(?!\\d)(?:,\\d+)?|\\d+(?:[.,]\\d+)?`, "uy");
const SCALE = /\s*(тис|тыс|thousand|k|к|млн|mln|million|m|м|млрд|bln|billion|bn|b|трлн|trillion)(?![\p{L}])\.?/iuy;
const SCALES: Record<string, number> = { тис: 1e3, тыс: 1e3, thousand: 1e3, k: 1e3, к: 1e3, млн: 1e6, mln: 1e6, million: 1e6, млрд: 1e9, bln: 1e9, billion: 1e9, bn: 1e9, трлн: 1e12, trillion: 1e12 };

interface Figure {
  raw: string;
  value: number;
  /** "4,800" is 4800 in one language and 4.8 in another. */
  ambiguous: boolean;
}

function figureAt(s: string, at: number, commaGroups: boolean): Figure | null {
  NUMBER.lastIndex = at;
  const raw = NUMBER.exec(s)?.[0];
  if (!raw) return null;
  const ambiguous = /^[1-9]\d{0,2},\d{3}$/.test(raw);
  const plain = raw.replace(/[^\d.,]/g, "");
  const groups = ambiguous ? commaGroups : /^\d{1,3}(,\d{3})+(\.\d+)?$/.test(plain) && (plain.match(/,/g)!.length > 1 || plain.includes("."));
  const dots = (plain.match(/\./g) ?? []).length > 1;
  const value = Number(groups ? plain.replace(/,/g, "") : dots ? plain.replace(/\./g, "").replace(",", ".") : plain.replace(",", "."));
  return Number.isFinite(value) ? { raw, value, ambiguous } : null;
}

/** "M" and "м" also stand for metres and minutes, so only capital M counts as millions. */
function scaleAt(s: string, at: number): { factor: number; length: number } | null {
  SCALE.lastIndex = at;
  const m = SCALE.exec(s);
  if (!m) return null;
  const factor = m[1] === "M" ? 1e6 : m[1] === "B" ? 1e9 : SCALES[m[1]!.toLowerCase()];
  return factor ? { factor, length: m[0].length } : null;
}

interface Value {
  n: number;
  pct: boolean;
}

/** Arithmetic only: + − × ÷, brackets and percentages. Null for anything else. */
function evaluate(s: string, commaGroups: boolean): number | null {
  let at = 0;
  const skip = () => {
    while (/[\s$€£₴]/.test(s[at] ?? "")) at++;
  };
  const fail = (): never => {
    throw new SyntaxError(s);
  };
  const atom = (): Value => {
    skip();
    if (/[-−]/.test(s[at] ?? "")) {
      at++;
      const v = atom();
      return { ...v, n: -v.n };
    }
    let v: Value;
    if (s[at] === "(") {
      at++;
      v = sum();
      skip();
      if (s[at++] !== ")") fail();
    } else {
      const f = figureAt(s, at, commaGroups);
      if (!f) return fail();
      at += f.raw.length;
      const scale = scaleAt(s, at);
      if (scale) at += scale.length;
      v = { n: f.value * (scale?.factor ?? 1), pct: false };
    }
    skip();
    if (s[at] === "%") {
      at++;
      v = { n: v.n / 100, pct: true };
    }
    return v;
  };
  const product = (): Value => {
    let v = atom();
    for (;;) {
      skip();
      const op = s[at] ?? "";
      if (!/[*×·xх÷/:]/i.test(op) || !op) return v;
      at++;
      const r = atom();
      v = { n: /[÷/:]/.test(op) ? v.n / r.n : v.n * r.n, pct: v.pct && r.pct && !/[÷/:]/.test(op) };
    }
  };
  const sum = (): Value => {
    let v = product();
    for (;;) {
      skip();
      const op = s[at] ?? "";
      if (!/[-+−–]/.test(op) || !op) return v;
      at++;
      const r = product();
      // "200 + 10%" adds a tenth of the 200, as on a calculator.
      const by = r.pct && !v.pct ? v.n * r.n : r.n;
      v = { n: op === "+" ? v.n + by : v.n - by, pct: v.pct && r.pct };
    }
  };
  try {
    const v = sum();
    skip();
    return at === s.length && Number.isFinite(v.n) ? v.n : null;
  } catch {
    return null;
  }
}

export interface Result {
  lo: number;
  hi: number;
}

const OPERATION = /\d[\p{L}\d\s.,)%$€£₴]*[*×·xх÷/:+\-−–]\s*[(\d$€£₴\-−]/iu;

/** What a formula gives: one result, or two when "4,800" can be read both ways. "a .. b" is a range. */
export function calculate(formula: string): Result[] {
  const text = formula.split("=")[0]!.trim();
  // "10–20" with no spaces may be a range or a difference, and a lone number calculates nothing.
  if (!text || text.length > 200 || /\d[–—]\d/.test(text)) return [];
  const ends = text.split(/\.\.\.?|…/);
  if (ends.length > 2 || !ends.every((e) => OPERATION.test(e))) return [];
  const out: Result[] = [];
  for (const groups of [true, false]) {
    const v = ends.map((e) => evaluate(e, groups));
    if (v.some((x) => x === null)) continue;
    const r = { lo: Math.min(...(v as number[])), hi: Math.max(...(v as number[])) };
    if (!out.some((o) => o.lo === r.lo && o.hi === r.hi)) out.push(r);
  }
  return out;
}

interface Amount {
  ends: (Figure & { at: number })[];
  factor: number;
  percent: boolean;
  approximate: boolean;
}

/** Reads "≈ 1,8 млн $" or "30–40%"; null when the text holds several unrelated numbers. */
function amountOf(text: string, commaGroups: boolean): Amount | null {
  const ends: Amount["ends"] = [];
  let factor = 1;
  for (let at = 0; at < text.length; at++) {
    if (!/\d/.test(text[at]!)) continue;
    const f = figureAt(text, at, commaGroups);
    if (!f) return null;
    const minus = !ends.length && /(^|[\s(])[-−]$/.test(text.slice(0, at));
    ends.push({ ...f, value: minus ? -f.value : f.value, at });
    at += f.raw.length;
    const scale = scaleAt(text, at);
    if (scale) {
      factor = scale.factor;
      at += scale.length;
    }
    at--;
  }
  if (!ends.length || ends.length > 2) return null;
  if (ends[1] && !/^[^\d]*(?:[-–—−]|\.\.|…|\bto\b|(?<!\p{L})(?:до|і|and)(?!\p{L}))\s*[$€£₴~≈]?$/u.test(text.slice(ends[0]!.at + ends[0]!.raw.length, ends[1].at))) return null;
  return { ends, factor, percent: /%|відсот|процент|percent/i.test(text), approximate: /[~≈]|близько|приблизно|майже|понад|about|around|almost|roughly|over|nearly/i.test(text) };
}

const decimalsOf = (f: Figure): number => (Number.isInteger(f.value) && !/[.,]0+$/.test(f.raw) ? 0 : (/[.,](\d+)$/.exec(f.raw)?.[1]?.length ?? 0));

/** How far a result may be from the number as written, for rounding alone. */
function tolerance(f: Figure, approximate: boolean): number {
  const v = Math.abs(f.value);
  const decimals = decimalsOf(f);
  const zeros = decimals ? 0 : (/0*$/.exec(String(v))?.[0].length ?? 0);
  const rounding = zeros && v ? Math.min(0.5 * 10 ** zeros, v * 0.01) : 0;
  return Math.max(0.5 * 10 ** -decimals, rounding, approximate ? v * 0.05 : 0) * (1 + 1e-9);
}

/** The units the shown number may be in: "1,8 млн" next to a formula in millions, "15%" next to 0.15. */
const unitsOf = (a: Amount): number[] => [...new Set([1, 1 / a.factor, ...(a.percent ? [100] : [])])];

const endsOf = (a: Amount, r: Result): number[] => (a.ends.length === 2 ? [r.lo, r.hi] : [r.lo]);

function matches(a: Amount, r: Result): boolean {
  if (a.ends.length === 1 && r.lo !== r.hi) return false;
  const inRange = a.ends.length === 2 && r.lo === r.hi;
  return unitsOf(a).some((u) =>
    inRange
      ? r.lo * u >= a.ends[0]!.value - tolerance(a.ends[0]!, a.approximate) && r.lo * u <= a.ends[1]!.value + tolerance(a.ends[1]!, a.approximate)
      : endsOf(a, r).every((v, i) => Math.abs(v * u - a.ends[i]!.value) <= tolerance(a.ends[i]!, a.approximate)),
  );
}

const amounts = (text: string): Amount[] => [true, false].map((g) => amountOf(text, g)).filter((a): a is Amount => !!a);

function writeLike(n: number, f: Figure): string {
  const decimals = decimalsOf(f) || (Number.isInteger(n) || Math.abs(n) >= 100 ? 0 : 1);
  const group = /^\d{1,3}([^\d])\d{3}(?!\d)/.exec(f.raw)?.[1];
  const separator = group && !(group === "," && f.ambiguous && !Number.isInteger(f.value)) ? group : f.raw.replace(/\D/g, "").length > 3 ? "" : " ";
  const point = separator === "," ? "." : (/([.,])\d+$/.exec(f.raw)?.[1] ?? (separator === " " ? "," : "."));
  const [whole, rest] = Math.abs(n).toFixed(decimals).split(".") as [string, string?];
  const grouped = whole.length > 4 || group ? whole.replace(/\B(?=(\d{3})+$)/g, separator) : whole;
  return `${n < 0 ? "−" : ""}${grouped}${rest ? `${point}${rest}` : ""}`;
}

/** The number as the report writes it, with the formula's result in place of its digits. */
function rewrite(text: string, a: Amount, r: Result): string {
  const far = (u: number) => Math.abs(Math.log(Math.abs((r.lo * u) / a.ends[0]!.value) || 1e-12));
  const unit = unitsOf(a).reduce((x, y) => (far(y) < far(x) ? y : x));
  let out = text;
  for (const [i, v] of [...endsOf(a, r).entries()].reverse()) {
    const f = a.ends[i]!;
    const from = f.value < 0 ? f.at - 1 : f.at;
    out = out.slice(0, from) + writeLike(v * unit, f) + out.slice(f.at + f.raw.length);
  }
  return out;
}

/** Compares a number with its formula; null when there is nothing to calculate or compare. */
export function checkFormula(text: string, formula: string): { ok: boolean; result: string } | null {
  const results = calculate(formula);
  const shown = amounts(text);
  if (!results.length || !shown.length) return null;
  for (const r of results) for (const a of shown) if (matches(a, r)) return { ok: true, result: rewrite(text, a, r) };
  const a = shown[0]!;
  const r = results[0]!;
  // One number beside a range: there is no single result to put in its place.
  if (a.ends.length === 1 && r.lo !== r.hi) return null;
  return { ok: false, result: rewrite(text, a, r) };
}

/** Whether a source's text has this number, in any notation. "unsure": a short number that may mean anything there. */
export function mentions(source: string, text: string): "yes" | "unsure" | "no" {
  const wanted = amounts(text);
  if (!wanted.length) return "no";
  const scaled = (a: Amount) => a.ends.map((e) => Math.abs(e.value) * a.factor);
  const seen = new Set<string>();
  for (let at = 0; at < source.length; at++) {
    if (!/\d/.test(source[at]!) || (at && /[\p{L}\d]/u.test(source[at - 1]!))) continue;
    let end = at + 1;
    for (const groups of [true, false]) {
      const f = figureAt(source, at, groups);
      if (!f) continue;
      end = Math.max(end, at + f.raw.length);
      const tail = source.slice(at + f.raw.length, at + f.raw.length + 40);
      const pct = /^(?:\s*[-–—]\s*\d+(?:[.,]\d+)?)?\s*(?:%|відсот|процент|percent)/i.test(tail);
      const scale = scaleAt(source, at + f.raw.length)?.factor ?? scaleAt(tail.replace(/^\s*[-–—]\s*\d+(?:[.,]\d+)?/, ""), 0)?.factor ?? 1;
      seen.add(`${f.value * scale}${pct ? "%" : ""}`);
    }
    at = end - 1;
  }
  const has = wanted.some((a) => scaled(a).every((v) => seen.has(`${v}${a.percent ? "%" : ""}`)));
  // A table keeps "%" in its heading, so a range or a decimal without it may be the same number.
  const bare = wanted.some((a) => a.percent && a.ends.some((e, _, all) => all.length === 2 || !Number.isInteger(e.value)) && scaled(a).every((v) => seen.has(`${v}`)));
  if (!has) return bare ? "unsure" : "no";
  const telling = wanted.some((a) => a.percent || a.factor > 1 || a.ends.length === 2 || String(a.ends[0]!.value).replace(/\D|0+$/g, "").length > 2 || a.ends[0]!.value >= 1000);
  return telling ? "yes" : "unsure";
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const MARKS = "[*_`\\\\]*";

/** Inline code that holds a number, not code: `40–64`, `6,5 × 1,2 = 7,8`, `24 h`. */
export const isNumberCode = (code: string): boolean => /\d/.test(code) && /^[^\p{L}_{}\\]*(?:\p{L}{1,12}\.?)?$/u.test(code);

/** Where the number stands in a text, not as a part of a longer number, a date or a version. */
export function placesOf(source: string, text: string): [from: number, to: number][] {
  const parts = text.trim().split(/\s+/);
  const body = parts.map((p) => [...p].map(escape).join(MARKS)).join(`${MARKS}(?:&nbsp;|\\s)${MARKS}`);
  const before = /^\d/.test(text) ? `(?<![\\p{L}\\d]|\\d[.,:/\\-–—]|\\d${SPACE})` : "(?<![\\p{L}\\d])";
  const after = /\d$/.test(text) ? `(?![\\p{L}\\d%]|[.,:/\\-–—]\\d|${SPACE}\\d{3}(?!\\d))` : "(?![\\p{L}\\d])";
  return [...source.matchAll(new RegExp(before + body + after, "gu"))].map((m) => [m.index, m.index + m[0].length]);
}

const sameText = (a: string, b: string) => a.replace(/\s+/g, " ") === b.replace(/\s+/g, " ");

/** The places that belong to one number of the list: numbers written alike share them in order. */
export function ownPlaces<T>(places: T[], list: ReportNumber[], index: number): T[] {
  const alike = list.flatMap((n, i) => (sameText(n.text, list[index]!.text) ? [i] : []));
  return alike.length > 1 ? places.slice(alike.indexOf(index), alike.indexOf(index) + 1) : places;
}

export interface ReportPlace {
  from: number;
  to: number;
  /** The heading it stands under. */
  section: string;
  /** The words around it. */
  before: string;
  after: string;
}

/** Every place of a number in the report's Markdown, outside charts, code and link addresses. */
export function reportPlaces(md: string, text: string): ReportPlace[] {
  const blank = (s: string) => "\0".repeat(s.length);
  let masked = md;
  for (const f of fencedBlocks(md)) masked = masked.slice(0, f.start) + blank(masked.slice(f.start, f.end)) + masked.slice(f.end);
  masked = masked.replace(/\]\([^)\n]*\)|https?:\/\/[^\s)<>]+|`[^`\n]*`/g, (s) => (s[0] === "`" && isNumberCode(s.slice(1, -1)) ? s : blank(s)));
  const heads = [...masked.matchAll(/^##[ \t]+(.+)$/gm)];
  const plain = (s: string) => s.replace(/[*_`#|]/g, "").replace(/\s+/g, " ");
  return placesOf(masked, text).map(([from, to]) => {
    const lineStart = md.lastIndexOf("\n", from - 1) + 1;
    const lineEnd = md.indexOf("\n", to) < 0 ? md.length : md.indexOf("\n", to);
    return {
      from,
      to,
      section: heads.findLast((h) => h.index <= from)?.[1]?.trim() ?? "",
      before: plain(md.slice(Math.max(lineStart, from - 50), from)).trimStart(),
      after: plain(md.slice(to, Math.min(lineEnd, to + 40))).trimEnd(),
    };
  });
}

/** Puts `to` in the chosen places of the report; null when one of them is not there. */
export function replaceNumber(md: string, text: string, to: string, chosen: number[]): string | null {
  const places = reportPlaces(md, text);
  const picked = [...new Set(chosen)].sort((a, b) => b - a);
  if (!picked.length || picked.some((i) => !places[i])) return null;
  return picked.reduce((s, i) => {
    const old = s.slice(places[i]!.from, places[i]!.to);
    // "**182 400** $": the marks inside stay balanced only if they go together with the text they wrap.
    const marks = /\*\*|__|[*_`]/.exec(old)?.[0];
    const odd = marks && old.split(marks).length % 2 === 0;
    return s.slice(0, places[i]!.from) + to + (odd ? marks : "") + s.slice(places[i]!.to);
  }, md);
}

const ORDER: NumberState[] = ["mismatch", "none", "named", "ok"];
/** Indexes of the numbers in the order they are shown: what needs attention comes first. */
export const byAttention = (list: CheckedNumber[]): number[] => list.map((_, i) => i).sort((a, b) => ORDER.indexOf(list[a]!.state) - ORDER.indexOf(list[b]!.state) || a - b);
