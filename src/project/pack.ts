import { createHash } from "node:crypto";
import { copyFile, mkdir, readFile, realpath, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Material } from "../materials/materials.js";
import { isAgentPath, isSecretPath, kb, type ProjectIndex } from "./indexer.js";
import type { PackItem, Selection } from "./selection.js";

export const DEFAULT_BUDGET_KB = 160;

const CHOSEN_BY: Record<"librarian" | "keyword" | "agent", string> = {
  librarian: "the moderator acting as librarian, reviewed by the person",
  keyword: "keyword search over the documentation, reviewed by the person",
  agent: "the AI agent that works on this project and started this consilium; not reviewed by the person, so the choice may lean towards its own view",
};
/** Folder inside the session where the pack lives; every participant reads the same copy. */
export const PACK_DIR = "materials/project";

/** Files agents can look at but that are not text: copied as they are, outside the text budget. */
export const ASSET_EXT = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif", ".pdf", ".svg"]);
/** Caps for assets, so a pack stays readable: count, size of each, size of all. */
export const ASSET_LIMITS = { files: 20, fileMb: 20, totalMb: 100 };

export function isAsset(rel: string): boolean {
  return ASSET_EXT.has(path.posix.extname(rel).toLowerCase());
}

export interface PackEntry extends PackItem {
  /** Path of the copy relative to the session folder. */
  file: string;
  bytes: number;
  /** An image or PDF copied as is; not counted against the text budget. */
  asset?: boolean;
}

export interface ProjectPack {
  project: { name: string; root: string; commit: string | null; branch: string | null; dirty: boolean };
  summary: string;
  selection: "librarian" | "keyword" | "agent";
  entries: PackEntry[];
  /** Items left out because the budget ran out. */
  overBudget: PackItem[];
  notIncluded: { path: string; reason: string }[];
  agentNotes: string[];
  budgetKb: number;
  /** Text bytes (what the budget limits). */
  bytes: number;
  /** Bytes of assets, outside the budget. */
  assetBytes?: number;
  /** Folder of this pack inside the session, e.g. materials/project or materials/project/<space>. */
  dir?: string;
  /** SHA-256 over the copied files and PACK.md, in order: the same for every participant. */
  sha256: string;
  createdAt: string;
}

export interface PackOptions {
  budgetKb?: number;
  /** Add the project's agent instruction files (CLAUDE.md, AGENTS.md, …) as a separate, labelled section. */
  agentNotes?: boolean;
  /** Copy images and PDFs outside the text budget (within ASSET_LIMITS); without it they are left out. */
  assets?: boolean;
  /** Pack folder relative to the session folder; PACK_DIR by default. */
  dir?: string;
}

/** The disk may spell a name in another case or Unicode form than git does. */
const sameName = (rel: string) => rel.split(path.sep).join("/").normalize("NFC").toLowerCase();

/** The file an item really names, or null when a link leads out of the project or to a file the index leaves out. */
async function sourceFile(index: ProjectIndex, file: string): Promise<string | null> {
  try {
    const root = await realpath(index.root);
    const abs = await realpath(path.resolve(root, file));
    const rel = path.relative(root, abs);
    if (!rel || rel.startsWith("..") || path.isAbsolute(rel) || isSecretPath(rel) || (isAgentPath(rel) && !isAgentPath(file))) return null;
    if (sameName(rel) !== sameName(file) && ![...index.files.map((f) => f.path), ...index.agentNotes].some((f) => sameName(f) === sameName(rel))) return null;
    return abs;
  } catch {
    return null;
  }
}

/** Reads an item's text: whole file or a line range, with a short provenance header. */
async function itemText(index: ProjectIndex, item: PackItem): Promise<string | null> {
  const abs = await sourceFile(index, item.path);
  const raw = abs && (await readFile(abs, "utf8").catch(() => null));
  if (raw === null || raw.includes("\u0000")) return null;
  const snap = index.git ? `${index.git.commit}${index.git.dirty ? " + uncommitted changes" : ""}` : "no git";
  if (!item.lines) return `<!-- source: ${item.path} · snapshot ${snap} -->\n${raw}`;
  const lines = raw.split("\n");
  const to = Math.min(item.lines.to, lines.length);
  if (item.lines.from > to) return null;
  return `<!-- source: ${item.path}, lines ${item.lines.from}-${to} · snapshot ${snap} -->\n${lines.slice(item.lines.from - 1, to).join("\n")}\n`;
}

