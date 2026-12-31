import { mkdtemp, readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { BUILTIN_DIR } from "../src/config/load.js";
import { PanelSchema, type Role } from "../src/config/schema.js";
import { type ConsiliumResult, runConsilium } from "../src/orchestrator/orchestrator.js";
import { BranchSchema } from "../src/server/schemas.js";
import { SessionManager, type SessionDetail } from "../src/server/sessions.js";
import { type BranchRequest, prepareBranch } from "../src/session/branch.js";
import { checkNumbers } from "../src/session/numbers.js";
import type { SessionRecord } from "../src/session/store.js";
import { keptSeats } from "../web/src/lineup.js";
import { fakeFactory, position, type Script } from "./fakes/fake-agent.js";

const role = (id: string): [string, Role] => [id, { id, title: id[0]!.toUpperCase() + id.slice(1), prompt: `Be the ${id}.` }];
const roles = new Map([role("analyst"), role("skeptic"), role("economist")]);
const panel = PanelSchema.parse({
  id: "three",
  name: "Three",
  moderator: { provider: "claude" },
  participants: [
    { id: "a", provider: "claude", role: "analyst" },
    { id: "b", provider: "gemini", role: "skeptic" },
    { id: "c", provider: "gpt", role: "economist", deep_research: true },
  ],
  rounds: { critique: 2, early_stop: false },
});
const dirs = { builtin: BUILTIN_DIR, user: "/nonexistent" };
const engineer = { id: "b", provider: "claude" as const, role: "engineer" };

async function parentRecord(change: (r: ConsiliumResult) => void = () => {}): Promise<SessionRecord> {
  const result = await runConsilium({ question: "Should we do X?", roles, materials: [], workdir: "/tmp/x", retryDelaysMs: [0], panel, createAgent: fakeFactory().factory });
  change(result);
  return { question: "Should we do X?", panel, materials: [], result };
}

const cast = async (rec: SessionRecord, req: Partial<BranchRequest>) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "consilium-lineup-"));
  return prepareBranch(path.join(root, "parent"), rec, { afterRound: 1, note: "", rounds: 1, ...req }, undefined, dirs);
};

async function branch(rec: SessionRecord, req: Partial<BranchRequest>, scripts: Record<string, Script> = {}, resume?: ConsiliumResult) {
  const { prepared, result } = await cast(rec, req);
  const f = fakeFactory(scripts);
  const checkpoints: ConsiliumResult[] = [];
  const r = await runConsilium({ question: rec.question, roles: prepared.roles, materials: [], workdir: "/tmp/x", retryDelaysMs: [0], panel: prepared.panel, createAgent: f.factory, resume: resume ?? result, parent: prepared.parent!, onCheckpoint: (p) => checkpoints.push(structuredClone(p)) });
  return { prepared, start: result, r, f, checkpoints };
}
const swap = { participants: [{ keep: "a" }, engineer, { keep: "c" }] };

