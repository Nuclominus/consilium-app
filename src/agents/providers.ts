import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runProcess, type RunResult } from "../process/runner.js";
import type { AcpLaunch } from "./acp-agent.js";
import { prepareCodexHome } from "./codex-home.js";
import { npxBin } from "./npx-bin.js";

export type ProviderId = "claude" | "gemini" | "gpt";

export interface HeadlessResult {
  ok: boolean;
  text: string;
  error?: string;
  run: RunResult;
}

export interface ProviderSpec {
  id: ProviderId;
  label: string;
  /**
   * Underlying CLI that holds the subscription login. `min`: the oldest version Consilium is known
   * to work well with, and why (shown to the user when theirs is older).
   */
  cli: { command: string; versionArgs: string[]; min?: { version: string; why: string } };
  /** Resolves how to start the ACP agent; `model` is for agents configured per process. */
  resolveAcp(model?: string): Promise<AcpLaunch>;
  /** `_meta` sent with `session/new`, used to lock the agent down. */
  acpSessionMeta?: Record<string, unknown>;
  /** Minimal non-interactive call through the provider's own CLI. */
  headless(prompt: string, opts: { cwd: string; timeoutMs: number; model?: string }): Promise<HeadlessResult>;
  /**
   * The agent reads files through shell commands inside its own read-only, offline sandbox
   * (Codex). Such commands are expected; writes and network from the shell are still blocked.
   */
  sandboxedShell?: boolean;
  /** Session mode the ACP agent must report after `session/new`, else we refuse to run. */
  acpRequiredMode?: string;
  /** What to tell the user when the agent reports that it is not signed in. */
  loginHint?: string;
  /**
   * The ACP launch itself takes the model (Claude `_meta`). Other agents switch through their
   * ACP model selector after `session/new`, using the ids that selector lists.
   */
  acpModelAtLaunch?: boolean;
  /** `_meta` for `session/new` with an optional model; overrides `acpSessionMeta`. */
  acpSessionMetaFor?(model?: string, opts?: { subagents?: boolean }): Record<string, unknown>;
  /**
   * Over ACP the agent can run a Deep Research turn in a separate session with read-only
   * research subagents (`acpSessionMetaFor(model, { subagents: true })`).
   */
  researchSubagents?: boolean;
  /** The ACP agent reads a PDF sent as an embedded resource blob as a document. */
  acpPdfBlocks?: boolean;
}

/** Strip API keys so the CLIs use the subscription login, never pay-per-token billing. */
const NO_API_KEYS = {
  ANTHROPIC_API_KEY: undefined,
  ANTHROPIC_AUTH_TOKEN: undefined,
  GEMINI_API_KEY: undefined,
  GOOGLE_API_KEY: undefined,
  OPENAI_API_KEY: undefined,
  CODEX_API_KEY: undefined,
};

export function subscriptionEnv(extra: Record<string, string> = {}): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = { ...process.env };
  for (const k of Object.keys(NO_API_KEYS)) delete env[k];
  return { ...env, ...extra };
}

/**
 * Claude Code loads auto memory (~/.claude/projects/<repo>/memory/) and the user's claude.ai
 * connectors even with settingSources: []. Both would give the Claude seat knowledge and tools
 * the other participants lack, so they are switched off for every Claude run.
 */
export const CLAUDE_ISOLATION_ENV = {
  CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
  ENABLE_CLAUDEAI_MCP_SERVERS: "false",
};

async function findOnPath(bin: string): Promise<string | null> {
  const r = await runProcess("which", [bin], { timeoutMs: 5000 });
  return r.ok ? r.stdout.trim().split("\n")[0] || null : null;
}

async function onPath(bin: string): Promise<boolean> {
  return (await findOnPath(bin)) !== null;
}

/** The adapter bundles its own Claude Code, which lags behind the installed one and misses new models. */
async function claudeExecutable(): Promise<string | undefined> {
  if (process.env.CLAUDE_CODE_EXECUTABLE) return process.env.CLAUDE_CODE_EXECUTABLE;
  const bin = await findOnPath(claude.cli.command);
  if (!bin) return undefined;
  const r = await runProcess(bin, claude.cli.versionArgs, { timeoutMs: 20_000 });
  const version = r.ok ? /\d+\.\d+\.\d+/.exec(r.stdout)?.[0] : undefined;
  return version && !outdated(claude, version) ? bin : undefined;
}

function parseJson(stdout: string): Record<string, unknown> | null {
  const trimmed = stdout.trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed) as Record<string, unknown>;
  } catch {
    // Some CLIs print log lines before the JSON object: take the last {...} line.
    const last = trimmed.split("\n").reverse().find((l) => l.trim().startsWith("{"));
    if (!last) return null;
    try {
      return JSON.parse(last) as Record<string, unknown>;
    } catch {
      return null;
    }
  }
}

