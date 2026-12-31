import { ApiAgent } from "../agents/api-agent.js";
import type { AgentEvent, AgentTurnResult, TurnTokens } from "../agents/acp-agent.js";
import type { ConsiliumAgent } from "../agents/agent.js";
import type { AgentFactory } from "../agents/factory.js";
import { modelRefused } from "../agents/model-error.js";
import { PROVIDERS, type ProviderId } from "../agents/providers.js";
import { loadSkills } from "../config/load.js";
import type { Panel, Role, Scenario } from "../config/schema.js";
import type { Material } from "../materials/materials.js";
import { attachmentsFor } from "../materials/attachments.js";
import {
  critiquePrompt,
  formatFixPrompt,
  moderatorCheckPrompt,
  titlePrompt,
  openingPrompt,
  participantInstructions,
  resumePreamble,
  researchPrompt,
  synthesisPrompt,
  type PreviousRun,
  type BranchView,
  type DiscussionView,
  type DossierView,
  type LineupView,
  type PeerPosition,
  type TurnDepth,
} from "../prompts/builder.js";
import { skillsFor } from "../prompts/skills.js";
import { parseDossier, parseModeratorCheck, parsePosition, parseTitle, stripJsonBlock, type Position } from "../prompts/position.js";
import { normalizeReport } from "../report/format.js";
import { type NumberFix, type ReportNumber, splitNumbers } from "../report/numbers.js";
import { consensusOf } from "../session/analysis.js";

export interface Seat {
  id: string;
  label: string;
  provider: ProviderId;
  model?: string;
  /** The model that actually answered; also known when the panel leaves the choice to the agent. */
  usedModel?: string;
  role: Role;
  stance?: string;
  /** "api": the provider is connected by API key, whatever the panel's transport. */
  transport: "acp" | "headless" | "api";
  /** Runs a Deep Research turn before round 1. */
  deepResearch?: boolean;
  /** Its colour in the app, when the panel sets one. */
  color?: number;
}

/** A Deep Research dossier a participant wrote before round 1. */
export interface DossierRecord {
  seat: string;
  /** The dossier without its JSON block. */
  text: string;
  summary: string;
  sources: string[];
  durationMs: number;
  /** The dossier's own file in the session folder, e.g. research/a.md (set when the session is saved). */
  file?: string;
}

export interface TurnRecord {
  round: number;
  seat: string; // seat id, or "moderator"
  kind: "research" | "position" | "critique" | "format_fix" | "moderator_check" | "synthesis" | "title";
  prompt: string;
  text: string;
  position?: Position | null;
  ok: boolean;
  error?: AgentTurnResult["error"];
  attempts: number;
  durationMs: number;
  events: AgentEvent[];
  /** Materials that went with this prompt as images or documents. */
  attached?: string[];
  /** Tokens the agent reported for this turn (ACP agents only). */
  tokens?: TurnTokens;
  /** Who ran the turn, when the seat moved to another provider later. */
  provider?: ProviderId;
}

export interface ModelChoice {
  provider: ProviderId;
  /** Absent: the model the agent starts with. */
  model?: string;
}

/** A seat (or "moderator") whose model cannot go on. */
export interface ModelNeed {
  seat: string;
  /** The model that failed. */
  from: ModelChoice;
  reason: string;
  /** When the consilium goes on without an answer. */
  until: string;
}

/** Another model took a seat over during the run. */
export interface ModelReplacement {
  seat: string;
  from: ModelChoice;
  to: ModelChoice;
  reason: string;
  /** How many turns of the result came before it. */
  turn: number;
}

export type ProgressEvent =
  | { type: "starting"; seats: Seat[]; moderator: { provider: ProviderId; model?: string; usedModel?: string } }
  | { type: "agent_started"; seat: string; ok: boolean; error?: string }
  /** Deep Research phase before round 1: these seats research the question at length. */
  | { type: "research_start"; seats: string[] }
  /** The seat researches in a separate session with a team of researcher subagents. */
  | { type: "research_team"; seat: string }
  /** The agent told which model answers; `seat` is a participant id or "moderator". */
  | { type: "model"; seat: string; model: string }
  | { type: "round_start"; round: number }
  /** The run continues an interrupted consilium from its checkpoint: rounds up to `afterRound` are done. */
  | { type: "resumed"; afterRound: number; continued?: string[] }
  /** round -1 is the Deep Research phase. */
  | { type: "thinking"; seat: string; round: number }
  | { type: "tool"; seat: string; title: string; kind: string }
  | {
      type: "answered";
      seat: string;
      round: number;
      thesis: string;
      confidence?: number;
      durationMs: number;
      /** The answer without its JSON block, and the parsed position, for live views. */
      text: string;
      position: Position | null;
    }
  /** A Deep Research turn ended: the dossier, or why there is none (the seat stays in the consilium). */
  | { type: "researched"; seat: string; ok: boolean; durationMs: number; text: string; summary: string; sources: string[]; error?: string }
  | { type: "retry"; seat: string; attempt: number; reason: string; delayMs: number }
  | { type: "dropped"; seat: string; reason: string }
  /** The run waits for the person to choose another model for this seat. */
  | ({ type: "model_needed" } & ModelNeed)
  | { type: "model_replaced"; seat: string; from: ModelChoice; to: ModelChoice }
  /** Nobody chose a model, or the person went on without one. */
  | { type: "model_skipped"; seat: string }
  | { type: "moderator_check"; round: number; continue: boolean; reason: string }
  /** A short chat title the moderator wrote from the question. */
  | { type: "title"; text: string }
  | { type: "synthesis_start"; moderator: string }
  /** A note from the person; `to: "moderator"` reached only the moderator, for the report. */
  | { type: "user_note"; round: number; text: string; to?: "moderator" }
  /** The person stopped the session: with `summarize`, the moderator still writes the report from the finished answers. */
  | { type: "stopped"; round: number; summarize: boolean }
  | { type: "report"; text: string }
  | { type: "done" };

export interface RunOptions {
  question: string;
  panel: Panel;
  roles: Map<string, Role>;
  /** Defaults to the plain "standard" scenario. */
  scenario?: Scenario;
  materials: Material[];
  workdir: string;
  createAgent: AgentFactory;
  onProgress?: (e: ProgressEvent) => void;
  /** Called after each critique round when interactive; return a note to inject, or undefined. */
  askUser?: (round: number) => Promise<string | undefined>;
  /**
   * Called once, just before the moderator writes the report: notes for the moderator only, and
   * notes for everyone that came too late for another critique round. They go into the report prompt.
   */
  moderatorNotes?: () => string[];
  /**
   * Asks the person for another model when a seat would otherwise drop out; null goes on without it.
   * Leave it out where nobody is there to answer.
   */
  chooseModel?: (need: ModelNeed) => Promise<ModelChoice | null>;
  /** How long to wait for that answer (ms). */
  chooseModelWaitMs?: number;
  /** Backoff delays for rate limits (ms). Tests pass zeros. */
  retryDelaysMs?: number[];
  /**
   * Stop requests from the person. `summarize()` ends the discussion now (answers in flight are
   * dropped) and goes to the report; `cancel()` also skips or interrupts the report.
   */
  stop?: StopControl;
  /**
   * Called whenever the run reaches a point it could continue from: after the agents start,
   * after Deep Research and after every round. The argument is the result so far (no report).
   */
  onCheckpoint?: (partial: ConsiliumResult) => void;
  /**
   * Continue an interrupted consilium from a checkpoint: finished rounds, dossiers, notes and the
   * title are kept; every agent starts a new session and gets its own latest position back.
   */
  resume?: ConsiliumResult;
  /** This run is a "what if" branch: `resume` holds the parent's rounds, and the condition opens the next one. */
  parent?: BranchOrigin;
  /** The report of the same question a run earlier: the new one opens with what changed. */
  previousRun?: PreviousRun;
}

