import type { ContextDraft, LoggedEvent, ModelRef, Position, ProviderId, Seat, SessionSummary } from "./types";
import { dressSeats, type SessionSeat } from "./seats";
import { locale, t } from "./i18n";
import { pt } from "./i18n/presets";

export const PROVIDER_NAMES: Record<string, string> = { claude: "Claude", gemini: "Gemini", gpt: "GPT" };

export const MODERATOR_COLOR = "var(--green)";

/** A seat's colour for text, lines and dots; the light and dark themes have their own shades. */
export const seatColor = (color: number): string => `var(--seat-${color + 1})`;
/** Its gradient for a bubble with a white icon. */
export const seatBg = (color: number): string => `var(--seat-${color + 1}-bg)`;

export function initials(title: string): string {
  const words = title.split(/[\s,()«»"]+/).filter(Boolean);
  return ((words[0]?.[0] ?? "?") + (words[1]?.[0] ?? words[0]?.[1] ?? "")).toUpperCase();
}

/** "gemini", "claude · fable", or just the model when its name already says the provider ("gpt-6"). */
export function providerLine(provider: ProviderId | string, model?: string): string {
  const name = (PROVIDER_NAMES[provider] ?? provider).toLowerCase();
  if (!model) return name;
  return model.toLowerCase().startsWith(name) ? model : `${name} · ${model}`;
}


export interface Answer {
  kind: "answer";
  seq: number;
  seat: string;
  round: number;
  text: string;
  position: Position | null;
  confidence?: number;
  durationMs: number;
  /** The model that answered, when another one took the seat over later. */
  by?: ModelRef;
}

/** A Deep Research dossier, or a research turn that brought none. */
export interface DossierItem {
  kind: "dossier";
  seq: number;
  seat: string;
  ok: boolean;
  text: string;
  summary: string;
  sources: string[];
  durationMs: number;
  error?: string;
}

/** One seat's Deep Research while it runs. */
export interface ResearchProgress {
  /** Researches with a team of subagents (Claude). */
  team: boolean;
  /** Searches and page reads so far. */
  tools: number;
  lastTool?: string;
}

export type TimelineItem =
  | Answer
  | DossierItem
  | { kind: "research"; seq: number; seats: string[] }
  | { kind: "round"; seq: number; round: number }
  | { kind: "note"; seq: number; round: number; text: string; toModerator?: boolean }
  | { kind: "check"; seq: number; round: number; cont: boolean; reason: string }
  | { kind: "dropped"; seq: number; seat: string; reason: string }
  | { kind: "retry"; seq: number; seat: string; attempt: number; reason: string }
  | { kind: "replaced"; seq: number; seat: string; from: ModelRef; to: ModelRef }
  | { kind: "kept"; seq: number; seat: string }
  | { kind: "synthesis"; seq: number; moderator: string }
  | { kind: "stopped"; seq: number; summarize: boolean }
  | { kind: "resumed"; seq: number; afterRound: number }
  | { kind: "branched"; seq: number; afterRound: number };

/** A question to one participant or the moderator after the report. */
export interface FollowUpItem {
  id: string;
  seq: number;
  /** Seat id, or "moderator". */
  seat: string;
  question: string;
  state: "answering" | "answered" | "failed";
  text?: string;
  durationMs?: number;
  error?: string;
  tool?: string;
}

/** One space's librarian before the consilium: its steps, then its proposal. */
export interface LibrarianState {
  id: string;
  name: string;
  selection: "librarian" | "keyword" | "agent";
  budgetKb: number;
  assets: boolean;
  stage: "waiting" | "indexing" | "selecting" | "ready" | "failed";
  files?: number;
  preview?: ContextDraft;
  error?: string;
}

/** The context phase: librarians at work, the review, then what was approved. */
export interface ContextPhase {
  phase: "preparing" | "review" | "approved" | "skipped";
  spaces: LibrarianState[];
  approved?: { space: string; name: string; entries: number; bytes: number; assetBytes: number; budgetKb: number }[];
}

/** A seat whose model cannot go on, waiting for the person to choose another. */
export interface ModelQuestion {
  seq: number;
  seat: string;
  from: ModelRef;
  reason: string;
  until: string;
}

export interface SessionView {
  /** By seat id, or "moderator". */
  modelQuestions: Map<string, ModelQuestion>;
  context?: ContextPhase;
  seats: SessionSeat[];
  moderator?: { provider: ProviderId; model?: string; usedModel?: string };
  timeline: TimelineItem[];
  /** Seats working right now, with their latest tool call. */
  thinking: Map<string, { round: number; tool?: string }>;
  currentRound: number;
  report: string | null;
  finished: boolean;
  failed?: string;
  /** Short chat title from the moderator, once it arrives. */
  title?: string;
  synthesizing: boolean;
  /** The person stopped the session; "summarize" while the moderator still writes the report. */
  stopped?: "summarize" | "cancel";
  /** Latest position per seat per round. */
  positions: Map<string, Map<number, Position>>;
  answersBySeat: Map<string, Answer[]>;
  /** Deep Research phase: seats researching, their progress, and the dossiers that came in. */
  research?: { seats: string[]; startedAt: string; done: Map<string, DossierItem>; progress: Map<string, ResearchProgress> };
  /** Questions asked after the report, oldest first. */
  followUps: FollowUpItem[];
  lastSeq: number;
}

/**
 * The name a chat goes by: the moderator's short title, or for chats without one (older ones,
 * or before it arrives) the first line of the question, or of a branch's condition, cut at a word.
 */
export function chatTitle(s: { question: string; title?: string; parent?: { note: string } }, max = 70): string {
  if (s.title) return s.title;
  const first = (s.parent?.note || s.question).trim().split("\n").find((l) => l.trim())?.trim() ?? "";
  const line = first.replace(/\s+/g, " ");
  if (line.length <= max) return line;
  const cut = line.slice(0, max + 1);
  const space = cut.lastIndexOf(" ");
  return `${(space > max / 2 ? cut.slice(0, space) : line.slice(0, max)).replace(/[\s,;:–—-]+$/, "")}…`;
}

export function buildView(events: LoggedEvent[]): SessionView {
  const v: SessionView = {
    modelQuestions: new Map(),
    seats: [],
    timeline: [],
    thinking: new Map(),
    currentRound: 0,
    report: null,
    finished: false,
    synthesizing: false,
    positions: new Map(),
    answersBySeat: new Map(),
    followUps: [],
    lastSeq: 0,
  };
  for (const { seq, at, event: e } of events) {
    v.lastSeq = Math.max(v.lastSeq, seq);
    switch (e.type) {
      case "context_start":
        v.context = { phase: "preparing", spaces: e.spaces.map((x) => ({ ...x, stage: "waiting" })) };
        break;
      case "context_progress":
      case "context_ready":
      case "context_failed": {
        const lib = v.context?.spaces.find((x) => x.id === e.space);
        if (!lib) break;
        if (e.type === "context_progress") {
          lib.stage = e.stage;
          if (e.files !== undefined) lib.files = e.files;
        } else if (e.type === "context_ready") {
          lib.stage = "ready";
          lib.preview = e.preview;
          lib.files = e.preview.project.files;
        } else {
          lib.stage = "failed";
          lib.error = e.error;
        }
        break;
      }
      case "context_review":
        if (v.context) v.context.phase = "review";
        break;
      case "context_approved":
        if (v.context) {
          v.context.phase = "approved";
          v.context.approved = e.packs;
        }
        break;
      case "context_skipped":
        if (v.context) v.context.phase = "skipped";
        break;
      case "starting":
        v.seats = dressSeats(e.seats);
        v.moderator = e.moderator;
        break;
      case "research_start":
        v.currentRound = -1;
        v.research = { seats: e.seats, startedAt: at, done: new Map(), progress: new Map(e.seats.map((s) => [s, { team: false, tools: 0 }])) };
        v.timeline.push({ kind: "research", seq, seats: e.seats });
        break;
      case "research_team": {
        const p = v.research?.progress.get(e.seat);
        if (p) p.team = true;
        break;
      }
      case "researched": {
        v.thinking.delete(e.seat);
        const d: DossierItem = { kind: "dossier", seq, seat: e.seat, ok: e.ok, text: e.text, summary: e.summary, sources: e.sources, durationMs: e.durationMs, ...(e.error ? { error: e.error } : {}) };
        v.timeline.push(d);
        v.research?.done.set(e.seat, d);
        break;
      }
      case "model":
        if (e.seat === "moderator") v.moderator = v.moderator && { ...v.moderator, usedModel: e.model };
        else v.seats = v.seats.map((s) => (s.id === e.seat ? { ...s, usedModel: e.model } : s));
        {
          const last = v.timeline.findLast((i) => i.kind === "replaced" && i.seat === e.seat);
          if (last?.kind === "replaced" && !last.to.model) last.to = { ...last.to, model: e.model };
        }
        break;
      case "resumed":
        v.timeline.push({ kind: "resumed", seq, afterRound: e.afterRound });
        break;
      case "branched":
        v.timeline.push({ kind: "branched", seq, afterRound: e.afterRound });
        break;
      case "round_start":
        v.currentRound = e.round;
        v.timeline.push({ kind: "round", seq, round: e.round });
        break;
      case "thinking":
        v.thinking.set(e.seat, { round: e.round });
        break;
      case "tool": {
        const t = v.thinking.get(e.seat);
        if (t) t.tool = e.title;
        const p = t && t.round < 0 ? v.research?.progress.get(e.seat) : undefined;
        if (p) {
          p.tools++;
          p.lastTool = e.title;
        }
        break;
      }
      case "answered": {
        v.thinking.delete(e.seat);
        const a: Answer = { kind: "answer", seq, seat: e.seat, round: e.round, text: e.text, position: e.position, confidence: e.confidence, durationMs: e.durationMs };
        v.timeline.push(a);
        const list = v.answersBySeat.get(e.seat) ?? [];
        list.push(a);
        v.answersBySeat.set(e.seat, list);
        if (e.position) {
          const byRound = v.positions.get(e.seat) ?? new Map<number, Position>();
          byRound.set(e.round, e.position);
          v.positions.set(e.seat, byRound);
        }
        break;
      }
      case "user_note":
        v.timeline.push({ kind: "note", seq, round: e.round, text: e.text, ...(e.to === "moderator" ? { toModerator: true } : {}) });
        break;
      case "title":
        v.title = e.text;
        break;
      case "moderator_check":
        v.timeline.push({ kind: "check", seq, round: e.round, cont: e.continue, reason: e.reason });
        break;
      case "dropped":
        v.thinking.delete(e.seat);
        v.timeline.push({ kind: "dropped", seq, seat: e.seat, reason: e.reason });
        break;
      case "retry":
        v.timeline.push({ kind: "retry", seq, seat: e.seat, attempt: e.attempt, reason: e.reason });
        break;
      case "model_needed":
        v.thinking.delete(e.seat);
        v.modelQuestions.set(e.seat, { seq, seat: e.seat, from: e.from, reason: e.reason, until: e.until });
        break;
      case "model_replaced": {
        v.modelQuestions.delete(e.seat);
        for (const a of v.answersBySeat.get(e.seat) ?? []) a.by ??= e.from;
        const now = { provider: e.to.provider, model: e.to.model, usedModel: undefined };
        if (e.seat === "moderator") v.moderator = { ...v.moderator, ...now };
        else v.seats = v.seats.map((s) => (s.id === e.seat ? { ...s, ...now } : s));
        v.timeline.push({ kind: "replaced", seq, seat: e.seat, from: e.from, to: e.to });
        break;
      }
      case "model_skipped":
        v.modelQuestions.delete(e.seat);
        v.timeline.push({ kind: "kept", seq, seat: e.seat });
        break;
      case "stopped":
        v.stopped = e.summarize ? "summarize" : "cancel";
        v.thinking.clear();
        v.timeline.push({ kind: "stopped", seq, summarize: e.summarize });
        break;
      case "synthesis_start":
        // A second attempt with another model is still the same summary.
        if (!v.synthesizing) v.timeline.push({ kind: "synthesis", seq, moderator: e.moderator });
        v.synthesizing = true;
        break;
      case "report":
        v.report = e.text;
        v.synthesizing = false;
        break;
      case "followup_asked":
        v.followUps.push({ id: e.id, seq, seat: e.seat, question: e.question, state: "answering" });
        break;
      case "followup_tool":
      case "followup_answered":
      case "followup_failed": {
        const f = v.followUps.find((x) => x.id === e.id);
        if (!f) break;
        if (e.type === "followup_tool") f.tool = e.title;
        else if (e.type === "followup_answered") Object.assign(f, { state: "answered", text: e.text, durationMs: e.durationMs });
        else Object.assign(f, { state: "failed", error: e.error });
        break;
      }
      case "done":
      case "saved":
        v.finished = true;
        v.modelQuestions.clear();
        v.synthesizing = false;
        v.thinking.clear();
        break;
      case "failed":
        v.finished = true;
        v.modelQuestions.clear();
        v.failed = e.error;
        v.thinking.clear();
        break;
      default:
        break;
    }
  }
  return v;
}

/** Display title of a seat: role, plus the side in scenarios with stances. */
export function seatTitle(s: Pick<Seat, "stance"> & { role: { title: string }; number?: number }, stanceTitles: Record<string, string> = {}): string {
  const role = s.number ? `${pt(s.role.title)} ${s.number}` : pt(s.role.title);
  return s.stance ? `${role} (${pt(stanceTitles[s.stance] ?? s.stance)})` : role;
}

export function formatDuration(ms: number): string {
  const s = Math.round(ms / 1000);
  if (s < 60) return t("{s} s", { s });
  return t("{m} min {s} s", { m: Math.floor(s / 60), s: s % 60 });
}

export function formatClock(iso: string): string {
  return new Date(iso).toLocaleTimeString(locale(), { hour: "2-digit", minute: "2-digit" });
}

export function formatDate(iso: string): string {
  try {
    return new Date(iso).toLocaleString(locale(), { day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" });
  } catch {
    return iso;
  }
}

/** "New line-up: Skeptic (B, gemini) left; Lawyer (D, claude) joined", for a branch that changed it. */
export function lineupLine(l: NonNullable<NonNullable<SessionSummary["parent"]>["lineup"]>, view: Pick<SessionView, "seats">): string {
  const name = (title: string, label: string, provider: string, model?: string) => `${title} (${label}, ${providerLine(provider, model)})`;
  const left = l.left.map((s) => name(pt(s.roleTitle) ?? s.roleTitle, s.label, s.provider, s.model));
  const joined = view.seats.filter((s) => l.joined.includes(s.id)).map((s) => name(pt(s.role.title) ?? s.role.title, s.label, s.provider, s.usedModel ?? s.model));
  const parts = [
    left.length ? t("left: {list}", { list: left.join(", ") }) : "",
    joined.length ? t("joined: {list}", { list: joined.join(", ") }) : "",
    l.moderatorWas ? t("the moderator was {who}", { who: providerLine(l.moderatorWas.provider, l.moderatorWas.model) }) : "",
  ];
  return t("New line-up: {changes}", { changes: parts.filter(Boolean).join("; ") });
}
