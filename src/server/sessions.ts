import { randomUUID } from "node:crypto";
import { copyFile, readdir, readFile, rm, stat } from "node:fs/promises";
import path from "node:path";
import { demoFactory } from "../agents/demo-agent.js";
import type { AgentFactory } from "../agents/factory.js";
import { loadScenario, type ConfigDirs } from "../config/load.js";
import type { Panel } from "../config/schema.js";
import { notesByRound, ownTurns, regenerateReport, StopControl, type BranchOrigin, type ConsiliumResult, type ProgressEvent } from "../orchestrator/orchestrator.js";
import { askableSeats, askSeat, findSeat, MODERATOR, type FollowUp } from "../orchestrator/followup.js";
import { reportedModel } from "../agents/acp-agent.js";
import { parseModeratorCheck, stripJsonBlock } from "../prompts/position.js";
import { runProgress, type RunProgress } from "../session/progress.js";
import { analyzePositions, type PositionAnalysis } from "../session/analysis.js";
import { prepareContext, previewDraft, reviewedSelection, type ContextDraft, type DraftPreview } from "../project/context.js";
import type { Space } from "../project/spaces.js";
import { readFollowUps, withFollowUps, writeFollowUps } from "../session/followups.js";
import { prepareBranch, type BranchRequest } from "../session/branch.js";
import { materialInputs, type Series, type SeriesRun } from "../session/series.js";
import { claimSession, isOwned, type Claim } from "../session/owner.js";
import { attachPacks, LEDGER, prepareSession, readCheckpoint, runSession, saveUnstarted, type PackRequest, type PreparedSession, type SessionRequest } from "../session/run.js";
import { renderReport } from "../session/report.js";
import { dossierParts, researchOverview, saveSession, type ResearchOverview, type SessionRecord } from "../session/store.js";
import { withoutChartTables } from "../report/chart.js";
import { checkLinks, extractUrls, type LinksReport } from "../report/links.js";
import { oneAtATime, writeFileAtomic } from "../storage/json-file.js";
import { appendTurn } from "../usage/ledger.js";
import { folderEntries, type ZipEntry } from "./zip.js";
import { earliestRateLimits, expireWindows, latestRateLimits, limitsSpent, tokensUsed, turnCosts, type ProviderTokens, type LimitSpend, type ProviderRateLimits } from "./usage.js";

/** One entry of a session's event log, as the web UI receives it. */
export type StreamEvent =
  | ProgressEvent
  | ContextEvent
  | FollowUpEvent
  /** A "what if" branch: the rounds before this came from its parent. */
  | { type: "branched"; afterRound: number }
  | { type: "saved" }
  | { type: "failed"; error: string };

/**
 * Before a consilium with project context starts, one librarian per space picks files; the
 * person approves the result in the chat, and only then the consilium begins.
 */
export type ContextEvent =
  | { type: "context_start"; spaces: { id: string; name: string; selection: "librarian" | "keyword"; budgetKb: number; assets: boolean }[] }
  | { type: "context_progress"; space: string; stage: "indexing" | "selecting"; files?: number }
  | { type: "context_ready"; space: string; preview: DraftPreview }
  | { type: "context_failed"; space: string; error: string }
  | { type: "context_review" }
  | { type: "context_approved"; packs: { space: string; name: string; entries: number; bytes: number; assetBytes: number; budgetKb: number }[] }
  | { type: "context_skipped" };

/** A question to one participant or the moderator after the report. */
export type FollowUpEvent =
  | { type: "followup_asked"; id: string; seat: string; question: string }
  /** What the agent does meanwhile; not kept once it has answered. */
  | { type: "followup_tool"; id: string; title: string }
  | { type: "followup_answered"; id: string; seat: string; text: string; durationMs: number }
  | { type: "followup_failed"; id: string; seat: string; error: string };

/** The events after which a session's stream has nothing more to send. */
export const endsStream = (e: StreamEvent): boolean => e.type === "saved" || e.type === "failed" || e.type === "followup_answered" || e.type === "followup_failed";

/** The person's answer to the context review: the items kept per space, or no context at all. */
export type ContextApproval = { skip: true } | { skip?: false; spaces: { space: string; items: { path: string; lines?: { from: number; to: number }; reason?: string }[]; agentNotes?: boolean }[] };

export interface LoggedEvent {
  seq: number;
  at: string;
  event: StreamEvent;
}

/** preparing: librarians at work; review: waiting for the person to approve the context. */
/** interrupted: the app closed or the run failed mid-way; it can continue from its checkpoint. */
export type SessionStatus = "preparing" | "review" | "running" | "done" | "failed" | "stopped" | "interrupted";

const LIVE: SessionStatus[] = ["preparing", "review", "running"];
export const isLive = (s: SessionStatus) => LIVE.includes(s);

export interface SessionSummary {
  id: string;
  question: string;
  /** Short title the moderator wrote from the question (newer sessions). */
  title?: string;
  panelName: string;
  scenario?: string;
  status: SessionStatus;
  /** Another Consilium process runs it: this one can only show what is saved. */
  elsewhere?: true;
  startedAt: string;
  finishedAt?: string;
  hasReport: boolean;
  /** The run failed before any participant answered (no network, nobody signed in); known until the app closes. */
  unanswered?: boolean;
  /** Space the chat belongs to. */
  space?: string;
  /** An outside agent that started it over MCP, e.g. "Claude Code". */
  requestedBy?: string;
  /** The evaluation run it belongs to. */
  evalRun?: string;
  /** Pinned to the top of the sidebar. */
  pinned?: boolean;
  /** At least one participant ran Deep Research before the discussion. */
  deepResearch?: boolean;
  /** Set for a "what if" branch: the session it came from, the last shared round and the new condition. */
  parent?: SessionParent;
  /** The recurring consilium it is a run of. */
  series?: Omit<SeriesRun, "previous">;
}

export type SessionParent = Pick<BranchOrigin, "id" | "afterRound" | "note">;

const parentField = (p?: BranchOrigin): { parent?: SessionParent } => (p ? { parent: { id: p.id, afterRound: p.afterRound, note: p.note } } : {});

const seriesField = (s?: SeriesRun): Pick<SessionSummary, "series"> => (s ? { series: { id: s.id, ...(s.due ? { due: s.due } : {}), ...(s.late ? { late: s.late } : {}) } } : {});

/** What the sidebar's session menu may change in a saved session. */
export interface SessionPatch {
  title?: string;
  /** null moves the chat out of any space. */
  space?: string | null;
  pinned?: boolean;
}

export class SessionBusyError extends Error {}

