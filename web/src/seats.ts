import { seatColors } from "../../src/session/seat-colors.js";
import type { Seat } from "./types.js";

/** A seat as the views draw it. */
export type SessionSeat = Seat & { color: number; number?: number };

/** The same names told apart: "Analyst" twice becomes "Analyst 1" and "Analyst 2". */
export function numbered<T>(items: T[], key: (item: T) => string): (number | undefined)[] {
  const all = items.map(key);
  return all.map((k, i) => (all.indexOf(k) === all.lastIndexOf(k) ? undefined : all.slice(0, i + 1).filter((x) => x === k).length));
}

/** Seats from the log with a colour each, and numbers for a role that sits at the table twice. */
export function dressSeats(seats: Seat[]): SessionSeat[] {
  const colors = seatColors(seats);
  const numbers = numbered(seats, (s) => `${s.role.title}|${s.stance ?? ""}`);
  return seats.map((s, i) => ({ ...s, color: colors[i]!, ...(numbers[i] ? { number: numbers[i] } : {}) }));
}
