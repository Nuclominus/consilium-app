import path from "node:path";
import type { ProviderId } from "../agents/providers.js";
import { runProgress, type RunProgress, stageSeats } from "../session/progress.js";
import { ALL_PROVIDERS, listModels } from "../setup/setup.js";
import type { ServerContext } from "./context.js";
import { HttpError } from "./http.js";
import { meta } from "./meta.js";
import type { SearchHit } from "./search.js";
import type { LoggedEvent, SessionStatus, SessionSummary } from "./session-types.js";
import { expireWindows, type RateLimitWindow } from "./usage.js";

/** What outside agents see. The person's own chats never get here: every view checks `startedByAgent`. */

export const startedByAgent = (s: Pick<SessionSummary, "requestedBy" | "evalRun">): boolean => !!s.requestedBy && !s.evalRun;

const linkTo = (id: string) => `consilium://session/${encodeURIComponent(id)}/report`;

export async function agentOptions({ opts, spaces, store }: ServerContext, withModels: boolean) {
  const m = await meta(opts.configDirs);
  const read = opts.listModels ?? ((p: ProviderId) => listModels(p, store));
  const models = withModels
    ? await Promise.all(
        ALL_PROVIDERS.map(async (provider) => {
          const r = await read(provider).catch((e: unknown) => ({ models: [], current: null, error: e instanceof Error ? e.message : String(e) }));
          return { provider, current: r.current, models: r.models.map((x) => ({ id: x.id, name: x.name })), ...(r.error ? { error: r.error } : {}) };
        }),
      )
    : undefined;
  return {
    scenarios: m.scenarios.map((x) => ({ id: x.id, title: x.title, description: x.description, ...(Object.keys(x.stances).length ? { stances: x.stances } : {}), ...(x.requiresStances.length ? { requiresStances: x.requiresStances } : {}) })),
    panels: m.panels.map((p) => ({
      id: p.id,
      name: p.name,
      scenario: p.scenario,
      depth: p.depth,
      rounds: p.rounds.critique,
      earlyStop: p.rounds.early_stop,
      anonymous: p.anonymousCritique,
      participants: p.participants.map((x) => ({
        id: x.id,
        role: x.role,
        title: x.roleTitle,
        provider: x.provider,
        ...(x.stance ? { stance: x.stance } : {}),
        ...(x.model ? { model: x.model } : {}),
        ...(x.deep_research ? { research: true } : {}),
      })),
      moderator: { provider: p.moderator.provider, ...(p.moderator.model ? { model: p.moderator.model } : {}), ...(p.moderator.fallback ? { fallback: p.moderator.fallback } : {}) },
    })),
    roles: m.roles.map((r) => ({ id: r.id, title: r.title, ...(r.summary ? { summary: r.summary } : {}) })),
    depths: ["fast", "standard", "deep"],
    spaces: (await spaces.list()).map((x) => ({ id: x.id, name: x.name, path: x.path })),
    defaultPanel: "expert",
    ...(models ? { models } : {}),
  };
}

export interface AgentLimits {
  provider: ProviderId;
  /** An API key pays per use: no subscription windows. */
  apiKey?: true;
  /** When the figures were read; absent when nothing is known yet. */
  at?: string;
  fiveHour?: RateLimitWindow;
  sevenDay?: RateLimitWindow;
}

export async function agentLimits({ currentLimits, store }: ServerContext): Promise<{ providers: AgentLimits[] }> {
  const limits = (await currentLimits()).map((l) => expireWindows(l));
  return {
    providers: await Promise.all(
      ALL_PROVIDERS.map(async (provider): Promise<AgentLimits> => {
        if ((await store.mode(provider)) === "api") return { provider, apiKey: true };
        const l = limits.find((x) => x.provider === provider);
        return { provider, ...(l ? { at: l.at, ...(l.fiveHour ? { fiveHour: l.fiveHour } : {}), ...(l.sevenDay ? { sevenDay: l.sevenDay } : {}) } : {}) };
      }),
    ),
  };
}

const QUESTION_SHOWN = 300;
const clip = (s: string) => (s.length > QUESTION_SHOWN ? `${s.slice(0, QUESTION_SHOWN)}…` : s);

function listed(s: SessionSummary, status: SessionStatus, spaceNames: Map<string, string>) {
  return {
    id: s.id,
    ...(s.title ? { title: s.title } : {}),
    question: clip(s.question),
    status,
    ...(s.scenario ? { scenario: s.scenario } : {}),
    startedAt: s.startedAt,
    ...(s.finishedAt ? { finishedAt: s.finishedAt } : {}),
    requestedBy: s.requestedBy,
    ...(s.space ? { space: spaceNames.get(s.space) ?? s.space } : {}),
    ...(s.parent ? { branchOf: s.parent.id } : {}),
    hasReport: s.hasReport,
    link: linkTo(s.id),
  };
}

