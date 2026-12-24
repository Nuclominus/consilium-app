import type { AgentEvent, AgentTurnResult } from "./acp-agent.js";
import type { ConsiliumAgent } from "./agent.js";
import { AnthropicDriver, CLAUDE_API_DEFAULT_MODEL } from "./api/anthropic.js";
import { classifyApiError, type ApiDriver, type TokenUsage } from "./api/driver.js";
import { runFileTool } from "./api/files.js";
import { GEMINI_API_DEFAULT_MODEL, GeminiDriver } from "./api/gemini.js";
import { GPT_API_DEFAULT_MODEL, OpenAIDriver } from "./api/openai.js";
import type { ProviderId } from "./providers.js";

export const API_DEFAULT_MODELS: Record<ProviderId, string> = {
  claude: CLAUDE_API_DEFAULT_MODEL,
  gemini: GEMINI_API_DEFAULT_MODEL,
  gpt: GPT_API_DEFAULT_MODEL,
};

/**
 * Model ids each API accepts. A panel saved for subscriptions may name a CLI alias ("opus",
 * "gpt-5.5-codex/high"); such a name falls back to the API default instead of failing the run.
 */
const API_MODEL_ID: Record<ProviderId, RegExp> = {
  claude: /^claude-[a-z0-9.-]+$/,
  gemini: /^gemini-[a-z0-9.-]+$/,
  gpt: /^(gpt-|o\d|chatgpt-)[a-z0-9.-]*$/,
};

export function apiModelFor(provider: ProviderId, model?: string): string {
  return model && API_MODEL_ID[provider].test(model) ? model : API_DEFAULT_MODELS[provider];
}

export function createDriver(provider: ProviderId, apiKey: string, model?: string): ApiDriver {
  const m = apiModelFor(provider, model);
  if (provider === "claude") return new AnthropicDriver(apiKey, m);
  if (provider === "gemini") return new GeminiDriver(apiKey, m);
  return new OpenAIDriver(apiKey, m);
}

/**
 * A participant reached through the provider's API with the user's key, instead of the
 * vendor's CLI. Same contract as the ACP agent: one conversation for the whole consilium,
 * live text and tool events, read-only access to `readRoots` (the session folder).
 */
export class ApiAgent implements ConsiliumAgent {
  readonly transport = "api" as const;
  private readonly closed = new AbortController();
  /** Tokens spent across all turns, for the report and the usage page. */
  readonly usage: TokenUsage = { inputTokens: 0, outputTokens: 0 };

  constructor(
    readonly name: string,
    private readonly driver: ApiDriver,
    private readonly workdir: string,
    private readonly readRoots: string[] = [workdir],
  ) {}

  get model(): string {
    return this.driver.model;
  }

  async start(): Promise<void> {}

  async send(prompt: string, opts: { timeoutMs?: number; onEvent?: (e: AgentEvent) => void } = {}): Promise<AgentTurnResult> {
    const started = Date.now();
    const events: AgentEvent[] = [];
    const emit = (e: AgentEvent) => {
      events.push(e);
      opts.onEvent?.(e);
    };
    const timeoutMs = opts.timeoutMs ?? 300_000;
    const abort = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      abort.abort();
    }, timeoutMs);
    const signal = AbortSignal.any([abort.signal, this.closed.signal]);
    const before = this.driver.historyLength;
    let tool = 0;
    try {
      signal.throwIfAborted();
      const { text, usage } = await this.driver.turn(prompt, {
        signal,
        emit,
        runTool: async (name, input) => {
          const id = `${this.name}-file-${tool++}`;
          const r = await runFileTool(name, input, this.workdir, this.readRoots);
          emit({ type: "tool_call", id, title: r.title, kind: r.kind, status: r.isError ? "failed" : "completed" });
          return r;
        },
      });
      this.usage.inputTokens += usage.inputTokens;
      this.usage.outputTokens += usage.outputTokens;
      emit({ type: "other", update: "usage", data: usage });
      return { ok: true, text, stopReason: "end_turn", events, durationMs: Date.now() - started };
    } catch (err) {
      this.driver.rollback(before);
      const error = this.closed.signal.aborted ? { kind: "cancelled" as const, message: "the agent was closed" } : timedOut ? { kind: "timeout" as const, message: `no response within ${timeoutMs} ms` } : classifyApiError(err);
      return { ok: false, text: "", events, durationMs: Date.now() - started, error };
    } finally {
      clearTimeout(timer);
    }
  }

  /** Ends the request in flight: the person pays for every token it would still write. */
  async close(): Promise<void> {
    this.closed.abort();
  }
}
