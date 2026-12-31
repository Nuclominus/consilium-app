import { z } from "zod";
import type { BranchRequest } from "../../session/branch.js";
import type { ServerContext } from "../context.js";
import { HttpError } from "../http.js";
import { AskSchema } from "../schemas.js";

/** Turns a refused note into the HTTP answer. */
export function noteRefused(): HttpError {
  return new HttpError(409, "the moderator is already writing the report; the note would not be read");
}

export async function ask(ctx: ServerContext, id: string, raw: unknown): Promise<{ id: string; seat: string }> {
  const { sessions } = ctx;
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

/** Starts a "what if" branch; `requestedBy` names the outside agent that asked for it. */
export async function branch({ sessions }: ServerContext, id: string, request: BranchRequest, requestedBy?: string): Promise<{ id: string }> {
  const r = await sessions.branch(id, request, requestedBy);
  if (r === "missing") throw new HttpError(404, "no finished consilium to branch from");
  if (r === "no_round") throw new HttpError(400, "the consilium has no such round");
  if (r === "too_few") throw new HttpError(409, "fewer than 2 participants were left after that round");
  if (r === "busy") throw new HttpError(409, "the session is running or its report is being written");
  return r;
}

export async function notRunning(ctx: ServerContext, id: string): Promise<HttpError> {
  const { sessions } = ctx;
  const elsewhere = sessions.validId(id) && (await sessions.get(id))?.elsewhere;
  return new HttpError(409, elsewhere ? "another Consilium process runs this session; it cannot be controlled from here" : "session is not running");
}
