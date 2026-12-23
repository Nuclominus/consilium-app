import { randomUUID } from "node:crypto";
import { mkdir, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
import path from "node:path";
import { demoFactory } from "../agents/demo-agent.js";
import { indexProject, isAgentPath } from "../project/indexer.js";
import { slug } from "../materials/materials.js";
import type { ProjectPack } from "../project/pack.js";
import type { Space } from "../project/spaces.js";
import { diffPoints, reportParts, type ReportDiff } from "../session/diff.js";
import type { PackRequest } from "../session/run.js";
import type { RunProgress } from "../session/progress.js";
import { minGap, nextRun, type Schedule } from "../session/schedule.js";
import { newSeriesId, SeriesStore, type Series, type SeriesRun } from "../session/series.js";
import type { SessionRecord } from "../session/store.js";
import { isLive, type SessionManager, type SessionStatus, type SessionSummary } from "./sessions.js";
import { expireWindows, type ProviderRateLimits } from "./usage.js";

/** A planned run waits (or is skipped) when a provider it needs has used more of its 5-hour limit than this. */
export const RUN_LIMIT_PERCENT = 50;

const TICK_MS = 30_000;
/** Later than this after the planned time, the app was closed or the computer slept. */
const LATE_MS = 10 * 60_000;
/** The limit's reset time is unknown: look again after this long. */
const UNKNOWN_RESET_MS = 60 * 60_000;
/** A run that could not start (no network right after waking up) is tried again. */
const RETRY_MS = 10 * 60_000;
const MAX_TRIES = 3;
/** The process that runs the schedules refreshes its lock on every tick; an older one was left by a crash. */
const LOCK_STALE_MS = 4 * TICK_MS;

const BUSY = "a run of this series is already in progress";

export class SeriesError extends Error {
  constructor(
    readonly status: 400 | 404 | 409,
    message: string,
  ) {
    super(message);
  }
}

export interface SeriesSummary {
  id: string;
  question: string;
  title?: string;
  schedule: Schedule;
  state: Series["state"];
  /** Absent while the series is paused or stopped. */
  nextRunAt?: string;
  waiting?: Series["waiting"];
  missed?: Series["missed"];
  runs: number;
  live: boolean;
}

export interface SeriesRunView {
  id: string;
  startedAt: string;
  status: SessionStatus;
  /** Only while the participants work. */
  progress?: RunProgress;
  hasReport: boolean;
  /** Average final confidence of the participants, 0 to 100. */
  confidence: number | null;
  due?: string;
  late?: SeriesRun["late"];
  /** The report it is compared with; absent for the first one. */
  previousAt?: string;
  change?: string;
  diff?: ReportDiff;
  answer?: string;
}

export interface SeriesDetail extends SeriesSummary {
  panelName: string;
  participants: number;
  /** Oldest first. */
  history: SeriesRunView[];
}

export interface SeriesPatch {
  schedule?: Schedule;
  state?: Series["state"];
}

export interface SeriesOptions {
  sessions: SessionManager;
  file: string;
  limits: () => Promise<ProviderRateLimits[]>;
  spaces: () => Promise<Space[]>;
  now?: () => Date;
  /** Dev builds offer and run the 10-minute schedule. */
  devTools?: boolean;
}

/** Keeps recurring consiliums and starts their runs when the time comes. */
export class SeriesManager {
  private readonly store: SeriesStore;
  private readonly lockId = `${process.pid} ${randomUUID()}`;
  private timer: NodeJS.Timeout | null = null;
  private ticking: Promise<void> | null = null;
  private readonly launching = new Set<string>();
  private readonly startedListeners = new Set<(sessionId: string, s: Series) => void>();
  private readonly failedListeners = new Set<(s: Series, error: string) => void>();

  constructor(private readonly opts: SeriesOptions) {
    this.store = new SeriesStore(opts.file);
  }

  private now(): Date {
    return this.opts.now?.() ?? new Date();
  }

  /** Whether this build runs such a schedule by itself. */
  private canRun(s: Schedule): boolean {
    return s.every !== "10min" || !!this.opts.devTools;
  }

  checkSchedule(s: Schedule): void {
    if (!this.canRun(s)) throw new SeriesError(400, "the 10-minute schedule is only for dev builds");
  }

  /** Called when a planned run starts. */
  onStarted(listener: (sessionId: string, s: Series) => void): void {
    this.startedListeners.add(listener);
  }

  /** Called when a planned run is given up because it could not start. */
  onFailed(listener: (s: Series, error: string) => void): void {
    this.failedListeners.add(listener);
  }

  /** Begins to watch the schedules; runs missed meanwhile start at once. */
  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.tick(), TICK_MS);
    this.timer.unref();
    void this.tick();
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await this.ticking;
    if ((await readFile(this.lockFile, "utf8").catch(() => "")) === this.lockId) await rm(this.lockFile, { force: true });
  }

  /** At least one series waits for its next run. */
  async hasActive(): Promise<boolean> {
    return (await this.store.list().catch(() => [])).some((s) => s.state === "active" && this.canRun(s.schedule));
  }

  async list(): Promise<SeriesSummary[]> {
    const [all, sessions] = await Promise.all([this.store.list(), this.opts.sessions.list()]);
    return all
      .map((s) => summaryOf(s, runsOf(sessions, s.id)))
      .filter((s) => s.state !== "stopped" || s.runs > 0)
      .reverse();
  }

  async get(id: string): Promise<SeriesDetail> {
    const s = await this.find(id);
    const runs = runsOf(await this.opts.sessions.list(), id);
    const history = await Promise.all(runs.map(async (r) => {
      const progress = this.opts.sessions.progress(r.id);
      return { ...runView(r, await this.opts.sessions.record(r.id)), ...(progress ? { progress } : {}) };
    }));
    return { ...summaryOf(s, runs), panelName: s.panel.name, participants: s.panel.participants.length, history };
  }

  /** Repeats a session's question from now on; `id` is given when that session already carries it. */
  async create(sessionId: string, schedule: Schedule, opts: { id?: string; contexts?: string[]; roots?: string[] } = {}): Promise<SeriesSummary> {
    this.checkSchedule(schedule);
    const source = await this.opts.sessions.seriesSource(sessionId);
    if (!source) throw new SeriesError(404, "no such session");
    if (source.series && source.series !== opts.id) throw new SeriesError(409, "the session already belongs to a series");
    const { startedAt, series: joined, ...rest } = source;
    const now = this.now();
    const rec = opts.roots ? null : await this.opts.sessions.record(sessionId);
    const known = await this.opts.spaces();
    const spaces = new Set(known.map((x) => path.resolve(x.path)));
    // A pack with its own folder came from a space; without one, from the project of the chat.
    const given = rec?.space && !known.some((x) => x.id === rec.space) ? [] : packsOf(rec).filter((p) => !p.dir);
    const outside = (opts.roots ?? given.map((p) => p.project.root)).map((r) => path.resolve(r)).filter((r) => !spaces.has(r));
    const s: Series = {
      ...rest,
      id: opts.id ?? newSeriesId(),
      createdAt: now.toISOString(),
      contexts: opts.contexts ?? [],
      ...(outside.length ? { outside } : {}),
      schedule,
      nextAfter: gapAfter(schedule, new Date(startedAt), now),
      state: "active",
    };
    if (!joined) await this.opts.sessions.joinSeries(sessionId, s.id);
    await this.store.add(s);
    return summaryOf(s, runsOf(await this.opts.sessions.list(), s.id));
  }

  async update(id: string, patch: SeriesPatch): Promise<SeriesDetail> {
    if (patch.schedule) this.checkSchedule(patch.schedule);
    const now = this.now();
    const s = await this.store.update(id, ({ waiting, missed, ...cur }) => {
      const next: Series = { ...cur, ...(patch.schedule ? { schedule: patch.schedule } : {}), ...(patch.state ? { state: patch.state } : {}) };
      // Time that passed while the series was paused does not count as missed.
      if (patch.schedule || cur.state !== "active") next.nextAfter = next.schedule.every === "10min" ? now.toISOString() : later(cur.nextAfter, now);
      else Object.assign(next, waiting ? { waiting } : {}, missed ? { missed } : {});
      return next;
    });
    if (!s) throw new SeriesError(404, "no such series");
    return this.get(id);
  }

  /** Starts a run now, whatever the schedule and the limits say. */
  async runNow(id: string): Promise<string> {
    const s = await this.find(id);
    if (this.launching.has(id)) throw new SeriesError(409, BUSY);
    this.launching.add(id);
    try {
      if (runsOf(await this.opts.sessions.list(), id).some((r) => isLive(r.status))) throw new SeriesError(409, BUSY);
      const session = await this.launch(s, {});
      await this.useUp(id);
      return session;
    } finally {
      this.launching.delete(id);
    }
  }

  /** One look at the schedules; calls while one is in progress share it. */
  tick(): Promise<void> {
    this.ticking ??= this.check()
      .catch((e: unknown) => console.error("consilium schedules:", e))
      .finally(() => (this.ticking = null));
    return this.ticking;
  }

  private async check(): Promise<void> {
    // Only the dev build runs the 10-minute series, so it does so even while the release build holds the lock.
    const holder = await this.holdLock();
    const due = (await this.store.list()).filter((s) => s.state === "active" && (s.schedule.every === "10min" ? this.canRun(s.schedule) : holder) && dueAt(s) <= this.now());
    if (!due.length) return;
    const sessions = await this.opts.sessions.list();
    // One planned run at a time: after a day with the app closed several may be due at once.
    if (sessions.some((r) => r.series && (r.status === "running" || r.status === "preparing"))) return;
    for (const s of due) {
      const runs = runsOf(sessions, s.id);
      if (runs.some((r) => isLive(r.status))) continue;
      if (this.launching.has(s.id)) continue;
      this.launching.add(s.id);
      try {
        if (await this.runDue(s, runs.at(-1)?.finishedAt)) return;
      } finally {
        this.launching.delete(s.id);
      }
    }
  }

  /** True when a run has started. */
  private async runDue(s: Series, lastFinished?: string): Promise<boolean> {
    const now = this.now();
    const due = s.waiting?.due ?? nextRun(s.schedule, new Date(s.nextAfter)).toISOString();
    if (!s.demo) {
      const wait = await this.limitWait(s, now);
      if (wait) {
        if (s.schedule.deferOnLimit) await this.store.update(s.id, (x) => ({ ...x, waiting: { due, until: wait.toISOString(), reason: "limit" } }));
        else await this.useUp(s.id, { due, reason: "limit" });
        return false;
      }
    }
    const late = s.waiting?.reason === "limit" ? "limit" : !s.waiting && now.getTime() - Math.max(Date.parse(due), Date.parse(lastFinished ?? due)) > LATE_MS ? "closed" : undefined;
    // Before the launch, so that a crash right after it cannot start the same run again and again.
    await this.useUp(s.id);
    try {
      const session = await this.launch(s, { due, ...(late ? { late } : {}) });
      for (const l of this.startedListeners) l(session, s);
      return true;
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e);
      const tries = (s.waiting?.tries ?? 0) + 1;
      if (tries < MAX_TRIES) {
        await this.store.update(s.id, (x) => ({ ...x, waiting: { due, until: new Date(now.getTime() + RETRY_MS).toISOString(), reason: "retry", tries } }));
        return false;
      }
      await this.useUp(s.id, { due, reason: "error", error });
      for (const l of this.failedListeners) l(s, error);
      return false;
    }
  }

  /** The planned moment is used up: the next one counts from now. */
  private async useUp(id: string, missed?: Series["missed"]): Promise<void> {
    const now = this.now();
    await this.store.update(id, (s) => {
      const next: Series = { ...s, nextAfter: missed ? now.toISOString() : gapAfter(s.schedule, now, now) };
      delete next.waiting;
      delete next.missed;
      return missed ? { ...next, missed } : next;
    });
  }

  /** When the 5-hour limits the panel needs reset, if one of them is short. */
  private async limitWait(s: Series, now: Date): Promise<Date | null> {
    const needed = new Set<string>([...s.panel.participants.map((p) => p.provider), s.panel.moderator.provider]);
    const hot = (await this.opts.limits().catch(() => []))
      .map((l) => expireWindows(l, now))
      .filter((l) => needed.has(l.provider) && (l.fiveHour?.percent ?? 0) > RUN_LIMIT_PERCENT);
    if (!hot.length) return null;
    return new Date(Math.max(...hot.map((l) => (l.fiveHour!.resetsAt ? Date.parse(l.fiveHour!.resetsAt) + 60_000 : now.getTime() + UNKNOWN_RESET_MS))));
  }

  private async launch(s: Series, run: Pick<SeriesRun, "due" | "late">): Promise<string> {
    const { sessions } = this.opts;
    const all = await sessions.list();
    const runs = runsOf(all, s.id);
    const last = runs.findLast((r) => r.hasReport);
    const lastRecord = last ? await sessions.record(last.id) : null;
    const withReport = new Set(all.filter((x) => x.hasReport).map((x) => x.id));
    const previous = await sessions.previousReports([...new Set([...s.previous, ...(last ? [last.id] : [])])].filter((id) => withReport.has(id)));
    const known = await this.opts.spaces();
    // Files the person approved once are read again; until then the librarian's choice needs approval.
    const approved = lastRecord ?? (await firstRecord(sessions, runs));
    const packs = approved ? await packsAgain(packsOf(approved), known, s.outside ?? []) : [];
    const contexts = approved ? [] : known.filter((x) => s.contexts.includes(x.id));
    return sessions.start(
      {
        question: s.question,
        panel: s.panel.name,
        resolvedPanel: s.panel,
        ...(s.scenario ? { scenario: s.scenario } : {}),
        files: s.files,
        urls: s.urls,
        uploaded: s.uploaded,
        previous,
        packs,
        ...(s.space && known.some((x) => x.id === s.space) ? { space: s.space } : {}),
        series: { id: s.id, ...run, ...(last && lastRecord?.result.report ? { previous: { id: last.id, at: last.startedAt, report: lastRecord.result.report } } : {}) },
      },
      s.demo ? { createAgent: demoFactory(1500), ledger: null } : undefined,
      contexts,
    );
  }

  private async find(id: string): Promise<Series> {
    const s = await this.store.get(id);
    if (!s) throw new SeriesError(404, "no such series");
    return s;
  }

  private get lockFile(): string {
    return `${this.opts.file}.lock`;
  }

  /** The release and the dev build share the schedules: only one of them runs these. */
  private async holdLock(): Promise<boolean> {
    const holder = await readFile(this.lockFile, "utf8").catch(() => null);
    if (holder === this.lockId) {
      const now = new Date();
      await utimes(this.lockFile, now, now);
      return true;
    }
    if (holder !== null) {
      const age = Date.now() - (await stat(this.lockFile).then((x) => x.mtimeMs, () => 0));
      if (age < LOCK_STALE_MS && processAlive(Number(holder.split(" ")[0]))) return false;
      await rm(this.lockFile, { force: true });
    }
    await mkdir(path.dirname(this.lockFile), { recursive: true });
    return writeFile(this.lockFile, this.lockId, { flag: "wx" }).then(
      () => true,
      () => false,
    );
  }
}

function processAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

const later = (iso: string, now: Date): string => (Date.parse(iso) > now.getTime() ? iso : now.toISOString());

const gapAfter = (s: Schedule, last: Date, now: Date): string => new Date(Math.max(now.getTime(), last.getTime() + minGap(s))).toISOString();

const dueAt = (s: Series): Date => (s.waiting ? new Date(s.waiting.until) : nextRun(s.schedule, new Date(s.nextAfter)));

/** The runs of a series, oldest first. */
const runsOf = (sessions: SessionSummary[], id: string): SessionSummary[] => sessions.filter((x) => x.series?.id === id).sort((a, b) => a.startedAt.localeCompare(b.startedAt));

function summaryOf(s: Series, runs: SessionSummary[]): SeriesSummary {
  const title = runs.find((r) => r.title)?.title;
  return {
    id: s.id,
    question: s.question,
    ...(title ? { title } : {}),
    schedule: s.schedule,
    state: s.state,
    ...(s.state === "active" ? { nextRunAt: dueAt(s).toISOString() } : {}),
    ...(s.waiting ? { waiting: s.waiting } : {}),
    ...(s.missed ? { missed: s.missed } : {}),
    runs: runs.length,
    live: runs.some((r) => isLive(r.status)),
  };
}

function runView(r: SessionSummary, rec: SessionRecord | null): SeriesRunView {
  const base: SeriesRunView = {
    id: r.id,
    startedAt: r.startedAt,
    status: r.status,
    hasReport: r.hasReport,
    confidence: null,
    ...(r.series?.due ? { due: r.series.due } : {}),
    ...(r.series?.late ? { late: r.series.late } : {}),
  };
  if (!rec) return base;
  const finals = Object.values(rec.result.rounds.at(-1)?.positions ?? {}).flatMap((p) => (p.position ? [p.position.confidence] : []));
  if (finals.length) base.confidence = Math.round((finals.reduce((a, b) => a + b, 0) / finals.length) * 100);
  if (!rec.result.report) return base;
  const previous = rec.series?.previous;
  const now = reportParts(rec.result.report, !!previous);
  base.answer = now.answer;
  if (previous) {
    base.previousAt = previous.at;
    if (now.change) base.change = now.change;
    base.diff = diffPoints(reportParts(previous.report, true).points, now.points);
  }
  return base;
}

