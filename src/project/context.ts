import { randomUUID } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import type { AgentFactory } from "../agents/factory.js";
import type { ProviderId } from "../agents/providers.js";
import { indexProject, isAgentPath, type ProjectIndex } from "./indexer.js";
import { selectContext } from "./librarian.js";
import { ASSET_LIMITS, DEFAULT_BUDGET_KB, isAsset } from "./pack.js";
import type { PackItem, Selection } from "./selection.js";

/** What the person sets on the "Project" card or with `ask --project`. */
export interface ProjectRequest {
  path: string;
  selection?: "librarian" | "keyword";
  budgetKb?: number;
  agentNotes?: boolean;
  /** Images and PDFs may go in, outside the text budget. */
  assets?: boolean;
  /** Files to leave out of the index, by real path. */
  closed?: (abs: string) => boolean;
}

/** A selection waiting for the person's review; the pack is built only when the consilium starts. */
export interface ContextDraft {
  id: string;
  question: string;
  index: ProjectIndex;
  selection: Selection;
  budgetKb: number;
  agentNotes: boolean;
  assets: boolean;
  fallbackReason?: string;
  createdAt: number;
}

export interface DraftPreview {
  id: string;
  project: { name: string; root: string; commit: string | null; branch: string | null; dirty: boolean; files: number; truncated: boolean };
  selection: "librarian" | "keyword" | "agent";
  fallbackReason?: string;
  summary: string;
  items: (PackItem & { bytes: number; asset?: boolean })[];
  notIncluded: { path: string; reason: string }[];
  agentNotes: { enabled: boolean; files: { path: string; bytes: number }[] };
  budgetKb: number;
  assets: { enabled: boolean; maxFiles: number; fileMb: number; totalMb: number };
}

export type ContextStage = { stage: "indexing" } | { stage: "selecting"; files: number; mode: "librarian" | "keyword" };

export async function prepareContext(
  req: ProjectRequest,
  question: string,
  librarian: { provider: ProviderId; model?: string; createAgent: AgentFactory },
  onStage?: (s: ContextStage) => void,
): Promise<ContextDraft> {
  const st = await stat(req.path).catch(() => null);
  if (!st?.isDirectory()) throw new Error(`project folder not found: ${req.path}`);
  onStage?.({ stage: "indexing" });
  const index = await indexProject(req.path, req.closed);
  const budgetKb = req.budgetKb ?? DEFAULT_BUDGET_KB;
  const mode = req.selection ?? "librarian";
  onStage?.({ stage: "selecting", files: index.files.length, mode });
  const { selection, fallbackReason } = await selectContext({ question, index, budgetKb, mode, ...(req.assets ? { assets: { maxFiles: ASSET_LIMITS.files } } : {}), ...librarian });
  return { id: randomUUID(), question, index, selection, budgetKb, agentNotes: req.agentNotes ?? false, assets: req.assets ?? false, fallbackReason, createdAt: Date.now() };
}

export interface ProjectPeek {
  name: string;
  root: string;
  git: { commit: string; branch: string | null; dirty: boolean } | null;
  files: number;
  readmes: number;
  docs: number;
  manifests: string[];
  agentNotes: string[];
}

/** Facts for the "Project" card: what will be indexed, before any model is asked. */
export async function peekProject(dir: string): Promise<ProjectPeek> {
  const st = await stat(dir).catch(() => null);
  if (!st?.isDirectory()) throw new Error(`project folder not found: ${dir}`);
  const i = await indexProject(dir);
  return { name: i.name, root: i.root, git: i.git, files: i.files.length, readmes: i.readmes.length, docs: i.docs.length - i.readmes.length, manifests: i.manifests.map((m) => m.path), agentNotes: i.agentNotes };
}

/** Size of an item as it will be copied (line ranges counted, provenance header left out). */
export async function itemBytes(root: string, item: PackItem): Promise<number> {
  if (isAsset(item.path)) return (await stat(path.join(root, item.path)).catch(() => null))?.size ?? 0;
  const raw = await readFile(path.join(root, item.path), "utf8").catch(() => "");
  if (!item.lines) return Buffer.byteLength(raw);
  return Buffer.byteLength(raw.split("\n").slice(item.lines.from - 1, item.lines.to).join("\n"));
}

export async function previewDraft(d: ContextDraft): Promise<DraftPreview> {
  const { index } = d;
  return {
    id: d.id,
    project: { name: index.name, root: index.root, commit: index.git?.commit ?? null, branch: index.git?.branch ?? null, dirty: index.git?.dirty ?? false, files: index.files.length, truncated: index.truncated },
    selection: d.selection.by,
    fallbackReason: d.fallbackReason,
    summary: d.selection.summary,
    items: await Promise.all(d.selection.items.map(async (i) => ({ ...i, bytes: await itemBytes(index.root, i), ...(isAsset(i.path) ? { asset: true } : {}) }))),
    notIncluded: d.selection.notIncluded,
    agentNotes: { enabled: d.agentNotes, files: await Promise.all(index.agentNotes.map(async (p) => ({ path: p, bytes: await itemBytes(index.root, { path: p, reason: "", by: "person" }) }))) },
    budgetKb: d.budgetKb,
    assets: { enabled: d.assets, maxFiles: ASSET_LIMITS.files, fileMb: ASSET_LIMITS.fileMb, totalMb: ASSET_LIMITS.totalMb },
  };
}

/**
 * Applies the person's review: the items they kept or added, in their order.
 * Paths must be in the index; agent files can only come in through `agentNotes`.
 */
export function reviewedSelection(d: ContextDraft, items: { path: string; lines?: { from: number; to: number }; reason?: string }[]): Selection {
  const known = new Set(d.index.files.map((f) => f.path));
  const before = new Map(d.selection.items.map((i) => [`${i.path}#${i.lines?.from ?? ""}-${i.lines?.to ?? ""}`, i]));
  const out: PackItem[] = [];
  for (const it of items) {
    if (!known.has(it.path) || isAgentPath(it.path)) throw new Error(`not in the project index: ${it.path}`);
    if (it.lines && isAsset(it.path)) throw new Error(`line ranges do not apply to images and PDFs: ${it.path}`);
    if (it.lines && (it.lines.from < 1 || it.lines.to < it.lines.from)) throw new Error(`bad line range for ${it.path}`);
    const prev = before.get(`${it.path}#${it.lines?.from ?? ""}-${it.lines?.to ?? ""}`);
    out.push(prev ?? { path: it.path, ...(it.lines ? { lines: it.lines } : {}), reason: it.reason?.trim() || "added by the person", by: "person" });
  }
  return { ...d.selection, items: out };
}
