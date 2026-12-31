import type { CheckedNumber, NumberFix } from "../../src/report/numbers.js";
import type { Schedule } from "../../src/session/schedule.js";
// Mirrors the server's JSON (src/server/*). Kept separate so the browser build has no Node types.

export type ProviderId = "claude" | "gemini" | "gpt";

export interface Position {
  thesis: string;
  arguments: string[];
  sources: string[];
  confidence: number;
  open_questions: string[];
  changes?: string;
  agree_with: string[];
  disagree_with: string[];
}

export interface Seat {
  id: string;
  label: string;
  provider: ProviderId;
  model?: string;
  /** The model that actually answered, when the agent told it. */
  usedModel?: string;
  role: { id: string; title: string; icon?: string };
  stance?: string;
  /** 0 to 7, when the panel sets one. */
  color?: number;
  transport: string;
  deepResearch?: boolean;
}

export interface ModelRef {
  provider: ProviderId;
  model?: string;
}

export type ProgressEvent =
  | { type: "starting"; seats: Seat[]; moderator: { provider: ProviderId; model?: string; usedModel?: string } }
  | { type: "agent_started"; seat: string; ok: boolean; error?: string }
  | { type: "research_start"; seats: string[] }
  | { type: "research_team"; seat: string }
  | { type: "researched"; seat: string; ok: boolean; durationMs: number; text: string; summary: string; sources: string[]; error?: string }
  | { type: "model"; seat: string; model: string }
  | { type: "round_start"; round: number }
  | { type: "resumed"; afterRound: number }
  | { type: "branched"; afterRound: number }
  | { type: "thinking"; seat: string; round: number }
  | { type: "tool"; seat: string; title: string; kind: string }
  | { type: "answered"; seat: string; round: number; thesis: string; confidence?: number; durationMs: number; text: string; position: Position | null }
  | { type: "retry"; seat: string; attempt: number; reason: string; delayMs: number }
  | { type: "dropped"; seat: string; reason: string }
  | { type: "model_needed"; seat: string; from: ModelRef; reason: string; until: string }
  | { type: "model_replaced"; seat: string; from: ModelRef; to: ModelRef }
  | { type: "model_skipped"; seat: string }
  | { type: "moderator_check"; round: number; continue: boolean; reason: string }
  | { type: "title"; text: string }
  | { type: "synthesis_start"; moderator: string }
  | { type: "user_note"; round: number; text: string; to?: "moderator" }
  | { type: "stopped"; round: number; summarize: boolean }
  | { type: "report"; text: string }
  | { type: "done" }
  | { type: "saved" }
  | { type: "failed"; error: string }
  | { type: "context_start"; spaces: { id: string; name: string; selection: "librarian" | "keyword"; budgetKb: number; assets: boolean }[] }
  | { type: "context_progress"; space: string; stage: "indexing" | "selecting"; files?: number }
  | { type: "context_ready"; space: string; preview: ContextDraft }
  | { type: "context_failed"; space: string; error: string }
  | { type: "context_review" }
  | { type: "context_approved"; packs: { space: string; name: string; entries: number; bytes: number; assetBytes: number; budgetKb: number }[] }
  | { type: "context_skipped" }
  | { type: "followup_asked"; id: string; seat: string; question: string }
  | { type: "followup_tool"; id: string; title: string }
  | { type: "followup_answered"; id: string; seat: string; text: string; durationMs: number }
  | { type: "followup_failed"; id: string; seat: string; error: string };

export interface LoggedEvent {
  seq: number;
  at: string;
  event: ProgressEvent;
}

/** preparing: librarians at work; review: the context waits for the person's approval. */
export type SessionStatus = "preparing" | "review" | "running" | "done" | "failed" | "stopped" | "interrupted";

export const isLive = (s: SessionStatus) => s === "preparing" || s === "review" || s === "running";
export type Depth = "fast" | "standard" | "deep";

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
  space?: string;
  /** An outside agent that started it over MCP, e.g. "Claude Code". */
  requestedBy?: string;
  pinned?: boolean;
  /** At least one participant ran Deep Research before the discussion. */
  deepResearch?: boolean;
  /** A "what if" branch: the session it came from, the last shared round (0 is the opening one), the new condition (may be empty) and the new line-up. */
  parent?: { id: string; afterRound: number; note: string; lineup?: { joined: string[]; left: { label: string; roleTitle: string; provider: ProviderId; model?: string }[]; moderatorWas?: ModelRef } };
  /** The recurring consilium it is a run of. */
  series?: { id: string; due?: string; late?: "closed" | "limit" };
}

