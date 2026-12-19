import Anthropic from "@anthropic-ai/sdk";
import { FILE_TOOLS } from "./files.js";
import { API_SYSTEM_PROMPT, ApiTurnError, MAX_TOOL_ROUNDS, type ApiDriver, type TokenUsage, type TurnContext } from "./driver.js";

export const CLAUDE_API_DEFAULT_MODEL = "claude-opus-5-5";

/** Models that refuse in classifier categories and accept the server-side fallback beta. */
const FALLBACK_MODELS = /^claude-(fable-5-2|fable-5-1|opus-5-5|opus-5|sonnet-5-5)$/;
/** Models older than Claude 4.6: basic web tool variants, no effort setting. */
const LEGACY = /^claude-(3|.*-4-[0-5](-|$)|.*-4-2025)/;

/**
 * Claude over the Messages API: streaming, adaptive thinking (the model default), server-side
 * web search and web fetch, and the read-only file tools run here.
 */
export class AnthropicDriver implements ApiDriver {
  private readonly client: Anthropic;
  private readonly messages: Anthropic.Beta.BetaMessageParam[] = [];

  constructor(
    apiKey: string,
    readonly model: string = CLAUDE_API_DEFAULT_MODEL,
    client?: Anthropic,
  ) {
    this.client = client ?? new Anthropic({ apiKey, maxRetries: 2 });
  }

  private tools(): Anthropic.Beta.BetaToolUnion[] {
    const legacy = LEGACY.test(this.model);
    const web: Anthropic.Beta.BetaToolUnion[] = legacy
      ? [
          { type: "web_search_20250305", name: "web_search", max_uses: 8 },
          { type: "web_fetch_20250910", name: "web_fetch", max_uses: 8 },
        ]
      : [
          { type: "web_search_20260318", name: "web_search", max_uses: 8 },
          { type: "web_fetch_20260318", name: "web_fetch", max_uses: 8 },
        ];
    const files: Anthropic.Beta.BetaTool[] = FILE_TOOLS.map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters, strict: true }));
    return [...web, ...files];
  }

  async turn(prompt: string, ctx: TurnContext): Promise<{ text: string; usage: TokenUsage }> {
    this.messages.push({ role: "user", content: prompt });
    const usage: TokenUsage = { inputTokens: 0, outputTokens: 0 };
    const fallback = FALLBACK_MODELS.test(this.model);
    for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
      const stream = this.client.beta.messages.stream(
        {
          model: this.model,
          max_tokens: 64_000,
          system: [{ type: "text", text: API_SYSTEM_PROMPT, cache_control: { type: "ephemeral" } }],
          messages: this.messages,
          tools: this.tools(),
          cache_control: { type: "ephemeral" },
          ...(LEGACY.test(this.model) ? {} : { output_config: { effort: "high" as const } }),
          ...(fallback ? { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" as const } : {}),
        },
        { signal: ctx.signal },
      );
      stream.on("text", (delta) => ctx.emit({ type: "text", text: delta }));
      const msg = await stream.finalMessage();
      usage.inputTokens += msg.usage.input_tokens + (msg.usage.cache_read_input_tokens ?? 0) + (msg.usage.cache_creation_input_tokens ?? 0);
      usage.outputTokens += msg.usage.output_tokens;
      // Keep the whole content (thinking, server tool blocks): later requests replay it unchanged.
      this.messages.push({ role: "assistant", content: msg.content });

      for (const block of msg.content) {
        if (block.type === "server_tool_use") {
          const input = block.input as { query?: string; url?: string };
          const title = block.name === "web_search" ? `Web search: ${input.query ?? ""}` : `Fetch ${input.url ?? ""}`;
          ctx.emit({ type: "tool_call", id: block.id, title, kind: block.name === "web_search" ? "search" : "fetch", status: "completed" });
        }
      }

      if (msg.stop_reason === "refusal") throw new ApiTurnError("unknown", `Claude declined this turn${msg.stop_details?.category ? ` (${msg.stop_details.category})` : ""}`);
      if (msg.stop_reason === "pause_turn") continue;
      if (msg.stop_reason === "tool_use") {
        const calls = msg.content.filter((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === "tool_use");
        const results = await Promise.all(
          calls.map(async (c): Promise<Anthropic.Beta.BetaToolResultBlockParam> => {
            const r = await ctx.runTool(c.name, c.input);
            return { type: "tool_result", tool_use_id: c.id, content: r.output, ...(r.isError ? { is_error: true } : {}) };
          }),
        );
        this.messages.push({ role: "user", content: results });
        continue;
      }
      if (msg.stop_reason === "max_tokens") throw new ApiTurnError("unknown", "the answer hit the output limit");
      const text = msg.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("");
      return { text, usage };
    }
    throw new ApiTurnError("unknown", `stopped after ${MAX_TOOL_ROUNDS} tool rounds`);
  }

  rollback(length: number): void {
    this.messages.length = length;
  }

  get historyLength(): number {
    return this.messages.length;
  }
}