export interface SessionDetail extends SessionSummary {
  panel: Panel;
  materials: { name: string; source: string }[];
  /** For a finished session, rebuilt from its transcript; for a live one, the log so far. */
  events: LoggedEvent[];
  report: string | null;
  reportMd: boolean;
  dropped: { seat: string; reason: string }[];
  analysis: PositionAnalysis;
  /** Deep Research dossiers whose files are still in the session's research/ folder. */
  research?: ResearchEntry[];
  /** The moderator is writing the report again (dev builds). */
  regenerating?: boolean;
  /** Why the last report regeneration failed; the old report stays. */
  regenerateError?: string;
  /** The last check of the links the participants cited, if the person ran one. */
  links?: LinksReport;
  /** The run did not finish and can continue from its last finished round. */
  resumable?: boolean;
  /** Subscription limits this consilium used, per provider (when they could be read). */
  limitsSpent?: LimitSpend[];
  /** Tokens each provider's agents reported over the session. */
  tokensUsed?: ProviderTokens[];
  /** Scripted demo agents ran it (and answer questions after the report). */
  demo?: boolean;
  /** Seat ids (and "moderator") that can be asked a question after the report. */
  askable?: string[];
  /** Someone is answering such a question now; its events come over the session's stream. */
  asking?: boolean;
  /** About how many percentage points of the provider's 5-hour window one turn of a seat uses. */
  turnCosts?: Record<string, number>;
}

export interface Consultation {
  id: string;
  /** null: the run failed, see `error`. */
  result: ConsiliumResult | null;
  error?: string;
  limits: LimitSpend[];
  /** It continued an interrupted session, so its wall time says nothing. */
  resumed: boolean;
}

export interface TurnHistory {
  sessions: number;
  /** Average length of one turn. */
  turnMs?: number;
  /** Points of the 5-hour window and the turns that used them, per provider. */
  points: Record<string, { points: number; turns: number }>;
}

/** A reading of the start older than this is not a fair baseline: use the first one in the session instead. */
const STALE_LIMITS_MS = 15 * 60_000;

/** A dossier as the report lists it: no text, only what its row shows. */
export interface ResearchEntry {
  seat: string;
  /** File name inside research/, e.g. "analyst.md"; the dossier's id in the API. */
  name: string;
  durationMs: number;
  sources: number;
  summary: string;
}

/** One dossier for its own window. */
export interface ResearchDossier extends ResearchEntry {
  question: string;
  /** The file without the header and footer the app wrote around the dossier. */
  markdown: string;
  sourceList: string[];
  research: ResearchOverview;
}

/** research/<seat>.md as store.ts names it: one plain file name, no folders. */
const RESEARCH_NAME = /^[\p{L}\p{N}_-]+\.md$/u;

class LiveSession {
  readonly events: LoggedEvent[] = [];
  readonly listeners = new Set<(e: LoggedEvent) => void>();
  readonly notes: string[] = [];
  /** Notes only the moderator reads, when it writes the report. */
  readonly moderatorNotes: string[] = [];
  /** The moderator has taken its notes: anything sent now would be lost. */
  reporting = false;
  readonly stop = new StopControl();
  status: SessionStatus = "running";
  finishedAt?: string;
  report: string | null = null;
  title?: string;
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
    public materials: { name: string; source: string }[],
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

  end(status: SessionStatus, finishedAt = new Date().toISOString(), error?: string): void {
    this.status = status;
    this.finishedAt = finishedAt;
    this.push(error === undefined ? { type: "saved" } : { type: "failed", error });
    this.settle(error);
  }

