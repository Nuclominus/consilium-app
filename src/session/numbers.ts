import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { type Material, originOf } from "../materials/materials.js";
import type { ConsiliumResult } from "../orchestrator/orchestrator.js";
import { normalizeReport } from "../report/format.js";
import { extractUrls } from "../report/links.js";
import { checkFormula, type CheckedNumber, mentions, type NumberFix, replaceNumber, type ReportNumber } from "../report/numbers.js";

const MAX_TEXT = 2 * 1024 * 1024;
const NOT_TEXT = /\.(?:pdf|png|jpe?g|gif|webp|svg|heic|docx?|xlsx?|pptx?|zip|mp[34]|mov)$/i;

const bareUrl = (u: string) => u.replace(/^https?:\/\/(www\.)?/i, "").replace(/[#?]?$/, "").replace(/\/$/, "").toLowerCase();

type Checked = Omit<CheckedNumber, keyof ReportNumber>;

/** Everything a number's source may name in one session. */
class Sources {
  private readonly answers = new Map<string, string[]>();
  private readonly cited: string[];
  private readonly urls: Set<string>;
  private readonly texts = new Map<string, Promise<string | null>>();

  constructor(
    private readonly dir: string,
    private readonly materials: Material[],
    private readonly result: ConsiliumResult,
    private readonly question: string,
  ) {
    const add = (seat: string, text: string) => this.answers.set(seat, [...(this.answers.get(seat) ?? []), text]);
    for (const r of result.rounds) for (const [id, p] of Object.entries(r.positions)) add(id, p.text);
    for (const d of result.dossiers ?? []) add(d.seat, d.text);
    this.cited = [...result.rounds.flatMap((r) => Object.values(r.positions).flatMap((p) => p.position?.sources ?? [])), ...result.turns.flatMap((t) => t.position?.sources ?? []), ...(result.dossiers ?? []).flatMap((d) => d.sources)];
    this.urls = new Set(extractUrls([...this.cited, ...[...this.answers.values()].flat(), ...materials.map((m) => m.source)]).map(bareUrl));
  }

  private textOf(m: Material): Promise<string | null> {
    let text = this.texts.get(m.path);
    if (!text) {
      const file = path.join(this.dir, m.path);
      const inside = !path.relative(this.dir, file).startsWith("..");
      text = !inside || NOT_TEXT.test(m.path) ? Promise.resolve(null) : stat(file).then((s) => (s.size > MAX_TEXT ? null : readFile(file, "utf8")), () => null);
      this.texts.set(m.path, text);
    }
    return text;
  }

  private material(source: string): Material | undefined {
    const named = source.replace(/\\/g, "/").toLowerCase();
    const short = (m: Material) => m.path.replace(/\\/g, "/").replace(/^materials\//, "").toLowerCase();
    const whole = this.materials.filter((m) => named.includes(short(m)));
    if (whole.length) return whole.sort((a, b) => b.path.length - a.path.length)[0];
    const byName = this.materials.filter((m) => {
      const base = path.posix.basename(short(m));
      return base.includes(".") && new RegExp(`(^|[^\\p{L}\\d._-])${base.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\d])`, "u").test(named);
    });
    return byName.length === 1 ? byName[0] : undefined;
  }

  async check(n: ReportNumber): Promise<Checked> {
    const checked = await this.named(n);
    // The list named no source, so a number that is also in the question is only a hint.
    return checked.reason === "no_source" && mentions(this.question, n.text) === "yes" ? { state: "named", reason: "maybe_question", origin: { kind: "question", ref: "" } } : checked;
  }

  private async named(n: ReportNumber): Promise<Checked> {
    const source = n.source?.trim() ?? "";
    if (!source || /^(none|unknown|немає|—|-)$/i.test(source)) return { state: "none", reason: "no_source" };
    if (/^(the\s+)?(moderator|модератор)/i.test(source)) return { state: "none", reason: "moderator" };
    const url = extractUrls([source])[0];
    const fetched = url ? this.materials.find((m) => m.kind === "url" && bareUrl(m.source) === bareUrl(url)) : undefined;
    const file = fetched ?? (url ? undefined : this.material(source));
    if (file) {
      const origin = fetched ? { kind: "link" as const, ref: url! } : { kind: "file" as const, ref: originOf(file) === "previous" ? path.posix.basename(file.path) : file.path.replace(/^materials[\\/]/, "") };
      const text = await this.textOf(file);
      if (text === null) return { state: "named", reason: "file_unread", origin };
      const found = mentions(text, n.text);
      return found === "yes" ? { state: "ok", reason: "in_file", origin } : found === "unsure" ? { state: "named", reason: "file_unread", origin } : { state: "none", reason: "not_in_file", origin };
    }
    if (url) return this.urls.has(bareUrl(url)) ? { state: "named", reason: "link_unopened", origin: { kind: "link", ref: url } } : { state: "none", reason: "unknown_source", origin: { kind: "text", ref: url } };
    if (/^(?:(?:the|your|user'?s|person'?s)\s+)*question(?![\p{L}])|^(?:ваше\s+)?(?:за)?питання(?![\p{L}])/iu.test(source)) {
      const origin = { kind: "question" as const, ref: "" };
      const found = mentions(this.question, n.text);
      return found === "yes" ? { state: "ok", reason: "in_question", origin } : found === "unsure" ? { state: "named", reason: "maybe_question", origin } : { state: "none", reason: "not_in_question", origin };
    }
    const label = /^(?:participant|учасник\S*)?\s*\(?([A-Z])\d?\)?(?![\p{L}])/iu.exec(source)?.[1]?.toUpperCase();
    const seat = this.result.seats.find((s) => s.label === label);
    if (seat) {
      const said = (this.answers.get(seat.id) ?? []).some((t) => mentions(t, n.text) !== "no");
      return { state: "none", reason: said ? "estimate" : "not_in_answer", origin: { kind: "seat", ref: seat.id } };
    }
    const origin = { kind: "text" as const, ref: source };
    return source.length > 3 && this.cited.some((c) => c.toLowerCase().includes(source.toLowerCase())) ? { state: "named", reason: "cited", origin } : { state: "none", reason: "unknown_source", origin };
  }
}

/** Checks the moderator's list with this code alone: arithmetic, and whether the named sources are there. */
export async function checkNumbers(dir: string, materials: Material[], result: ConsiliumResult, question: string): Promise<CheckedNumber[]> {
  const sources = new Sources(dir, materials, result, question);
  return Promise.all(
    (result.numbers ?? []).map(async (n): Promise<CheckedNumber> => {
      const from = await sources.check(n);
      const math = n.formula ? checkFormula(n.text, n.formula) : null;
      if (!math) return { ...n, ...from };
      return { ...n, state: math.ok ? "ok" : "mismatch", reason: math.ok ? "adds_up" : "differs", result: math.result, ...(from.origin ? { origin: from.origin } : {}) };
    }),
  );
}

/** Replaces a number that does not match its formula in the chosen places; null when that is no longer possible. */
export function fixNumber(r: ConsiliumResult, index: number, places: number[], expected: { text: string; to: string }, at: string): ConsiliumResult | null {
  const n = r.numbers?.[index];
  if (!n?.formula || !r.report || n.text !== expected.text) return null;
  const math = checkFormula(n.text, n.formula);
  if (!math || math.ok || math.result !== expected.to) return null;
  const report = replaceNumber(normalizeReport(r.report), n.text, math.result, places);
  if (report === null) return null;
  const fix: NumberFix = { from: n.text, to: math.result, meaning: n.meaning, formula: n.formula, at, places: new Set(places).size };
  return {
    ...r,
    report,
    numbers: r.numbers!.map((x, i) => (i === index ? { ...x, text: math.result } : x)),
    numberFixes: [...(r.numberFixes ?? []), fix],
    original: r.original ?? { report: r.report, numbers: r.numbers! },
  };
}

/** The report and its numbers as the moderator wrote them. */
export function withoutFixes(r: ConsiliumResult): ConsiliumResult {
  if (!r.original) return r;
  const back = { ...r, ...r.original };
  delete back.original;
  delete back.numberFixes;
  return back;
}
