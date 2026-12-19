import { GoogleGenAI, type Content, type FunctionDeclaration, type Part } from "@google/genai";
import { FILE_TOOLS } from "./files.js";
import { API_SYSTEM_PROMPT, ApiTurnError, MAX_TOOL_ROUNDS, type ApiDriver, type TokenUsage, type TurnContext } from "./driver.js";

export const GEMINI_API_DEFAULT_MODEL = "gemini-3.1-pro-preview";

/**
 * Gemini over the Gemini API (`generateContent`): Google Search grounding and URL context
 * combined with the read-only file tools (tool combination, Gemini 3 and later). The model's
 * content, thought signatures included, is replayed unchanged on every request.
 */
export class GeminiDriver implements ApiDriver {
  private readonly ai: GoogleGenAI;
  private readonly contents: Content[] = [];

  constructor(
    apiKey: string,
    readonly model: string = GEMINI_API_DEFAULT_MODEL,
    ai?: GoogleGenAI,
  ) {
    this.ai = ai ?? new GoogleGenAI({ apiKey });
  }

  async turn(prompt: string, ctx: TurnContext): Promise<{ text: string; usage: TokenUsage }> {
    this.contents.push({ role: "user", parts: [{ text: prompt }] });
    const usage: TokenUsage = { inputTokens: 0, outputTokens: 0 };
    const functionDeclarations: FunctionDeclaration[] = FILE_TOOLS.map((t) => ({ name: t.name, description: t.description, parametersJsonSchema: t.parameters }));
    for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
      const res = await this.ai.models.generateContent({
        model: this.model,
        contents: this.contents,
        config: {
          systemInstruction: API_SYSTEM_PROMPT,
          tools: [{ googleSearch: {} }, { urlContext: {} }, { functionDeclarations }],
          toolConfig: { includeServerSideToolInvocations: true },
          abortSignal: ctx.signal,
        },
      });
      usage.inputTokens += res.usageMetadata?.promptTokenCount ?? 0;
      usage.outputTokens += (res.usageMetadata?.candidatesTokenCount ?? 0) + (res.usageMetadata?.thoughtsTokenCount ?? 0);
      const candidate = res.candidates?.[0];
      if (!candidate?.content) {
        const reason = candidate?.finishReason ?? res.promptFeedback?.blockReason ?? "no content";
        throw new ApiTurnError("unknown", `Gemini returned no answer (${reason})`);
      }
      this.contents.push(candidate.content);

      for (const q of candidate.groundingMetadata?.webSearchQueries ?? []) {
        ctx.emit({ type: "tool_call", id: `search-${round}-${q}`, title: `Web search: ${q}`, kind: "search", status: "completed" });
      }

      const calls = (candidate.content.parts ?? []).filter((p): p is Part & { functionCall: NonNullable<Part["functionCall"]> } => !!p.functionCall);
      if (calls.length === 0) {
        const text = (candidate.content.parts ?? []).flatMap((p) => (p.text && !p.thought ? [p.text] : [])).join("");
        if (text) ctx.emit({ type: "text", text });
        if (candidate.finishReason === "MAX_TOKENS") throw new ApiTurnError("unknown", "the answer hit the output limit");
        return { text, usage };
      }
      const parts = await Promise.all(
        calls.map(async (c): Promise<Part> => {
          const r = await ctx.runTool(c.functionCall.name ?? "", c.functionCall.args ?? {});
          return { functionResponse: { id: c.functionCall.id, name: c.functionCall.name, response: r.isError ? { error: r.output } : { output: r.output } } };
        }),
      );
      this.contents.push({ role: "user", parts });
    }
    throw new ApiTurnError("unknown", `stopped after ${MAX_TOOL_ROUNDS} tool rounds`);
  }

  rollback(length: number): void {
    this.contents.length = length;
  }

  get historyLength(): number {
    return this.contents.length;
  }
}
