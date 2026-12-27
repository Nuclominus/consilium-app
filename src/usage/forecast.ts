/** What a consilium will take, judged by past ones. Pure code: the server and the web UI share it. */

export type Depth = "fast" | "standard" | "deep";
export type WindowName = "fiveHour" | "sevenDay";
export type Stage = "research" | "answers" | "critique" | "report";

/** Fewer past runs than this say too little to show a figure. */
export const MIN_RUNS = 3;
/** Newer runs tell more about today's models: older ones beyond this many are left out. */
const MAX_RUNS = 20;
/** Limits are read a little late by the providers themselves: start this long after the reset. */
const RESET_MARGIN_MS = 60_000;

export interface RunShape {
  depth: Depth;
  rounds: number;
  seats: Record<string, number>;
  research: Record<string, number>;
  moderator: string;
}

export interface LaunchPlan extends RunShape {
  earlyStop: boolean;
}

/** Tokens of one turn of a provider, by stage; absent where the provider had no such turn. */
export interface TurnWeights {
  research?: number;
  answers?: number;
  critique?: number;
  check?: number;
  report?: number;
}

export interface PastUse {
  fiveHour?: number;
  sevenDay?: number;
  /** Absent when the agents did not report tokens for every turn. */
  weights?: TurnWeights;
}

export interface PastRun extends RunShape {
  /** The moderator ended the discussion after this round. */
  stoppedAfter?: number;
  /** Length of each stage, ms; critique and check are averages of one round. */
  time: { start: number; research?: number; answers: number; critique?: number; check?: number; report: number };
  use: Record<string, PastUse>;
}

export interface LimitWindow {
  percent: number;
  resetsAt?: string;
}

export interface ProviderLimits {
  provider: string;
  fiveHour?: LimitWindow;
  sevenDay?: LimitWindow;
}

export interface ProviderForecast {
  provider: string;
  /** apiKey: pays per token, so there is no subscription limit. */
  limit: "known" | "unknown" | "apiKey";
  /** The window that runs out first. */
  window?: WindowName;
  percent?: number;
  /** Points the launch will use; absent when past runs do not tell. */
  cost?: number;
  short: boolean;
  /** When every window that falls short has been reset; only for a short one, absent when unknown. */
  resetsAt?: string;
  /** Where it will stop; only when most past runs agree. */
  stage?: Stage;
}

export interface TimeForecast {
  /** similar: same depth and providers, about as many participants; rough: only the same depth; none: too few runs. */
  basis: "similar" | "rough" | "none";
  runs: number;
  time?: { low: number; high: number };
}

export interface Forecast extends TimeForecast {
  providers: ProviderForecast[];
  /** When a launch put off until the limits reset can start; absent when nothing is short or a reset time is unknown. */
  startAt?: string;
}

const total = (r: Record<string, number>): number => Object.values(r).reduce((a, b) => a + b, 0);
const providersOf = (r: Record<string, number>): string[] => Object.keys(r).filter((p) => r[p]! > 0).sort();

function roundsLike(plan: LaunchPlan, run: PastRun): { rounds: number; checks: number } {
  const planned = plan.earlyStop ? Math.max(0, plan.rounds - 1) : 0;
  if (!plan.earlyStop || run.stoppedAfter === undefined || run.stoppedAfter >= plan.rounds) return { rounds: plan.rounds, checks: planned };
  return { rounds: run.stoppedAfter, checks: run.stoppedAfter };
}

function timeLike(plan: LaunchPlan, run: PastRun): number | null {
  const { rounds, checks } = roundsLike(plan, run);
  const { start, research, answers, critique, check, report } = run.time;
  if ((rounds && critique === undefined) || (total(plan.research) && research === undefined)) return null;
  // A run without early stop has no checks to measure; one is short next to a round.
  return start + (total(plan.research) ? research! : 0) + answers + rounds * (critique ?? 0) + checks * (check ?? 0) + report;
}

