import { describe, expect, it } from "vitest";
import { turnTokens } from "../src/agents/acp-agent.js";
import { tokensUsed } from "../src/server/usage.js";
import type { ConsiliumResult } from "../src/orchestrator/orchestrator.js";

describe("turnTokens", () => {
  it("sums Claude's per-model usage, background calls included", () => {
    // Shape from claude-agent-acp 0.118.1.
    const r = {
      stopReason: "end_turn",
      usage: { inputTokens: 2, outputTokens: 4, cachedReadTokens: 0, cachedWriteTokens: 28941, totalTokens: 28947 },
      _meta: {
        quota: {
          model_usage: [
            { model: "claude-haiku-5-5", token_count: { totalTokens: 1221, inputTokens: 1206, cachedInputTokens: 0, cachedWriteTokens: 0, outputTokens: 15, reasoningOutputTokens: 0 } },
            { model: "claude-opus-5-5", token_count: { totalTokens: 28947, inputTokens: 2, cachedInputTokens: 0, cachedWriteTokens: 28941, outputTokens: 4, reasoningOutputTokens: 0 } },
          ],
        },
      },
    };
    expect(turnTokens(r)).toEqual({ input: 1208, output: 19, cachedRead: 0, cachedWrite: 28941 });
  });

  it("reads plain usage with thought tokens (agy) and codex's cache key names", () => {
    expect(turnTokens({ stopReason: "end_turn", usage: { inputTokens: 2352, outputTokens: 43, cachedReadTokens: 16822, cachedWriteTokens: 0, thoughtTokens: 37, totalTokens: 19217 } })).toEqual({
      input: 2352,
      output: 43,
      cachedRead: 16822,
      cachedWrite: 0,
      thought: 37,
    });
    const codex = { stopReason: "end_turn", usage: {}, _meta: { quota: { model_usage: [{ model: "gpt", token_count: { inputTokens: 22, cachedInputTokens: 11279, cacheWriteInputTokens: 0, outputTokens: 9 } }] } } };
    expect(turnTokens(codex)).toEqual({ input: 22, output: 9, cachedRead: 11279, cachedWrite: 0 });
  });

  it("returns null without usage", () => {
    expect(turnTokens({ stopReason: "end_turn" })).toBeNull();
    expect(turnTokens({ stopReason: "end_turn", usage: { inputTokens: "x" } })).toBeNull();
  });
});

describe("tokensUsed", () => {
  it("adds up every turn per provider, moderator included", () => {
    const turn = (seat: string, tokens?: object) => ({ round: 0, seat, kind: "position", prompt: "", text: "", ok: true, attempts: 1, durationMs: 1, events: [], ...(tokens ? { tokens } : {}) });
    const result = {
      seats: [
        { id: "a", provider: "claude" },
        { id: "b", provider: "gemini" },
      ],
      moderator: { provider: "claude", usedFallback: false },
      turns: [turn("a", { input: 10, output: 5, cachedRead: 100, cachedWrite: 0 }), turn("b", { input: 7, output: 3, cachedRead: 0, cachedWrite: 0, thought: 2 }), turn("moderator", { input: 1, output: 9, cachedRead: 50, cachedWrite: 4 }), turn("b")],
    } as unknown as ConsiliumResult;
    expect(tokensUsed(result)).toEqual([
      { provider: "claude", input: 11, output: 14, cachedRead: 150, cachedWrite: 4 },
      { provider: "gemini", input: 7, output: 3, cachedRead: 0, cachedWrite: 0, thought: 2 },
    ]);
  });
});