/**
 * claude-agent-acp merges `_meta.claudeCode.options` into the Claude Agent SDK options.
 * - settingSources: [] — ignore the user's ~/.claude settings, hooks and permission
 *   allowlists, so every tool call that needs approval reaches our permission policy.
 *   The subscription login lives in the keychain, not in settings, so it still works.
 * - disallowedTools — remove tools that write, execute or spawn subagents outright.
 * - autoMemoryEnabled: false, strictMcpConfig — no auto memory and no claude.ai connectors
 *   (CLAUDE_ISOLATION_ENV repeats both in the adapter's environment).
 */
export const CLAUDE_SESSION_META = {
  claudeCode: {
    options: {
      settingSources: [],
      // Claude Code reads any file without asking. An "ask" rule sends every read and search
      // through ACP permission requests, where our policy keeps them inside the session folder.
      settings: { autoMemoryEnabled: false, permissions: { ask: ["Read", "Grep", "Glob"] } },
      strictMcpConfig: true,
      disallowedTools: ["Bash", "BashOutput", "KillShell", "Edit", "MultiEdit", "Write", "NotebookEdit", "Task", "Agent"],
    },
  },
};

/**
 * The research subagent of a Claude seat's Deep Research session: it searches and reads, and
 * nothing else. The session's own deny list and permission policy still apply to it.
 */
export const CLAUDE_RESEARCHER_AGENT = {
  description: "Investigates one sub-question of the consilium's question on the web and in the materials, and reports cited findings. Use one per sub-question, several in parallel.",
  prompt: [
    "You research one sub-question of a larger question; other researchers cover the adjacent ones, so stay inside your scope. The participant who briefed you writes the dossier from your notes and does no research of its own, so your notes must be complete, self-contained and sourced.",
    "Loop: reflect on what you still need; search with short queries (under 5 words), never repeating a query; open the full pages of promising results instead of trusting snippets; repeat until your key questions are answered, nothing new turns up, or you near 15 tool calls. Run searches and reads in parallel where you can.",
    "Judge each source: confirmed fact or speculation, original or aggregator (prefer primary sources), warning signs such as nameless sources or vague qualifiers, and freshness (for recent topics trust what you find over what you remember). When sources conflict, report both. When nothing reliable exists, say so.",
    "Read files only inside the working directory. Do not create, edit or delete files and do not run commands.",
    "Answer with one section per key question: Takeaway (1-2 sentences), Cited findings (each with an inline [Source](URL) or materials/... path), Inferences, Gaps. A claim without a source goes to Gaps. Never invent a figure, quote, date or source. Mark a source you did not open as (unverified).",
  ].join("\n\n"),
  tools: ["WebSearch", "WebFetch", "Read", "Grep", "Glob"],
};

export const claude: ProviderSpec = {
  id: "claude",
  label: "Claude",
  cli: {
    command: "claude",
    versionArgs: ["--version"],
    // 2.1.352 fixed `claude -p` returning only the last part of an answer (the headless transport).
    min: { version: "2.1.352", why: "older versions can cut headless answers short" },
  },
  acpSessionMeta: CLAUDE_SESSION_META,
  acpModelAtLaunch: true,
  researchSubagents: true,
  acpPdfBlocks: true,
  acpSessionMetaFor(model, opts) {
    if (!model && !opts?.subagents) return CLAUDE_SESSION_META;
    const base = CLAUDE_SESSION_META.claudeCode.options;
    const research = opts?.subagents
      ? { disallowedTools: base.disallowedTools.filter((t) => t !== "Task" && t !== "Agent"), agents: { researcher: CLAUDE_RESEARCHER_AGENT } }
      : {};
    return { claudeCode: { options: { ...base, ...research, ...(model ? { model } : {}) } } };
  },
  async resolveAcp() {
    const env = { ...NO_API_KEYS, ...CLAUDE_ISOLATION_ENV, CLAUDE_CODE_EXECUTABLE: await claudeExecutable() };
    if (await onPath("claude-agent-acp")) return { command: "claude-agent-acp", args: [], env };
    return { command: await npxBin("@agentclientprotocol/claude-agent-acp", "claude-agent-acp", subscriptionEnv()), args: [], env };
  },
  async headless(prompt, { cwd, timeoutMs, model }) {
    // --setting-sources "" matches settingSources: [] of the ACP session: without it `claude -p`
    // loads the user's ~/.claude settings and CLAUDE.md, which change the moderator's report
    // layout and give the Claude seat instructions the other participants lack.
    const run = await runProcess("claude", ["-p", prompt, "--output-format", "json", "--setting-sources", "", "--disallowedTools", "Bash,Edit,Write,NotebookEdit", "--strict-mcp-config", ...(model ? ["--model", model] : [])], { cwd, timeoutMs, env: subscriptionEnv(CLAUDE_ISOLATION_ENV) });
    const json = parseJson(run.stdout);
    const text = typeof json?.result === "string" ? json.result : "";
    const isError = json?.is_error === true;
    return { ok: run.ok && !!json && !isError, text, error: isError ? String(json?.subtype ?? "error") : errorOf(run, json), run };
  },
};

