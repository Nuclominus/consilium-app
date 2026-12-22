import { addTokens, type TurnTokens } from "../agents/acp-agent.js";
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

/**
 * The first limits each provider reported within one session. Stands in for the reading at the
 * start when that one is stale (Claude reports limits only while it works).
 */
export function earliestRateLimits(result: ConsiliumResult): ProviderRateLimits[] {
  const providerOf = new Map(result.seats.map((s) => [s.id, s.provider as string]));
  const found = new Map<string, ProviderRateLimits>();
  for (const t of result.turns) {
    const provider = providerOf.get(t.seat) ?? (t.seat.startsWith("moderator") ? result.moderator.provider : undefined);
    if (!provider || found.has(provider)) continue;
    for (const e of t.events) {
      if (e.type !== "other" || e.update !== "usage_update") continue;
      const limits = readLimits(e.data);
      if (limits) {
        found.set(provider, { provider, at: result.startedAt, ...limits });
        break;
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

/** How much of a subscription window one consilium used, in percentage points. */
export interface WindowSpend {
  /** Percentage points used during the session (never negative). */
  points: number;
  /** The window reset during the session, so `points` counts only the use after the reset. */
  reset?: boolean;
}

export interface LimitSpend {
  provider: string;
  fiveHour?: WindowSpend;
  sevenDay?: WindowSpend;
}

/**
 * Limits a session used: the difference between the limits read when it started and when it
 * finished, per provider that took part. A provider missing from either reading is left out.
 * The windows are shared with everything else on the account, so this is an upper bound.
 */
export function limitsSpent(before: ProviderRateLimits[], after: ProviderRateLimits[], providers: string[], startedAt: string): LimitSpend[] {
  const out: LimitSpend[] = [];
  const started = Date.parse(startedAt);
  for (const provider of new Set(providers)) {
    const b = before.find((l) => l.provider === provider);
    const a = after.find((l) => l.provider === provider);
    // A reading from before the session cannot tell what it used.
    if (!a || Date.parse(a.at) < started) continue;
    const spend = (from?: RateLimitWindow, to?: RateLimitWindow): WindowSpend | undefined => {
      if (!to) return undefined;
      // A window that was due to reset before the end was emptied in between.
      const reset = !!from?.resetsAt && Date.parse(from.resetsAt) > started && Date.parse(from.resetsAt) <= Date.parse(a.at);
      if (reset) return { points: to.percent, reset: true };
      if (!from) return undefined;
      return { points: Math.max(0, to.percent - from.percent) };
    };
    const fiveHour = spend(b?.fiveHour, a.fiveHour);
    const sevenDay = spend(b?.sevenDay, a.sevenDay);
    if (fiveHour || sevenDay) out.push({ provider, ...(fiveHour ? { fiveHour } : {}), ...(sevenDay ? { sevenDay } : {}) });
  }
  return out;
}

/** Tokens one provider used in a consilium, summed over every turn its agents reported. */
export interface ProviderTokens extends TurnTokens {
  provider: string;
}

/** Tokens per provider across the session's turns; providers that reported none are left out. */
export function tokensUsed(result: ConsiliumResult): ProviderTokens[] {
  const providerOf = new Map(result.seats.map((s) => [s.id, s.provider as string]));
  const byProvider = new Map<string, TurnTokens[]>();
  for (const t of result.turns) {
    if (!t.tokens) continue;
    const provider = providerOf.get(t.seat) ?? (t.seat.startsWith("moderator") ? result.moderator.provider : undefined);
    if (!provider) continue;
    byProvider.set(provider, [...(byProvider.get(provider) ?? []), t.tokens]);
  }
  return [...byProvider].map(([provider, list]) => ({ provider, ...addTokens(...list) }));
}

/**
 * Roughly how many percentage points of its provider's 5-hour window one more turn of each seat
 * (and of the moderator) uses, from what this session used. Seats whose window reset meanwhile,
 * or whose limits are unknown, are left out.
 */
export function turnCosts(result: ConsiliumResult, spent: LimitSpend[]): Record<string, number> {
  const out: Record<string, number> = {};
  const seats = [...result.seats.map((s) => ({ id: s.id, provider: s.provider as string })), { id: "moderator", provider: result.moderator.provider as string }];
  // Cached input counts for about a tenth of fresh input.
  const weight = (t: TurnTokens) => t.input + t.output + t.cachedWrite + t.cachedRead / 10;
  for (const s of seats) {
    const window = spent.find((l) => l.provider === s.provider)?.fiveHour;
    if (!window || window.reset) continue;
    const ofProvider = result.turns.filter((t) => t.ok && seats.find((x) => x.id === t.seat)?.provider === s.provider);
    const own = ofProvider.filter((t) => t.seat === s.id && t.kind !== "title" && t.kind !== "research");
    if (!own.length) continue;
    const total = ofProvider.reduce((n, t) => n + (t.tokens ? weight(t.tokens) : 0), 0);
    out[s.id] = total > 0 && ofProvider.every((t) => t.tokens) ? (window.points * own.reduce((n, t) => n + weight(t.tokens!), 0)) / own.length / total : window.points / ofProvider.length;
  }
  return out;
}
