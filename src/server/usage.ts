import type { ConsiliumResult } from "../orchestrator/orchestrator.js";

export interface RateLimitWindow {
  /** 0..100 */
  percent: number;
  resetsAt?: string;
}

export interface ProviderRateLimits {
  provider: string;
  at: string;
  fiveHour?: RateLimitWindow;
  sevenDay?: RateLimitWindow;
}

/**
 * The newest subscription limits an agent reported. Only claude-agent-acp sends them today,
 * in `usage_update._meta["_claude/rateLimit"]`. The shape is not documented, so this reads it
 * defensively: any `five_hour` / `seven_day` object with a numeric utilization.
 */
export function latestRateLimits(results: ConsiliumResult[]): ProviderRateLimits[] {
  const found = new Map<string, ProviderRateLimits>();
  for (const r of results) {
    const providerOf = new Map(r.seats.map((s) => [s.id, s.provider as string]));
    providerOf.set("moderator", r.moderator.provider);
    for (const t of [...r.turns].reverse()) {
      const provider = providerOf.get(t.seat) ?? (t.seat.startsWith("moderator") ? r.moderator.provider : undefined);
      if (!provider || found.has(provider)) continue;
      for (const e of [...t.events].reverse()) {
        if (e.type !== "other" || e.update !== "usage_update") continue;
        const limits = readLimits(e.data);
        if (limits) {
          found.set(provider, { provider, at: r.finishedAt, ...limits });
          break;
        }
      }
    }
  }
  return [...found.values()];
}

export function readLimits(data: unknown): Pick<ProviderRateLimits, "fiveHour" | "sevenDay"> | null {
  const meta = (data as { _meta?: Record<string, unknown> } | undefined)?._meta;
  const raw = meta?.["_claude/rateLimit"];
  if (!raw || typeof raw !== "object") return null;
  const pick = (key: string): RateLimitWindow | undefined => {
    const w = findKey(raw, key);
    if (!w || typeof w !== "object") return undefined;
    const o = w as Record<string, unknown>;
    const u = [o.utilization, o.used_percent, o.percent].find((v) => typeof v === "number") as number | undefined;
    if (u === undefined) return undefined;
    const percent = u <= 1 ? Math.round(u * 100) : Math.round(u);
    const reset = [o.resets_at, o.resetsAt, o.reset_at].find((v) => typeof v === "string" || typeof v === "number");
    return { percent, ...(reset !== undefined ? { resetsAt: typeof reset === "number" ? new Date(reset * (reset < 1e12 ? 1000 : 1)).toISOString() : reset } : {}) };
  };
  const fiveHour = pick("five_hour");
  const sevenDay = pick("seven_day");
  return fiveHour || sevenDay ? { fiveHour, sevenDay } : null;
}

function findKey(obj: unknown, key: string, depth = 0): unknown {
  if (!obj || typeof obj !== "object" || depth > 4) return undefined;
  const o = obj as Record<string, unknown>;
  if (key in o) return o[key];
  for (const v of Object.values(o)) {
    const hit = findKey(v, key, depth + 1);
    if (hit !== undefined) return hit;
  }
  return undefined;
}

/**
 * A window whose reset time has passed was emptied by the provider since the limits were read:
 * show it as unused rather than as the stale figure. Its next reset time is unknown.
 */
export function expireWindows(l: ProviderRateLimits, now = new Date()): ProviderRateLimits {
  const fresh = (w?: RateLimitWindow): RateLimitWindow | undefined => (w?.resetsAt && Date.parse(w.resetsAt) <= now.getTime() ? { percent: 0 } : w);
  return { ...l, fiveHour: fresh(l.fiveHour), sevenDay: fresh(l.sevenDay) };
}
