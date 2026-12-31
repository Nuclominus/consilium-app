import { readdir, readFile, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { runProcess } from "../process/runner.js";

/**
 * A deterministic index of a project folder: no model, a few seconds.
 * It is what the librarian reads to choose the context pack, and it ships in the pack itself.
 */

/** Folders never walked: build output, dependencies, VCS data. */
const SKIP_DIRS = new Set([".git", "node_modules", ".venv", "venv", "__pycache__", "dist", "build", "out", "target", ".next", ".turbo", ".cache", "coverage", ".gradle", ".idea", ".vscode", "Pods", "DerivedData"]);

/**
 * Instructions and memory of particular agent CLIs. They are not the project's documentation,
 * and giving them to one participant breaks parity, so they stay out unless asked for
 * (`agentNotes`), and then every participant gets them alike.
 */
const AGENT_DIRS = new Set([".claude", ".agents", ".agent", ".codex", ".gemini", ".cursor", ".windsurf"]);
const AGENT_FILES = new Set(["CLAUDE.md", "CLAUDE.local.md", "AGENTS.md", "AGENTS.override.md", "GEMINI.md"]);

const DOC_EXT = new Set([".md", ".mdx", ".rst", ".adoc", ".txt"]);
const DOC_DIRS = new Set(["docs", "doc", "documentation", "adr", "adrs", "rfc", "rfcs", "design", "wiki"]);
const MANIFESTS = ["package.json", "pyproject.toml", "requirements.txt", "go.mod", "Cargo.toml", "Gemfile", "pom.xml", "build.gradle", "build.gradle.kts", "composer.json", "Package.swift"];
const MAX_FILES = 20_000;

export interface Heading {
  level: number;
  text: string;
  line: number;
}

export interface DocEntry {
  path: string;
  bytes: number;
  lines: number;
  headings: Heading[];
}

export interface ProjectIndex {
  root: string;
  name: string;
  git: { commit: string; branch: string | null; dirty: boolean } | null;
  /** Every indexed file (relative, forward slashes), agent files excluded. */
  files: { path: string; bytes: number }[];
  docs: DocEntry[];
  readmes: string[];
  manifests: { path: string; summary: string }[];
  /** Agent instruction files found in the project (not in `files`). */
  agentNotes: string[];
  truncated: boolean;
  /** index.md text. */
  markdown: string;
}

const posix = (p: string) => p.split(path.sep).join("/");

const SECRET_DIRS = new Set([".ssh", ".aws", ".gnupg", ".docker", ".kube"]);
const SECRET_FILE = /^(\.env(\..+)?|\.envrc|\.npmrc|\.pypirc|\.netrc|\.git-credentials|\.?credentials(\.json)?|secrets?\.(json|ya?ml|toml)|id_(rsa|dsa|ecdsa|ed25519)(\.pub)?|.+\.(pem|key|p12|pfx|jks|keystore|kdbx|mobileprovision|p8))$/i;
const SAFE_EXAMPLE = /\.(example|sample|template|dist)$/i;

/**
 * Files that likely hold secrets (.env, keys, certificates, credential stores). They never get
 * into the index, so neither a librarian nor an outside agent can send them to the participants.
 */
export function isSecretPath(rel: string): boolean {
  const parts = rel.split("/");
  const name = parts.at(-1)!;
  if (parts.some((p) => SECRET_DIRS.has(p.toLowerCase()))) return true;
  return SECRET_FILE.test(name) && !SAFE_EXAMPLE.test(name);
}

export function isAgentPath(rel: string): boolean {
  const parts = rel.split("/");
  return parts.some((p) => AGENT_DIRS.has(p)) || AGENT_FILES.has(parts.at(-1)!);
}

function isDoc(rel: string): boolean {
  const ext = path.posix.extname(rel).toLowerCase();
  if (!DOC_EXT.has(ext)) return false;
  const parts = rel.split("/");
  if (parts.length === 1) return ext !== ".txt" || /^readme/i.test(parts[0]!);
  return parts.slice(0, -1).some((p) => DOC_DIRS.has(p.toLowerCase())) || /^readme/i.test(parts.at(-1)!);
}

/** Files git would track (tracked + untracked, minus .gitignore), or a plain walk outside git. */
async function listFiles(root: string): Promise<{ files: string[]; truncated: boolean }> {
  const git = await runProcess("git", ["-C", root, "ls-files", "-co", "--exclude-standard", "-z"], { timeoutMs: 30_000 });
  if (git.ok) {
    const all = git.stdout
      .split("\0")
      .filter(Boolean)
      .filter((f) => !f.split("/").some((p) => SKIP_DIRS.has(p)) && !isSecretPath(f));
    return { files: all.slice(0, MAX_FILES), truncated: all.length > MAX_FILES };
  }
  const out: string[] = [];
  const walk = async (dir: string): Promise<void> => {
    for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
      if (out.length >= MAX_FILES) return;
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name)) await walk(path.join(dir, e.name));
      } else if (e.isFile()) {
        const rel = posix(path.relative(root, path.join(dir, e.name)));
        if (!isSecretPath(rel)) out.push(rel);
      }
    }
  };
  await walk(root);
  return { files: out, truncated: out.length >= MAX_FILES };
}

