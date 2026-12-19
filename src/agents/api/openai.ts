import OpenAI from "openai";
import { FILE_TOOLS } from "./files.js";
import { API_SYSTEM_PROMPT, ApiTurnError, MAX_TOOL_ROUNDS, type ApiDriver, type TokenUsage, type TurnContext } from "./driver.js";

export const GPT_API_DEFAULT_MODEL = "gpt-6.2-astra";

/** Reasoning models take `reasoning.effort`; older chat models reject it. */
const REASONING = /^(gpt-5|gpt-6|o\d)/;

type InputItem = OpenAI.Responses.ResponseInputItem;

/**
 * GPT over the Responses API with the hosted web search tool and the read-only file tools.
 * Nothing is stored on OpenAI's side (`store: false`): the history, including encrypted
 * reasoning items, is kept here and replayed each request.
 */
export class OpenAIDriver implements ApiDriver {
  private readonly client: OpenAI;
  private readonly input: InputItem[] = [];

  constructor(
    apiKey: string,
    readonly model: string = GPT_API_DEFAULT_MODEL,
    client?: OpenAI,
  ) {
    this.client = client ?? new OpenAI({ apiKey, maxRetries: 2 });
  }

  async turn(prompt: string, ctx: TurnContext): Promise<{ text: string; usage: TokenUsage }> {
    this.input.push({ role: "user", content: prompt });
    const usage: TokenUsage = { inputTokens: 0, outputTokens: 0 };
    const reasoning = REASONING.test(this.model);
    const tools: OpenAI.Responses.Tool[] = [
      { type: "web_search" },
      ...FILE_TOOLS.map((t): OpenAI.Responses.FunctionTool => ({ type: "function", name: t.name, description: t.description, parameters: t.parameters, strict: false })),
    ];
    for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
      const stream = this.client.responses.stream(
        {
          model: this.model,
          instructions: API_SYSTEM_PROMPT,
          input: this.input,
          tools,
          store: false,
          ...(reasoning ? { reasoning: { effort: "high" as const }, include: ["reasoning.encrypted_content" as const] } : {}),
        },
        { signal: ctx.signal },
      );
      stream.on("response.output_text.delta", (e) => ctx.emit({ type: "text", text: e.delta }));
      const res = await stream.finalResponse();
      usage.inputTokens += res.usage?.input_tokens ?? 0;
      usage.outputTokens += res.usage?.output_tokens ?? 0;
      if (res.status === "incomplete") throw new ApiTurnError("unknown", `response incomplete: ${res.incomplete_details?.reason ?? "unknown reason"}`);
      if (res.error) throw new ApiTurnError("unknown", res.error.message);
      this.input.push(...(res.output as InputItem[]));

      const calls: OpenAI.Responses.ResponseFunctionToolCall[] = [];
      for (const item of res.output) {
        if (item.type === "web_search_call") {
          const action = (item as { action?: { type?: string; query?: string; url?: string } }).action;
          const title = action?.type === "open_page" ? `Open ${action.url ?? ""}` : `Web search: ${action?.query ?? ""}`;
          ctx.emit({ type: "tool_call", id: item.id, title, kind: action?.type === "open_page" ? "fetch" : "search", status: item.status });
        }
        if (item.type === "function_call") calls.push(item);
      }
      if (calls.length === 0) return { text: res.output_text, usage };
      const outputs = await Promise.all(
        calls.map(async (c): Promise<InputItem> => {
          let args: unknown;
          try {
            args = JSON.parse(c.arguments);
          } catch {
            return { type: "function_call_output", call_id: c.call_id, output: "Invalid JSON arguments." };
          }
          const r = await ctx.runTool(c.name, args);
          return { type: "function_call_output", call_id: c.call_id, output: r.output };
        }),
      );
      this.input.push(...outputs);
    }
    throw new ApiTurnError("unknown", `stopped after ${MAX_TOOL_ROUNDS} tool rounds`);
  }

  /** Drops everything after `length` items: a failed turn leaves no half-finished history. */
  rollback(length: number): void {
    this.input.length = length;
  }

  get historyLength(): number {
    return this.input.length;
  }
}
