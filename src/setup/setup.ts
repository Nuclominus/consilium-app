import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { AcpAgent, type ModelChoice } from "../agents/acp-agent.js";
import { outdated, PROVIDERS, type ProviderId } from "../agents/providers.js";
import { API_DEFAULT_MODELS } from "../agents/api-agent.js";
import { listApiModels } from "../agents/api/models.js";
import { classifyApiError } from "../agents/api/driver.js";
import { connections, KEY_ENV, KEY_PAGES, type ConnectionMode, type ConnectionStore } from "../agents/connections.js";
import { USER_DIR } from "../config/load.js";
import { environmentReady } from "../process/environment.js";
import { runProcess } from "../process/runner.js";
import { readJsonFile, updateJsonFile } from "../storage/json-file.js";

/**
 * Commands the onboarding shows (and the desktop app may open in Terminal). Consilium never runs
 * them itself: installing and signing in stay in the vendors' own tools.
 */
export const SETUP_COMMANDS: Record<ProviderId, { product: string; plan: string; install: string; installNote: string; login: string; loginNote: string }> = {
  claude: {
    product: "Claude Code",
    plan: "Pro, Max or Ultra",
    install: "curl -fsSL https://claude.ai/install.sh | bash",
    installNote: "The official Anthropic installer. Alternative: brew install --cask claude-code.",
    login: "claude auth login",
    loginNote: "Opens the browser to sign in to your claude.ai account.",
  },
  gemini: {
    product: "Antigravity CLI (agy)",
    plan: "Google AI Pro or Ultra",
    install: "curl -fsSL https://antigravity.google/cli/install.sh | bash",
    installNote: "Installs agy into ~/.local/bin. Alternative: brew install --cask antigravity-cli.",
    login: "agy",
    loginNote: "Choose sign-in with Google in the browser, then close agy (/quit).",
  },
  gpt: {
    product: "Codex CLI",
    plan: "ChatGPT Plus or Pro",
    install: "npm install -g @openai/codex",
    installNote: "Needs Node.js 22 or newer.",
    login: "codex login",
    loginNote: "Opens the browser to sign in to ChatGPT.",
  },
};

export const ALL_PROVIDERS = Object.keys(SETUP_COMMANDS) as ProviderId[];

export interface AgentStatus {
  provider: ProviderId;
  label: string;
  product: string;
  plan: string;
  installed: boolean;
  version?: string;
  /** The installed CLI is older than Consilium needs: the version to update to, and why. */
  outdated?: { version: string; why: string };
  /** null: not checked yet, or the check could not tell. */
  signedIn: boolean | null;
  ready: boolean;
  detail?: string;
  install: string;
  installNote: string;
  login: string;
  loginNote: string;
  /** Subscription through the CLI, or the provider's API with a key. */
  mode: ConnectionMode;
  /** API key: saved in Consilium, from an environment variable, or none. */
  keySource: "saved" | "keychain" | "env" | null;
  keyTail?: string;
  /** The saved key is encrypted with the system keychain. */
  keyEncrypted: boolean;
  /** Keys can be saved encrypted here (desktop app); otherwise as plain text in a private file. */
  canEncrypt: boolean;
  keyEnv: string[];
  keyPage: string;
  /** Model an API seat uses when the panel names none. */
  apiDefaultModel: string;
}

const firstLine = (s: string) => s.split("\n").map((l) => l.trim()).find(Boolean) ?? "";
const version = (s: string) => /\d+\.\d+(\.\d+)?/.exec(s)?.[0] ?? firstLine(s).slice(0, 40);

/** Installed + version for every provider; with `login`, also whether the subscription is signed in. */
export async function checkAgents(opts: { login: boolean; only?: ProviderId[]; store?: ConnectionStore }): Promise<AgentStatus[]> {
  const ids = opts.only?.length ? opts.only : ALL_PROVIDERS;
  return Promise.all(ids.map((id) => checkAgent(id, opts.login, opts.store ?? connections)));
}

