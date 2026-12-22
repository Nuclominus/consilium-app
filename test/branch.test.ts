import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { BUILTIN_DIR } from "../src/config/load.js";
import { PanelSchema, type Role } from "../src/config/schema.js";
import { notesByRound, runConsilium, type BranchOrigin, type ConsiliumResult, type ProgressEvent } from "../src/orchestrator/orchestrator.js";
import { eventsFromResult, SessionManager, type SessionDetail } from "../src/server/sessions.js";
import { resultUpTo } from "../src/session/branch.js";
import type { SessionRecord } from "../src/session/store.js";
import { fakeFactory } from "./fakes/fake-agent.js";

const roles = new Map<string, Role>([
  ["analyst", { id: "analyst", title: "Analyst", prompt: "Analyse." }],
  ["skeptic", { id: "skeptic", title: "Skeptic", prompt: "Doubt." }],
]);
const panel = PanelSchema.parse({
  name: "test",
  moderator: { provider: "claude" },
  participants: [
    { id: "a", provider: "claude", role: "analyst" },
    { id: "b", provider: "gemini", role: "skeptic" },
  ],
  rounds: { critique: 2, early_stop: false },
});
const base = { question: "Should we do X?", roles, materials: [], workdir: "/tmp/x", retryDelaysMs: [0] };
const resumable = () => fakeFactory({}, { resumable: true });

const consilium = (askUser?: (round: number) => Promise<string | undefined>) => runConsilium({ ...base, panel, createAgent: resumable().factory, ...(askUser ? { askUser } : {}) });

function origin(parent: ConsiliumResult, copied: ConsiliumResult, afterRound: number): BranchOrigin {
  return { id: "parent", afterRound, note: "Budget is halved", turns: copied.turns.length, main: { positions: Object.values(parent.rounds.at(-1)!.positions), report: parent.report } };
}

describe("a what-if branch of a finished consilium", () => {
  it.each([0, 1, 2])("goes on after round %i in new agent sessions, with the condition in the next round", async (afterRound) => {
    const parent = await consilium();
    const copied = resultUpTo(parent, afterRound);
    const f = resumable();
    const events: ProgressEvent[] = [];
    const branchPanel = { ...panel, rounds: { ...panel.rounds, critique: afterRound + 1 } };
    const r = await runConsilium({ ...base, panel: branchPanel, createAgent: f.factory, resume: copied, parent: origin(parent, copied, afterRound), onProgress: (e) => events.push(e) });

    expect(f.requests.every((x) => x.resumeSessionId === undefined)).toBe(true);
    expect(r.rounds.map((x) => x.round)).toEqual(Array.from({ length: afterRound + 2 }, (_, i) => i));
    expect(events.filter((e) => e.type === "round_start")).toEqual([{ type: "round_start", round: afterRound + 1 }]);
    expect(events).toContainEqual({ type: "user_note", round: afterRound + 1, text: "Budget is halved" });
    expect(events.some((e) => e.type === "resumed")).toBe(false);

    const first = f.agents.get("a")!.prompts[0]!;
    expect(first).toContain("goes on from an earlier round");
    expect(first).not.toContain("interrupted");
    expect(first).toMatch(/changes the conditions\.[^\n]*:\nBudget is halved\n/);

    const synthesis = r.turns.find((t) => t.kind === "synthesis")!.prompt;
    expect(synthesis).toContain("What differs from the main branch");
    expect(synthesis).toContain("<condition>\nBudget is halved\n</condition>");
    expect(synthesis).toContain(parent.report!);
    expect(f.agents.get("moderator")!.prompts[0]).toContain("Budget is halved");
  });

  it("leaves ordinary reports without the comparison", async () => {
    const synthesis = (await consilium()).turns.find((t) => t.kind === "synthesis")!.prompt;
    expect(synthesis).not.toContain("main branch");
    expect(synthesis).toContain("exactly these six sections");
  });

  it("keeps only what happened up to the round", async () => {
    const parent = await consilium(async (round) => (round === 2 ? "Late note" : undefined));
    const late = { ...parent, dropped: [{ seat: "b", reason: "rate_limit" }], stoppedEarly: { afterRound: 2, reason: "agreed" }, stoppedByUser: { round: 2, summarized: true } };
    const copied = resultUpTo(late, 1);
    expect(copied).toMatchObject({ dropped: [], stoppedEarly: null, userNotes: [], report: null });
    expect(copied.sessions).toBeUndefined();
    expect(copied.stoppedByUser).toBeUndefined();
    expect(copied.turns.every((t) => t.round <= 1 && t.kind !== "synthesis" && t.kind !== "title")).toBe(true);
    expect(resultUpTo(late, 2).userNotes).toEqual(["Late note"]);
  });

  it("shows a note before the round it went into", async () => {
    const r = await consilium(async (round) => (round === 2 ? "Late note" : undefined));
    expect([...notesByRound(r)]).toEqual([[2, "Late note"]]);
    expect(eventsFromResult(r).map((e) => e.event)).toContainEqual({ type: "user_note", round: 2, text: "Late note" });
  });
});

