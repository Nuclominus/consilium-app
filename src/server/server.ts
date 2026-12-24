import { timingSafeEqual } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, realpath, stat } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import type { AgentFactory } from "../agents/factory.js";
import { BUILTIN_DIR, ConfigError, deleteUserRole, listPresets, loadPanel, loadRole, loadScenario, roleSource, saveUserRole, USER_DIR, type ConfigDirs } from "../config/load.js";
import { DepthSchema, ParticipantSchema } from "../config/schema.js";
import { LEDGER, type SessionRequest } from "../session/run.js";
import { summarizeLedger } from "../usage/ledger.js";
import { appVersion } from "../version.js";
import { EvalError, EvalManager } from "../eval/runner.js";
import { ColumnChoiceSchema } from "../eval/types.js";
import { newSeriesId } from "../session/series.js";
import { SeriesError, SeriesManager } from "./series.js";
import { endsStream, SessionBusyError, SessionManager } from "./sessions.js";
import { writeZip } from "./zip.js";
import { demoFactory } from "../agents/demo-agent.js";
import { ALL_PROVIDERS, checkAgents, clearModelsCache, listModels, nodeVersion, verifyKey, readSettings, SETTINGS_FILE, writeSettings, type ProviderModels } from "../setup/setup.js";
import type { ProviderId } from "../agents/providers.js";
import { connections as defaultConnections, type ConnectionStore } from "../agents/connections.js";
import { UploadError, UploadStore } from "./uploads.js";
import { expireWindows, latestRateLimits, type ProviderRateLimits } from "./usage.js";
import { readCodexLimits } from "../usage/codexLimits.js";
import { readAgyLimits } from "../usage/agyLimits.js";
import { itemBytes, peekProject, prepareContext, previewDraft, reviewedSelection, type ContextDraft } from "../project/context.js";
import { indexProject, isAgentPath, kb } from "../project/indexer.js";
import type { PackItem } from "../project/selection.js";
import { ASSET_LIMITS, DEFAULT_BUDGET_KB, isAsset } from "../project/pack.js";
import { BUDGET_STOPS, SpaceError, SpaceStore, type Space } from "../project/spaces.js";

export interface ServerOptions {
  sessionsDir: string;
  createAgent: AgentFactory;
  /** Built web UI; defaults to dist/web next to the compiled code. */
  webDir?: string;
  ledger?: string | null;
  configDirs?: ConfigDirs;
  /**
   * Access token. When set, every request needs it: as the `consilium_token` cookie, which
   * `/?token=...` sets once, or as `Authorization: Bearer ...`. A desktop shell can start the
   * server on a random port with its own token and open `/?token=...`.
   */
  token?: string;
  /** Where onboarding state lives; defaults to ~/.config/consilium/settings.json. */
  settingsFile?: string;
  /** Spaces file; ~/.config/consilium/spaces.json by default. */
  spacesFile?: string;
  /** Recurring consiliums; `.schedules.json` in the sessions folder by default. */
  seriesFile?: string;
  /** The desktop app may move the sessions folder from the onboarding; `serve -o` keeps its folder. */
  sessionsDirChangeable?: boolean;
  /** Ask the local `codex app-server` for the ChatGPT plan limits (no model call). */
  liveLimits?: boolean;
  /** Model lists for the setup screen; defaults to asking each agent over ACP. */
  listModels?: (provider: ProviderId) => Promise<ProviderModels>;
  /** Connection modes and API keys; the app-wide store by default. */
  connections?: ConnectionStore;
  /**
   * Token for outside agents (the `consilium mcp` bridge), sent as `Authorization: Bearer ...`.
   * It opens only /api/agent/*, and only while the person allows agents in the settings.
   */
  agentToken?: string;
  /** Called when an outside agent starts a consilium (the desktop app shows a notification). */
  onAgentStart?: (s: { id: string; question: string; requestedBy: string }) => void;
  /** Called when an outside agent adds a space (the desktop app refreshes its lists). */
  onAgentChange?: () => void;
  /** Moves a deleted session's folder to the system Trash (desktop app); without it the folder is deleted for good. */
  trash?: (dir: string) => Promise<void>;
  /** Developer tools in the UI, such as writing a report again (the "Consilium Dev" build). */
  devTools?: boolean;
}

const TOKEN_COOKIE = "consilium_token";

/** Header every state-changing request must carry: a cross-site form cannot set it. */
export const CSRF_HEADER = "x-consilium";

const ConnectionSchema = z.object({
  mode: z.enum(["subscription", "api"]).optional(),
  key: z.string().trim().min(8).max(512).regex(/^\S+$/, "a key has no spaces").optional(),
  removeKey: z.boolean().optional(),
});

const ScheduleSchema = z
  .object({
    every: z.enum(["10min", "day", "week", "month"]),
    weekday: z.number().int().min(1).max(7).optional(),
    monthday: z.number().int().min(1).max(31).optional(),
    time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "time must be HH:MM"),
    deferOnLimit: z.boolean(),
  })
  .refine((s) => s.every !== "week" || s.weekday !== undefined, "a weekly schedule needs a weekday")
  .refine((s) => s.every !== "month" || s.monthday !== undefined, "a monthly schedule needs a day of the month");

const NewSeriesSchema = z.object({ session: z.string().min(1).max(300), schedule: ScheduleSchema });

const SeriesPatchSchema = z
  .object({ schedule: ScheduleSchema.optional(), state: z.enum(["active", "paused", "stopped"]).optional() })
  .refine((b) => b.schedule || b.state, "nothing to change");

const NewSessionSchema = z.object({
  question: z.string().trim().min(1).max(20_000),
  panel: z.string().min(1).max(200),
  scenario: z.string().min(1).max(200).optional(),
  rounds: z.number().int().min(0).max(5).optional(),
  language: z.string().min(1).max(40).optional(),
  files: z.array(z.string().min(1).max(4096)).max(50).optional(),
  urls: z.array(z.url()).max(20).optional(),
  /** Id from POST /api/uploads: the files the browser uploaded for this session. */
  upload: z.string().max(64).optional(),
  /** Scripted demo agents (onboarding trial): no CLI calls, no subscription use. */
  demo: z.boolean().optional(),
  /** Model per participant id, and "@moderator" for the moderator; ids from GET /api/models. */
  models: z.record(z.string().regex(/^@?[a-z0-9_-]+$/i).max(64), z.string().trim().min(1).max(200)).optional(),
  /** The panel menu's own line-up: replaces the panel's participants. */
  participants: z.array(ParticipantSchema).min(2).max(8).optional(),
  anonymous: z.boolean().optional(),
  depth: DepthSchema.optional(),
  /** The moderator may end the discussion early once positions converge. */
  earlyStop: z.boolean().optional(),
  /** Participant ids that run Deep Research before round 1. */
  research: z.array(z.string().regex(/^[a-z0-9_-]+$/i).max(64)).max(8).optional(),
  /** Finished sessions whose reports go to the participants as context. */
  previous: z.array(z.string().max(300)).max(5).optional(),
  /** Space the chat belongs to (GET /api/spaces). */
  space: z.string().min(1).max(100).optional(),
  /** Spaces whose librarians pick context before the consilium starts: the chat's own and @-mentioned ones. */
  spaces: z.array(z.string().min(1).max(100)).max(5).optional(),
  /** Reviewed project context: a draft from POST /api/context/prepare and the items the person kept. */
  context: z
    .object({
      draft: z.string().max(64),
      items: z.array(z.object({ path: z.string().min(1).max(4096), lines: z.object({ from: z.number().int().min(1), to: z.number().int().min(1) }).optional(), reason: z.string().max(500).optional() })).max(500),
      agentNotes: z.boolean().optional(),
    })
    .optional(),
  /** Ask the same question again on this schedule: the session becomes the first run of a series. */
  repeat: ScheduleSchema.optional(),
});

