import { randomUUID } from "node:crypto";
import { copyFile, readdir, rm, stat } from "node:fs/promises";
import path from "node:path";
import { demoFactory } from "../agents/demo-agent.js";
import type { AgentFactory } from "../agents/factory.js";
import { type ConfigDirs, loadScenario } from "../config/load.js";
import type { Scenario } from "../config/schema.js";
import { askableSeats, askSeat, findSeat, type FollowUp, MODERATOR } from "../orchestrator/followup.js";
import { type ConsiliumResult, type ModelChoice, ownTurns, regenerateReport } from "../orchestrator/orchestrator.js";
import { chatGuard } from "../materials/materials.js";
import { prepareContext, previewDraft, reviewedSelection } from "../project/context.js";
import type { Space } from "../project/spaces.js";
import { numbersPrompt } from "../prompts/builder.js";
import { type LinksReport } from "../report/links.js";
import { parseNumbers } from "../report/numbers.js";
import { AskLog, LiveSession, materialView } from "./live-session.js";
import { SessionFiles } from "./session-files.js";
import { type SearchResult, SessionSearch } from "./search.js";
import { SessionIndex } from "./session-index.js";
import { type Consultation, type ContextApproval, isLive, type LoggedEvent, type ResearchDossier, SessionBusyError, type SessionDetail, type SessionPatch, type SessionSummary, type TurnHistory } from "./session-types.js";
import { analysisOf, eventsFromResult, followUpResult, historyOf, savedEvents, statusOf, summaryOf, unfinishedSummary } from "./session-view.js";
import { expireWindows, type ProviderRateLimits, tokensUsed, turnCosts } from "./usage.js";
import { folderEntries, type ZipEntry } from "./zip.js";
import { type BranchRequest, prepareBranch, seatsAfter } from "../session/branch.js";
import { readFollowUps, writeFollowUps } from "../session/followups.js";
import { checkNumbers, fixNumber, withoutFixes } from "../session/numbers.js";
import { type Claim, claimSession, isOwned } from "../session/owner.js";
import { runProgress, type RunProgress } from "../session/progress.js";
import { renderReport } from "../session/report.js";
import { attachPacks, LEDGER, type PackRequest, type PreparedSession, prepareSession, readCheckpoint, runSession, saveUnstarted, type SessionRequest } from "../session/run.js";
import { materialInputs, type Series } from "../session/series.js";
import { saveSession, type SessionRecord } from "../session/store.js";
import { oneAtATime } from "../storage/json-file.js";
import { appendTurn } from "../usage/ledger.js";

export * from "./session-types.js";
export { eventsFromResult } from "./session-view.js";

const ELSEWHERE = "the session is still running in another Consilium process";