export const gemini: ProviderSpec = {
  id: "gemini",
  label: "Gemini (Antigravity)",
  cli: {
    command: "agy",
    versionArgs: ["--version"],
    // 1.5.22 added `agy usage`, which Consilium reads for the Gemini limits.
    min: { version: "1.5.22", why: "older versions cannot report the Gemini limits" },
  },
  async resolveAcp() {
    return { command: "agy", args: ["acp"], env: NO_API_KEYS };
  },
  async headless(prompt, { cwd, timeoutMs, model }) {
    const run = await runProcess("agy", ["-p", prompt, "--output-format", "json", ...(model ? ["--model", model] : [])], { cwd, timeoutMs, env: subscriptionEnv() });
    const json = parseJson(run.stdout);
    const text = typeof json?.response === "string" ? json.response : "";
    const ok = run.ok && json?.status === "SUCCESS";
    if (run.ok && !run.stdout.trim()) {
      return { ok: false, text: "", error: "empty stdout (known agy -p bug, see docs/en/PLAN.md)", run };
    }
    return { ok, text, error: ok ? undefined : errorOf(run, json), run };
  },
};

/** Codex permission profile for consilium runs: read only the session folder, no network. */
export const CODEX_PROFILE = "consilium";
export const CODEX_ACP_MODE = `permission-profile:${CODEX_PROFILE}`;

/**
 * Without this, GPT reads the "deny everything but the workspace" policy as "no file access"
 * and refuses to open the materials without trying.
 */
export const CODEX_INSTRUCTIONS =
  "You may read any file inside the current working directory (the consilium session folder, including materials/) " +
  "with read-only shell commands such as cat, sed -n, head, ls and rg. The sandbox allows these reads. " +
  "Do not try to write files, change anything, or read outside the current working directory.";

/**
 * Codex settings for every GPT run. They are passed as session overrides, so the user's
 * ~/.codex/config.toml and the ChatGPT login stay untouched.
 * - web_search "live": real web search (the default "cached" serves a pre-built index).
 * - permission profile: shell commands may read only the session folder (workspace root)
 *   and runtime paths; the rest of the disk, including ~/.codex, is denied;
 *   no writes, no network. The Codex process itself (login, model calls) is not affected.
 * - skills, plugins, apps, hooks, memories off: the user's own Codex extensions stay out of
 *   the consilium.
 * - project_doc_max_bytes 0: no AGENTS.md from the session folder up to its git root, so a
 *   session folder inside some repository does not hand GPT that project's instructions.
 */
export function codexConfig(model?: string): Record<string, unknown> {
  return {
    web_search: "live",
    default_permissions: CODEX_PROFILE,
    permissions: {
      [CODEX_PROFILE]: {
        extends: ":read-only",
        filesystem: {
          ":root": "deny",
          ":minimal": "read",
          ":workspace_roots": { ".": "read" },
        },
      },
    },
    skills: { include_instructions: false, bundled: { enabled: false } },
    plugins: { _default: { enabled: false } },
    features: { apps: false, hooks: false, memories: false },
    project_doc_max_bytes: 0,
    developer_instructions: CODEX_INSTRUCTIONS,
    ...(model ? { model } : {}),
  };
}

/** Wrapper that starts the user's `codex` with extra `-c` overrides (see the file). */
// Inside the packaged macOS app the wrapper is unpacked next to app.asar: codex-acp executes it as a file.
export const CODEX_WRAPPER = path
  .resolve(path.dirname(fileURLToPath(import.meta.url)), "../../bin/codex-with-overrides.mjs")
  .replace(/app\.asar([\\/])/, "app.asar.unpacked$1");

/** `-c key=value` arguments for the whole Consilium Codex config. */
export function codexOverrideArgs(model?: string): string[] {
  return Object.entries(codexConfig(model)).flatMap(([k, v]) => ["-c", `${k}=${tomlInline(v)}`]);
}

