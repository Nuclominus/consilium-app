import { normalizeReport } from "../../src/report/format";
import { t } from "./i18n";
import { renderMarkdown } from "./markdown";
import type { SessionView } from "./model";
import { markNumbers, numbersStrip, type ReportNumbers } from "./numbers";
import type { SessionDetail } from "./types";
import { iconHtml } from "./views/icons";

/** The moderator's report in the common layout; reports saved before the server enforced it are fixed here. */
export function reportMarkdown(detail: SessionDetail, view: SessionView): string | null {
  const md = view.report ?? detail.report;
  return md ? normalizeReport(md) : null;
}

const LEAD_HEADING = /коротк|short|відповід|answer|вердикт|verdict|висновок|summary|підсум/i;

/** A branch's report opens with what differs from the main one; the short answer comes after it. */
function withoutDifference(md: string): string {
  const heads = [...md.matchAll(/^##\s+(.*)$/gm)];
  return heads[1] && !LEAD_HEADING.test(heads[0]![1]!) ? md.slice(heads[1].index) : md;
}

/** The first paragraph of the short answer, as plain text, for the moderator's message in the chat. */
export function reportLead(md: string, branch = false): string {
  const body = (branch ? withoutDifference(md) : md)
    .split("\n")
    .filter((l) => !/^\s*#{1,6}\s/.test(l))
    .join("\n");
  const blocks = body.split(/\n\s*\n/).map((b) => b.trim()).filter(Boolean);
  const para = blocks.find((b) => !/^(#|\||[-*]\s|\d+\.\s|>)/.test(b)) ?? blocks[0] ?? "";
  const text = para
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/[*_`>#]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return text.length > 360 ? `${text.slice(0, 357).trimEnd()}…` : text;
}

const SOURCES_HEADING = /^\s*(\d+[.)]\s*)?(джерела|sources)(?!\p{L})/iu;

/** Report HTML with the short-answer section framed, as in the mockup, and without the moderator's
 * Sources section when the "Sources and context" card shows the same list. */
export interface SeatInfo {
  id: string;
  /** The person can ask this participant a question. */
  ask: boolean;
  title: string;
  /** The title without the number that tells two equal roles apart: the moderator never writes it. */
  name: string;
  /** "A", "B": how the moderator refers to the participant. */
  label: string;
  color: string;
  /** The seat's colour, 0 to 7, for charts. */
  hue: number;
  confidence: number | null;
}

/** What the report says about one participant's position; the panel beside the report shows it. */
export interface ReportPosition {
  seat: string;
  html: string;
}

export interface ReportHtml {
  html: string;
  boxed: boolean;
  toc: TocItem[];
  asked: number;
  positions: ReportPosition[];
}

export interface TocItem {
  id: string;
  title: string;
  /** On screen the panel shows this section. */
  printOnly?: boolean;
}

const POSITIONS_HEADING = /позиці|position/i;

/** The elements between a heading and the next heading of the same or a higher level. */
function sectionOf(head: Element): Element[] {
  const level = Number(head.tagName[1]);
  const out: Element[] = [];
  let next = head.nextElementSibling;
  while (next && !(/^H[1-6]$/.test(next.tagName) && Number(next.tagName[1]) <= level)) {
    out.push(next);
    next = next.nextElementSibling;
  }
  return out;
}

const PARTICIPANT_PATTERN = /^(учасни|participant)/i;

const LETTER_PATTERN = /^(?:Учасни\p{L}*|Participant)\s+([A-Z])(?!\p{L})|\(([A-Z])\)/u;

/** "Participant A (Analyst), confidence 0.7" -> "Participant A (Analyst)": the card shows the confidence itself. */
const CONFIDENCE_PATTERN = /[\s,;:—–-]*(впевненість|confidence)(?![\p{L}]).*$/iu;

/** A participant's block in the positions section: a paragraph or list item that opens with a bold name. */
function boldLead(el: Element): Element | null {
  if (el.tagName !== "P" && el.tagName !== "LI") return null;
  const first = [...el.childNodes].find((n) => !(n.nodeType === 3 && !n.textContent?.trim()));
  return first instanceof Element && (first.tagName === "STRONG" || first.tagName === "B") ? first : null;
}

/** Positions of the participants become one card per participant, side by side on a wide pane.
 * A card starts at a paragraph that opens with a participant's name in bold ("**Analyst (A).** text")
 * and takes everything up to the next one: moderators often add lists and paragraphs under a name.
 * Anything before the first name stays as prose. */
function positionCards(head: Element, seats: SeatInfo[], positions: ReportPosition[], namesOnly = false): boolean {
  const body = sectionOf(head);
  const list = body.length === 1 && /^(UL|OL)$/.test(body[0]!.tagName) ? [...body[0]!.children] : body;
  // The letter in "Participant A" or "(A)" is exact; otherwise the longest title wins ("Risk analyst" over "Analyst").
  const seatOf = (name: string) => {
    const m = LETTER_PATTERN.exec(name);
    return (
      seats.find((x) => m && x.label === (m[1] ?? m[2])) ??
      seats.filter((x) => x.name && name.toLowerCase().includes(x.name.toLowerCase())).sort((a, b) => b.name.length - a.name.length)[0]
    );
  };
  const nameOf = (el: Element) => (boldLead(el)?.textContent ?? "").trim();
  const named = list.filter((el) => {
    const name = nameOf(el);
    return !!name && (!!seatOf(name) || PARTICIPANT_PATTERN.test(name));
  });
  // Without known names, only a section made entirely of bold-led paragraphs counts.
  const starts = named.length >= 2 ? named : !namesOnly && list.every((el) => boldLead(el)) ? list : [];
  if (starts.length < 2) return false;
  // Items of a whole-section list are all moved into cards, so the list must open with a name.
  if (list !== body && starts[0] !== list[0]) return false;
  const grid = document.createElement("div");
  grid.className = "pos-grid";
  let text: HTMLDivElement | null = null;
  const used: Element[] = [];
  for (const el of list) {
    if (!starts.includes(el)) {
      if (!text) continue;
      text.append(el.cloneNode(true));
      used.push(el);
      continue;
    }
    const strong = boldLead(el)!;
    const name = (strong.textContent ?? "").trim().replace(/[.:\s]+$/, "").replace(CONFIDENCE_PATTERN, "").replace(/[.:,\s]+$/, "");
    const seat = seatOf(name);
    strong.remove();
    const card = document.createElement("div");
    card.className = "pos-card";
    if (seat) {
      card.style.setProperty("--seat", seat.color);
      card.dataset.seat = seat.id;
    }
    const top = document.createElement("div");
    top.className = "pos-head";
    const dot = document.createElement("i");
    dot.className = "seat-dot";
    dot.style.background = seat?.color ?? "var(--muted)";
    const title = document.createElement("b");
    title.textContent = name;
    top.append(dot, title);
    if (seat?.confidence != null) {
      const conf = document.createElement("span");
      conf.className = "conf";
      conf.textContent = `${Math.round(seat.confidence * 100)}%`;
      top.append(conf);
    }
    text = document.createElement("div");
    text.className = "pos-text";
    const lead = document.createElement("p");
    lead.innerHTML = el.innerHTML.replace(/^\s*[—–:.,-]?\s*/, "");
    text.append(lead);
    card.append(top, text);
    if (seat?.ask) {
      const ask = document.createElement("button");
      ask.type = "button";
      ask.className = "ask-btn";
      ask.dataset.ask = seat.id;
      ask.setAttribute("aria-label", t("Ask: {name}", { name: seat.title }));
      ask.innerHTML = iconHtml("followUp", 15);
      ask.append(t("Ask"));
      card.append(ask);
    }
    grid.append(card);
    used.push(el);
  }
  // A whole-section list is replaced as one; otherwise the grid takes the first card's place.
  if (list !== body) body[0]!.replaceWith(grid);
  else {
    used[0]!.before(grid);
    used.forEach((el) => el.remove());
  }
  const cards = [...grid.children] as HTMLElement[];
  // The panel has one card for each participant: only a section that maps onto them one to one moves there.
  if (cards.every((c) => c.dataset.seat) && new Set(cards.map((c) => c.dataset.seat)).size === cards.length) {
    positions.push(...cards.map((c) => ({ seat: c.dataset.seat!, html: c.querySelector(".pos-text")!.innerHTML })));
    grid.classList.add("print-only");
    if (sectionOf(head).length === 1) head.classList.add("print-only");
  }
  return true;
}

/** "[A, C]" at the end of a list item: the participants who raised that open question. */
const ASKED_BY = /\s*\[\s*([A-Z](?:\s*,\s*[A-Z])*)\s*\]\s*$/;

/**
 * Open questions the moderator merged and tagged with their authors ("... ? [A, C]", see
 * REPORT_FORMAT_RULES): the tag becomes the participants' coloured dots. Returns how many items
 * were tagged; when there are any, the participants' own question list would only repeat them.
 */
function askedByDots(root: DocumentFragment, seats: SeatInfo[]): number {
  let n = 0;
  // Only the last section holds what remains open; a bracketed letter elsewhere is something else.
  const lastHead = [...root.children].filter((el) => el.tagName === "H2").at(-1);
  const items = [...root.querySelectorAll("li")].filter((li) => !lastHead || lastHead.compareDocumentPosition(li) & Node.DOCUMENT_POSITION_FOLLOWING);
  for (const li of items) {
    const last = [...li.childNodes].reverse().find((c) => c.nodeType !== Node.TEXT_NODE || c.textContent?.trim());
    if (!last || last.nodeType !== Node.TEXT_NODE) continue;
    const m = ASKED_BY.exec(last.textContent ?? "");
    if (!m) continue;
    const who = m[1]!.split(",").map((l) => seats.find((s) => s.label === l.trim())).filter((s): s is SeatInfo => !!s);
    if (!who.length) continue;
    last.textContent = (last.textContent ?? "").slice(0, m.index);
    const dots = document.createElement("span");
    dots.className = "seat-dots asked-by";
    dots.title = who.map((s) => s.title).join(", ");
    for (const s of who) {
      const dot = document.createElement("i");
      dot.className = "seat-dot";
      dot.style.background = s.color;
      dots.append(dot);
    }
    li.append(dots);
    n++;
  }
  return n;
}

export function reportHtml(md: string, avg: number | null, dropSources: boolean, seats: SeatInfo[], branch: boolean, numbers?: ReportNumbers): ReportHtml {
  const html = renderMarkdown(md, { seats: seats.map((s) => ({ title: s.name, color: s.hue })) });
  if (typeof document === "undefined") return { html, boxed: false, toc: [], asked: 0, positions: [] };
  let boxed = false;
  const tpl = document.createElement("template");
  tpl.innerHTML = html;
  const root = tpl.content;
  const first = [...root.children].find((el) => /^H[1-3]$/.test(el.tagName));
  // A leading H1 that only repeats the question adds nothing under our own title.
  if (first?.tagName === "H1" && !LEAD_HEADING.test(first.textContent ?? "")) first.remove();
  if (dropSources) {
    const src = [...root.children].find((el) => /^H[1-6]$/.test(el.tagName) && SOURCES_HEADING.test(el.textContent ?? ""));
    if (src) {
      const level = Number(src.tagName[1]);
      let next = src.nextElementSibling;
      while (next && !(/^H[1-6]$/.test(next.tagName) && Number(next.tagName[1]) <= level)) {
        const cur = next;
        next = next.nextElementSibling;
        cur.remove();
      }
      src.remove();
    }
  }
  if (numbers) markNumbers(root, numbers.list);
  let head = [...root.children].find((el) => /^H[1-3]$/.test(el.tagName));
  if (branch && head && !LEAD_HEADING.test(head.textContent ?? "")) {
    const difference = sectionOf(head);
    for (const el of difference) (el.tagName === "TABLE" ? el : el.querySelector("table"))?.classList.add("diff-table");
    head = [...root.children].slice([...root.children].indexOf(difference.at(-1) ?? head) + 1).find((el) => /^H[1-3]$/.test(el.tagName));
  }
  if (head && LEAD_HEADING.test(head.textContent ?? "")) {
    const box = document.createElement("section");
    box.className = "lead-box";
    const level = Number(head.tagName[1]);
    head.replaceWith(box);
    const label = document.createElement("div");
    label.className = "lead-label";
    label.textContent = head.textContent ?? "";
    box.append(label);
    let next = box.nextElementSibling;
    while (next && !(/^H[1-6]$/.test(next.tagName) && Number(next.tagName[1]) <= level)) {
      const cur = next;
      next = next.nextElementSibling;
      box.append(cur);
    }
    if (avg !== null) {
      // The panel's final confidence sits in the answer box, as in the mockup.
      const bar = document.createElement("div");
      bar.className = "conf-bar";
      const label = document.createElement("span");
      label.textContent = t("Participants' average final confidence");
      const meter = document.createElement("span");
      meter.className = "meter";
      const fill = document.createElement("div");
      fill.style.width = `${avg}%`;
      fill.style.background = "var(--green)";
      meter.append(fill);
      const val = document.createElement("b");
      val.textContent = `${avg}%`;
      bar.append(label, meter, val);
      box.append(bar);
    }
    boxed = true;
  }
  if (numbers) {
    const box = root.querySelector(".lead-box");
    if (box) box.after(...numbersStrip(numbers));
    else root.prepend(...numbersStrip(numbers));
  }
  // Top-level sections, for the contents in the overview rail.
  const heads = [...root.children].filter((el) => /^H[1-6]$/.test(el.tagName));
  const top = heads.length ? Math.min(...heads.map((h) => Number(h.tagName[1]))) : 0;
  const leadLevel = boxed && head ? Number(head.tagName[1]) : 0;
  const level = leadLevel && (!top || leadLevel <= top) ? leadLevel : top;
  const toc: TocItem[] = [];
  for (const el of root.children) {
    const isLead = el.classList.contains("lead-box");
    if (!isLead && !(/^H[1-6]$/.test(el.tagName) && Number(el.tagName[1]) === level)) continue;
    const title = (isLead ? el.querySelector(".lead-label")?.textContent : el.textContent)?.trim() ?? "";
    if (!title) continue;
    el.id = `report-sec-${toc.length}`;
    toc.push({ id: el.id, title });
  }
  const pos = heads.find((el) => el.parentNode === root && !LEAD_HEADING.test(el.textContent ?? "") && POSITIONS_HEADING.test(el.textContent ?? ""));
  // The section is found by its name, or else as the first one written as paragraphs led by the
  // participants' names: a scenario or a moderator may call it differently.
  const positions: ReportPosition[] = [];
  if (!(pos && positionCards(pos, seats, positions))) {
    for (const h of heads) if (h.parentNode === root && h !== pos && positionCards(h, seats, positions, true)) break;
  }
  for (const item of toc) if (root.querySelector(`#${item.id}`)?.classList.contains("print-only")) item.printOnly = true;
  const asked = askedByDots(root, seats);
  const div = document.createElement("div");
  div.append(root);
  return { html: div.innerHTML, boxed, toc, asked, positions };
}