async function checkAgent(id: ProviderId, login: boolean, store: ConnectionStore): Promise<AgentStatus> {
  const spec = PROVIDERS[id];
  const cmd = SETUP_COMMANDS[id];
  const conn = await store.status(id);
  const base = {
    provider: id,
    label: spec.label,
    product: cmd.product,
    plan: cmd.plan,
    install: cmd.install,
    installNote: cmd.installNote,
    login: cmd.login,
    loginNote: cmd.loginNote,
    mode: conn.mode,
    keySource: conn.keySource,
    ...(conn.keyTail ? { keyTail: conn.keyTail } : {}),
    keyEncrypted: conn.encrypted,
    canEncrypt: store.encrypted,
    keyEnv: KEY_ENV[id],
    keyPage: KEY_PAGES[id],
    apiDefaultModel: API_DEFAULT_MODELS[id],
  };
  const v = await runProcess(spec.cli.command, spec.cli.versionArgs, { timeoutMs: 20_000 });
  const found = v.ok ? version(v.stdout || v.stderr) : undefined;
  const old = outdated(spec, found);
  const installed = v.ok ? { installed: true, version: found, ...(old ? { outdated: old } : {}) } : { installed: false };
  if (conn.mode === "api") {
    // Over the API the CLI is not needed: ready means a key that the provider accepts.
    if (!conn.keySource) return { ...base, ...installed, signedIn: false, ready: false, detail: "no API key" };
    if (!login) return { ...base, ...installed, signedIn: null, ready: true };
    const check = await verifyKey(id, store);
    // Only a key the provider refused counts as "not ready"; a network error leaves it unknown.
    const signedIn = check.ok ? true : check.rejected ? false : null;
    return { ...base, ...installed, signedIn, ready: signedIn !== false, ...(check.error ? { detail: check.error } : {}) };
  }
  if (!v.ok) return { ...base, installed: false, signedIn: null, ready: false, detail: v.notFound ? "not found" : firstLine(v.stderr || v.stdout) };
  const status = { ...base, ...installed, signedIn: null as boolean | null, ready: false };
  if (!login) return status;
  const signed = await checkLogin(id);
  return { ...status, signedIn: signed.signedIn, ready: signed.signedIn === true, detail: signed.detail };
}

/** Asks the CLI where it can (cheap, no model call); otherwise opens an ACP session without a prompt. */
async function checkLogin(id: ProviderId): Promise<{ signedIn: boolean | null; detail?: string }> {
  if (id === "claude") {
    const r = await runProcess("claude", ["auth", "status"], { timeoutMs: 20_000 });
    const out = `${r.stdout}\n${r.stderr}`;
    if (/"loggedIn"\s*:\s*true/.test(out)) return { signedIn: true };
    if (/"loggedIn"\s*:\s*false|not logged in|not signed in/i.test(out)) return { signedIn: false };
    if (r.exitCode === 0 && !/error|unknown/i.test(out)) return { signedIn: true };
  }
  if (id === "gpt") {
    const r = await runProcess("codex", ["login", "status"], { timeoutMs: 20_000 });
    const out = `${r.stdout}\n${r.stderr}`;
    if (/logged in/i.test(out) && !/not logged in/i.test(out)) return { signedIn: true, detail: firstLine(out) };
    if (/not logged in/i.test(out)) return { signedIn: false };
  }
  return probeAcp(id);
}

async function probeAcp(id: ProviderId): Promise<{ signedIn: boolean | null; detail?: string }> {
  const spec = PROVIDERS[id];
  const workdir = await mkdtemp(path.join(os.tmpdir(), `consilium-setup-${id}-`));
  const agent = new AcpAgent({ name: spec.label, workdir, launch: await spec.resolveAcp(), sessionMeta: spec.acpSessionMeta, requiredModeId: spec.acpRequiredMode });
  try {
    await agent.start(90_000);
    return { signedIn: true };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return /auth|login|sign.?in|credential|unauthori[sz]ed/i.test(msg) ? { signedIn: false } : { signedIn: null, detail: msg.slice(0, 200) };
  } finally {
    await agent.close();
    await rm(workdir, { recursive: true, force: true });
  }
}

export interface ProviderModels {
  provider: ProviderId;
  /** Model ids the agent offers through ACP, with the one it starts with. */
  models: ModelChoice[];
  current: string | null;
  /** Why the list is empty: the agent has no ACP model selector, or it could not start. */
  error?: string;
}

const MODELS_TTL_MS = 60 * 60 * 1000;
const modelsCache = new Map<ProviderId, { at: number; mode: ConnectionMode; value: Promise<ProviderModels> }>();

/**
 * The models a provider offers, read from a fresh ACP session without a prompt (no model call).
 * Cached for an hour per provider; a failed lookup is not cached.
 */
