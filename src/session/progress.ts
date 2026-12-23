import type { ProgressEvent } from "../orchestrator/orchestrator.js";
import type { Panel } from "../config/schema.js";

export interface RunProgress {
  stage: "start" | "research" | "answers" | "critique" | "report";
  /** 0 to 99: the share of finished turns, not of time. */
  percent: number;
  /** The critique round under way and how many are planned; critique only. */
  round?: number;
  rounds?: number;
  /** Participants done with this stage, out of those still in the consilium. */
  done?: number;
  of?: number;
}

/** Deep Research takes several times longer than a round of answers. */
const RESEARCH_WEIGHT = 4;

/** How far a running consilium is. Weighed by rounds, not by participants, so a dropped one never moves it back. */
export function runProgress(events: Iterable<{ type: string }>, panel: Panel): RunProgress {
  const seats = panel.participants.map((p) => p.id);
  const research = panel.participants.some((p) => p.deep_research) ? RESEARCH_WEIGHT : 0;
  const critique = panel.rounds.critique;
  const total = research + 1 + critique + 1;
  const dropped = new Set<string>();
  let stage: RunProgress["stage"] = "start";
  let round = -1;
  let expected: string[] = [];
  let done = new Set<string>();
  let before = 0;
  for (const raw of events) {
    const e = raw as ProgressEvent;
    if (e.type === "dropped") dropped.add(e.seat);
    else if (e.type === "research_start") [stage, expected, done] = ["research", e.seats, new Set()];
    else if (e.type === "researched") done.add(e.seat);
    else if (e.type === "resumed" && e.afterRound >= 0) before = research + e.afterRound + 1;
    else if (e.type === "round_start") {
      round = e.round;
      before = research + round;
      [stage, expected, done] = [round ? "critique" : "answers", seats, new Set()];
    } else if (e.type === "answered" && e.round === round) done.add(e.seat);
    else if (e.type === "synthesis_start") [stage, before] = ["report", total - 1];
  }
  const counted = stage === "research" || stage === "answers" || stage === "critique";
  const active = expected.filter((s) => !dropped.has(s));
  const ready = active.filter((s) => done.has(s)).length;
  const weight = stage === "research" ? research : 1;
  const part = counted && active.length ? (weight * ready) / active.length : 0;
  return {
    stage,
    percent: Math.min(99, Math.round(((before + part) / total) * 100)),
    ...(stage === "critique" ? { round, rounds: critique } : {}),
    ...(counted ? { done: ready, of: active.length } : {}),
  };
}
