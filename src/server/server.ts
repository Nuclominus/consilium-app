import http from "node:http";
import path from "node:path";
import { connections as defaultConnections } from "../agents/connections.js";
import { ConfigError } from "../config/load.js";
import { EvalError, EvalManager } from "../eval/runner.js";
import { SpaceError, SpaceStore } from "../project/spaces.js";
import { RefusedFilesError } from "../materials/materials.js";
import { type ServerContext, type ServerOptions, unreadableConnections } from "./context.js";
import { DecisionError, DecisionManager } from "./decisions.js";
import { checkHost, checkWriteRequest, decodePath, hasBearer, hasToken, HttpError, parseUrl, safeEqual, sendJson, TOKEN_COOKIE } from "./http.js";
import { PastRuns } from "./forecast.js";
import { limitsReader } from "./limits.js";
import { meta } from "./meta.js";
import { defaultWebDir } from "./paths.js";
import { PlannedLaunches } from "./planned.js";
import { handleAgent } from "./routes/agent.js";
import { handleContextPeek, handleContextPrepare, handleSpaces } from "./routes/context.js";
import { handleDecisions } from "./routes/decisions.js";
import { handleEvals } from "./routes/evals.js";
import { handleForecast, handlePlanned } from "./routes/forecast.js";
import { handlePanels } from "./routes/panels.js";
import { handleSeries } from "./routes/series.js";
import { handleSessions } from "./routes/sessions.js";
import { handleConnections, handleModels, handleRoles, handleSetup, handleUploads, handleUsage } from "./routes/setup.js";
import { SeriesError, SeriesManager } from "./series.js";
import { SessionBusyError, SessionManager } from "./sessions.js";
import { startSession } from "./start-session.js";
import { serveStatic } from "./static.js";
import { UploadError, UploadStore } from "./uploads.js";
import { LEDGER } from "../session/run.js";
import { readSettings, SETTINGS_FILE } from "../setup/setup.js";
import { appVersion } from "../version.js";

export type { ServerOptions } from "./context.js";
export { CSRF_HEADER } from "./http.js";
export type { MetaPanel } from "./meta.js";
export { defaultWebDir, mcpBridgePath } from "./paths.js";

