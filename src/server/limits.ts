import { readAgyLimits } from "../usage/agyLimits.js";
import { readCodexLimits } from "../usage/codexLimits.js";
import type { SessionManager } from "./sessions.js";
import { latestRateLimits, type ProviderRateLimits } from "./usage.js";

/** The reader of the current provider limits, with its one-minute cache of the slow direct answers. */
export function limitsReader(opts: { sessions: () => SessionManager; liveLimits?: boolean }): (fresh?: boolean) => Promise<ProviderRateLimits[]> {
  // codex app-server takes a few seconds to start: keep its answer for a minute, share one read.
  let codexCache: { at: number; value: Promise<ProviderRateLimits | null> } | null = null;
  const codexLimits = () => {
    if (!codexCache || Date.now() - codexCache.at > 60_000) codexCache = { at: Date.now(), value: readCodexLimits() };
    return codexCache.value;
  };
  let agyCache: { at: number; value: Promise<ProviderRateLimits | null> } | null = null;
  const agyLimits = () => {
    if (!agyCache || Date.now() - agyCache.at > 60_000) agyCache = { at: Date.now(), value: readAgyLimits() };
    return agyCache.value;
  };

  /**
   * The newest limits of every provider: Claude from its latest session, Gemini and GPT asked
   * directly. `fresh` skips the one-minute cache (a session's start and end).
   */
  const currentLimits = async (fresh = false): Promise<ProviderRateLimits[]> => {
    if (fresh) codexCache = agyCache = null;
    const rateLimits = latestRateLimits(await opts.sessions().recentResults(5));
    const live = opts.liveLimits ? (await Promise.all([codexLimits(), agyLimits()])).filter((l) => l !== null) : [];
    for (const l of live) rateLimits.splice(0, rateLimits.length, ...rateLimits.filter((r) => r.provider !== l.provider), l);
    return rateLimits;
  };

  return currentLimits;
}
