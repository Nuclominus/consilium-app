/**
 * One layout for the moderator's report, whatever the transport, mode or model.
 *
 * The prompt asks for it (see REPORT_FORMAT_RULES), and normalizeReport() enforces it on what the
 * moderator actually wrote, so the app, report.md, the PDF and agents all get the same shape:
 * - no title above the sections (the app and report.md print their own);
 * - every section is a level-2 heading, sub-sections are level 3 and below;
 * - headings carry no numbering ("1. Short answer" -> "Short answer") and no bold markers;
 * - no ```markdown fence around the whole text.
 *
 * Pure string code: used by the server and by the web UI (for reports saved before this rule).
 */

/** The same sections in every report, whatever the scenario: a scenario only says what goes in them. */
const SECTIONS = [
  "Short answer: 3-5 sentences.",
  "Positions of the participants: one short paragraph each, by role and label.",
  "Points of agreement.",
  "Disagreements: for each, the arguments of each side and your assessment.",
  "Sources: every source the participants cited, deduplicated.",
  "Confidence and what remains open.",
];

const sectionList = (count: string, sections: string[]) => `Write the report in Markdown with exactly these ${count} sections, in this order:\n${sections.map((s, i) => `${i + 1}. ${s}`).join("\n")}`;

export const REPORT_SECTIONS = sectionList("six", SECTIONS);

/** The report of a "what if" branch opens with what the new condition or the new line-up changed. */
export const branchReportSections = (lineup: boolean) => sectionList("seven", [
  `What differs from the main branch: a table with the columns "" (empty), "Main branch" and "This branch" and exactly ${lineup ? 'five rows: "Line-up" (the roles; in "This branch" say who left and who joined)' : "four rows:"}${lineup ? ", " : " "}"Recommendation", "Main argument", "Who changed their mind" (by role, after the point where the branches part; "nobody" if so) and "Confidence" (the average final confidence given above, in percent). Translate the column and row names. After the table, one or two sentences on why the new ${lineup ? "line-up or condition" : "condition"} changed the outcome, or that it did not. The other sections are about this branch only.`,
  ...SECTIONS,
]);

/** The report of a repeated run opens with what changed since the previous one. */
export const RECURRING_REPORT_SECTIONS = sectionList("seven", [
  "What changed since last time: one to three sentences on whether the recommendation changed since the previous report, and why. If nothing important changed, say so. No lists and no tables: the app compares the two reports point by point itself. The other sections stand on their own, for a reader who has not seen the previous report.",
  ...SECTIONS,
]);

const formatRules = (first: string) => `Formatting rules (follow them exactly, the app parses this layout):
- Start directly with the first section. No title, preface or horizontal rule above it.
- Each section is a level-2 Markdown heading ("## "), with only the section name, translated into the report's language. Do not number the headings and do not make them bold.
- Use "### " and deeper only inside a section.
- Keep the sections and their order; the first one is always ${first}.
- In the section about the participants, write one paragraph per participant that starts with the role in bold, e.g. "**Analyst (A).** text".
- In the last section, give the questions that remain open as one numbered list. Merge questions that several participants asked into one item, and end each item with the labels of the participants who raised it in square brackets, e.g. "1. Which problem does the migration solve? [A, C]". Questions only you raise get no brackets.
- Do not wrap the report in a code block.`;

export const REPORT_FORMAT_RULES = formatRules("the short answer");
export const BRANCH_REPORT_FORMAT_RULES = formatRules("what differs from the main branch, and the second one is the short answer");
export const RECURRING_REPORT_FORMAT_RULES = `${formatRules("what changed since last time, and the second one is the short answer")}
- Write the points of agreement and the disagreements as "- " lists, one point per item; the arguments of each side go in the same item. When a point of the previous report still holds, keep its wording as it was, so that the app can match the two.`;

