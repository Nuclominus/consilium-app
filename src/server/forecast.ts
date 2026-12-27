import { stat } from "node:fs/promises";
import path from "node:path";
import type { TurnTokens } from "../agents/acp-agent.js";
import type { ConsiliumResult, TurnRecord } from "../orchestrator/orchestrator.js";
import type { SessionRecord } from "../session/store.js";
import { readJsonFile } from "../storage/json-file.js";
import type { PastRun, PastUse, TurnWeights } from "../usage/forecast.js";
import type { SessionManager } from "./sessions.js";
import type { SessionSummary } from "./session-types.js";
import type { LimitSpend } from "./usage.js";

/** Enough to find similar runs among; each transcript reaches megabytes. */
const MAX_SESSIONS = 60;
const READS_AT_ONCE = 4;
/** Starting the agents takes seconds; more than this between the turns was a pause or a wait. */
const MAX_START_MS = 60_000;

/** Past consiliums reduced to what a forecast needs. Transcripts already read are not read again until they change. */
export class PastRuns {
  private readonly cache = new Map<string, { version: string; run: PastRun | null }>();
  private readonly reading = new Map<boolean, Promise<PastRun[]>>();

  constructor(private readonly sessions: SessionManager) {}

  /** Newest first. Without `limits` the runs carry only their times, and the spent limits are not read. */
  list(limits: boolean): Promise<PastRun[]> {
    let reading = this.reading.get(limits);
    if (!reading) this.reading.set(limits, (reading = this.read(limits).finally(() => this.reading.delete(limits))));
    return reading;
  }

  private async read(limits: boolean): Promise<PastRun[]> {
    const all = await this.sessions.list();
    const usable = all.filter((s) => s.status === "done" && !s.evalRun && !s.parent).slice(0, MAX_SESSIONS);
    const out: (PastRun | null)[] = [];
    for (let i = 0; i < usable.length; i += READS_AT_ONCE) out.push(...(await Promise.all(usable.slice(i, i + READS_AT_ONCE).map((s) => this.one(s, all, limits)))));
    return out.filter((r) => r !== null);
  }

  private async one(s: SessionSummary, all: SessionSummary[], withLimits: boolean): Promise<PastRun | null> {
    const dir = path.join(this.sessions.sessionsDir, s.id);
    const limitsFile = path.join(dir, "limits.json");
    const version = (await Promise.all([path.join(dir, "transcript.json"), ...(withLimits ? [limitsFile] : [])].map((f) => stat(f).then((x) => `${x.mtimeMs}:${x.size}`, () => "")))).join();
    const key = `${withLimits} ${dir}`;
    const known = this.cache.get(key);
    if (known?.version === version) return known.run;
    if (!withLimits) {
      const run = pastRun(await this.sessions.record(s.id), null);
      this.cache.set(key, { version, run });
      return run;
    }
    const limits = await readJsonFile(limitsFile);
    // Two consiliums at once share the windows, so neither knows its own part.
    const alone = !all.some((x) => x.id !== s.id && x.startedAt < (s.finishedAt ?? "") && (x.finishedAt ?? "9") > s.startedAt);
    const run = pastRun(await this.sessions.record(s.id), alone && limits.state === "ok" ? limits.data.spent : undefined);
    this.cache.set(key, { version, run });
    return run;
  }
}

/** `spent` null: only the time is wanted. Null when the run says nothing about an ordinary one: a demo, a branch, somebody dropped out, or its file is damaged. */
export function pastRun(rec: SessionRecord | null, spent: unknown): PastRun | null {
  try {
    if (!rec || rec.demo || rec.parent || !rec.result.report || rec.result.dropped.length || rec.result.replacements?.length || rec.result.stoppedByUser || rec.result.moderator.usedFallback) return null;
    const r = rec.result;
    const count = (list: { provider: string }[]) => list.reduce<Record<string, number>>((n, s) => ({ ...n, [s.provider]: (n[s.provider] ?? 0) + 1 }), {});
    const time = timesOf(r);
    if (!time) return null;
    return {
      depth: rec.panel.depth ?? "standard",
      rounds: Math.max(0, ...r.rounds.map((x) => x.round)),
      ...(r.stoppedEarly ? { stoppedAfter: r.stoppedEarly.afterRound } : {}),
      seats: count(r.seats),
      research: count(r.seats.filter((s) => s.deepResearch)),
      moderator: r.moderator.provider,
      time,
      use: spent === null ? {} : useOf(r, Array.isArray(spent) ? (spent as LimitSpend[]) : []),
    };
  } catch {
    return null;
  }
}