/** A place where the query was found; "question" is the question or the title of the session. */
export interface SearchHit {
  kind: "conclusion" | "position" | "dispute" | "source" | "question";
  text: string;
  /** Whose position it is. */
  seat?: { id: string; color: number; icon?: string; role?: string; provider: ProviderId; title: string };
}

export interface FoundSession {
  session: SessionSummary;
  /** The short answer of its report. */
  answer?: string;
  /** Seat ids (and "moderator") that can be asked about the report. */
  askable: string[];
  hits: SearchHit[];
}

export interface SearchResult {
  /** The newest of the sessions with matches. */
  sessions: FoundSession[];
  /** How many sessions have matches. */
  total: number;
}

/** One question asked again on a schedule. */
export interface SeriesSummary {
  id: string;
  question: string;
  title?: string;
  schedule: Schedule;
  state: "active" | "paused" | "stopped";
  /** Absent while the series is paused or stopped. */
  nextRunAt?: string;
  /** The next run's time has come, but it waits for the limit or for another try. */
  waiting?: { due: string; until: string; reason: "limit" | "retry" };
  /** The last planned run that did not happen. */
  missed?: { due: string; reason: "limit" | "error"; error?: string };
  runs: number;
  live: boolean;
}

export type Verdict = "true" | "partly" | "false";

export interface Objection {
  /** Participant id in the report's session; absent for a name typed by hand. */
  seat?: string;
  role: string;
  stance?: string;
  /** The seat's colour, 0 to 7; absent for the moderator. */
  index?: number;
  text: string;
}

/** What the person decided after a report. Days are local, "YYYY-MM-DD". */
export interface Decision {
  id: string;
  createdAt: string;
  title: string;
  /** `gone`: the session was deleted. */
  report?: { id: string; question: string; title?: string; gone?: true };
  decidedOn: string;
  expectation: string;
  objection?: Objection;
  reviewOn: string;
  outcome?: string;
  verdict?: Verdict;
  reviewedOn?: string;
}

/** A point of a report; `body` is the rest of it, as Markdown, or empty. */
export interface ReportPoint {
  group: "conclusion" | "dispute" | "question";
  title: string;
  body: string;
}

/** How far a running consilium is, from the turns it has finished. */
export interface RunProgress {
  stage: "start" | "research" | "answers" | "critique" | "report";
  percent: number;
  round?: number;
  rounds?: number;
  done?: number;
  of?: number;
}

export interface SeriesRun {
  id: string;
  startedAt: string;
  status: SessionStatus;
  progress?: RunProgress;
  hasReport: boolean;
  /** Average final confidence, 0 to 100. */
  confidence: number | null;
  due?: string;
  late?: "closed" | "limit";
  previousAt?: string;
  /** The moderator's words on what changed, as Markdown. */
  change?: string;
  diff?: { added: ReportPoint[]; gone: ReportPoint[]; kept: ReportPoint[] };
  /** The short answer, as Markdown. */
  answer?: string;
}

export interface SeriesDetail extends SeriesSummary {
  panelName: string;
  participants: number;
  /** Oldest first. */
  history: SeriesRun[];
}

export interface PanelParticipant {
  id: string;
  provider: ProviderId;
  model?: string;
  role: string;
  roleTitle?: string;
  stance?: string;
  transport?: string;
  /** Runs Deep Research before round 1. */
  deep_research?: boolean;
  /** The seat's colour, 0 to 7; absent: the first free one. */
  color?: number;
}

export interface Moderator {
  provider: ProviderId;
  model?: string;
  fallback?: ProviderId;
}

/** A panel as its form edits it and the server saves it. */
export interface PanelDraft {
  name: string;
  scenario: string;
  rounds: { critique: number; early_stop: boolean };
  anonymous_critique: boolean;
  depth: Depth;
  moderator: Moderator;
  participants: PanelParticipant[];
  /** Ids of the spaces that offer it first. */
  spaces: string[];
}

