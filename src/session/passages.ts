import type { SessionRecord } from "./store.js";
import { DISPUTES_HEADING, LEAD_HEADING, POSITIONS_HEADING, sectionsOf, SOURCES_HEADING } from "./diff.js";

export type PassageKind = "conclusion" | "position" | "dispute" | "source";

/** One paragraph, list item or table row of a report, as plain text. */
export interface Passage {
  kind: PassageKind;
  text: string;
  /** Whose position it is: the participant's place at the table. */
  seat?: number;
}

export interface ReportText {
  /** The short answer. */
  answer: string;
  passages: Passage[];
}

const SEAT_LETTER = /(?:Учасни\p{L}*|Participant)\s+([A-Z])(?!\p{L})|\(([A-Z])\)/u;
const BOLD_LEAD = /^(?:\*\*|__)(.+?)(?:\*\*|__)\s*[—–:.,-]?\s*/;
const FENCE = /^\s*(`{3,}|~{3,})/;

function plain(s: string): string {
  return s
    .replace(/\s*\[\s*[A-Z](?:\s*,\s*[A-Z])*\s*\]\s*$/, "")
    .replace(/!?\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/<(https?:[^>\s]+)>/g, "$1")
    .replace(/\*\*|__|`|(?<![\p{L}\p{N}])\*|\*(?![\p{L}\p{N}])/gu, "")
    .replace(/\\([\\*_[\]().#|~-])/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

/** Paragraphs, list items, sub-headings and table rows, each as its own Markdown; charts and code are left out. */
function blocksOf(body: string): { text: string; heading: boolean }[] {
  const out: { text: string; heading: boolean }[] = [];
  let open = false;
  let fence: string | null = null;
  for (const line of body.split("\n")) {
    const f = FENCE.exec(line)?.[1];
    if (f) {
      if (!fence) fence = f;
      else if (f.startsWith(fence)) fence = null;
      open = false;
      continue;
    }
    if (fence) continue;
    const text = line.replace(/^\s*(?:>\s?)+/, "").trim();
    const heading = /^#{1,6}\s+(.+)$/.exec(text);
    const item = /^(?:[-*+]|\d+[.)])\s+(.+)$/.exec(text);
    if (!text || /^([-*_])(\s*\1){2,}$/.test(text) || /^\|?[\s:|-]+\|[\s:|-]*$/.test(text)) open = false;
    else if (heading) {
      out.push({ text: heading[1]!, heading: true });
      open = false;
    } else if (text.startsWith("|")) {
      out.push({ text: text.split("|").map((c) => c.trim()).filter(Boolean).join(" · "), heading: false });
      open = false;
    } else if (item || !open) {
      out.push({ text: item ? item[1]! : text, heading: false });
      open = true;
    } else out.at(-1)!.text += ` ${text}`;
  }
  return out;
}

/** What each section is about: by its heading, or by its place when the report has all the sections. */
function kindsOf(titles: string[]): { lead: number; kinds: PassageKind[] } {
  // A branch or a repeated run opens with what changed; the short answer is second.
  const lead = titles.length > 1 && !LEAD_HEADING.test(titles[0]!) && (LEAD_HEADING.test(titles[1]!) || titles.length === 7) ? 1 : 0;
  const complete = titles.length - lead === 6;
  const byPlace: PassageKind[] = ["conclusion", "position", "conclusion", "dispute", "source", "conclusion"];
  const kinds = titles.map((title, i): PassageKind => {
    if (i <= lead) return "conclusion";
    if (complete) return byPlace[i - lead]!;
    return SOURCES_HEADING.test(title) ? "source" : DISPUTES_HEADING.test(title) ? "dispute" : POSITIONS_HEADING.test(title) ? "position" : "conclusion";
  });
  return { lead, kinds };
}

/** What the report page shows, split into pieces to search in; null without a report. */
export function reportText(rec: SessionRecord): ReportText | null {
  const { report, seats, rounds } = rec.result;
  if (!report) return null;
  const found = sectionsOf(report);
  const sections = found.length ? found : [{ title: "", body: report }];
  const { lead, kinds } = kindsOf(sections.map((s) => s.title));
  const passages: Passage[] = [];
  let answer = "";
  sections.forEach((section, i) => {
    const kind = kinds[i]!;
    if (kind === "source") return;
    let seat = -1;
    const texts: string[] = [];
    for (const block of blocksOf(section.body)) {
      let text = block.text;
      if (kind === "position") {
        const name = block.heading ? text : BOLD_LEAD.exec(text)?.[1];
        const letter = name && SEAT_LETTER.exec(name);
        const named = letter ? seats.findIndex((s) => s.label === (letter[1] ?? letter[2])) : name ? seats.findIndex((s) => name.toLowerCase().includes(s.role.title.toLowerCase())) : -1;
        if (named >= 0) {
          seat = named;
          text = block.heading ? "" : text.replace(BOLD_LEAD, "");
        }
      }
      text = plain(text);
      if (!text) continue;
      texts.push(text);
      passages.push({ kind, text, ...(seat >= 0 ? { seat } : {}) });
    }
    if (i === lead) answer = texts.join(" ");
  });
  // The page lists the materials and what the participants cited in place of the moderator's own list.
  const cited = rounds.flatMap((r) => Object.values(r.positions).flatMap((p) => p.position?.sources ?? []));
  const files = rec.materials.map((m) => m.path.replace(/^materials\//, ""));
  // A source that names one of the materials is shown as that file.
  const listed = [...new Set([...files, ...cited.map((s) => s.trim()).filter((s) => !files.some((f) => s.includes(f)))])].filter(Boolean);
  const own = () => sections.flatMap((s, i) => (kinds[i] === "source" ? blocksOf(s.body).map((b) => plain(b.text)) : [])).filter(Boolean);
  for (const text of listed.length ? listed : own()) passages.push({ kind: "source", text });
  return { answer, passages };
}