/** Runs sessions in the background and reads finished ones from disk. */
export class SessionManager {
  private readonly files = new SessionFiles(() => this.opts.sessionsDir);
  private readonly index = new SessionIndex();
  private readonly texts = new SessionSearch();
  private readonly live = new Map<string, LiveSession>();
  /** Saved sessions whose report the moderator is writing again, and the last failure of each. */
  private readonly regenerating = new Set<string>();
  /** Sessions whose checkpoint is being read to go on. */
  private readonly resuming = new Set<string>();
  private readonly regenerateErrors = new Map<string, string>();
  /** Saved sessions whose moderator is listing the report's numbers, and the last failure of each. */
  private readonly listing = new Set<string>();
  private readonly listingErrors = new Map<string, string>();
  /** The last question asked in each session since the app started, answered or not. */
  private readonly asks = new Map<string, AskLog>();
  private readonly finishedListeners = new Set<(s: SessionSummary) => void>();
  private readonly modelListeners = new Set<(s: SessionSummary) => void>();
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
    return this.files.validId(id);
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
      prepared.materials.map(materialView),
      new Date().toISOString(),
      prepared.space,
      prepared.requestedBy,
      prepared.evalRun,
      undefined,
      prepared.series,
      !!prepared.demo,
    );
    s.noSecrets = prepared.noSecrets;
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
            { path: space.path, selection: space.selection, budgetKb: space.budgetKb, agentNotes: space.agentNotes, assets: space.assets, ...(prepared.noSecrets ? { closed: chatGuard(this.sessionsDir) } : {}) },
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
    s.materials = prepared.materials.map(materialView);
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

  private run(s: LiveSession, prepared: PreparedSession, override?: { createAgent: AgentFactory; ledger: string | null }, resume?: ConsiliumResult, claim?: Claim, byHand = !!resume): void {
    s.status = "running";
    // Demo runs (an override) use no subscription.
    const before = !override && this.opts.limits ? this.opts.limits().then((l) => l.map((x) => expireWindows(x)), () => []) : null;
    // Continuing a run by hand (`byHand`) means that the person is there, however it started.
    const attended = !prepared.evalRun && (byHand || !(prepared.unattended || prepared.series?.due || prepared.requestedBy));
    s.finished = runSession(prepared, {
      ...(attended
        ? {
            chooseModel: (need) => {
              const choice = s.waitForModel(need);
              this.tell(this.modelListeners, s);
              return choice;
            },
          }
        : {}),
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
        if (before) await this.files.saveLimits(s.id, ownTurns(result, prepared.parent), await before, this.opts.limits!).catch(() => {});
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

  /** The person chose another model for a seat, or null to go on without it. */
  chooseModel(id: string, seat: string, choice: ModelChoice | null): boolean {
    return this.live.get(id)?.chooseModel(seat, choice) ?? false;
  }

  /** Called when a seat's model cannot go on and the run waits for the person to choose another. */
  onModelNeeded(listener: (s: SessionSummary) => void): () => void {
    this.modelListeners.add(listener);
    return () => this.modelListeners.delete(listener);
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
    if (!s.evalRun) this.tell(this.finishedListeners, s);
  }

  private tell(listeners: Set<(s: SessionSummary) => void>, s: LiveSession): void {
    const summary = s.summary();
    for (const l of listeners) {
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
      const rec = await this.files.readRecord(id);
      const report = path.join(this.opts.sessionsDir, id, "report.md");
      if (!rec || !(await this.files.hasFile(id, "report.md"))) throw new Error(`session ${id} has no report to attach`);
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

  /** Whether an outside agent named the session's files. A branch without the mark is known by what it grew from; when that is gone, the answer is yes. */
  async filesByAgent(id: string, record?: SessionRecord): Promise<boolean> {
    const seen = new Set<string>();
    for (let at: string | undefined = id, rec = record; at && !seen.has(at); at = rec?.parent?.id, rec = undefined) {
      seen.add(at);
      rec ??= (this.validId(at) && (await this.files.readRecord(at))) || undefined;
      if (rec?.noSecrets || rec?.requestedBy) return true;
      if (!rec) return at !== id;
      if (rec.noSecrets === false) return false;
    }
    return false;
  }

  /** What a recurring consilium takes over from a session that runs or has finished; null if it is gone. */
  async seriesSource(id: string): Promise<Pick<Series, "question" | "panel" | "scenario" | "files" | "urls" | "uploaded" | "previous" | "space" | "demo" | "noSecrets"> & { startedAt: string; series?: string } | null> {
    if (!this.validId(id)) return null;
    const live = this.live.get(id);
    const rec = await this.files.readRecord(id);
    const s = rec
      ? { question: rec.question, panel: rec.panel, scenario: rec.scenario, space: rec.space, demo: rec.demo, noSecrets: await this.filesByAgent(id, rec), series: rec.series, startedAt: rec.result.startedAt, materials: rec.materials }
      : live && { question: live.question, panel: live.panel, scenario: live.scenario, space: live.space, demo: live.demo, noSecrets: live.noSecrets, series: live.series, startedAt: live.startedAt, materials: live.materials.map(({ name, ...m }) => ({ ...m, path: name })) };
    if (!s) return null;
    return {
      question: s.question,
      panel: s.panel,
      startedAt: s.startedAt,
      ...materialInputs(path.join(this.opts.sessionsDir, id), s.materials),
      ...(s.scenario ? { scenario: s.scenario } : {}),
      ...(s.noSecrets ? { noSecrets: true as const } : {}),
      ...(s.space ? { space: s.space } : {}),
      ...(s.demo ? { demo: true } : {}),
      ...(s.series ? { series: s.series.id } : {}),
    };
  }

  /** Makes a finished session the first run of a series. */
  async joinSeries(id: string, series: string): Promise<void> {
    if (this.isRunning(id) || this.regenerating.has(id)) throw new SessionBusyError("the session is still running");
    if (!(await this.files.changeRecord(id, (rec) => void (rec.series = { id: series })))) throw new Error("no such session");
  }

  /** How far a session is, while its participants work. */
  progress(id: string): RunProgress | null {
    const s = this.live.get(id);
    return s?.status === "running" ? runProgress(s.events.map((e) => e.event), s.panel) : null;
  }

  /** The saved record of a session, for comparing the runs of a series. */
  record(id: string): Promise<SessionRecord | null> {
    return this.validId(id) ? this.files.readRecord(id) : Promise.resolve(null);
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
    return [...this.asks.values()].filter((a) => !a.done).length + this.listing.size;
  }

  /**
   * Asks one participant or the moderator a question about a finished session, in the background.
   * The report stays as it is; the question and the answer go to followups.json. One at a time
   * per session, so every answer knows the ones before it.
   */
  async ask(id: string, ref: string, question: string): Promise<{ id: string; seat: string } | "busy" | "missing" | "no_seat"> {
    if (!this.validId(id)) return "missing";
    if (this.isRunning(id) || this.regenerating.has(id) || this.listing.has(id) || this.isAsking(id)) return "busy";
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
      const rec = await this.files.readRecord(id);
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
    const dir = this.opts.sessionsDir;
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    const ids = entries.filter((e) => e.isDirectory() && this.validId(e.name)).map((e) => e.name);
    const saved = await this.index.summaries(dir, ids);
    await Promise.all(
      ids.map(async (id) => {
        const summary = saved.get(id);
        if (summary) out.set(id, summary);
        else if (!this.live.has(id)) {
          const c = await readCheckpoint(path.join(dir, id));
          if (c) out.set(id, unfinishedSummary(id, c.prepared, c.result, await this.runsElsewhere(id)));
        }
      }),
    );
    for (const s of this.live.values()) if (isLive(s.status) || !out.has(s.id)) out.set(s.id, s.summary());
    return [...out.values()].sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  }

  /** Finds the query in the questions and reports of all sessions, newest first. */
  async search(query: string, visible?: (s: SessionSummary) => boolean): Promise<SearchResult> {
    return this.texts.search(this.opts.sessionsDir, (await this.list()).filter((s) => !s.evalRun), query, visible);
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
    const rec = await this.files.readRecord(id);
    if (!rec) {
      const c = await readCheckpoint(path.join(this.opts.sessionsDir, id));
      const elsewhere = !!c && (await this.runsElsewhere(id));
      if (s && !elsewhere) return { ...s.summary(), panel: s.panel, materials: s.materials, events: [...s.events], report: s.report, reportMd: false, dropped: [], analysis: analysisOf(s.events), ...(c ? { resumable: true } : {}) };
      if (!c) return null;
      const events = eventsFromResult(c.result, c.prepared.parent).filter((e) => e.event.type !== "done");
      return {
        ...unfinishedSummary(id, c.prepared, c.result, elsewhere),
        panel: c.prepared.panel,
        materials: c.prepared.materials.map(materialView),
        events,
        analysis: analysisOf(events),
        report: null,
        reportMd: false,
        dropped: c.result.dropped,
        ...(elsewhere ? {} : { resumable: true }),
      };
    }
    const reportMd = await this.files.hasFile(id, "report.md");
    const saved = await readFollowUps(path.join(this.opts.sessionsDir, id));
    const ask = this.asks.get(id);
    const current = ask && !ask.done && ask.followUp ? ask : undefined;
    // The answer may have come after the file was read: a finished ask knows more than the file.
    const answered = ask?.done ? ask.followUp : undefined;
    const followUps = saved.filter((f) => f.id !== current?.followUp?.id).map((f) => (f.id === answered?.id ? answered : f));
    const events = [...savedEvents(rec, followUps), ...(current?.events ?? [])];
    const spent = await this.files.readLimits(id);
    return {
      ...summaryOf(id, rec, reportMd),
      panel: rec.panel,
      materials: rec.materials.map(materialView),
      events,
      analysis: analysisOf(events),
      report: rec.result.report,
      reportMd,
      dropped: rec.result.dropped,
      research: await this.files.researchEntries(id, rec),
      ...(await this.files.readLinks(id).then((l) => (l ? { links: l } : {}))),
      ...(spent ? { limitsSpent: spent, turnCosts: turnCosts(ownTurns(rec.result, rec.parent), spent) } : {}),
      ...(rec.demo ? { demo: true } : {}),
      askable: askableSeats(rec.result),
      ...(current ? { asking: true } : {}),
      ...(() => {
        const used = tokensUsed(ownTurns(rec.result, rec.parent));
        return used.length ? { tokensUsed: used } : {};
      })(),
      ...(rec.result.report && rec.result.numbers ? { numbers: await checkNumbers(path.join(this.opts.sessionsDir, id), rec.materials, rec.result, rec.question) } : {}),
      ...(rec.result.numberFixes?.length ? { numberFixes: rec.result.numberFixes } : {}),
      ...(this.listing.has(id) ? { listingNumbers: true } : {}),
      ...(this.listingErrors.has(id) ? { numbersError: this.listingErrors.get(id) } : {}),
      ...(this.regenerating.has(id) ? { regenerating: true } : {}),
      ...(this.regenerateErrors.has(id) ? { regenerateError: this.regenerateErrors.get(id) } : {}),
    };
  }

  checkLinks(id: string, opts: { fetch?: typeof fetch } = {}): Promise<LinksReport | null> {
    return this.files.checkLinks(id, opts);
  }

  /** Continues an interrupted run from its checkpoint in a new live session. */
  async resume(id: string, override?: { createAgent: AgentFactory; ledger: string | null }): Promise<"started" | "busy" | "missing"> {
    if (!this.validId(id)) return "missing";
    if (this.isRunning(id) || this.regenerating.has(id)) return "busy";
    this.resuming.add(id);
    try {
      const dir = path.join(this.opts.sessionsDir, id);
      const unfinished = async () => ((await this.files.readRecord(id)) ? null : readCheckpoint(dir));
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
   * then the new condition, the new line-up or both in the next critique round. The parent does not
   * change. A branch an outside agent starts carries its name, so that the agent can read it.
   */
  async branch(id: string, req: BranchRequest, requestedBy?: string): Promise<{ id: string } | "busy" | "missing" | "no_round" | "too_few"> {
    if (!this.validId(id)) return "missing";
    if (this.isRunning(id) || this.regenerating.has(id)) return "busy";
    const rec = await this.files.readRecord(id);
    if (!rec || !rec.result.rounds.length) return "missing";
    const round = rec.result.rounds.find((r) => r.round === req.afterRound);
    if (!round) return "no_round";
    if (!req.participants && seatsAfter(rec.result, req.afterRound).length < 2) return "too_few";
    const scenario = await loadScenario(rec.scenario ?? rec.panel.scenario, this.opts.configDirs).catch(() => undefined);
    const { prepared, result } = await prepareBranch(path.join(this.opts.sessionsDir, id), rec, req, scenario, this.opts.configDirs);
    prepared.noSecrets = await this.filesByAgent(id, rec);
    if (requestedBy) prepared.requestedBy = requestedBy;
    this.continueFrom(prepared, result, undefined, undefined, !requestedBy);
    return { id: prepared.id };
  }

  /** A new live session whose chat opens with what `result` already holds; then the run goes on. */
  private continueFrom(p: PreparedSession, result: ConsiliumResult, override?: { createAgent: AgentFactory; ledger: string | null }, claim?: Claim, byHand = true): void {
    const s = new LiveSession(p.id, p.question, p.panel, p.scenario?.id, p.materials.map(materialView), result.startedAt, p.space, p.requestedBy, p.evalRun, p.parent, p.series, !!p.demo);
    for (const e of eventsFromResult(result, p.parent)) if (e.event.type !== "done") s.push(e.event);
    s.noSecrets = p.noSecrets;
    this.live.set(p.id, s);
    // A demo session never goes on with real agents.
    this.run(s, p, override ?? (p.demo ? { createAgent: demoFactory(1500), ledger: null } : undefined), result, claim, byHand);
  }

  /**
   * Has the moderator write a saved session's report again with today's prompt, in the
   * background; the session's detail says `regenerating` until it is done. The old report.md
   * is kept as report.previous-<time>.md, and a failure leaves the old report in place.
   */
  async regenerateReport(id: string, override?: { createAgent: AgentFactory }): Promise<"started" | "busy" | "missing"> {
    if (!this.validId(id)) return "missing";
    if (this.isRunning(id) || this.regenerating.has(id) || this.listing.has(id) || this.isAsking(id)) return "busy";
    const rec = await this.files.readRecord(id);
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
        const fresh = (await this.files.readRecord(id)) ?? rec;
        const stamp = new Date().toISOString();
        await copyFile(path.join(dir, "report.md"), path.join(dir, `report.previous-${stamp.replace(/[:.]/g, "-")}.md`)).catch(() => {});
        const kept = { ...fresh.result };
        delete kept.numbers;
        delete kept.numberFixes;
        delete kept.original;
        fresh.result = {
          ...kept,
          report: out.report,
          ...(out.numbers ? { numbers: out.numbers } : {}),
          reportError: undefined,
          moderator: out.moderator,
          turns: [...fresh.result.turns, out.turn],
          reportRegenerated: [...(fresh.result.reportRegenerated ?? []), stamp],
        };
        const sessions = { ...fresh.result.sessions };
        delete sessions[MODERATOR];
        if (out.sessionId) sessions[MODERATOR] = out.sessionId;
        fresh.result.sessions = sessions;
        await this.saveWithReport(dir, fresh, scenario);
      });
    })()
      .catch((e: unknown) => this.regenerateErrors.set(id, e instanceof Error ? e.message : String(e)))
      .finally(() => this.regenerating.delete(id));
    return "started";
  }

  /** Writes the transcript and a report.md made from it. */
  private async saveWithReport(dir: string, rec: SessionRecord, scenario?: Scenario): Promise<void> {
    const packs = rec.packs ?? (rec.pack ? [rec.pack] : []);
    await saveSession(dir, rec, renderReport({ question: rec.question, panel: rec.panel, materials: rec.materials, result: rec.result, scenario, packs, parent: rec.parent }));
  }

  /**
   * Asks the moderator, in one turn, to list the key numbers of a report that came without a
   * list; the detail says `listingNumbers` until it is done. The report does not change.
   */
  async listNumbers(id: string): Promise<"started" | "busy" | "missing"> {
    if (!this.validId(id)) return "missing";
    if (this.isRunning(id) || this.regenerating.has(id) || this.listing.has(id) || this.isAsking(id)) return "busy";
    this.listing.add(id);
    const rec = await this.files.readRecord(id);
    if (!rec?.result.report || !rec.result.rounds.length) {
      this.listing.delete(id);
      return "missing";
    }
    this.listingErrors.delete(id);
    const dir = path.join(this.opts.sessionsDir, id);
    const { report } = rec.result;
    void (async () => {
      const scenario = await loadScenario(rec.scenario ?? rec.panel.scenario, this.opts.configDirs).catch(() => undefined);
      const out = await askSeat({
        seat: MODERATOR,
        ask: "",
        prompt: numbersPrompt(report),
        question: rec.question,
        panel: rec.panel,
        scenario,
        materials: rec.materials,
        result: rec.result,
        earlier: await readFollowUps(dir),
        createAgent: rec.demo ? demoFactory(1500) : this.opts.createAgent,
        workdir: dir,
      });
      const ledger = rec.demo ? null : this.opts.ledger === undefined ? LEDGER : this.opts.ledger;
      if (ledger) await appendTurn(ledger, { at: new Date().toISOString(), session: id, provider: rec.result.moderator.provider, seat: MODERATOR, seconds: Math.round((out.durationMs ?? 0) / 1000), ok: !!out.answer }).catch(() => {});
      if (!out.answer) throw new Error(out.error ?? "the moderator wrote nothing");
      const numbers = parseNumbers(out.answer);
      if (!numbers) throw new Error("the moderator's list could not be read");
      await this.files.changeRecord(id, (r) => {
        if (r.result.report === report) r.result.numbers = numbers;
      });
    })()
      .catch((e: unknown) => this.listingErrors.set(id, e instanceof Error ? e.message : String(e)))
      .finally(() => this.listing.delete(id));
    return "started";
  }

  /**
   * Puts a formula's result in place of a number of the report, where the person chose, or with
   * null brings back the report as the moderator wrote it. That one stays in the transcript.
   */
  async changeNumbers(id: string, fix: { number: number; text: string; to: string; places: number[] } | null): Promise<"changed" | "busy" | "missing" | "stale"> {
    if (!this.validId(id)) return "missing";
    if (this.isRunning(id) || this.regenerating.has(id) || this.listing.has(id)) return "busy";
    const dir = path.join(this.opts.sessionsDir, id);
    return oneAtATime(path.join(dir, "transcript.json"), async () => {
      const rec = await this.files.readRecord(id);
      if (!rec?.result.report) return "missing";
      const result = fix ? fixNumber(rec.result, fix.number, fix.places, fix, new Date().toISOString()) : withoutFixes(rec.result);
      if (!result) return "stale";
      const scenario = await loadScenario(rec.scenario ?? rec.panel.scenario, this.opts.configDirs).catch(() => undefined);
      await this.saveWithReport(dir, { ...rec, result }, scenario);
      return "changed";
    });
  }

  dossier(id: string, name: string): Promise<ResearchDossier | null> {
    return this.files.dossier(id, name);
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

  reportMarkdown(id: string): Promise<string | null> {
    return this.files.reportMarkdown(id);
  }

  /**
   * Renames, pins or moves a saved session: the change goes into its transcript.json.
   * A live one has no transcript yet, so it is refused; null if there is no such session.
   */
  async update(id: string, patch: SessionPatch): Promise<SessionSummary | null> {
    if (!this.validId(id)) return null;
    if (this.isRunning(id)) throw new SessionBusyError("the session is still running");
    const rec = await this.files.changeRecord(id, (r) => {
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
    return rec && summaryOf(id, rec, await this.files.hasFile(id, "report.md"));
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
      const rec = await this.files.readRecord(id);
      if (rec?.result.report) return { id, result: rec.result, limits: (await this.files.readLimits(id)) ?? [], resumed: false };
      resumed = !rec && (await this.resume(id)) === "started";
    }
    if (!id || !resumed) id = await this.start(req);
    this.addNote(id, opts.moderatorNote, "moderator");
    const finished = this.live.get(id)!.finished;
    await opts.onStarted(id);
    const result = await finished;
    const failure = result ? undefined : this.live.get(id)?.events.findLast((e) => e.event.type === "failed")?.event;
    return { id, result, limits: (await this.files.readLimits(id)) ?? [], resumed, ...(failure?.type === "failed" ? { error: failure.error } : {}) };
  }

  /** What recent finished sessions used per turn, for forecasts. Quick ones only, when there are any. */
  async turnHistory(limit = 20): Promise<TurnHistory> {
    const list = (await this.list()).filter((s) => s.status === "done" && !s.deepResearch).slice(0, limit);
    const all = (await Promise.all(list.map(async (s) => ({ rec: await this.files.readRecord(s.id), limits: await this.files.readLimits(s.id) })))).filter((x) => x.rec);
    return historyOf(all);
  }

  /** Newest transcripts first, for usage hints. */
  async recentResults(limit: number): Promise<ConsiliumResult[]> {
    const list = (await this.list()).filter((s) => s.status !== "running").slice(0, limit);
    const recs = await Promise.all(list.map((s) => this.files.readRecord(s.id)));
    return recs.filter((r): r is SessionRecord => !!r).map((r) => ownTurns(r.result, r.parent));
  }

}
