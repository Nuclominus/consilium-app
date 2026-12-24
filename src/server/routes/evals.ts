import { z } from "zod";
import type { RouteRequest, ServerContext } from "../context.js";
import { HttpError, readJson, sendJson } from "../http.js";
import { EvalPlanSchema } from "../schemas.js";

/** Evaluations: question sets with known answers, run through panels and single agents. */
export async function handleEvals(ctx: ServerContext, { req, res, parts }: RouteRequest): Promise<void> {
  const { evals } = ctx;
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
