import { expect, it } from "vitest";
import type { Panel } from "../src/config/schema.js";
import type { ProgressEvent } from "../src/orchestrator/orchestrator.js";
import { runProgress, stageSeats } from "../src/session/progress.js";

const panel = (research = false, critique = 2) => ({ participants: ["a", "b", "c"].map((id) => ({ id, ...(research && id !== "c" ? { deep_research: true } : {}) })), rounds: { critique } }) as unknown as Panel;
const round = (n: number) => ({ type: "round_start", round: n }) as ProgressEvent;
const answered = (seat: string, n: number) => ({ type: "answered", seat, round: n }) as ProgressEvent;
const resumed = (afterRound: number) => ({ type: "resumed", afterRound }) as ProgressEvent;
const dropped = (seat: string) => ({ type: "dropped", seat, reason: "x" }) as ProgressEvent;

it("goes through the stages by finished turns", () => {
  const log: ProgressEvent[] = [];
  const step = (...e: ProgressEvent[]) => (log.push(...e), runProgress(log, panel()));
  expect(step()).toEqual({ stage: "start", percent: 0 });
  expect(step(round(0), answered("a", 0))).toEqual({ stage: "answers", percent: 8, done: 1, of: 3 });
  expect(step(answered("b", 0), answered("c", 0), round(1))).toEqual({ stage: "critique", percent: 25, round: 1, rounds: 2, done: 0, of: 3 });
  expect(step(answered("a", 1))).toMatchObject({ percent: 33, done: 1 });
  // An early stop goes straight to the report.
  expect(step({ type: "synthesis_start", moderator: "m" })).toEqual({ stage: "report", percent: 75 });
});

it("counts Deep Research as the longest stage", () => {
  const log = [{ type: "research_start", seats: ["a", "b"] }, { type: "researched", seat: "a", ok: false }] as ProgressEvent[];
  expect(runProgress(log, panel(true))).toEqual({ stage: "research", percent: 25, done: 1, of: 2 });
  expect(runProgress([...log, round(0)], panel(true))).toMatchObject({ stage: "answers", percent: 50 });
});

it("never goes back when a participant drops out", () => {
  const log = [round(0), ...["a", "b", "c"].map((s) => answered(s, 0)), round(1), answered("a", 1)];
  const before = runProgress(log, panel());
  const after = runProgress([...log, dropped("b")], panel());
  expect(after).toMatchObject({ done: 1, of: 2 });
  expect(after.percent).toBeGreaterThanOrEqual(before.percent);
});

it("names who has finished the stage and who has not", () => {
  expect(stageSeats([], panel())).toBeNull();
  expect(stageSeats([round(0), answered("a", 0), dropped("b")], panel())).toEqual({ done: ["a"], pending: ["c"] });
  expect(stageSeats([round(0), answered("a", 0), round(1)], panel())).toEqual({ done: [], pending: ["a", "b", "c"] });
  expect(stageSeats([round(0), { type: "synthesis_start", moderator: "m" } as ProgressEvent], panel())).toBeNull();
});

it("keeps the finished rounds of a resumed run", () => {
  expect(runProgress([resumed(1)], panel())).toEqual({ stage: "start", percent: 50 });
  expect(runProgress([resumed(-1)], panel(true))).toEqual({ stage: "start", percent: 0 });
});
