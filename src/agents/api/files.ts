import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { isInsideAny } from "../permission-policy.js";

/**
 * Read-only file tools for API agents. The vendors' CLIs bring their own Read/Grep tools;
 * over the API Consilium supplies these three, limited to the session folder (or the project
 * folder for the librarian). Nothing here writes, runs commands or leaves those roots.
 */
export interface FileToolSpec {
  name: "list_files" | "read_file" | "search_files";
  description: string;
  parameters: {
    type: "object";
    properties: Record<string, { type: "string" | "integer"; description: string }>;
    required: string[];
    additionalProperties: false;
  };
}

export const FILE_TOOLS: FileToolSpec[] = [
  {
    name: "list_files",
    description: "List files and folders inside the working folder (the consilium session folder, including materials/). Paths are relative to it.",
    parameters: {
      type: "object",
      properties: { path: { type: "string", description: "Folder to list, relative to the working folder. Use \".\" for the root." } },
      required: ["path"],
      additionalProperties: false,
    },
  },
  {
    name: "read_file",
    description: "Read a text file inside the working folder. Long files are returned in parts: pass offset (first line, from 1) and limit (number of lines) to read on.",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "File path, relative to the working folder." },
        offset: { type: "integer", description: "First line to return, counted from 1. Default 1." },
        limit: { type: "integer", description: `Lines to return. Default and maximum ${2000}.` },
      },
      required: ["path"],
      additionalProperties: false,
    },
  },
  {
    name: "search_files",
    description: "Search text files inside the working folder for a regular expression (case-insensitive). Returns matching lines with file and line number.",
    parameters: {
      type: "object",
      properties: {
        pattern: { type: "string", description: "Regular expression to look for." },
        path: { type: "string", description: "Folder or file to search, relative to the working folder. Default \".\"." },
      },
      required: ["pattern"],
      additionalProperties: false,
    },
  },
];

const MAX_LINES = 2000;
const MAX_CHARS = 120_000;
const MAX_LIST = 500;
const MAX_MATCHES = 200;
const MAX_SEARCH_BYTES = 2_000_000;
const SKIP_DIRS = new Set([".git", "node_modules", ".DS_Store"]);

export interface ToolOutcome {
  output: string;
  isError: boolean;
  /** Short human title for the live stream, e.g. "Read materials/brief.md". */
  title: string;
  kind: "read" | "search";
}

/** Runs one file tool call. Errors come back as text for the model, never as exceptions. */
export async function runFileTool(name: string, input: unknown, workdir: string, roots: string[] = [workdir]): Promise<ToolOutcome> {
  const args = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const rel = typeof args.path === "string" && args.path.trim() ? args.path.trim() : ".";
  const target = path.resolve(workdir, rel);
  const shown = path.relative(workdir, target) || ".";
  const fail = (title: string, output: string, kind: ToolOutcome["kind"] = "read"): ToolOutcome => ({ output, isError: true, title, kind });
  try {
    if (name === "list_files") {
      const title = `List ${shown}`;
      if (!isInsideAny(target, roots)) return fail(title, "Access denied: only the working folder can be read.");
      return { output: await list(target, workdir), isError: false, title, kind: "read" };
    }
    if (name === "read_file") {
      const title = `Read ${shown}`;
      if (!isInsideAny(target, roots)) return fail(title, "Access denied: only the working folder can be read.");
      const offset = Math.max(1, Number.isInteger(args.offset) ? (args.offset as number) : 1);
      const limit = Math.min(MAX_LINES, Math.max(1, Number.isInteger(args.limit) ? (args.limit as number) : MAX_LINES));
      return { output: await read(target, offset, limit), isError: false, title, kind: "read" };
    }
    if (name === "search_files") {
      const pattern = typeof args.pattern === "string" ? args.pattern : "";
      const title = `Search "${pattern.slice(0, 60)}" in ${shown}`;
      if (!isInsideAny(target, roots)) return fail(title, "Access denied: only the working folder can be searched.", "search");
      let re: RegExp;
      try {
        re = new RegExp(pattern, "i");
      } catch (e) {
        return fail(title, `Invalid regular expression: ${(e as Error).message}`, "search");
      }
      return { output: await search(target, workdir, re, roots), isError: false, title, kind: "search" };
    }
    return fail(name, `Unknown tool "${name}".`);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    const msg = code === "ENOENT" ? `Not found: ${shown}` : code === "EISDIR" ? `${shown} is a folder; use list_files.` : (e as Error).message;
    return fail(`${name} ${shown}`, msg, name === "search_files" ? "search" : "read");
  }
}

