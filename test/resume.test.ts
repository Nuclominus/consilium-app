import { describe, expect, it } from "vitest";
import type { Panel, Role } from "../src/config/schema.js";
import { PanelSchema } from "../src/config/schema.js";
import { runConsilium, type ConsiliumResult, type ProgressEvent } from "../src/orchestrator/orchestrator.js";
import { fakeFactory } from "./fakes/fake-agent.js";

const roles = new Map<string, Role>([
  ["analyst", { id: "analyst", title: "Analyst", prompt: "Analyse." }],
  ["skeptic", { id: "skeptic", title: "Skeptic", prompt: "Doubt." }],
]);

function panel(over: Partial<Panel> = {}): Panel {
  return PanelSchema.parse({
    name: "test",
    moderator: { provider: "claude" },
    participants: [
      { id: "a", provider: "claude", role: "analyst" },
      { id: "b", provider: "gemini", role: "skeptic" },
    ],
    rounds: { critique: 2, early_stop: false },
    ...over,
  });
}

const base = { question: "Should we do X?", roles, materials: [], workdir: "/tmp/x", retryDelaysMs: [0, 0, 0] };

/** Runs a consilium and returns the checkpoint taken after `round`. */
async function checkpointAfter(round: number, p = panel()): Promise<ConsiliumResult> {
  const saved: ConsiliumResult[] = [];
  await runConsilium({ ...base, panel: p, createAgent: fakeFactory().factory, onCheckpoint: (c) => saved.push(c) });
  const c = saved.find((x) => x.rounds.at(-1)?.round === round);
  if (!c) throw new Error(`no checkpoint after round ${round}`);
  return c;
}

describe("resuming an interrupted consilium", () => {
  it("takes checkpoints without a report as the run goes", async () => {
    const saved: ConsiliumResult[] = [];
    await runConsilium({ ...base, panel: panel(), createAgent: fakeFactory().factory, onCheckpoint: (c) => saved.push(c) });
    expect(saved.map((c) => c.rounds.length)).toEqual([0, 1, 2, 3]);
    expect(saved.every((c) => c.report === null)).toBe(true);
  });

  it("continues from the next round, giving each new session its latest position", async () => {
    const cp = await checkpointAfter(1);
    const f = fakeFactory();
    const events: ProgressEvent[] = [];
    const r = await runConsilium({ ...base, panel: panel(), createAgent: f.factory, resume: cp, onProgress: (e) => events.push(e) });

    expect(r.rounds.map((x) => x.round)).toEqual([0, 1, 2]);
    expect(r.startedAt).toBe(cp.startedAt);
    expect(r.report).toContain("Report by moderator");
    // The earlier turns are kept, the new run adds only round 2 and the report.
    expect(r.turns.length).toBeGreaterThan(cp.turns.length);
    expect(r.turns.slice(0, cp.turns.length)).toEqual(cp.turns);
    expect(events.find((e) => e.type === "starting")).toBeUndefined();
    expect(events).toContainEqual({ type: "resumed", afterRound: 1 });
    expect(events.filter((e) => e.type === "round_start")).toEqual([{ type: "round_start", round: 2 }]);

    const first = f.agents.get("a")!.prompts[0]!;
    expect(first).toMatch(/This consilium was interrupted/);
    expect(first).toMatch(/Your latest position, after critique round 1:/);
    expect(first).toMatch(/Critique round 2\./);
    // The title was already written: the moderator is not asked again.
    expect(f.agents.get("moderator")!.prompts.some((p) => p.includes('{"title"'))).toBe(false);
  });

  it("goes straight to the report when the discussion was over", async () => {
    const cp = await checkpointAfter(2);
    const f = fakeFactory();
    const r = await runConsilium({ ...base, panel: panel(), createAgent: f.factory, resume: cp });
    expect(r.report).toContain("Report by moderator");
    expect(f.requests.map((x) => x.name)).toEqual(["moderator"]);
  });

  it("keeps dropped participants out", async () => {
    const cp = await checkpointAfter(0);
    const withDrop = { ...cp, dropped: [{ seat: "b", reason: "rate_limit" }] };
    const f = fakeFactory();
    await expect(runConsilium({ ...base, panel: panel(), createAgent: f.factory, resume: withDrop })).rejects.toThrow(/at least 2/);
    expect(f.requests.map((x) => x.name)).not.toContain("b");
  });
});

