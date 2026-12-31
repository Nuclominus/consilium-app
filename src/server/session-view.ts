import { reportedModel } from "../agents/acp-agent.js";
import type { Panel } from "../config/schema.js";
import type { FollowUp } from "../orchestrator/followup.js";
import { type BranchOrigin, type ConsiliumResult, notesByRound, ownTurns, turnProvider } from "../orchestrator/orchestrator.js";
import { parseModeratorCheck, stripJsonBlock } from "../prompts/position.js";
import type { FollowUpEvent, LoggedEvent, SessionParent, SessionStatus, SessionSummary, StreamEvent, TurnHistory } from "./session-types.js";
import type { LimitSpend } from "./usage.js";
import { analyzePositions, type PositionAnalysis } from "../session/analysis.js";
import type { PreparedSession } from "../session/run.js";
import type { SeriesRun } from "../session/series.js";
import type { SessionRecord } from "../session/store.js";

export const parentField = (p?: BranchOrigin): { parent?: SessionParent } => (p ? { parent: { id: p.id, afterRound: p.afterRound, note: p.note, ...(p.lineup ? { lineup: p.lineup } : {}) } } : {});

export const seriesField = (s?: SeriesRun): Pick<SessionSummary, "series"> => (s ? { series: { id: s.id, ...(s.due ? { due: s.due } : {}), ...(s.late ? { late: s.late } : {}) } } : {});

export function statusOf(r: ConsiliumResult): SessionStatus {
  return r.report ? "done" : r.stoppedByUser ? "stopped" : "failed";
}

export function summaryOf(id: string, rec: SessionRecord, hasReportFile: boolean): SessionSummary {
  return {
    id,
    question: rec.question,
    ...(rec.result.title ? { title: rec.result.title } : {}),
    panelName: rec.panel.name,
    ...(rec.panel.id ? { panelId: rec.panel.id } : {}),
    scenario: rec.scenario ?? rec.panel.scenario,
    status: statusOf(rec.result),
    startedAt: rec.result.startedAt,
    finishedAt: rec.result.finishedAt,
    hasReport: hasReportFile && rec.result.report !== null,
    ...(rec.space ? { space: rec.space } : {}),
    ...(rec.requestedBy ? { requestedBy: rec.requestedBy } : {}),
    ...(rec.evalRun ? { evalRun: rec.evalRun } : {}),
    ...(rec.pinned ? { pinned: true } : {}),
    ...(researched(rec.panel) ? { deepResearch: true } : {}),
    ...parentField(rec.parent),
    ...seriesField(rec.series),
  };
}

/** A session known only by its checkpoint: another process runs it, or its run was interrupted. */
export function unfinishedSummary(id: string, p: PreparedSession, r: ConsiliumResult, elsewhere: boolean): SessionSummary {
  return {
    id,
    question: p.question,
    ...(r.title ? { title: r.title } : {}),
    panelName: p.panel.name,
    ...(p.panel.id ? { panelId: p.panel.id } : {}),
    scenario: p.scenario?.id ?? p.panel.scenario,
    ...(elsewhere ? { status: "running", elsewhere } : { status: "interrupted", finishedAt: r.finishedAt }),
    startedAt: r.startedAt,
    hasReport: false,
    ...(p.space ? { space: p.space } : {}),
    ...(p.requestedBy ? { requestedBy: p.requestedBy } : {}),
    ...(p.evalRun ? { evalRun: p.evalRun } : {}),
    ...(researched(p.panel) ? { deepResearch: true } : {}),
    ...parentField(p.parent),
    ...seriesField(p.series),
  };
}

/** The sidebar and the report mark sessions where someone ran Deep Research. */
export function researched(panel: Panel): boolean {
  return panel.participants.some((p) => p.deep_research);
}