/** Where a "what if" branch left its parent session. */
export interface BranchOrigin {
  /** The parent session. */
  id: string;
  /** Rounds up to this one came from the parent; 0 is the opening round. */
  afterRound: number;
  /** The new condition; empty when only the line-up changed. */
  note: string;
  /** How many of the result's turns came from the parent, which already paid for them. */
  turns: number;
  /** Set when the branch does not go on with exactly the parent's participants. */
  lineup?: BranchLineup;
  /** How many letters this chat and the ones it branched from have given out. */
  labels?: number;
  /** How the parent ended, kept here so the branch does not depend on the parent's folder. */
  main: BranchView["main"];
}

export interface BranchLineup {
  /** Seats that answer the question from scratch before the next critique round. */
  joined: string[];
  /** Participants of the parent whose answers the branch leaves out. */
  left: { label: string; roleTitle: string; provider: ProviderId; model?: string }[];
  /** The parent's moderator, when the branch has another model for it. */
  moderatorWas?: ModelChoice;
}

/** How the person stops a running consilium. */
export class StopControl {
  private mode: "none" | "summarize" | "cancel" = "none";
  private readonly waiters = new Set<() => void>();

  get requested(): "none" | "summarize" | "cancel" {
    return this.mode;
  }

  summarize(): void {
    if (this.mode === "none") this.set("summarize");
  }

  cancel(): void {
    this.set("cancel");
  }

  /** Resolves when the stop reaches `level`. */
  until(level: "summarize" | "cancel"): { promise: Promise<void>; dispose: () => void } {
    let done!: () => void;
    const promise = new Promise<void>((resolve) => (done = resolve));
    const check = () => {
      if (this.mode === "cancel" || (level === "summarize" && this.mode === "summarize")) done();
    };
    check();
    this.waiters.add(check);
    return { promise, dispose: () => this.waiters.delete(check) };
  }

  private set(mode: "summarize" | "cancel"): void {
    this.mode = mode;
    for (const w of [...this.waiters]) w();
  }
}

export interface ConsiliumResult {
  seats: Seat[];
  moderator: { provider: ProviderId; model?: string; usedModel?: string; usedFallback: boolean; /** Why the panel's moderator could not start. */ startError?: string };
  rounds: { round: number; positions: Record<string, PeerPosition> }[];
  /** Deep Research dossiers, when any participant had the mode on. */
  dossiers?: DossierRecord[];
  turns: TurnRecord[];
  dropped: { seat: string; reason: string }[];
  /** Models changed during the run, oldest first. */
  replacements?: ModelReplacement[];
  stoppedEarly: { afterRound: number; reason: string } | null;
  /** Set when the person stopped the session. */
  stoppedByUser?: { round: number; summarized: boolean };
  userNotes: string[];
  /** Notes only the moderator saw, for the report; absent when there were none. */
  moderatorNotes?: string[];
  /** Short chat title from the moderator; absent when it could not write one. */
  title?: string;
  /** ACP session id per participant and of the moderator ("moderator"), to resume a run or ask a question after the report. */
  sessions?: Record<string, string>;
  /** Seats whose Deep Research ran in a separate session (their discussion session has not seen the dossier). */
  researchApart?: string[];
  report: string | null;
  reportError?: string;
  /** When the moderator wrote the report again after the session (dev builds only). */
  reportRegenerated?: string[];
  /** The report's key numbers as the moderator listed them; absent when there is no usable list. */
  numbers?: ReportNumber[];
  /** Numbers the person replaced in the report, oldest first. */
  numberFixes?: NumberFix[];
  /** The report before the first of those replacements. */
  original?: { report: string; numbers: ReportNumber[] };
  startedAt: string;
  finishedAt: string;
}

/** The result with only the turns this session ran itself: a branch starts with its parent's. */
export function ownTurns(r: ConsiliumResult, parent?: BranchOrigin): ConsiliumResult {
  return parent ? { ...r, turns: r.turns.slice(parent.turns) } : r;
}

/** The provider that ran a turn. */
export function turnProvider(r: Pick<ConsiliumResult, "seats" | "moderator">, t: Pick<TurnRecord, "seat" | "provider">): ProviderId | undefined {
  return t.provider ?? r.seats.find((s) => s.id === t.seat)?.provider ?? (t.seat.startsWith("moderator") ? r.moderator.provider : undefined);
}

/** The model another run of the same moderator starts with: the person's choice, else the panel's. */
export function moderatorModel(panel: Panel, r?: ConsiliumResult): ModelChoice {
  const to = r?.replacements?.findLast((x) => x.seat === "moderator")?.to;
  return to ?? { provider: panel.moderator.provider, model: panel.moderator.model };
}

/** The note each critique round opened with. The result lists notes without rounds, so the prompts tell. */
export function notesByRound(r: ConsiliumResult): Map<number, string> {
  const out = new Map<number, string>();
  const notes = [...(r.userNotes ?? [])];
  const critiques = r.turns.filter((t) => t.kind === "critique");
  for (const round of [...new Set(critiques.map((t) => t.round))].sort((a, b) => a - b)) {
    if (!notes.length) break;
    if (critiques.some((t) => t.round === round && t.prompt.includes(`:\n${notes[0]}\n`))) out.set(round, notes.shift()!);
  }
  return out;
}

/** A person who has stepped away gets this long before the consilium goes on without the seat. */
export const CHOOSE_MODEL_WAIT_MS = 10 * 60_000;

const LABELS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";

/** The letter of the n-th participant. */
export const seatLabel = (i: number): string => LABELS[i] ?? `P${i + 1}`;

/** Who left and who joined in a branch, as the prompts name them. */
function lineupView(seats: Seat[], lineup: BranchLineup | undefined, title: (s: Seat) => string): LineupView | undefined {
  if (!lineup?.joined.length && !lineup?.left.length) return undefined;
  return {
    left: lineup.left.map((s) => `Participant ${s.label} (${s.roleTitle})`),
    joined: seats.filter((s) => lineup.joined.includes(s.id)).map((s) => `Participant ${s.label} (${title(s)})`),
  };
}