describe("SessionManager resume", () => {
  it("lists an unfinished run as interrupted and continues it to a saved report", async () => {
    const { mkdtemp, writeFile, stat } = await import("node:fs/promises");
    const os = await import("node:os");
    const path = await import("node:path");
    const { SessionManager } = await import("../src/server/sessions.js");
    const { BUILTIN_DIR } = await import("../src/config/load.js");
    const { prepareSession, CHECKPOINT_FILE } = await import("../src/session/run.js");
    const root = await mkdtemp(path.join(os.tmpdir(), "consilium-resume-"));
    const sessionsDir = path.join(root, "s");
    const dirs = { builtin: BUILTIN_DIR, user: path.join(root, "u") };

    const prepared = await prepareSession({ question: "q?", panel: "smoke" }, sessionsDir, dirs);
    const saved: ConsiliumResult[] = [];
    await runConsilium({ question: prepared.question, panel: prepared.panel, roles: prepared.roles, scenario: prepared.scenario, materials: prepared.materials, workdir: prepared.dir, createAgent: fakeFactory().factory, onCheckpoint: (c) => saved.push(c), retryDelaysMs: [0] });
    const cp = saved.find((c) => c.rounds.length === 1)!;
    await writeFile(path.join(prepared.dir, CHECKPOINT_FILE), JSON.stringify({ version: 1, prepared: { ...prepared, roles: [...prepared.roles] }, result: cp }));

    const sessions = new SessionManager({ sessionsDir, createAgent: fakeFactory().factory, ledger: null, configDirs: dirs });
    expect((await sessions.list()).find((x) => x.id === prepared.id)?.status).toBe("interrupted");
    const before = await sessions.get(prepared.id);
    expect(before).toMatchObject({ status: "interrupted", resumable: true, report: null });
    expect(before!.events.some((e) => e.event.type === "answered")).toBe(true);

    expect(await sessions.resume(prepared.id)).toBe("started");
    expect(await sessions.resume(prepared.id)).toBe("busy");
    let detail = await sessions.get(prepared.id);
    for (let i = 0; i < 200 && detail?.status !== "done"; i++) {
      await new Promise((r) => setTimeout(r, 25));
      detail = await sessions.get(prepared.id);
    }
    expect(detail?.status).toBe("done");
    expect(detail?.report).toContain("Report by moderator");
    expect(detail?.resumable).toBeUndefined();
    await expect(stat(path.join(prepared.dir, CHECKPOINT_FILE))).rejects.toThrow();
    expect(await sessions.resume(prepared.id)).toBe("missing");
  });

  it("continues the participants' own sessions when the agents can resume them", async () => {
    const saved: ConsiliumResult[] = [];
    await runConsilium({ ...base, panel: panel(), createAgent: fakeFactory({}, { resumable: true }).factory, onCheckpoint: (c) => saved.push(c) });
    const cp = saved.find((x) => x.rounds.at(-1)?.round === 1)!;
    expect(cp.sessions).toMatchObject({ a: "a-session", b: "b-session" });

    const f = fakeFactory({}, { resumable: true });
    const events: ProgressEvent[] = [];
    const r = await runConsilium({ ...base, panel: panel(), createAgent: f.factory, resume: cp, onProgress: (e) => events.push(e) });
    expect(f.requests.filter((x) => x.name !== "moderator").map((x) => [x.name, x.resumeSessionId])).toEqual([["a", "a-session"], ["b", "b-session"]]);
    expect(f.requests.find((x) => x.name === "moderator")!.resumeSessionId).toBeUndefined();
    expect(events).toContainEqual({ type: "resumed", afterRound: 1, continued: ["a", "b"] });
    // The session remembers the discussion: no preamble, just the next critique round.
    const first = f.agents.get("a")!.prompts[0]!;
    expect(first).not.toMatch(/This consilium was interrupted/);
    expect(first).toMatch(/Critique round 2\./);
    expect(r.sessions).toMatchObject({ a: "a-session", b: "b-session" });
  });

  it("falls back to a new session with the preamble when one agent cannot resume", async () => {
    const saved: ConsiliumResult[] = [];
    await runConsilium({ ...base, panel: panel(), createAgent: fakeFactory({}, { resumable: true }).factory, onCheckpoint: (c) => saved.push(c) });
    const cp = saved.find((x) => x.rounds.at(-1)?.round === 1)!;
    const f = fakeFactory({}, { resumable: true });
    const createAgent: typeof f.factory = async (req) => {
      const agent = await f.factory(req);
      if (req.name === "b") Object.assign(agent, { resumed: false, sessionId: "b-new" });
      return agent;
    };
    await runConsilium({ ...base, panel: panel(), createAgent, resume: cp });
    expect(f.agents.get("a")!.prompts[0]!).not.toMatch(/This consilium was interrupted/);
    expect(f.agents.get("b")!.prompts[0]!).toMatch(/This consilium was interrupted/);
  });
});