/** The report as the run itself wrote it, without later rewrites. */
function reportTurns(r: ConsiliumResult): TurnRecord[] {
  const all = r.turns.filter((t) => t.kind === "synthesis");
  return all.slice(0, all.findIndex((t) => t.ok) + 1);
}

/** The longest participant sets the pace of a stage; retries of one participant add up. */
function longest(turns: TurnRecord[]): number {
  const bySeat = new Map<string, number>();
  for (const t of turns) bySeat.set(t.seat, (bySeat.get(t.seat) ?? 0) + t.durationMs);
  return Math.max(0, ...bySeat.values());
}

const DISCUSSION: TurnRecord["kind"][] = ["position", "critique", "format_fix"];

function timesOf(r: ConsiliumResult): PastRun["time"] | null {
  const research = r.turns.filter((t) => t.kind === "research");
  const checks = r.turns.filter((t) => t.kind === "moderator_check");
  const discussion = r.turns.filter((t) => DISCUSSION.includes(t.kind));
  const rounds = [...new Set(discussion.map((t) => t.round))].filter((n) => n > 0);
  const answers = longest(discussion.filter((t) => t.round === 0));
  const critique = rounds.reduce((n, x) => n + longest(discussion.filter((t) => t.round === x)), 0);
  const check = checks.reduce((n, t) => n + t.durationMs, 0);
  const report = reportTurns(r).reduce((n, t) => n + t.durationMs, 0);
  const worked = longest(research) + answers + critique + check + report;
  if (!answers || !report || !Number.isFinite(worked)) return null;
  const start = Date.parse(r.finishedAt) - Date.parse(r.startedAt) - worked;
  return {
    start: Math.min(MAX_START_MS, Math.max(0, start || 0)),
    ...(research.length ? { research: longest(research) } : {}),
    answers,
    ...(rounds.length ? { critique: critique / rounds.length } : {}),
    ...(checks.length ? { check: check / checks.length } : {}),
    report,
  };
}

function useOf(r: ConsiliumResult, spent: LimitSpend[]): PastRun["use"] {
  const out: PastRun["use"] = {};
  for (const provider of new Set([...r.seats.map((s) => s.provider as string), r.moderator.provider])) {
    const s = spent.find((x) => x?.provider === provider);
    // After a reset the points cover only a part of the run.
    const points = (w: LimitSpend["fiveHour"]) => (w && !w.reset && Number.isFinite(w.points) && w.points >= 0 ? w.points : undefined);
    const use: PastUse = { fiveHour: points(s?.fiveHour), sevenDay: points(s?.sevenDay), weights: weightsOf(r, provider) };
    for (const k of Object.keys(use) as (keyof PastUse)[]) if (use[k] === undefined) delete use[k];
    out[provider] = use;
  }
  return out;
}

// Cached input counts for about a tenth of fresh input.
const weight = (t: TurnTokens) => t.input + t.output + t.cachedWrite + t.cachedRead / 10;

function weightsOf(r: ConsiliumResult, provider: string): TurnWeights | undefined {
  const seats = new Set(r.seats.filter((s) => s.provider === provider).map((s) => s.id));
  const own = [...r.turns.filter((t) => t.kind !== "synthesis" && t.kind !== "title"), ...reportTurns(r)].filter((t) => (t.seat.startsWith("moderator") ? r.moderator.provider === provider : seats.has(t.seat)));
  if (own.some((t) => t.ok && !t.tokens)) return undefined;
  // Per answer: a repair of its format or a retry belongs to the answer.
  const per = (turns: TurnRecord[]) => (turns.length ? turns.reduce((n, t) => n + (t.tokens ? weight(t.tokens) : 0), 0) / new Set(turns.map((t) => `${t.seat} ${t.round}`)).size : undefined);
  const discussion = own.filter((t) => DISCUSSION.includes(t.kind));
  const of = (kind: TurnRecord["kind"]) => per(own.filter((t) => t.kind === kind));
  const out: TurnWeights = {
    research: of("research"),
    answers: per(discussion.filter((t) => t.round === 0)),
    critique: per(discussion.filter((t) => t.round > 0)),
    check: of("moderator_check"),
    report: of("synthesis"),
  };
  for (const k of Object.keys(out) as (keyof TurnWeights)[]) if (!out[k]) delete out[k];
  return Object.keys(out).length ? out : undefined;
}