const namesOf = async ({ spaces }: ServerContext) => new Map((await spaces.list()).map((x) => [x.id, x.name]));

export async function agentList(ctx: ServerContext, q: { space?: string; status?: SessionStatus; limit: number }) {
  const mine = (await ctx.sessions.list()).filter((s) => startedByAgent(s) && (!q.space || s.space === q.space));
  const known = await Promise.all(
    mine.map(async (s) => {
      // A run that failed in this process may still have a checkpoint to continue from.
      const interrupted = s.status === "failed" && (await ctx.sessions.get(s.id))?.resumable;
      return { s, status: interrupted ? ("interrupted" as const) : s.status };
    }),
  );
  const found = known.filter((x) => !q.status || x.status === q.status);
  const names = await namesOf(ctx);
  return { total: found.length, sessions: found.slice(0, q.limit).map((x) => listed(x.s, x.status, names)) };
}

const HITS_SHOWN = 5;

export async function agentSearch(ctx: ServerContext, q: { query: string; limit: number }) {
  const r = await ctx.sessions.search(q.query, startedByAgent);
  const names = await namesOf(ctx);
  const hit = (h: SearchHit) => ({ kind: h.kind, text: h.text, ...(h.seat ? { seat: h.seat.id, role: h.seat.title } : {}) });
  return {
    total: r.total,
    sessions: r.sessions.slice(0, q.limit).map((f) => ({
      ...listed(f.session, f.session.status, names),
      ...(f.answer ? { answer: f.answer } : {}),
      matches: f.hits.length,
      hits: f.hits.slice(0, HITS_SHOWN).map(hit),
    })),
  };
}

interface FollowUpView {
  id: string;
  seat: string;
  question: string;
  status: "answering" | "answered" | "failed";
  answer?: string;
  error?: string;
}

function followUpsOf(events: LoggedEvent[]): FollowUpView[] {
  const out = new Map<string, FollowUpView>();
  for (const { event: e } of events) {
    if (e.type === "followup_asked") out.set(e.id, { id: e.id, seat: e.seat, question: e.question, status: "answering" });
    else if (e.type === "followup_answered") Object.assign(out.get(e.id) ?? {}, { status: "answered", answer: e.text });
    else if (e.type === "followup_failed") Object.assign(out.get(e.id) ?? {}, { status: "failed", error: e.error });
  }
  return [...out.values()];
}

export type AgentProgress = RunProgress & {
  /** Who has finished the current stage, and who has not. */
  answered?: string[];
  pending?: string[];
};

/** Status of a session an agent started; other chats stay private to the person. */
export async function agentStatus({ sessions }: ServerContext, id: string, withReport = true) {
  const s = await sessions.get(id);
  if (!s || !startedByAgent(s)) throw new HttpError(404, "no such session started by an agent");
  const reportFile = s.reportMd ? path.join(sessions.sessionsDir, id, "report.md") : undefined;
  const events = s.events.map((e) => e.event);
  const start = events.find((e) => e.type === "starting");
  const roleOf = (seatId: string) => {
    const seat = start?.type === "starting" ? start.seats.find((x) => x.id === seatId) : undefined;
    return seat ? `${seat.role.title}${seat.stance ? `, ${seat.stance}` : ""}` : seatId;
  };
  const named = (seat: string) => ({ seat, role: roleOf(seat) });
  const followUps = followUpsOf(s.events);
  const failed = events.findLast((e) => e.type === "failed");
  const dropped = events.flatMap((e) => (e.type === "dropped" ? [{ ...named(e.seat), reason: e.reason }] : []));
  const seats = stageSeats(events, s.panel);
  const progress: AgentProgress | undefined = s.status === "running" ? { ...runProgress(events, s.panel), ...(seats ? { answered: seats.done.map(roleOf), pending: seats.pending.map(roleOf) } : {}) } : undefined;
  const report = s.status === "done" || s.status === "stopped" ? s.report : null;
  return {
    id,
    status: s.resumable ? ("interrupted" as const) : s.status,
    ...(s.title ? { title: s.title } : {}),
    question: s.question,
    scenario: s.scenario,
    startedAt: s.startedAt,
    ...(s.finishedAt ? { finishedAt: s.finishedAt } : {}),
    ...(s.parent ? { branchOf: s.parent } : {}),
    ...(s.status === "review" ? { waitingFor: "the person to approve the project context in the Consilium app" } : {}),
    ...(progress ? { progress } : {}),
    ...(dropped.length ? { dropped } : {}),
    ...(failed?.type === "failed" ? { error: failed.error } : {}),
    link: linkTo(id),
    ...(reportFile ? { reportFile } : {}),
    hasReport: report !== null,
    ...(withReport ? { report } : {}),
    ...(s.askable?.length ? { participants: s.askable.map(named) } : {}),
    ...(followUps.length ? { followUps } : {}),
  };
}
