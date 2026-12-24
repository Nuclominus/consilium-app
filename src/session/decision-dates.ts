/** Calendar days as "YYYY-MM-DD" in this machine's time zone. Pure date code: the server and the web UI share it. */
export type Day = string;

/** The reminder comes at this local hour of the review day, not at midnight. */
const REMIND_HOUR = 9;

const pad = (n: number, width = 2) => String(n).padStart(width, "0");

export const dayOf = (d: Date): Day => `${pad(d.getFullYear(), 4)}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

export function dayStart(day: Day, hour = 0): Date {
  const [y = 0, m = 1, d = 1] = day.split("-").map(Number);
  return new Date(y, m - 1, d, hour);
}

export const isDay = (s: string): boolean => /^\d{4}-\d{2}-\d{2}$/.test(s) && dayOf(dayStart(s)) === s;

/** The same day `n` months later; in a shorter month it is the last day. */
export function addMonths(day: Day, n: number): Day {
  const from = dayStart(day);
  const y = from.getFullYear();
  const m = from.getMonth() + n;
  const lastDay = new Date(y, m + 1, 0).getDate();
  return dayOf(new Date(y, m, Math.min(from.getDate(), lastDay)));
}

export const isDue = (d: { reviewOn: Day; verdict?: string }, now = new Date()): boolean => !d.verdict && d.reviewOn <= dayOf(now);

export const remindAt = (reviewOn: Day): Date => dayStart(reviewOn, REMIND_HOUR);
