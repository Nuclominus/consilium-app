import type { Panel } from "../config/schema.js";
import type { BranchOrigin, ConsiliumResult, ProgressEvent } from "../orchestrator/orchestrator.js";
import type { DraftPreview } from "../project/context.js";
import type { LinksReport } from "../report/links.js";
import type { CheckedNumber, NumberFix } from "../report/numbers.js";
import { type LimitSpend, type ProviderTokens } from "./usage.js";
import type { PositionAnalysis } from "../session/analysis.js";
import type { SeriesRun } from "../session/series.js";
import type { ResearchOverview } from "../session/store.js";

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
  /** The preset it ran with; absent for a line-up changed for one run and in older sessions. */
  panelId?: string;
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

export type SessionParent = Pick<BranchOrigin, "id" | "afterRound" | "note" | "lineup">;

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
  /** The report's key numbers, checked; absent when the moderator gave no list. */
  numbers?: CheckedNumber[];
  numberFixes?: NumberFix[];
  /** The moderator is listing the numbers of a report written without a list. */
  listingNumbers?: boolean;
  /** Why the last such request failed. */
  numbersError?: string;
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
