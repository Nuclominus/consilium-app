import type { AgentFactory } from "../agents/factory.js";
import type { Panel } from "../config/schema.js";
import type { FollowUp } from "../orchestrator/followup.js";
import { type BranchOrigin, type ConsiliumResult, type ModelChoice, type ModelNeed, StopControl } from "../orchestrator/orchestrator.js";
import type { ContextDraft } from "../project/context.js";
import type { Space } from "../project/spaces.js";
import type { FollowUpEvent, LoggedEvent, SessionStatus, SessionSummary, StreamEvent } from "./session-types.js";
import { parentField, researched, seriesField } from "./session-view.js";
import type { Material } from "../materials/materials.js";
import type { PreparedSession } from "../session/run.js";
import type { SeriesRun } from "../session/series.js";

export const materialView = ({ path, source, origin }: Material) => ({ name: path, source, ...(origin ? { origin } : {}) });

export class LiveSession {
  readonly events: LoggedEvent[] = [];
  readonly listeners = new Set<(e: LoggedEvent) => void>();
  readonly notes: string[] = [];
  /** Notes only the moderator reads, when it writes the report. */
  readonly moderatorNotes: string[] = [];
  /** The moderator has taken its notes: anything sent now would be lost. */
  reporting = false;
  readonly stop = new StopControl();
  /** Seats waiting for the person to choose another model. */
  private readonly choices = new Map<string, (c: ModelChoice | null) => void>();
  status: SessionStatus = "running";
  finishedAt?: string;
  report: string | null = null;
  title?: string;
  /** Its files were named by an outside agent. */
  noSecrets?: boolean;
  /** Librarian drafts per space, while the context waits for review. */
  readonly drafts = new Map<string, { space: Space; draft?: ContextDraft }>();
  /** Settles when the run ends; null after a failure. */
  finished: Promise<ConsiliumResult | null> = Promise.resolve(null);
  /** Settles once the session is over, whatever the outcome; the error is that of a failed run. */
  readonly over: Promise<{ summary: SessionSummary; error?: string }>;
  private settle!: (error?: string) => void;
  /** The prepared session waiting for context approval. */
  pending?: { prepared: PreparedSession; override?: { createAgent: AgentFactory; ledger: string | null } };
  constructor(
    readonly id: string,
    readonly question: string,
    readonly panel: Panel,
    readonly scenario: string | undefined,
    public materials: ReturnType<typeof materialView>[],
    readonly startedAt: string,
    readonly space?: string,
    readonly requestedBy?: string,
    readonly evalRun?: string,
    readonly parent?: BranchOrigin,
    readonly series?: SeriesRun,
    readonly demo = false,
  ) {
    this.over = new Promise((resolve) => (this.settle = (error) => resolve({ summary: this.summary(), ...(error ? { error } : {}) })));
  }

  waitForModel(need: ModelNeed): Promise<ModelChoice | null> {
    return new Promise((resolve) => this.choices.set(need.seat, resolve));
  }

  /** False when this seat is not waiting. */
  chooseModel(seat: string, choice: ModelChoice | null): boolean {
    const answer = this.choices.get(seat);
    this.choices.delete(seat);
    answer?.(choice);
    return !!answer;
  }

  end(status: SessionStatus, finishedAt = new Date().toISOString(), error?: string): void {
    this.status = status;
    this.finishedAt = finishedAt;
    this.push(error === undefined ? { type: "saved" } : { type: "failed", error });
    this.settle(error);
  }

  push(event: StreamEvent): void {
    const e: LoggedEvent = { seq: this.events.length + 1, at: new Date().toISOString(), event };
    this.events.push(e);
    if (event.type === "model_skipped") this.choices.delete(event.seat);
    if (event.type === "report") this.report = event.text;
    if (event.type === "title") this.title = event.text;
    for (const l of this.listeners) l(e);
  }

  summary(): SessionSummary {
    return {
      id: this.id,
      question: this.question,
      ...(this.title ? { title: this.title } : {}),
      panelName: this.panel.name,
      ...(this.panel.id ? { panelId: this.panel.id } : {}),
      scenario: this.scenario,
      status: this.status,
      startedAt: this.startedAt,
      finishedAt: this.finishedAt,
      hasReport: this.report !== null,
      ...(this.status === "failed" && !this.events.some((e) => e.event.type === "answered") ? { unanswered: true } : {}),
      ...(this.space ? { space: this.space } : {}),
      ...(this.requestedBy ? { requestedBy: this.requestedBy } : {}),
      ...(this.evalRun ? { evalRun: this.evalRun } : {}),
      ...(researched(this.panel) ? { deepResearch: true } : {}),
      ...parentField(this.parent),
      ...seriesField(this.series),
    };
  }
}

/** The events of one question asked after the report, numbered after the saved session's own. */
export class AskLog {
  readonly events: LoggedEvent[] = [];
  readonly listeners = new Set<(e: LoggedEvent) => void>();
  /** Set once the session is checked and the question is saved. */
  followUp?: FollowUp;
  base = 0;
  done = false;

  push(event: FollowUpEvent): void {
    const e: LoggedEvent = { seq: this.base + this.events.length + 1, at: new Date().toISOString(), event };
    this.events.push(e);
    for (const l of this.listeners) l(e);
  }
}