async function list(dir: string, workdir: string): Promise<string> {
  const out: string[] = [];
  const walk = async (d: string, depth: number) => {
    const entries = (await readdir(d, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name));
    for (const e of entries) {
      if (out.length >= MAX_LIST || SKIP_DIRS.has(e.name)) continue;
      const full = path.join(d, e.name);
      const rel = path.relative(workdir, full);
      if (e.isDirectory()) {
        out.push(`${rel}/`);
        if (depth < 3) await walk(full, depth + 1);
      } else {
        const size = await stat(full).then((s) => s.size, () => 0);
        out.push(`${rel} (${formatSize(size)})`);
      }
    }
  };
  await walk(dir, 0);
  if (out.length === 0) return "(empty)";
  return out.join("\n") + (out.length >= MAX_LIST ? `\n… listing stopped at ${MAX_LIST} entries; list a subfolder.` : "");
}

async function read(file: string, offset: number, limit: number): Promise<string> {
  const buf = await readFile(file);
  if (looksBinary(buf)) return `${path.basename(file)} is a binary file (${formatSize(buf.length)}) and cannot be read as text.`;
  const lines = buf.toString("utf8").split("\n");
  const slice = lines.slice(offset - 1, offset - 1 + limit);
  let text = slice.map((l, i) => `${offset + i}\t${l}`).join("\n");
  if (text.length > MAX_CHARS) text = text.slice(0, MAX_CHARS) + "\n… cut; read on with a smaller limit.";
  const last = offset - 1 + slice.length;
  return last < lines.length ? `${text}\n… lines ${offset}-${last} of ${lines.length}; pass offset ${last + 1} to read on.` : text || "(empty file)";
}

async function search(target: string, workdir: string, re: RegExp, roots: string[]): Promise<string> {
  const matches: string[] = [];
  let scanned = 0;
  const visit = async (p: string) => {
    if (matches.length >= MAX_MATCHES || scanned > MAX_SEARCH_BYTES * 20) return;
    if (!isInsideAny(p, roots)) return;
    const s = await stat(p);
    if (s.isDirectory()) {
      for (const e of (await readdir(p)).sort()) if (!SKIP_DIRS.has(e)) await visit(path.join(p, e));
      return;
    }
    if (s.size > MAX_SEARCH_BYTES) return;
    const buf = await readFile(p);
    scanned += buf.length;
    if (looksBinary(buf)) return;
    const lines = buf.toString("utf8").split("\n");
    for (let i = 0; i < lines.length && matches.length < MAX_MATCHES; i++) {
      const line = lines[i] ?? "";
      if (re.test(line)) matches.push(`${path.relative(workdir, p)}:${i + 1}: ${line.slice(0, 300)}`);
    }
  };
  await visit(target);
  if (matches.length === 0) return "No matches.";
  return matches.join("\n") + (matches.length >= MAX_MATCHES ? `\n… stopped at ${MAX_MATCHES} matches; narrow the pattern or path.` : "");
}

function looksBinary(buf: Buffer): boolean {
  const n = Math.min(buf.length, 8000);
  for (let i = 0; i < n; i++) if (buf[i] === 0) return true;
  return false;
}

function formatSize(n: number): string {
  return n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`;
}
