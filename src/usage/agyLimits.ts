import { environmentReady } from "../process/environment.js";
import { runProcess } from "../process/runner.js";
import { subscriptionEnv } from "../agents/providers.js";
import type { ProviderRateLimits, RateLimitWindow } from "../server/usage.js";

interface AgyBucket {
  id?: string;
  window?: string;
  remaining_fraction?: number;
  reset_time?: string;
}

/**
 * Reads the Google plan limits for Gemini the way `/usage` does in Antigravity CLI:
 * `agy usage --json` (agy 1.5.22+). It answers from the account, with no model turn and no
 * tokens spent. Returns null when agy is missing, too old, signed in with an API key, or silent.
 */
export async function readAgyLimits(timeoutMs = 15_000): Promise<ProviderRateLimits | null> {
  await environmentReady();
  const run = await runProcess("agy", ["usage", "--json"], {
    timeoutMs,
    env: subscriptionEnv({ AGY_CLI_DISABLE_AUTO_UPDATE: "1" }),
  });
  if (!run.ok) return null;
  try {
    return agyLimitsFrom(JSON.parse(run.stdout));
  } catch {
    return null;
  }
}

/**
 * Maps the `agy usage --json` answer to our five-hour / seven-day windows. Only the Gemini
 * buckets (`gemini-5h`, `gemini-weekly`) count; the "Claude and GPT models" group is the quota
 * for third-party models inside Antigravity and says nothing about Gemini.
 * agy reports what is LEFT (0..1); we show what is USED (0..100).
 */
export function agyLimitsFrom(answer: unknown, now = new Date()): ProviderRateLimits | null {
  const groups = findGroups(answer);
  if (!groups) return null;
  const out: ProviderRateLimits = { provider: "gemini", at: now.toISOString() };
  for (const g of groups) {
    const buckets = (g as { buckets?: unknown })?.buckets;
    if (!Array.isArray(buckets)) continue;
    for (const b of buckets as AgyBucket[]) {
      if (!b || typeof b.id !== "string" || !b.id.startsWith("gemini-")) continue;
      if (typeof b.remaining_fraction !== "number") continue;
      const left = Math.min(1, Math.max(0, b.remaining_fraction));
      const win: RateLimitWindow = { percent: Math.round((1 - left) * 100) };
      const reset = b.reset_time ? Date.parse(b.reset_time) : NaN;
      // A missing reset comes back as the epoch (1970-01-01): treat it as unknown.
      if (Number.isFinite(reset) && reset > 0) win.resetsAt = new Date(reset).toISOString();
      const w = (b.window ?? b.id).toLowerCase();
      if (/5h|hour/.test(w)) out.fiveHour ??= win;
      else if (/week|7d/.test(w)) out.sevenDay ??= win;
    }
  }
  return out.fiveHour || out.sevenDay ? out : null;
}

/** `groups` sits under `command.data` today; look a few levels deep in case it moves. */
function findGroups(obj: unknown, depth = 0): unknown[] | null {
  if (!obj || typeof obj !== "object" || depth > 4) return null;
  const o = obj as Record<string, unknown>;
  if (Array.isArray(o.groups)) return o.groups;
  for (const v of Object.values(o)) {
    const hit = findGroups(v, depth + 1);
    if (hit) return hit;
  }
  return null;
}
