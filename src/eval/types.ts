import { z } from "zod";
import type { TurnTokens } from "../agents/acp-agent.js";
import { ProviderIdSchema, type Depth, type EvalQuestion } from "../config/schema.js";
import type { LimitSpend } from "../server/usage.js";

/** What a person picks to compare: a panel preset, or one agent answering without a consilium. */
export const ColumnChoiceSchema = z.union([z.object({ panel: z.string().min(1).max(200) }), z.object({ agent: ProviderIdSchema, model: z.string().trim().min(1).max(200).optional() })]);
export type ColumnChoice = z.infer<typeof ColumnChoiceSchema>;

export interface EvalColumn {
  id: string;
  kind: "panel" | "agent";
  name: string;
  /** Panel preset id. */
  panel?: string;
  /** Providers of the participants, or the single agent's. */
  providers: string[];
  model?: string;
  /** Forecast length of one run. */
  expectedMs: number;
}

export type CellStatus = "pending" | "running" | "correct" | "wrong" | "failed";

export interface EvalCell {
  column: string;
  question: string;
  status: CellStatus;
  sessionId?: string;
  /** What was graded: the final answer line, or the short answer. */
  answer?: string;
  /** A single agent's whole answer; a panel's is in its session. */
  text?: string;
  /** The judge's explanation. */
  reason?: string;
  /** Checklist verdict: which `must` points were covered and which `must_not` errors were made. */
  must?: boolean[];
  must_not?: boolean[];
  /** Provider of the agent that judged; absent when code compared the answers. */
  judge?: string;
  model?: string;
  durationMs?: number;
  tokens?: TurnTokens;
  limits?: LimitSpend[];
  /** Participants that dropped out of the consilium. */
  dropped?: number;
  error?: string;
}

/** `limit`: a subscription limit ran out; `errors`: several runs in a row failed; `interrupted`: the app closed. */
export type PauseReason = "person" | "limit" | "errors" | "interrupted";

export interface EvalRun {
  id: string;
  set: { id: string; name: string; language: string };
  /** Depth of the panels; absent in runs saved before it could be chosen, which were "fast". */
  depth?: Depth;
  questions: EvalQuestion[];
  columns: EvalColumn[];
  cells: EvalCell[];
  status: "running" | "pausing" | "paused" | "done";
  pauseReason?: PauseReason;
  startedAt: string;
  finishedAt?: string;
  /** Time spent working, without the pauses. */
  activeMs: number;
}

export interface ColumnScore {
  column: string;
  correct: number;
  graded: number;
  failed: number;
  /** 0..100; null while nothing is graded. */
  accuracy: number | null;
  avgMs: number | null;
  tokens: number;
  /** Points of the 5-hour window per provider; measured for panels only. */
  limits: { provider: string; points: number }[];
  dropped: number;
}

export interface Forecast {
  runs: number;
  ms: number;
  columns: { id: string; ms: number }[];
  /** Share of the 5-hour window; null where past sessions tell nothing. */
  limits: { provider: string; percent: number | null }[];
  /** How many past consiliums it is based on. */
  basedOn: number;
}
