import { readdir, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { prepareCodexHome } from "./codex-home.js";
import type { ProviderId } from "./providers.js";

/**
 * Instruction files a participant CLI loads on its own, outside what Consilium gives it.
 * Any of them hands one seat knowledge the others lack, so Consilium reports them.
 *
 * Claude is not listed: settingSources: [] skips every CLAUDE.md and rule, and auto memory is
 * off (see CLAUDE_ISOLATION_ENV). Codex project AGENTS.md is off too (project_doc_max_bytes 0).
 */

/** Files and folders that Antigravity `agy` reads from the workspace and each parent up to the git root. */
const AGY_PROJECT_ENTRIES = [
  "AGENTS.md",
  "GEMINI.md",
  ".agents/AGENTS.md",
  ".agents/GEMINI.md",
  ".agents/rules",
  ".agents/skills",
  ".agent/rules",
  ".agent/skills",
];

/** Global files that each CLI loads into every session, whatever the folder. */
function globalEntries(provider: ProviderId, env: NodeJS.ProcessEnv, home: string): string[] {
  if (provider === "gemini") {
    const g = path.join(home, ".gemini");
    return [
      path.join(g, "AGENTS.md"),
      path.join(g, "GEMINI.md"),
      path.join(g, "config", "AGENTS.md"),
      path.join(g, "config", "GEMINI.md"),
      path.join(g, "config", "rules"),
      path.join(g, "config", "skills"),
      path.join(g, "antigravity-cli", "skills"),
      path.join(g, "skills"),
    ];
  }
  return [];
}

/** Global AGENTS files in the CODEX_HOME that consilium runs actually use. */
async function codexEntries(env: NodeJS.ProcessEnv, home: string): Promise<string[]> {
  const { dir } = await prepareCodexHome(env, home);
  return [path.join(dir, "AGENTS.override.md"), path.join(dir, "AGENTS.md")];
}

/** A file that is not empty, or a folder with at least one visible entry. */
async function hasContent(p: string): Promise<boolean> {
  try {
    const s = await stat(p);
    if (s.isFile()) return s.size > 0;
    if (s.isDirectory()) return (await readdir(p)).some((n) => !n.startsWith("."));
    return false;
  } catch {
    return false;
  }
}

/** Global instruction files the provider's CLI would add to every Consilium session. */
export async function globalInstructionFiles(
  provider: ProviderId,
  env: NodeJS.ProcessEnv = process.env,
  home: string = os.homedir(),
): Promise<string[]> {
  const found: string[] = [];
  const entries = provider === "gpt" ? await codexEntries(env, home) : globalEntries(provider, env, home);
  for (const p of entries) if (await hasContent(p)) found.push(p);
  return found;
}

/** The nearest folder at or above `dir` that holds `.git`, or null. */
export async function gitRootOf(dir: string): Promise<string | null> {
  let cur = path.resolve(dir);
  for (;;) {
    try {
      await stat(path.join(cur, ".git"));
      return cur;
    } catch {
      const parent = path.dirname(cur);
      if (parent === cur) return null;
      cur = parent;
    }
  }
}

export interface InheritedContext {
  /** Repository that contains the folder, or null when it is outside any repository. */
  gitRoot: string | null;
  /** Project instruction files `agy` would load for a session in this folder. */
  files: string[];
}

/**
 * What a session folder inherits from the project around it. Without a repository `agy` checks
 * only the workspace itself; inside one it walks up to the repository root.
 */
export async function inheritedContext(dir: string): Promise<InheritedContext> {
  const start = path.resolve(dir);
  const gitRoot = await gitRootOf(start);
  const dirs: string[] = [start];
  if (gitRoot) {
    let cur = start;
    while (cur !== gitRoot) {
      cur = path.dirname(cur);
      dirs.push(cur);
    }
  }
  const files: string[] = [];
  for (const d of dirs) for (const e of AGY_PROJECT_ENTRIES) if (await hasContent(path.join(d, e))) files.push(path.join(d, e));
  return { gitRoot, files };
}

/** One-line warning for a sessions folder that hands participants a project's instructions, or null. */
export async function sessionsFolderWarning(dir: string): Promise<string | null> {
  const { gitRoot, files } = await inheritedContext(dir);
  if (files.length === 0) return null;
  return (
    `the sessions folder is inside ${gitRoot ?? "a folder"} with instructions that Gemini (agy) loads on its own: ` +
    `${files.join(", ")}. Other participants do not get them. Move the sessions folder outside this repository.`
  );
}
