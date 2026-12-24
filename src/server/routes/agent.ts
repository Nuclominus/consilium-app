import { realpath } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import { demoFactory } from "../../agents/demo-agent.js";
import { listPresets } from "../../config/load.js";
import { itemBytes } from "../../project/context.js";
import { indexProject, isAgentPath, kb } from "../../project/indexer.js";
import { DEFAULT_BUDGET_KB, isAsset } from "../../project/pack.js";
import type { PackItem } from "../../project/selection.js";
import type { Space } from "../../project/spaces.js";
import type { RouteRequest, ServerContext } from "../context.js";
import { checkWriteRequest, HttpError, readJson, sendJson } from "../http.js";
import { meta } from "../meta.js";
import { ask, noteRefused, notRunning } from "./shared.js";
import { AgentSessionSchema, NewSpaceSchema, NoteSchema, StopSchema } from "../schemas.js";
import { readSettings } from "../../setup/setup.js";

/**
 * The outside-agent API behind `consilium mcp`. It can start a consilium, read the status and
 * report of sessions that agents started, and stop them; nothing else in the app.
 */
export async function handleAgent(ctx: ServerContext, { req, res, parts }: RouteRequest): Promise<void> {
  const { opts, sessions, spaces, settingsFile } = ctx;
  if (parts[0] !== "api" || parts[1] !== "agent") throw new HttpError(404, "not found");
  if ((await readSettings(settingsFile)).allowAgents !== true)
    throw new HttpError(403, "Consilium does not accept agents yet: ask the person to turn on “Allow agents to start a consilium” («Дозволити запуск агентами» in the Ukrainian interface) in the app's settings");
  if (req.method !== "GET" && req.method !== "HEAD") checkWriteRequest(req, "application/json");

  // GET /api/agent/options
  if (parts.length === 3 && parts[2] === "options" && req.method === "GET") {
    const m = await meta(opts.configDirs);
    return sendJson(res, 200, {
      scenarios: m.scenarios.map((x) => ({ id: x.id, title: x.title, description: x.description })),
      panels: m.panels.map((p) => ({
        id: p.id,
        name: p.name,
        scenario: p.scenario,
        depth: p.depth,
        participants: p.participants.map((x) => `${x.roleTitle} (${x.provider})`),
        moderator: p.moderator.provider,
      })),
      depths: ["fast", "standard", "deep"],
      spaces: (await spaces.list()).map((x) => ({ id: x.id, name: x.name, path: x.path })),
      defaultPanel: "expert",
    });
  }

  // POST /api/agent/spaces {path, name?}: add a project as a space (or return the one it already is)
  if (parts.length === 3 && parts[2] === "spaces" && req.method === "POST") {
    const body = NewSpaceSchema.safeParse(await readJson(req));
    if (!body.success) throw new HttpError(400, z.prettifyError(body.error));
    const dir = path.resolve(body.data.path);
    if (dir === path.parse(dir).root || dir === path.resolve(os.homedir()))
      throw new HttpError(400, "a space is one project folder, not the disk root or the home folder");
    const before = await spaces.list();
    const space = await spaces.add({ ...body.data, path: dir });
    const created = !before.some((x) => x.id === space.id);
    if (created) opts.onAgentChange?.();
    return sendJson(res, created ? 201 : 200, { created, space: { id: space.id, name: space.name, path: space.path } });
  }

  // POST /api/agent/sessions
  if (parts.length === 3 && parts[2] === "sessions" && req.method === "POST") {
    const body = AgentSessionSchema.safeParse(await readJson(req));
    if (!body.success) throw new HttpError(400, z.prettifyError(body.error));
    const { space: spaceRef, client, demo, panel, context, cwd, moderatorBrief, ...request } = body.data;
    if (context && spaceRef) throw new HttpError(400, "pass either space (the app's librarian picks context, the person reviews it) or context (you pick it), not both");
    const project = context ? await agentPack(ctx, context) : undefined;
    let space: Space | undefined;
    if (spaceRef) {
      const known = await spaces.list();
      const want = path.isAbsolute(spaceRef) ? path.resolve(spaceRef) : null;
      space =
        known.find((x) => x.id === spaceRef) ??
        known.find((x) => x.name.toLowerCase() === spaceRef.toLowerCase()) ??
        (want ? await spaceForPath(ctx, want) : undefined);
      if (!space)
        throw new HttpError(400, `no such space: ${spaceRef}. Known spaces: ${known.map((x) => `${x.name} (${x.path})`).join(", ") || "none"}. The person adds spaces in the app.`);
    }
    // The chat belongs to the project it came from: the agent's own context, else its working
    // folder, else the files it passed. This only groups the chat; no librarian runs for it.
    const home = space?.id ?? project?.space ?? (await firstSpace(ctx, [cwd, ...(request.files ?? [])]));
    const requestedBy = client ?? "agent";
    // A scenario with stances (debate) needs its own line-up: the panel of the same name, if any.
    const panelId = panel ?? (request.scenario && (await listPresets("panels", opts.configDirs)).includes(request.scenario) ? request.scenario : "expert");
    const id = await sessions.start(
      { ...request, panel: panelId, requestedBy, ...(project ? { project: project.pack } : {}), ...(home ? { space: home } : {}) },
      demo ? { createAgent: demoFactory(1500), ledger: null } : undefined,
      space ? [space] : undefined,
    );
    if (moderatorBrief) sessions.addNote(id, moderatorBrief, "moderator");
    opts.onAgentStart?.({ id, question: request.question, requestedBy });
    return sendJson(res, 201, await agentStatus(ctx, id));
  }

  // GET /api/agent/sessions/:id; POST /api/agent/sessions/:id/stop {mode}
  if (parts[2] === "sessions" && parts.length >= 4) {
    const id = parts[3]!;
    if (!sessions.validId(id)) throw new HttpError(400, "bad session id");
    const status = await agentStatus(ctx, id);
    if (parts.length === 4 && req.method === "GET") return sendJson(res, 200, status);
    if (parts.length === 5 && parts[4] === "stop" && req.method === "POST") {
      const body = StopSchema.safeParse(await readJson(req));
      if (!body.success) throw new HttpError(400, z.prettifyError(body.error));
      if (!sessions.stop(id, body.data.mode)) throw await notRunning(ctx, id);
      return sendJson(res, 202, { stopping: body.data.mode });
    }
    // POST /api/agent/sessions/:id/ask {seat, question}
    if (parts.length === 5 && parts[4] === "ask" && req.method === "POST") return sendJson(res, 202, await ask(ctx, id, await readJson(req)));
    // POST /api/agent/sessions/:id/notes {text, to}
    if (parts.length === 5 && parts[4] === "notes" && req.method === "POST") {
      const body = NoteSchema.safeParse(await readJson(req));
      if (!body.success) throw new HttpError(400, z.prettifyError(body.error));
      const to = body.data.to ?? "all";
      const r = sessions.addNote(id, body.data.text, to);
      if (r !== "queued") throw r === "too_late" ? noteRefused() : await notRunning(ctx, id);
      return sendJson(res, 202, { queued: true, to });
    }
  }
  throw new HttpError(404, "not found");
}

