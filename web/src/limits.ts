import type { Usage } from "./types.js";

/** Deep Research asks for a confirmation when a 5-hour limit is spent past this share. */
export const RESEARCH_LIMIT_WARN = 50;

export interface HotLimit {
  provider: string;
  percent: number;
  resetsAt?: string;
}

/** Providers of the researching seats whose 5-hour limit is spent past RESEARCH_LIMIT_WARN. */
export function hotLimits(usage: Usage | null, providers: string[]): HotLimit[] {
  const out: HotLimit[] = [];
  for (const p of new Set(providers)) {
    const five = usage?.rateLimits.find((r) => r.provider === p)?.fiveHour;
    if (five && five.percent > RESEARCH_LIMIT_WARN) out.push({ provider: p, percent: five.percent, resetsAt: five.resetsAt });
  }
  return out;
}
