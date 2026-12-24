import { addMonths, dayOf, isDue, remindAt, type Day } from "../session/decision-dates.js";
import { DecisionStore, newDecisionId, type Decision, type Objection, type Verdict } from "../session/decisions.js";
import type { SessionManager } from "./sessions.js";

const TICK_MS = 30_000;

export class DecisionError extends Error {
  constructor(
    readonly status: 400 | 404 | 409,
    message: string,
  ) {
    super(message);
  }
}

export interface DecisionView extends Omit<Decision, "report" | "remindedFor"> {
  /** `gone`: the session was deleted, and only the copied question and title are left. */
  report?: NonNullable<Decision["report"]> & { gone?: true };
}

export interface DecisionInput {
  title: string;
  /** The session whose report led to it. */
  session?: string | null;
  decidedOn: Day;
  expectation: string;
  objection?: Objection | null;
  reviewOn: Day;
}

export interface DecisionPatch extends Partial<DecisionInput> {
  outcome?: string;
  /** null: it waits for a check again. */
  verdict?: Verdict | null;
}

export interface DecisionOptions {
  sessions: Pick<SessionManager, "list">;
  file: string;
  now?: () => Date;
}

/** Keeps the person's decisions and says when the time comes to check one. */
export class DecisionManager {
  private readonly store: DecisionStore;
  private timer: NodeJS.Timeout | null = null;
  private ticking: Promise<void> | null = null;
  private readonly dueListeners = new Set<(due: Decision[]) => void>();

  constructor(private readonly opts: DecisionOptions) {
    this.store = new DecisionStore(opts.file);
  }

  private now(): Date {
    return this.opts.now?.() ?? new Date();
  }

  /** Called once for each review day that has come, with all decisions that came due since the last look. */
  onDue(listener: (due: Decision[]) => void): void {
    this.dueListeners.add(listener);
  }

  /** Begins to watch the review days; those that passed meanwhile are reported at once. */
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
  }

  async list(): Promise<DecisionView[]> {
    const [all, sessions] = await Promise.all([this.store.list(), this.opts.sessions.list()]);
    const byId = new Map(sessions.map((s) => [s.id, s]));
    return all.map((d) => viewOf(d, byId));
  }

  async create(input: DecisionInput): Promise<DecisionView> {
    const { session, objection, ...fields } = input;
    checkDays(fields);
    const report = session ? await this.reportOf(session) : undefined;
    const now = this.now();
    const d: Decision = {
      id: newDecisionId(),
      createdAt: now.toISOString(),
      ...fields,
      ...(report ? { report } : {}),
      ...(objection ? { objection } : {}),
      ...seenIfPast(fields.reviewOn, now),
    };
    return this.store.change((all) => ({ all: [...all, d], result: viewOf(d) }));
  }

  async update(id: string, patch: DecisionPatch): Promise<DecisionView> {
    const { session, objection, verdict, ...fields } = patch;
    const linked = session ? (await this.store.list()).find((d) => d.id === id)?.report : undefined;
    // The link to a deleted session stays as it is while the person edits the rest.
    const report = session ? (linked?.id === session ? linked : await this.reportOf(session)) : undefined;
    const now = this.now();
    return this.edit(id, (cur) => {
      const next: Decision = { ...cur, ...fields };
      if (session !== undefined) {
        if (report) next.report = report;
        else delete next.report;
      }
      if (objection !== undefined) {
        if (objection) next.objection = objection;
        else delete next.objection;
      }
      if (verdict === null) {
        delete next.verdict;
        delete next.reviewedOn;
      } else if (verdict) {
        next.verdict = verdict;
        next.reviewedOn = cur.reviewedOn ?? dayOf(now);
      }
      checkDays(next);
      return next.reviewOn === cur.reviewOn ? next : { ...next, ...seenIfPast(next.reviewOn, now) };
    });
  }

  /** Moves the check one month from today, so an overdue decision does not come back at once. */
  postpone(id: string, outcome?: string): Promise<DecisionView> {
    return this.edit(id, (cur) => {
      if (cur.verdict) throw new DecisionError(409, "the decision is already checked");
      const today = dayOf(this.now());
      return { ...cur, ...(outcome !== undefined ? { outcome } : {}), reviewOn: addMonths(cur.reviewOn > today ? cur.reviewOn : today, 1) };
    });
  }

  remove(id: string): Promise<boolean> {
    return this.store.change((all) => ({ all: all.filter((d) => d.id !== id), result: all.some((d) => d.id === id) }));
  }

  /** One look at the review days; calls while one is in progress share it. */
  tick(): Promise<void> {
    this.ticking ??= this.check()
      .catch((e: unknown) => console.error("consilium decisions:", e))
      .finally(() => (this.ticking = null));
    return this.ticking;
  }

  private async check(): Promise<void> {
    if (!this.dueListeners.size) return;
    const now = this.now();
    const isNew = (d: Decision) => isDue(d, now) && d.remindedFor !== d.reviewOn && remindAt(d.reviewOn) <= now;
    if (!(await this.store.list()).some(isNew)) return;
    // Marked before the notification: the release and the dev build share the file, and only one of them should show it.
    const due = await this.store.change((all) => ({ all: all.map((d) => (isNew(d) ? { ...d, remindedFor: d.reviewOn } : d)), result: all.filter(isNew) }));
    if (due.length) for (const l of this.dueListeners) l(due);
  }

  private async edit(id: string, change: (d: Decision) => Decision): Promise<DecisionView> {
    const next = await this.store.change((all) => {
      const cur = all.find((d) => d.id === id);
      if (!cur) throw new DecisionError(404, "no such decision");
      const result = change(cur);
      return { all: all.map((d) => (d === cur ? result : d)), result };
    });
    const sessions = next.report ? await this.opts.sessions.list() : [];
    return viewOf(next, new Map(sessions.map((s) => [s.id, s])));
  }

  private async reportOf(session: string): Promise<NonNullable<Decision["report"]>> {
    const s = (await this.opts.sessions.list()).find((x) => x.id === session);
    if (!s) throw new DecisionError(404, "no such session");
    return { id: s.id, question: s.question, ...(s.title ? { title: s.title } : {}) };
  }
}

function checkDays(d: { decidedOn: Day; reviewOn: Day }): void {
  if (d.reviewOn < d.decidedOn) throw new DecisionError(400, "the review date is before the decision date");
}

/** A review day the person has just set to today or earlier needs no reminder: its card is in front of them. */
const seenIfPast = (reviewOn: Day, now: Date): Pick<Decision, "remindedFor"> => (reviewOn <= dayOf(now) ? { remindedFor: reviewOn } : {});

type Known = Map<string, { question: string; title?: string }>;

function viewOf(d: Decision, sessions?: Known): DecisionView {
  const { report, ...rest } = d;
  delete rest.remindedFor;
  if (!report) return rest;
  const live = sessions?.get(report.id);
  if (!sessions) return { ...rest, report };
  // A chat renamed since then shows under its new title.
  return { ...rest, report: live ? { id: report.id, question: live.question, ...(live.title ? { title: live.title } : {}) } : { ...report, gone: true } };
}