export interface SessionDetail extends SessionSummary {
  panel: {
    name: string;
    scenario: string;
    language: string;
    rounds: { critique: number; early_stop: boolean };
    moderator: Moderator;
    participants: PanelParticipant[];
    anonymous_critique?: boolean;
    depth?: Depth;
    /** Seconds a Deep Research turn may take. */
    research_timeout?: number;
  };
  materials: { name: string; source: string }[];
  events: LoggedEvent[];
  report: string | null;
  reportMd: boolean;
  dropped: { seat: string; reason: string }[];
  analysis: PositionAnalysis;
  /** Deep Research dossiers whose files are still in the session's research/ folder. */
  research?: ResearchEntry[];
  /** The moderator is writing the report again (dev builds). */
  regenerating?: boolean;
  /** The report's key numbers, checked; absent when the moderator gave no list. */
  numbers?: CheckedNumber[];
  numberFixes?: NumberFix[];
  /** The moderator is listing the numbers of a report written without a list. */
  listingNumbers?: boolean;
  numbersError?: string;
  /** The last check of the cited links, if the person ran one. */
  links?: LinksReport;
  /** The run did not finish and can continue from its last finished round. */
  resumable?: boolean;
  /** Why the last report regeneration failed; the old report stays. */
  regenerateError?: string;
  /** Subscription limits this consilium used, per provider, in percentage points. */
  limitsSpent?: { provider: string; fiveHour?: { points: number; reset?: boolean }; sevenDay?: { points: number; reset?: boolean } }[];
  /** Tokens each provider's agents reported over the session (input excludes the cache counters). */
  tokensUsed?: { provider: string; input: number; output: number; cachedRead: number; cachedWrite: number; thought?: number }[];
  /** Scripted demo agents ran it: questions after the report use no limits either. */
  demo?: boolean;
  /** Seat ids (and "moderator") that can be asked a question after the report. */
  askable?: string[];
  /** Such a question is being answered now; the answer comes over the event stream. */
  asking?: boolean;
  /** About how many percentage points of the provider's 5-hour window one turn of a seat uses. */
  turnCosts?: Record<string, number>;
}

/** A dossier as the report lists it (src/server/sessions.ts). */
export interface ResearchEntry {
  seat: string;
  /** File name inside research/; the dossier's id in the API and in its window's address. */
  name: string;
  durationMs: number;
  sources: number;
  summary: string;
}

/** One dossier for its own window. */
export interface ResearchDossier extends ResearchEntry {
  question: string;
  markdown: string;
  sourceList: string[];
  /** The research in a few lines (src/session/store.ts researchOverview). */
  research: {
    helpers: { title: string; steps?: number; ms?: number; ok: boolean }[];
    counts: { search: number; pages: number; files: number; other: number };
    total: number;
  };
}

/** What a check found at the cited links (src/report/links.ts). */
export interface LinksReport {
  checkedAt: string;
  links: { url: string; state: "ok" | "broken" | "blocked" | "error" | "skipped"; code?: number; finalUrl?: string }[];
}

/** Computed by the server (src/session/analysis.ts). */
export interface PositionAnalysis {
  rounds: number[];
  confidence: Record<string, (number | null)[]>;
  agreement: Record<string, Record<string, { agree: number; disagree: number }>>;
  theses: Record<string, { round: number; thesis: string; changes?: string }[]>;
  mostMoved?: { seat: string; delta: number };
  /** Average confidence × share who kept their position, per critique round. Missing in older servers. */
  consensus?: { round: number; score: number; avgConfidence: number; changed: number; refined?: number; total: number }[];
}

export interface MetaPanel {
  id: string;
  name: string;
  /** builtin panels are read-only; override: the person's file with a shipped panel's name. */
  source: "builtin" | "user" | "override";
  spaces: string[];
  scenario: string;
  language: string;
  rounds: { critique: number; early_stop: boolean };
  transport: string;
  moderator: Moderator;
  anonymousCritique: boolean;
  depth: Depth;
  participants: (PanelParticipant & { roleTitle: string; roleSummary: string })[];
}

export interface MetaRole {
  id: string;
  title: string;
  summary: string;
  prompt: string;
  /** A name from web/src/roleIcons.ts. */
  icon?: string;
  /** builtin: shipped; user: the person's own; override: the person's copy of a shipped role. */
  source: "builtin" | "user" | "override";
}

export interface Meta {
  /** The app's own version, such as "0.6.3". */
  version: string;
  panels: MetaPanel[];
  scenarios: { id: string; title: string; description: string; requiresStances: string[]; stances: Record<string, string>; /** Set when the scenario forces early stop on or off. */ earlyStop?: boolean }[];
  roles: MetaRole[];
  /** Developer tools are on (the "Consilium Dev" build). */
  devTools?: boolean;
  /** The launch forecast is turned on (dev builds). */
  forecast?: boolean;
  /** The file with connection modes and keys, when it exists but could not be read. */
  unreadableConnections?: string;
}

/** A launch put off until a limit resets (dev builds). */
export interface PlannedLaunch {
  id: string;
  at: string;
  question: string;
  /** Why it could not start. */
  error?: string;
}

export interface Usage {
  month: string;
  providers: { provider: string; sessions: number; turns: number; failedTurns: number; minutes: number }[];
  rateLimits: { provider: string; at: string; fiveHour?: { percent: number; resetsAt?: string }; sevenDay?: { percent: number; resetsAt?: string } }[];
}