function copyName(item: PackItem): string {
  const safe = item.path.replace(/[^\p{L}\p{N}._/-]+/gu, "_");
  return item.lines ? `${safe}#L${item.lines.from}-${item.lines.to}.md` : safe;
}

/**
 * Writes `<workdir>/materials/project/`: PACK.md, index.md and the chosen files under files/.
 * Items are taken in order until the budget is spent; agent files are never taken as items.
 */
export async function buildPack(workdir: string, index: ProjectIndex, selection: Selection, opts: PackOptions = {}): Promise<{ pack: ProjectPack; materials: Material[] }> {
  const budgetKb = opts.budgetKb ?? DEFAULT_BUDGET_KB;
  const packDir = opts.dir ?? PACK_DIR;
  const root = path.join(workdir, packDir);
  await mkdir(path.join(root, "files"), { recursive: true });
  const hash = createHash("sha256");
  const entries: PackEntry[] = [];
  const overBudget: PackItem[] = [];
  const skipped: { path: string; reason: string }[] = [];
  let used = 0;
  let assetBytes = 0;
  let assetCount = 0;

  const add = async (item: PackItem, text: string) => {
    const file = path.posix.join(packDir, "files", copyName(item));
    await mkdir(path.dirname(path.join(workdir, file)), { recursive: true });
    await writeFile(path.join(workdir, file), text);
    hash.update(file).update("\0").update(text).update("\0");
    const bytes = Buffer.byteLength(text);
    used += bytes;
    entries.push({ ...item, file, bytes });
  };

  for (const item of selection.items) {
    if (isAgentPath(item.path)) continue;
    if (isAsset(item.path)) {
      if (!opts.assets) {
        skipped.push({ path: item.path, reason: "images and PDFs are off for this space" });
        continue;
      }
      const src = await sourceFile(index, item.path);
      const st = src && (await stat(src).catch(() => null));
      if (!src || !st || !st.isFile()) continue;
      if (assetCount >= ASSET_LIMITS.files || st.size > ASSET_LIMITS.fileMb * 1024 * 1024 || assetBytes + st.size > ASSET_LIMITS.totalMb * 1024 * 1024) {
        skipped.push({ path: item.path, reason: `over the asset limit (${ASSET_LIMITS.files} files, ${ASSET_LIMITS.fileMb} MB each, ${ASSET_LIMITS.totalMb} MB in all)` });
        continue;
      }
      const file = path.posix.join(packDir, "files", item.path.replace(/[^\p{L}\p{N}._/-]+/gu, "_"));
      await mkdir(path.dirname(path.join(workdir, file)), { recursive: true });
      await copyFile(src, path.join(workdir, file));
      hash.update(file).update("\0").update(await readFile(path.join(workdir, file))).update("\0");
      assetBytes += st.size;
      assetCount++;
      entries.push({ path: item.path, reason: item.reason, by: item.by, file, bytes: st.size, asset: true });
      continue;
    }
    const text = await itemText(index, item);
    if (text === null) continue;
    if (used + Buffer.byteLength(text) > budgetKb * 1024) {
      overBudget.push(item);
      continue;
    }
    await add(item, text);
  }

  const notes: string[] = [];
  if (opts.agentNotes) {
    for (const p of index.agentNotes) {
      const text = await itemText(index, { path: p, reason: "", by: "person" });
      if (text === null) continue;
      notes.push(p);
      await add({ path: p, reason: "agent notes (generated, may be out of date)", by: "person" }, text);
    }
  }

  await writeFile(path.join(root, "index.md"), index.markdown);
  hash.update("index.md").update("\0").update(index.markdown);

  const snap = index.git ? `git ${index.git.branch ?? "(detached)"} @ ${index.git.commit}${index.git.dirty ? " + uncommitted changes" : ""}` : "not a git repository";
  const row = (e: PackEntry) => `| ${e.path}${e.lines ? ` (lines ${e.lines.from}-${e.lines.to})` : ""} | ${e.file.slice(packDir.length + 1)} | ${kb(e.bytes)} | ${e.reason.replace(/\|/g, "/")} |`;
  const main = entries.filter((e) => !notes.includes(e.path) && !e.asset);
  const assetEntries = entries.filter((e) => e.asset);
  const noteEntries = entries.filter((e) => notes.includes(e.path));
  const packMd = [
    `# Project context: ${index.name}`,
    "",
    "Everything you know about this project is in this folder. Start here, then read the files listed below. The rest of the project is not available to you, and the other participants have exactly the same pack.",
    "",
    `- Snapshot: ${snap}`,
    `- Chosen by: ${CHOSEN_BY[selection.by]}`,
    `- Size: ${kb(used)} of ${budgetKb} KB of text${assetBytes ? `, plus ${assetCount} images or PDFs (${kb(assetBytes)}) outside that budget` : ""}`,
    "",
    ...(selection.summary ? ["## About the project", "", selection.summary, ""] : []),
    "## Included",
    "",
    "| Source | Copy (in files/) | Size | Why |",
    "|---|---|---|---|",
    ...main.map(row),
    "",
    ...(assetEntries.length
      ? ["## Images and documents (open them with your file tools; outside the text budget)", "", "| Source | Copy (in files/) | Size | Why |", "|---|---|---|---|", ...assetEntries.map(row), ""]
      : []),
    ...(noteEntries.length ? ["## Agent notes (generated by coding agents, may be out of date)", "", "| Source | Copy (in files/) | Size | Why |", "|---|---|---|---|", ...noteEntries.map(row), ""] : []),
    ...(selection.notIncluded.length || overBudget.length || skipped.length
      ? ["## Not included", "", ...selection.notIncluded.map((n) => `- ${n.path}: ${n.reason}`), ...overBudget.map((o) => `- ${o.path}: over the size budget`), ...skipped.map((n) => `- ${n.path}: ${n.reason}`), ""]
      : []),
    "`index.md` lists the whole project (tree, documentation headings, dependencies), so you can say what is missing.",
    "",
  ].join("\n");
  await writeFile(path.join(root, "PACK.md"), packMd);
  hash.update("PACK.md").update("\0").update(packMd);

  const pack: ProjectPack = {
    project: { name: index.name, root: index.root, commit: index.git?.commit ?? null, branch: index.git?.branch ?? null, dirty: index.git?.dirty ?? false },
    summary: selection.summary,
    selection: selection.by,
    entries,
    overBudget,
    notIncluded: [...selection.notIncluded, ...skipped],
    agentNotes: notes,
    budgetKb,
    bytes: used,
    ...(assetBytes ? { assetBytes } : {}),
    ...(packDir !== PACK_DIR ? { dir: packDir } : {}),
    sha256: hash.digest("hex"),
    createdAt: new Date().toISOString(),
  };
  await writeFile(path.join(root, "pack.json"), JSON.stringify(pack, null, 2));

  const materials: Material[] = [
    { path: path.posix.join(packDir, "PACK.md"), source: `${index.name}: context pack`, kind: "file", bytes: Buffer.byteLength(packMd), origin: "project" },
    { path: path.posix.join(packDir, "index.md"), source: `${index.name}: project index`, kind: "file", bytes: Buffer.byteLength(index.markdown), origin: "project" },
    ...entries.map((e) => ({ path: e.file, source: `${index.name}/${e.path}${e.lines ? `#L${e.lines.from}-${e.lines.to}` : ""}`, kind: "file" as const, bytes: e.bytes, origin: "project" as const })),
  ];
  return { pack, materials };
}
