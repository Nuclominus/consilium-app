import { z } from "zod";
import type { RouteRequest, ServerContext } from "../context.js";
import { HttpError, readJson, sendJson } from "../http.js";
import { NewSeriesSchema, SeriesPatchSchema } from "../schemas.js";

/** Recurring consiliums: one question asked again on a schedule. */
export async function handleSeries(ctx: ServerContext, { req, res, parts }: RouteRequest): Promise<void> {
  const { series } = ctx;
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
