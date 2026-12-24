import { addMonths, dayOf, dayStart, isDay, type Day } from "../../src/session/decision-dates.js";

/** The days a person may pick; either end can be open. */
export interface DayLimits {
  min?: Day;
  max?: Day;
}

export type Opened = "field" | "button" | null;

/** One click opens the calendar and the next one closes it, wherever on the field each lands. */
export const toggled = (open: Opened, by: Exclude<Opened, null>): Opened => (open ? null : by);

export const allowed = (day: Day, { min, max }: DayLimits): boolean => (!min || day >= min) && (!max || day <= max);

export const clampDay = (day: Day, { min, max }: DayLimits): Day => (min && day < min ? min : max && day > max ? max : day);

export function addDays(day: Day, n: number): Day {
  const d = dayStart(day);
  return dayOf(new Date(d.getFullYear(), d.getMonth(), d.getDate() + n));
}

/** 0 for Monday. */
const weekday = (day: Day): number => (dayStart(day).getDay() + 6) % 7;

export const monthOf = (day: Day): Day => `${day.slice(0, 7)}-01`;

/** Six weeks from Monday, so that the calendar keeps its height; days of other months are null. */
export function monthWeeks(day: Day): (Day | null)[][] {
  const month = monthOf(day);
  const start = addDays(month, -weekday(month));
  return Array.from({ length: 6 }, (_, w) =>
    Array.from({ length: 7 }, (_, d) => {
      const it = addDays(start, w * 7 + d);
      return monthOf(it) === month ? it : null;
    }),
  );
}

/** Whether the month `n` months away has a day to pick. */
export function hasMonth(day: Day, n: number, { min, max }: DayLimits): boolean {
  const month = addMonths(monthOf(day), n);
  return (!min || month >= monthOf(min)) && (!max || month <= monthOf(max));
}

const YEARS_AROUND = 20;

export function yearsFor(day: Day, today: Day, { min, max }: DayLimits): number[] {
  const year = (d: Day) => dayStart(d).getFullYear();
  const from = min ? year(min) : Math.min(year(today), year(day)) - YEARS_AROUND;
  const to = max ? year(max) : Math.max(year(today), year(day), from) + YEARS_AROUND;
  return Array.from({ length: Math.max(1, to - from + 1) }, (_, i) => from + i);
}

/** The day a key moves to, or null when the key does not move. */
export function dayForKey(day: Day, key: string, shift: boolean, limits: DayLimits): Day | null {
  const moves: Record<string, () => Day> = {
    ArrowLeft: () => addDays(day, -1),
    ArrowRight: () => addDays(day, 1),
    ArrowUp: () => addDays(day, -7),
    ArrowDown: () => addDays(day, 7),
    Home: () => addDays(day, -weekday(day)),
    End: () => addDays(day, 6 - weekday(day)),
    PageUp: () => addMonths(day, shift ? -12 : -1),
    PageDown: () => addMonths(day, shift ? 12 : 1),
  };
  const move = moves[key];
  return move ? clampDay(move(), limits) : null;
}

type Part = "day" | "month" | "year";

const orderOf = (locale: string): Part[] =>
  new Intl.DateTimeFormat(locale, { day: "2-digit", month: "2-digit", year: "numeric" })
    .formatToParts(new Date(2000, 0, 1))
    .map((p) => p.type)
    .filter((p): p is Part => p === "day" || p === "month" || p === "year");

/** "24.12.2026" or "12/24/2026": the way the language writes a date in digits. */
export const formatDay = (day: Day, locale: string): string =>
  isDay(day) ? new Intl.DateTimeFormat(locale, { day: "2-digit", month: "2-digit", year: "numeric" }).format(dayStart(day)) : day;

/** A typed date in the language's order or as YYYY-MM-DD; null until it is a whole real day. */
export function parseDay(text: string, locale: string): Day | null {
  const parts = text.trim().split(/[\s./-]+/).filter(Boolean);
  if (parts.length !== 3 || parts.some((p) => !/^\d+$/.test(p))) return null;
  const order: Part[] = parts[0]!.length === 4 ? ["year", "month", "day"] : orderOf(locale);
  const get = (p: Part) => parts[order.indexOf(p)]!;
  const day = `${get("year")}-${get("month").padStart(2, "0")}-${get("day").padStart(2, "0")}`;
  return isDay(day) ? day : null;
}

/** "January 2027"; built by hand because Ukrainian adds an abbreviation for "year". */
export function monthTitle(day: Day, locale: string): string {
  const d = dayStart(day);
  const name = d.toLocaleDateString(locale, { month: "long" });
  return `${name.charAt(0).toLocaleUpperCase(locale)}${name.slice(1)} ${d.getFullYear()}`;
}

export function weekdayNames(locale: string): { short: string; long: string }[] {
  // 1 January 2024 was a Monday.
  return Array.from({ length: 7 }, (_, i) => {
    const d = new Date(2024, 0, 1 + i);
    return { short: d.toLocaleDateString(locale, { weekday: "short" }), long: d.toLocaleDateString(locale, { weekday: "long" }) };
  });
}

const GAP = 4;
const EDGE = 8;

/** Under the field, else over it, else beside it, so that the field stays in reach while there is room. */
export function placeCalendar(field: { left: number; right: number; top: number; bottom: number }, size: { w: number; h: number }, view: { w: number; h: number }): { left: number; top: number } {
  const inX = (x: number) => Math.max(EDGE, Math.min(x, view.w - EDGE - size.w));
  const inY = (y: number) => Math.max(EDGE, Math.min(y, view.h - EDGE - size.h));
  const below = field.bottom + GAP;
  const above = field.top - GAP - size.h;
  if (inY(below) === below) return { left: inX(field.left), top: below };
  if (inY(above) === above) return { left: inX(field.left), top: above };
  const right = field.right + GAP;
  const left = field.left - GAP - size.w;
  return { left: inX(right) === right ? right : inX(left), top: inY(below) };
}