/** The provider's work stage by stage, in the order it happens; null when a weight is unknown. A check never seen counts as one more of its turns. */
function workOf(provider: string, shape: RunShape, rounds: number, checks: number, w: TurnWeights): { stage: Stage; work: number }[] | null {
  const seats = shape.seats[provider] ?? 0;
  const moderates = shape.moderator === provider;
  const steps: { stage: Stage; turns: number; weight?: number }[] = [
    { stage: "research", turns: shape.research[provider] ?? 0, weight: w.research },
    { stage: "answers", turns: seats, weight: w.answers },
  ];
  for (let r = 1; r <= rounds; r++) {
    steps.push({ stage: "critique", turns: seats, weight: w.critique });
    if (moderates && r <= checks) steps.push({ stage: "critique", turns: 1, weight: w.check ?? w.critique ?? w.answers ?? w.report });
  }
  if (moderates) steps.push({ stage: "report", turns: 1, weight: w.report });
  const needed = steps.filter((s) => s.turns > 0);
  if (needed.some((s) => s.weight === undefined)) return null;
  return needed.map((s) => ({ stage: s.stage, work: s.turns * s.weight! }));
}

const EVEN: TurnWeights = { research: 1, answers: 1, critique: 1, check: 1, report: 1 };
const sum = (steps: { work: number }[]): number => steps.reduce((n, s) => n + s.work, 0);

function costLike(plan: LaunchPlan, run: PastRun, provider: string, window: WindowName): number | null {
  const use = run.use[provider];
  const points = use?.[window];
  if (!use || points === undefined) return null;
  const { rounds, checks } = roundsLike(plan, run);
  const ranChecks = run.time.check === undefined ? 0 : (run.stoppedAfter ?? Math.max(0, run.rounds - 1));
  const weights = use.weights ?? EVEN;
  const was = workOf(provider, run, run.stoppedAfter ?? run.rounds, ranChecks, weights);
  const will = workOf(provider, plan, rounds, checks, weights);
  if (!was || !will || !sum(was)) return null;
  return (points * sum(will)) / sum(was);
}

/** The stage in which the first `share` of the provider's work ends, by most of the runs that can tell. */
function stopStage(plan: LaunchPlan, runs: PastRun[], provider: string, share: number): Stage | undefined {
  const votes = new Map<Stage, number>();
  let voters = 0;
  for (const run of runs) {
    const weights = run.use[provider]?.weights;
    const { rounds, checks } = roundsLike(plan, run);
    const steps = weights && workOf(provider, plan, rounds, checks, weights);
    if (!steps || !sum(steps)) continue;
    let left = share * sum(steps);
    const at = steps.find((s) => (left -= s.work) < 0) ?? steps.at(-1)!;
    votes.set(at.stage, (votes.get(at.stage) ?? 0) + 1);
    voters++;
  }
  const [stage, n] = [...votes].sort((a, b) => b[1] - a[1])[0] ?? [];
  return stage && voters >= MIN_RUNS && n! >= (voters * 2) / 3 ? stage : undefined;
}

function quantile(sorted: number[], q: number): number {
  const at = (sorted.length - 1) * q;
  const low = Math.floor(at);
  return sorted[low]! + (sorted[Math.ceil(at)]! - sorted[low]!) * (at - low);
}

const numbers = (list: (number | null)[]): number[] => list.filter((n) => n !== null).sort((a, b) => a - b);

function forecastProvider(plan: LaunchPlan, pools: PastRun[][], provider: string, limits: ProviderLimits | undefined, now: number): ProviderForecast {
  const windows = (["fiveHour", "sevenDay"] as const).flatMap((name) => {
    const w = limits?.[name];
    if (!w || !Number.isFinite(w.percent)) return [];
    // The provider has emptied the window since the limits were read.
    const gone = !!w.resetsAt && Date.parse(w.resetsAt) <= now;
    const percent = gone ? 0 : Math.min(100, Math.max(0, w.percent));
    const resetsAt = gone || !w.resetsAt || Number.isNaN(Date.parse(w.resetsAt)) ? undefined : w.resetsAt;
    const costs = pools.map((runs) => numbers(runs.map((r) => costLike(plan, r, provider, name)))).find((c) => c.length >= MIN_RUNS);
    const cost = costs && quantile(costs, 0.5);
    return [{ name, percent, resetsAt, cost, short: percent >= 100 || percent + (cost ?? 0) > 100, after: percent + (cost ?? 0) }];
  });
  if (!windows.length) return { provider, limit: "unknown", short: false };
  const short = windows.filter((w) => w.short);
  const share = (w: (typeof windows)[number]) => (w.percent >= 100 || !w.cost ? 0 : (100 - w.percent) / w.cost);
  const first = short.length ? short.sort((a, b) => share(a) - share(b))[0]! : windows.sort((a, b) => b.after - a.after)[0]!;
  const out: ProviderForecast = { provider, limit: "known", window: first.name, percent: first.percent, short: first.short, ...(first.cost !== undefined ? { cost: first.cost } : {}) };
  if (!first.short) return out;
  if (first.percent < 100) {
    const stage = pools.map((runs) => stopStage(plan, runs, provider, share(first))).find((x) => x);
    if (stage) out.stage = stage;
  }
  // An empty window that is still too small makes waiting useless.
  if (short.every((w) => w.resetsAt && (w.cost ?? 0) <= 100)) out.resetsAt = short.map((w) => w.resetsAt!).sort((a, b) => Date.parse(b) - Date.parse(a))[0]!;
  return out;
}