export function headingsOf(text: string, ext: string): Heading[] {
  const out: Heading[] = [];
  const lines = text.split("\n");
  let fence = false;
  lines.forEach((l, i) => {
    if (/^\s*(```|~~~)/.test(l)) fence = !fence;
    if (fence) return;
    if (ext === ".rst" || ext === ".adoc") {
      const m = /^(=+)\s+(.+)/.exec(l);
      if (ext === ".adoc" && m) out.push({ level: m[1]!.length, text: m[2]!.trim(), line: i + 1 });
      if (ext === ".rst" && i > 0 && /^([=\-~^"])\1{2,}\s*$/.test(l) && lines[i - 1]!.trim()) out.push({ level: "=-~^\"".indexOf(l[0]!) + 1, text: lines[i - 1]!.trim(), line: i });
      return;
    }
    const m = /^(#{1,3})\s+(.+?)\s*#*\s*$/.exec(l);
    if (m) out.push({ level: m[1]!.length, text: m[2]!, line: i + 1 });
  });
  return out;
}

async function manifestSummary(root: string, rel: string): Promise<string> {
  const text = await readFile(path.join(root, rel), "utf8").catch(() => "");
  if (rel.endsWith("package.json")) {
    try {
      const j = JSON.parse(text) as { name?: string; version?: string; dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
      const deps = Object.entries(j.dependencies ?? {}).map(([k, v]) => `${k}@${v}`);
      const dev = Object.keys(j.devDependencies ?? {});
      return `${j.name ?? "?"}@${j.version ?? "?"}; dependencies: ${deps.join(", ") || "none"}; dev: ${dev.join(", ") || "none"}`;
    } catch {
      return "unreadable JSON";
    }
  }
  // Other formats: the first lines that look like dependency declarations, kept short.
  const lines = text.split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("#") && !l.startsWith("//"));
  return lines.slice(0, 40).join(" | ").slice(0, 1500);
}

async function gitInfo(root: string): Promise<ProjectIndex["git"]> {
  const head = await runProcess("git", ["-C", root, "rev-parse", "--short=12", "HEAD"], { timeoutMs: 10_000 });
  if (!head.ok) return null;
  const branch = await runProcess("git", ["-C", root, "rev-parse", "--abbrev-ref", "HEAD"], { timeoutMs: 10_000 });
  const status = await runProcess("git", ["-C", root, "status", "--porcelain"], { timeoutMs: 30_000 });
  const b = branch.stdout.trim();
  return { commit: head.stdout.trim(), branch: b && b !== "HEAD" ? b : null, dirty: status.ok && status.stdout.trim().length > 0 };
}

/** Folder tree to depth 3 with file counts and sizes per branch. */
function treeLines(files: { path: string; bytes: number }[]): string[] {
  const dirs = new Map<string, { n: number; bytes: number }>();
  for (const f of files) {
    const parts = f.path.split("/");
    for (let d = 1; d <= Math.min(3, parts.length - 1); d++) {
      const key = parts.slice(0, d).join("/");
      const cur = dirs.get(key) ?? { n: 0, bytes: 0 };
      cur.n++;
      cur.bytes += f.bytes;
      dirs.set(key, cur);
    }
  }
  const rootFiles = files.filter((f) => !f.path.includes("/")).map((f) => `- ${f.path} (${kb(f.bytes)})`);
  const dirLines = [...dirs.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([d, v]) => `${"  ".repeat(d.split("/").length - 1)}- ${d.split("/").at(-1)}/ (${v.n} files, ${kb(v.bytes)})`);
  return [...dirLines, ...rootFiles];
}

export function kb(bytes: number): string {
  return bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`;
}

/** The disk may spell a name in another case or Unicode form than git does. */
const sameName = (rel: string) => posix(rel).normalize("NFC").toLowerCase();

/** `closed` leaves files out by their real path, as if they were not in the project. */
export async function indexProject(rootArg: string, closed?: (abs: string) => boolean): Promise<ProjectIndex> {
  const root = path.resolve(rootArg);
  const info = await stat(root).catch(() => null);
  if (!info?.isDirectory()) throw new Error(`project folder not found: ${rootArg}`);
  const all = await listFiles(root);
  const { truncated } = all;
  const listed = closed ? all.files.filter((f) => !closed(path.join(root, f))) : all.files;
  const agentNotes = listed.filter(isAgentPath).filter((f) => AGENT_FILES.has(f.split("/").at(-1)!) || /\/rules\/[^/]+\.md$/.test(f));
  const files: { path: string; bytes: number }[] = [];
  const realRoot = await realpath(root);
  const linkable = new Set(listed.filter((f) => !isAgentPath(f)).map(sameName));
  for (const rel of listed.filter((f) => !isAgentPath(f))) {
    const abs = path.join(root, rel);
    const target = await realpath(abs).catch(() => null);
    if (!target) continue;
    // A link, also one in a parent folder, may stand only for a file that is listed itself.
    const real = sameName(path.relative(realRoot, target));
    if (real !== sameName(rel) && !linkable.has(real)) continue;
    const s = await stat(abs).catch(() => null);
    if (s?.isFile()) files.push({ path: rel, bytes: s.size });
  }
  const docs: DocEntry[] = [];
  for (const f of files.filter((x) => isDoc(x.path) && x.bytes <= 2 * 1024 * 1024)) {
    const text = await readFile(path.join(root, f.path), "utf8").catch(() => "");
    docs.push({ path: f.path, bytes: f.bytes, lines: text.split("\n").length, headings: headingsOf(text, path.posix.extname(f.path).toLowerCase()) });
  }
  const readmes = files.filter((f) => /^readme(\.|$)/i.test(f.path.split("/").at(-1)!) && f.path.split("/").length <= 2).map((f) => f.path);
  const manifests: ProjectIndex["manifests"] = [];
  for (const f of files.filter((x) => MANIFESTS.includes(x.path.split("/").at(-1)!) && x.path.split("/").length <= 2)) {
    manifests.push({ path: f.path, summary: await manifestSummary(root, f.path) });
  }
  const git = await gitInfo(root);
  const name = path.basename(root);

  const md = [
    `# Project index: ${name}`,
    "",
    git ? `Snapshot: git ${git.branch ?? "(detached)"} @ ${git.commit}${git.dirty ? " + uncommitted changes" : ""}` : "Snapshot: not a git repository",
    `Files: ${files.length}${truncated ? " (list truncated)" : ""}`,
    "",
    "## Tree (depth 3)",
    "",
    ...treeLines(files),
    "",
    "## README files",
    "",
    ...(readmes.length ? readmes.map((r) => `- ${r}`) : ["- none"]),
    "",
    "## Documentation (headings with line numbers)",
    "",
    ...(docs.length
      ? docs.flatMap((d) => [`### ${d.path} (${kb(d.bytes)}, ${d.lines} lines)`, ...d.headings.map((h) => `${"  ".repeat(h.level - 1)}- L${h.line} ${h.text}`), ""])
      : ["- none", ""]),
    "## Dependency manifests",
    "",
    ...(manifests.length ? manifests.map((m) => `- ${m.path}: ${m.summary}`) : ["- none"]),
    "",
  ].join("\n");

  return { root, name, git, files, docs, readmes, manifests, agentNotes, truncated, markdown: md };
}
