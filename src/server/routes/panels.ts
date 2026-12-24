import { z } from "zod";
import { BUILTIN_DIR, USER_DIR } from "../../config/load.js";
import { createPanel, deletePanel, importPanel, updatePanel } from "../../config/panels.js";
import type { RouteRequest, ServerContext } from "../context.js";
import { HttpError, readJson, sendJson } from "../http.js";
import { NewPanelSchema, PanelBodySchema, PanelImportSchema } from "../schemas.js";

/** POST /api/panels, POST /api/panels/import {yaml}, PUT|DELETE /api/panels/:id: the person's own panels. */
export async function handlePanels({ opts, sessions }: ServerContext, { req, res, parts }: RouteRequest): Promise<void> {
  const dirs = opts.configDirs ?? { builtin: BUILTIN_DIR, user: USER_DIR };
  const read = async <T>(schema: z.ZodType<T>): Promise<T> => {
    const body = schema.safeParse(await readJson(req));
    if (!body.success) throw new HttpError(400, z.prettifyError(body.error));
    return body.data;
  };
  // Runs are counted by the panel's id, so a new panel must not get the id of a deleted one.
  const taken = async () => (await sessions.list()).flatMap((s) => (s.panelId ? [s.panelId] : []));

  if (parts.length === 2 && req.method === "POST") {
    const { from, ...edit } = await read(NewPanelSchema);
    return sendJson(res, 201, { id: await createPanel(edit, { from, taken: await taken() }, dirs) });
  }
  if (parts.length === 3 && parts[2] === "import" && req.method === "POST") {
    const { yaml } = await read(PanelImportSchema);
    return sendJson(res, 201, await importPanel(yaml, { taken: await taken() }, dirs));
  }
  const id = parts[2];
  if (parts.length === 3 && id && req.method === "PUT") {
    await updatePanel(id, await read(PanelBodySchema), dirs);
    return sendJson(res, 200, { id });
  }
  if (parts.length === 3 && id && req.method === "DELETE") {
    await deletePanel(id, dirs);
    return sendJson(res, 200, { id, removed: true });
  }
  throw new HttpError(405, "method not allowed");
}
