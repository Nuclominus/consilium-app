import { mkdir } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import type { ProviderId } from "../../agents/providers.js";
import { BUILTIN_DIR, deleteUserRole, presetSource, saveUserRole, USER_DIR } from "../../config/load.js";
import { type RouteRequest, type ServerContext, unreadableConnections } from "../context.js";
import { HttpError, readJson, sendJson } from "../http.js";
import { mcpBridgePath } from "../paths.js";
import { ConnectionSchema, RoleBodySchema, SetupSchema } from "../schemas.js";
import { UploadStore } from "../uploads.js";
import { expireWindows } from "../usage.js";
import { ALL_PROVIDERS, checkAgents, clearModelsCache, listModels, nodeVersion, readSettings, verifyKey, writeSettings } from "../../setup/setup.js";
import { summarizeLedger } from "../../usage/ledger.js";

/** GET /api/usage */
export async function handleUsage(ctx: ServerContext, { res }: RouteRequest): Promise<void> {
  const { ledger, currentLimits } = ctx;
  const month = new Date().toISOString().slice(0, 7);
  const rows = ledger ? await summarizeLedger(ledger, month) : [];
  // Gemini (agy) and GPT (codex) are asked directly; Claude reports its limits during a session.
  const rateLimits = await currentLimits();
  return sendJson(res, 200, { month, providers: rows, rateLimits: rateLimits.map((l) => expireWindows(l)) });
}

/** POST /api/uploads; PUT|DELETE /api/uploads/:id?path=relative/path */
export async function handleUploads(ctx: ServerContext, { req, res, url, parts }: RouteRequest): Promise<void> {
  if (parts.length === 2 && req.method === "POST") return sendJson(res, 201, { id: await ctx.uploads.create() });
  const rel = url.searchParams.get("path") ?? "";
  if (parts.length === 3 && req.method === "PUT") return sendJson(res, 200, { bytes: await ctx.uploads.put(parts[2]!, rel, req) });
  if (parts.length === 3 && req.method === "DELETE") {
    await ctx.uploads.remove(parts[2]!, rel);
    return sendJson(res, 200, { removed: true });
  }
  throw new HttpError(405, "method not allowed");
}

/** GET /api/models?provider=gemini: models the agent offers over ACP (opens a session, no prompt) */
export async function handleModels(ctx: ServerContext, { res, url }: RouteRequest): Promise<void> {
  const { opts, store } = ctx;
  const provider = url.searchParams.get("provider") ?? "";
  if (!(ALL_PROVIDERS as string[]).includes(provider)) throw new HttpError(400, "unknown provider");
  return sendJson(res, 200, await (opts.listModels ?? ((p: ProviderId) => listModels(p, store)))(provider as ProviderId));
}

/** PUT /api/connections/claude {mode?, key?, removeKey?}: subscription or API key per provider. The key itself is never sent back; GET /api/setup reports only its source and last 4 characters. */
export async function handleConnections(ctx: ServerContext, { req, res, parts }: RouteRequest): Promise<void> {
  const { store } = ctx;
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

/** GET /api/setup?check=login&only=gemini; POST /api/setup {onboarded, sessionsDir} */
export async function handleSetup(ctx: ServerContext, { req, res, url }: RouteRequest): Promise<void> {
  const { opts, sessions, evals, store, settingsFile } = ctx;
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
      ...(await unreadableConnections(store)),
    });
  }
  if (req.method === "POST") {
    const body = SetupSchema.safeParse(await readJson(req));
    if (!body.success) throw new HttpError(400, z.prettifyError(body.error));
    const { onboarded, sessionsDir, allowAgents, forecast } = body.data;
    if (sessionsDir !== undefined) {
      if (!opts.sessionsDirChangeable) throw new HttpError(403, "the sessions folder is fixed for this server");
      if (!path.isAbsolute(sessionsDir)) throw new HttpError(400, "sessions folder must be an absolute path");
      if (evals.activeId) throw new HttpError(409, "an evaluation is running; pause it before moving the sessions folder");
      await mkdir(sessionsDir, { recursive: true });
      sessions.setSessionsDir(sessionsDir);
      void ctx.uploads.close().catch(() => {});
      ctx.uploads = new UploadStore(path.join(sessionsDir, ".uploads"));
      void ctx.uploads.clean().catch(() => {});
    }
    const saved = await writeSettings(
      { ...(onboarded !== undefined ? { onboarded } : {}), ...(sessionsDir ? { sessionsDir } : {}), ...(allowAgents !== undefined ? { allowAgents } : {}), ...(opts.devTools && forecast !== undefined ? { forecast } : {}) },
      settingsFile,
    );
    return sendJson(res, 200, { onboarded: saved.onboarded === true, sessionsDir: sessions.sessionsDir, allowAgents: saved.allowAgents === true });
  }
  throw new HttpError(405, "method not allowed");
}

/** PUT /api/roles/:id {title, summary, prompt}: save to the user folder; DELETE removes the user's file. */
export async function handleRoles(ctx: ServerContext, { req, res, parts }: RouteRequest): Promise<void> {
  const { opts } = ctx;
  const roleId = parts[2]!;
  const dirs = opts.configDirs ?? { builtin: BUILTIN_DIR, user: USER_DIR };
  if (req.method === "PUT") {
    const body = RoleBodySchema.safeParse(await readJson(req));
    if (!body.success) throw new HttpError(400, z.prettifyError(body.error));
    await saveUserRole({ id: roleId, ...body.data }, dirs);
    return sendJson(res, 200, { id: roleId, source: presetSource("roles", roleId, dirs) });
  }
  if (req.method === "DELETE") {
    await deleteUserRole(roleId, dirs);
    return sendJson(res, 200, { id: roleId, removed: true });
  }
  throw new HttpError(405, "method not allowed");
}