type Pools = [PastRun[], PastRun[]];

/** Similar runs, then every run of the same depth. */
function poolsFor(plan: LaunchPlan, runs: PastRun[]): Pools {
  const size = total(plan.seats);
  const providers = providersOf(plan.seats).join();
  const researches = total(plan.research) > 0;
  // Deep Research turns the depth setting off.
  const sameDepth = runs.filter((r) => total(r.research) > 0 === researches && (researches || r.depth === plan.depth));
  const similar = sameDepth.filter((r) => providersOf(r.seats).join() === providers && Math.abs(total(r.seats) - size) <= 1);
  return [similar.slice(0, MAX_RUNS), sameDepth.slice(0, MAX_RUNS)];
}

function timeFrom(plan: LaunchPlan, pools: Pools): TimeForecast {
  const times = pools.map((pool) => numbers(pool.map((r) => timeLike(plan, r))));
  const chosen = times.findIndex((t) => t.length >= MIN_RUNS);
  const ms = times[chosen];
  const wide = !!ms && ms.length < 5;
  return {
    basis: chosen === 0 ? "similar" : chosen === 1 ? "rough" : "none",
    runs: ms?.length ?? 0,
    ...(ms ? { time: { low: quantile(ms, wide ? 0 : 0.2), high: quantile(ms, wide ? 1 : 0.8) } } : {}),
  };
}

/** The time alone, without the limits. `runs` newest first. */
export const forecastTime = (plan: LaunchPlan, runs: PastRun[]): TimeForecast => timeFrom(plan, poolsFor(plan, runs));

/** `runs` newest first. */
export function forecastLaunch(plan: LaunchPlan, runs: PastRun[], limits: ProviderLimits[], apiKey: string[] = [], now = Date.now()): Forecast {
  const pools = poolsFor(plan, runs);
  const forecasts = [...new Set([...Object.keys(plan.seats).filter((p) => plan.seats[p]! > 0), plan.moderator])].map((p): ProviderForecast =>
    apiKey.includes(p) ? { provider: p, limit: "apiKey", short: false } : forecastProvider(plan, pools, p, limits.find((l) => l.provider === p), now),
  );
  const short = forecasts.filter((p) => p.short);
  const reset = short.length && short.every((p) => p.resetsAt) ? Math.max(...short.map((p) => Date.parse(p.resetsAt!))) : null;
  return {
    ...timeFrom(plan, pools),
    providers: forecasts,
    ...(reset !== null ? { startAt: new Date(Math.ceil((reset + RESET_MARGIN_MS) / 60_000) * 60_000).toISOString() } : {}),
  };
}

/** The provider to take over the seats of a short one: the one with the most room left, if anyone has enough. */
export function replacementFor(provider: string, plan: LaunchPlan, all: string[], predict: (plan: LaunchPlan) => Forecast): string | null {
  const seats = plan.seats[provider] ?? 0;
  if (!seats) return null;
  const move = (r: Record<string, number>, to: string) => ({ ...r, [provider]: 0, [to]: (r[to] ?? 0) + (r[provider] ?? 0) });
  const options = all
    .filter((p) => p !== provider)
    .map((to) => ({ to, of: predict({ ...plan, seats: move(plan.seats, to), research: move(plan.research, to) }).providers.find((p) => p.provider === to)! }))
    .filter((o) => !o.of.short);
  // A provider already in the line-up is known to be set up; then the one with a readable limit and the most room.
  const rank = (o: (typeof options)[number]) => [(plan.seats[o.to] ?? 0) > 0 || plan.moderator === o.to ? 0 : 1, o.of.limit === "unknown" ? 1 : 0, (o.of.percent ?? 0) + (o.of.cost ?? 0)];
  options.sort((a, b) => rank(a).map((x, i) => x - rank(b)[i]!).find((d) => d !== 0) ?? 0);
  return options[0]?.to ?? null;
}