export interface AgentStatus {
  provider: ProviderId;
  label: string;
  product: string;
  plan: string;
  installed: boolean;
  version?: string;
  /** The installed CLI is older than Consilium needs: the version to update to, and why. */
  outdated?: { version: string; why: string };
  signedIn: boolean | null;
  ready: boolean;
  detail?: string;
  install: string;
  installNote: string;
  login: string;
  loginNote: string;
  mode: ConnectionMode;
  keySource: "saved" | "keychain" | "env" | null;
  keyTail?: string;
  keyEncrypted: boolean;
  canEncrypt: boolean;
  keyEnv: string[];
  keyPage: string;
  apiDefaultModel: string;
}

export type ConnectionMode = "subscription" | "api";

export interface SetupStatus {
  agents: AgentStatus[];
  node: string | null;
  onboarded: boolean;
  sessionsDir: string;
  sessionsDirChangeable: boolean;
  /** Outside agents may start a consilium over MCP (`consilium mcp`). */
  allowAgents: boolean;
  /** The bridge script MCP clients run; null when this server has no agent access. */
  agentBridge: { command: string } | null;
  /** The file with connection modes and keys, when it exists but could not be read. */
  unreadableConnections?: string;
}

export interface ProviderModels {
  provider: string;
  models: { id: string; name: string; description?: string }[];
  current: string | null;
  error?: string;
}

export interface ProjectPeek {
  name: string;
  root: string;
  git: { commit: string; branch: string | null; dirty: boolean } | null;
  files: number;
  readmes: number;
  docs: number;
  manifests: string[];
  agentNotes: string[];
}

export interface PackItem {
  path: string;
  lines?: { from: number; to: number };
  reason: string;
  by: "librarian" | "keyword" | "person" | "agent";
  bytes: number;
  /** An image or PDF: copied as is, outside the text budget. */
  asset?: boolean;
}

/** Answer of POST /api/context/prepare: what the librarian chose, waiting for the person's review. */
export interface ContextDraft {
  id: string;
  project: { name: string; root: string; commit: string | null; branch: string | null; dirty: boolean; files: number; truncated: boolean };
  selection: "librarian" | "keyword";
  fallbackReason?: string;
  summary: string;
  items: PackItem[];
  notIncluded: { path: string; reason: string }[];
  agentNotes: { enabled: boolean; files: { path: string; bytes: number }[] };
  budgetKb: number;
  assets?: { enabled: boolean; maxFiles: number; fileMb: number; totalMb: number };
}

/** A project folder added to Consilium: chats are grouped by it, and it has its own librarian. */
export interface Space {
  id: string;
  name: string;
  path: string;
  selection: "librarian" | "keyword";
  budgetKb: number;
  assets: boolean;
  agentNotes: boolean;
  createdAt: string;
}

export interface SpacesInfo {
  spaces: Space[];
  budgets: number[];
  assetLimits: { files: number; fileMb: number; totalMb: number };
}

export interface ReviewItem {
  path: string;
  lines?: { from: number; to: number };
  reason?: string;
}


export interface EvalQuestion {
  id: string;
  question: string;
  answer: string;
  check: "exact" | "number" | "judge";
  tolerance: number;
}

/** What to compare: a panel, or one agent answering without a consilium. */
export type EvalChoice = { panel: string } | { agent: ProviderId };

export interface EvalColumn {
  id: string;
  kind: "panel" | "agent";
  name: string;
  providers: ProviderId[];
}

export interface EvalCell {
  column: string;
  question: string;
  status: "pending" | "running" | "correct" | "wrong" | "failed";
  /** The consilium behind a panel's answer. */
  sessionId?: string;
  answer?: string;
  /** A single agent's whole answer. */
  text?: string;
  reason?: string;
  /** Provider that judged; absent when code compared the answers. */
  judge?: ProviderId;
  model?: string;
  dropped?: number;
  error?: string;
}

export interface EvalScore {
  column: string;
  correct: number;
  graded: number;
  failed: number;
  accuracy: number | null;
  avgMs: number | null;
  tokens: number;
  limits: { provider: ProviderId; points: number }[];
  dropped: number;
}

export interface EvalRun {
  id: string;
  set: { id: string; name: string; language: string };
  questions: EvalQuestion[];
  columns: EvalColumn[];
  cells: EvalCell[];
  status: "running" | "pausing" | "paused" | "done";
  pauseReason?: "person" | "limit" | "errors" | "interrupted";
  startedAt: string;
  activeMs: number;
  scores: EvalScore[];
  remainingMs: number;
}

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

export interface EvalInfo {
  sets: { id: string; name: string; language: string; questions: EvalQuestion[] }[];
  runs: EvalSummary[];
  active: string | null;
}

export interface EvalForecast {
  runs: number;
  ms: number;
  columns: { id: string; ms: number }[];
  limits: { provider: ProviderId; percent: number | null }[];
  basedOn: number;
}