  push(event: StreamEvent): void {
    const e: LoggedEvent = { seq: this.events.length + 1, at: new Date().toISOString(), event };
    this.events.push(e);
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
class AskLog {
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

const ELSEWHERE = "the session is still running in another Consilium process";

const ID_RE = /^[\p{L}\p{N}_.-]+$/u;

/** Runs sessions in the background and reads finished ones from disk. */
export class SessionManager {
  private readonly live = new Map<string, LiveSession>();
  /** Saved sessions whose report the moderator is writing again, and the last failure of each. */
  private readonly regenerating = new Set<string>();
  /** Sessions whose checkpoint is being read to go on. */
  private readonly resuming = new Set<string>();
  private readonly regenerateErrors = new Map<string, string>();
  /** The last question asked in each session since the app started, answered or not. */
  private readonly asks = new Map<string, AskLog>();
  private readonly finishedListeners = new Set<(s: SessionSummary) => void>();
  private readonly contextListeners = new Set<(s: SessionSummary, spaces: string[]) => void>();

  constructor(
    private readonly opts: {
      sessionsDir: string;
      createAgent: AgentFactory;
      ledger?: string | null;
      configDirs?: ConfigDirs;
      /** Current subscription limits of every provider that can tell; read at the start and the end of a run. */
      limits?: () => Promise<ProviderRateLimits[]>;
    },
  ) {}

  get sessionsDir(): string {
    return this.opts.sessionsDir;
  }

  /** New sessions go to `dir`, and the list shows that folder (the desktop app's folder choice). */
  setSessionsDir(dir: string): void {
    this.opts.sessionsDir = dir;
  }

  validId(id: string): boolean {
    return ID_RE.test(id) && !id.startsWith(".") && id !== "..";
  }

  /**
   * Prepares the folder and materials (errors surface to the caller), then runs in the background.
   * With `contexts`, one librarian per space picks files first, and the consilium waits for
   * approve() (status "preparing", then "review").
   */
  async start(req: SessionRequest, override?: { createAgent: AgentFactory; ledger: string | null }, contexts?: Space[]): Promise<string> {
    const prepared = await prepareSession(req, this.opts.sessionsDir, this.opts.configDirs);
    if (override) prepared.demo = true;
    const s = new LiveSession(
      prepared.id,
      prepared.question,
      prepared.panel,
      prepared.scenario?.id,
      prepared.materials.map((m) => ({ name: m.path, source: m.source })),
      new Date().toISOString(),
      prepared.space,
      prepared.requestedBy,
      prepared.evalRun,
      undefined,
      prepared.series,
      !!prepared.demo,
    );
    this.live.set(s.id, s);
    if (!contexts?.length) {
      this.run(s, prepared, override);
      return s.id;
    }
    s.status = "preparing";
    s.pending = { prepared, override };
    s.push({ type: "context_start", spaces: contexts.map((c) => ({ id: c.id, name: c.name, selection: c.selection, budgetKb: c.budgetKb, assets: c.assets })) });
    const librarian = { provider: prepared.panel.moderator.provider, model: prepared.panel.moderator.model, createAgent: override?.createAgent ?? this.opts.createAgent };
    void Promise.all(
      contexts.map(async (space) => {
        s.drafts.set(space.id, { space });
        try {
          const draft = await prepareContext(
            { path: space.path, selection: space.selection, budgetKb: space.budgetKb, agentNotes: space.agentNotes, assets: space.assets },
            prepared.question,
            librarian,
            (st) => s.status === "preparing" && s.push({ type: "context_progress", space: space.id, stage: st.stage, ...(st.stage === "selecting" ? { files: st.files } : {}) }),
          );
          if (s.status !== "preparing") return;
          s.drafts.set(space.id, { space, draft });
          s.push({ type: "context_ready", space: space.id, preview: await previewDraft(draft) });
        } catch (e) {
          if (s.status === "preparing") s.push({ type: "context_failed", space: space.id, error: e instanceof Error ? e.message : String(e) });
        }
      }),
    ).then(() => {
      if (s.status !== "preparing") return;
      s.status = "review";
      s.push({ type: "context_review" });
      const summary = s.summary();
      const names = [...s.drafts.values()].map((d) => d.space.name);
      for (const l of this.contextListeners) {
        try {
          l(summary, names);
        } catch {
          // A listener's failure must not affect the session.
        }
      }
    });
    return s.id;
  }

  /** The person approved (or skipped) the context: build the packs and start the consilium. */
  async approve(id: string, answer: ContextApproval): Promise<"started" | "not_waiting"> {
    const s = this.live.get(id);
    if (!s || s.status !== "review" || !s.pending) return "not_waiting";
    const { prepared, override } = s.pending;
    const packs: PackRequest[] = [];
    const spaces: Space[] = [];
    if (!answer.skip) {
      for (const a of answer.spaces) {
        const d = s.drafts.get(a.space);
        if (!d?.draft) throw new Error(`no context from space ${a.space}`);
        const agentNotes = a.agentNotes ?? d.draft.agentNotes;
        if (!a.items.length && !agentNotes) continue;
        const selection = reviewedSelection(d.draft, a.items);
        packs.push({ key: d.space.id.replace(/[^\p{L}\p{N}_-]+/gu, "-"), index: d.draft.index, selection, budgetKb: d.draft.budgetKb, agentNotes, assets: d.draft.assets });
        spaces.push(d.space);
      }
    }
    s.pending = undefined;
    s.status = "running";
    try {
      await attachPacks(prepared, packs);
    } catch (e) {
      const error = `could not build the context pack: ${e instanceof Error ? e.message : String(e)}`;
      await saveUnstarted(prepared, error, { startedAt: s.startedAt }).catch(() => {});
      s.end("failed", undefined, error);
      this.emitFinished(s);
      return "started";
    }
    s.materials = prepared.materials.map((m) => ({ name: m.path, source: m.source }));
    if (packs.length)
      s.push({
        type: "context_approved",
        packs: prepared.packs.map((p, i) => ({ space: spaces[i]!.id, name: spaces[i]!.name, entries: p.entries.length, bytes: p.bytes, assetBytes: p.assetBytes ?? 0, budgetKb: p.budgetKb })),
      });
    else s.push({ type: "context_skipped" });
    s.drafts.clear();
    this.run(s, prepared, override);
    return "started";
  }

  /** Called when every librarian of a session is done and the context waits for the person. */
  onContextReady(listener: (s: SessionSummary, spaceNames: string[]) => void): () => void {
    this.contextListeners.add(listener);
    return () => this.contextListeners.delete(listener);
  }

  private run(s: LiveSession, prepared: PreparedSession, override?: { createAgent: AgentFactory; ledger: string | null }, resume?: ConsiliumResult, claim?: Claim): void {
    s.status = "running";
    // Demo runs (an override) use no subscription.
    const before = !override && this.opts.limits ? this.opts.limits().then((l) => l.map((x) => expireWindows(x)), () => []) : null;
    s.finished = runSession(prepared, {
      createAgent: override?.createAgent ?? this.opts.createAgent,
      ledger: override ? override.ledger : this.opts.ledger,
      stop: s.stop,
      ...(resume ? { resume } : {}),
      ...(claim ? { claim } : {}),
      onProgress: (e) => s.push(e),
      askUser: async () => {
        const notes = s.notes.splice(0);
        return notes.length ? notes.join("\n\n") : undefined;
      },
      moderatorNotes: () => {
        s.reporting = true;
        // Notes for everyone that missed the last critique round still reach the moderator.
        return [...s.moderatorNotes.splice(0), ...s.notes.splice(0)];
      },
    }).then(
      async ({ result }) => {
        if (before) await this.saveLimits(s.id, ownTurns(result, prepared.parent), await before).catch(() => {});
        s.end(statusOf(result), result.finishedAt);
        this.emitFinished(s);
        return result;
      },
      (err: unknown) => {
        s.end("failed", undefined, err instanceof Error ? err.message : String(err));
        this.emitFinished(s);
        return null;
      },
    );
  }

  /** Called once for each session this manager ran, when it finishes or fails (the desktop app notifies). */
  onFinished(listener: (s: SessionSummary) => void): () => void {
    this.finishedListeners.add(listener);
    return () => this.finishedListeners.delete(listener);
  }

  /** How a session this manager runs ends; null if it does not run it. */
  async outcome(id: string): Promise<{ summary: SessionSummary; error?: string } | null> {
    return (await this.live.get(id)?.over) ?? null;
  }

  private emitFinished(s: LiveSession): void {
    // An evaluation runs dozens of sessions and reports once, when the whole run ends.
    if (s.evalRun) return;
    const summary = s.summary();
    for (const l of this.finishedListeners) {
      try {
        l(summary);
      } catch {
        // A listener's failure must not affect the session.
      }
    }
  }

  /**
   * Stops a running session. "summarize" ends the discussion and lets the moderator write the
   * report from the answers so far; "cancel" stops everything, the report included.
   */
  stop(id: string, mode: "summarize" | "cancel"): boolean {
    const s = this.live.get(id);
    if (!s || !isLive(s.status)) return false;
    if (s.status !== "running") {
      // Before the consilium began there is nothing to sum up: drop the waiting context.
      const error = "Cancelled before the consilium started";
      if (s.pending) void saveUnstarted(s.pending.prepared, error, { startedAt: s.startedAt, stopped: true }).catch(() => {});
      s.pending = undefined;
      s.drafts.clear();
      s.end("stopped", undefined, error);
      return true;
    }
    if (mode === "cancel") s.stop.cancel();
    else s.stop.summarize();
    return true;
  }

  /** Report files of finished sessions, for "previous session as context". */
  async previousReports(ids: string[]): Promise<{ id: string; report: string; question: string }[]> {
    const out = [];
    for (const id of ids) {
      if (!this.validId(id)) throw new Error(`bad session id: ${id}`);
      const rec = await this.readRecord(id);
      const report = path.join(this.opts.sessionsDir, id, "report.md");
      if (!rec || !(await this.hasFile(id, "report.md"))) throw new Error(`session ${id} has no report to attach`);
      out.push({ id, report, question: rec.question });
    }
    return out;
  }

  /**
   * Queues a note. For everyone, it goes out before the next critique round (or, when no round is
   * left, to the moderator for the report); for the moderator, it waits for the report. It is
   * accepted until the moderator starts the report, also while the context is still prepared.
   */
  addNote(id: string, text: string, to: "all" | "moderator" = "all"): "queued" | "not_running" | "too_late" {
    const s = this.live.get(id);
    if (!s || !isLive(s.status)) return "not_running";
    if (s.reporting) return "too_late";
    (to === "moderator" ? s.moderatorNotes : s.notes).push(text);
    return "queued";
  }

  /** What a recurring consilium takes over from a session that runs or has finished; null if it is gone. */
  async seriesSource(id: string): Promise<Pick<Series, "question" | "panel" | "scenario" | "files" | "urls" | "uploaded" | "previous" | "space" | "demo"> & { startedAt: string; series?: string } | null> {
    if (!this.validId(id)) return null;
    const live = this.live.get(id);
    const rec = await this.readRecord(id);
    const s = rec
      ? { question: rec.question, panel: rec.panel, scenario: rec.scenario, space: rec.space, demo: rec.demo, series: rec.series, startedAt: rec.result.startedAt, materials: rec.materials }
      : live && { question: live.question, panel: live.panel, scenario: live.scenario, space: live.space, demo: live.demo, series: live.series, startedAt: live.startedAt, materials: live.materials.map((m) => ({ path: m.name, source: m.source })) };
    if (!s) return null;
    return {
      question: s.question,
      panel: s.panel,
      startedAt: s.startedAt,
      ...materialInputs(path.join(this.opts.sessionsDir, id), s.materials),
      ...(s.scenario ? { scenario: s.scenario } : {}),
      ...(s.space ? { space: s.space } : {}),
      ...(s.demo ? { demo: true } : {}),
      ...(s.series ? { series: s.series.id } : {}),
    };
  }

  /** Makes a finished session the first run of a series. */
  async joinSeries(id: string, series: string): Promise<void> {
    if (this.isRunning(id) || this.regenerating.has(id)) throw new SessionBusyError("the session is still running");
    if (!(await this.changeRecord(id, (rec) => void (rec.series = { id: series })))) throw new Error("no such session");
  }

  /** How far a session is, while its participants work. */
  progress(id: string): RunProgress | null {
    const s = this.live.get(id);
    return s?.status === "running" ? runProgress(s.events.map((e) => e.event), s.panel) : null;
  }

  /** The saved record of a session, for comparing the runs of a series. */
  record(id: string): Promise<SessionRecord | null> {
    return this.validId(id) ? this.readRecord(id) : Promise.resolve(null);
  }

  subscribe(id: string, after: number, listener: (e: LoggedEvent) => void): (() => void) | null {
    const ask = this.asks.get(id);
    const s = ask?.followUp ? ask : this.live.get(id);
    if (!s) return null;
    // An answer that came before the client subscribed is sent again, so the stream always ends.
    const last = s === ask && ask.done ? ask.events.at(-1) : undefined;
    for (const e of s.events) if (e.seq > after || e === last) listener(e);
    s.listeners.add(listener);
    return () => s.listeners.delete(listener);
  }

  isRunning(id: string): boolean {
    const s = this.live.get(id);
    return this.resuming.has(id) || (!!s && isLive(s.status));
  }

  /** Another Consilium process runs this session now. */
  private async runsElsewhere(id: string, wait = false): Promise<boolean> {
    return !this.isRunning(id) && (await isOwned(path.join(this.opts.sessionsDir, id), wait));
  }

  /** A participant or the moderator is answering a question about this finished session. */
  isAsking(id: string): boolean {
    const a = this.asks.get(id);
    return !!a && !a.done;
  }

  /** How many such answers are in progress, for the app's quit warning and the idle exit. */
  asking(): number {
    return [...this.asks.values()].filter((a) => !a.done).length;
  }

  /**
   * Asks one participant or the moderator a question about a finished session, in the background.
   * The report stays as it is; the question and the answer go to followups.json. One at a time
   * per session, so every answer knows the ones before it.
   */
  async ask(id: string, ref: string, question: string): Promise<{ id: string; seat: string } | "busy" | "missing" | "no_seat"> {
    if (!this.validId(id)) return "missing";
    if (this.isRunning(id) || this.regenerating.has(id) || this.isAsking(id)) return "busy";
    const before = this.asks.get(id);
    const log = new AskLog();
    this.asks.set(id, log);
    const refuse = <T>(r: T): T => {
      if (before) this.asks.set(id, before);
      else this.asks.delete(id);
      return r;
    };
    const dir = path.join(this.opts.sessionsDir, id);
    try {
      const rec = await this.readRecord(id);
      if (!rec || !rec.result.rounds.length) return refuse("missing");
      const seat = findSeat(rec.result, ref);
      if (!seat) return refuse("no_seat");
      const earlier = await readFollowUps(dir);
      const f: FollowUp = { id: randomUUID(), seat, question, askedAt: new Date().toISOString() };
      await writeFollowUps(dir, [...earlier, f]);
      log.base = savedEvents(rec, earlier).length;
      log.followUp = f;
      log.push({ type: "followup_asked", id: f.id, seat, question });
      void this.answer(dir, rec, earlier, f, log);
      return { id: f.id, seat };
    } catch (e) {
      refuse(null);
      throw e;
    }
  }

  private async answer(dir: string, rec: SessionRecord, earlier: FollowUp[], f: FollowUp, log: AskLog): Promise<void> {
    try {
      const scenario = await loadScenario(rec.scenario ?? rec.panel.scenario, this.opts.configDirs).catch(() => undefined);
      const out = await askSeat({
        seat: f.seat,
        ask: f.question,
        question: rec.question,
        panel: rec.panel,
        scenario,
        materials: rec.materials,
        result: rec.result,
        earlier,
        createAgent: rec.demo ? demoFactory(1500) : this.opts.createAgent,
        workdir: dir,
        onEvent: (e) => {
          if (e.type === "tool_call" && e.title && e.status !== "completed") log.push({ type: "followup_tool", id: f.id, title: e.title });
        },
      });
      Object.assign(f, out);
      const ledger = rec.demo ? null : this.opts.ledger === undefined ? LEDGER : this.opts.ledger;
      const provider = f.seat === MODERATOR ? rec.result.moderator.provider : rec.result.seats.find((s) => s.id === f.seat)!.provider;
      if (ledger) await appendTurn(ledger, { at: new Date().toISOString(), session: path.basename(dir), provider, seat: f.seat, seconds: Math.round((f.durationMs ?? 0) / 1000), ok: !!f.answer }).catch(() => {});
      await writeFollowUps(dir, [...earlier, f]);
    } catch (e) {
      delete f.answer;
      f.error = e instanceof Error ? e.message : String(e);
    }
    log.done = true;
    log.push(followUpResult(f));
  }

  async list(): Promise<SessionSummary[]> {
    const out = new Map<string, SessionSummary>();
    const entries = await readdir(this.opts.sessionsDir, { withFileTypes: true }).catch(() => []);
    await Promise.all(
      entries
        .filter((e) => e.isDirectory() && this.validId(e.name))
        .map(async (e) => {
          const rec = await this.readRecord(e.name);
          if (rec) out.set(e.name, summaryOf(e.name, rec, await this.hasFile(e.name, "report.md")));
          else if (!this.live.has(e.name)) {
            const c = await readCheckpoint(path.join(this.opts.sessionsDir, e.name));
            if (c) out.set(e.name, unfinishedSummary(e.name, c.prepared, c.result, await this.runsElsewhere(e.name)));
          }
        }),
    );
    for (const s of this.live.values()) if (isLive(s.status) || !out.has(s.id)) out.set(s.id, s.summary());
    return [...out.values()].sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  }

  async get(id: string): Promise<SessionDetail | null> {
    if (!this.validId(id)) return null;
    const s = this.live.get(id);
    if (s && isLive(s.status)) {
      return {
        ...s.summary(),
        panel: s.panel,
        materials: s.materials,
        events: [...s.events],
        report: s.report,
        reportMd: false,
        dropped: [],
        analysis: analysisOf(s.events),
      };
    }
    const rec = await this.readRecord(id);
    if (!rec) {
      const c = await readCheckpoint(path.join(this.opts.sessionsDir, id));
      const elsewhere = !!c && (await this.runsElsewhere(id));
      if (s && !elsewhere) return { ...s.summary(), panel: s.panel, materials: s.materials, events: [...s.events], report: s.report, reportMd: false, dropped: [], analysis: analysisOf(s.events), ...(c ? { resumable: true } : {}) };
      if (!c) return null;
      const events = eventsFromResult(c.result, c.prepared.parent).filter((e) => e.event.type !== "done");
      return {
        ...unfinishedSummary(id, c.prepared, c.result, elsewhere),
        panel: c.prepared.panel,
        materials: c.prepared.materials.map((m) => ({ name: m.path, source: m.source })),
        events,
        analysis: analysisOf(events),
        report: null,
        reportMd: false,
        dropped: c.result.dropped,
        ...(elsewhere ? {} : { resumable: true }),
      };
    }
    const reportMd = await this.hasFile(id, "report.md");
    const saved = await readFollowUps(path.join(this.opts.sessionsDir, id));
    const ask = this.asks.get(id);
    const current = ask && !ask.done && ask.followUp ? ask : undefined;
    // The answer may have come after the file was read: a finished ask knows more than the file.
    const answered = ask?.done ? ask.followUp : undefined;
    const followUps = saved.filter((f) => f.id !== current?.followUp?.id).map((f) => (f.id === answered?.id ? answered : f));
    const events = [...savedEvents(rec, followUps), ...(current?.events ?? [])];
    const spent = await this.readLimits(id);
    return {
      ...summaryOf(id, rec, reportMd),
      panel: rec.panel,
      materials: rec.materials.map((m) => ({ name: m.path, source: m.source })),
      events,
      analysis: analysisOf(events),
      report: rec.result.report,
      reportMd,
      dropped: rec.result.dropped,
      research: await this.researchEntries(id, rec),
      ...(await this.readLinks(id).then((l) => (l ? { links: l } : {}))),
      ...(spent ? { limitsSpent: spent, turnCosts: turnCosts(ownTurns(rec.result, rec.parent), spent) } : {}),
      ...(rec.demo ? { demo: true } : {}),
      askable: askableSeats(rec.result),
      ...(current ? { asking: true } : {}),
      ...(() => {
        const used = tokensUsed(ownTurns(rec.result, rec.parent));
        return used.length ? { tokensUsed: used } : {};
      })(),
      ...(this.regenerating.has(id) ? { regenerating: true } : {}),
      ...(this.regenerateErrors.has(id) ? { regenerateError: this.regenerateErrors.get(id) } : {}),
    };
  }

  /**
   * Has the moderator write a saved session's report again with today's prompt, in the
   * background; the session's detail says `regenerating` until it is done. The old report.md
   * is kept as report.previous-<time>.md, and a failure leaves the old report in place.
   */
  /**
   * Opens every link the participants cited in a saved session and records which ones open.
   * Runs only when the person asks: it makes requests from this machine.
   */
  async checkLinks(id: string, opts: { fetch?: typeof fetch } = {}): Promise<LinksReport | null> {
    if (!this.validId(id)) return null;
    const rec = await this.readRecord(id);
    if (!rec) return null;
    const sources = [
      ...rec.result.rounds.flatMap((r) => Object.values(r.positions).flatMap((p) => p.position?.sources ?? [])),
      ...rec.result.turns.flatMap((t) => t.position?.sources ?? []),
      ...(rec.result.dossiers ?? []).flatMap((d) => d.sources),
    ];
    const report = await checkLinks(extractUrls(sources), opts);
    await writeFileAtomic(path.join(this.opts.sessionsDir, id, "links.json"), JSON.stringify(report, null, 2));
    return report;
  }

  private async readLinks(id: string): Promise<LinksReport | undefined> {
    try {
      return JSON.parse(await readFile(path.join(this.opts.sessionsDir, id, "links.json"), "utf8")) as LinksReport;
    } catch {
      return undefined;
    }
  }

  /** Continues an interrupted run from its checkpoint in a new live session. */
  async resume(id: string, override?: { createAgent: AgentFactory; ledger: string | null }): Promise<"started" | "busy" | "missing"> {
    if (!this.validId(id)) return "missing";
    if (this.isRunning(id) || this.regenerating.has(id)) return "busy";
    this.resuming.add(id);
    try {
      const dir = path.join(this.opts.sessionsDir, id);
      const unfinished = async () => ((await this.readRecord(id)) ? null : readCheckpoint(dir));
      if (!(await unfinished())) return "missing";
      const claim = await claimSession(dir);
      if (!claim) return "busy";
      // Read again: the process that ran it may have gone on or finished before the claim.
      const c = await unfinished();
      if (!c) {
        await claim.release();
        return "missing";
      }
      this.continueFrom(c.prepared, c.result, override, claim);
      return "started";
    } finally {
      this.resuming.delete(id);
    }
  }

  /**
   * Starts a "what if" branch in a session of its own: the parent's rounds up to `afterRound`,
   * then the new condition in the next critique round. The parent does not change.
   */
  async branch(id: string, req: BranchRequest): Promise<{ id: string } | "busy" | "missing" | "no_round" | "too_few"> {
    if (!this.validId(id)) return "missing";
    if (this.isRunning(id) || this.regenerating.has(id)) return "busy";
    const rec = await this.readRecord(id);
    if (!rec || !rec.result.rounds.length) return "missing";
    const round = rec.result.rounds.find((r) => r.round === req.afterRound);
    if (!round) return "no_round";
    if (Object.keys(round.positions).length < 2) return "too_few";
    const scenario = await loadScenario(rec.scenario ?? rec.panel.scenario, this.opts.configDirs).catch(() => undefined);
    const { prepared, result } = await prepareBranch(path.join(this.opts.sessionsDir, id), rec, req, scenario);
    this.continueFrom(prepared, result);
    return { id: prepared.id };
  }

  /** A new live session whose chat opens with what `result` already holds; then the run goes on. */
  private continueFrom(p: PreparedSession, result: ConsiliumResult, override?: { createAgent: AgentFactory; ledger: string | null }, claim?: Claim): void {
    const s = new LiveSession(p.id, p.question, p.panel, p.scenario?.id, p.materials.map((m) => ({ name: m.path, source: m.source })), result.startedAt, p.space, p.requestedBy, p.evalRun, p.parent, p.series, !!p.demo);
    for (const e of eventsFromResult(result, p.parent)) if (e.event.type !== "done") s.push(e.event);
    this.live.set(p.id, s);
    // A demo session never goes on with real agents.
    this.run(s, p, override ?? (p.demo ? { createAgent: demoFactory(1500), ledger: null } : undefined), result, claim);
  }

  async regenerateReport(id: string, override?: { createAgent: AgentFactory }): Promise<"started" | "busy" | "missing"> {
    if (!this.validId(id)) return "missing";
    if (this.isRunning(id) || this.regenerating.has(id) || this.isAsking(id)) return "busy";
    const rec = await this.readRecord(id);
    if (!rec || !rec.result.rounds.length) return "missing";
    this.regenerating.add(id);
    this.regenerateErrors.delete(id);
    const dir = path.join(this.opts.sessionsDir, id);
    void (async () => {
      const scenario = await loadScenario(rec.scenario ?? rec.panel.scenario, this.opts.configDirs).catch(() => undefined);
      const out = await regenerateReport({
        question: rec.question,
        panel: rec.panel,
        scenario,
        result: rec.result,
        parent: rec.parent,
        previousRun: rec.series?.previous,
        createAgent: override?.createAgent ?? this.opts.createAgent,
        workdir: dir,
      });
      if (!out.report) throw new Error(out.error ?? "the moderator wrote nothing");
      await oneAtATime(path.join(dir, "transcript.json"), async () => {
        // Read again: the session may have been renamed or moved meanwhile.
        const fresh = (await this.readRecord(id)) ?? rec;
        const stamp = new Date().toISOString();
        await copyFile(path.join(dir, "report.md"), path.join(dir, `report.previous-${stamp.replace(/[:.]/g, "-")}.md`)).catch(() => {});
        fresh.result = {
          ...fresh.result,
          report: out.report,
          reportError: undefined,
          moderator: out.moderator,
          turns: [...fresh.result.turns, out.turn],
          reportRegenerated: [...(fresh.result.reportRegenerated ?? []), stamp],
        };
        const sessions = { ...fresh.result.sessions };
        delete sessions[MODERATOR];
        if (out.sessionId) sessions[MODERATOR] = out.sessionId;
        fresh.result.sessions = sessions;
        const packs = fresh.packs ?? (fresh.pack ? [fresh.pack] : []);
        await saveSession(dir, fresh, renderReport({ question: fresh.question, panel: fresh.panel, materials: fresh.materials, result: fresh.result, scenario, packs, parent: fresh.parent }));
      });
    })()
      .catch((e: unknown) => this.regenerateErrors.set(id, e instanceof Error ? e.message : String(e)))
      .finally(() => this.regenerating.delete(id));
    return "started";
  }

  /** The dossiers of a saved session whose research/<name>.md exists; a deleted file drops its row. */
  private async researchEntries(id: string, rec: SessionRecord): Promise<ResearchEntry[]> {
    const out: ResearchEntry[] = [];
    for (const d of rec.result.dossiers ?? []) {
      const name = d.file?.startsWith("research/") ? d.file.slice("research/".length) : null;
      if (!name || !RESEARCH_NAME.test(name) || !(await this.hasFile(id, d.file!))) continue;
      out.push({ seat: d.seat, name, durationMs: d.durationMs, sources: d.sources.length, summary: d.summary });
    }
    return out;
  }

  /** One dossier, read from its file; null if the session, the dossier or its file is gone. */
  async dossier(id: string, name: string): Promise<ResearchDossier | null> {
    if (!this.validId(id) || !RESEARCH_NAME.test(name)) return null;
    const rec = await this.readRecord(id);
    const d = rec?.result.dossiers?.find((x) => x.file === `research/${name}`);
    if (!rec || !d) return null;
    let text = await readFile(path.join(this.opts.sessionsDir, id, "research", name), "utf8").catch(() => null);
    if (text === null) return null;
    const { header, footer } = dossierParts(rec, d);
    if (text.startsWith(`${header}\n`)) text = text.slice(header.length + 1);
    if (footer && text.endsWith(footer)) text = text.slice(0, -footer.length);
    return {
      seat: d.seat,
      name,
      durationMs: d.durationMs,
      sources: d.sources.length,
      summary: d.summary,
      question: rec.question,
      markdown: withoutChartTables(text.trim()),
      sourceList: d.sources,
      research: researchOverview(rec, d.seat),
    };
  }

  /**
   * Everything in a finished session's folder (transcript, report, materials, dossiers), for the
   * .zip export. A running one is refused, so the archive never holds half-written files.
   */
  async archiveEntries(id: string): Promise<ZipEntry[] | null> {
    if (!this.validId(id)) return null;
    if (this.isRunning(id)) throw new SessionBusyError("the session is still running; wait for it to finish");
    if (await this.runsElsewhere(id, true)) throw new SessionBusyError(ELSEWHERE);
    const dir = path.join(this.opts.sessionsDir, id);
    const found = await stat(dir).then(
      (s) => s.isDirectory(),
      () => false,
    );
    if (!found) return null;
    const report = await this.reportMarkdown(id);
    return (await folderEntries(dir, id)).map((e) => (report !== null && e.name === `${id}/report.md` ? { ...e, text: report } : e));
  }

  /** report.md for export, with the questions asked after it as a section of their own. */
  async reportMarkdown(id: string): Promise<string | null> {
    if (!this.validId(id)) return null;
    const dir = path.join(this.opts.sessionsDir, id);
    const report = await readFile(path.join(dir, "report.md"), "utf8").catch(() => null);
    const items = report === null ? [] : await readFollowUps(dir);
    const rec = items.length ? await this.readRecord(id) : null;
    return report !== null && rec ? withFollowUps(report, items, rec.result) : report;
  }

  /**
   * Renames, pins or moves a saved session: the change goes into its transcript.json.
   * A live one has no transcript yet, so it is refused; null if there is no such session.
   */
  async update(id: string, patch: SessionPatch): Promise<SessionSummary | null> {
    if (!this.validId(id)) return null;
    if (this.isRunning(id)) throw new SessionBusyError("the session is still running");
    const rec = await this.changeRecord(id, (r) => {
      if (patch.title !== undefined) r.result.title = patch.title;
      if (patch.space !== undefined) {
        if (patch.space === null) delete r.space;
        else r.space = patch.space;
      }
      if (patch.pinned !== undefined) {
        if (patch.pinned) r.pinned = true;
        else delete r.pinned;
      }
    });
    return rec && summaryOf(id, rec, await this.hasFile(id, "report.md"));
  }

  /** Changes a saved session's transcript.json, read again right before the write; null if there is none. */
  private changeRecord(id: string, edit: (rec: SessionRecord) => void): Promise<SessionRecord | null> {
    const file = path.join(this.opts.sessionsDir, id, "transcript.json");
    return oneAtATime(file, async () => {
      const rec = await this.readRecord(id);
      if (!rec) return null;
      edit(rec);
      await writeFileAtomic(file, JSON.stringify(rec, null, 2));
      return rec;
    });
  }

  /**
   * Deletes a finished session's folder: through `trash` (the desktop app moves it to the Trash),
   * otherwise for good. A running one is refused; false if there is no such session.
   */
  async remove(id: string, trash?: (dir: string) => Promise<void>): Promise<boolean> {
    if (!this.validId(id)) return false;
    if (this.isRunning(id)) throw new SessionBusyError("the session is still running; stop it first");
    if (this.isAsking(id)) throw new SessionBusyError("a participant is still answering a question in this session; wait for the answer");
    if (await this.runsElsewhere(id, true)) throw new SessionBusyError(ELSEWHERE);
    const dir = path.join(this.opts.sessionsDir, id);
    const found = await stat(dir).then(
      (s) => s.isDirectory(),
      () => false,
    );
    this.asks.delete(id);
    if (!found) return this.live.delete(id);
    if (trash) await trash(dir);
    else await rm(dir, { recursive: true, force: true });
    this.live.delete(id);
    return true;
  }

  /**
   * One consilium of an evaluation, from start to end. `previousId` is the session an interrupted
   * run left behind: a finished one is read as is, an unfinished one continues from its checkpoint.
   */
  async consult(req: SessionRequest, opts: { moderatorNote: string; previousId?: string; onStarted: (id: string) => Promise<void> }): Promise<Consultation> {
    let id = opts.previousId;
    let resumed = false;
    if (id) {
      const rec = await this.readRecord(id);
      if (rec?.result.report) return { id, result: rec.result, limits: (await this.readLimits(id)) ?? [], resumed: false };
      resumed = !rec && (await this.resume(id)) === "started";
    }
    if (!id || !resumed) id = await this.start(req);
    this.addNote(id, opts.moderatorNote, "moderator");
    const finished = this.live.get(id)!.finished;
    await opts.onStarted(id);
    const result = await finished;
    const failure = result ? undefined : this.live.get(id)?.events.findLast((e) => e.event.type === "failed")?.event;
    return { id, result, limits: (await this.readLimits(id)) ?? [], resumed, ...(failure?.type === "failed" ? { error: failure.error } : {}) };
  }

  /** What recent finished sessions used per turn, for forecasts. Quick ones only, when there are any. */
  async turnHistory(limit = 20): Promise<TurnHistory> {
    const list = (await this.list()).filter((s) => s.status === "done" && !s.deepResearch).slice(0, limit);
    const all = (await Promise.all(list.map(async (s) => ({ rec: await this.readRecord(s.id), limits: await this.readLimits(s.id) })))).filter((x) => x.rec);
    const fast = all.filter((x) => x.rec!.panel.depth === "fast");
    const used = fast.length ? fast : all;
    const points: TurnHistory["points"] = {};
    let ms = 0;
    let turns = 0;
    for (const { rec, limits } of used) {
      const r = ownTurns(rec!.result, rec!.parent);
      const providerOf = new Map<string, string>(r.seats.map((s) => [s.id, s.provider]));
      const perProvider = new Map<string, number>();
      for (const t of r.turns) {
        const p = providerOf.get(t.seat) ?? r.moderator.provider;
        perProvider.set(p, (perProvider.get(p) ?? 0) + 1);
        if (!t.ok) continue;
        ms += t.durationMs;
        turns++;
      }
      for (const l of limits ?? []) {
        if (!l.fiveHour) continue;
        const sum = (points[l.provider] ??= { points: 0, turns: 0 });
        sum.points += l.fiveHour.points;
        sum.turns += perProvider.get(l.provider) ?? 0;
      }
    }
    return { sessions: used.length, ...(turns ? { turnMs: ms / turns } : {}), points };
  }

  /** Newest transcripts first, for usage hints. */
  async recentResults(limit: number): Promise<ConsiliumResult[]> {
    const list = (await this.list()).filter((s) => s.status !== "running").slice(0, limit);
    const recs = await Promise.all(list.map((s) => this.readRecord(s.id)));
    return recs.filter((r): r is SessionRecord => !!r).map((r) => ownTurns(r.result, r.parent));
  }

  /** Writes limits.json: what the session used of each provider's subscription windows. */
  private async saveLimits(id: string, result: ConsiliumResult, before: ProviderRateLimits[]): Promise<void> {
    // Reading the limits starts the agents' CLIs; do not hold the finished session back for long.
    const read = await Promise.race([this.opts.limits!(), new Promise<null>((r) => setTimeout(() => r(null), 8_000).unref?.())]);
    if (!read) return;
    const started = Date.parse(result.startedAt);
    // A reading taken before the session started (Claude's limits come from an older consilium
    // until this one is saved) is not the end state: use what the agents reported in this session.
    const inSessionLast = latestRateLimits([result]);
    const after = [...new Set([...read, ...inSessionLast].map((l) => l.provider))].flatMap((provider) => {
      const current = read.find((l) => l.provider === provider);
      if (current && Date.parse(current.at) >= started) return [current];
      const last = inSessionLast.find((l) => l.provider === provider);
      return last ? [last] : [];
    });
    const inSession = earliestRateLimits(result);
    const baseline = [...new Set([...before, ...inSession].map((l) => l.provider))].flatMap((provider) => {
      const read = before.find((l) => l.provider === provider);
      const fresh = read && started - Date.parse(read.at) <= STALE_LIMITS_MS ? read : undefined;
      const fallback = inSession.find((l) => l.provider === provider);
      return fresh ? [fresh] : fallback ? [fallback] : [];
    });
    const providers = [...result.seats.map((x) => x.provider as string), result.moderator.provider];
    const spent = limitsSpent(baseline, after, providers, result.startedAt);
    await writeFileAtomic(path.join(this.opts.sessionsDir, id, "limits.json"), JSON.stringify({ before: baseline, after, spent }, null, 2));
  }

  private async readLimits(id: string): Promise<LimitSpend[] | undefined> {
    try {
      const data = JSON.parse(await readFile(path.join(this.opts.sessionsDir, id, "limits.json"), "utf8")) as { spent?: LimitSpend[] };
      return data.spent?.length ? data.spent : undefined;
    } catch {
      return undefined;
    }
  }

  private async readRecord(id: string): Promise<SessionRecord | null> {
    try {
      return JSON.parse(await readFile(path.join(this.opts.sessionsDir, id, "transcript.json"), "utf8")) as SessionRecord;
    } catch {
      return null;
    }
  }

  private async hasFile(id: string, name: string): Promise<boolean> {
    return stat(path.join(this.opts.sessionsDir, id, name)).then(
      (s) => s.isFile(),
      () => false,
    );
  }
}

function statusOf(r: ConsiliumResult): SessionStatus {
  return r.report ? "done" : r.stoppedByUser ? "stopped" : "failed";
}

function summaryOf(id: string, rec: SessionRecord, hasReportFile: boolean): SessionSummary {
  return {
    id,
    question: rec.question,
    ...(rec.result.title ? { title: rec.result.title } : {}),
    panelName: rec.panel.name,
    scenario: rec.scenario ?? rec.panel.scenario,
    status: statusOf(rec.result),
    startedAt: rec.result.startedAt,
    finishedAt: rec.result.finishedAt,
    hasReport: hasReportFile && rec.result.report !== null,
    ...(rec.space ? { space: rec.space } : {}),
    ...(rec.requestedBy ? { requestedBy: rec.requestedBy } : {}),
    ...(rec.evalRun ? { evalRun: rec.evalRun } : {}),
    ...(rec.pinned ? { pinned: true } : {}),
    ...(researched(rec.panel) ? { deepResearch: true } : {}),
    ...parentField(rec.parent),
    ...seriesField(rec.series),
  };
}

/** A session known only by its checkpoint: another process runs it, or its run was interrupted. */
function unfinishedSummary(id: string, p: PreparedSession, r: ConsiliumResult, elsewhere: boolean): SessionSummary {
  return {
    id,
    question: p.question,
    ...(r.title ? { title: r.title } : {}),
    panelName: p.panel.name,
    scenario: p.scenario?.id ?? p.panel.scenario,
    ...(elsewhere ? { status: "running", elsewhere } : { status: "interrupted", finishedAt: r.finishedAt }),
    startedAt: r.startedAt,
    hasReport: false,
    ...(p.space ? { space: p.space } : {}),
    ...(p.requestedBy ? { requestedBy: p.requestedBy } : {}),
    ...(p.evalRun ? { evalRun: p.evalRun } : {}),
    ...(researched(p.panel) ? { deepResearch: true } : {}),
    ...parentField(p.parent),
    ...seriesField(p.series),
  };
}

/** The sidebar and the report mark sessions where someone ran Deep Research. */
function researched(panel: Panel): boolean {
  return panel.participants.some((p) => p.deep_research);
}

/** Rebuilds the live event stream from a saved transcript, so one view serves both. */
export function eventsFromResult(r: ConsiliumResult, parent?: BranchOrigin): LoggedEvent[] {
  // Sessions saved before `usedModel`: the last turn's events may still name the model.
  const modelOf = (id: string) => reportedModel(r.turns.filter((t) => t.seat === id).at(-1)?.events ?? []);
  const { provider, model } = r.moderator;
  const events: StreamEvent[] = [
    {
      type: "starting",
      seats: r.seats.map((s) => ({ ...s, usedModel: s.usedModel ?? modelOf(s.id) })),
      moderator: { provider, model, usedModel: r.moderator.usedModel ?? modelOf("moderator") },
    },
  ];
  if (r.title) events.push({ type: "title", text: r.title });
  const researchTurns = r.turns.filter((t) => t.kind === "research");
  if (researchTurns.length) {
    events.push({ type: "research_start", seats: [...new Set(researchTurns.map((t) => t.seat))] });
    for (const t of researchTurns) {
      const d = r.dossiers?.find((x) => x.seat === t.seat);
      if (t.ok && d) events.push({ type: "researched", seat: t.seat, ok: true, durationMs: d.durationMs, text: d.text, summary: d.summary, sources: d.sources });
      else if (!t.ok && !researchTurns.some((x) => x.seat === t.seat && x.ok)) events.push({ type: "researched", seat: t.seat, ok: false, durationMs: t.durationMs, text: "", summary: "", sources: [], error: `${t.error?.kind}: ${t.error?.message}` });
    }
  }
  const notes = notesByRound(r);
  let round = -1;
  for (const [i, t] of r.turns.entries()) {
    if (i === parent?.turns) events.push({ type: "branched", afterRound: parent.afterRound });
    if ((t.kind === "position" || t.kind === "critique") && t.round !== round) {
      round = t.round;
      events.push({ type: "round_start", round });
      const note = notes.get(round);
      if (note) events.push({ type: "user_note", round, text: note });
    }
    if ((t.kind === "position" || t.kind === "critique") && t.ok) {
      events.push({
        type: "answered",
        seat: t.seat,
        round: t.round,
        thesis: t.position?.thesis ?? stripJsonBlock(t.text).slice(0, 200),
        confidence: t.position?.confidence,
        durationMs: t.durationMs,
        text: stripJsonBlock(t.text),
        position: t.position ?? null,
      });
    } else if (t.kind === "format_fix" && t.ok && t.position) {
      // The fix supplies the position for the answer before it.
      const prev = [...events].reverse().find((e) => e.type === "answered" && e.seat === t.seat && e.round === t.round);
      if (prev && prev.type === "answered") {
        prev.position = t.position;
        prev.thesis = t.position.thesis;
        prev.confidence = t.position.confidence;
      }
    } else if (t.kind === "moderator_check" && t.ok) {
      const c = parseModeratorCheck(t.text);
      if (c) events.push({ type: "moderator_check", round: t.round, continue: c.continue, reason: c.reason });
    }
  }
  if (r.turns.length === parent?.turns) events.push({ type: "branched", afterRound: parent.afterRound });
  if (r.stoppedByUser) events.push({ type: "stopped", round: r.stoppedByUser.round, summarize: r.stoppedByUser.summarized });
  for (const text of r.moderatorNotes ?? []) events.push({ type: "user_note", round: r.rounds.length, text, to: "moderator" });
  for (const d of r.dropped) events.push({ type: "dropped", seat: d.seat, reason: d.reason });
  if (r.report) events.push({ type: "report", text: r.report });
  events.push({ type: "done" });
  return events.map((event, i) => ({ seq: i + 1, at: r.finishedAt, event }));
}

const followUpResult = (f: FollowUp): FollowUpEvent =>
  f.answer
    ? { type: "followup_answered", id: f.id, seat: f.seat, text: f.answer, durationMs: f.durationMs ?? 0 }
    : { type: "followup_failed", id: f.id, seat: f.seat, error: f.error ?? "Interrupted before the answer came" };

/** A saved session's events with the questions asked after the report at the end. */
function savedEvents({ result, parent, failure }: SessionRecord, followUps: FollowUp[]): LoggedEvent[] {
  const events = eventsFromResult(result, parent);
  if (failure) events[events.length - 1]!.event = { type: "failed", error: failure };
  for (const f of followUps)
    for (const event of [{ type: "followup_asked", id: f.id, seat: f.seat, question: f.question }, followUpResult(f)] satisfies FollowUpEvent[]) events.push({ seq: events.length + 1, at: f.askedAt, event });
  return events;
}

function analysisOf(events: LoggedEvent[]): PositionAnalysis {
  const start = events.find((e) => e.event.type === "starting")?.event;
  const seats = start && start.type === "starting" ? start.seats.map((s) => ({ id: s.id, label: s.label })) : [];
  const answers = events.flatMap((e) => (e.event.type === "answered" ? [{ seat: e.event.seat, round: e.event.round, position: e.event.position }] : []));
  return analyzePositions({ seats, answers });
}
