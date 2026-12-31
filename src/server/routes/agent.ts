import { realpath } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { demoFactory } from "../../agents/demo-agent.js";
import { listPresets } from "../../config/load.js";
import type { ParticipantSpec } from "../../config/schema.js";
import { itemBytes } from "../../project/context.js";
import { chatGuard, isProjectDir, isSecretFile, type LeftOut } from "../../materials/materials.js";
import { indexProject, isAgentPath, kb } from "../../project/indexer.js";
import { DEFAULT_BUDGET_KB, isAsset } from "../../project/pack.js";
import type { PackItem } from "../../project/selection.js";
import type { Space } from "../../project/spaces.js";
import type { RouteRequest, ServerContext } from "../context.js";
import { checkWriteRequest, HttpError, readJson, sendJson } from "../http.js";
import { agentLimits, agentList, agentOptions, agentSearch, agentStatus, startedByAgent } from "../agent-view.js";
import { ask, branch, noteRefused, notRunning } from "./shared.js";
import { AgentBranchSchema, AgentListSchema, AgentSearchSchema, AgentSessionSchema, NewSpaceSchema, NoteSchema, StopSchema } from "../schemas.js";
import { readSettings } from "../../setup/setup.js";

const NOT_A_PROJECT = "not the disk root, the home folder, a place where programs keep sign-ins (hidden folders in the home folder, ~/Library) or the sessions Consilium keeps";

/**
 * The outside-agent API behind `consilium mcp`. It can start consiliums, and read, search,
 * branch and stop those that agents started; the person's own chats stay closed to it.
 */