describe("SessionManager branch", () => {
  async function setup() {
    const root = await mkdtemp(path.join(os.tmpdir(), "consilium-branch-"));
    const sessionsDir = path.join(root, "s");
    const ledger = path.join(root, "ledger.jsonl");
    const f = resumable();
    const sessions = new SessionManager({ sessionsDir, createAgent: f.factory, ledger, configDirs: { builtin: BUILTIN_DIR, user: path.join(root, "u") } });
    const done = async (id: string): Promise<SessionDetail> => {
      for (let i = 0; i < 400; i++) {
        const d = await sessions.get(id);
        if (d && d.status !== "running") return d;
        await new Promise((r) => setTimeout(r, 25));
      }
      throw new Error("timed out");
    };
    const transcript = (id: string) => readFile(path.join(sessionsDir, id, "transcript.json"), "utf8");
    const id = await sessions.start({ question: "q?", panel: "smoke" });
    await done(id);
    await mkdir(path.join(sessionsDir, id, "materials"), { recursive: true });
    await writeFile(path.join(sessionsDir, id, "materials", "a.md"), "data");
    return { sessions, sessionsDir, ledger, done, transcript, id, f };
  }

  it("saves a new session that points to its parent and leaves the parent alone", async () => {
    const { sessions, sessionsDir, ledger, done, transcript, id } = await setup();
    const before = await transcript(id);
    const ledgerBefore = (await readFile(ledger, "utf8")).length;
    const r = (await sessions.branch(id, { afterRound: 0, note: "What if it doubles?", rounds: 1 })) as { id: string };
    expect(r.id).not.toBe(id);
    expect((await sessions.get(r.id))!.parent).toEqual({ id, afterRound: 0, note: "What if it doubles?" });
    const d = await done(r.id);
    expect(d.status).toBe("done");
    expect(d.parent).toEqual({ id, afterRound: 0, note: "What if it doubles?" });
    expect(await transcript(id)).toBe(before);
    expect(await readFile(path.join(sessionsDir, r.id, "materials", "a.md"), "utf8")).toBe("data");
    expect(await readFile(path.join(sessionsDir, r.id, "report.md"), "utf8")).toContain(`Гілка від раунду 1 сесії ${id}, нова умова: What if it doubles?`);

    const types = d.events.map((e) => e.event.type);
    expect(types.indexOf("branched")).toBeGreaterThan(types.indexOf("answered"));
    expect(types.indexOf("branched")).toBeLessThan(types.indexOf("user_note"));

    // The parent already paid for the copied turns.
    const rec = JSON.parse(await transcript(r.id)) as SessionRecord;
    const added = (await readFile(ledger, "utf8")).slice(ledgerBefore).trim().split("\n").map((l) => JSON.parse(l) as { turns: number });
    expect(added.reduce((n, e) => n + e.turns, 0)).toBe(rec.result.turns.length - rec.parent!.turns);
  });

  it("branches a branch", async () => {
    const { sessions, done, id } = await setup();
    const one = (await sessions.branch(id, { afterRound: 0, note: "First", rounds: 1 })) as { id: string };
    await done(one.id);
    const two = (await sessions.branch(one.id, { afterRound: 1, note: "Second", rounds: 1 })) as { id: string };
    const d = await done(two.id);
    expect(d.parent).toEqual({ id: one.id, afterRound: 1, note: "Second" });
    expect(d.events.flatMap((e) => (e.event.type === "user_note" ? [[e.event.round, e.event.text]] : []))).toEqual([[1, "First"], [2, "Second"]]);
  });

  it("refuses rounds and sessions that do not exist", async () => {
    const { sessions, id } = await setup();
    expect(await sessions.branch(id, { afterRound: 9, note: "x", rounds: 1 })).toBe("no_round");
    expect(await sessions.branch("nope", { afterRound: 0, note: "x", rounds: 1 })).toBe("missing");
  });
});