/** What other participants see as a seat's title: the stance only when the scenario reveals it, the model only when critique is not anonymous. */
export function peerTitle(s: Seat, panel: Panel, scenario?: Scenario): string {
  const base = scenario?.reveal_stances && s.stance ? `${s.role.title}, side: ${scenario.stances[s.stance]?.title ?? s.stance}` : s.role.title;
  return panel.anonymous_critique ? base : `${base}, model: ${PROVIDERS[s.provider].label.split(" ")[0]}${s.model ? ` ${s.model}` : ""}`;
}

/** A participant's standing instructions, the same in the run and in a question after the report. */
export function seatInstructions(seat: Seat, scenario?: Scenario): string {
  return participantInstructions({ seat: { label: seat.label, roleTitle: seat.role.title }, role: seat.role, scenario, stance: seat.stance });
}

export interface DiscussionArgs {
  question: string;
  language: string;
  scenario?: Scenario;
  seats: Seat[];
  rounds: ConsiliumResult["rounds"];
  dropped: ConsiliumResult["dropped"];
  userNotes: string[];
  moderatorNotes?: string[];
  dossiers: DossierRecord[];
  parent?: BranchOrigin;
  previousRun?: PreviousRun;
}

/** The moderator's report prompt from the finished discussion; a live run and a regenerated report share it. */
export function reportPrompt(args: DiscussionArgs): string {
  return synthesisPrompt(discussionView(args));
}

/** The finished discussion as the moderator sees it. */
export function discussionView(args: DiscussionArgs): DiscussionView {
  const seatOf = (id: string) => args.seats.find((x) => x.id === id);
  // The moderator always sees the stance.
  const title = (s: Seat) => (s.stance ? `${s.role.title}, stance: ${args.scenario?.stances[s.stance]?.title ?? s.stance}` : s.role.title);
  return {
    question: args.question,
    rounds: args.rounds.map((r) => ({
      round: r.round,
      seats: Object.entries(r.positions).map(([id, p]) => {
        const seat = seatOf(id);
        return seat ? { ...p, roleTitle: title(seat) } : p;
      }),
    })),
    dropped: args.dropped.map((d) => seatOf(d.seat)).filter((s): s is Seat => !!s).map((s) => `Participant ${s.label} (${s.role.title})`),
    language: args.language,
    userNotes: args.userNotes,
    moderatorNotes: args.moderatorNotes ?? [],
    scenario: args.scenario,
    ...(args.parent ? { branch: { afterRound: args.parent.afterRound, note: args.parent.note, main: args.parent.main, lineup: lineupView(args.seats, args.parent.lineup, title) } } : {}),
    ...(args.previousRun && !args.parent ? { previousRun: args.previousRun } : {}),
    dossiers: args.dossiers
      .map((d): DossierView | null => {
        const s = seatOf(d.seat);
        return s ? { label: s.label, roleTitle: title(s), text: d.text } : null;
      })
      .filter((d): d is DossierView => !!d),
  };
}

export interface RegeneratedReport {
  report: string | null;
  numbers?: ReportNumber[];
  error?: string;
  /** The synthesis turn, for the transcript. */
  turn: TurnRecord;
  moderator: ConsiliumResult["moderator"];
  /** The moderator's new ACP session: the one to ask about this report. */
  sessionId?: string;
}

/**
 * Asks the moderator to write the report of a finished consilium again, from its saved
 * discussion and dossiers, with today's prompt. Nothing else of the session runs again.
 */
export async function regenerateReport(opts: {
  question: string;
  panel: Panel;
  scenario?: Scenario;
  result: ConsiliumResult;
  parent?: BranchOrigin;
  previousRun?: PreviousRun;
  createAgent: AgentFactory;
  workdir: string;
}): Promise<RegeneratedReport> {
  const { panel, result } = opts;
  const prompt = reportPrompt({
    question: opts.question,
    language: panel.language,
    scenario: opts.scenario,
    seats: result.seats,
    rounds: result.rounds,
    dropped: result.dropped,
    userNotes: result.userNotes ?? [],
    moderatorNotes: result.moderatorNotes ?? [],
    dossiers: result.dossiers ?? [],
    parent: opts.parent,
    previousRun: opts.previousRun,
  });
  // Older transcripts may predate a timeout field: fall back to ten minutes.
  const timeoutMs = Math.max(panel.turn_timeout || 600, result.dossiers?.length ? panel.research_timeout || 0 : 0) * 1000;
  const candidates: { provider: ProviderId; model?: string; fallback: boolean }[] = [
    { ...moderatorModel(panel, result), fallback: false },
    ...(panel.moderator.fallback ? [{ provider: panel.moderator.fallback, fallback: true }] : []),
  ];
  let turn: TurnRecord = { round: result.rounds.length, seat: "moderator", kind: "synthesis", prompt, text: "", ok: false, attempts: 0, durationMs: 0, events: [] };
  let error = "no moderator could start";
  for (const c of candidates) {
    const agent = await opts.createAgent({ name: "moderator", provider: c.provider, model: c.model, transport: panel.transport, workdir: opts.workdir });
    try {
      await agent.start(Math.min(timeoutMs, 120_000));
    } catch (e) {
      error = `${c.provider} failed to start: ${errMsg(e)}`;
      await agent.close().catch(() => {});
      continue;
    }
    try {
      // One more try after a timeout or an unknown failure, as in a live run.
      for (let attempt = 1; attempt <= 2; attempt++) {
        const r = await agent.send(prompt, { timeoutMs });
        turn = { ...turn, text: r.text, ok: r.ok, error: r.error, attempts: attempt, durationMs: r.durationMs, events: r.events, ...(r.tokens ? { tokens: r.tokens } : {}) };
        if (r.ok || (r.error?.kind !== "timeout" && r.error?.kind !== "unknown")) break;
      }
      const moderator = { provider: c.provider, model: c.model, ...(agent.model ? { usedModel: agent.model } : {}), usedFallback: c.fallback };
      const answer = splitNumbers(turn.text);
      if (turn.ok && answer.report.trim()) return { report: normalizeReport(answer.report), ...(answer.numbers ? { numbers: answer.numbers } : {}), turn, moderator, ...(agent.sessionId ? { sessionId: agent.sessionId } : {}) };
      error = `${turn.error?.kind ?? "empty"}: ${turn.error?.message ?? "the moderator wrote nothing"}`;
    } finally {
      await agent.close().catch(() => {});
    }
  }
  return { report: null, error, turn, moderator: result.moderator };
}

