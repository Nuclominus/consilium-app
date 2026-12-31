/** A fenced code block: its info string ("json", "chart", "") and its body, with line offsets. */
interface Fence {
  lang: string;
  body: string;
  /** Index in the text where the opening fence line starts. */
  start: number;
  /** Index right after the closing fence line (or the end of the text, if never closed). */
  end: number;
}

/** Fenced blocks found line by line, so a ```chart block never pairs its closing fence with the next opener. */
export function fencedBlocks(text: string): Fence[] {
  const out: Fence[] = [];
  let open: { marker: string; lang: string; start: number; bodyStart: number } | null = null;
  let pos = 0;
  for (const line of text.split("\n")) {
    const next = pos + line.length + 1;
    const m = /^ {0,3}(`{3,}|~{3,})[ \t]*([^\s`]*)[^`]*$/.exec(line);
    if (m) {
      if (!open) open = { marker: m[1]!, lang: m[2]!.toLowerCase(), start: pos, bodyStart: next };
      else if (!m[2] && m[1]![0] === open.marker[0] && m[1]!.length >= open.marker.length) {
        out.push({ lang: open.lang, body: text.slice(open.bodyStart, pos), start: open.start, end: Math.min(next, text.length) });
        open = null;
      }
    }
    pos = next;
  }
  if (open) out.push({ lang: open.lang, body: text.slice(Math.min(open.bodyStart, text.length)), start: open.start, end: text.length });
  return out;
}