/** Rebuilds the live event stream from a saved transcript, so one view serves both. */
export function eventsFromResult(r: ConsiliumResult, parent?: BranchOrigin): LoggedEvent[] {
  // Sessions saved before `usedModel`: the last turn's events may still name the model.
  const modelOf = (id: string) => reportedModel(r.turns.filter((t) => t.seat === id).at(-1)?.events ?? []);
  const { provider, model } = r.moderator;
  const events: StreamEvent[] = [
    {
      type: "starting",
      seats: r.seats.map((s) => ({ ...s, usedModel: s.usedModel ?? modelOf(s.id) })),
      moderator: { provider, model, usedModel: r.moderator.usedModel ?? modelOf("moderator") },
    },
  ];
  if (r.title) events.push({ type: "title", text: r.title });
  const researchTurns = r.turns.filter((t) => t.kind === "research");
  if (researchTurns.length) {
    events.push({ type: "research_start", seats: [...new Set(researchTurns.map((t) => t.seat))] });
    for (const t of researchTurns) {
      const d = r.dossiers?.find((x) => x.seat === t.seat);
      if (t.ok && d) events.push({ type: "researched", seat: t.seat, ok: true, durationMs: d.durationMs, text: d.text, summary: d.summary, sources: d.sources });
      else if (!t.ok && !researchTurns.some((x) => x.seat === t.seat && x.ok)) events.push({ type: "researched", seat: t.seat, ok: false, durationMs: t.durationMs, text: "", summary: "", sources: [], error: `${t.error?.kind}: ${t.error?.message}` });
    }
  }
  const notes = notesByRound(r);
  let round = -1;
  const replaced = (turn: number) => {
    for (const x of r.replacements ?? []) {
      if (x.turn !== turn) continue;
      events.push({ type: "model_replaced", seat: x.seat, from: x.from, to: x.to });
      const used = x.seat === "moderator" ? r.moderator : r.seats.find((s) => s.id === x.seat);
      if (used?.usedModel && r.replacements!.findLast((y) => y.seat === x.seat) === x) events.push({ type: "model", seat: x.seat, model: used.usedModel });
    }
  };
  for (const [i, t] of r.turns.entries()) {
    replaced(i);
    if (i === parent?.turns) events.push({ type: "branched", afterRound: parent.afterRound });
    if ((t.kind === "position" || t.kind === "critique") && t.round !== round) {
      round = t.round;
      events.push({ type: "round_start", round });
      const note = notes.get(round);
      if (note) events.push({ type: "user_note", round, text: note });
    }
    if ((t.kind === "position" || t.kind === "critique") && t.ok) {
      events.push({
        type: "answered",
        seat: t.seat,
        round: t.round,
        thesis: t.position?.thesis ?? stripJsonBlock(t.text).slice(0, 200),
        confidence: t.position?.confidence,
        durationMs: t.durationMs,
        text: stripJsonBlock(t.text),
        position: t.position ?? null,
      });
    } else if (t.kind === "format_fix" && t.ok && t.position) {
      // The fix supplies the position for the answer before it.
      const prev = [...events].reverse().find((e) => e.type === "answered" && e.seat === t.seat && e.round === t.round);
      if (prev && prev.type === "answered") {
        prev.position = t.position;
        prev.thesis = t.position.thesis;
        prev.confidence = t.position.confidence;
      }
    } else if (t.kind === "moderator_check" && t.ok) {
      const c = parseModeratorCheck(t.text);
      if (c) events.push({ type: "moderator_check", round: t.round, continue: c.continue, reason: c.reason });
    }
  }
  replaced(r.turns.length);
  if (r.turns.length === parent?.turns) events.push({ type: "branched", afterRound: parent.afterRound });
  if (r.stoppedByUser) events.push({ type: "stopped", round: r.stoppedByUser.round, summarize: r.stoppedByUser.summarized });
  for (const text of r.moderatorNotes ?? []) events.push({ type: "user_note", round: r.rounds.length, text, to: "moderator" });
  for (const d of r.dropped) events.push({ type: "dropped", seat: d.seat, reason: d.reason });
  if (r.report) events.push({ type: "report", text: r.report });
  events.push({ type: "done" });
  return events.map((event, i) => ({ seq: i + 1, at: r.finishedAt, event }));
}

export const followUpResult = (f: FollowUp): FollowUpEvent =>
  f.answer
    ? { type: "followup_answered", id: f.id, seat: f.seat, text: f.answer, durationMs: f.durationMs ?? 0 }
    : { type: "followup_failed", id: f.id, seat: f.seat, error: f.error ?? "Interrupted before the answer came" };

/** A saved session's events with the questions asked after the report at the end. */
export function savedEvents({ result, parent, failure }: SessionRecord, followUps: FollowUp[]): LoggedEvent[] {
  const events = eventsFromResult(result, parent);
  if (failure) events[events.length - 1]!.event = { type: "failed", error: failure };
  for (const f of followUps)
    for (const event of [{ type: "followup_asked", id: f.id, seat: f.seat, question: f.question }, followUpResult(f)] satisfies FollowUpEvent[]) events.push({ seq: events.length + 1, at: f.askedAt, event });
  return events;
}

export function analysisOf(events: LoggedEvent[]): PositionAnalysis {
  const start = events.find((e) => e.event.type === "starting")?.event;
  const seats = start && start.type === "starting" ? start.seats.map((s) => ({ id: s.id, label: s.label })) : [];
  const answers = events.flatMap((e) => (e.event.type === "answered" ? [{ seat: e.event.seat, round: e.event.round, position: e.event.position }] : []));
  return analyzePositions({ seats, answers });
}

/** Turn lengths and limit use over saved sessions; quick ones only, when there are any. */
export function historyOf(all: { rec: SessionRecord | null; limits: LimitSpend[] | undefined }[]): TurnHistory {
  const fast = all.filter((x) => x.rec!.panel.depth === "fast");
  const used = fast.length ? fast : all;
  const points: TurnHistory["points"] = {};
  let ms = 0;
  let turns = 0;
  for (const { rec, limits } of used) {
    const r = ownTurns(rec!.result, rec!.parent);
    const perProvider = new Map<string, number>();
    for (const t of r.turns) {
      const p = turnProvider(r, t) ?? r.moderator.provider;
      perProvider.set(p, (perProvider.get(p) ?? 0) + 1);
      if (!t.ok) continue;
      ms += t.durationMs;
      turns++;
    }
    for (const l of limits ?? []) {
      if (!l.fiveHour) continue;
      const sum = (points[l.provider] ??= { points: 0, turns: 0 });
      sum.points += l.fiveHour.points;
      sum.turns += perProvider.get(l.provider) ?? 0;
    }
  }
  return { sessions: used.length, ...(turns ? { turnMs: ms / turns } : {}), points };
}