export async function listModels(id: ProviderId, store: ConnectionStore = connections): Promise<ProviderModels> {
  const mode = await store.mode(id);
  const hit = modelsCache.get(id);
  if (hit && hit.mode === mode && Date.now() - hit.at < MODELS_TTL_MS) return hit.value;
  const value = mode === "api" ? readApiModels(id, store) : readModels(id);
  modelsCache.set(id, { at: Date.now(), mode, value });
  void value.then((r) => r.error && modelsCache.delete(id));
  return value;
}

/** Forget cached model lists, e.g. after the connection or key changed. */
export function clearModelsCache(id?: ProviderId): void {
  if (id) modelsCache.delete(id);
  else modelsCache.clear();
}

async function readApiModels(id: ProviderId, store: ConnectionStore): Promise<ProviderModels> {
  const current = API_DEFAULT_MODELS[id];
  try {
    const found = await store.key(id);
    if (!found) return { provider: id, models: [], current, error: "no API key" };
    const models = await listApiModels(id, found.key);
    if (!models.some((m) => m.id === current)) models.unshift({ id: current, name: current });
    return { provider: id, models, current };
  } catch (err) {
    return { provider: id, models: [], current, error: classifyApiError(err).message.slice(0, 300) };
  }
}

/** Checks a key against the provider's models endpoint: no tokens are spent. */
export async function verifyKey(id: ProviderId, store: ConnectionStore = connections, key?: string): Promise<{ ok: boolean; rejected?: boolean; error?: string }> {
  try {
    const k = key ?? (await store.key(id))?.key;
    if (!k) return { ok: false, rejected: true, error: "no API key" };
    await listApiModels(id, k);
    return { ok: true };
  } catch (err) {
    const e = classifyApiError(err);
    return e.kind === "auth" ? { ok: false, rejected: true, error: "key rejected" } : { ok: false, error: `could not check the key: ${e.message.slice(0, 200)}` };
  }
}

/**
 * Drops models a provider lists that do not fit a consilium seat: agy's "Orchestrator" entries
 * (gemini-pro-orchestrator*) delegate to sub-agents and share one short name. The current model stays.
 */
export function visibleModels(id: ProviderId, models: ModelChoice[], current: string | null): ModelChoice[] {
  if (id !== "gemini") return models;
  return models.filter((m) => m.id === current || !/orchestrator/i.test(m.id));
}

async function readModels(id: ProviderId): Promise<ProviderModels> {
  await environmentReady();
  const spec = PROVIDERS[id];
  const workdir = await mkdtemp(path.join(os.tmpdir(), `consilium-models-${id}-`));
  const agent = new AcpAgent({ name: spec.label, workdir, launch: await spec.resolveAcp(), sessionMeta: spec.acpSessionMeta, requiredModeId: spec.acpRequiredMode });
  try {
    await agent.start(90_000);
    const choices = agent.models;
    if (!choices) return { provider: id, models: [], current: null, error: "the agent offers no model selector over ACP" };
    return { provider: id, models: visibleModels(id, choices.models, choices.current), current: choices.current };
  } catch (err) {
    return { provider: id, models: [], current: null, error: (err instanceof Error ? err.message : String(err)).slice(0, 300) };
  } finally {
    await agent.close();
    await rm(workdir, { recursive: true, force: true });
  }
}

export async function nodeVersion(): Promise<string | null> {
  const r = await runProcess("node", ["--version"], { timeoutMs: 10_000 });
  return r.ok ? r.stdout.trim().replace(/^v/, "") : null;
}

/** App settings that outlive a run: `~/.config/consilium/settings.json`. */
export interface AppSettings {
  onboarded?: boolean;
  sessionsDir?: string;
  /** Outside agents (MCP) may start a consilium in the app; off until the person turns it on. */
  allowAgents?: boolean;
  /** The launch forecast is shown on the home screen (dev builds). */
  forecast?: boolean;
}

export const SETTINGS_FILE = path.join(USER_DIR, "settings.json");

export async function readSettings(file = SETTINGS_FILE): Promise<AppSettings> {
  const r = await readJsonFile(file);
  return r.state === "ok" ? (r.data as AppSettings) : {};
}

export function writeSettings(patch: AppSettings, file = SETTINGS_FILE): Promise<AppSettings> {
  return updateJsonFile(file, (now) => {
    const next: AppSettings = { ...now, ...patch };
    return { data: next, result: next };
  });
}