/**
 * Environment for codex-acp.
 * - CODEX_PATH → our wrapper: the app-server starts with the whole config as `-c` overrides.
 *   Only then does Codex list the `consilium` permission profile as a session mode; a
 *   profile in CODEX_CONFIG alone is ignored and the adapter falls back to its "agent" mode.
 * - CODEX_CONFIG repeats everything except the profile tables for each new session.
 * - NO_BROWSER: never pop a ChatGPT login page from a background run; log in with `codex login`.
 */
export function codexAcpEnv(model?: string): Record<string, string | undefined> {
  const sessionConfig = codexConfig(model);
  delete sessionConfig.permissions;
  delete sessionConfig.default_permissions;
  return {
    ...NO_API_KEYS,
    CODEX_PATH: CODEX_WRAPPER,
    CONSILIUM_CODEX_OVERRIDES: JSON.stringify(codexOverrideArgs(model)),
    INITIAL_AGENT_MODE: CODEX_ACP_MODE,
    NO_BROWSER: "1",
    CODEX_CONFIG: JSON.stringify(sessionConfig),
  };
}

/** A JSON value as a TOML inline value, for `codex -c key=value`. */
export function tomlInline(v: unknown): string {
  if (typeof v === "string") return JSON.stringify(v);
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  if (Array.isArray(v)) return `[${v.map(tomlInline).join(", ")}]`;
  if (v && typeof v === "object") {
    const parts = Object.entries(v).map(([k, val]) => `${/^[A-Za-z0-9_-]+$/.test(k) ? k : JSON.stringify(k)} = ${tomlInline(val)}`);
    return `{ ${parts.join(", ")} }`;
  }
  throw new Error(`cannot express ${String(v)} in TOML`);
}

/** `codex exec` with the same locked-down config as the ACP route (exec is read-only by default). */
export function codexExecArgs(prompt: string, out: string, model?: string): string[] {
  return ["exec", "--skip-git-repo-check", "--ephemeral", ...codexOverrideArgs(), "-o", out, ...(model ? ["-m", model] : []), prompt];
}

export const gpt: ProviderSpec = {
  id: "gpt",
  label: "GPT (Codex)",
  cli: { command: "codex", versionArgs: ["--version"] },
  sandboxedShell: true,
  acpRequiredMode: CODEX_ACP_MODE,
  loginHint: "sign in with your ChatGPT plan: run `codex login` once",
  async resolveAcp(model) {
    const { dir } = await prepareCodexHome();
    const env = { ...codexAcpEnv(model), CODEX_HOME: dir };
    if (await onPath("codex-acp")) return { command: "codex-acp", args: [], env };
    return { command: await npxBin("@agentclientprotocol/codex-acp", "codex-acp", subscriptionEnv()), args: [], env };
  },
  async headless(prompt, { cwd, timeoutMs, model }) {
    const dir = await mkdtemp(path.join(os.tmpdir(), "consilium-codex-"));
    const out = path.join(dir, "last.txt");
    try {
      const { dir: codexHome } = await prepareCodexHome();
      const run = await runProcess("codex", codexExecArgs(prompt, out, model), { cwd, timeoutMs, env: subscriptionEnv({ CODEX_HOME: codexHome }) });
      const text = await readFile(out, "utf8").catch(() => "");
      return { ok: run.ok && text.length > 0, text, error: run.ok ? undefined : errorOf(run, null), run };
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
};

export const PROVIDERS: Record<ProviderId, ProviderSpec> = { claude, gemini, gpt };

function errorOf(run: RunResult, json: Record<string, unknown> | null): string | undefined {
  if (run.notFound) return "command not found";
  if (run.timedOut) return "timed out";
  const fromJson = json?.error;
  if (fromJson) return typeof fromJson === "string" ? fromJson : JSON.stringify(fromJson);
  if (!run.ok) return (run.stderr || run.stdout).trim().split("\n").slice(-3).join(" | ") || `exit ${run.exitCode}`;
  return undefined;
}

/** Compares dotted versions numerically ("2.1.352" vs "2.1.40"); missing parts count as 0. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split(".").map((x) => Number.parseInt(x, 10) || 0);
  const pb = b.split(".").map((x) => Number.parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return Math.sign(d);
  }
  return 0;
}

/** The minimum this CLI version falls short of, or null when it is new enough or cannot be told. */
export function outdated(spec: ProviderSpec, version: string | undefined): { version: string; why: string } | null {
  const min = spec.cli.min;
  if (!min || !version || !/^\d+(\.\d+)*$/.test(version)) return null;
  return compareVersions(version, min.version) < 0 ? min : null;
}
