import { describe, expect, it } from "vitest";
import { visibleModels } from "../src/setup/setup.js";

const models = [
  { id: "gemini-4-carbon", name: "Gemini 4 Carbon" },
  { id: "gemini-pro-orchestrator-neon", name: "Orchestrator (Neon)" },
  { id: "gemini-pro-orchestrator", name: "Orchestrator (Carbon)" },
  { id: "gemini-pro-orchestrator-argon", name: "Orchestrator (Argon)" },
  { id: "claude-opus-5-5", name: "Claude Opus 5.5" },
];

describe("visibleModels", () => {
  it("hides agy orchestrator models for Gemini", () => {
    expect(visibleModels("gemini", models, "gemini-4-carbon").map((m) => m.id)).toEqual(["gemini-4-carbon", "claude-opus-5-5"]);
  });

  it("keeps the current model even if it is an orchestrator", () => {
    expect(visibleModels("gemini", models, "gemini-pro-orchestrator").map((m) => m.id)).toContain("gemini-pro-orchestrator");
  });

  it("leaves other providers alone", () => {
    expect(visibleModels("claude", models, null)).toHaveLength(models.length);
  });
});
