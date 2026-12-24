import type { z } from "zod";
import { demoFactory } from "../agents/demo-agent.js";
import { reviewedSelection } from "../project/context.js";
import type { Space } from "../project/spaces.js";
import type { SessionRequest } from "../session/run.js";
import { newSeriesId } from "../session/series.js";
import { type ServerContext, takeDraft } from "./context.js";
import { HttpError } from "./http.js";
import type { NewSessionSchema } from "./schemas.js";

/** Starts what the home screen asked for, now or at a planned time; `kept` are files copied from its upload earlier. */
export async function startSession(ctx: ServerContext, data: z.infer<typeof NewSessionSchema>, kept?: { path: string; label: string }[]): Promise<string> {
  const { sessions, series, spaces, drafts } = ctx;
  const { upload, demo, context, previous: previousIds, space, spaces: contextIds, repeat, ...request } = data;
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
  const uploaded = kept ?? (upload ? await ctx.uploads.entries(upload) : undefined);
  let project: SessionRequest["project"];
  if (context) {
    const draft = takeDraft(drafts, context.draft);
    let selection;
    try {
      selection = reviewedSelection(draft, context.items);
    } catch (e) {
      throw new HttpError(400, (e as Error).message);
    }
    project = { index: draft.index, selection, budgetKb: draft.budgetKb, agentNotes: context.agentNotes ?? draft.agentNotes };
  }
  const seriesId = repeat ? newSeriesId() : undefined;
  const id = await sessions.start({ ...request, uploaded, project, previous, ...(kept ? { unattended: true } : {}), ...(space ? { space } : {}), ...(seriesId ? { series: { id: seriesId } } : {}) }, demo ? { createAgent: demoFactory(1500), ledger: null } : undefined, contexts);
  if (repeat) await series.create(id, repeat, { id: seriesId, contexts: contexts.map((c) => c.id), roots: project ? [project.index.root] : [] });
  if (context) drafts.delete(context.draft);
  return id;
}