/**
 * Builds the shared pack from the agent's own choice of files: the same checks as the review
 * screen (in the index, no agent files, valid ranges), plus the text budget, all reported at once.
 */
async function agentPack(ctx: ServerContext, c: NonNullable<z.infer<typeof AgentSessionSchema>["context"]>) {
  if (!path.isAbsolute(c.project)) throw new HttpError(400, "context.project must be an absolute path");
  const index = await indexProject(c.project).catch((e: Error) => {
    throw new HttpError(400, `cannot read the project: ${e.message}`);
  });
  const known = new Set(index.files.map((f) => f.path));
  const budgetKb = c.budgetKb ?? DEFAULT_BUDGET_KB;
  const problems: string[] = [];
  const items: PackItem[] = [];
  for (const it of c.items) {
    const rel = (path.isAbsolute(it.path) ? path.relative(index.root, it.path) : it.path).split(path.sep).join("/").replace(/^\.\//, "");
    if (!rel.startsWith("../") && isAgentPath(rel)) problems.push(`${it.path}: agent instruction files (CLAUDE.md, AGENTS.md, .claude/...) are left out so every participant starts equal`);
    else if (rel.startsWith("../") || !known.has(rel))
      problems.push(`${it.path}: not in the project (outside it, missing, ignored by .gitignore, a build folder, or looks like a secret such as .env or a key)`);
    else if (it.lines && isAsset(rel)) problems.push(`${it.path}: line ranges do not apply to images and PDFs`);
    else if (it.lines && it.lines.to < it.lines.from) problems.push(`${it.path}: bad line range ${it.lines.from}-${it.lines.to}`);
    else items.push({ path: rel, ...(it.lines ? { lines: it.lines } : {}), reason: it.reason, by: "agent" });
  }
  if (problems.length) throw new HttpError(400, `context not accepted:\n${problems.map((p) => `- ${p}`).join("\n")}`);
  const sizes = await Promise.all(items.map(async (i) => ({ i, bytes: isAsset(i.path) ? 0 : await itemBytes(index.root, i) })));
  const total = sizes.reduce((a, s) => a + s.bytes, 0);
  if (total > budgetKb * 1024) {
    const biggest = [...sizes].sort((a, b) => b.bytes - a.bytes).slice(0, 10);
    throw new HttpError(
      400,
      `context is ${kb(total)}, over the ${budgetKb} KB budget. Narrow it with line ranges or fewer files, or raise budgetKb (up to 2048; above 512 every seat needs a ~1M-token context window). Largest items:\n${biggest.map((s) => `- ${s.i.path}${s.i.lines ? `:${s.i.lines.from}-${s.i.lines.to}` : ""} ${kb(s.bytes)}`).join("\n")}`,
    );
  }
  const space = await spaceForPath(ctx, c.project);
  return {
    pack: { index, selection: { items, summary: c.summary ?? "", notIncluded: [], by: "agent" as const }, budgetKb, assets: items.some((i) => isAsset(i.path)) },
    space: space?.id,
  };
}

/** The space whose project folder holds `p` (the innermost one), comparing real paths. */
async function spaceForPath(ctx: ServerContext, p: string): Promise<Space | undefined> {
  const { spaces } = ctx;
  const real = async (x: string) => path.resolve(await realpath(x).catch(() => x));
  const want = await real(p);
  let best: Space | undefined;
  for (const s of await spaces.list()) {
    const root = await real(s.path);
    if ((want === root || want.startsWith(root + path.sep)) && (!best || root.length > best.path.length)) best = { ...s, path: root };
  }
  return best;
}

async function firstSpace(ctx: ServerContext, paths: (string | undefined)[]): Promise<string | undefined> {
  for (const p of paths) {
    if (!p || !path.isAbsolute(p)) continue;
    const s = await spaceForPath(ctx, p);
    if (s) return s.id;
  }
  return undefined;
}

/** Status of a session an agent started; other chats stay private to the person. */
async function agentStatus(ctx: ServerContext, id: string) {
  const { sessions } = ctx;
  const s = await sessions.get(id);
  if (!s || !s.requestedBy) throw new HttpError(404, "no such session started by an agent");
  const reportFile = s.reportMd ? path.join(sessions.sessionsDir, id, "report.md") : undefined;
  const start = s.events.find((e) => e.event.type === "starting")?.event;
  const roleOf = (id: string) => {
    const seat = start?.type === "starting" ? start.seats.find((x) => x.id === id) : undefined;
    return seat ? `${seat.role.title}${seat.stance ? `, ${seat.stance}` : ""}` : id;
  };
  const followUps = new Map<string, { id: string; seat: string; question: string; status: "answering" | "answered" | "failed"; answer?: string; error?: string }>();
  for (const { event: e } of s.events) {
    if (e.type === "followup_asked") followUps.set(e.id, { id: e.id, seat: e.seat, question: e.question, status: "answering" });
    else if (e.type === "followup_answered") Object.assign(followUps.get(e.id) ?? {}, { status: "answered", answer: e.text });
    else if (e.type === "followup_failed") Object.assign(followUps.get(e.id) ?? {}, { status: "failed", error: e.error });
  }
  const failed = [...s.events].reverse().find((e) => e.event.type === "failed");
  return {
    id,
    status: s.resumable ? "interrupted" : s.status,
    ...(s.title ? { title: s.title } : {}),
    question: s.question,
    scenario: s.scenario,
    startedAt: s.startedAt,
    ...(s.finishedAt ? { finishedAt: s.finishedAt } : {}),
    ...(s.status === "review" ? { waitingFor: "the person to approve the project context in the Consilium app" } : {}),
    ...(failed && failed.event.type === "failed" ? { error: failed.event.error } : {}),
    link: `consilium://session/${encodeURIComponent(id)}/report`,
    ...(reportFile ? { reportFile } : {}),
    report: s.status === "done" || s.status === "stopped" ? s.report : null,
    ...(s.askable?.length ? { participants: s.askable.map((seat) => ({ seat, role: roleOf(seat) })) } : {}),
    ...(followUps.size ? { followUps: [...followUps.values()] } : {}),
  };
}
