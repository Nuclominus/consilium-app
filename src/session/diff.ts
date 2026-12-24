import { normalizeReport } from "../report/format.js";

export type PointGroup = "conclusion" | "dispute" | "question";

/** One point of a report: a line that says what it is about and, when there is more, the rest as Markdown. */
export interface ReportPoint {
  group: PointGroup;
  title: string;
  body: string;
}

export interface ReportDiff {
  added: ReportPoint[];
  /** With the text of the previous report. */
  gone: ReportPoint[];
  kept: ReportPoint[];
}

export interface ReportParts {
  /** What the moderator says changed since the previous report; null when the report has no such section. */
  change: string | null;
  /** The short answer, as Markdown. */
  answer: string;
  points: ReportPoint[];
}

export const LEAD_HEADING = /коротк|short|відповід|answer|вердикт|verdict|висновок|summary|підсум/i;
export const POSITIONS_HEADING = /позиці|position/i;
export const DISPUTES_HEADING = /розбіжн|супереч|незгод|disagree|dispute/i;
const OPEN_HEADING = /відкрит|open|unresolved/i;
export const SOURCES_HEADING = /^(джерела|sources)(?!\p{L})/iu;
/** Shared stems of two points that say the same thing in slightly different words. */
const SAME = 0.6;
const STEM = 5;
/** A longer point without a title of its own shows its first sentence. */
const LONG = 160;