export async function runConsilium(opts: RunOptions): Promise<ConsiliumResult> {
  const { panel } = opts;
  const resume = opts.resume;
  const startedAt = resume?.startedAt ?? new Date().toISOString();
  const emit = (e: ProgressEvent) => opts.onProgress?.(e);
  const delays = opts.retryDelaysMs ?? [10_000, 30_000, 90_000];
  const timeoutMs = panel.turn_timeout * 1000;
  const scenario = opts.scenario;
  const earlyStop = scenario?.early_stop ?? panel.rounds.early_stop;
  const titleForPeers = (s: Seat) => peerTitle(s, panel, scenario);
  const stop = opts.stop;
  const stopMode = () => stop?.requested ?? "none";
  let stoppedAtRound = 0;
  /** Title shown to the moderator: always with the stance. */
  const moderatorTitle = (s: Seat) => (s.stance ? `${s.role.title}, stance: ${scenario?.stances[s.stance]?.title ?? s.stance}` : s.role.title);

  const seats: Seat[] = resume
    ? resume.seats.map((s) => ({ ...s }))
    : panel.participants.map((p, i) => ({
    id: p.id,
    label: seatLabel(i),
    provider: p.provider,
    model: p.model,
    role: opts.roles.get(p.role)!,
    stance: p.stance,
    transport: p.transport ?? panel.transport,
    ...(p.deep_research ? { deepResearch: true } : {}),
    ...(p.color !== undefined ? { color: p.color } : {}),
  }));
  // A resumed session already has its "starting" event in the log.
  if (!resume) emit({ type: "starting", seats, moderator: panel.moderator });

  const turns: TurnRecord[] = [...(resume?.turns ?? [])];
  const dropped: { seat: string; reason: string }[] = [...(resume?.dropped ?? [])];
  const agents = new Map<string, ConsiliumAgent>();
  const userNotes: string[] = [...(resume?.userNotes ?? [])];
  const moderatorNotes: string[] = [...(resume?.moderatorNotes ?? [])];
  let moderatorAgent: ConsiliumAgent | null = null;
  let usedFallback = false;
  let moderatorStartError: string | undefined;
  let moderatorUsedModel: string | undefined;
  let moderatorChoice = moderatorModel(panel, resume);
  const replacements: ModelReplacement[] = [...(resume?.replacements ?? [])];
  /** Seats that got another agent in this run: an earlier session id is not theirs. */
  const moved = new Set<string>();
  /** Seats the person left without another model: they are not asked about again. */
  const declined = new Set<string>();

  const noteModel = (id: string, agent: ConsiliumAgent) => {
    const seat = seats.find((s) => s.id === id);
    if (!agent.model || agent.model === (seat ? seat.usedModel : moderatorUsedModel)) return;
    if (seat) seat.usedModel = agent.model;
    else moderatorUsedModel = agent.model;
    emit({ type: "model", seat: id, model: agent.model });
  };

  const drop = (seat: string, reason: string) => {
    if (dropped.some((d) => d.seat === seat)) return;
    dropped.push({ seat, reason });
    emit({ type: "dropped", seat, reason });
    const a = agents.get(seat);
    agents.delete(seat);
    void a?.close().catch(() => {});
  };

  /** PDFs and images go with each participant session's first turn; later turns, and a resumed session, have them in context. */
  const attachments = attachmentsFor(opts.materials, opts.workdir);
  const attachedTo = new WeakSet<ConsiliumAgent>();

  /** One turn with the retry policy. Returns null when the agent should be dropped. */
  const turn = async (
    agent: ConsiliumAgent,
    seat: string,
    round: number,
    kind: TurnRecord["kind"],
    prompt: string,
    turnTimeoutMs = timeoutMs,
  ): Promise<TurnRecord> => {
    let attempt = 0;
    const stoppedTurn = (durationMs: number): AgentTurnResult => ({ ok: false, text: "", events: [], durationMs, error: { kind: "cancelled", message: "stopped by the person" } });
    // Participants stop at "summarize"; the moderator's report only at "cancel".
    const untilStop = () => stop?.until(kind === "synthesis" ? "cancel" : "summarize");
    for (;;) {
      attempt++;
      const attach = attachments.length > 0 && kind !== "synthesis" && kind !== "moderator_check" && kind !== "title" && !attachedTo.has(agent) && !agent.resumed;
      const sent = agent.send(prompt, {
        timeoutMs: turnTimeoutMs,
        ...(attach ? { attachments } : {}),
        onEvent: (e) => {
          if (e.type === "tool_call" && e.title && e.status !== "completed") emit({ type: "tool", seat, title: e.title, kind: e.kind });
        },
      });
      const waitStop = untilStop();
      const startedAt = Date.now();
      const r = await (waitStop
        ? Promise.race([
            sent,
            waitStop.promise.then((): AgentTurnResult => {
              sent.catch(() => {});
              return stoppedTurn(Date.now() - startedAt);
            }),
          ]).finally(waitStop.dispose)
        : sent);
      noteModel(seat, agent);
      const rec: TurnRecord = {
        round,
        seat,
        kind,
        prompt,
        text: r.text,
        ok: r.ok,
        error: r.error,
        attempts: attempt,
        durationMs: r.durationMs,
        events: r.events,
        ...(r.attached?.length ? { attached: r.attached } : {}),
        ...(r.tokens ? { tokens: r.tokens } : {}),
      };
      if (r.ok && attach) attachedTo.add(agent);
      if (r.ok || r.error?.kind === "cancelled") return rec;
      const kindErr = r.error?.kind ?? "unknown";
      const maxAttempts = modelRefused(r.error) ? 1 : kindErr === "rate_limit" ? delays.length + 1 : kindErr === "timeout" || kindErr === "unknown" ? 2 : 1;
      if (attempt >= maxAttempts) return rec;
      const delayMs = kindErr === "rate_limit" ? (delays[attempt - 1] ?? 0) : 0;
      emit({ type: "retry", seat, attempt, reason: `${kindErr}: ${r.error?.message ?? ""}`, delayMs });
      turns.push(rec);
      if (delayMs > 0 && (await pause(delayMs, untilStop()))) return { round, seat, kind, prompt, ...stoppedTurn(0), attempts: attempt };
    }
  };

  /** Asks a participant, parses the position, repairs the format once if needed. */
  const askPosition = async (seat: Seat, round: number, prompt: () => string, kind: "position" | "critique"): Promise<PeerPosition | null> => {
    if (!agents.has(seat.id) || stopMode() !== "none") return null;
    let rec: TurnRecord;
    for (;;) {
      emit({ type: "thinking", seat: seat.id, round });
      rec = await turn(agents.get(seat.id)!, seat.id, round, kind, prompt());
      if (rec.ok) break;
      turns.push(rec);
      if (rec.error?.kind === "cancelled") return null;
      const reason = `${rec.error?.kind}: ${rec.error?.message}`;
      const got = await replaceSeat(seat, reason);
      if (got === "stopped") return null;
      if (got === "none") {
        drop(seat.id, reason);
        return null;
      }
    }
    let position = parsePosition(rec.text);
    let text = rec.text;
    rec.position = position;
    turns.push(rec);
    if (!position && stopMode() === "none") {
      const fix = await turn(agents.get(seat.id)!, seat.id, round, "format_fix", formatFixPrompt());
      fix.position = fix.ok ? parsePosition(fix.text) : null;
      turns.push(fix);
      if (fix.position) {
        position = fix.position;
        text = `${rec.text}\n\n\`\`\`json\n${JSON.stringify(position)}\n\`\`\``;
      }
    }
    emit({
      type: "answered",
      seat: seat.id,
      round,
      thesis: position?.thesis ?? stripJsonBlock(text).slice(0, 200),
      confidence: position?.confidence,
      durationMs: rec.durationMs,
      text: stripJsonBlock(text),
      position,
    });
    return { label: seat.label, roleTitle: titleForPeers(seat), position, text };
  };

  /** Seats whose research ran in a separate session: their discussion session has not seen the dossier. */
  const researchedApart = new Set<string>(resume?.researchApart ?? []);
  /** Seats whose research ran apart, as recorded for a later resume. */
  const apartSeats = new Set<string>(resume?.researchApart ?? []);
  /** Seats of a resumed run that continued their own ACP session. */
  const continued = new Set<string>();

  /**
   * A separate research session with read-only research subagents, for providers that have them
   * over ACP (Claude). The discussion session stays as locked down as everyone else's.
   */
  const researchSession = async (seat: Seat): Promise<ConsiliumAgent | null> => {
    if (!PROVIDERS[seat.provider].researchSubagents || seat.transport !== "acp") return null;
    const agent = await opts.createAgent({ name: `${seat.id}-research`, provider: seat.provider, model: seat.model, transport: "acp", workdir: opts.workdir, subagents: true, instructions: seatInstructions(seat, scenario) }).catch(() => null);
    if (!agent) return null;
    const ok = await agent.start(Math.min(timeoutMs, 120_000)).then(
      () => true,
      () => false,
    );
    if (!ok) {
      await agent.close().catch(() => {});
      return null;
    }
    return agent;
  };

  /** One Deep Research turn. A failure costs the seat its dossier, not its place in the consilium. */
  const research = async (seat: Seat): Promise<DossierRecord | null> => {
    const main = agents.get(seat.id);
    if (!main || stopMode() !== "none") return null;
    emit({ type: "thinking", seat: seat.id, round: -1 });
    const apart = await researchSession(seat);
    if (apart) emit({ type: "research_team", seat: seat.id });
    const agent = apart ?? main;
    const prompt = researchPrompt({ question: opts.question, role: seat.role, seat: { label: seat.label, roleTitle: seat.role.title }, materials: opts.materials, language: panel.language, scenario, stance: seat.stance, readsViaShell: PROVIDERS[seat.provider].sandboxedShell === true, subagents: !!apart });
    // A stop closes the participants' sessions; the research session closes with them.
    const closeApart = stop?.until("summarize");
    void closeApart?.promise.then(() => void apart?.close().catch(() => {}));
    const rec = await turn(agent, seat.id, 0, "research", prompt, panel.research_timeout * 1000).finally(() => {
      closeApart?.dispose();
      void apart?.close().catch(() => {});
    });
    turns.push(rec);
    if (!rec.ok || !rec.text.trim()) {
      const error = rec.ok ? "empty answer" : `${rec.error?.kind}: ${rec.error?.message}`;
      if (modelRefused(rec.error) && (await replaceSeat(seat, error)) === "replaced") return research(seat);
      emit({ type: "researched", seat: seat.id, ok: false, durationMs: rec.durationMs, text: "", summary: "", sources: [], error });
      return null;
    }
    const parsed = parseDossier(rec.text);
    const d: DossierRecord = { seat: seat.id, text: stripJsonBlock(rec.text), summary: parsed?.summary ?? "", sources: parsed?.sources ?? [], durationMs: rec.durationMs };
    if (apart) {
      researchedApart.add(seat.id);
      apartSeats.add(seat.id);
    }
    emit({ type: "researched", seat: seat.id, ok: true, durationMs: d.durationMs, text: d.text, summary: d.summary, sources: d.sources });
    return d;
  };

  const rounds: ConsiliumResult["rounds"] = [...(resume?.rounds ?? [])];
  const dossiers: DossierRecord[] = [...(resume?.dossiers ?? [])];
  /** A dossier as others see it: the anonymous label, and the full text with its JSON block. */
  const dossierView = (d: DossierRecord, title: (s: Seat) => string): DossierView | null => {
    const s = seats.find((x) => x.id === d.seat);
    return s ? { label: s.label, roleTitle: title(s), text: d.text } : null;
  };
  let stoppedEarly: ConsiliumResult["stoppedEarly"] = resume?.stoppedEarly ?? null;
  let report: string | null = null;
  let numbers: ReportNumber[] | undefined;
  let reportError: string | undefined;
  let title: string | undefined = resume?.title;
  const discussionDone = !!resume && (!!resume.stoppedEarly || (resume.rounds.at(-1)?.round ?? -1) >= panel.rounds.critique);
  /** Participants in a resumed run whose new session has not had its preamble yet. */
  const needsPreamble = new Set<string>();
  /** ACP session ids: the participants' from a resumed run, updated with the live ones, and the moderator's. */
  const sessionsField = (): { sessions?: Record<string, string> } => {
    const ids: Record<string, string> = { ...(resume?.sessions ?? {}) };
    for (const [id, a] of agents) if (a.sessionId) ids[id] = a.sessionId;
    // A resumed run or a fallback has another moderator session: never keep the old id.
    delete ids.moderator;
    for (const id of moved) if (!agents.get(id)?.sessionId) delete ids[id];
    if (moderatorAgent?.sessionId) ids.moderator = moderatorAgent.sessionId;
    return Object.keys(ids).length ? { sessions: ids } : {};
  };
  /** Passes the result so far to `onCheckpoint`; the run can continue from it after a crash. */
  const checkpoint = () => {
    if (!opts.onCheckpoint) return;
    opts.onCheckpoint({
      seats: seats.map((s) => ({ ...s })),
      moderator: { ...moderatorChoice, ...(moderatorUsedModel ? { usedModel: moderatorUsedModel } : {}), usedFallback },
      rounds: [...rounds],
      ...(dossiers.length ? { dossiers: [...dossiers] } : {}),
      turns: [...turns],
      dropped: [...dropped],
      ...(replacements.length ? { replacements: [...replacements] } : {}),
      stoppedEarly,
      userNotes: [...userNotes],
      ...(moderatorNotes.length ? { moderatorNotes: [...moderatorNotes] } : {}),
      ...(title ? { title } : {}),
      ...sessionsField(),
      ...(apartSeats.size ? { researchApart: [...apartSeats] } : {}),
      report: null,
      startedAt,
      finishedAt: new Date().toISOString(),
    });
  };

  const startOne = async (name: string, provider: ProviderId, model: string | undefined, transport: "acp" | "headless", instructions?: string, resumeSessionId?: string) => {
    const agent = await opts.createAgent({ name, provider, model, transport, workdir: opts.workdir, ...(instructions ? { instructions } : {}), ...(resumeSessionId ? { resumeSessionId } : {}) });
    try {
      await agent.start(Math.min(timeoutMs, 120_000));
      return agent;
    } catch (err) {
      await agent.close().catch(() => {});
      throw err;
    }
  };

  /** Asks the person for another model. "stopped": the consilium was stopped to `level` meanwhile. */
  const askModel = async (seat: string, from: ModelChoice, reason: string, level: "summarize" | "cancel"): Promise<ModelChoice | "none" | "stopped"> => {
    if (!opts.chooseModel || declined.has(seat)) return "none";
    const waitMs = opts.chooseModelWaitMs ?? CHOOSE_MODEL_WAIT_MS;
    const need: ModelNeed = { seat, from, reason, until: new Date(Date.now() + waitMs).toISOString() };
    const waitStop = stop?.until(level);
    let timer: NodeJS.Timeout | undefined;
    const answer = opts.chooseModel(need).catch(() => null);
    emit({ type: "model_needed", ...need });
    const got = await Promise.race([
      answer.then((c) => c ?? ("none" as const)),
      new Promise<"none">((resolve) => (timer = setTimeout(() => resolve("none"), waitMs))),
      ...(waitStop ? [waitStop.promise.then(() => "stopped" as const)] : []),
    ]);
    clearTimeout(timer);
    waitStop?.dispose();
    if (typeof got !== "string") return got;
    if (got === "none") declined.add(seat);
    emit({ type: "model_skipped", seat });
    return got;
  };

  /** Asks for another model until one starts; `start` puts it in the seat. */
  const replaceModel = async (seat: string, from: ModelChoice, reason: string, level: "summarize" | "cancel", start: (to: ModelChoice) => Promise<ConsiliumAgent>, seatIt: (to: ModelChoice, agent: ConsiliumAgent) => void): Promise<"replaced" | "none" | "stopped"> => {
    let failed = from;
    let why = reason;
    for (;;) {
      const to = await askModel(seat, failed, why, level);
      if (typeof to === "string") return to;
      const waitStop = stop?.until(level);
      const starting = start(to);
      const agent = await Promise.race([starting.catch((e: unknown) => `failed to start: ${errMsg(e)}`), ...(waitStop ? [waitStop.promise.then(() => null)] : [])]);
      waitStop?.dispose();
      if (agent === null) {
        void starting.then((a) => a.close()).catch(() => {});
        emit({ type: "model_skipped", seat });
        return "stopped";
      }
      if (typeof agent === "string") {
        failed = to;
        why = agent;
        continue;
      }
      // Earlier turns keep the provider that ran them.
      for (const t of turns) if (t.seat === seat) t.provider ??= from.provider;
      replacements.push({ seat, from, to, reason, turn: turns.length });
      moved.add(seat);
      seatIt(to, agent);
      emit({ type: "model_replaced", seat, from, to });
      noteModel(seat, agent);
      return "replaced";
    }
  };

  const replaceSeat = (seat: Seat, reason: string) => {
    const transport = seat.transport === "api" ? (panel.participants.find((p) => p.id === seat.id)?.transport ?? panel.transport) : seat.transport;
    return replaceModel(
      seat.id,
      { provider: seat.provider, model: seat.model ?? seat.usedModel },
      reason,
      "summarize",
      (to) => startOne(seat.id, to.provider, to.model, transport, seatInstructions(seat, scenario)),
      (to, agent) => {
        void agents.get(seat.id)?.close().catch(() => {});
        agents.set(seat.id, agent);
        const api = agent instanceof ApiAgent;
        Object.assign(seat, { provider: to.provider, model: api ? agent.model : to.model, usedModel: undefined, transport: api ? "api" : transport });
        // The new session has seen neither the discussion nor the seat's own dossier.
        if (rounds.at(-1)?.positions[seat.id]) needsPreamble.add(seat.id);
        if (dossiers.some((d) => d.seat === seat.id)) researchedApart.add(seat.id);
      },
    );
  };

  /** Gives the moderator another model; without one, a refused moderator leaves its place to the fallback. */
  const replaceModerator = async (reason: string, level: "summarize" | "cancel", refused: boolean) => {
    const got = await replaceModel(
      "moderator",
      { provider: moderatorChoice.provider, model: moderatorChoice.model ?? moderatorUsedModel },
      reason,
      level,
      (to) => startOne("moderator", to.provider, to.model, panel.transport),
      (to, agent) => {
        void moderatorAgent?.close().catch(() => {});
        moderatorAgent = agent;
        moderatorChoice = to;
        moderatorUsedModel = undefined;
        moderatorStartError = undefined;
      },
    );
    if (got === "none" && refused) {
      void moderatorAgent?.close().catch(() => {});
      moderatorAgent = null;
      reportError = reason;
    }
    return got;
  };

  try {
    // Start participants and the moderator in parallel.
    // A resumed run whose discussion is over only needs the moderator for the report.
    const toStart = discussionDone ? [] : seats.filter((s) => !dropped.some((d) => d.seat === s.id));
    const started = await Promise.allSettled([
      ...toStart.map((s) => startOne(s.id, s.provider, s.model, s.transport === "api" ? "acp" : s.transport, seatInstructions(s, scenario), resume?.sessions?.[s.id])),
      startOne("moderator", moderatorChoice.provider, moderatorChoice.model, panel.transport),
    ]);
    const failedStarts: { seat: Seat; error: string }[] = [];
    toStart.forEach((s, i) => {
      const r = started[i]!;
      if (r.status === "fulfilled") {
        agents.set(s.id, r.value);
        if (r.value instanceof ApiAgent) {
          s.transport = "api";
          s.model = r.value.model;
        }
        emit({ type: "agent_started", seat: s.id, ok: true });
        noteModel(s.id, r.value);
        if (r.value.resumed) continued.add(s.id);
      } else {
        emit({ type: "agent_started", seat: s.id, ok: false, error: errMsg(r.reason) });
        failedStarts.push({ seat: s, error: `failed to start: ${errMsg(r.reason)}` });
      }
    });
    const modStart = started[toStart.length]!;
    if (modStart.status === "fulfilled") moderatorAgent = modStart.value;
    else moderatorStartError = errMsg(modStart.reason);
    emit({ type: "agent_started", seat: "moderator", ok: modStart.status === "fulfilled", error: moderatorStartError });

    if (moderatorAgent) noteModel("moderator", moderatorAgent);

    const alive = () => seats.filter((s) => agents.has(s.id));
    let currentRound = 0;
    const stopWatch = stop?.until("summarize");
    void stopWatch?.promise.then(() => {
      stoppedAtRound = currentRound;
      emit({ type: "stopped", round: currentRound, summarize: stopMode() === "summarize" });
      // Participants are no longer needed; closing them ends answers in flight.
      for (const a of agents.values()) void a.close().catch(() => {});
    });
    const stopping = () => stopMode() !== "none";
    // When nobody started, the cause is not one model: no network, no CLI, nobody signed in.
    const askForStarts = agents.size > 0;
    await Promise.all(
      failedStarts.map(async ({ seat, error }) => {
        const got = askForStarts ? await replaceSeat(seat, error) : "none";
        if (got === "none") drop(seat.id, error);
      }),
    );
    if (stopping()) throw new StoppedBeforeStart();
    if (!discussionDone && alive().length < 2) throw new Error(`only ${alive().length} participant(s) could start; a consilium needs at least 2`);

    // Round 0: independent positions. The idle moderator names the chat meanwhile.
    if (stopping()) throw new StoppedBeforeStart();
    /** Awaited before the moderator gets any other prompt. */
    const titleTurn = (async () => {
      if (!moderatorAgent) await replaceModerator(`failed to start: ${moderatorStartError ?? "unknown"}`, "summarize", false);
      while (moderatorAgent && !title) {
        const prompt = titlePrompt({ question: opts.parent?.note || opts.question, language: panel.language });
        const r = await moderatorAgent.send(prompt, { timeoutMs: Math.min(timeoutMs, 90_000) }).catch(
          (e: unknown): AgentTurnResult => ({ ok: false, text: "", events: [], durationMs: 0, error: { kind: "unknown", message: errMsg(e) } }),
        );
        turns.push({ round: 0, seat: "moderator", kind: "title", prompt, text: r.text, ok: r.ok, error: r.error, attempts: 1, durationMs: r.durationMs, events: r.events, ...(r.tokens ? { tokens: r.tokens } : {}) });
        const t = r.ok ? parseTitle(r.text) : null;
        if (t) {
          title = t;
          emit({ type: "title", text: t });
        }
        // The refusal is known this early: a new model is ready by the time the moderator is needed.
        if (stopping() || !modelRefused(r.error) || (await replaceModerator(`${r.error!.kind}: ${r.error!.message}`, "summarize", true)) !== "replaced") break;
      }
    })();
    if (resume) {
      // A new session has not seen a dossier written in the old one; a continued one has.
      for (const d of dossiers) if (!continued.has(d.seat)) researchedApart.add(d.seat);
      // A new branch has nothing to pick up again: its own first turns are still ahead.
      if (resume.turns.length !== opts.parent?.turns) emit({ type: "resumed", afterRound: rounds.at(-1)?.round ?? -1, ...(continued.size ? { continued: [...continued] } : {}) });
    }
    checkpoint();
    // Deep Research phase: chosen seats research at length, in parallel, before anyone takes a position.
    const researchDone = !!resume && (rounds.length > 0 || resume.turns.some((t) => t.kind === "research"));
    const researchers = alive().filter((s) => s.deepResearch);
    if (researchers.length && !researchDone) {
      emit({ type: "research_start", seats: researchers.map((s) => s.id) });
      const found = await Promise.all(researchers.map((s) => research(s)));
      for (const d of found) if (d) dossiers.push(d);
      if (stopping()) throw new StoppedBeforeStart();
      checkpoint();
    }
    const researched = new Set(dossiers.map((d) => d.seat));
    // With Deep Research on, the depth setting is off: every turn discusses the dossiers in full.
    const turnDepth: TurnDepth = researchers.length ? "unlimited" : panel.depth;

    const latest = new Map<string, PeerPosition>(Object.entries(rounds.at(-1)?.positions ?? {}).filter(([id]) => agents.has(id)));
    // A continued session remembers the discussion; only a new one needs the preamble.
    if (resume && rounds.length) for (const s of alive()) if (latest.has(s.id) && !continued.has(s.id)) needsPreamble.add(s.id);
    const openings = async (who: Seat[], round: number) => {
      const skillSet = await loadSkills();
      const answers = await Promise.all(
        who.map(async (s) => [s, await askPosition(s, round, () => openingPrompt({ question: opts.question, role: s.role, seat: { label: s.label, roleTitle: s.role.title }, materials: opts.materials, language: panel.language, scenario, stance: s.stance, readsViaShell: PROVIDERS[s.provider].sandboxedShell === true, depth: turnDepth, researched: researched.has(s.id), ownDossier: researchedApart.has(s.id) ? dossiers.find((d) => d.seat === s.id)?.text : undefined, notes: userNotes, skills: skillsFor(skillSet, { phase: "opening", provider: s.provider, role: s.role, depth: turnDepth, researched: researched.has(s.id) }) }), "position")] as const),
      );
      for (const [s, p] of answers) if (p) latest.set(s.id, p);
    };
    const newcomers = rounds.length ? alive().filter((s) => !latest.has(s.id)) : [];
    if (newcomers.length) {
      // They answer without seeing the others, and their answer joins the round the branch starts after.
      const last = rounds.at(-1)!;
      currentRound = last.round;
      await openings(newcomers, last.round);
      const theirs = newcomers.filter((s) => latest.has(s.id));
      rounds[rounds.length - 1] = { ...last, positions: { ...last.positions, ...Object.fromEntries(theirs.map((s) => [s.id, latest.get(s.id)!])) } };
      if (!stopping()) checkpoint();
    }
    if (!rounds.some((r) => r.round === 0)) {
      emit({ type: "round_start", round: 0 });
      await openings(alive(), 0);
      if (latest.size) rounds.push({ round: 0, positions: Object.fromEntries(latest) });
      checkpoint();
    }

    // Critique rounds.
    const afterRound = rounds.at(-1)?.round ?? 0;
    for (let round = afterRound + 1; !stoppedEarly && round <= panel.rounds.critique; round++) {
      if (alive().length < 2 || stopping()) break;
      const condition = opts.parent && round === opts.parent.afterRound + 1 ? opts.parent.note : undefined;
      const added = opts.askUser ? await opts.askUser(round) : undefined;
      if (stopping()) break;
      const note = [condition, added].filter(Boolean).join("\n\n") || undefined;
      const lineup = round === (opts.parent?.afterRound ?? NaN) + 1 ? lineupView(seats, opts.parent?.lineup, titleForPeers) : undefined;
      const earlierNotes = [...userNotes];
      if (note) userNotes.push(note);
      currentRound = round;
      emit({ type: "round_start", round });
      if (note) emit({ type: "user_note", round, text: note });
      const snapshot = new Map(latest);
      const lastCheck = turns.findLast((t) => t.kind === "moderator_check" && t.round === round - 1 && t.ok);
      const focus = lastCheck ? parseModeratorCheck(lastCheck.text)?.focus : undefined;
      const results = await Promise.all(
        alive().map(async (s) => {
          const peers = alive().filter((o) => o.id !== s.id && snapshot.has(o.id)).map((o) => snapshot.get(o.id)!);
          // Each session keeps its own history, so others' dossiers are shown once, in the first critique round.
          const prompt = () => {
            const fresh = needsPreamble.has(s.id);
            const first = !turns.some((t) => t.seat === s.id && t.kind === "critique" && t.ok);
            const peerDossiers = first || fresh ? dossiers.filter((d) => d.seat !== s.id).map((d) => dossierView(d, titleForPeers)).filter((d): d is DossierView => !!d) : [];
            const critique = critiquePrompt({ round, peers, userNote: note, condition: !!condition, lineup, language: panel.language, scenario, stance: s.stance, readsViaShell: PROVIDERS[s.provider].sandboxedShell === true, depth: turnDepth, dossiers: peerDossiers, focus });
            needsPreamble.delete(s.id);
            const preamble = fresh
              ? resumePreamble({ question: opts.question, role: s.role, seat: { label: s.label, roleTitle: s.role.title }, materials: opts.materials, language: panel.language, scenario, stance: s.stance, readsViaShell: PROVIDERS[s.provider].sandboxedShell === true, depth: turnDepth, afterRound: round - 1, own: snapshot.get(s.id)!, ownDossier: dossiers.find((d) => d.seat === s.id)?.text, notes: earlierNotes, branched: !!opts.parent })
              : "";
            return preamble + critique;
          };
          return [s, await askPosition(s, round, prompt, "critique")] as const;
        }),
      );
      const previous = new Map(latest);
      for (const [s, p] of results) if (p) latest.set(s.id, p);
      // After a stop, agents are closed: keep everyone not dropped, with their latest finished answer.
      const kept = (id: string) => agents.has(id) || (stopping() && !dropped.some((d) => d.seat === id));
      if (results.some(([, p]) => p)) rounds.push({ round, positions: Object.fromEntries([...latest].filter(([id]) => kept(id))) });
      if (!stopping()) checkpoint();

      if (earlyStop && !stopping() && round < panel.rounds.critique) {
        await titleTurn;
        if (!moderatorAgent) continue;
        const seatsForModerator = alive()
          .filter((s) => latest.has(s.id))
          .map((s) => ({ ...latest.get(s.id)!, roleTitle: moderatorTitle(s) }));
        const consensus = consensusOf(
          results.map(([, p]) => p?.position),
          results.map(([s]) => previous.get(s.id)?.position),
        );
        const prompt = moderatorCheckPrompt({ question: opts.question, round, seats: seatsForModerator, language: panel.language, scenario, consensus });
        const askCheck = async (): Promise<TurnRecord> => {
          const rec = await turn(moderatorAgent!, "moderator", round, "moderator_check", prompt);
          turns.push(rec);
          const refused = modelRefused(rec.error);
          // A slow or broken check only means the discussion goes on, so it is not worth a question.
          if (!rec.error || !(refused || rec.error.kind === "rate_limit" || rec.error.kind === "auth")) return rec;
          return (await replaceModerator(`${rec.error.kind}: ${rec.error.message}`, "summarize", refused)) === "replaced" ? askCheck() : rec;
        };
        const rec = await askCheck();
        const check = rec.ok ? parseModeratorCheck(rec.text) : null;
        if (check) {
          emit({ type: "moderator_check", round, continue: check.continue, reason: check.reason });
          if (!check.continue) {
            stoppedEarly = { afterRound: round, reason: check.reason };
            checkpoint();
            break;
          }
        }
      }
    }

    // Notes that only the moderator gets, taken now so that late ones still count.
    for (const text of opts.moderatorNotes?.() ?? []) {
      moderatorNotes.push(text);
      emit({ type: "user_note", round: rounds.length, text, to: "moderator" });
    }

    // Synthesis by the moderator, with the fallback if needed.
    const synthesis = reportPrompt({ question: opts.question, language: panel.language, scenario, seats, rounds, dropped, userNotes, moderatorNotes, dossiers, parent: opts.parent, previousRun: opts.previousRun });
    const trySynthesis = async (agent: ConsiliumAgent, name: string): Promise<boolean> => {
      emit({ type: "synthesis_start", moderator: name });
      // After Deep Research the report is long: give it the research turn's time, not a normal turn's.
      const synthesisTimeoutMs = dossiers.length ? Math.max(timeoutMs, panel.research_timeout * 1000) : timeoutMs;
      const rec = await turn(agent, "moderator", rounds.length, "synthesis", synthesis, synthesisTimeoutMs);
      turns.push(rec);
      const answer = splitNumbers(rec.text);
      if (rec.ok && answer.report.trim()) {
        report = normalizeReport(answer.report);
        numbers = answer.numbers;
        emit({ type: "report", text: report });
        return true;
      }
      reportError = `${rec.error?.kind ?? "empty"}: ${rec.error?.message ?? "the moderator wrote nothing"}`;
      return false;
    };

    stopWatch?.dispose();
    if (stopMode() !== "cancel") await titleTurn;
    const canSummarize = rounds.length > 0 && stopMode() !== "cancel";
    if (!canSummarize && stopping()) reportError = "stopped by the person before the report";
    let ok = false;
    if (canSummarize && !moderatorAgent) await replaceModerator(reportError ?? `failed to start: ${moderatorStartError ?? "unknown"}`, "cancel", false);
    while (canSummarize && moderatorAgent && !ok) {
      ok = await trySynthesis(moderatorAgent, moderatorChoice.provider);
      if (ok || stopMode() === "cancel") break;
      if ((await replaceModerator(reportError ?? "unknown", "cancel", false)) !== "replaced") break;
    }
    if (!ok && canSummarize && stopMode() !== "cancel" && panel.moderator.fallback) {
      const fb = await startOne("moderator-fallback", panel.moderator.fallback, undefined, panel.transport).catch((e: unknown) => {
        reportError = `fallback moderator failed to start: ${errMsg(e)}`;
        return null;
      });
      if (fb) {
        await moderatorAgent?.close().catch(() => {});
        moderatorAgent = fb;
        usedFallback = true;
        moderatorUsedModel = undefined;
        noteModel("moderator", fb);
        ok = await trySynthesis(fb, panel.moderator.fallback);
      }
    }
    if (ok) reportError = undefined;
  } catch (err) {
    if (!(err instanceof StoppedBeforeStart)) throw err;
    reportError = "stopped by the person before the first answers";
  } finally {
    await Promise.all([...agents.values(), ...(moderatorAgent ? [moderatorAgent] : [])].map((a) => a.close().catch(() => {})));
    emit({ type: "done" });
  }

  return {
    seats,
    moderator: { provider: usedFallback && panel.moderator.fallback ? panel.moderator.fallback : moderatorChoice.provider, model: usedFallback ? undefined : moderatorChoice.model, ...(moderatorUsedModel ? { usedModel: moderatorUsedModel } : {}), usedFallback, ...(moderatorStartError ? { startError: moderatorStartError } : {}) },
    rounds,
    ...(dossiers.length ? { dossiers } : {}),
    turns,
    dropped,
    ...(replacements.length ? { replacements } : {}),
    stoppedEarly,
    ...(stopMode() !== "none" ? { stoppedByUser: { round: stoppedAtRound, summarized: report !== null } } : {}),
    userNotes,
    ...(moderatorNotes.length ? { moderatorNotes } : {}),
    ...(title ? { title } : {}),
    ...sessionsField(),
    ...(apartSeats.size ? { researchApart: [...apartSeats] } : {}),
    report,
    ...(numbers ? { numbers } : {}),
    reportError,
    startedAt,
    finishedAt: new Date().toISOString(),
  };
}

/** Waits `ms`, or less if the person stops the consilium; true when they did. */
async function pause(ms: number, stop?: { promise: Promise<void>; dispose: () => void }): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const waited = new Promise<boolean>((resolve) => (timer = setTimeout(() => resolve(false), ms)));
  return Promise.race([waited, ...(stop ? [stop.promise.then(() => true)] : [])]).finally(() => {
    clearTimeout(timer);
    stop?.dispose();
  });
}

class StoppedBeforeStart extends Error {}

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
