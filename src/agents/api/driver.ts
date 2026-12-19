import type { AgentErrorKind, AgentEvent } from "../acp-agent.js";
import type { ToolOutcome } from "./files.js";

/** What a provider driver gets for one turn. */
export interface TurnContext {
  signal: AbortSignal;
  emit(e: AgentEvent): void;
  runTool(name: string, input: unknown): Promise<ToolOutcome>;
}

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
}

/**
 * One provider's API conversation. The driver keeps the history between turns, so a
 * consilium seat remembers its own earlier answers exactly as an ACP session does.
 */
export interface ApiDriver {
  readonly model: string;
  turn(prompt: string, ctx: TurnContext): Promise<{ text: string; usage: TokenUsage }>;
  /** Items in the kept history; with `rollback`, a failed turn leaves no half-finished exchange. */
  readonly historyLength: number;
  rollback(length: number): void;
}

/** Most tool rounds one turn may take before Consilium stops it. */
export const MAX_TOOL_ROUNDS = 40;

/** Shared instructions for every API seat (the CLIs bring their own system prompts). */
export const API_SYSTEM_PROMPT = [
  "You take part in a consilium: several AI agents answer the same question independently, critique each other's positions, and a moderator writes the final report.",
  "Your working folder is the consilium session folder; the user's materials are in materials/. Read them with list_files, read_file and search_files. These tools are read-only and limited to that folder.",
  "Use web search (and page fetching where available) to check current facts and cite the sources you rely on.",
  "Follow the format and language that each message asks for.",
].join("\n");

export class ApiTurnError extends Error {
  constructor(
    readonly kind: AgentErrorKind,
    message: string,
  ) {
    super(message);
  }
}

/** Maps an SDK error (Anthropic, OpenAI and Google all carry an HTTP `status`) to a consilium error kind. */
export function classifyApiError(err: unknown): { kind: AgentErrorKind; message: string } {
  if (err instanceof ApiTurnError) return { kind: err.kind, message: err.message };
  const e = err as { status?: unknown; code?: unknown; name?: unknown; message?: unknown };
  const message = typeof e?.message === "string" ? e.message : String(err);
  const status = typeof e?.status === "number" ? e.status : undefined;
  if (e?.name === "AbortError" || /abort/i.test(String(e?.name ?? ""))) return { kind: "cancelled", message };
  if (status === 401 || status === 403) return { kind: "auth", message: `API key rejected (${status}): ${message}` };
  if (status === 429 || /quota|rate.?limit|resource.?exhausted|insufficient_quota/i.test(message)) return { kind: "rate_limit", message };
  if (status === 529 || status === 503 || /overloaded/i.test(message)) return { kind: "rate_limit", message };
  if (/api key|invalid.?key|unauthori[sz]ed/i.test(message)) return { kind: "auth", message };
  return { kind: "unknown", message };
}
