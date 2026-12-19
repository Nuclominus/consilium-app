import { readFile } from "node:fs/promises";
import path from "node:path";
import type { ProjectIndex } from "./indexer.js";

/** One entry of the context pack: a whole file or a line range of it. */
export interface PackItem {
  path: string;
  /** Inclusive 1-based line range; absent = the whole file. */
  lines?: { from: number; to: number };
  reason: string;
  /** Who put it there: the librarian, keyword search, or the person on the review screen. */
  by: "librarian" | "keyword" | "person" | "agent";
}

export interface Selection {
  items: PackItem[];
  /** 2-4 neutral sentences about the project, from the librarian (or the calling agent's brief). */
  summary: string;
  notIncluded: { path: string; reason: string }[];
  /** "agent": the outside agent that started the consilium picked it over MCP, unreviewed. */
  by: "librarian" | "keyword" | "agent";
}

/** Image and PDF files in the index, which the librarian may pick when the space allows them. */
const ASSET_RE = /\.(png|jpe?g|webp|gif|pdf|svg)$/i;

export function librarianPrompt(question: string, index: ProjectIndex, budgetKb: number, assets?: { maxFiles: number }): string {
  const assetFiles = assets ? index.files.filter((f) => ASSET_RE.test(f.path)).slice(0, 300) : [];
  const assetRule = assets
    ? `- You may also include up to ${assets.maxFiles} images or PDFs (png, jpg, webp, gif, pdf, svg) when they matter to the question: screenshots, diagrams, mockups, specs. They do not count toward the text budget, but every participant reads them, so take only what helps. Never give "lines" for them.`
    : "- Do not include images or PDFs: this pack takes text only.";
  const assetList = assetFiles.length ? `\n\nImages and PDFs in the project:\n${assetFiles.map((f) => `- ${f.path}`).join("\n")}` : "";
  return `You are the librarian of a consilium: several AI agents will debate the question below. You do NOT take part in the debate and must not answer the question.

Your job: choose the parts of the project that every participant will receive as their only knowledge of this project. All participants get exactly the same pack, so choose what is needed to reason about the question well, and nothing else.

Question:
"""
${question.trim()}
"""

Rules:
- The current working directory is the project. You may read its files to decide; read the README first, then the documentation, and only then look into code.
- Prefer sections (line ranges) of large documents over whole files. Include code files only when the documentation does not explain what the question needs.
- Stay within ${budgetKb} KB of text in total. Order items by importance: if the pack is too big, the last items are dropped.
${assetRule}
- Write the summary and every reason in the language of the question.
- Give a short, specific reason for every item. Do not judge or answer the question in the reasons or the summary.
- Do not include agent instruction files (CLAUDE.md, AGENTS.md, GEMINI.md, .claude/, .agents/, .codex/).
- Paths are relative to the project root, with forward slashes.

The project index (generated, no model involved):

${index.markdown}${assetList}

End your answer with one fenced JSON block, exactly in this shape:
\`\`\`json
{"summary": "2-4 neutral sentences: what this project is",
 "items": [{"path": "docs/architecture.md", "lines": "40-182", "reason": "..."}, {"path": "README.md", "reason": "..."}],
 "not_included": [{"path": "docs/deploy.md", "reason": "..."}]}
\`\`\`
"lines" is optional; leave it out to include the whole file.`;
}

function lastJsonBlock(text: string): unknown {
  const blocks = [...text.matchAll(/```(?:json)?\s*\n([\s\S]*?)```/g)].map((m) => m[1]!);
  for (const b of blocks.reverse()) {
    try {
      return JSON.parse(b);
    } catch {
      // try the previous block
    }
  }
  const brace = text.lastIndexOf("{\"summary\"");
  if (brace >= 0) {
    try {
      return JSON.parse(text.slice(brace, text.lastIndexOf("}") + 1));
    } catch {
      return null;
    }
  }
  return null;
}

export function parseLines(v: unknown): PackItem["lines"] | undefined {
  if (typeof v !== "string" && typeof v !== "number") return undefined;
  const m = /^\s*(\d+)\s*(?:[-–:]\s*(\d+))?\s*$/.exec(String(v));
  if (!m) return undefined;
  const from = Number(m[1]);
  const to = m[2] ? Number(m[2]) : from;
  return from >= 1 && to >= from ? { from, to } : undefined;
}