export function createConsiliumServer(opts: ServerOptions): { server: http.Server; sessions: SessionManager; evals: EvalManager; series: SeriesManager; decisions: DecisionManager; /** Dev builds only. */ planned?: PlannedLaunches } {
  const sessions = new SessionManager({ sessionsDir: opts.sessionsDir, createAgent: opts.createAgent, ledger: opts.ledger, configDirs: opts.configDirs, limits: () => currentLimits(true) });
  const store = opts.connections ?? defaultConnections;
  const webDir = opts.webDir ?? defaultWebDir();
  const ledger = opts.ledger === undefined ? LEDGER : opts.ledger;
  const evals = new EvalManager({ sessions, createAgent: opts.createAgent, configDirs: opts.configDirs, ledger });
  const uploads = new UploadStore(path.join(opts.sessionsDir, ".uploads"));
  void uploads.clean().catch(() => {});
  const settingsFile = opts.settingsFile ?? SETTINGS_FILE;
  const currentLimits = limitsReader({ sessions: () => sessions, liveLimits: opts.liveLimits });

  const spaces = new SpaceStore(opts.spacesFile);
  const series = new SeriesManager({
    sessions,
    file: opts.seriesFile ?? path.join(opts.sessionsDir, ".schedules.json"),
    limits: () => currentLimits(true),
    spaces: () => spaces.list(),
    devTools: opts.devTools,
  });
  const decisions = new DecisionManager({ sessions, file: opts.decisionsFile ?? path.join(opts.sessionsDir, ".decisions.json") });
  const ctx: ServerContext = { opts, sessions, evals, series, decisions, spaces, store, settingsFile, ledger, uploads, drafts: new Map(), currentLimits };
  // The launch forecast and what comes with it exist only in dev builds.
  const dev = opts.devTools
    ? {
        pastRuns: new PastRuns(sessions),
        planned: new PlannedLaunches({ dir: opts.plannedDir ?? path.join(opts.sessionsDir, ".planned"), launch: (request, uploaded) => startSession(ctx, request, uploaded), uploads: (id) => ctx.uploads.entries(id) }),
      }
    : null;

  const server = http.createServer((req, res) => {
    handle(req, res).catch((err: unknown) => {
      const status = err instanceof SessionBusyError ? 409 : err instanceof HttpError || err instanceof UploadError || err instanceof SpaceError || err instanceof EvalError || err instanceof SeriesError || err instanceof DecisionError ? err.status : err instanceof ConfigError || err instanceof RefusedFilesError ? 400 : 500;
      const message = err instanceof Error ? err.message : String(err);
      if (!res.headersSent) sendJson(res, status, { error: message });
      else res.end();
    });
  });

  server.on("close", () => void ctx.uploads.close().catch(() => {}));

  async function handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    checkHost(req, server);
    const url = parseUrl(req.url ?? "/");
    if (opts.agentToken && hasBearer(req, opts.agentToken)) {
      res.setHeader("X-Content-Type-Options", "nosniff");
      return handleAgent(ctx, { req, res, url, parts: url.pathname.split("/").filter(Boolean).map(decodePath) });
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

    const route = { req, res, url, parts };
    if (parts[0] !== "api") return serveStatic(webDir, url.pathname, res);
    const isFileBody = req.method === "PUT" && parts[1] === "uploads";
    if (req.method !== "GET" && req.method !== "HEAD") checkWriteRequest(req, isFileBody ? "application/octet-stream" : "application/json");

    // GET /api/meta
    if (req.method === "GET" && parts.length === 2 && parts[1] === "meta") return sendJson(res, 200, { ...(await meta(opts.configDirs)), version: appVersion(), devTools: !!opts.devTools, ...(dev ? { forecast: (await readSettings(settingsFile)).forecast === true } : {}), ...(await unreadableConnections(store)) });
    if (req.method === "GET" && parts.length === 2 && parts[1] === "usage") return handleUsage(ctx, route);
    // GET /api/search?q=...: the query in the questions and reports of all sessions
    if (req.method === "GET" && parts.length === 2 && parts[1] === "search") return sendJson(res, 200, await sessions.search(url.searchParams.get("q") ?? ""));
    if (parts[1] === "uploads") return handleUploads(ctx, route);
    if (parts[1] === "models" && parts.length === 2 && req.method === "GET") return handleModels(ctx, route);
    if (parts[1] === "connections" && parts.length === 3) return handleConnections(ctx, route);
    if (parts[1] === "setup" && parts.length === 2) return handleSetup(ctx, route);
    if (parts[1] === "context" && parts[2] === "peek" && parts.length === 3) return handleContextPeek(ctx, route);
    if (parts[1] === "context" && parts[2] === "prepare" && parts.length === 3) return handleContextPrepare(ctx, route);
    if (parts[1] === "spaces") return handleSpaces(ctx, route);
    if (parts[1] === "roles" && parts.length === 3) return handleRoles(ctx, route);
    if (parts[1] === "panels") return handlePanels(ctx, route);
    if (parts[1] === "evals" && opts.devTools) return handleEvals(ctx, route);
    if (parts[1] === "forecast" && dev) return handleForecast(ctx, dev.pastRuns, route);
    if (parts[1] === "planned" && dev) return handlePlanned(ctx, dev.planned, route);
    if (parts[1] === "series") return handleSeries(ctx, route);
    if (parts[1] === "decisions") return handleDecisions(ctx, route);
    if (parts[1] === "sessions") return handleSessions(ctx, route);
    throw new HttpError(404, "not found");
  }

  return { server, sessions, evals, series, decisions, ...(dev ? { planned: dev.planned } : {}) };
}