export function sectionsOf(md: string): { title: string; body: string }[] {
  return normalizeReport(md)
    .split(/^(?=## )/m)
    .filter((s) => s.startsWith("## "))
    .map((s) => {
      const nl = s.indexOf("\n");
      return { title: (nl < 0 ? s : s.slice(0, nl)).slice(3).trim(), body: nl < 0 ? "" : s.slice(nl + 1).trim() };
    });
}

/** `recurring`: the report was written with a previous one at hand, so it opens with what changed. */
export function reportParts(md: string, recurring: boolean): ReportParts {
  const sections = sectionsOf(md);
  const change = recurring && sections.length > 1 && !LEAD_HEADING.test(sections[0]!.title) ? sections.shift()!.body : null;
  const answer = sections.shift()?.body ?? "";
  // The rest is positions, agreement, disagreements, sources, what remains open: known by place, whatever the language.
  const complete = sections.length === 5;
  // The positions section names every participant as "**Analyst (A).**".
  const roles = new Set([...md.matchAll(/\*\*([^*(\n]+?) \([A-Z]\)/g)].map((m) => m[1]!));
  const points = sections.flatMap((s, i) => {
    if ((complete && (i === 0 || i === 3)) || POSITIONS_HEADING.test(s.title) || SOURCES_HEADING.test(s.title)) return [];
    const group = (complete && i === 2) || DISPUTES_HEADING.test(s.title) ? "dispute" : (complete && i === 4) || OPEN_HEADING.test(s.title) ? "question" : "conclusion";
    return pointsOf(group, s.body, roles);
  });
  return { change, answer, points };
}

/** A dispute is a "### " heading with its text or one list item; the other sections are lists. */
function pointsOf(group: PointGroup, body: string, roles: Set<string>): ReportPoint[] {
  const parts = body.split(/^###+ +/m);
  const heads = parts.length - 1;
  if (group === "dispute" ? heads > 0 : heads > 1 && !/^\d+[.)] /m.test(body))
    return parts.slice(1).map((part) => {
      const [title = "", ...rest] = part.split("\n");
      return { group, title: plain(title), body: rest.join("\n").trim() };
    });
  const items: { text: string; nested: string[] }[] = [];
  let open = false;
  for (const line of body.split("\n")) {
    const item = /^(?:[-*+]|\d+[.)])\s+(.+)$/.exec(line);
    const last = items.at(-1);
    if (item) items.push({ text: item[1]!, nested: [] });
    else if (open && last && /^\s+\S/.test(line)) {
      if (last.nested.length || /^\s+(?:[-*+|]|\d+[.)]\s)/.test(line)) last.nested.push(line.replace(/^ {1,4}|^\t/, ""));
      else last.text += ` ${line.trim()}`;
    }
    open = !!item || (open && (line.trim() === "" || /^\s/.test(line)));
  }
  const found = items.length
    ? items
    : body
        .split(/\n\s*\n/)
        .filter((p) => !/^\s*(#|\||```|>)/.test(p))
        .map((text) => ({ text, nested: [] }));
  return found.map(({ text, nested }) => pointOf(group, text.trim(), nested.join("\n"), roles)).filter((p) => p.title);
}

function pointOf(group: PointGroup, text: string, nested: string, roles: Set<string>): ReportPoint {
  const bold = /^(?:\*\*|__)(.+?)(?:\*\*|__)(\s*[.:–—-])?\s*/.exec(text);
  const head = bold && (bold[2] || /[.:?!]$/.test(bold[1]!)) ? bold : text.length > LONG ? /^(.{20,160}?[.?!])\s+(?=\p{Lu}|\*\*)/u.exec(text) : null;
  const rest = head ? text.slice(head[0].length) : "";
  return { group, title: plain(head ? head[1]! : text).replace(/[.:]$/, ""), body: [bySpeaker(rest, roles), nested].filter(Boolean).join("\n\n") };
}

/** "Analyst: … Skeptic: …" in one line becomes a paragraph per speaker. */
const bySpeaker = (s: string, roles: Set<string>): string =>
  s
    .replace(/(^|[.!?…»)] )(\p{Lu}[^.:!?*]{1,60}): /gu, (all, end: string, who: string) => (who.split(/, | (?:і|й|та|and) /).every((w) => roles.has(w)) ? `${end.trim()}\n\n**${who}:** ` : all))
    .replace(/\s+(?=\*\*[^*]{2,50}:\*\*)/g, "\n\n")
    .trim();

function plain(s: string): string {
  return s
    .replace(/\s*\[\s*[A-Z](?:\s*,\s*[A-Z])*\s*\]\s*$/, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/\*\*|__|`/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

interface Words {
  stems: Set<string>;
  numbers: string;
}

function wordsOf(s: string): Words {
  const words = s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  return {
    stems: new Set(words.filter((w) => w.length > 2 || /\d/.test(w)).map((w) => w.slice(0, STEM))),
    numbers: [...new Set(words.filter((w) => /^\d+$/.test(w)))].sort().join(" "),
  };
}

function similarity(a: Words, b: Words): number {
  // The same sentence with another figure is news.
  if (a.numbers && b.numbers && a.numbers !== b.numbers) return 0;
  if (!a.stems.size || !b.stems.size) return 0;
  const shared = [...a.stems].filter((w) => b.stems.has(w)).length;
  return (2 * shared) / (a.stems.size + b.stems.size);
}

/** Compares the points of two reports by title, without a model: closest pairs first, the rest is new or gone. */
export function diffPoints(before: ReportPoint[], after: ReportPoint[]): ReportDiff {
  const old = before.map((p) => wordsOf(p.title));
  const now = after.map((p) => wordsOf(p.title));
  const pairs = now
    .flatMap((n, i) => old.map((o, j) => ({ i, j, score: after[i]!.group !== before[j]!.group ? 0 : after[i]!.title === before[j]!.title ? 2 : similarity(n, o) })))
    .filter((p) => p.score >= SAME)
    .sort((a, b) => b.score - a.score);
  const usedNow = new Set<number>();
  const usedOld = new Set<number>();
  for (const { i, j } of pairs) {
    if (usedNow.has(i) || usedOld.has(j)) continue;
    usedNow.add(i);
    usedOld.add(j);
  }
  return {
    added: after.filter((_, i) => !usedNow.has(i)),
    gone: before.filter((_, j) => !usedOld.has(j)),
    kept: after.filter((_, i) => usedNow.has(i)),
  };
}
