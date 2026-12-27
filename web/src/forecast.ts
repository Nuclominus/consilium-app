import { useEffect, useState } from "preact/hooks";
import { type Forecast, forecastLaunch, forecastTime, type LaunchPlan, type PastRun, type ProviderForecast, replacementFor, type TimeForecast } from "../../src/usage/forecast";
import { api } from "./api";
import { locale, t, tn } from "./i18n";
import { PROVIDER_NAMES } from "./model";
import { clock, whenLabel } from "./schedule";
import type { Depth, Usage } from "./types";
import type { LineupSeat } from "./lineup";
import { PROVIDERS } from "./views/PanelEditor";
import { DEPTHS } from "./views/sessionOptions";

export interface ForecastHistory {
  runs: PastRun[];
  apiKey: string[];
}

export interface LaunchForecast {
  now: Forecast;
  /** The same launch at every depth; empty with Deep Research, which turns the depth off. */
  depths: { id: Depth; label: string; forecast: Forecast }[];
  /** Who can take over the seats of a provider that falls short. */
  replacement: (provider: string) => string | null;
}

/** How long past runs took; null until it is read, and for good when it cannot be. */
export function useRunTimes(on: boolean): PastRun[] | null {
  const [runs, setRuns] = useState<PastRun[] | null>(null);
  useEffect(() => {
    if (!on || runs) return;
    let live = true;
    api.runTimes().then(
      (h) => live && setRuns(h.runs),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [on]);
  return runs;
}

/** Past runs with their use of the limits: read when the forecast is opened. */
export function useForecastHistory(): ForecastHistory | "loading" | "failed" {
  const [history, setHistory] = useState<ForecastHistory | "loading" | "failed">("loading");
  useEffect(() => {
    let live = true;
    api.forecast().then(
      (h) => live && setHistory(h),
      () => live && setHistory("failed"),
    );
    return () => {
      live = false;
    };
  }, []);
  return history;
}

export interface LaunchChoice {
  depth: Depth;
  rounds: number;
  earlyStop: boolean;
  seats: LineupSeat[];
  research: string[];
  moderator: string;
}

const count = (list: LineupSeat[]) => list.reduce<Record<string, number>>((n, s) => ({ ...n, [s.provider]: (n[s.provider] ?? 0) + 1 }), {});

const planOf = (a: LaunchChoice): LaunchPlan => ({ depth: a.depth, rounds: a.rounds, earlyStop: a.earlyStop, seats: count(a.seats), research: count(a.seats.filter((s) => a.research.includes(s.id))), moderator: a.moderator });

/** Null without enough past runs, or when it fails: the time then simply does not show. */
export function launchTime(runs: PastRun[] | null, a: LaunchChoice): { range: string; basis: string } | null {
  if (!runs) return null;
  try {
    const f = forecastTime(planOf(a), runs);
    const range = timeRange(f);
    return range ? { range, basis: basisLabel(f) } : null;
  } catch {
    return null;
  }
}

/** Null when it cannot be computed. */
export function launchForecast(history: ForecastHistory, usage: Usage | null, a: LaunchChoice): LaunchForecast | null {
  try {
    const plan = planOf(a);
    const predict = (p: LaunchPlan) => forecastLaunch(p, history.runs, usage?.rateLimits ?? [], history.apiKey);
    return {
      now: predict(plan),
      depths: a.research.length ? [] : DEPTHS.map((d) => ({ ...d, forecast: predict({ ...plan, depth: d.id }) })),
      replacement: (provider) => replacementFor(provider, plan, PROVIDERS, predict),
    };
  } catch {
    return null;
  }
}

export const providerName = (p: string) => PROVIDER_NAMES[p] ?? p;

const listOf = (names: string[]) => new Intl.ListFormat(locale(), { type: "conjunction" }).format(names);

export const shortNames = (f: Forecast) => listOf(f.providers.filter((p) => p.short).map((p) => providerName(p.provider)));

/** "18–25 min"; null without enough past runs. */
export function timeRange(f: TimeForecast): string | null {
  if (!f.time) return null;
  const [low, high] = [f.time.low, f.time.high].map((ms) => Math.max(1, Math.round(ms / 60_000))) as [number, number];
  return low === high ? t("about {m} min", { m: low }) : t("{low}–{high} min", { low, high });
}

export function basisLabel(f: TimeForecast): string {
  if (f.basis === "similar") return tn(f.runs, "From {n} similar run", "From {n} similar runs");
  if (f.basis === "rough") return tn(f.runs, "Rough estimate from {n} run with another line-up", "Rough estimate from {n} runs with other line-ups");
  return t("Too few past runs to estimate the time");
}

/** Under a depth's time: whether every limit is enough, as far as it is known. */
export function verdict(f: Forecast): { text: string; short: boolean } {
  if (f.providers.some((p) => p.short)) return { text: t("{names} short", { names: shortNames(f) }), short: true };
  if (f.providers.every((p) => p.limit === "apiKey" || p.cost !== undefined)) return { text: t("enough for everyone"), short: false };
  return { text: f.providers.some((p) => p.limit === "unknown") ? t("not all limits are known") : t("the use is not known yet"), short: false };
}

const percent = (n: number) => Math.round(n);

/** Rounded so that the figures never contradict the verdict. */
export function useLabel(p: ProviderForecast): string {
  if (p.limit === "apiKey") return t("API key, no subscription limit");
  if (p.limit === "unknown") return t("remaining limit unknown");
  const now = percent(p.percent!);
  if (p.percent! >= 100) return t("the limit is used up");
  if (p.cost === undefined) return t("{p}% now, the use cannot be estimated yet", { p: now });
  if (p.short) return t("{p}% now, about {by}% short", { p: now, by: Math.max(1, percent(p.percent! + p.cost - 100)) });
  return t("{p}% now, about {after}% after", { p: now, after: percent(p.percent! + p.cost) });
}

/** "at 16:40" today, "on Monday, December 28, at 09:00" otherwise. */
export function whenText(iso: string): string {
  const d = new Date(iso);
  return d.toDateString() === new Date().toDateString() ? t("at {time}", { time: clock(d) }).replace(" ", "\u00a0") : whenLabel(d);
}

export function stopText(p: ProviderForecast): string {
  const name = providerName(p.provider);
  const stop =
    p.percent! >= 100
      ? t("{name} has no limit left.", { name })
      : p.stage === "research"
        ? t("{name} will stop during the research.", { name })
        : p.stage === "answers"
          ? t("{name} will stop during the first answers.", { name })
          : p.stage === "critique"
            ? t("{name} will stop in the middle of the critique.", { name })
            : p.stage === "report"
              ? t("{name} will stop while writing the report.", { name })
              : t("{name} will stop midway.", { name });
  return p.resetsAt ? `${stop} ${t("The limit resets {when}.", { when: whenText(p.resetsAt) })}` : stop;
}