const ContextSchema = z.object({
  question: z.string().trim().min(1).max(20_000),
  panel: z.string().min(1).max(200),
  models: z.record(z.string().regex(/^@?[a-z0-9_-]+$/i).max(64), z.string().trim().min(1).max(200)).optional(),
  project: z.object({
    path: z.string().min(1).max(4096),
    selection: z.enum(["librarian", "keyword"]).optional(),
    budgetKb: z.number().int().min(16).max(2048).optional(),
    agentNotes: z.boolean().optional(),
  }),
  demo: z.boolean().optional(),
});

const ReviewItemSchema = z.object({ path: z.string().min(1).max(4096), lines: z.object({ from: z.number().int().min(1), to: z.number().int().min(1) }).optional(), reason: z.string().max(500).optional() });

const ApprovalSchema = z.union([
  z.object({ skip: z.literal(true) }),
  z.object({ skip: z.literal(false).optional(), spaces: z.array(z.object({ space: z.string().min(1).max(100), items: z.array(ReviewItemSchema).max(500), agentNotes: z.boolean().optional() })).max(5) }),
]);

const NewSpaceSchema = z.object({ path: z.string().min(1).max(4096), name: z.string().trim().max(80).optional() });

const SpacePatchSchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  selection: z.enum(["librarian", "keyword"]).optional(),
  budgetKb: z.number().int().optional(),
  assets: z.boolean().optional(),
  agentNotes: z.boolean().optional(),
});

/** Drafts wait for the review screen this long. */
const DRAFT_TTL_MS = 60 * 60_000;

const SetupSchema = z.object({
  onboarded: z.boolean().optional(),
  allowAgents: z.boolean().optional(),
  sessionsDir: z.string().min(1).max(4096).optional(),
});

/** What an outside agent may ask for: no uploads, no reviewed drafts, no demo-free model overrides. */
const AgentSessionSchema = z.object({
  question: z.string().trim().min(1).max(20_000),
  scenario: z.string().min(1).max(200).optional(),
  panel: z.string().min(1).max(200).optional(),
  depth: DepthSchema.optional(),
  rounds: z.number().int().min(0).max(5).optional(),
  language: z.string().min(1).max(40).optional(),
  files: z.array(z.string().min(1).max(4096)).max(50).optional(),
  urls: z.array(z.url()).max(20).optional(),
  /** A space by id, name or project folder: the chat goes there and its librarian picks context. */
  space: z.string().min(1).max(4096).optional(),
  /** The agent's working folder: a session started inside a space's project belongs to that space. */
  cwd: z.string().min(1).max(4096).optional(),
  /** Name of the calling agent, shown in the app: "Claude Code", "Codex". */
  client: z.string().trim().min(1).max(60).optional(),
  /** Scripted demo agents: no subscription use (for trying the bridge out). */
  demo: z.boolean().optional(),
  /** What the moderator should weigh when it judges the answers; the participants do not see it. */
  moderatorBrief: z.string().trim().min(1).max(4000).optional(),
  /**
   * The calling agent acts as the librarian: it already works in the project and names the files
   * (or line ranges) the participants need. They go into the same shared pack, with no review.
   */
  context: z
    .object({
      project: z.string().min(1).max(4096),
      items: z
        .array(
          z.object({
            path: z.string().min(1).max(4096),
            lines: z.object({ from: z.number().int().min(1), to: z.number().int().min(1) }).optional(),
            reason: z.string().trim().min(1).max(500),
          }),
        )
        .min(1)
        .max(200),
      summary: z.string().trim().max(4000).optional(),
      budgetKb: z.number().int().min(16).max(2048).optional(),
    })
    .optional(),
});

const NoteSchema = z.object({
  text: z.string().trim().min(1).max(4000),
  /** all: the participants before the next critique round (and the moderator); moderator: only the moderator, for the report. */
  to: z.enum(["all", "moderator"]).optional(),
});

const AskSchema = z.object({
  /** Participant id, letter or role title, or "moderator". */
  seat: z.string().trim().min(1).max(200),
  question: z.string().trim().min(1).max(8000),
});

const BranchSchema = z.object({
  /** The last round to keep; 0 is the opening round. */
  afterRound: z.number().int().min(0),
  note: z.string().trim().min(1).max(4000),
  rounds: z.number().int().min(1).max(3).default(1),
});

/** Turns a refused note into the HTTP answer. */
function noteRefused(): HttpError {
  return new HttpError(409, "the moderator is already writing the report; the note would not be read");
}

const EvalPlanSchema = z.object({ set: z.string().min(1).max(64), columns: z.array(ColumnChoiceSchema).min(1).max(12) });

const RoleBodySchema = z.object({
  title: z.string().trim().min(1).max(80),
  summary: z.string().trim().max(120).optional(),
  prompt: z.string().trim().min(1).max(8000),
});

const SessionPatchSchema = z
  .object({
    title: z.string().trim().min(1).max(120).optional(),
    space: z.string().min(1).nullable().optional(),
    pinned: z.boolean().optional(),
  })
  .refine((b) => b.title !== undefined || b.space !== undefined || b.pinned !== undefined, "nothing to change");

const StopSchema = z.object({ mode: z.enum(["summarize", "cancel"]).default("summarize") });

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".json": "application/json",
};

export function defaultWebDir(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  // dist/server → dist/web; src/server → dist/web
  for (const dir of [path.resolve(here, "../web"), path.resolve(here, "../../dist/web")]) {
    if (existsSync(path.join(dir, "index.html"))) return dir;
  }
  return path.resolve(here, "../../dist/web");
}

/**
 * The script MCP clients run: bin/consilium-mcp, unpacked next to app.asar inside the app
 * bundle (an MCP client cannot run a file inside the archive), or the repo's own.
 */
export function mcpBridgePath(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const file = path.resolve(here, "../../bin/consilium-mcp");
  return file.replace(`${path.sep}app.asar${path.sep}`, `${path.sep}app.asar.unpacked${path.sep}`);
}

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

function decodePath(part: string): string {
  try {
    return decodeURIComponent(part);
  } catch {
    throw new HttpError(400, "malformed address");
  }
}

function parseUrl(target: string): URL {
  try {
    return new URL(target, "http://localhost");
  } catch {
    throw new HttpError(400, "malformed address");
  }
}