describe("a branch with another line-up", () => {
  it("keeps the answers of those who stay and drops those of the one who left everywhere", async () => {
    const { prepared, start, r } = await branch(await parentRecord(), swap);
    expect(r.seats.map((s) => [s.id, s.label, s.role.id])).toEqual([["a", "A", "analyst"], ["b-2", "D", "engineer"], ["c", "C", "economist"]]);
    expect(start.turns.some((t) => t.seat === "b")).toBe(false);
    expect(r.rounds.map((x) => Object.keys(x.positions).sort())).toEqual([["a", "c"], ["a", "b-2", "c"], ["a", "b-2", "c"]]);
    expect(r.dossiers?.map((d) => d.seat)).toEqual(["c"]);
    expect(prepared.parent!.lineup).toEqual({ joined: ["b-2"], left: [{ label: "B", roleTitle: "Skeptic", provider: "gemini" }] });
    expect(prepared.panel.participants.map((p) => p.id)).toEqual(["a", "b-2", "c"]);
    expect(prepared.panel.id).toBeUndefined();
  });

  it("has its own list of numbers, where the one who left is not a source", async () => {
    const rec = await parentRecord((r) => {
      r.report = "Hiring takes 40 days.";
      r.numbers = [{ text: "40 days", meaning: "hiring", source: "B" }];
      r.original = { report: "Hiring takes 41 days.", numbers: [] };
      r.numberFixes = [{ from: "41 days", to: "40 days", meaning: "hiring", formula: "8*5", at: "", places: 1 }];
      r.rounds[0]!.positions.b!.text = "Hiring takes 40 days.";
    });
    const list = [{ text: "30 days", meaning: "hiring", source: "A" }, { text: "40 days", meaning: "main branch", source: "B" }];
    const { prepared, start, r, f } = await branch(rec, swap, { moderator: () => `Hiring takes 30 days, not 40 days.\n\n\`\`\`json\n${JSON.stringify({ numbers: list })}\n\`\`\`` });
    expect([start.numbers, start.original, start.numberFixes]).toEqual([undefined, undefined, undefined]);
    expect(prepared.parent!.main!.report).toBe("Hiring takes 40 days.");
    expect(f.agents.get("moderator")!.prompts.at(-1)).toContain("The report of the main branch:\nHiring takes 40 days.\n</main_branch>");
    expect(r.report).toBe("Hiring takes 30 days, not 40 days.");
    expect(r.numbers).toEqual(list);
    expect((await checkNumbers("/nonexistent", [], r, rec.question)).map((n) => n.reason)).toEqual(["not_in_answer", "unknown_source"]);
  });

  it("asks the new participant for an opening position before showing the others", async () => {
    const { r, f } = await branch(await parentRecord(), { ...swap, note: "Budget is halved" });
    const [opening, critique] = f.agents.get("b-2")!.prompts;
    expect(opening).toContain("Give your independent position");
    expect(opening).not.toMatch(/a view|c view|Budget is halved/);
    expect(critique).toContain("Budget is halved");
    expect(critique).toContain("a view 1");
    expect(critique).toContain("Dossier of Participant C");
    expect(critique).not.toContain("goes on from an earlier round");
    expect(r.turns.filter((t) => t.seat === "b-2").map((t) => [t.kind, t.round])).toEqual([["position", 1], ["critique", 2]]);
    const stayed = f.agents.get("a")!.prompts;
    expect(stayed).toHaveLength(1);
    expect(stayed[0]).toContain("Left: Participant B (Skeptic). Joined: Participant D (Інженер)");
    expect(stayed[0]).toContain("b-2 view 0");
  });

  it("tells the moderator who was replaced, with or without a condition", async () => {
    const synthesis = (x: { r: ConsiliumResult }) => x.r.turns.find((t) => t.kind === "synthesis")!.prompt;
    const rec = await parentRecord();
    const alone = synthesis(await branch(rec, swap));
    expect(alone).toContain("Left: Participant B (Skeptic). Joined: Participant D (Інженер)");
    expect(alone).toContain("do not count them");
    expect(alone).toContain('exactly five rows: "Line-up"');
    expect(alone).not.toContain("<condition>");
    expect(synthesis(await branch(rec, { ...swap, note: "Cheaper" }))).toContain("<condition>\nCheaper\n</condition>");
    const same = synthesis(await branch(rec, { note: "Cheaper" }));
    expect(same).toContain('exactly four rows: "Recommendation"');
    expect(same).not.toContain("line-up");
  });

  it("only removes, only adds, or only changes the moderator's model", async () => {
    const rec = await parentRecord();
    const fewer = await branch(rec, { participants: [{ keep: "a" }, { keep: "c" }] });
    expect(fewer.prepared.parent!.lineup).toMatchObject({ joined: [], left: [{ label: "B" }] });
    const more = await branch(rec, { participants: [{ keep: "a" }, { keep: "b" }, { keep: "c" }, { ...engineer, id: "a" }] });
    expect(more.r.seats.map((s) => [s.id, s.label])).toEqual([["a", "A"], ["b", "B"], ["c", "C"], ["a-2", "D"]]);
    const judge = await branch(rec, { moderator: { provider: "claude", model: "opus" } });
    expect(judge.prepared.parent!.lineup).toEqual({ joined: [], left: [], moderatorWas: { provider: "claude", model: undefined } });
    expect(judge.r.moderator.model).toBe("opus");
  });

  it("refuses an unchanged line-up without a condition, unknown seats and a table of strangers", async () => {
    const rec = await parentRecord();
    await expect(cast(rec, {})).rejects.toThrow("new condition or another line-up");
    await expect(cast(rec, { participants: [{ keep: "a" }, { keep: "b" }, { keep: "c" }] })).rejects.toThrow("new condition or another line-up");
    await expect(cast(rec, { participants: [{ keep: "a" }, { keep: "a" }] })).rejects.toThrow("no participant 'a'");
    await expect(cast(rec, { participants: [{ keep: "zz" }, { keep: "a" }] })).rejects.toThrow("no participant 'zz'");
    await expect(cast(rec, { participants: [engineer, { ...engineer, id: "x" }] })).rejects.toThrow("at least one participant");
  });

  it("leaves someone who had dropped out before the branch as they were", async () => {
    const rec = await parentRecord((r) => {
      for (const x of r.rounds.slice(1)) delete x.positions.c;
      r.turns = r.turns.filter((t) => t.seat !== "c" || t.round === 0);
      r.dropped = [{ seat: "c", reason: "rate_limit" }];
    });
    const { r, f } = await branch(rec, { participants: [{ keep: "a" }, engineer] });
    expect(r.dropped).toEqual([{ seat: "c", reason: "rate_limit" }]);
    expect(f.agents.has("c")).toBe(false);
    expect(r.seats.map((s) => s.label)).toEqual(["A", "D", "C"]);
    await expect(cast(rec, { participants: [{ keep: "a" }, { keep: "c" }] })).rejects.toThrow("no participant 'c'");
    expect((await cast(rec, { afterRound: 0, participants: [{ keep: "a" }, { keep: "c" }] })).result.dropped).toEqual([]);
  });

  it("goes on after an interruption without asking for the opening position twice", async () => {
    const rec = await parentRecord();
    const first = await branch(rec, swap);
    const early = first.checkpoints[0]!;
    expect(early.rounds.at(-1)!.positions["b-2"]).toBeUndefined();
    expect((await branch(rec, swap, {}, early)).f.agents.get("b-2")!.prompts).toHaveLength(2);
    const opened = first.checkpoints.find((c) => c.rounds.at(-1)!.positions["b-2"])!;
    const again = (await branch(rec, swap, {}, opened)).f.agents.get("b-2")!.prompts;
    expect(again).toHaveLength(1);
    expect(again[0]).toContain("Dossier of Participant C");
  });

  it("goes on without a new participant whose model does not answer", async () => {
    const { r } = await branch(await parentRecord(), swap, { "b-2": () => ({ error: { kind: "auth", message: "no" } }) });
    expect(r.dropped.map((d) => d.seat)).toEqual(["b-2"]);
    expect(Object.keys(r.rounds.at(-1)!.positions)).toEqual(["a", "c"]);
    expect(r.report).toBeTruthy();
  });

  it("never gives a letter twice down a chain of branches, and lets later arrivals open again", async () => {
    const rec = await parentRecord();
    const one = await branch(rec, swap);
    const rec1: SessionRecord = { ...rec, panel: one.prepared.panel, result: one.r, parent: one.prepared.parent };
    const two = await cast(rec1, { participants: [{ keep: "a" }, { keep: "c" }, { ...engineer, model: "opus" }] });
    expect(two.result.seats.map((s) => s.label)).toEqual(["A", "C", "E"]);
    const early = await branch(rec1, { afterRound: 0, note: "Cheaper" });
    expect(early.prepared.parent!.lineup).toEqual({ joined: ["b-2"], left: [] });
    expect(early.r.turns.filter((t) => t.seat === "b-2").map((t) => [t.kind, t.round])).toEqual([["position", 0], ["critique", 1]]);
  });

  it("shows a condition of an earlier branch to someone who joins later", async () => {
    const rec = await parentRecord();
    const one = await branch(rec, { note: "Budget is halved" });
    const two = await branch({ ...rec, result: one.r, parent: one.prepared.parent }, { ...swap, afterRound: 2 });
    expect(two.f.agents.get("b-2")!.prompts[0]).toContain("The person who asked added:\n- Budget is halved");
  });
});

