import { existsSync, realpathSync } from "node:fs";
import { cp, lstat, mkdir, readdir, realpath, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { isSecretPath } from "../project/indexer.js";

/** Who put the material into the session: the person, an earlier session's report, or a project pack. */
export type MaterialOrigin = "given" | "previous" | "project";

export interface Material {
  /** Path relative to the session workdir, e.g. materials/report.pdf. */
  path: string;
  source: string;
  kind: "file" | "url";
  bytes: number;
  /** Absent in sessions saved by earlier versions: see `originOf`. */
  origin?: MaterialOrigin;
}

const PREVIOUS_SOURCE = "Попередня сесія: ";
export const previousSource = (question: string): string => `${PREVIOUS_SOURCE}${question}`;

/** Folders of the same names may also be the person's own, so the path alone does not tell. */
export function originOf(m: { path: string; source: string; origin?: MaterialOrigin }): MaterialOrigin {
  if (m.origin) return m.origin;
  const [, top, ...rest] = m.path.split(/[\\/]/);
  if (!rest.length) return "given";
  if (top === "previous-sessions" && m.source.startsWith(PREVIOUS_SOURCE)) return "previous";
  // A given file has its full path as the source, an uploaded one its path inside the upload.
  if (top === "project" && !path.isAbsolute(m.source) && m.source !== [top, ...rest].join(path.sep)) return "project";
  return "given";
}

export interface MaterialsInput {
  files: string[];
  urls: string[];
  /** Files or folders uploaded through the web UI: copied like `files`, reported under `label`. */
  uploaded?: { path: string; label: string }[];
  /** An outside agent named `files`: likely secrets are refused, and stay out of the folders together with links. */
  noSecrets?: boolean;
  /** With `noSecrets`: tells the paths of Consilium's own sessions, closed as well. */
  isChat?: (abs: string) => boolean;
  /** Told what stayed out of the folders because of `noSecrets`. */
  onLeftOut?: (files: LeftOut[]) => void;
}

export interface LeftOut {
  path: string;
  reason: "secret" | "link" | "chats";
}

/** Files an outside agent named that Consilium does not pass on. */
export class RefusedFilesError extends Error {}

/** Inside the home folder's hidden folders, where programs keep sign-ins and keys: the person's own documents and code. */
const OPEN_IN_HOME = /^(\.claude\/plans|\.[^/]+\/worktrees|library\/(mobile documents|cloudstorage))(\/|$)/;
/** Settings folders that the person may have moved out of the home folder. */
const MOVED = ["CODEX_HOME", "CLAUDE_CONFIG_DIR", "CONSILIUM_CONFIG_DIR"];

const canonical = (p: string): string => {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
};
/** One spelling for a path: macOS also shows the same files under /System/Volumes/Data. */
const spelled = (p: string) => p.split(path.sep).join("/").normalize("NFC").toLowerCase().replace(/^\/system\/volumes\/data(?=\/|$)/, "").replace(/\/$/, "");

/** `abs` relative to `dir` ("" for the folder itself), however either is written; null outside it. */
function inside(dir: string, abs: string): string | null {
  const at = spelled(abs);
  for (const d of [dir, canonical(dir)].map(spelled)) {
    if (at === d) return "";
    if (at.startsWith(`${d}/`)) return at.slice(d.length + 1);
  }
  return null;
}

function isPrivateHere(abs: string): boolean {
  const rel = inside(os.homedir(), abs);
  if (rel && /^(\.|library(\/|$))/.test(rel) && !OPEN_IN_HOME.test(rel)) return true;
  return MOVED.some((name) => process.env[name] && inside(path.resolve(process.env[name]), abs) !== null);
}

/** Whether an outside agent may not pass this file on, by its absolute path. */
export function isSecretFile(abs: string): boolean {
  const parts = abs.split(path.sep);
  return isSecretPath(parts.join("/")) || parts.some((p) => p.toLowerCase() === ".git") || isPrivateHere(abs);
}
/** A folder is secret by itself or by a parent (.ssh), never by a name that only means something for a file. */
export const isSecretDir = (abs: string): boolean => isSecretFile(path.join(abs, "_"));

const SESSION_NAME = /^\d{4}-\d{2}-\d{2}-\d{4}(-|$)/;
const isSessionDir = (dir: string) => SESSION_NAME.test(path.basename(dir)) && ["transcript.json", "checkpoint.json"].some((f) => existsSync(path.join(dir, f)));
const JOURNALS = /^\.(schedules|decisions)\.json/i;

/**
 * Tells the paths where Consilium keeps sessions, through a link too: the folder in use, the app's
 * usual one, and any single session elsewhere, since earlier folders are not recorded.
 */
export function chatGuard(current: string): (abs: string) => boolean {
  const folders = [current, process.env.CONSILIUM_SESSIONS, path.join(os.homedir(), "Documents", "Consilium")].filter((d) => !!d).map((d) => path.resolve(d!));
  const known = new Map<string, boolean>();
  const inSession = (dir: string): boolean => {
    const cached = known.get(dir);
    if (cached !== undefined) return cached;
    const up = path.dirname(dir);
    const found = JOURNALS.test(path.basename(dir)) || isSessionDir(dir) || (up !== dir && inSession(up));
    known.set(dir, found);
    return found;
  };
  return (abs) => [abs, canonical(abs)].some((p) => folders.some((d) => inside(d, p) !== null) || JOURNALS.test(path.basename(p)) || isSessionDir(p) || inSession(path.dirname(p)));
}

/** The disk root, the home folder and what holds it are no project: their list of files alone tells too much. */
export const isProjectDir = (abs: string): boolean => {
  const real = canonical(abs);
  const holdsHome = inside(real, canonical(os.homedir())) !== null || ["/system", "/system/volumes"].includes(spelled(real));
  return real !== path.parse(real).root && !holdsHome && ![abs, real].some(isSecretDir);
};

async function refuseSecrets(files: string[], isChat?: (abs: string) => boolean): Promise<void> {
  const closed = isChat ? files.filter(isChat) : [];
  if (closed.length) throw new RefusedFilesError(`files not accepted: they belong to the sessions Consilium keeps. To pass the report of a consilium that an agent started, give its id in \`previous\`:\n${closed.map((f) => `- ${f}`).join("\n")}`);
  const refused: string[] = [];
  for (const file of files) {
    const real = await realpath(file).catch(() => null);
    if (!real) continue;
    const secret = (await stat(real)).isDirectory() ? isSecretDir : isSecretFile;
    if (secret(file) || secret(real)) refused.push(real === file ? file : `${file} (a link to ${real})`);
  }
  if (refused.length) throw new RefusedFilesError(`files not accepted: they look like secrets (.env, a key) or lie where programs keep sign-ins (hidden folders in the home folder, ~/Library, .git), and every participant would read them:\n${refused.map((f) => `- ${f}`).join("\n")}`);
}

/** `cp` refuses a folder that holds the session itself, even when its filter leaves the sessions out. */
async function copyAllowed(from: string, dest: string, allowed: (p: string) => Promise<boolean>): Promise<void> {
  await mkdir(dest, { recursive: true });
  for (const e of await readdir(from, { withFileTypes: true })) {
    const p = path.join(from, e.name);
    if (SKIP_DIRS.has(e.name) || !(await allowed(p))) continue;
    if (e.isDirectory()) await copyAllowed(p, path.join(dest, e.name), allowed);
    else if (e.isFile()) await cp(p, path.join(dest, e.name));
  }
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
  const given = input.files.map((src) => ({ src, abs: path.resolve(expandHome(src)), label: undefined as string | undefined }));
  if (input.noSecrets) await refuseSecrets(given.map((g) => g.abs), input.isChat);
  const leftOut: LeftOut[] = [];
  const root = path.join(workdir, "materials");
  await mkdir(root, { recursive: true });
  let total = 0;

  const sources = [
    ...given,
    ...uploaded.map((u) => ({ src: u.label, abs: path.resolve(u.path), label: u.label })),
  ];
  for (const { src, abs, label } of sources) {
    const info = await stat(abs).catch(() => null);
    if (!info) throw new Error(`material not found: ${src}`);
    const sourceOf = (file: string) => (label ? path.join(label, path.relative(abs, file)) : file);
    const dest = await uniquePath(root, path.basename(abs));
    const guarded = !!input.noSecrets && label === undefined;
    // A copied link would still lead out of the session folder, to whatever its target holds.
    const from = guarded ? await realpath(abs) : abs;
    const allowed = async (p: string): Promise<boolean> => {
      const at = await lstat(p);
      const reason = at.isSymbolicLink() ? "link" : input.isChat?.(p) ? "chats" : (at.isDirectory() ? isSecretDir : isSecretFile)(p) ? "secret" : null;
      if (reason) leftOut.push({ path: path.join(abs, path.relative(from, p)), reason });
      return !reason;
    };
    if (info.isDirectory()) {
      if (guarded) await copyAllowed(from, dest, allowed);
      else await cp(from, dest, { recursive: true, filter: (p) => !SKIP_DIRS.has(path.basename(p)) });
      for (const f of await walk(dest)) {
        const s = await stat(f);
        total += s.size;
        out.push({ path: path.relative(workdir, f), source: sourceOf(path.join(abs, path.relative(dest, f))), kind: "file", bytes: s.size, origin: "given" });
      }
    } else {
      await cp(from, dest);
      total += info.size;
      out.push({ path: path.relative(workdir, dest), source: label ?? abs, kind: "file", bytes: info.size, origin: "given" });
    }
    checkTotal(total);
  }
  if (leftOut.length) input.onLeftOut?.(leftOut);

  let n = 0;
  for (const url of input.urls) {
    n++;
    const res = await fetchImpl(url, { redirect: "follow", signal: AbortSignal.timeout(30_000) });
    if (!res.ok) throw new Error(`could not download ${url}: HTTP ${res.status}`);
    const type = res.headers.get("content-type") ?? "";
    const body = await readBody(res, MAX_TOTAL_BYTES - total);
    const name = `url-${n}-${slug(new URL(url).hostname + new URL(url).pathname)}`;
    const ext = documentExt(body);
    if (!ext && !isText(body, type)) throw new Error(`unsupported link: ${url} (${type.split(";")[0]!.trim() || "unknown type"}): only pages, text, PDFs and images can be read`);
    const text = ext ? "" : new TextDecoder().decode(body);
    const content = ext ? body : Buffer.from(type.includes("html") ? htmlToText(text) : text);
    total += content.length;
    checkTotal(total);
    const dest = await uniquePath(root, `${name}${ext ?? ".md"}`);
    await writeFile(dest, ext ? content : `Джерело: ${url}\n\n${content.toString()}\n`);
    out.push({ path: path.relative(workdir, dest), source: url, kind: "url", bytes: content.length, origin: "given" });
  }
  return out;
}

/** Stops reading as soon as the page is too large, so it never fills the memory. */
async function readBody(res: Response, room: number): Promise<Buffer> {
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  for await (const chunk of (res.body ?? []) as AsyncIterable<Uint8Array>) {
    bytes += chunk.length;
    if (bytes > room) checkTotal(MAX_TOTAL_BYTES + 1);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function checkTotal(bytes: number): void {
  if (bytes > MAX_TOTAL_BYTES) throw new Error(`materials exceed ${MAX_TOTAL_BYTES / 1024 / 1024} MB`);
}

/** Typed paths come as they are: no shell has expanded them. */
export function expandHome(p: string): string {
  return /^~(?=$|[\\/])/.test(p) ? path.join(os.homedir(), p.slice(1)) : p;
}

/** Extension of a PDF or an image the participants can open, by its first bytes: servers often send them under a wrong type. */
function documentExt(b: Buffer): string | null {
  const at = (from: number, to: number) => b.toString("latin1", from, to);
  if (at(0, 1024).includes("%PDF-")) return ".pdf";
  if (at(0, 8) === "\x89PNG\r\n\x1a\n") return ".png";
  if (at(0, 3) === "\xff\xd8\xff") return ".jpg";
  if (/^GIF8[79]a/.test(at(0, 6))) return ".gif";
  if (at(0, 4) === "RIFF" && at(8, 12) === "WEBP") return ".webp";
  return null;
}

function isText(b: Buffer, type: string): boolean {
  return !/^\s*(audio|video|font)\//i.test(type) && !b.subarray(0, 8192).includes(0);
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