/** Reads the librarian's JSON. Items outside the index (made-up or agent files) are dropped. */
export function parseLibrarian(text: string, index: ProjectIndex): Selection | null {
  const j = lastJsonBlock(text) as { summary?: unknown; items?: unknown; not_included?: unknown } | null;
  if (!j || !Array.isArray(j.items)) return null;
  const known = new Set(index.files.map((f) => f.path));
  const seen = new Set<string>();
  const items: PackItem[] = [];
  for (const raw of j.items as { path?: unknown; lines?: unknown; reason?: unknown }[]) {
    if (typeof raw?.path !== "string") continue;
    const p = raw.path.replace(/^\.\//, "").replace(/\\/g, "/");
    if (!known.has(p)) continue;
    const lines = ASSET_RE.test(p) ? undefined : parseLines(raw.lines);
    const key = `${p}#${lines ? `${lines.from}-${lines.to}` : ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    items.push({ path: p, ...(lines ? { lines } : {}), reason: typeof raw.reason === "string" ? raw.reason.trim() : "", by: "librarian" });
  }
  const notIncluded = Array.isArray(j.not_included)
    ? (j.not_included as { path?: unknown; reason?: unknown }[])
        .filter((x) => typeof x?.path === "string")
        .map((x) => ({ path: String(x.path), reason: typeof x.reason === "string" ? x.reason : "" }))
    : [];
  return { items, summary: typeof j.summary === "string" ? j.summary.trim() : "", notIncluded, by: "librarian" };
}

const tokenize = (s: string) =>
  s
    .toLowerCase()
    .normalize("NFKD")
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length > 2);

/**
 * Selection without a model: README first, then documentation sections ranked by BM25 against
 * the question, then dependency manifests, within the budget.
 */
export async function keywordSelect(question: string, index: ProjectIndex, budgetKb: number): Promise<Selection> {
  const q = [...new Set(tokenize(question))];
  type Section = { path: string; from: number; to: number; title: string; tokens: string[] };
  const sections: Section[] = [];
  for (const d of index.docs) {
    if (index.readmes.includes(d.path)) continue;
    const text = await readFile(path.join(index.root, d.path), "utf8").catch(() => "");
    const lines = text.split("\n");
    const cuts = [1, ...d.headings.filter((h) => h.level <= 2).map((h) => h.line).filter((l) => l > 1)];
    cuts.forEach((from, i) => {
      const to = (cuts[i + 1] ?? lines.length + 1) - 1;
      if (to < from) return;
      const title = d.headings.find((h) => h.line === from)?.text ?? d.path;
      sections.push({ path: d.path, from, to, title, tokens: tokenize(`${d.path} ${lines.slice(from - 1, to).join("\n")}`) });
    });
  }
  const N = sections.length || 1;
  const avg = sections.reduce((a, s) => a + s.tokens.length, 0) / N || 1;
  const df = new Map(q.map((t) => [t, sections.filter((s) => s.tokens.includes(t)).length]));
  const score = (s: Section) =>
    q.reduce((sum, t) => {
      const f = s.tokens.filter((x) => x === t || x.startsWith(t.slice(0, Math.max(4, t.length - 2)))).length;
      if (!f) return sum;
      const idf = Math.log(1 + (N - (df.get(t) ?? 0) + 0.5) / ((df.get(t) ?? 0) + 0.5));
      return sum + (idf * f * 2.2) / (f + 1.2 * (0.25 + 0.75 * (s.tokens.length / avg)));
    }, 0);
  const ranked = sections.map((s) => ({ s, v: score(s) })).filter((x) => x.v > 0).sort((a, b) => b.v - a.v);

  const items: PackItem[] = index.readmes.slice(0, 2).map((r) => ({ path: r, reason: "README: project overview", by: "keyword" as const }));
  let budget = budgetKb * 1024 - index.readmes.slice(0, 2).reduce((a, r) => a + (index.files.find((f) => f.path === r)?.bytes ?? 0), 0);
  for (const { s } of ranked) {
    const bytes = s.tokens.join(" ").length;
    if (bytes > budget) continue;
    budget -= bytes;
    items.push({ path: s.path, lines: { from: s.from, to: s.to }, reason: `matches the question: section "${s.title}"`, by: "keyword" });
  }
  for (const m of index.manifests) items.push({ path: m.path, reason: "dependency manifest", by: "keyword" });
  return { items, summary: "", notIncluded: [], by: "keyword" };
}
