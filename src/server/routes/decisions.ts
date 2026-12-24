import { z } from "zod";
import type { RouteRequest, ServerContext } from "../context.js";
import { HttpError, readJson, sendJson } from "../http.js";
import { DecisionPatchSchema, NewDecisionSchema, PostponeSchema } from "../schemas.js";

/** The decision journal: what the person decided after a report, and whether it came true. */
export async function handleDecisions(ctx: ServerContext, { req, res, parts }: RouteRequest): Promise<void> {
  const { decisions } = ctx;
  const read = async <T>(schema: z.ZodType<T>): Promise<T> => {
    const body = schema.safeParse(await readJson(req));
    if (!body.success) throw new HttpError(400, z.prettifyError(body.error));
    return body.data;
  };
  // GET /api/decisions; POST /api/decisions
  if (parts.length === 2 && req.method === "GET") return sendJson(res, 200, await decisions.list());
  if (parts.length === 2 && req.method === "POST") return sendJson(res, 201, await decisions.create(await read(NewDecisionSchema)));
  // PUT, DELETE /api/decisions/:id; POST /api/decisions/:id/postpone {outcome?}
  const id = parts[2]!;
  if (parts.length === 3 && req.method === "PUT") return sendJson(res, 200, await decisions.update(id, await read(DecisionPatchSchema)));
  if (parts.length === 3 && req.method === "DELETE") return sendJson(res, 200, { removed: await decisions.remove(id) });
  if (parts.length === 4 && parts[3] === "postpone" && req.method === "POST") return sendJson(res, 200, await decisions.postpone(id, (await read(PostponeSchema)).outcome));
  throw new HttpError(404, "not found");
}
