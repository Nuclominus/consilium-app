import { describe, expect, it } from "vitest";
import { PanelSchema, RoleSchema } from "../src/config/schema.js";
import { runConsilium } from "../src/orchestrator/orchestrator.js";
import { critiquePrompt, moderatorCheckPrompt, resumePreamble, synthesisPrompt, type PeerPosition } from "../src/prompts/builder.js";
import { parseModeratorCheck, parsePosition, PositionSchema } from "../src/prompts/position.js";
import { fakeFactory, position } from "./fakes/fake-agent.js";

const peer = (extra: Record<string, unknown> = {}): PeerPosition => ({ label: "B", roleTitle: "Skeptic", text: "", position: PositionSchema.parse({ thesis: "Wait", arguments: ["cost"], confidence: 0.83, ...extra }) });
const critique = (extra: Partial<Parameters<typeof critiquePrompt>[0]> = {}) => critiquePrompt({ round: 1, peers: [peer()], language: "auto", ...extra });

describe("critique prompt", () => {
  it("allows no disagreement and asks only for the ones that matter", () => {
    expect(critique()).toContain("disagree_with may be an empty list");
    expect(critique()).toContain("would change the conclusion, a key fact or a recommendation");
  });

  it("does not count agreement as evidence", () => {
    expect(critique()).toContain("Agreement of others is not evidence");
  });

  it("hides the confidence of the others, but not the participant's own or the moderator's view", () => {
    expect(critique()).not.toContain("0.83");
    const role = RoleSchema.parse({ id: "skeptic", title: "Skeptic", prompt: "Doubt." });
    expect(resumePreamble({ question: "Q", role, seat: { label: "B", roleTitle: "Skeptic" }, materials: [], language: "auto", afterRound: 0, own: peer() })).toContain("Confidence: 0.83");
    expect(moderatorCheckPrompt({ question: "Q", round: 1, seats: [peer()], language: "auto" })).toContain("Confidence: 0.83");
  });

  it("asks for withdrawn arguments and shows them to the others", () => {
    expect(critique()).toContain('"withdrawn"');
    expect(critique({ peers: [peer({ withdrawn: ["the licence fee: it was the old price"] })] })).toContain("Withdrawn: the licence fee: it was the old price");
    expect(critique()).not.toContain("Withdrawn:");
  });

  it("accepts a position saved before withdrawn arguments existed", () => {
    const saved = JSON.parse('{"thesis": "Wait", "arguments": [], "sources": [], "confidence": 0.5, "open_questions": [], "agree_with": [], "disagree_with": []}') as PeerPosition["position"];
    expect(critique({ peers: [{ ...peer(), position: saved }] })).toContain("Thesis: Wait");
  });

  it("names the moderator's focus only when there is one", () => {
    expect(critique({ focus: ["Does the free plan cover 200 jobs?"] })).toContain("- Does the free plan cover 200 jobs?");
    expect(critique()).not.toContain("The moderator asks");
  });
});

describe("answers", () => {
  it("reads withdrawn arguments and the moderator's focus, which older answers do not have", () => {
    expect(parsePosition(position("x"))!.withdrawn).toBeUndefined();
    expect(parsePosition(position("x", { withdrawn: ["a"] }))!.withdrawn).toEqual(["a"]);
    expect(parseModeratorCheck('```json\n{"continue": true, "reason": "r"}\n```')).toEqual({ continue: true, reason: "r", focus: [] });
  });

  it("keeps the moderator's decision when its focus is malformed", () => {
    expect(parseModeratorCheck('```json\n{"continue": false, "reason": "r", "focus": "none"}\n```')).toEqual({ continue: false, reason: "r", focus: [] });
  });
});

describe("moderator prompts", () => {
  it("continues only for a disagreement that another round can settle", () => {
    const p = moderatorCheckPrompt({ question: "Q", round: 1, seats: [peer()], language: "auto" });
    expect(p).toContain('"focus"');
    expect(p).toContain("Continue only if an open disagreement could change the answer");
    expect(p).not.toContain("unchecked");
  });

  it("cross-checks the report against the discussion and keeps the arguments it set aside", () => {
    const p = synthesisPrompt({ question: "Q", rounds: [], dropped: [], language: "auto", userNotes: [] });
    expect(p).toContain("Before you write, check your draft against the discussion");
    expect(p).toContain("set aside");
  });

  it("checks every attributed view against its author's own words", () => {
    const p = synthesisPrompt({ question: "Q", rounds: [], dropped: [], language: "auto", userNotes: [] });
    expect(p).toContain("not in what the others say about it");
    expect(p).toContain("If several participants raised it, name all of them");
  });

  it("sets a target length, except after Deep Research", () => {
    const view = { question: "Q", rounds: [], dropped: [], language: "auto", userNotes: [] };
    expect(synthesisPrompt(view)).toContain("about 1,100 words");
    expect(synthesisPrompt({ ...view, dossiers: [{ label: "A", roleTitle: "Analyst", text: "D" }] })).not.toContain("about 1,100 words");
  });

  it("marks what the moderator adds on its own", () => {
    expect(synthesisPrompt({ question: "Q", rounds: [], dropped: [], language: "auto", userNotes: [] })).toContain('"(moderator, not discussed)"');
  });
});

describe("focus of the next round", () => {
  const panel = PanelSchema.parse({ name: "T", rounds: { critique: 2, early_stop: true }, moderator: { provider: "claude" }, participants: [{ id: "a", provider: "claude", role: "analyst" }, { id: "b", provider: "gemini", role: "analyst" }] });
  const roles = new Map([["analyst", RoleSchema.parse({ id: "analyst", title: "Analyst", prompt: "Analyse." })]]);

  it("goes from the moderator's check to every participant's next critique", async () => {
    const f = fakeFactory({ moderator: (p) => (p.includes('"continue"') ? '```json\n{"continue": true, "reason": "r", "focus": ["Is the price per seat?"]}\n```' : "## Short answer\nR") });
    await runConsilium({ question: "Q", roles, materials: [], workdir: "/tmp/x", retryDelaysMs: [0, 0, 0], panel, createAgent: f.factory });
    for (const id of ["a", "b"]) {
      const [, first, second] = f.agents.get(id)!.prompts;
      expect(first).not.toContain("Is the price per seat?");
      expect(second).toContain("Is the price per seat?");
    }
  });
});
