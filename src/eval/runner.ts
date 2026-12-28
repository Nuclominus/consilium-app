import { mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { addTokens, type AgentTurnResult } from "../agents/acp-agent.js";
import type { AgentFactory } from "../agents/factory.js";
import { PROVIDERS, type ProviderId } from "../agents/providers.js";
import { listPresets, loadEvalSet, loadPanel, type ConfigDirs } from "../config/load.js";
import type { Depth, EvalQuestion, EvalSet, Panel } from "../config/schema.js";
import type { ConsiliumResult } from "../orchestrator/orchestrator.js";
import type { SessionManager } from "../server/sessions.js";
import { tokensUsed } from "../server/usage.js";
import { appendEntries } from "../usage/ledger.js";
import { checklistPrompt, extractAnswer, hasChecklist, judgePrompt, matchesExactly, matchesNumber, moderatorAnswerRule, parseChecklist, parseVerdict, shortAnswer, soloPrompt, type ChecklistVerdict, type Verdict } from "./grade.js";
import { evalReport } from "./report.js";
import { forecast, remainingMs, scores } from "./score.js";
import type { ColumnChoice, ColumnScore, EvalCell, EvalColumn, EvalRun, Forecast, PauseReason } from "./types.js";

export class EvalError extends Error {
  constructor(
    readonly status: 400 | 404 | 409,
    message: string,
  ) {
    super(message);
  }
}

export type EvalView = EvalRun & { scores: ColumnScore[]; remainingMs: number };

export interface EvalSummary {
  id: string;
  name: string;
  status: EvalRun["status"];
  startedAt: string;
  done: number;
  total: number;
  columns: string[];
  best: number | null;
}

const RUN_ID_RE = /^\d{4}-\d{2}-\d{2}-\d{4}(-\d+)?$/;
/** Order in which providers are asked to judge, after leaving out the one being judged. */
const JUDGES: ProviderId[] = ["claude", "gpt", "gemini"];
const TURN_TIMEOUT_MS = 300_000;
const MAX_FAILURES_IN_A_ROW = 3;

const judgesFor = (provider: string) => JUDGES.filter((p) => p !== provider);
const finished = (c: EvalCell) => c.status === "correct" || c.status === "wrong" || c.status === "failed";

/** A subscription limit stopped the cell: the run waits for the person, and the cell runs again. */
class LimitReached extends Error {}

export interface EvalOptions {
  sessions: SessionManager;
  createAgent: AgentFactory;
  configDirs?: ConfigDirs;
  ledger: string | null;
  retryDelaysMs?: number[];
}

/** Runs question sets through panels and single agents, one answer at a time. */
export class EvalManager {
  private active: { run: EvalRun; dir: string; pause: boolean; done: Promise<void> } | null = null;
  private starting = false;
  private readonly listeners = new Set<(run: EvalView) => void>();

  constructor(private readonly opts: EvalOptions) {}

  get activeId(): string | null {
    return this.active?.run.id ?? null;
  }

  /** Called when a run ends or pauses by itself. */
  onStopped(listener: (run: EvalView) => void): void {
    this.listeners.add(listener);
  }

  private dirOf(id: string): string {
    if (!RUN_ID_RE.test(id)) throw new EvalError(400, "bad evaluation id");
    return path.join(this.opts.sessions.sessionsDir, "evals", id);
  }

  async sets(): Promise<({ id: string } & EvalSet)[]> {
    const out: ({ id: string } & EvalSet)[] = [];
    for (const id of await listPresets("evals", this.opts.configDirs)) {
      const set = await loadEvalSet(id, this.opts.configDirs).catch(() => null);
      // A broken user file should not hide the other sets; starting it by name tells what is wrong.
      if (set) out.push({ id, ...set });
    }
    return out;
  }

  async list(): Promise<EvalSummary[]> {
    const entries = await readdir(path.join(this.opts.sessions.sessionsDir, "evals")).catch(() => []);
    const runs = await Promise.all(entries.filter((e) => RUN_ID_RE.test(e)).map((e) => this.read(e)));
    return runs
      .filter((r) => r !== null)
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
      .map((r) => ({
        id: r.id,
        name: r.set.name,
        status: r.status,
        startedAt: r.startedAt,
        done: r.cells.filter(finished).length,
        total: r.cells.length,
        columns: r.columns.map((c) => c.name),
        best: scores(r).reduce<number | null>((a, s) => (s.accuracy === null ? a : Math.max(a ?? 0, s.accuracy)), null),
      }));
  }

  async get(id: string): Promise<EvalView | null> {
    const run = await this.read(id);
    return run && view(run);
  }

  async report(id: string): Promise<string | null> {
    const run = await this.read(id);
    return run && evalReport(run);
  }

  async forecast(setId: string, choices: ColumnChoice[]): Promise<Forecast> {
    return (await this.plan(setId, choices)).forecast;
  }

  async start(setId: string, choices: ColumnChoice[], depth: Depth = "fast"): Promise<EvalView> {
    return this.exclusive(async () => {
      const { set, columns, forecast: f } = await this.plan(setId, choices);
      const { id, dir } = await this.createDir();
      const run: EvalRun = {
        id,
        set: { id: setId, name: set.name, language: set.language },
        depth,
        questions: set.questions,
        columns: columns.map((c, i) => ({ ...c, expectedMs: f.columns[i]!.ms })),
        // Question by question, so that a run stopped halfway still compares the columns fairly.
        cells: set.questions.flatMap((q) => columns.map((c): EvalCell => ({ column: c.id, question: q.id, status: "pending" }))),
        status: "running",
        startedAt: new Date().toISOString(),
        activeMs: 0,
      };
      return this.launch(run, dir);
    });
  }

  /** Continues a paused run, or runs again the answers a finished one failed to get. */
  async resume(id: string): Promise<EvalView> {
    if (this.active?.run.id === id && this.active.pause) {
      // Not stopped yet: the pause is simply taken back.
      this.active.pause = false;
      this.active.run.status = "running";
      return view(this.active.run);
    }
    return this.exclusive(async () => {
      const run = await this.read(id);
      if (!run) throw new EvalError(404, "no such evaluation");
      for (const c of run.cells) {
        if (c.status !== "failed" && c.status !== "running") continue;
        c.status = "pending";
        delete c.error;
      }
      if (!run.cells.some((c) => c.status === "pending")) throw new EvalError(409, "nothing left to run");
      run.status = "running";
      delete run.pauseReason;
      delete run.finishedAt;
      return this.launch(run, this.dirOf(id));
    });
  }

  /** The answer in progress is finished first, so nothing already spent is lost. */
  pause(id: string): EvalView {
    if (this.active?.run.id !== id) throw new EvalError(409, "the evaluation is not running");
    this.active.pause = true;
    this.active.run.status = "pausing";
    return view(this.active.run);
  }

  /** Resolves when the active run ends or pauses. */
  async settled(): Promise<void> {
    await this.active?.done;
  }

  private async exclusive<T>(fn: () => Promise<T>): Promise<T> {
    if (this.active || this.starting) throw new EvalError(409, "another evaluation is running");
    this.starting = true;
    try {
      return await fn();
    } finally {
      this.starting = false;
    }
  }

  private async plan(setId: string, choices: ColumnChoice[]) {
    const set = await loadEvalSet(setId, this.opts.configDirs);
    const presets = await listPresets("panels", this.opts.configDirs);
    const planned: { column: Omit<EvalColumn, "expectedMs">; panel?: Panel; judge: string }[] = [];
    for (const c of choices) {
      if ("panel" in c) {
        if (!presets.includes(c.panel)) throw new EvalError(400, `no such panel: ${c.panel}`);
        const { panel } = await loadPanel(c.panel, this.opts.configDirs);
        planned.push({ column: { id: `panel:${c.panel}`, kind: "panel", name: panel.name, panel: c.panel, providers: panel.participants.map((p) => p.provider) }, panel, judge: judgesFor(panel.moderator.provider)[0]! });
      } else {
        const name = PROVIDERS[c.agent].label.split(" ")[0]!;
        planned.push({ column: { id: `agent:${c.agent}${c.model ? `:${c.model}` : ""}`, kind: "agent", name: c.model ? `${name} (${c.model})` : name, providers: [c.agent], ...(c.model ? { model: c.model } : {}) }, judge: judgesFor(c.agent)[0]! });
      }
    }
    if (!planned.length) throw new EvalError(400, "pick at least one panel or agent");
    if (new Set(planned.map((p) => p.column.id)).size !== planned.length) throw new EvalError(400, "each panel or agent can be picked once");
    const judged = set.questions.filter((q) => q.check === "judge").length;
    return { set, columns: planned.map((p) => p.column), forecast: forecast({ questions: set.questions.length, judged, columns: planned, history: await this.opts.sessions.turnHistory() }) };
  }

  private async createDir(): Promise<{ id: string; dir: string }> {
    const now = new Date();
    const pad = (n: number) => String(n).padStart(2, "0");
    const base = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}`;
    await mkdir(path.join(this.opts.sessions.sessionsDir, "evals"), { recursive: true });
    for (let i = 1; ; i++) {
      const id = i === 1 ? base : `${base}-${i}`;
      const dir = this.dirOf(id);
      try {
        await mkdir(dir);
        return { id, dir };
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      }
    }
  }

  private async read(id: string): Promise<EvalRun | null> {
    if (this.active?.run.id === id) return this.active.run;
    try {
      const run = JSON.parse(await readFile(path.join(this.dirOf(id), "results.json"), "utf8")) as EvalRun;
      // Still marked as running on disk, but nothing runs it: the app was closed meanwhile.
      if (run.status === "running" || run.status === "pausing") {
        run.status = "paused";
        run.pauseReason = "interrupted";
        for (const c of run.cells) if (c.status === "running") c.status = "pending";
      }
      return run;
    } catch (e) {
      if (e instanceof EvalError) throw e;
      return null;
    }
  }

  private async save(run: EvalRun, dir: string): Promise<void> {
    const file = path.join(dir, "results.json");
    await writeFile(`${file}.tmp`, JSON.stringify(run, null, 2));
    await rename(`${file}.tmp`, file);
    await writeFile(path.join(dir, "report.md"), evalReport(run));
  }

  private async launch(run: EvalRun, dir: string): Promise<EvalView> {
    await this.save(run, dir);
    const job = { run, dir, pause: false, done: Promise.resolve() };
    this.active = job;
    job.done = this.loop(job).then(
      () => this.stopped(job),
      (err: unknown) => {
        // Saving failed (a full disk, a removed folder): stop instead of spending limits for nothing.
        console.error("evaluation stopped:", err);
        run.status = "paused";
        run.pauseReason = "errors";
        this.stopped(job);
      },
    );
    return view(run);
  }

  private stopped(job: { run: EvalRun }): void {
    this.active = null;
    if (job.run.pauseReason === "person") return;
    for (const l of this.listeners) l(view(job.run));
  }

  private async loop(job: { run: EvalRun; dir: string; pause: boolean }): Promise<void> {
    const { run, dir } = job;
    let failures = 0;
    let stop: PauseReason | null = null;
    for (const cell of run.cells) {
      if (cell.status !== "pending") continue;
      if (job.pause) stop = "person";
      if (stop) break;
      cell.status = "running";
      await this.save(run, dir);
      const started = Date.now();
      try {
        await this.answer(run, cell, dir);
        failures = 0;
      } catch (err) {
        if (err instanceof LimitReached) {
          cell.status = "pending";
          stop = "limit";
        } else {
          cell.status = "failed";
          cell.error = err instanceof Error ? err.message : String(err);
          if (++failures >= MAX_FAILURES_IN_A_ROW) stop = "errors";
        }
      }
      run.activeMs += Date.now() - started;
      await this.save(run, dir);
    }
    if (run.cells.some((c) => c.status === "pending")) {
      run.status = "paused";
      run.pauseReason = stop ?? "person";
    } else {
      run.status = "done";
      run.finishedAt = new Date().toISOString();
    }
    await this.save(run, dir);
  }

  private async answer(run: EvalRun, cell: EvalCell, dir: string): Promise<void> {
    const q = run.questions.find((x) => x.id === cell.question)!;
    const column = run.columns.find((x) => x.id === cell.column)!;
    const given = column.kind === "panel" ? await this.askPanel(run, cell, column, q, dir) : await this.askAgent(run, cell, column, q, dir);
    const final = extractAnswer(given.text);
    if (q.check !== "judge" && final) {
      cell.answer = final;
      cell.status = (q.check === "number" ? matchesNumber(q, final) : matchesExactly(q, final)) ? "correct" : "wrong";
      return;
    }
    // No final line to compare: an agent reads the answer instead.
    cell.answer = final ?? given.text.replace(/\*\*/g, "").slice(0, 1000);
    const verdict = await this.judge(run, q, hasChecklist(q) && final ? final : given.text.slice(-6000), given.author, dir);
    cell.status = verdict.correct ? "correct" : "wrong";
    cell.reason = verdict.reason;
    cell.judge = verdict.judge;
    if (verdict.must) Object.assign(cell, { must: verdict.must, must_not: verdict.must_not });
  }

  private async askPanel(run: EvalRun, cell: EvalCell, column: EvalColumn, q: EvalQuestion, dir: string): Promise<{ text: string; author: string }> {
    const r = await this.opts.sessions.consult(
      { question: q.question, panel: column.panel!, depth: run.depth ?? "fast", language: run.set.language, evalRun: run.id },
      {
        moderatorNote: moderatorAnswerRule(q),
        previousId: cell.sessionId,
        onStarted: async (id) => {
          cell.sessionId = id;
          await this.save(run, dir);
        },
      },
    );
    cell.sessionId = r.id;
    if (r.result && hitLimit(r.result)) {
      // With a participant missing the comparison is unfair: ask the whole panel again later.
      delete cell.sessionId;
      throw new LimitReached();
    }
    if (!r.result?.report) throw new Error(r.result?.reportError ?? r.error ?? "the consilium gave no report");
    const tokens = tokensUsed(r.result);
    if (tokens.length) cell.tokens = addTokens(...tokens);
    if (r.limits.length) cell.limits = r.limits;
    if (!r.resumed) cell.durationMs = Date.parse(r.result.finishedAt) - Date.parse(r.result.startedAt);
    cell.dropped = r.result.dropped.length;
    return { text: shortAnswer(r.result.report), author: r.result.moderator.provider };
  }

  private async askAgent(run: EvalRun, cell: EvalCell, column: EvalColumn, q: EvalQuestion, dir: string): Promise<{ text: string; author: string }> {
    const provider = column.providers[0] as ProviderId;
    if (cell.text === undefined) {
      const { turn, model } = await this.turn(run, "solo", provider, column.model, soloPrompt(q, run.set.language, run.depth), dir);
      if (!turn.ok || !turn.text.trim()) throw turn.error?.kind === "rate_limit" ? new LimitReached() : new Error(turn.error?.message ?? "the agent gave no answer");
      cell.text = turn.text;
      cell.durationMs = turn.durationMs;
      if (turn.tokens) cell.tokens = turn.tokens;
      if (model) cell.model = model;
    }
    return { text: cell.text, author: provider };
  }

  private async judge(run: EvalRun, q: EvalQuestion, answer: string, author: string, dir: string): Promise<Verdict & Partial<ChecklistVerdict> & { judge: string }> {
    let limited = false;
    let error = "";
    for (const provider of judgesFor(author)) {
      try {
        const { turn } = await this.turn(run, "judge", provider, undefined, (hasChecklist(q) ? checklistPrompt : judgePrompt)(q, answer, run.set.language), dir);
        const verdict = turn.ok ? (hasChecklist(q) ? parseChecklist(q, turn.text) : parseVerdict(turn.text)) : null;
        if (verdict) return { ...verdict, judge: provider };
        if (turn.error?.kind === "rate_limit") limited = true;
        error = `${provider}: ${turn.error?.message ?? "no verdict in the reply"}`;
      } catch (e) {
        error = `${provider}: ${e instanceof Error ? e.message : String(e)}`;
      }
    }
    if (limited) throw new LimitReached();
    throw new Error(`the answer could not be checked (${error})`);
  }

  /** One question to a fresh agent, in an empty folder: the reference answers lie one level up. */
  private async turn(run: EvalRun, name: "solo" | "judge", provider: ProviderId, model: string | undefined, prompt: string, dir: string): Promise<{ turn: AgentTurnResult; model?: string }> {
    const workdir = path.join(dir, "work");
    await mkdir(workdir, { recursive: true });
    const delays = this.opts.retryDelaysMs ?? [10_000, 30_000, 90_000];
    const agent = await this.opts.createAgent({ name, provider, model, transport: "acp", workdir });
    let turns = 0;
    let ms = 0;
    let failed = 0;
    try {
      await agent.start(120_000);
      for (;;) {
        const turn = await agent.send(prompt, { timeoutMs: TURN_TIMEOUT_MS });
        turns++;
        ms += turn.durationMs;
        if (!turn.ok) failed++;
        const kind = turn.error?.kind;
        const again = !turn.ok && (kind === "rate_limit" ? turns <= delays.length : (kind === "timeout" || kind === "unknown") && turns < 2);
        if (!again) return { turn, ...(agent.model ? { model: agent.model } : {}) };
        if (kind === "rate_limit") await new Promise((r) => setTimeout(r, delays[turns - 1]));
      }
    } finally {
      await agent.close().catch(() => {});
      if (this.opts.ledger && turns)
        await appendEntries(this.opts.ledger, [{ at: new Date().toISOString(), session: `eval-${run.id}`, provider, seat: name, turns, failedTurns: failed, seconds: Math.round(ms / 1000) }]).catch(() => {});
    }
  }
}

function view(run: EvalRun): EvalView {
  return { ...run, scores: scores(run), remainingMs: remainingMs(run) };
}

function hitLimit(r: ConsiliumResult): boolean {
  if (r.dropped.some((d) => d.reason.startsWith("rate_limit"))) return true;
  return !r.report && r.turns.findLast((t) => t.kind === "synthesis")?.error?.kind === "rate_limit";
}