const HEADING = /^(#{1,6})[ \t]+(.*?)[ \t]*#*[ \t]*$/;
const FENCE = /^\s*(`{3,}|~{3,})/;
/** "1. ", "1) ", "2 - ", "IV. ", "Розділ 3:" style prefixes of a section heading. */
const NUMBERING = /^(?:(?:\d{1,2}|[IVX]{1,5})(?:[.)]|\s+[-–—:])|\d{1,2}\.\d{1,2}\.?)\s+/;
/** A whole line in bold that stands in for a heading: "**1. Short answer**". */
const BOLD_LINE = /^\s*(?:\*\*|__)(.+?)(?:\*\*|__)\s*:?\s*$/;

interface Line {
  text: string;
  /** Heading level, 0 for anything else (including lines inside code blocks). */
  level: number;
  title: string;
}

function unwrapFence(md: string): string {
  const m = /^\s*(`{3,}|~{3,})[ \t]*(?:markdown|md)?[ \t]*\n([\s\S]*?)\n\s*\1\s*$/i.exec(md);
  return m ? m[2]! : md;
}

function cleanTitle(title: string): string {
  return title
    .replace(/^(\*\*|__)(.*)\1$/, "$2")
    .trim()
    .replace(NUMBERING, "")
    .replace(/^(\*\*|__)(.*)\1$/, "$2")
    .trim();
}

function parse(md: string): Line[] {
  const out: Line[] = [];
  let fence: string | null = null;
  for (const text of md.split("\n")) {
    const f = FENCE.exec(text);
    if (f) {
      if (!fence) fence = f[1]!;
      else if (f[1]!.startsWith(fence[0]!) && f[1]!.length >= fence.length) fence = null;
      out.push({ text, level: 0, title: "" });
      continue;
    }
    const h = fence ? null : HEADING.exec(text);
    out.push(h ? { text, level: h[1]!.length, title: h[2]! } : { text, level: 0, title: "" });
  }
  return out;
}

export function normalizeReport(md: string): string {
  let lines = parse(unwrapFence(md.replace(/\r\n?/g, "\n")).trim());

  // Bold lines used as section headings: only when the moderator wrote no headings at all,
  // and at least two such lines are numbered (so ordinary bold sentences stay as they are).
  if (!lines.some((l) => l.level)) {
    const bold = lines.map((l, i) => ({ i, m: l.level === 0 ? BOLD_LINE.exec(l.text) : null })).filter((x) => x.m && NUMBERING.test(x.m[1]!.trim()));
    if (bold.length >= 2) for (const { i, m } of bold) lines[i] = { text: "", level: 2, title: m![1]! };
  }

  const heads = lines.filter((l) => l.level);
  if (!heads.length) return lines.map((l) => l.text).join("\n").trim();

  // A title: the first heading is the only one at its level, every other heading is deeper,
  // and it is an H1 or there are at least two sections under it.
  // It goes, along with a horizontal rule right after it; the text under it stays.
  const first = heads[0]!;
  const others = heads.slice(1);
  const next = others.length ? Math.min(...others.map((h) => h.level)) : 0;
  if (others.length && others.every((h) => h.level > first.level) && (first.level === 1 || others.filter((h) => h.level === next).length >= 2)) {
    const at = lines.indexOf(first);
    lines.splice(at, 1);
    while (lines[at] && !lines[at]!.level && !lines[at]!.text.trim()) lines.splice(at, 1);
    if (lines[at] && /^\s*([-*_])(\s*\1){2,}\s*$/.test(lines[at]!.text)) lines.splice(at, 1);
  }
  // A leading horizontal rule has nothing to separate.
  while (lines[0] && (!lines[0].text.trim() || /^\s*([-*_])(\s*\1){2,}\s*$/.test(lines[0].text)) && !lines[0].level) lines.shift();

  const rest = lines.filter((l) => l.level);
  const top = rest.length ? Math.min(...rest.map((l) => l.level)) : 2;
  const shift = 2 - top;
  lines = lines.map((l) => {
    if (!l.level) return l;
    const level = Math.min(6, Math.max(2, l.level + shift));
    const title = level === 2 ? cleanTitle(l.title) : l.title.trim();
    return { level, title, text: `${"#".repeat(level)} ${title}` };
  });
  return lines
    .map((l) => l.text)
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