export function createConsiliumServer(opts: ServerOptions): { server: http.Server; sessions: SessionManager; evals: EvalManager; series: SeriesManager } {
  const sessions = new SessionManager({ sessionsDir: opts.sessionsDir, createAgent: opts.createAgent, ledger: opts.ledger, configDirs: opts.configDirs, limits: () => currentLimits(true) });
  const store = opts.connections ?? defaultConnections;
  const unreadableConnections = async () => {
    const file = await store.unreadable();
    return file ? { unreadableConnections: file } : {};
  };
  const webDir = opts.webDir ?? defaultWebDir();
  const ledger = opts.ledger === undefined ? LEDGER : opts.ledger;
  const evals = new EvalManager({ sessions, createAgent: opts.createAgent, configDirs: opts.configDirs, ledger });
  let uploads = new UploadStore(path.join(opts.sessionsDir, ".uploads"));
  let uploadsReady = uploads.reset();
  const settingsFile = opts.settingsFile ?? SETTINGS_FILE;
  // codex app-server takes a few seconds to start: keep its answer for a minute, share one read.
  let codexCache: { at: number; value: Promise<ProviderRateLimits | null> } | null = null;
  const codexLimits = () => {
    if (!codexCache || Date.now() - codexCache.at > 60_000) codexCache = { at: Date.now(), value: readCodexLimits() };
    return codexCache.value;
  };
  let agyCache: { at: number; value: Promise<ProviderRateLimits | null> } | null = null;
  const agyLimits = () => {
    if (!agyCache || Date.now() - agyCache.at > 60_000) agyCache = { at: Date.now(), value: readAgyLimits() };
    return agyCache.value;
  };

  /**
   * The newest limits of every provider: Claude from its latest session, Gemini and GPT asked
   * directly. `fresh` skips the one-minute cache (a session's start and end).
   */
  const currentLimits = async (fresh = false): Promise<ProviderRateLimits[]> => {
    if (fresh) codexCache = agyCache = null;
    const rateLimits = latestRateLimits(await sessions.recentResults(5));
    const live = opts.liveLimits ? (await Promise.all([codexLimits(), agyLimits()])).filter((l) => l !== null) : [];
    for (const l of live) rateLimits.splice(0, rateLimits.length, ...rateLimits.filter((r) => r.provider !== l.provider), l);
    return rateLimits;
  };

  const spaces = new SpaceStore(opts.spacesFile);
  const series = new SeriesManager({
    sessions,
    file: opts.seriesFile ?? path.join(opts.sessionsDir, ".schedules.json"),
    limits: () => currentLimits(true),
    spaces: () => spaces.list(),
    devTools: opts.devTools,
  });
  const drafts = new Map<string, ContextDraft>();
  const takeDraft = (id: string) => {
    for (const [k, d] of drafts) if (Date.now() - d.createdAt > DRAFT_TTL_MS) drafts.delete(k);
    const d = drafts.get(id);
    if (!d) throw new HttpError(404, "the context draft expired; prepare the context again");
    return d;
  };

  const server = http.createServer((req, res) => {
    handle(req, res).catch((err: unknown) => {
      const status = err instanceof SessionBusyError ? 409 : err instanceof HttpError || err instanceof UploadError || err instanceof SpaceError || err instanceof EvalError || err instanceof SeriesError ? err.status : err instanceof ConfigError ? 400 : 500;
      const message = err instanceof Error ? err.message : String(err);
      if (!res.headersSent) sendJson(res, status, { error: message });
      else res.end();
    });
  });

  async function handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    checkHost(req, server);
    const url = parseUrl(req.url ?? "/");
    if (opts.agentToken && hasBearer(req, opts.agentToken)) {
      res.setHeader("X-Content-Type-Options", "nosniff");
      return handleAgent(req, res, url);
    }
    if (opts.token) {
      const given = url.searchParams.get("token");
      if (given !== null && req.method === "GET" && url.pathname === "/") {
        if (!safeEqual(given, opts.token)) throw new HttpError(401, "wrong token");
        // Trade the token in the address for a cookie, and drop it from the address bar.
        res.writeHead(303, {
          "Set-Cookie": `${TOKEN_COOKIE}=${opts.token}; HttpOnly; SameSite=Strict; Path=/`,
          Location: "/",
        });
        res.end();
        return;
      }
      if (!hasToken(req, opts.token)) {
        if (!url.pathname.startsWith("/api/")) {
          res.writeHead(401, { "Content-Type": "text/plain; charset=utf-8" });
          res.end("Open the address with ?token=... that `consilium serve` printed.");
          return;
        }
        throw new HttpError(401, "missing or wrong token");
      }
    }
    const parts = url.pathname.split("/").filter(Boolean).map(decodePath);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");

    if (parts[0] !== "api") return serveStatic(webDir, url.pathname, res);
    const isFileBody = req.method === "PUT" && parts[1] === "uploads";
    if (req.method !== "GET" && req.method !== "HEAD") checkWriteRequest(req, isFileBody ? "application/octet-stream" : "application/json");

    // GET /api/meta
    if (req.method === "GET" && parts.length === 2 && parts[1] === "meta") return sendJson(res, 200, { ...(await meta(opts.configDirs)), version: appVersion(), devTools: !!opts.devTools, ...(await unreadableConnections()) });

    // GET /api/usage
    if (req.method === "GET" && parts.length === 2 && parts[1] === "usage") {
      const month = new Date().toISOString().slice(0, 7);
      const rows = ledger ? await summarizeLedger(ledger, month) : [];
      // Gemini (agy) and GPT (codex) are asked directly; Claude reports its limits during a session.
      const rateLimits = await currentLimits();
      return sendJson(res, 200, { month, providers: rows, rateLimits: rateLimits.map((l) => expireWindows(l)) });
    }

    // POST /api/uploads; PUT|DELETE /api/uploads/:id?path=relative/path
    if (parts[1] === "uploads") {
      await uploadsReady;
      if (parts.length === 2 && req.method === "POST") return sendJson(res, 201, { id: await uploads.create() });
      const rel = url.searchParams.get("path") ?? "";
      if (parts.length === 3 && req.method === "PUT") return sendJson(res, 200, { bytes: await uploads.put(parts[2]!, rel, req) });
      if (parts.length === 3 && req.method === "DELETE") {
        await uploads.remove(parts[2]!, rel);
        return sendJson(res, 200, { removed: true });
      }
      throw new HttpError(405, "method not allowed");
    }

    // GET /api/models?provider=gemini: models the agent offers over ACP (opens a session, no prompt)
    if (parts[1] === "models" && parts.length === 2 && req.method === "GET") {
      const provider = url.searchParams.get("provider") ?? "";
      if (!(ALL_PROVIDERS as string[]).includes(provider)) throw new HttpError(400, "unknown provider");
      return sendJson(res, 200, await (opts.listModels ?? ((p: ProviderId) => listModels(p, store)))(provider as ProviderId));
    }

    // PUT /api/connections/claude {mode?, key?, removeKey?}: subscription or API key per provider.
    // The key itself is never sent back; GET /api/setup reports only its source and last 4 characters.
    if (parts[1] === "connections" && parts.length === 3) {
      const provider = parts[2]!;
      if (!(ALL_PROVIDERS as string[]).includes(provider)) throw new HttpError(404, "unknown provider");
      const id = provider as ProviderId;
      if (req.method === "PUT") {
        const body = ConnectionSchema.safeParse(await readJson(req));
        if (!body.success) throw new HttpError(400, z.prettifyError(body.error));
        const { mode, key, removeKey } = body.data;
        if (key !== undefined) {
          const check = await verifyKey(id, store, key);
          if (check.rejected) throw new HttpError(400, check.error ?? "key rejected");
          await store.saveKey(id, key);
        }
        if (removeKey) await store.removeKey(id);
        if (mode) await store.setMode(id, mode);
        clearModelsCache(id);
        const [agent] = await checkAgents({ login: false, only: [id], store });
        return sendJson(res, 200, agent);
      }
      throw new HttpError(405, "method not allowed");
    }

    // GET /api/setup?check=login&only=gemini; POST /api/setup {onboarded, sessionsDir}
    if (parts[1] === "setup" && parts.length === 2) {
      if (req.method === "GET") {
        const only = (url.searchParams.get("only") ?? "").split(",").filter((p): p is ProviderId => (ALL_PROVIDERS as string[]).includes(p));
        const [agents, node, settings] = await Promise.all([
          checkAgents({ login: url.searchParams.get("check") === "login", only, store }),
          nodeVersion(),
          readSettings(settingsFile),
        ]);
        return sendJson(res, 200, {
          agents,
          node,
          onboarded: settings.onboarded === true,
          sessionsDir: sessions.sessionsDir,
          allowAgents: settings.allowAgents === true,
          agentBridge: opts.agentToken !== undefined ? { command: mcpBridgePath() } : null,
          sessionsDirChangeable: opts.sessionsDirChangeable === true,
          ...(await unreadableConnections()),
        });
      }
      if (req.method === "POST") {
        const body = SetupSchema.safeParse(await readJson(req));
        if (!body.success) throw new HttpError(400, z.prettifyError(body.error));
        const { onboarded, sessionsDir, allowAgents } = body.data;
        if (sessionsDir !== undefined) {
          if (!opts.sessionsDirChangeable) throw new HttpError(403, "the sessions folder is fixed for this server");
          if (!path.isAbsolute(sessionsDir)) throw new HttpError(400, "sessions folder must be an absolute path");
          if (evals.activeId) throw new HttpError(409, "an evaluation is running; pause it before moving the sessions folder");
          await mkdir(sessionsDir, { recursive: true });
          sessions.setSessionsDir(sessionsDir);
          uploads = new UploadStore(path.join(sessionsDir, ".uploads"));
          uploadsReady = uploads.reset();
        }
        const saved = await writeSettings(
          { ...(onboarded !== undefined ? { onboarded } : {}), ...(sessionsDir ? { sessionsDir } : {}), ...(allowAgents !== undefined ? { allowAgents } : {}) },
          settingsFile,
        );
        return sendJson(res, 200, { onboarded: saved.onboarded === true, sessionsDir: sessions.sessionsDir, allowAgents: saved.allowAgents === true });
      }
      throw new HttpError(405, "method not allowed");
    }

    // GET /api/context/peek?path=: quick facts for the "Project" card (no model call).
    if (parts[1] === "context" && parts[2] === "peek" && parts.length === 3) {
      if (req.method !== "GET") throw new HttpError(405, "method not allowed");
      const dir = url.searchParams.get("path") ?? "";
      if (!path.isAbsolute(dir)) throw new HttpError(400, "project folder must be an absolute path");
      return sendJson(res, 200, await peekProject(dir).catch((e: Error) => {
        throw new HttpError(400, e.message);
      }));
    }

    // POST /api/context/prepare: index the project and let the librarian (the moderator) choose.
    if (parts[1] === "context" && parts[2] === "prepare" && parts.length === 3) {
      if (req.method !== "POST") throw new HttpError(405, "method not allowed");
      const body = ContextSchema.safeParse(await readJson(req));
      if (!body.success) throw new HttpError(400, z.prettifyError(body.error));
      const { question, panel: panelName, models, project, demo } = body.data;
      if (!path.isAbsolute(project.path)) throw new HttpError(400, "project folder must be an absolute path");
      const { panel } = await loadPanel(panelName, opts.configDirs);
      const draft = await prepareContext(project, question, {
        provider: panel.moderator.provider,
        model: models?.["@moderator"] ?? panel.moderator.model,
        createAgent: demo ? demoFactory(800) : opts.createAgent,
      }).catch((e: Error) => {
        throw new HttpError(400, e.message);
      });
      drafts.set(draft.id, draft);
      return sendJson(res, 200, await previewDraft(draft));
    }

    // GET /api/spaces; POST /api/spaces {path, name}; PUT|DELETE /api/spaces/:id
    if (parts[1] === "spaces") {
      if (parts.length === 2 && req.method === "GET") return sendJson(res, 200, { spaces: await spaces.list(), budgets: BUDGET_STOPS, assetLimits: ASSET_LIMITS });
      if (parts.length === 2 && req.method === "POST") {
        const body = NewSpaceSchema.safeParse(await readJson(req));
        if (!body.success) throw new HttpError(400, z.prettifyError(body.error));
        return sendJson(res, 201, await spaces.add(body.data));
      }
      if (parts.length === 3 && req.method === "PUT") {
        const body = SpacePatchSchema.safeParse(await readJson(req));
        if (!body.success) throw new HttpError(400, z.prettifyError(body.error));
        return sendJson(res, 200, await spaces.update(parts[2]!, body.data));
      }
      if (parts.length === 3 && req.method === "DELETE") {
        if (!(await spaces.remove(parts[2]!))) throw new HttpError(404, "no such space");
        return sendJson(res, 200, { removed: true });
      }
      throw new HttpError(405, "method not allowed");
    }

    // PUT /api/roles/:id {title, summary, prompt}: save to the user folder; DELETE removes the user's file.
    if (parts[1] === "roles" && parts.length === 3) {
      const roleId = parts[2]!;
      const dirs = opts.configDirs ?? { builtin: BUILTIN_DIR, user: USER_DIR };
      if (req.method === "PUT") {
        const body = RoleBodySchema.safeParse(await readJson(req));
        if (!body.success) throw new HttpError(400, z.prettifyError(body.error));
        await saveUserRole({ id: roleId, ...body.data }, dirs);
        return sendJson(res, 200, { id: roleId, source: roleSource(roleId, dirs) });
      }
      if (req.method === "DELETE") {
        await deleteUserRole(roleId, dirs);
        return sendJson(res, 200, { id: roleId, removed: true });
      }
      throw new HttpError(405, "method not allowed");
    }

    if (parts[1] === "evals" && opts.devTools) return handleEvals(req, res, parts);

    if (parts[1] === "series") return handleSeries(req, res, parts);

    if (parts[1] !== "sessions") throw new HttpError(404, "not found");

    // GET /api/sessions, POST /api/sessions
    if (parts.length === 2) {
      if (req.method === "GET") return sendJson(res, 200, (await sessions.list()).filter((s) => !s.evalRun));
      if (req.method === "POST") {
        const body = NewSessionSchema.safeParse(await readJson(req));
        if (!body.success) throw new HttpError(400, z.prettifyError(body.error));
        const { upload, demo, context, previous: previousIds, space, spaces: contextIds, repeat, ...request } = body.data;
        if (repeat) series.checkSchedule(repeat);
        const known = await spaces.list();
        if (space && !known.some((x) => x.id === space)) throw new HttpError(400, "no such space; add the project folder as a space first");
        const contexts: Space[] = [];
        for (const sid of new Set(contextIds ?? [])) {
          const found = known.find((x) => x.id === sid);
          if (!found) throw new HttpError(400, `no such space: ${sid}; only spaces already added can be mentioned`);
          contexts.push(found);
        }
        if (contexts.length && context) throw new HttpError(400, "use either spaces or a reviewed context draft, not both");
        const previous = previousIds?.length
          ? await sessions.previousReports(previousIds).catch((e: Error) => {
              throw new HttpError(400, e.message);
            })
          : undefined;
        const uploaded = upload ? await uploads.entries(upload) : undefined;
        let project: SessionRequest["project"];
        if (context) {
          const draft = takeDraft(context.draft);
          let selection;
          try {
            selection = reviewedSelection(draft, context.items);
          } catch (e) {
            throw new HttpError(400, (e as Error).message);
          }
          project = { index: draft.index, selection, budgetKb: draft.budgetKb, agentNotes: context.agentNotes ?? draft.agentNotes };
        }
        const seriesId = repeat ? newSeriesId() : undefined;
        const id = await sessions.start({ ...request, uploaded, project, previous, ...(space ? { space } : {}), ...(seriesId ? { series: { id: seriesId } } : {}) }, demo ? { createAgent: demoFactory(1500), ledger: null } : undefined, contexts);
        if (repeat) await series.create(id, repeat, { id: seriesId, contexts: contexts.map((c) => c.id), roots: project ? [project.index.root] : [] });
        if (upload) await uploads.discard(upload);
        if (context) drafts.delete(context.draft);
        return sendJson(res, 201, { id });
      }
      throw new HttpError(405, "method not allowed");
    }

    const id = parts[2]!;
    if (!sessions.validId(id)) throw new HttpError(400, "bad session id");

    // GET /api/sessions/:id
    if (parts.length === 3 && req.method === "GET") {
      const s = await sessions.get(id);
      if (!s) throw new HttpError(404, "no such session");
      return sendJson(res, 200, s);
    }

    // PUT /api/sessions/:id {title?, space?, pinned?}: the sidebar's session menu
    if (parts.length === 3 && req.method === "PUT") {
      const body = SessionPatchSchema.safeParse(await readJson(req));
      if (!body.success) throw new HttpError(400, z.prettifyError(body.error));
      const target = body.data.space;
      if (typeof target === "string" && !(await spaces.list()).some((x) => x.id === target)) throw new HttpError(400, "no such space");
      const s = await sessions.update(id, body.data);
      if (!s) throw new HttpError(404, "no such session");
      return sendJson(res, 200, s);
    }

    // DELETE /api/sessions/:id: to the Trash in the desktop app, for good otherwise
    if (parts.length === 3 && req.method === "DELETE") {
      if (!(await sessions.remove(id, opts.trash))) throw new HttpError(404, "no such session");
      return sendJson(res, 200, { removed: true, trashed: !!opts.trash });
    }

    // GET /api/sessions/:id/events?after=N  (server-sent events: a live session, or a question asked after the report)
    if (parts.length === 4 && parts[3] === "events" && req.method === "GET") {
      const after = Number(url.searchParams.get("after") ?? 0) || 0;
      res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-store", Connection: "keep-alive" });
      res.write(": consilium\n\n");
      const unsubscribe = sessions.subscribe(id, after, (e) => {
        res.write(`id: ${e.seq}\ndata: ${JSON.stringify(e)}\n\n`);
        if (endsStream(e.event)) res.end();
      });
      if (!unsubscribe) {
        res.write(`event: end\ndata: {}\n\n`);
        res.end();
        return;
      }
      const ping = setInterval(() => res.write(": ping\n\n"), 20_000);
      const stop = () => {
        clearInterval(ping);
        unsubscribe();
      };
      res.on("close", stop);
      res.on("finish", stop);
      return;
    }

    // POST /api/sessions/:id/context {spaces: [{space, items, agentNotes}]} | {skip: true}: the person approved the context
    if (parts.length === 4 && parts[3] === "context" && req.method === "POST") {
      const body = ApprovalSchema.safeParse(await readJson(req));
      if (!body.success) throw new HttpError(400, z.prettifyError(body.error));
      let result;
      try {
        result = await sessions.approve(id, body.data);
      } catch (e) {
        throw new HttpError(400, (e as Error).message);
      }
      if (result === "not_waiting") throw new HttpError(409, "this session is not waiting for context approval");
      return sendJson(res, 202, { started: true });
    }

    // POST /api/sessions/:id/notes
    if (parts.length === 4 && parts[3] === "notes" && req.method === "POST") {
      const body = NoteSchema.safeParse(await readJson(req));
      if (!body.success) throw new HttpError(400, z.prettifyError(body.error));
      const r = sessions.addNote(id, body.data.text, body.data.to);
      if (r !== "queued") throw r === "too_late" ? noteRefused() : await notRunning(id);
      return sendJson(res, 202, { queued: true });
    }

    // POST /api/sessions/:id/ask {seat, question}: ask one participant or the moderator after the report
    if (parts.length === 4 && parts[3] === "ask" && req.method === "POST") return sendJson(res, 202, await ask(id, await readJson(req)));

    // POST /api/sessions/:id/stop {mode: "summarize" | "cancel"}
    if (parts.length === 4 && parts[3] === "stop" && req.method === "POST") {
      const body = StopSchema.safeParse(await readJson(req));
      if (!body.success) throw new HttpError(400, z.prettifyError(body.error));
      if (!sessions.stop(id, body.data.mode)) throw await notRunning(id);
      return sendJson(res, 202, { stopping: body.data.mode });
    }

    // POST /api/sessions/:id/check-links: open every cited link once and record which ones work
    if (parts.length === 4 && parts[3] === "check-links" && req.method === "POST") {
      const r = await sessions.checkLinks(id);
      if (!r) throw new HttpError(404, "no saved session with sources");
      return sendJson(res, 200, r);
    }

    // POST /api/sessions/:id/resume: continue an interrupted consilium from its last finished round
    if (parts.length === 4 && parts[3] === "resume" && req.method === "POST") {
      const r = await sessions.resume(id);
      if (r === "missing") throw new HttpError(404, "nothing to resume: the session finished or has no checkpoint");
      if (r === "busy") throw new HttpError(409, "the session is already running");
      return sendJson(res, 202, { resumed: true });
    }

    // POST /api/sessions/:id/branch {afterRound, note, rounds?}: a new session that goes on from that round under a new condition
    if (parts.length === 4 && parts[3] === "branch" && req.method === "POST") {
      const body = BranchSchema.safeParse(await readJson(req));
      if (!body.success) throw new HttpError(400, z.prettifyError(body.error));
      const r = await sessions.branch(id, body.data);
      if (r === "missing") throw new HttpError(404, "no finished consilium to branch from");
      if (r === "no_round") throw new HttpError(400, "the consilium has no such round");
      if (r === "too_few") throw new HttpError(409, "fewer than 2 participants were left after that round");
      if (r === "busy") throw new HttpError(409, "the session is running or its report is being written");
      return sendJson(res, 201, r);
    }

    // POST /api/sessions/:id/regenerate-report: the moderator writes the report again (dev tools only)
    if (parts.length === 4 && parts[3] === "regenerate-report" && req.method === "POST") {
      if (!opts.devTools) throw new HttpError(404, "not found");
      const r = await sessions.regenerateReport(id);
      if (r === "missing") throw new HttpError(404, "no finished discussion to write a report from");
      if (r === "busy") throw new HttpError(409, "the session is running or its report is already being written");
      return sendJson(res, 202, { regenerating: true });
    }

    // GET /api/sessions/:id/research/:name: one Deep Research dossier, for its own window
    if (parts.length === 5 && parts[3] === "research" && req.method === "GET") {
      const d = await sessions.dossier(id, parts[4]!);
      if (!d) throw new HttpError(404, "no such dossier");
      return sendJson(res, 200, d);
    }

    // GET /api/sessions/:id/archive.zip: the whole session folder (transcript, report, materials, dossiers)
    if (parts.length === 4 && parts[3] === "archive.zip" && req.method === "GET") {
      const entries = await sessions.archiveEntries(id);
      if (!entries) throw new HttpError(404, "no such session");
      res.writeHead(200, {
        "Content-Type": "application/zip",
        "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(`${id}.zip`)}`,
      });
      try {
        await writeZip(entries, res);
        res.end();
      } catch (err) {
        // The status line is already sent: cut the download so it is not saved as a whole archive.
        res.destroy(err as Error);
      }
      return;
    }

    // GET /api/sessions/:id/report.md
    if (parts.length === 4 && parts[3] === "report.md" && req.method === "GET") {
      const md = await sessions.reportMarkdown(id);
      if (md === null) throw new HttpError(404, "no report yet");
      res.writeHead(200, {
        "Content-Type": "text/markdown; charset=utf-8",
        "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(`${id}.md`)}`,
      });
      res.end(md);
      return;
    }

    throw new HttpError(404, "not found");
  }

  /** Recurring consiliums: one question asked again on a schedule. */
  async function handleSeries(req: http.IncomingMessage, res: http.ServerResponse, parts: string[]): Promise<void> {
    // GET /api/series; POST /api/series {session, schedule}: repeat a finished session's question
    if (parts.length === 2 && req.method === "GET") return sendJson(res, 200, await series.list());
    if (parts.length === 2 && req.method === "POST") {
      const body = NewSeriesSchema.safeParse(await readJson(req));
      if (!body.success) throw new HttpError(400, z.prettifyError(body.error));
      return sendJson(res, 201, await series.create(body.data.session, body.data.schedule));
    }
    // GET /api/series/:id; PUT /api/series/:id {schedule?, state?}; POST /api/series/:id/run
    const id = parts[2]!;
    if (parts.length === 3 && req.method === "GET") return sendJson(res, 200, await series.get(id));
    if (parts.length === 3 && req.method === "PUT") {
      const body = SeriesPatchSchema.safeParse(await readJson(req));
      if (!body.success) throw new HttpError(400, z.prettifyError(body.error));
      return sendJson(res, 200, await series.update(id, body.data));
    }
    if (parts.length === 4 && parts[3] === "run" && req.method === "POST") return sendJson(res, 202, { id: await series.runNow(id) });
    throw new HttpError(404, "not found");
  }

  /** Evaluations: question sets with known answers, run through panels and single agents. */
  async function handleEvals(req: http.IncomingMessage, res: http.ServerResponse, parts: string[]): Promise<void> {
    const plan = async () => {
      const body = EvalPlanSchema.safeParse(await readJson(req));
      if (!body.success) throw new HttpError(400, z.prettifyError(body.error));
      return body.data;
    };
    // GET /api/evals; POST /api/evals {set, columns}; POST /api/evals/forecast {set, columns}
    if (parts.length === 2 && req.method === "GET") return sendJson(res, 200, { sets: await evals.sets(), runs: await evals.list(), active: evals.activeId });
    if (parts.length === 2 && req.method === "POST") {
      const p = await plan();
      return sendJson(res, 201, await evals.start(p.set, p.columns));
    }
    const id = parts[2]!;
    if (parts.length === 3 && id === "forecast" && req.method === "POST") {
      const p = await plan();
      return sendJson(res, 200, await evals.forecast(p.set, p.columns));
    }
    // GET /api/evals/:id; GET /api/evals/:id/report.md; POST /api/evals/:id/pause|resume
    if (parts.length === 3 && req.method === "GET") {
      const run = await evals.get(id);
      if (!run) throw new HttpError(404, "no such evaluation");
      return sendJson(res, 200, run);
    }
    if (parts.length === 4 && parts[3] === "report.md" && req.method === "GET") {
      const md = await evals.report(id);
      if (md === null) throw new HttpError(404, "no such evaluation");
      res.writeHead(200, { "Content-Type": "text/markdown; charset=utf-8", "Content-Disposition": `attachment; filename="consilium-eval-${id}.md"` });
      res.end(md);
      return;
    }
    if (parts.length === 4 && parts[3] === "pause" && req.method === "POST") return sendJson(res, 202, evals.pause(id));
    if (parts.length === 4 && parts[3] === "resume" && req.method === "POST") return sendJson(res, 202, await evals.resume(id));
    throw new HttpError(404, "not found");
  }

  /**
   * The outside-agent API behind `consilium mcp`. It can start a consilium, read the status and
   * report of sessions that agents started, and stop them; nothing else in the app.
   */
  async function handleAgent(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    const parts = url.pathname.split("/").filter(Boolean).map(decodePath);
    if (parts[0] !== "api" || parts[1] !== "agent") throw new HttpError(404, "not found");
    if ((await readSettings(settingsFile)).allowAgents !== true)
      throw new HttpError(403, "Consilium does not accept agents yet: ask the person to turn on “Allow agents to start a consilium” («Дозволити запуск агентами» in the Ukrainian interface) in the app's settings");
    if (req.method !== "GET" && req.method !== "HEAD") checkWriteRequest(req, "application/json");

    // GET /api/agent/options
    if (parts.length === 3 && parts[2] === "options" && req.method === "GET") {
      const m = await meta(opts.configDirs);
      return sendJson(res, 200, {
        scenarios: m.scenarios.map((x) => ({ id: x.id, title: x.title, description: x.description })),
        panels: m.panels.map((p) => ({
          id: p.id,
          name: p.name,
          scenario: p.scenario,
          depth: p.depth,
          participants: p.participants.map((x) => `${x.roleTitle} (${x.provider})`),
          moderator: p.moderator.provider,
        })),
        depths: ["fast", "standard", "deep"],
        spaces: (await spaces.list()).map((x) => ({ id: x.id, name: x.name, path: x.path })),
        defaultPanel: "expert",
      });
    }

    // POST /api/agent/spaces {path, name?}: add a project as a space (or return the one it already is)
    if (parts.length === 3 && parts[2] === "spaces" && req.method === "POST") {
      const body = NewSpaceSchema.safeParse(await readJson(req));
      if (!body.success) throw new HttpError(400, z.prettifyError(body.error));
      const dir = path.resolve(body.data.path);
      if (dir === path.parse(dir).root || dir === path.resolve(os.homedir()))
        throw new HttpError(400, "a space is one project folder, not the disk root or the home folder");
      const before = await spaces.list();
      const space = await spaces.add({ ...body.data, path: dir });
      const created = !before.some((x) => x.id === space.id);
      if (created) opts.onAgentChange?.();
      return sendJson(res, created ? 201 : 200, { created, space: { id: space.id, name: space.name, path: space.path } });
    }

    // POST /api/agent/sessions
    if (parts.length === 3 && parts[2] === "sessions" && req.method === "POST") {
      const body = AgentSessionSchema.safeParse(await readJson(req));
      if (!body.success) throw new HttpError(400, z.prettifyError(body.error));
      const { space: spaceRef, client, demo, panel, context, cwd, moderatorBrief, ...request } = body.data;
      if (context && spaceRef) throw new HttpError(400, "pass either space (the app's librarian picks context, the person reviews it) or context (you pick it), not both");
      const project = context ? await agentPack(context) : undefined;
      let space: Space | undefined;
      if (spaceRef) {
        const known = await spaces.list();
        const want = path.isAbsolute(spaceRef) ? path.resolve(spaceRef) : null;
        space =
          known.find((x) => x.id === spaceRef) ??
          known.find((x) => x.name.toLowerCase() === spaceRef.toLowerCase()) ??
          (want ? await spaceForPath(want) : undefined);
        if (!space)
          throw new HttpError(400, `no such space: ${spaceRef}. Known spaces: ${known.map((x) => `${x.name} (${x.path})`).join(", ") || "none"}. The person adds spaces in the app.`);
      }
      // The chat belongs to the project it came from: the agent's own context, else its working
      // folder, else the files it passed. This only groups the chat; no librarian runs for it.
      const home = space?.id ?? project?.space ?? (await firstSpace([cwd, ...(request.files ?? [])]));
      const requestedBy = client ?? "agent";
      // A scenario with stances (debate) needs its own line-up: the panel of the same name, if any.
      const panelId = panel ?? (request.scenario && (await listPresets("panels", opts.configDirs)).includes(request.scenario) ? request.scenario : "expert");
      const id = await sessions.start(
        { ...request, panel: panelId, requestedBy, ...(project ? { project: project.pack } : {}), ...(home ? { space: home } : {}) },
        demo ? { createAgent: demoFactory(1500), ledger: null } : undefined,
        space ? [space] : undefined,
      );
      if (moderatorBrief) sessions.addNote(id, moderatorBrief, "moderator");
      opts.onAgentStart?.({ id, question: request.question, requestedBy });
      return sendJson(res, 201, await agentStatus(id));
    }

    // GET /api/agent/sessions/:id; POST /api/agent/sessions/:id/stop {mode}
    if (parts[2] === "sessions" && parts.length >= 4) {
      const id = parts[3]!;
      if (!sessions.validId(id)) throw new HttpError(400, "bad session id");
      const status = await agentStatus(id);
      if (parts.length === 4 && req.method === "GET") return sendJson(res, 200, status);
      if (parts.length === 5 && parts[4] === "stop" && req.method === "POST") {
        const body = StopSchema.safeParse(await readJson(req));
        if (!body.success) throw new HttpError(400, z.prettifyError(body.error));
        if (!sessions.stop(id, body.data.mode)) throw await notRunning(id);
        return sendJson(res, 202, { stopping: body.data.mode });
      }
      // POST /api/agent/sessions/:id/ask {seat, question}
      if (parts.length === 5 && parts[4] === "ask" && req.method === "POST") return sendJson(res, 202, await ask(id, await readJson(req)));
      // POST /api/agent/sessions/:id/notes {text, to}
      if (parts.length === 5 && parts[4] === "notes" && req.method === "POST") {
        const body = NoteSchema.safeParse(await readJson(req));
        if (!body.success) throw new HttpError(400, z.prettifyError(body.error));
        const to = body.data.to ?? "all";
        const r = sessions.addNote(id, body.data.text, to);
        if (r !== "queued") throw r === "too_late" ? noteRefused() : await notRunning(id);
        return sendJson(res, 202, { queued: true, to });
      }
    }
    throw new HttpError(404, "not found");
  }

  /**
   * Builds the shared pack from the agent's own choice of files: the same checks as the review
   * screen (in the index, no agent files, valid ranges), plus the text budget, all reported at once.
   */
  async function agentPack(c: NonNullable<z.infer<typeof AgentSessionSchema>["context"]>) {
    if (!path.isAbsolute(c.project)) throw new HttpError(400, "context.project must be an absolute path");
    const index = await indexProject(c.project).catch((e: Error) => {
      throw new HttpError(400, `cannot read the project: ${e.message}`);
    });
    const known = new Set(index.files.map((f) => f.path));
    const budgetKb = c.budgetKb ?? DEFAULT_BUDGET_KB;
    const problems: string[] = [];
    const items: PackItem[] = [];
    for (const it of c.items) {
      const rel = (path.isAbsolute(it.path) ? path.relative(index.root, it.path) : it.path).split(path.sep).join("/").replace(/^\.\//, "");
      if (!rel.startsWith("../") && isAgentPath(rel)) problems.push(`${it.path}: agent instruction files (CLAUDE.md, AGENTS.md, .claude/...) are left out so every participant starts equal`);
      else if (rel.startsWith("../") || !known.has(rel))
        problems.push(`${it.path}: not in the project (outside it, missing, ignored by .gitignore, a build folder, or looks like a secret such as .env or a key)`);
      else if (it.lines && isAsset(rel)) problems.push(`${it.path}: line ranges do not apply to images and PDFs`);
      else if (it.lines && it.lines.to < it.lines.from) problems.push(`${it.path}: bad line range ${it.lines.from}-${it.lines.to}`);
      else items.push({ path: rel, ...(it.lines ? { lines: it.lines } : {}), reason: it.reason, by: "agent" });
    }
    if (problems.length) throw new HttpError(400, `context not accepted:\n${problems.map((p) => `- ${p}`).join("\n")}`);
    const sizes = await Promise.all(items.map(async (i) => ({ i, bytes: isAsset(i.path) ? 0 : await itemBytes(index.root, i) })));
    const total = sizes.reduce((a, s) => a + s.bytes, 0);
    if (total > budgetKb * 1024) {
      const biggest = [...sizes].sort((a, b) => b.bytes - a.bytes).slice(0, 10);
      throw new HttpError(
        400,
        `context is ${kb(total)}, over the ${budgetKb} KB budget. Narrow it with line ranges or fewer files, or raise budgetKb (up to 2048; above 512 every seat needs a ~1M-token context window). Largest items:\n${biggest.map((s) => `- ${s.i.path}${s.i.lines ? `:${s.i.lines.from}-${s.i.lines.to}` : ""} ${kb(s.bytes)}`).join("\n")}`,
      );
    }
    const space = await spaceForPath(c.project);
    return {
      pack: { index, selection: { items, summary: c.summary ?? "", notIncluded: [], by: "agent" as const }, budgetKb, assets: items.some((i) => isAsset(i.path)) },
      space: space?.id,
    };
  }

  /** The space whose project folder holds `p` (the innermost one), comparing real paths. */
  async function spaceForPath(p: string): Promise<Space | undefined> {
    const real = async (x: string) => path.resolve(await realpath(x).catch(() => x));
    const want = await real(p);
    let best: Space | undefined;
    for (const s of await spaces.list()) {
      const root = await real(s.path);
      if ((want === root || want.startsWith(root + path.sep)) && (!best || root.length > best.path.length)) best = { ...s, path: root };
    }
    return best;
  }

  async function firstSpace(paths: (string | undefined)[]): Promise<string | undefined> {
    for (const p of paths) {
      if (!p || !path.isAbsolute(p)) continue;
      const s = await spaceForPath(p);
      if (s) return s.id;
    }
    return undefined;
  }

  async function ask(id: string, raw: unknown): Promise<{ id: string; seat: string }> {
    const body = AskSchema.safeParse(raw);
    if (!body.success) throw new HttpError(400, z.prettifyError(body.error));
    const r = await sessions.ask(id, body.data.seat, body.data.question);
    if (r === "missing") throw new HttpError(404, "no finished consilium to ask about");
    if (r === "busy") throw new HttpError(409, "the consilium is still running, or another question is being answered; wait for it");
    if (r === "no_seat") {
      const s = await sessions.get(id);
      throw new HttpError(400, `no such participant: ${body.data.seat}. You can ask: ${s?.askable?.join(", ") || "nobody"}`);
    }
    return r;
  }

  async function notRunning(id: string): Promise<HttpError> {
    const elsewhere = sessions.validId(id) && (await sessions.get(id))?.elsewhere;
    return new HttpError(409, elsewhere ? "another Consilium process runs this session; it cannot be controlled from here" : "session is not running");
  }

  /** Status of a session an agent started; other chats stay private to the person. */
  async function agentStatus(id: string) {
    const s = await sessions.get(id);
    if (!s || !s.requestedBy) throw new HttpError(404, "no such session started by an agent");
    const reportFile = s.reportMd ? path.join(sessions.sessionsDir, id, "report.md") : undefined;
    const start = s.events.find((e) => e.event.type === "starting")?.event;
    const roleOf = (id: string) => {
      const seat = start?.type === "starting" ? start.seats.find((x) => x.id === id) : undefined;
      return seat ? `${seat.role.title}${seat.stance ? `, ${seat.stance}` : ""}` : id;
    };
    const followUps = new Map<string, { id: string; seat: string; question: string; status: "answering" | "answered" | "failed"; answer?: string; error?: string }>();
    for (const { event: e } of s.events) {
      if (e.type === "followup_asked") followUps.set(e.id, { id: e.id, seat: e.seat, question: e.question, status: "answering" });
      else if (e.type === "followup_answered") Object.assign(followUps.get(e.id) ?? {}, { status: "answered", answer: e.text });
      else if (e.type === "followup_failed") Object.assign(followUps.get(e.id) ?? {}, { status: "failed", error: e.error });
    }
    const failed = [...s.events].reverse().find((e) => e.event.type === "failed");
    return {
      id,
      status: s.resumable ? "interrupted" : s.status,
      ...(s.title ? { title: s.title } : {}),
      question: s.question,
      scenario: s.scenario,
      startedAt: s.startedAt,
      ...(s.finishedAt ? { finishedAt: s.finishedAt } : {}),
      ...(s.status === "review" ? { waitingFor: "the person to approve the project context in the Consilium app" } : {}),
      ...(failed && failed.event.type === "failed" ? { error: failed.event.error } : {}),
      link: `consilium://session/${encodeURIComponent(id)}/report`,
      ...(reportFile ? { reportFile } : {}),
      report: s.status === "done" || s.status === "stopped" ? s.report : null,
      ...(s.askable?.length ? { participants: s.askable.map((seat) => ({ seat, role: roleOf(seat) })) } : {}),
      ...(followUps.size ? { followUps: [...followUps.values()] } : {}),
    };
  }

  return { server, sessions, evals, series };
}

