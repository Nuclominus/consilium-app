import { z } from "zod";
import { ALL_PROVIDERS } from "../../setup/setup.js";
import type { RouteRequest, ServerContext } from "../context.js";
import type { PastRuns } from "../forecast.js";
import { HttpError, readJson, sendJson } from "../http.js";
import type { PlannedLaunches } from "../planned.js";
import { PlannedSchema } from "../schemas.js";

/** GET /api/forecast: how long past runs took; ?limits=1 adds what they used and the providers that have no subscription limit. */
export async function handleForecast(ctx: ServerContext, pastRuns: PastRuns, { req, res, url, parts }: RouteRequest): Promise<void> {
  if (parts.length !== 2 || req.method !== "GET") throw new HttpError(404, "not found");
  if (url.searchParams.get("limits") !== "1") return sendJson(res, 200, { runs: await pastRuns.list(false) });
  const modes = await Promise.all(ALL_PROVIDERS.map((p) => ctx.store.mode(p)));
  return sendJson(res, 200, { runs: await pastRuns.list(true), apiKey: ALL_PROVIDERS.filter((_, i) => modes[i] === "api") });
}

/** GET /api/planned; POST /api/planned {at, request}; DELETE /api/planned/:id */
export async function handlePlanned(ctx: ServerContext, planned: PlannedLaunches, { req, res, parts }: RouteRequest): Promise<void> {
  if (parts.length === 2 && req.method === "GET") return sendJson(res, 200, await planned.list());
  if (parts.length === 2 && req.method === "POST") {
    const body = PlannedSchema.safeParse(await readJson(req));
    if (!body.success) throw new HttpError(400, z.prettifyError(body.error));
    if (body.data.request.repeat) ctx.series.checkSchedule(body.data.request.repeat);
    return sendJson(res, 201, await planned.add(body.data.at, body.data.request));
  }
  if (parts.length === 3 && req.method === "DELETE") {
    if (!(await planned.cancel(parts[2]!))) throw new HttpError(404, "no such planned launch; it may have started already");
    return sendJson(res, 200, { removed: true });
  }
  throw new HttpError(404, "not found");
}
