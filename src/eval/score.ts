import type { Panel } from "../config/schema.js";
import type { TurnHistory } from "../server/sessions.js";
import type { ColumnScore, EvalColumn, EvalRun, Forecast } from "./types.js";

export function scores(run: EvalRun): ColumnScore[] {
  return run.columns.map((c) => {
    const cells = run.cells.filter((x) => x.column === c.id);
    const graded = cells.filter((x) => x.status === "correct" || x.status === "wrong");
    const correct = graded.filter((x) => x.status === "correct").length;
    const timed = graded.filter((x) => x.durationMs !== undefined);
    const points = new Map<string, number>();
    for (const l of cells.flatMap((x) => x.limits ?? [])) if (l.fiveHour) points.set(l.provider, (points.get(l.provider) ?? 0) + l.fiveHour.points);
    return {
      column: c.id,
      correct,
      graded: graded.length,
      failed: cells.filter((x) => x.status === "failed").length,
      accuracy: graded.length ? Math.round((correct / graded.length) * 100) : null,
      avgMs: timed.length ? Math.round(timed.reduce((a, x) => a + x.durationMs!, 0) / timed.length) : null,
      tokens: cells.reduce((a, x) => a + (x.tokens ? x.tokens.input + x.tokens.output + x.tokens.cachedRead + x.tokens.cachedWrite : 0), 0),
      limits: [...points].map(([provider, p]) => ({ provider, points: p })),
      dropped: cells.reduce((a, x) => a + (x.dropped ?? 0), 0),
    };
  });
}

/** Time left, from this run's own averages where a column has any. */
export function remainingMs(run: EvalRun): number {
  const avg = new Map(scores(run).map((s) => [s.column, s.avgMs]));
  return run.columns.reduce((sum, c) => sum + run.cells.filter((x) => x.column === c.id && (x.status === "pending" || x.status === "running")).length * (avg.get(c.id) ?? c.expectedMs), 0);
}

/** A turn at depth "fast" when there are no past sessions to learn from. */
const DEFAULT_TURN_MS = 45_000;

/** Turns of one consilium: how many go one after another, and how many each provider answers. */
function panelTurns(panel: Panel): { serial: number; byProvider: Map<string, number> } {
  const rounds = 1 + panel.rounds.critique;
  const checks = panel.rounds.early_stop ? Math.max(0, panel.rounds.critique - 1) : 0;
  const byProvider = new Map<string, number>();
  const add = (p: string, n: number) => byProvider.set(p, (byProvider.get(p) ?? 0) + n);
  for (const p of panel.participants) add(p.provider, rounds);
  // The title, the checks between rounds and the report.
  add(panel.moderator.provider, 2 + checks);
  return { serial: rounds + checks + 1, byProvider };
}

export function forecast(args: { questions: number; judged: number; columns: { column: Omit<EvalColumn, "expectedMs">; panel?: Panel; judge: string }[]; history: TurnHistory }): Forecast {
  const turnMs = args.history.turnMs ?? DEFAULT_TURN_MS;
  const turns = new Map<string, number>();
  const add = (p: string, n: number) => turns.set(p, (turns.get(p) ?? 0) + n);
  const judgeShare = args.questions ? args.judged / args.questions : 0;
  const columns = args.columns.map(({ column, panel, judge }) => {
    const t = panel ? panelTurns(panel) : { serial: 1, byProvider: new Map([[column.providers[0]!, 1]]) };
    for (const [p, n] of t.byProvider) add(p, n * args.questions);
    if (args.judged) add(judge, args.judged);
    return { id: column.id, ms: Math.round((t.serial + judgeShare) * turnMs) };
  });
  return {
    runs: args.questions * columns.length,
    ms: columns.reduce((a, c) => a + c.ms * args.questions, 0),
    columns,
    limits: [...turns].map(([provider, n]) => {
      const seen = args.history.points[provider];
      return { provider, percent: seen?.turns ? Math.round((seen.points / seen.turns) * n) : null };
    }),
    basedOn: args.history.sessions,
  };
}