export async function handleAgent(ctx: ServerContext, { req, res, url, parts }: RouteRequest): Promise<void> {
  const { opts, sessions, spaces, settingsFile } = ctx;
  if (parts[0] !== "api" || parts[1] !== "agent") throw new HttpError(404, "not found");
  if ((await readSettings(settingsFile)).allowAgents !== true)
    throw new HttpError(403, "Consilium does not accept agents yet: ask the person to turn on “Allow agents to start a consilium” («Дозволити запуск агентами» in the Ukrainian interface) in the app's settings");
  if (req.method !== "GET" && req.method !== "HEAD") checkWriteRequest(req, "application/json");

  // GET /api/agent/options
  if (parts.length === 3 && parts[2] === "options" && req.method === "GET") {
    return sendJson(res, 200, await agentOptions(ctx, url.searchParams.get("models") === "1"));
  }

  // GET /api/agent/limits: how much of the subscription limits is used
  if (parts.length === 3 && parts[2] === "limits" && req.method === "GET") return sendJson(res, 200, await agentLimits(ctx));

  // GET /api/agent/search?query=&limit=: in the questions and reports of the sessions agents started
  if (parts.length === 3 && parts[2] === "search" && req.method === "GET") return sendJson(res, 200, await agentSearch(ctx, queryOf(url, AgentSearchSchema)));

  // POST /api/agent/spaces {path, name?}: add a project as a space (or return the one it already is)
  if (parts.length === 3 && parts[2] === "spaces" && req.method === "POST") {
    const body = NewSpaceSchema.safeParse(await readJson(req));
    if (!body.success) throw new HttpError(400, z.prettifyError(body.error));
    const dir = path.resolve(body.data.path);
    if (!isProjectDir(dir) || chatGuard(sessions.sessionsDir)(dir)) throw new HttpError(400, `a space is one project folder, ${NOT_A_PROJECT}`);
    const before = await spaces.list();
    const space = await spaces.add({ ...body.data, path: dir });
    const created = !before.some((x) => x.id === space.id);
    if (created) opts.onAgentChange?.();
    return sendJson(res, created ? 201 : 200, { created, space: { id: space.id, name: space.name, path: space.path } });
  }

  // GET /api/agent/sessions?space=&status=&limit=
  if (parts.length === 3 && parts[2] === "sessions" && req.method === "GET") {
    const { space, ...q } = queryOf(url, AgentListSchema);
    return sendJson(res, 200, await agentList(ctx, { ...q, ...(space ? { space: (await findSpace(ctx, space)).id } : {}) }));
  }

  // POST /api/agent/sessions
  if (parts.length === 3 && parts[2] === "sessions" && req.method === "POST") {
    const body = AgentSessionSchema.safeParse(await readJson(req));
    if (!body.success) throw new HttpError(400, z.prettifyError(body.error));
    const { space: spaceRef, client, demo, panel, context, cwd, moderatorBrief, participants, previous, ...request } = body.data;
    if (context && spaceRef) throw new HttpError(400, "pass either space (the app's librarian picks context, the person reviews it) or context (you pick it), not both");
    const project = context ? await agentPack(ctx, context) : undefined;
    const space = spaceRef ? await findSpace(ctx, spaceRef) : undefined;
    const seats = participants && (await lineUp(ctx, participants));
    const reports = previous?.length ? await previousReports(ctx, previous) : undefined;
    // The chat belongs to the project it came from: the agent's own context, else its working
    // folder, else the files it passed. This only groups the chat; no librarian runs for it.
    const home = space?.id ?? project?.space ?? (await firstSpace(ctx, [cwd, ...(request.files ?? [])]));
    const requestedBy = client ?? "agent";
    // A scenario with stances (debate) needs its own line-up: the panel of the same name, if any.
    const panelId = panel ?? (request.scenario && (await listPresets("panels", opts.configDirs)).includes(request.scenario) ? request.scenario : "expert");
    const panelFile = /\.ya?ml$/.test(panelId) ? path.resolve(panelId) : undefined;
    if (panelFile && [panelFile, await realpath(panelFile).catch(() => panelFile)].some((f) => isSecretFile(f) || chatGuard(sessions.sessionsDir)(f))) throw new HttpError(400, "panel: this file looks like a secret, or lies where programs keep sign-ins or Consilium keeps its sessions");
    let leftOut: LeftOut[] = [];
    const id = await sessions.start(
      { ...request, onLeftOut: (files) => (leftOut = files), panel: panelId, requestedBy,
        // As in an imported panel: the headless transport does not keep an agent's reading inside the session folder.
        ...(panelFile ? { transport: "acp" as const } : {}), ...(seats ? { participants: seats } : {}), ...(reports ? { previous: reports } : {}), ...(project ? { project: project.pack } : {}), ...(home ? { space: home } : {}) },
      demo ? { createAgent: demoFactory(1500), ledger: null } : undefined,
      space ? [space] : undefined,
    );
    if (moderatorBrief) sessions.addNote(id, moderatorBrief, "moderator");
    opts.onAgentStart?.({ id, question: request.question, requestedBy });
    return sendJson(res, 201, { ...(await agentStatus(ctx, id)), ...(leftOut.length ? { leftOut } : {}) });
  }

  // GET /api/agent/sessions/:id?report=0; POST /api/agent/sessions/:id/stop {mode}
  if (parts[2] === "sessions" && parts.length >= 4) {
    const id = parts[3]!;
    if (!sessions.validId(id)) throw new HttpError(400, "bad session id");
    const status = await agentStatus(ctx, id, url.searchParams.get("report") !== "0");
    if (parts.length === 4 && req.method === "GET") return sendJson(res, 200, status);
    if (parts.length === 5 && parts[4] === "stop" && req.method === "POST") {
      const body = StopSchema.safeParse(await readJson(req));
      if (!body.success) throw new HttpError(400, z.prettifyError(body.error));
      if (!sessions.stop(id, body.data.mode)) throw await notRunning(ctx, id);
      return sendJson(res, 202, { stopping: body.data.mode });
    }
    // POST /api/agent/sessions/:id/branch {afterRound, note, rounds?}: a "what if" branch
    if (parts.length === 5 && parts[4] === "branch" && req.method === "POST") {
      const body = AgentBranchSchema.safeParse(await readJson(req));
      if (!body.success) throw new HttpError(400, z.prettifyError(body.error));
      const { client, ...request } = body.data;
      const requestedBy = client ?? "agent";
      const made = await branch(ctx, id, request, requestedBy);
      opts.onAgentStart?.({ id: made.id, question: request.note, requestedBy });
      return sendJson(res, 201, await agentStatus(ctx, made.id));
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
  const isChat = chatGuard(ctx.sessions.sessionsDir);
  if (!isProjectDir(path.resolve(c.project)) || isChat(path.resolve(c.project))) throw new HttpError(400, `context.project is one project folder, ${NOT_A_PROJECT}`);
  const index = await indexProject(c.project, isChat).catch((e: Error) => {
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
    else if (isSecretFile(await realpath(path.join(index.root, rel)).catch(() => path.join(index.root, rel)))) problems.push(`${it.path}: looks like a secret, or lies where programs keep sign-ins`);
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

function queryOf<T>(url: URL, schema: z.ZodType<T>): T {
  const q = schema.safeParse(Object.fromEntries(url.searchParams));
  if (!q.success) throw new HttpError(400, z.prettifyError(q.error));
  return q.data;
}

/** A space by id, name or project folder. */
async function findSpace(ctx: ServerContext, ref: string): Promise<Space> {
  const known = await ctx.spaces.list();
  const space =
    known.find((x) => x.id === ref) ?? known.find((x) => x.name.toLowerCase() === ref.toLowerCase()) ?? (path.isAbsolute(ref) ? await spaceForPath(ctx, path.resolve(ref)) : undefined);
  if (!space) throw new HttpError(400, `no such space: ${ref}. Known spaces: ${known.map((x) => `${x.name} (${x.path})`).join(", ") || "none"}. The person adds spaces in the app.`);
  return space;
}

type LineUp = Pick<z.infer<typeof AgentSessionSchema>, "participants">;

/** The seats with their ids; roles are checked by the list, so a role never names a file elsewhere. */
async function lineUp(ctx: ServerContext, participants: NonNullable<LineUp["participants"]>): Promise<ParticipantSpec[]> {
  const roles = await listPresets("roles", ctx.opts.configDirs);
  const unknown = [...new Set(participants.map((p) => p.role).filter((r) => !roles.includes(r)))];
  if (unknown.length) throw new HttpError(400, `no such role: ${unknown.join(", ")}. Known roles: ${roles.join(", ")}`);
  return participants.map((p, i) => ({ ...p, id: p.id ?? `p${i + 1}` }));
}

/** Reports of earlier sessions as context; the person's own ones look like missing ones. */
async function previousReports(ctx: ServerContext, ids: string[]) {
  for (const id of ids) {
    const s = ctx.sessions.validId(id) ? await ctx.sessions.get(id) : null;
    if (!s || !startedByAgent(s)) throw new HttpError(400, `previous: no such session started by an agent: ${id}`);
    if (!s.reportMd) throw new HttpError(400, `previous: session ${id} has no report`);
  }
  return ctx.sessions.previousReports(ids);
}
