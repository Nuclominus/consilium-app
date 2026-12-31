import { type CheckedNumber, isNumberCode, type NumberFix, type NumberState, ownPlaces, placesOf } from "../../src/report/numbers";
import { lang, t, tn } from "./i18n";

/** What the report shows of the check of its numbers. */
export interface ReportNumbers {
  list: CheckedNumber[];
  fixes: NumberFix[];
  /** The report may be changed now. */
  fixable: boolean;
}

export const stateLabel = (s: NumberState): string => ({ mismatch: t("Does not add up"), none: t("No source"), named: t("Not verified"), ok: t("Adds up") })[s];

const BLOCK = "p, li, td, th, h1, h2, h3, h4, h5, h6, .lead-label";
const SKIPPED = "a, button, pre, svg, figure, .seat-dots";

const skipped = (el: Element): boolean => !!el.closest(`${SKIPPED}, [data-number]`) || (!!el.closest("code") && !isNumberCode(el.closest("code")!.textContent ?? ""));

interface Piece {
  node: Text;
  start: number;
}

function blocksOf(root: ParentNode & Node): { text: string; pieces: Piece[] }[] {
  const out = new Map<Element, { text: string; pieces: Piece[] }>();
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const node = walker.currentNode as Text;
    const el = node.parentElement?.closest(BLOCK);
    if (!el) continue;
    let block = out.get(el);
    if (!block) out.set(el, (block = { text: "", pieces: [] }));
    if (skipped(node.parentElement!)) block.text += "\0".repeat(node.data.length);
    else {
      block.pieces.push({ node, start: block.text.length });
      block.text += node.data;
    }
  }
  return [...out.values()];
}

/** Underlines the checked numbers in the report's HTML; the text itself stays as it is. */
export function markNumbers(root: ParentNode & Node, list: CheckedNumber[]): void {
  // Longer ones first: "182 400 $ per year" before "182 400 $".
  const order = list.map((_, i) => i).sort((a, b) => list[b]!.text.length - list[a]!.text.length);
  const marks: { i: number; range: Range }[] = [];
  for (const i of order) {
    const places = blocksOf(root).flatMap((b) => placesOf(b.text, list[i]!.text).map(([from, to]) => ({ b, from, to })));
    for (const { b, from, to } of ownPlaces(places, list, i)) {
      const first = b.pieces.findLast((p) => p.start <= from);
      const last = b.pieces.findLast((p) => p.start < to);
      if (!first || !last) continue;
      const range = document.createRange();
      range.setStart(first.node, from - first.start);
      range.setEnd(last.node, to - last.start);
      const taken = marks.some((m) => m.range.compareBoundaryPoints(Range.END_TO_START, range) < 0 && m.range.compareBoundaryPoints(Range.START_TO_END, range) > 0);
      if (!taken) marks.push({ i, range });
    }
  }
  for (const { i, range } of marks) {
    const n = list[i]!;
    const mark = document.createElement("span");
    mark.className = `num-mark ${n.state}`;
    mark.dataset.number = String(i);
    mark.setAttribute("role", "button");
    mark.tabIndex = 0;
    mark.title = stateLabel(n.state);
    mark.setAttribute("aria-label", `${n.text}: ${stateLabel(n.state)}`);
    mark.append(range.extractContents());
    range.insertNode(mark);
    // Cutting at the edge of a <strong> leaves an empty one behind.
    for (const el of [mark.previousElementSibling, mark.nextElementSibling]) if (el && !el.childNodes.length && /^(STRONG|EM|B|I|DEL|CODE)$/.test(el.tagName)) el.remove();
  }
}

const button = (text: string, data: string, value: string, cls: string): HTMLButtonElement => {
  const b = document.createElement("button");
  b.type = "button";
  b.className = cls;
  b.dataset[data] = value;
  b.textContent = text;
  return b;
};

/** The strip under the short answer: only when some sum is wrong, or a number was changed. */
export function numbersStrip({ list, fixes, fixable }: ReportNumbers): HTMLElement[] {
  const wrong = list.flatMap((n, i) => (n.state === "mismatch" ? [i] : []));
  const out: HTMLElement[] = [];
  if (wrong.length) {
    const strip = document.createElement("div");
    strip.className = "num-strip";
    const text = document.createElement("span");
    text.textContent = wrong.length === 1 ? t("One number does not match its calculation.") : tn(wrong.length, "{n} number does not match its calculation.", "{n} numbers do not match their calculations.");
    strip.append(text, button(t("Show"), "numShow", String(wrong[0]), "btn ghost small"));
    if (fixable && wrong.length === 1) strip.append(button(t("Correct in the report"), "numFix", String(wrong[0]), "btn mint small"));
    out.push(strip);
  }
  if (fixes.length) {
    const note = document.createElement("p");
    note.className = "num-note";
    note.textContent = t("Corrected after the report was written: {list}", { list: fixes.map((f) => `${f.from} → ${f.to}`).join("; ") });
    out.push(note);
  }
  return out;
}

/** "3*4800*12+9600" -> "3 × 4 800 × 12 + 9 600". */
export function prettyFormula(formula: string): string {
  const group = lang() === "uk" ? "\u00a0" : ",";
  return formula
    .split("=")[0]!
    .replace(/\s*(\*|×|·)\s*/g, " × ")
    .replace(/\s*[/÷]\s*/g, " ÷ ")
    .replace(/([\d)%])\s*[-−]\s*/g, "$1 − ")
    .replace(/\s*\+\s*/g, " + ")
    .replace(/\s*(\.\.\.?|…)\s*/g, " … ")
    .replace(/(?<![\d.,])\d{4,}(?!\d)/g, (n) => n.replace(/\B(?=(\d{3})+$)/g, group))
    .trim();
}

/** A click, Enter or Space on a marked number or in the strip. */
export function openNumber(e: MouseEvent | KeyboardEvent, open: (number: number, fix: boolean) => void): void {
  const el = (e.target as HTMLElement).closest<HTMLElement>("[data-number], [data-num-show], [data-num-fix]");
  if (!el) return;
  if (e instanceof KeyboardEvent) {
    if (!el.dataset.number || (e.key !== "Enter" && e.key !== " ")) return;
    e.preventDefault();
  }
  open(Number(el.dataset.number ?? el.dataset.numShow ?? el.dataset.numFix), el.dataset.numFix !== undefined);
}
