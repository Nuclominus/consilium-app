import path from "node:path";
import { z } from "zod";
import { demoFactory } from "../../agents/demo-agent.js";
import { loadPanel } from "../../config/load.js";
import { peekProject, prepareContext, previewDraft } from "../../project/context.js";
import { ASSET_LIMITS } from "../../project/pack.js";
import { BUDGET_STOPS } from "../../project/spaces.js";
import type { RouteRequest, ServerContext } from "../context.js";
import { HttpError, readJson, sendJson } from "../http.js";
import { ContextSchema, NewSpaceSchema, SpacePatchSchema } from "../schemas.js";

/** GET /api/context/peek?path=: quick facts for the "Project" card (no model call). */
export async function handleContextPeek(ctx: ServerContext, { req, res, url }: RouteRequest): Promise<void> {
  if (req.method !== "GET") throw new HttpError(405, "method not allowed");
  const dir = url.searchParams.get("path") ?? "";
  if (!path.isAbsolute(dir)) throw new HttpError(400, "project folder must be an absolute path");
  return sendJson(res, 200, await peekProject(dir).catch((e: Error) => {
    throw new HttpError(400, e.message);
  }));
}

/** POST /api/context/prepare: index the project and let the librarian (the moderator) choose. */
export async function handleContextPrepare(ctx: ServerContext, { req, res }: RouteRequest): Promise<void> {
  const { opts, drafts } = ctx;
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

/** GET /api/spaces; POST /api/spaces {path, name}; PUT|DELETE /api/spaces/:id */
export async function handleSpaces(ctx: ServerContext, { req, res, parts }: RouteRequest): Promise<void> {
  const { spaces } = ctx;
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