async function firstRecord(sessions: SessionManager, runs: SessionSummary[]): Promise<SessionRecord | null> {
  for (const r of runs) {
    const rec = await sessions.record(r.id);
    if (rec) return rec;
  }
  return null;
}

const packsOf = (r: SessionRecord | null): ProjectPack[] => r?.packs ?? (r?.pack ? [r.pack] : []);

/** The same files of each project, as they are now. A space the person removed since then is not read any more. */
async function packsAgain(packs: ProjectPack[], spaces: Space[], outside: string[]): Promise<PackRequest[]> {
  const again = await Promise.all(
    packs.map(async (p): Promise<PackRequest | null> => {
      const root = path.resolve(p.project.root);
      const space = spaces.find((x) => path.resolve(x.path) === root);
      if (!space && !outside.includes(root)) return null;
      const index = await indexProject(p.project.root);
      const notes = new Set(p.agentNotes);
      const indexed = new Set(index.files.map((f) => f.path));
      const wanted = [...p.entries.filter((e) => !notes.has(e.path)), ...p.overBudget];
      const usable = (file: string) => indexed.has(file) && !isAgentPath(file);
      return {
        key: p.dir?.split("/")[2] ?? slug(p.project.name, 24),
        index,
        selection: {
          items: wanted.filter((i) => usable(i.path)).map(({ path: file, lines, reason, by }) => ({ path: file, ...(lines ? { lines } : {}), reason, by })),
          summary: p.summary,
          notIncluded: [...p.notIncluded, ...wanted.filter((i) => !usable(i.path)).map((i) => ({ path: i.path, reason: "no longer in the project index" }))],
          by: p.selection,
        },
        budgetKb: p.budgetKb,
        agentNotes: notes.size > 0,
        assets: space ? space.assets : p.entries.some((e) => e.asset),
      };
    }),
  );
  return again.filter((p) => p !== null);
}
