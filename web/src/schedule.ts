import type { Schedule } from "../../src/session/schedule";
import { locale, t } from "./i18n";

export { nextAfterRun, type Schedule } from "../../src/session/schedule";

/** Literal strings so the i18n key check can see them. */
const WEEKDAYS = [
  { short: () => t("Mon"), every: () => t("Every Monday"), on: () => t("on Monday") },
  { short: () => t("Tue"), every: () => t("Every Tuesday"), on: () => t("on Tuesday") },
  { short: () => t("Wed"), every: () => t("Every Wednesday"), on: () => t("on Wednesday") },
  { short: () => t("Thu"), every: () => t("Every Thursday"), on: () => t("on Thursday") },
  { short: () => t("Fri"), every: () => t("Every Friday"), on: () => t("on Friday") },
  { short: () => t("Sat"), every: () => t("Every Saturday"), on: () => t("on Saturday") },
  { short: () => t("Sun"), every: () => t("Every Sunday"), on: () => t("on Sunday") },
];

export const weekdays = () => WEEKDAYS.map((d) => ({ short: d.short(), full: d.every() }));

const isoWeekday = (d: Date) => d.getDay() || 7;

export const defaultSchedule = (now = new Date()): Schedule => ({ every: "week", weekday: isoWeekday(now), monthday: now.getDate(), time: "09:00", deferOnLimit: true });

/** "Every Monday, 09:00": the chip, the button on the series page. */
export function scheduleLabel(s: Schedule): string {
  if (s.every === "10min") return t("Every 10 minutes");
  const day = s.every === "day" ? t("Every day") : s.every === "week" ? WEEKDAYS[(s.weekday ?? 1) - 1]!.every() : t("Monthly on day {n}", { n: s.monthday ?? 1 });
  return `${day}, ${s.time}`;
}

const pad = (n: number) => String(n).padStart(2, "0");

export const clock = (d: Date) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;

export const dayLabel = (d: Date) => d.toLocaleDateString(locale(), { day: "numeric", month: "long" });

/** A run's day, with the time when `others` has another run on that day. */
export function runLabel(at: string, others: string[]): string {
  const d = new Date(at);
  return others.some((o) => o !== at && new Date(o).toDateString() === d.toDateString()) ? `${dayLabel(d)}, ${clock(d)}` : dayLabel(d);
}

/** "on Monday, December 28, at 09:00" */
export const whenLabel = (d: Date) => t("{weekday}, {date}, at {time}", { weekday: WEEKDAYS[isoWeekday(d) - 1]!.on(), date: dayLabel(d), time: clock(d) });