/**
 * The server listens on loopback only. A Host check stops DNS rebinding: a page on another
 * domain that resolves to 127.0.0.1 still sends its own Host header.
 */
function checkHost(req: http.IncomingMessage, server: http.Server): void {
  const host = (req.headers.host ?? "").toLowerCase();
  const addr = server.address();
  const port = addr && typeof addr === "object" ? addr.port : undefined;
  const allowed = ["127.0.0.1", "localhost", "[::1]"].flatMap((h) => (port ? [`${h}:${port}`] : [h]));
  if (!allowed.includes(host)) throw new HttpError(403, "unexpected Host header");
}

function hasBearer(req: http.IncomingMessage, token: string): boolean {
  const auth = req.headers.authorization;
  return !!auth?.startsWith("Bearer ") && safeEqual(auth.slice(7), token);
}

function hasToken(req: http.IncomingMessage, token: string): boolean {
  const auth = req.headers.authorization;
  if (auth?.startsWith("Bearer ") && safeEqual(auth.slice(7), token)) return true;
  for (const part of (req.headers.cookie ?? "").split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === TOKEN_COOKIE && safeEqual(v.join("="), token)) return true;
  }
  return false;
}

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

function checkWriteRequest(req: http.IncomingMessage, contentType: string): void {
  if (req.headers[CSRF_HEADER] !== "1") throw new HttpError(403, `missing ${CSRF_HEADER} header`);
  const origin = req.headers.origin;
  if (origin && origin !== "null") {
    const o = new URL(origin);
    if (o.host.toLowerCase() !== (req.headers.host ?? "").toLowerCase()) throw new HttpError(403, "cross-origin request");
  }
  if (req.method === "DELETE") return;
  if (!(req.headers["content-type"] ?? "").startsWith(contentType)) throw new HttpError(415, `expected ${contentType}`);
}

