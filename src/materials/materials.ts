import { cp, mkdir, readdir, stat, writeFile } from "node:fs/promises";
import path from "node:path";

export interface Material {
  /** Path relative to the session workdir, e.g. materials/report.pdf. */
  path: string;
  source: string;
  kind: "file" | "url";
  bytes: number;
}

export interface MaterialsInput {
  files: string[];
  urls: string[];
  /** Files or folders uploaded through the web UI: copied like `files`, reported under `label`. */
  uploaded?: { path: string; label: string }[];
}

const SKIP_DIRS = new Set([".git", "node_modules", ".venv", "__pycache__", "dist", "build", ".DS_Store"]);
const MAX_TOTAL_BYTES = 50 * 1024 * 1024;

/**
 * Copies the provided files/folders and downloaded URLs into `<workdir>/materials`.
 * Agents only see this copy: their working directory is the session folder.
 */
export async function prepareMaterials(
  workdir: string,
  input: MaterialsInput,
  fetchImpl: typeof fetch = fetch,
): Promise<Material[]> {
  const out: Material[] = [];
  const uploaded = input.uploaded ?? [];
  if (input.files.length === 0 && input.urls.length === 0 && uploaded.length === 0) return out;
  const root = path.join(workdir, "materials");
  await mkdir(root, { recursive: true });
  let total = 0;

  const sources = [
    ...input.files.map((src) => ({ src, abs: path.resolve(src), label: undefined as string | undefined })),
    ...uploaded.map((u) => ({ src: u.label, abs: path.resolve(u.path), label: u.label })),
  ];
  for (const { src, abs, label } of sources) {
    const info = await stat(abs).catch(() => null);
    if (!info) throw new Error(`material not found: ${src}`);
    const sourceOf = (file: string) => (label ? path.join(label, path.relative(abs, file)) : file);
    const dest = await uniquePath(root, path.basename(abs));
    if (info.isDirectory()) {
      await cp(abs, dest, { recursive: true, filter: (p) => !SKIP_DIRS.has(path.basename(p)) });
      for (const f of await walk(dest)) {
        const s = await stat(f);
        total += s.size;
        out.push({ path: path.relative(workdir, f), source: sourceOf(path.join(abs, path.relative(dest, f))), kind: "file", bytes: s.size });
      }
    } else {
      await cp(abs, dest);
      total += info.size;
      out.push({ path: path.relative(workdir, dest), source: label ?? abs, kind: "file", bytes: info.size });
    }
    if (total > MAX_TOTAL_BYTES) throw new Error(`materials exceed ${MAX_TOTAL_BYTES / 1024 / 1024} MB`);
  }

  let n = 0;
  for (const url of input.urls) {
    n++;
    const res = await fetchImpl(url, { redirect: "follow", signal: AbortSignal.timeout(30_000) });
    if (!res.ok) throw new Error(`could not download ${url}: HTTP ${res.status}`);
    const type = res.headers.get("content-type") ?? "";
    const body = await res.text();
    const text = type.includes("html") ? htmlToText(body) : body;
    const dest = await uniquePath(root, `url-${n}-${slug(new URL(url).hostname + new URL(url).pathname)}.md`);
    await writeFile(dest, `Джерело: ${url}\n\n${text}\n`);
    const bytes = Buffer.byteLength(text);
    total += bytes;
    out.push({ path: path.relative(workdir, dest), source: url, kind: "url", bytes });
  }
  return out;
}

export function htmlToText(html: string): string {
  return html
    .replace(/<(script|style|noscript|svg)[\s\S]*?<\/\1>/gi, "")
    .replace(/<\/(p|div|h[1-6]|li|tr|br|section|article)>/gi, "\n")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, " ")
    .replace(/\n\s*\n\s*\n+/g, "\n\n")
    .trim();
}

export function slug(s: string, max = 40): string {
  const out = s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, max)
    .replace(/-+$/, "");
  return out || "x";
}

async function uniquePath(dir: string, name: string): Promise<string> {
  const ext = path.extname(name);
  const base = name.slice(0, name.length - ext.length);
  let candidate = path.join(dir, name);
  for (let i = 2; await stat(candidate).then(() => true, () => false); i++) candidate = path.join(dir, `${base}-${i}${ext}`);
  return candidate;
}

async function walk(dir: string): Promise<string[]> {
  const files: string[] = [];
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) files.push(...(await walk(p)));
    else if (e.isFile()) files.push(p);
  }
  return files;
}
