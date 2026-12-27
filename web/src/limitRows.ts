import { locale, t } from "./i18n";
import { PROVIDER_NAMES } from "./model";
import type { Usage } from "./types";

const PROVIDERS = ["claude", "gemini", "gpt"] as const;

export interface Limit {
  provider: string;
  percent: number | null;
  window: string;
  /** Everything known about it in one line. */
  note: string;
  details: string;
}

export const LIMIT_COLORS: Record<string, string> = { claude: "var(--seat-1)", gemini: "var(--seat-2)", gpt: "var(--seat-3)" };

export function limitsOf(usage: Usage | null): Limit[] {
  return PROVIDERS.map((p) => {
    const l = usage?.rateLimits.find((r) => r.provider === p);
    const lim = l?.fiveHour ?? l?.sevenDay;
    const row = usage?.providers.find((r) => r.provider === p);
    const resets = lim?.resetsAt ? new Date(lim.resetsAt).toLocaleString(locale(), { weekday: "short", hour: "2-digit", minute: "2-digit" }) : null;
    const parts = [
      lim ? (l?.fiveHour ? t("5-hour limit: {p}%", { p: lim.percent }) : t("weekly limit: {p}%", { p: lim.percent })) : t("remaining limit unknown"),
      l?.fiveHour && l.sevenDay ? t("week {p}%", { p: l.sevenDay.percent }) : "",
      resets ? t("resets {when}", { when: resets }) : "",
      // Claude reports limits only during a consilium, so its figure can be old.
      l && Date.now() - Date.parse(l.at) > 10 * 60_000 ? t("as of {when}", { when: new Date(l.at).toLocaleString(locale(), { weekday: "short", hour: "2-digit", minute: "2-digit" }) }) : "",
      row ? t("this month {s} sess., {t} answers, ~{m} min", { s: row.sessions, t: row.turns, m: row.minutes }) : t("not used this month"),
    ].filter(Boolean);
    return { provider: p, percent: lim ? lim.percent : null, window: l?.fiveHour ? t("5 h") : t("week"), note: `${PROVIDER_NAMES[p]}: ${parts.join(" · ")}`, details: parts.join(" · ") };
  });
}