async function readJson(req: http.IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > 1_000_000) throw new HttpError(413, "request body too large");
    chunks.push(chunk as Buffer);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new HttpError(400, "invalid JSON");
  }
}

function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify(body));
}

async function serveStatic(webDir: string, pathname: string, res: http.ServerResponse): Promise<void> {
  const rel = decodePath(pathname).replace(/^\/+/, "");
  let file = path.resolve(webDir, rel || "index.html");
  if (!file.startsWith(path.resolve(webDir) + path.sep) && file !== path.resolve(webDir)) throw new HttpError(403, "forbidden");
  const st = await stat(file).catch(() => null);
  // Client-side routes fall back to the app shell.
  if (!st || !st.isFile()) file = path.join(webDir, "index.html");
  const body = await readFile(file).catch(() => null);
  if (!body) {
    res.writeHead(503, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Web UI is not built yet: run `npm run build:web`.");
    return;
  }
  const ext = path.extname(file);
  res.writeHead(200, {
    "Content-Type": MIME[ext] ?? "application/octet-stream",
    "Cache-Control": file.includes(`${path.sep}assets${path.sep}`) ? "public, max-age=31536000, immutable" : "no-cache",
    "Content-Security-Policy":
      "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; font-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  });
  res.end(body);
}

export interface MetaPanel {
  id: string;
  name: string;
  scenario: string;
  language: string;
  rounds: { critique: number; early_stop: boolean };
  transport: string;
  moderator: { provider: string; model?: string; fallback?: string };
  anonymousCritique: boolean;
  depth: string;
  participants: { id: string; provider: string; model?: string; role: string; roleTitle: string; roleSummary: string; stance?: string; transport?: string; deep_research?: boolean }[];
}

/** Presets for the setup screen: panels (with their participants), scenarios and roles. */
async function meta(dirs?: ConfigDirs) {
  const panelIds = await listPresets("panels", dirs);
  const panels: MetaPanel[] = [];
  for (const id of panelIds) {
    try {
      const { panel, roles } = await loadPanel(id, dirs);
      panels.push({
        id,
        name: panel.name,
        scenario: panel.scenario,
        language: panel.language,
        rounds: panel.rounds,
        transport: panel.transport,
        moderator: panel.moderator,
        anonymousCritique: panel.anonymous_critique,
        depth: panel.depth,
        participants: panel.participants.map((p) => ({ ...p, roleTitle: roles.get(p.role)?.title ?? p.role, roleSummary: roles.get(p.role)?.summary ?? "" })),
      });
    } catch {
      // A broken user preset should not hide the others.
    }
  }
  const scenarios = [];
  for (const id of await listPresets("scenarios", dirs)) {
    try {
      const s = await loadScenario(id, dirs);
      scenarios.push({
        id: s.id,
        title: s.title,
        description: s.description,
        requiresStances: s.requires_stances ?? [],
        ...(s.early_stop !== undefined ? { earlyStop: s.early_stop } : {}),
        stances: Object.fromEntries(Object.entries(s.stances).map(([k, v]) => [k, v.title])),
      });
    } catch {
      // skip broken
    }
  }
  const roles = [];
  for (const id of await listPresets("roles", dirs)) {
    try {
      const r = await loadRole(id, dirs);
      roles.push({ id, title: r.title, summary: r.summary ?? "", prompt: r.prompt, source: roleSource(id, dirs) });
    } catch {
      // skip broken
    }
  }
  return { panels, scenarios, roles };
}