describe("a branch with another line-up in the server", () => {
  it("saves who left and who joined, and leaves the main chat alone", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "consilium-lineup-"));
    const sessionsDir = path.join(root, "s");
    const sessions = new SessionManager({ sessionsDir, createAgent: fakeFactory({ "engineer-2": (_, n) => position(`new ${n}`) }).factory, ledger: null, configDirs: { builtin: BUILTIN_DIR, user: path.join(root, "u") } });
    const done = async (id: string): Promise<SessionDetail> => {
      for (let i = 0; i < 400; i++) {
        const d = await sessions.get(id);
        if (d && d.status !== "running") return d;
        await new Promise((r) => setTimeout(r, 10));
      }
      throw new Error("timed out");
    };
    const id = await sessions.start({ question: "q?", panel: "smoke" });
    const parent = await done(id);
    const before = await readFile(path.join(sessionsDir, id, "transcript.json"), "utf8");
    const [stay, leave] = parent.panel.participants;
    const body = BranchSchema.parse({ afterRound: 0, participants: [{ keep: stay!.id }, { id: "engineer", provider: "claude", role: "engineer" }] });
    const r = (await sessions.branch(id, body)) as { id: string };
    const d = await done(r.id);
    expect(d.status).toBe("done");
    expect(d.parent!.note).toBe("");
    expect(d.parent!.lineup!.joined).toHaveLength(1);
    const events = d.events.map((e) => e.event);
    expect(events.some((e) => e.type === "answered" && e.seat === leave!.id)).toBe(false);
    const at = (f: (e: (typeof events)[number]) => boolean) => events.findIndex(f);
    expect(at((e) => e.type === "answered" && e.seat === d.parent!.lineup!.joined[0])).toBeGreaterThan(at((e) => e.type === "branched"));
    expect(await readFile(path.join(sessionsDir, r.id, "report.md"), "utf8")).toMatch(/- Новий склад гілки: вийшли .+; приєдналися /);
    expect(await readFile(path.join(sessionsDir, id, "transcript.json"), "utf8")).toBe(before);
  });
});

describe("who stays in the line-up", () => {
  const seat = (id: string, more = {}) => ({ id, provider: "claude" as const, role: "analyst", ...more });
  it("matches seats by who they are, each one once", () => {
    const before = [seat("a"), seat("b"), seat("c", { model: "opus" })];
    expect(keptSeats(before, before)).toEqual([0, 1, 2]);
    expect(keptSeats([seat("b"), seat("x"), seat("y")], before)).toEqual([1, 0, -1]);
    expect(keptSeats([seat("a", { model: "opus" }), seat("c", { provider: "gpt" })], before)).toEqual([2, -1]);
  });
});
