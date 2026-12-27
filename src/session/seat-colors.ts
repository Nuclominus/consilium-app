/** Colours of the participants' bubbles; teal is not among them, it is the moderator's. */
export const SEAT_COLOR_COUNT = 8;

/** The least used colour, the first of them when several are equal: a free one while there is any. */
export function freeColor(taken: number[]): number {
  const uses = Array.from({ length: SEAT_COLOR_COUNT }, (_, c) => taken.filter((x) => x === c).length);
  return uses.indexOf(Math.min(...uses));
}

/** A colour for every seat: its own when it has one, otherwise the first free one. */
export function seatColors(seats: { color?: number }[]): number[] {
  const own = seats.map((s) => (Number.isInteger(s.color) && s.color! >= 0 && s.color! < SEAT_COLOR_COUNT ? s.color! : null));
  const taken = own.filter((c) => c !== null);
  return own.map((c) => {
    if (c !== null) return c;
    const next = freeColor(taken);
    taken.push(next);
    return next;
  });
}
