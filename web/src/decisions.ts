import { dayStart, isDue, type Day } from "../../src/session/decision-dates.js";
import type { Decision } from "./types.js";

export { addMonths, dayOf, dayStart, isDay, type Day } from "../../src/session/decision-dates.js";

export type DecisionFilter = "all" | "waiting" | "checked";

export const countDecisions = (all: Decision[]): Record<DecisionFilter, number> => {
  const checked = all.filter((d) => d.verdict).length;
  return { all: all.length, waiting: all.length - checked, checked };
};

const byReview = (a: Decision, b: Decision) => a.reviewOn.localeCompare(b.reviewOn);

/** The decisions to check now, the longest overdue first. */
export const dueFirst = (all: Decision[], now = new Date()): Decision[] => all.filter((d) => isDue(d, now)).sort(byReview);

/** Waiting ones by review day, then checked ones, the latest check first. */
export function listOrder(all: Decision[], filter: DecisionFilter): Decision[] {
  const waiting = all.filter((d) => !d.verdict).sort(byReview);
  const checked = all.filter((d) => d.verdict).sort((a, b) => (b.reviewedOn ?? "").localeCompare(a.reviewedOn ?? ""));
  return filter === "all" ? [...waiting, ...checked] : filter === "waiting" ? waiting : checked;
}

const HALF_YEAR_MS = 183 * 86_400_000;

/** A day without its year would leave a doubt: it is in another year and over half a year away. */
export function needsYear(day: Day, now = new Date()): boolean {
  const d = dayStart(day);
  return d.getFullYear() !== now.getFullYear() && Math.abs(d.getTime() - now.getTime()) > HALF_YEAR_MS;
}
