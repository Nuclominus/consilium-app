import { matcher } from "../../src/session/match";
import { reducedMotion } from "./motion";
import type { Find } from "./router";

/** Registered with the CSS Custom Highlight API (see styles/search.css): the report's own markup stays as it is. */
const NAME = "found";

/** Text is searched in these pieces, the same ones the server splits a report into. */
const BLOCK = "p, li, h1, h2, h3, h4, h5, h6, tr, .lead-label, .src-path";
/** Shown only in print, or not part of the report's text. */
const SKIPPED = ".print-toc, .print-followups, .print-only, #report-fact-seats, button";

interface Block {
  el: Element;
  text: string;
  nodes: { node: Text; start: number }[];
}

function blocksOf(root: Element): Block[] {
  const out = new Map<Element, Block & { cell: Element | null }>();
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const node = walker.currentNode as Text;
    const el = node.parentElement?.closest(BLOCK);
    if (!el || !root.contains(el) || el.closest(SKIPPED) || node.parentElement!.closest(SKIPPED)) continue;
    const cell = node.parentElement!.closest("td, th");
    let block = out.get(el);
    if (!block) out.set(el, (block = { el, text: "", nodes: [], cell }));
    // The last word of a table cell must not run into the first one of the next.
    if (block.cell !== cell) block.text += " ";
    block.cell = cell;
    block.nodes.push({ node, start: block.text.length });
    block.text += node.data;
  }
  return [...out.values()];
}

/** Letters and digits only: Markdown marks, spaces and punctuation differ between the source and the page. */
export const bare = (s: string): string => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

function rangeOf(block: Block, from: number, to: number): Range {
  const at = (pos: number, end: boolean) => block.nodes.findLast((n) => (end ? n.start < pos : n.start <= pos))!;
  const [a, b] = [at(from, false), at(to, true)];
  const range = document.createRange();
  range.setStart(a.node, Math.min(from - a.start, a.node.length));
  range.setEnd(b.node, Math.min(to - b.start, b.node.length));
  return range;
}

/** Marks every match in the report and scrolls to the one the person picked. */
export function showFound(root: HTMLElement, find: Find): void {
  const m = matcher(find.q);
  if (!m) return;
  const blocks = [...root.querySelectorAll(".report, .pos-list")].flatMap(blocksOf);
  const matched = blocks.filter((b) => m.matches(b.text));
  if ("highlights" in CSS) CSS.highlights.set(NAME, new Highlight(...matched.flatMap((b) => m.ranges(b.text).map(([from, to]) => rangeOf(b, from, to)))));
  const at = bare(find.at);
  const target = (at && (matched.find((b) => bare(b.text).includes(at)) ?? blocks.find((b) => bare(b.text).includes(at)))) || matched[0];
  const pane = target?.el.closest(".pane-body, .info-body");
  if (!target || !pane) return;
  const box = target.el.getBoundingClientRect();
  const view = pane.getBoundingClientRect();
  pane.scrollTop += box.top - view.top - Math.max(24, (view.height - box.height) / 3);
  if (!reducedMotion()) target.el.animate([{ backgroundColor: "color-mix(in srgb, var(--green) 24%, transparent)" }, { backgroundColor: "transparent" }], { duration: 1600, easing: "ease-out" });
}

export function clearFound(): void {
  if ("highlights" in CSS) CSS.highlights.delete(NAME);
}

/** What to look for in the report to get to a found passage: its text from the match on. */
export function placeOf(text: string, q: string): string {
  const from = matcher(q)?.ranges(text)[0]?.[0] ?? 0;
  return text.slice(from, from + 60).replace(/…$/, "").trim();
}
