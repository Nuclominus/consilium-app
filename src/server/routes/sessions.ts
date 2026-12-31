import { z } from "zod";
import { type RouteRequest, type ServerContext } from "../context.js";
import { HttpError, readJson, sendJson } from "../http.js";
import { ask, branch, noteRefused, notRunning } from "./shared.js";
import { ApprovalSchema, BranchSchema, ModelChoiceSchema, NewSessionSchema, NoteSchema, NumberFixSchema, SessionPatchSchema, StopSchema } from "../schemas.js";
import { endsStream } from "../session-types.js";
import { startSession } from "../start-session.js";
import { writeZip } from "../zip.js";

/** /api/sessions: the list, one session and everything done to it. */
export async function handleSessions(ctx: ServerContext, { req, res, url, parts }: RouteRequest): Promise<void> {
  const { opts, sessions, spaces } = ctx;
  // GET /api/sessions, POST /api/sessions
  if (parts.length === 2) {
    if (req.method === "GET") return sendJson(res, 200, (await sessions.list()).filter((s) => !s.evalRun));
    if (req.method === "POST") {
      const body = NewSessionSchema.safeParse(await readJson(req));
      if (!body.success) throw new HttpError(400, z.prettifyError(body.error));
      const id = await startSession(ctx, body.data);
      if (body.data.upload) await ctx.uploads.discard(body.data.upload);
      return sendJson(res, 201, { id });
    }
    throw new HttpError(405, "method not allowed");
  }

  const id = parts[2]!;
  if (!sessions.validId(id)) throw new HttpError(400, "bad session id");

  // GET /api/sessions/:id
  if (parts.length === 3 && req.method === "GET") {
    const s = await sessions.get(id);
    if (!s) throw new HttpError(404, "no such session");
    return sendJson(res, 200, s);
  }

  // PUT /api/sessions/:id {title?, space?, pinned?}: the sidebar's session menu
  if (parts.length === 3 && req.method === "PUT") {
    const body = SessionPatchSchema.safeParse(await readJson(req));
    if (!body.success) throw new HttpError(400, z.prettifyError(body.error));
    const target = body.data.space;
    if (typeof target === "string" && !(await spaces.list()).some((x) => x.id === target)) throw new HttpError(400, "no such space");
    const s = await sessions.update(id, body.data);
    if (!s) throw new HttpError(404, "no such session");
    return sendJson(res, 200, s);
  }

  // DELETE /api/sessions/:id: to the Trash in the desktop app, for good otherwise
  if (parts.length === 3 && req.method === "DELETE") {
    if (!(await sessions.remove(id, opts.trash))) throw new HttpError(404, "no such session");
    return sendJson(res, 200, { removed: true, trashed: !!opts.trash });
  }

  // GET /api/sessions/:id/events?after=N  (server-sent events: a live session, or a question asked after the report)
  if (parts.length === 4 && parts[3] === "events" && req.method === "GET") {
    const after = Number(url.searchParams.get("after") ?? 0) || 0;
    res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-store", Connection: "keep-alive" });
    res.write(": consilium\n\n");
    const unsubscribe = sessions.subscribe(id, after, (e) => {
      res.write(`id: ${e.seq}\ndata: ${JSON.stringify(e)}\n\n`);
      if (endsStream(e.event)) res.end();
    });
    if (!unsubscribe) {
      res.write(`event: end\ndata: {}\n\n`);
      res.end();
      return;
    }
    const ping = setInterval(() => res.write(": ping\n\n"), 20_000);
    const stop = () => {
      clearInterval(ping);
      unsubscribe();
    };
    res.on("close", stop);
    res.on("finish", stop);
    return;
  }

  // POST /api/sessions/:id/context {spaces: [{space, items, agentNotes}]} | {skip: true}: the person approved the context
  if (parts.length === 4 && parts[3] === "context" && req.method === "POST") {
    const body = ApprovalSchema.safeParse(await readJson(req));
    if (!body.success) throw new HttpError(400, z.prettifyError(body.error));
    let result;
    try {
      result = await sessions.approve(id, body.data);
    } catch (e) {
      throw new HttpError(400, (e as Error).message);
    }
    if (result === "not_waiting") throw new HttpError(409, "this session is not waiting for context approval");
    return sendJson(res, 202, { started: true });
  }

  // POST /api/sessions/:id/notes
  if (parts.length === 4 && parts[3] === "notes" && req.method === "POST") {
    const body = NoteSchema.safeParse(await readJson(req));
    if (!body.success) throw new HttpError(400, z.prettifyError(body.error));
    const r = sessions.addNote(id, body.data.text, body.data.to);
    if (r !== "queued") throw r === "too_late" ? noteRefused() : await notRunning(ctx, id);
    return sendJson(res, 202, { queued: true });
  }

  // POST /api/sessions/:id/ask {seat, question}: ask one participant or the moderator after the report
  if (parts.length === 4 && parts[3] === "ask" && req.method === "POST") return sendJson(res, 202, await ask(ctx, id, await readJson(req)));

  // POST /api/sessions/:id/stop {mode: "summarize" | "cancel"}
  if (parts.length === 4 && parts[3] === "stop" && req.method === "POST") {
    const body = StopSchema.safeParse(await readJson(req));
    if (!body.success) throw new HttpError(400, z.prettifyError(body.error));
    if (!sessions.stop(id, body.data.mode)) throw await notRunning(ctx, id);
    return sendJson(res, 202, { stopping: body.data.mode });
  }

  // POST /api/sessions/:id/model {seat, provider, model?} | {seat, skip: true}: the answer to model_needed
  if (parts.length === 4 && parts[3] === "model" && req.method === "POST") {
    const body = ModelChoiceSchema.safeParse(await readJson(req));
    if (!body.success) throw new HttpError(400, z.prettifyError(body.error));
    const { seat, ...choice } = body.data;
    if (!sessions.chooseModel(id, seat, "skip" in choice ? null : choice)) throw new HttpError(409, "this participant is not waiting for another model");
    return sendJson(res, 202, { chosen: true });
  }

  // POST /api/sessions/:id/check-links: open every cited link once and record which ones work
  if (parts.length === 4 && parts[3] === "check-links" && req.method === "POST") {
    const r = await sessions.checkLinks(id);
    if (!r) throw new HttpError(404, "no saved session with sources");
    return sendJson(res, 200, r);
  }

  // POST /api/sessions/:id/resume: continue an interrupted consilium from its last finished round
  if (parts.length === 4 && parts[3] === "resume" && req.method === "POST") {
    const r = await sessions.resume(id);
    if (r === "missing") throw new HttpError(404, "nothing to resume: the session finished or has no checkpoint");
    if (r === "busy") throw new HttpError(409, "the session is already running");
    return sendJson(res, 202, { resumed: true });
  }

  // POST /api/sessions/:id/branch {afterRound, note?, rounds?, participants?, moderator?}: a new session that goes on from that round under a new condition or with another line-up
  if (parts.length === 4 && parts[3] === "branch" && req.method === "POST") {
    const body = BranchSchema.safeParse(await readJson(req));
    if (!body.success) throw new HttpError(400, z.prettifyError(body.error));
    return sendJson(res, 201, await branch(ctx, id, body.data));
  }

  // POST /api/sessions/:id/numbers: the moderator lists the key numbers of a report written without a list (one turn)
  if (parts.length === 4 && parts[3] === "numbers" && req.method === "POST") {
    const r = await sessions.listNumbers(id);
    if (r === "missing") throw new HttpError(404, "no report to check");
    if (r === "busy") throw new HttpError(409, "the session is running or someone is answering in it");
    return sendJson(res, 202, { listing: true });
  }

  // POST /api/sessions/:id/numbers/fix {number, text, to, places} and /numbers/restore: change a number in the report, or undo it
  if (parts.length === 5 && parts[3] === "numbers" && (parts[4] === "fix" || parts[4] === "restore") && req.method === "POST") {
    const body = parts[4] === "fix" ? NumberFixSchema.safeParse(await readJson(req)) : null;
    if (body && !body.success) throw new HttpError(400, z.prettifyError(body.error));
    const r = await sessions.changeNumbers(id, body ? body.data : null);
    if (r === "missing") throw new HttpError(404, "no report to change");
    if (r === "busy") throw new HttpError(409, "the session is running or its report is being written");
    if (r === "stale") throw new HttpError(409, "the report has changed meanwhile; open it again");
    return sendJson(res, 200, { changed: true });
  }

  // POST /api/sessions/:id/regenerate-report: the moderator writes the report again (dev tools only)
  if (parts.length === 4 && parts[3] === "regenerate-report" && req.method === "POST") {
    if (!opts.devTools) throw new HttpError(404, "not found");
    const r = await sessions.regenerateReport(id);
    if (r === "missing") throw new HttpError(404, "no finished discussion to write a report from");
    if (r === "busy") throw new HttpError(409, "the session is running or its report is already being written");
    return sendJson(res, 202, { regenerating: true });
  }

  // GET /api/sessions/:id/research/:name: one Deep Research dossier, for its own window
  if (parts.length === 5 && parts[3] === "research" && req.method === "GET") {
    const d = await sessions.dossier(id, parts[4]!);
    if (!d) throw new HttpError(404, "no such dossier");
    return sendJson(res, 200, d);
  }

  // GET /api/sessions/:id/archive.zip: the whole session folder (transcript, report, materials, dossiers)
  if (parts.length === 4 && parts[3] === "archive.zip" && req.method === "GET") {
    const entries = await sessions.archiveEntries(id);
    if (!entries) throw new HttpError(404, "no such session");
    res.writeHead(200, {
      "Content-Type": "application/zip",
      "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(`${id}.zip`)}`,
    });
    try {
      await writeZip(entries, res);
      res.end();
    } catch (err) {
      // The status line is already sent: cut the download so it is not saved as a whole archive.
      res.destroy(err as Error);
    }
    return;
  }

  // GET /api/sessions/:id/report.md
  if (parts.length === 4 && parts[3] === "report.md" && req.method === "GET") {
    const md = await sessions.reportMarkdown(id);
    if (md === null) throw new HttpError(404, "no report yet");
    res.writeHead(200, {
      "Content-Type": "text/markdown; charset=utf-8",
      "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(`${id}.md`)}`,
    });
    res.end(md);
    return;
  }

  throw new HttpError(404, "not found");
}
