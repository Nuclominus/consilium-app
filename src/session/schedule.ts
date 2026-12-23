/** When a recurring consilium runs. Pure date code: the server and the web UI share it. */
export interface Schedule {
  /** "10min" is for trying series out: only dev builds offer and run it. */
  every: "10min" | "day" | "week" | "month";
  /** 1 (Monday) to 7 (Sunday); weekly only. */
  weekday?: number;
  /** 1 to 31; monthly only. In a shorter month it is the last day. */
  monthday?: number;
  /** Local time, "HH:MM"; not used by "10min". */
  time: string;
  /** Short of the 5-hour limit: wait for its reset; otherwise that run is skipped. */
  deferOnLimit: boolean;
}

/** Runs of one series keep at least this distance, so "daily at 9" set up at 8:30 does not run twice in a row. */
const MIN_GAP_MS = 6 * 60 * 60_000;

const TEN_MINUTES_MS = 10 * 60_000;

export const minGap = (s: Schedule): number => (s.every === "10min" ? 0 : MIN_GAP_MS);

/** The first planned moment strictly after `after`, in this machine's time zone. */
export function nextRun(s: Schedule, after: Date): Date {
  if (s.every === "10min") return new Date(after.getTime() + TEN_MINUTES_MS);
  const [hour = 9, minute = 0] = s.time.split(":").map(Number);
  const y = after.getFullYear();
  const m = after.getMonth();
  if (s.every === "month") {
    for (let i = 0; ; i++) {
      const lastDay = new Date(y, m + i + 1, 0).getDate();
      const at = new Date(y, m + i, Math.min(s.monthday ?? 1, lastDay), hour, minute);
      if (at > after) return at;
    }
  }
  for (let i = 0; ; i++) {
    const at = new Date(y, m, after.getDate() + i, hour, minute);
    if (at > after && (s.every === "day" || (at.getDay() || 7) === (s.weekday ?? 1))) return at;
  }
}

/** The run after one that starts (or was made) at `last`. */
export function nextAfterRun(s: Schedule, last: Date, now = last): Date {
  return nextRun(s, new Date(Math.max(now.getTime(), last.getTime() + minGap(s))));
}
