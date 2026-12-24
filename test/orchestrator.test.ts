import { describe, expect, it } from "vitest";
import type { Panel, Role } from "../src/config/schema.js";
import { PanelSchema } from "../src/config/schema.js";
import { runConsilium, StopControl, type ProgressEvent } from "../src/orchestrator/orchestrator.js";
import { fakeFactory, position } from "./fakes/fake-agent.js";

const roles = new Map<string, Role>([
  ["analyst", { id: "analyst", title: "Аналітик", prompt: "Analyse." }],
  ["skeptic", { id: "skeptic", title: "Скептик", prompt: "Doubt." }],
  ["pragmatist", { id: "pragmatist", title: "Прагматик", prompt: "Be practical." }],
]);

function panel(over: Partial<Panel> = {}): Panel {
  return PanelSchema.parse({
    name: "test",
    moderator: { provider: "claude", fallback: "gemini" },
    participants: [
      { id: "a", provider: "claude", role: "analyst" },
      { id: "b", provider: "gemini", role: "skeptic" },
      { id: "c", provider: "gemini", role: "pragmatist" },
    ],
    ...over,
  });
}

const base = { question: "Should we do X?", roles, materials: [], workdir: "/tmp/x", retryDelaysMs: [0, 0, 0] };

describe("runConsilium", () => {
  it("gives the moderator the consensus score when it decides whether to go on", async () => {
    const f = fakeFactory();
    await runConsilium({ ...base, panel: panel({ rounds: { critique: 2, early_stop: true } }), createAgent: f.factory });
    const check = f.agents.get("moderator")!.prompts.find((p) => p.includes('"continue"'));
    expect(check).toMatch(/Consensus score after this round: \d\.\d\d \(average confidence \d\.\d\d, \d of 3 participants changed their conclusion(, \d only refined it)?\)/);
  });

  it("gives every participant its role as standing instructions, not the moderator", async () => {
    const f = fakeFactory();
    await runConsilium({ ...base, panel: panel({ rounds: { critique: 1, early_stop: false } }), createAgent: f.factory });
    const byName = new Map(f.requests.map((r) => [r.name, r.instructions]));
    expect(byName.get("a")).toMatch(/Your role for the whole consilium: Аналітик\.\nAnalyse\./);
    expect(byName.get("b")).toMatch(/Скептик/);
    expect(byName.get("moderator")).toBeUndefined();
  });

  it("runs round 0, N critique rounds and a synthesis", async () => {
    const f = fakeFactory();
    const events: ProgressEvent[] = [];
    const r = await runConsilium({ ...base, panel: panel(), createAgent: f.factory, onProgress: (e) => events.push(e) });
    expect(r.rounds.map((x) => x.round)).toEqual([0, 1, 2]);
    expect(r.report).toContain("Report by moderator");
    expect(r.dropped).toEqual([]);
    expect(Object.keys(r.rounds[0]!.positions).sort()).toEqual(["a", "b", "c"]);
    // every agent closed
    expect([...f.agents.values()].every((a) => a.closed)).toBe(true);
    expect(events.at(-1)).toEqual({ type: "done" });
  });

  it("records the model each agent reports, at start or with its first answer", async () => {
    const f = fakeFactory({
      a: (_p, turn) => {
        f.agents.get("a")!.model = "claude-opus-5-5";
        return position(`a ${turn}`);
      },
      moderator: (p) => {
        f.agents.get("moderator")!.model = "claude-opus-5-5";
        return p.includes('"continue"') ? '```json\n{"continue": true, "reason": "r"}\n```' : "## Short answer\nText.";
      },
    });
    const events: ProgressEvent[] = [];
    const createAgent: typeof f.factory = async (req) => {
      const agent = await f.factory(req);
      if (req.name === "b") f.agents.get("b")!.model = "gemini-4-neon";
      return agent;
    };
    const r = await runConsilium({ ...base, panel: panel(), createAgent, onProgress: (e) => events.push(e) });
    expect(r.seats.map((s) => [s.model, s.usedModel])).toEqual([[undefined, "claude-opus-5-5"], [undefined, "gemini-4-neon"], [undefined, undefined]]);
    expect(r.moderator.usedModel).toBe("claude-opus-5-5");
    // Once per agent, not on every turn.
    expect(events.filter((e) => e.type === "model")).toHaveLength(3);
  });

  it("does not give the fallback moderator the first moderator's model", async () => {
    const f = fakeFactory({
      moderator: () => {
        f.agents.get("moderator")!.model = "claude-opus-5-5";
        return { error: { kind: "auth", message: "expired" } };
      },
    });
    const r = await runConsilium({ ...base, panel: panel(), createAgent: f.factory });
    expect(r.moderator).toEqual({ provider: "gemini", model: undefined, usedFallback: true });
  });

  it("anonymizes peers in critique prompts", async () => {
    const f = fakeFactory();
    await runConsilium({ ...base, panel: panel({ rounds: { critique: 1, early_stop: false } }), createAgent: f.factory });
    const critique = f.agents.get("a")!.prompts[1]!;
    expect(critique).toContain("Participant B (role: Скептик)");
    expect(critique).toContain("Participant C (role: Прагматик)");
    expect(critique).not.toContain("Participant A (role");
    expect(critique).not.toMatch(/gemini|claude/i);
  });

  it("passes the question, role and language rule in the opening prompt", async () => {
    const f = fakeFactory();
    await runConsilium({ ...base, panel: panel({ rounds: { critique: 0, early_stop: false } }), createAgent: f.factory });
    const opening = f.agents.get("b")!.prompts[0]!;
    expect(opening).toContain("Should we do X?");
    expect(opening).toContain("You are Participant B. Your role: Скептик.");
    expect(opening).toContain("same language as the question");
  });

  it("asks the moderator check to answer in the question's language", async () => {
    const f = fakeFactory({
      moderator: (p) => (p.includes('"continue"') ? '```json\n{"continue": false, "reason": "consensus"}\n```' : "Final report"),
    });
    await runConsilium({ ...base, panel: panel({ rounds: { critique: 2, early_stop: true } }), createAgent: f.factory });
    const check = f.agents.get("moderator")!.prompts.find((p) => p.includes('"continue"'))!;
    expect(check).toContain("same language as the question");
    expect(check).toContain("including every text value inside the JSON block");
  });

  it("stops early when the moderator says so", async () => {
    const f = fakeFactory({
      moderator: (p) => (p.includes('"continue"') ? '```json\n{"continue": false, "reason": "consensus"}\n```' : "Final report"),
    });
    const r = await runConsilium({ ...base, panel: panel({ rounds: { critique: 3, early_stop: true } }), createAgent: f.factory });
    expect(r.rounds.map((x) => x.round)).toEqual([0, 1]);
    expect(r.stoppedEarly).toEqual({ afterRound: 1, reason: "consensus" });
  });

  it("retries rate limits and then drops the agent", async () => {
    const f = fakeFactory({ c: () => ({ error: { kind: "rate_limit", message: "429" } }) });
    const events: ProgressEvent[] = [];
    const r = await runConsilium({ ...base, panel: panel({ rounds: { critique: 1, early_stop: false } }), createAgent: f.factory, onProgress: (e) => events.push(e) });
    expect(f.agents.get("c")!.prompts).toHaveLength(4); // 1 + 3 retries
    expect(r.dropped).toEqual([{ seat: "c", reason: "rate_limit: 429" }]);
    expect(events.filter((e) => e.type === "retry")).toHaveLength(3);
    expect(Object.keys(r.rounds[1]!.positions).sort()).toEqual(["a", "b"]);
    expect(r.report).toBeTruthy();
  });

  it("does not retry auth errors", async () => {
    const f = fakeFactory({ b: () => ({ error: { kind: "auth", message: "login" } }) });
    const r = await runConsilium({ ...base, panel: panel({ rounds: { critique: 0, early_stop: false } }), createAgent: f.factory });
    expect(f.agents.get("b")!.prompts).toHaveLength(1);
    expect(r.dropped[0]?.seat).toBe("b");
  });

  it("continues without a participant that cannot start", async () => {
    const f = fakeFactory({ a: "fail-start" });
    const r = await runConsilium({ ...base, panel: panel({ rounds: { critique: 1, early_stop: false } }), createAgent: f.factory });
    expect(r.dropped[0]).toMatchObject({ seat: "a" });
    expect(Object.keys(r.rounds[0]!.positions).sort()).toEqual(["b", "c"]);
  });

  it("fails when fewer than two participants start", async () => {
    const f = fakeFactory({ a: "fail-start", b: "fail-start" });
    await expect(runConsilium({ ...base, panel: panel(), createAgent: f.factory })).rejects.toThrow(/at least 2/);
    expect([...f.agents.values()].filter((a) => a.name === "c" || a.name === "moderator").every((a) => a.closed)).toBe(true);
  });

  it("asks once to fix a missing JSON block", async () => {
    const f = fakeFactory({ b: (p, t) => (t === 0 ? "no json here" : p.includes("did not end with a valid JSON") ? position("fixed") : position(`b ${t}`)) });
    const r = await runConsilium({ ...base, panel: panel({ rounds: { critique: 0, early_stop: false } }), createAgent: f.factory });
    expect(r.rounds[0]!.positions.b!.position?.thesis).toBe("fixed");
    expect(r.turns.filter((t) => t.kind === "format_fix")).toHaveLength(1);
  });

  it("keeps the raw text when the format cannot be fixed", async () => {
    const f = fakeFactory({ b: () => "plain answer without json" });
    const r = await runConsilium({ ...base, panel: panel({ rounds: { critique: 0, early_stop: false } }), createAgent: f.factory });
    expect(r.rounds[0]!.positions.b).toMatchObject({ position: null, text: "plain answer without json" });
  });

  it("uses the fallback moderator when the moderator fails", async () => {
    const f = fakeFactory({ moderator: () => ({ error: { kind: "auth", message: "expired" } }) });
    const r = await runConsilium({ ...base, panel: panel({ rounds: { critique: 0, early_stop: false } }), createAgent: f.factory });
    expect(r.report).toContain("Report by moderator-fallback");
    expect(r.moderator).toMatchObject({ provider: "gemini", usedFallback: true });
    expect(f.requests.find((q) => q.name === "moderator-fallback")?.provider).toBe("gemini");
  });

  it("injects the user's note in interactive mode", async () => {
    const f = fakeFactory();
    const r = await runConsilium({
      ...base,
      panel: panel({ rounds: { critique: 1, early_stop: false } }),
      createAgent: f.factory,
      askUser: async () => "Focus on costs",
    });
    expect(f.agents.get("a")!.prompts[1]).toContain("Focus on costs");
    expect(r.userNotes).toEqual(["Focus on costs"]);
  });

  it("gives notes for the moderator only to the moderator, for the report", async () => {
    const f = fakeFactory();
    const events: ProgressEvent[] = [];
    let asked = 0;
    const r = await runConsilium({
      ...base,
      panel: panel({ rounds: { critique: 1, early_stop: false } }),
      createAgent: f.factory,
      onProgress: (e) => events.push(e),
      moderatorNotes: () => {
        asked++;
        return ["Weigh cost over speed"];
      },
    });
    expect(asked).toBe(1);
    expect(f.agents.get("moderator")!.prompts.at(-1)).toContain("Weigh cost over speed");
    for (const seat of ["a", "b"]) expect(f.agents.get(seat)!.prompts.join("\n")).not.toContain("Weigh cost over speed");
    expect(r.moderatorNotes).toEqual(["Weigh cost over speed"]);
    expect(r.userNotes).toEqual([]);
    expect(events).toContainEqual({ type: "user_note", round: 2, text: "Weigh cost over speed", to: "moderator" });
  });

  it("passes model and transport to the factory", async () => {
    const f = fakeFactory();
    const p = panel({ rounds: { critique: 0, early_stop: false }, transport: "headless" });
    p.participants[0]!.model = "sonnet";
    p.participants[1]!.transport = "acp";
    await runConsilium({ ...base, panel: p, createAgent: f.factory });
    expect(f.requests.find((q) => q.name === "a")).toMatchObject({ model: "sonnet", transport: "headless" });
    expect(f.requests.find((q) => q.name === "b")).toMatchObject({ transport: "acp" });
  });

  it("names the models to peers when critique is not anonymous", async () => {
    const f = fakeFactory();
    await runConsilium({ ...base, panel: panel({ rounds: { critique: 1, early_stop: false }, anonymous_critique: false }), createAgent: f.factory });
    expect(f.agents.get("a")!.prompts[1]).toContain("Participant B (role: Скептик, model: Gemini)");
  });

  it("adds the depth rule to the prompts", async () => {
    const f = fakeFactory();
    await runConsilium({ ...base, panel: panel({ rounds: { critique: 1, early_stop: false }, depth: "fast" }), createAgent: f.factory });
    expect(f.agents.get("a")!.prompts[0]).toContain("Quick mode");
    expect(f.agents.get("a")!.prompts[1]).toContain("Quick mode");
  });

  it("stops the discussion and still writes the report when asked to summarize", async () => {
    const stop = new StopControl();
    const f = fakeFactory();
    const events: ProgressEvent[] = [];
    const r = await runConsilium({
      ...base,
      panel: panel({ rounds: { critique: 3, early_stop: false } }),
      createAgent: f.factory,
      stop,
      onProgress: (e) => {
        events.push(e);
        if (e.type === "round_start" && e.round === 1) stop.summarize();
      },
    });
    expect(r.rounds.map((x) => x.round)).toEqual([0]);
    expect(r.report).toContain("Report by moderator");
    expect(r.stoppedByUser).toEqual({ round: 1, summarized: true });
    expect(events).toContainEqual({ type: "stopped", round: 1, summarize: true });
    expect([...f.agents.values()].every((a) => a.closed)).toBe(true);
  });

  it("ends without a report when cancelled", async () => {
    const stop = new StopControl();
    const f = fakeFactory();
    const r = await runConsilium({
      ...base,
      panel: panel({ rounds: { critique: 2, early_stop: false } }),
      createAgent: f.factory,
      stop,
      onProgress: (e) => {
        if (e.type === "answered") stop.cancel();
      },
    });
    expect(r.report).toBeNull();
    expect(r.stoppedByUser).toEqual({ round: 0, summarized: false });
    // Only the chat title was asked for; no report.
    expect(f.agents.get("moderator")!.prompts.filter((p) => !p.includes('{"title"'))).toEqual([]);
  });

  it.each(["summarize", "cancel"] as const)("does not wait out a rate-limit pause after a stop (%s)", async (mode) => {
    const stop = new StopControl();
    let tries = 0;
    const f = fakeFactory({ c: () => (tries++, { error: { kind: "rate_limit", message: "429" } }) });
    const started = Date.now();
    const r = await runConsilium({
      ...base,
      retryDelaysMs: [3000],
      panel: panel({ rounds: { critique: 1, early_stop: false } }),
      createAgent: f.factory,
      stop,
      onProgress: (e) => {
        if (e.type === "retry") setTimeout(() => stop[mode](), 20);
      },
    });
    expect(Date.now() - started).toBeLessThan(1500);
    expect(tries).toBe(1);
    expect(r.stoppedByUser).toEqual({ round: 0, summarized: mode === "summarize" });
    expect(r.dropped).toEqual([]);
  });

  it("asks the moderator for a short chat title during the first round", async () => {
    const f = fakeFactory();
    const events: ProgressEvent[] = [];
    const r = await runConsilium({ ...base, panel: panel(), createAgent: f.factory, onProgress: (e) => events.push(e) });
    expect(r.title).toBe("Short title");
    expect(events).toContainEqual({ type: "title", text: "Short title" });
    const prompts = f.agents.get("moderator")!.prompts;
    expect(prompts[0]).toContain('{"title"');
    expect(prompts[0]).toContain("Should we do X?");
    expect(r.turns.filter((t) => t.kind === "title")).toHaveLength(1);
  });

  it("goes on without a title when the moderator gives none", async () => {
    const f = fakeFactory({ moderator: (p) => (p.includes('{"title"') ? "Sorry, I can't.\nReally." : "## Short answer\nReport.") });
    const r = await runConsilium({ ...base, panel: panel(), createAgent: f.factory });
    expect(r.title).toBeUndefined();
    expect(r.report).toContain("Report.");
  });

  describe("Deep Research", () => {
    const dossier = (name: string) => `Findings of ${name}.\n\n\`\`\`json\n${JSON.stringify({ summary: `${name} summary`, findings: ["f"], sources: ["https://src.example"], open_questions: [] })}\n\`\`\``;
    const researcher = (name: string) => (p: string, turn: number) => (p.includes("Deep Research phase") ? dossier(name) : position(`${name} view ${turn}`));
    /** Claude over headless researches in its own session; over ACP, in a separate one with subagents. */
    const withResearch = (ids: string[], over: Partial<Panel> = {}, claudeTransport: "acp" | "headless" = "headless") =>
      panel({
        participants: [
          { id: "a", provider: "claude", role: "analyst", deep_research: ids.includes("a"), transport: claudeTransport },
          { id: "b", provider: "gemini", role: "skeptic", deep_research: ids.includes("b") },
          { id: "c", provider: "gemini", role: "pragmatist", deep_research: ids.includes("c") },
        ],
        ...over,
      });

    it("runs a research turn before round 0 only for chosen seats", async () => {
      const f = fakeFactory({ a: researcher("a"), b: researcher("b") });
      const events: ProgressEvent[] = [];
      const r = await runConsilium({ ...base, panel: withResearch(["a"], { rounds: { critique: 1, early_stop: false } }), createAgent: f.factory, onProgress: (e) => events.push(e) });
      const a = f.agents.get("a")!.prompts;
      expect(a[0]).toContain("Deep Research phase");
      expect(a[1]).toContain("research dossier you wrote in your previous turn");
      expect(f.agents.get("b")!.prompts[0]).not.toContain("Deep Research phase");
      expect(f.agents.get("b")!.prompts[0]).not.toContain("research dossier");
      expect(r.dossiers).toEqual([{ seat: "a", text: "Findings of a.", summary: "a summary", sources: ["https://src.example"], durationMs: 1 }]);
      const types = events.map((e) => e.type);
      expect(types.indexOf("research_start")).toBeLessThan(types.indexOf("round_start"));
      expect(events.find((e) => e.type === "researched")).toMatchObject({ seat: "a", ok: true, sources: ["https://src.example"] });
      expect(r.turns.filter((t) => t.kind === "research").map((t) => t.seat)).toEqual(["a"]);
    });

    it("keeps the research turn and its dossier free of depth and length limits", async () => {
      const long = `${"evidence ".repeat(5000)}END-OF-DOSSIER`;
      const big = (p: string, turn: number) =>
        p.includes("Deep Research phase") ? `${long}\n\n\`\`\`json\n${JSON.stringify({ summary: "s", findings: [], sources: [], open_questions: [] })}\n\`\`\`` : position(`a view ${turn}`);
      for (const depth of ["fast", "standard", "deep"] as const) {
        const f = fakeFactory({ a: big, b: researcher("b") });
        await runConsilium({ ...base, panel: withResearch(["a"], { depth, rounds: { critique: 1, early_stop: false } }), createAgent: f.factory });
        const research = f.agents.get("a")!.prompts[0]!;
        expect(research).toContain("The dossier has no length limit");
        expect(research).not.toMatch(/Quick mode|Deep mode|Be concise|about \d+ words/);
        expect(f.agents.get("b")!.prompts.find((x) => x.includes("Dossier of Participant A"))).toContain("END-OF-DOSSIER");
        expect(f.agents.get("moderator")!.prompts.at(-1)).toContain("END-OF-DOSSIER");
      }
    });

    it("turns the depth setting off for every turn when someone researches", async () => {
      const f = fakeFactory({ a: researcher("a"), b: researcher("b") });
      await runConsilium({ ...base, panel: withResearch(["a"], { depth: "fast", rounds: { critique: 1, early_stop: false } }), createAgent: f.factory });
      for (const prompts of [f.agents.get("a")!.prompts.slice(1), f.agents.get("b")!.prompts]) {
        const discussion = prompts.filter((x) => !x.includes("previous answer did not end"));
        expect(discussion.length).toBeGreaterThan(1);
        for (const x of discussion) {
          expect(x).not.toMatch(/Quick mode|about \d+ words/);
        }
        expect(discussion[0]).toContain("There is no word limit");
      }
    });

    it("shows dossiers to the others in the first critique round and to the moderator", async () => {
      const f = fakeFactory({ a: researcher("a"), b: researcher("b") });
      await runConsilium({ ...base, panel: withResearch(["a", "b"], { rounds: { critique: 2, early_stop: false } }), createAgent: f.factory });
      const b = f.agents.get("b")!.prompts;
      // b: research, opening, critique 1, critique 2
      expect(b[2]).toContain("Dossier of Participant A (role: Аналітик)");
      expect(b[2]).toContain("Findings of a.");
      expect(b[2]).not.toContain("Dossier of Participant B");
      expect(b[3]).not.toContain("Dossier of Participant");
      expect(f.agents.get("c")!.prompts[1]).toContain("Dossier of Participant B");
      const synthesis = f.agents.get("moderator")!.prompts.at(-1)!;
      expect(synthesis).toContain("Deep Research dossiers");
      expect(synthesis).toContain("Findings of b.");
    });

    it("keeps a seat whose research fails, without a dossier", async () => {
      const f = fakeFactory({ a: (p, turn) => (p.includes("Deep Research phase") ? { error: { kind: "auth", message: "no" } } : position(`a view ${turn}`)) });
      const events: ProgressEvent[] = [];
      const r = await runConsilium({ ...base, panel: withResearch(["a"], { rounds: { critique: 0, early_stop: false } }), createAgent: f.factory, onProgress: (e) => events.push(e) });
      expect(r.dropped).toEqual([]);
      expect(r.dossiers).toBeUndefined();
      expect(events.find((e) => e.type === "researched")).toMatchObject({ seat: "a", ok: false });
      expect(f.agents.get("a")!.prompts[1]).not.toContain("research dossier");
      expect(Object.keys(r.rounds[0]!.positions)).toContain("a");
    });

    it("runs Claude's research in a separate session with research subagents", async () => {
      const f = fakeFactory({ "a-research": researcher("a"), b: researcher("b") });
      await runConsilium({ ...base, panel: withResearch(["a", "b"], { rounds: { critique: 0, early_stop: false } }, "acp"), createAgent: f.factory });
      expect(f.requests.find((r) => r.name === "a-research")).toMatchObject({ provider: "claude", transport: "acp", subagents: true });
      expect(f.requests.some((r) => r.name === "b-research")).toBe(false);
      const apart = f.agents.get("a-research")!;
      expect(apart.prompts).toHaveLength(1);
      expect(apart.prompts[0]).toContain('subagent_type "researcher"');
      // One method for every provider; Claude only adds its research team.
      for (const p of [apart.prompts[0]!, f.agents.get("b")!.prompts[0]!]) {
        expect(p).toContain("## 1. Decompose the question");
        expect(p).toContain("### Cited findings");
      }
      expect(apart.closed).toBe(true);
      // The discussion session never ran the research, so it gets the dossier in the opening.
      const a = f.agents.get("a")!.prompts;
      expect(a[0]).toContain("<dossier>\nFindings of a.\n</dossier>");
      expect(a[0]).not.toContain("Deep Research phase: a thorough");
      // Gemini researches in its own discussion session, without subagents.
      expect(f.agents.get("b")!.prompts[0]).not.toContain("subagent_type");
      expect(f.agents.get("b")!.prompts[1]).toContain("dossier you wrote in your previous turn");
    });

    it("falls back to the discussion session when the research session cannot start", async () => {
      const f = fakeFactory({ "a-research": "fail-start", a: researcher("a") });
      const r = await runConsilium({ ...base, panel: withResearch(["a"], { rounds: { critique: 0, early_stop: false } }, "acp"), createAgent: f.factory });
      expect(f.agents.get("a")!.prompts[0]).toContain("Deep Research phase");
      expect(f.agents.get("a")!.prompts[0]).not.toContain("subagent_type");
      expect(r.dossiers?.map((d) => d.seat)).toEqual(["a"]);
    });

    it("gives the research turn its own timeout", async () => {
      const f = fakeFactory();
      const p = withResearch(["a"], { rounds: { critique: 0, early_stop: false } });
      expect(p.research_timeout).toBe(1500);
      await runConsilium({ ...base, panel: p, createAgent: f.factory });
      expect(f.agents.get("a")!.timeouts).toEqual([1_500_000, 300_000]);
    });
  });
});

describe("runConsilium attachments", () => {
  it("passes PDFs and images only with each participant's first turn", async () => {
    const f = fakeFactory();
    const materials = [
      { path: "materials/a.pdf", source: "a.pdf", kind: "file" as const, bytes: 10 },
      { path: "materials/notes.md", source: "notes.md", kind: "file" as const, bytes: 10 },
    ];
    await runConsilium({ ...base, materials, panel: panel({ rounds: { critique: 1, early_stop: false } }), createAgent: f.factory });
    for (const id of ["a", "b", "c"]) expect(f.agents.get(id)!.attachments).toEqual([["materials/a.pdf"], []]);
    expect(f.agents.get("moderator")!.attachments.every((a) => a.length === 0)).toBe(true);
  });
});
