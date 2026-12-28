import { z } from "zod";

export const PositionSchema = z.object({
  thesis: z.string().min(1),
  arguments: z.array(z.string()).default([]),
  sources: z.array(z.string()).default([]),
  confidence: z.number().min(0).max(1).default(0.5),
  open_questions: z.array(z.string()).default([]),
  /** Critique rounds only: what changed since the previous position and why. */
  changes: z.string().optional(),
  /**
   * Critique rounds only: how far the position moved. "refined" keeps the conclusion and only
   * adds detail or caveats; "changed" means the main conclusion or recommendation moved.
   */
  shift: z.preprocess((v) => (typeof v === "string" ? v.trim().toLowerCase() : v), z.enum(["none", "refined", "changed"])).optional().catch(undefined),
  /** Critique rounds only: points of agreement / disagreement with others. */
  agree_with: z.array(z.string()).default([]),
  disagree_with: z.array(z.string()).default([]),
  /** Critique rounds only: own earlier arguments the participant no longer stands behind, and why. */
  withdrawn: z.array(z.string()).optional().catch(undefined),
});
export type Position = z.infer<typeof PositionSchema>;

/** The JSON block that ends a Deep Research dossier. */
export const DossierSchema = z.object({
  summary: z.string().default(""),
  findings: z.array(z.string()).default([]),
  sources: z.array(z.string()).default([]),
  open_questions: z.array(z.string()).default([]),
});
export type Dossier = z.infer<typeof DossierSchema>;

export function parseDossier(text: string): Dossier | null {
  const r = DossierSchema.safeParse(extractJson(text));
  return r.success ? r.data : null;
}

export const ModeratorCheckSchema = z.object({
  continue: z.boolean(),
  reason: z.string().default(""),
  /** Open disagreements the next critique round should settle. */
  focus: z.array(z.string()).default([]).catch([]),
});
export type ModeratorCheck = z.infer<typeof ModeratorCheckSchema>;

/** The moderator's chat title, cleaned up; null when the answer has none worth showing. */
export function parseTitle(text: string): string | null {
  const json = extractJson(text);
  let raw = json && typeof json === "object" && typeof (json as { title?: unknown }).title === "string" ? (json as { title: string }).title : null;
  if (raw === null) {
    // Some models answer with the bare title; accept one short line.
    const lines = stripJsonBlock(text).split("\n").map((l) => l.trim()).filter(Boolean);
    raw = lines.length === 1 ? lines[0]! : null;
  }
  if (!raw) return null;
  let t = raw.replace(/\s+/g, " ").trim();
  t = t.replace(/^(?:title|назва)\s*:\s*/i, "");
  t = t.replace(/^["'«»“”„`*#\s]+|["'«»“”„`*.。\s]+$/g, "").trim();
  if (!t || t.length > 80) return t ? shorten(t, 60) : null;
  return t;
}

function shorten(t: string, max: number): string {
  if (t.length <= max) return t;
  const cut = t.slice(0, max + 1);
  const space = cut.lastIndexOf(" ");
  return `${(space > max / 2 ? cut.slice(0, space) : t.slice(0, max)).replace(/[\s,;:–—-]+$/, "")}…`;
}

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

/** Extracts the last JSON object from an answer (```json fenced block preferred). */
export function extractJson(text: string): unknown {
  const fences = fencedBlocks(text).filter((f) => f.lang === "json" || f.lang === "");
  for (let i = fences.length - 1; i >= 0; i--) {
    const parsed = tryParse(fences[i]!.body);
    if (parsed !== undefined) return parsed;
  }
  // Fallback: the last balanced {...} in the text.
  const end = text.lastIndexOf("}");
  if (end === -1) return undefined;
  let depth = 0;
  for (let i = end; i >= 0; i--) {
    const ch = text[i];
    if (ch === "}") depth++;
    else if (ch === "{") {
      depth--;
      if (depth === 0) return tryParse(text.slice(i, end + 1));
    }
  }
  return undefined;
}

function tryParse(s: string): unknown {
  try {
    return JSON.parse(s.trim());
  } catch {
    return undefined;
  }
}

export function parsePosition(text: string): Position | null {
  const r = PositionSchema.safeParse(extractJson(text));
  return r.success ? r.data : null;
}

export function parseModeratorCheck(text: string): ModeratorCheck | null {
  const r = ModeratorCheckSchema.safeParse(extractJson(text));
  return r.success ? r.data : null;
}

/** Text answer without the trailing JSON block, for human-readable transcripts. Other code blocks (charts, examples) stay. */
export function stripJsonBlock(text: string): string {
  const last = fencedBlocks(text).at(-1);
  if (!last || (last.lang !== "json" && last.lang !== "") || text.slice(last.end).trim()) return text.trim();
  return text.slice(0, last.start).trim();
}
