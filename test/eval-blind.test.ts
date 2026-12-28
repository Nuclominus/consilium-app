import { mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { BUILTIN_DIR, loadPanel } from "../src/config/load.js";
import { blindCopy, blindJudgePrompt, blindSummary, collectOpenings, exportPairs, judgesFor, judgeVersions, OpenSetSchema, runVersion, signTest, summarize, type Judgement } from "../src/eval/blind.js";
import type { ConsiliumResult } from "../src/orchestrator/orchestrator.js";
import { defaultScript, fakeFactory, position, type Script } from "./fakes/fake-agent.js";

const SET = OpenSetSchema.parse({ name: "Open", language: "en", questions: [{ id: "one", question: "Buy or build?" }, { id: "two", question: "Now or later?" }] });
const scores = (n: number) => ({ correctness: n, support: n, arguments: n, usefulness: n });
const verdict = (better: string) => `\`\`\`json\n${JSON.stringify({ report_1: scores(better === "1" ? 5 : 2), report_2: scores(better === "2" ? 5 : 2), better, reason: "r" })}\n\`\`\``;
/** Prefers the report of the "after" version wherever it stands. */
const fairJudge: Script = (p) => verdict(p.indexOf("NEW REPORT") < p.indexOf("OLD REPORT") ? "1" : "2");
const writes = (report: string): Script => (p, n) => (p.includes("Write the final report") ? `## Short answer\n${report}` : defaultScript("moderator")(p, n));

async function setup() {
  const dir = await mkdtemp(path.join(os.tmpdir(), "consilium-blind-test-"));
  const preset = await loadPanel("expert", { builtin: BUILTIN_DIR, user: "/nonexistent" });
  const open = (f: ReturnType<typeof fakeFactory>, only?: string[]) => collectOpenings({ dir, only, createAgent: f.factory, set: SET, ...preset, retryDelaysMs: [0, 0, 0] });
  const run = (f: ReturnType<typeof fakeFactory>, version: string, commit = version, only?: string[]) => runVersion({ dir, only, createAgent: f.factory, version, info: { commit }, scenario: preset.scenario, retryDelaysMs: [0, 0, 0] });
  const saved = async (...p: string[]) => JSON.parse(await readFile(path.join(dir, ...p), "utf8")) as ConsiliumResult;
  return { dir, preset, open, run, saved };
}

async function compared() {
  const t = await setup();
  await t.open(fakeFactory({}, { resumable: true }));
  await t.run(fakeFactory({ moderator: writes("OLD REPORT") }), "before");
  await t.run(fakeFactory({ moderator: writes("NEW REPORT with more words") }), "after");
  return t;
}

describe("blind comparison", () => {
  it("asks for the first round once and gives it to both versions", async () => {
    const t = await setup();
    const first = fakeFactory({}, { resumable: true });
    await t.open(first);
    // One turn per participant and question: no critique, no report.
    for (const id of ["analyst", "skeptic", "pragmatist"]) expect(first.agents.get(id)!.prompts).toHaveLength(1);
    expect(first.agents.get("moderator")!.prompts.join()).not.toContain("Write the final report");
    const opening = await t.saved("openings", "one.json");
    expect(opening.rounds.map((r) => r.round)).toEqual([0]);

    const before = fakeFactory();
    await t.run(before, "before");
    await t.run(fakeFactory(), "after");
    // Nobody continues the first round's own session, which would carry one version into the other.
    expect(before.requests.every((r) => !r.resumeSessionId)).toBe(true);
    expect(before.agents.get("analyst")!.prompts[0]).toContain("Critique round 1");
    for (const v of ["before", "after"]) {
      const r = await t.saved("versions", v, "one.json");
      expect(r.rounds[0]).toEqual(opening.rounds[0]);
      expect(r.report).toContain("Short answer");
    }

    const again = fakeFactory();
    await t.open(again);
    await t.run(again, "before");
    expect(again.requests).toEqual([]);
  });

  it("refuses incomplete answers, a missing moderator and a second commit under one name", async () => {
    const t = await setup();
    await expect(t.open(fakeFactory({ skeptic: "fail-start" }))).rejects.toThrow(/dropped out: skeptic/);
    expect((await readdir(t.dir)).sort()).toEqual(["failed", "run.json"]);
    await t.open(fakeFactory());
    await expect(t.run(fakeFactory({ moderator: "fail-start" }), "before")).rejects.toThrow(/no report/);
    await expect(t.run(fakeFactory(), "before", "other")).rejects.toThrow(/was started from commit before/);
  });

  it("runs only the chosen questions", async () => {
    const t = await setup();
    const f = fakeFactory();
    await t.open(f, ["two"]);
    expect(await readdir(path.join(t.dir, "openings"))).toEqual(["two.json"]);
    await t.run(f, "before", "before", ["two"]);
    expect((await readdir(path.join(t.dir, "versions", "before"))).sort()).toEqual(["two.json", "version.json"]);
    await expect(t.open(f, ["three"])).rejects.toThrow(/no question 'three'/);
  });

  it("stops a question at the first dropout and goes on from its last complete round", async () => {
    const t = await setup();
    await t.open(fakeFactory());
    const limited: Script = (p, n) => (p.includes("Critique round 2") ? { error: { kind: "rate_limit", message: "resets at 18:00" } } : defaultScript("skeptic")(p, n));
    const f = fakeFactory({ skeptic: limited });
    await expect(t.run(f, "before", "before", ["one"])).rejects.toThrow(/dropped out: skeptic .*resets at 18:00/);
    expect(f.agents.get("moderator")!.prompts.join()).not.toContain("Write the final report");
    expect(await readdir(path.join(t.dir, "failed"))).toHaveLength(1);

    const again = fakeFactory({}, { resumable: true });
    await t.run(again, "before", "before", ["one"]);
    expect(again.requests.every((r) => !r.resumeSessionId)).toBe(true);
    for (const id of ["analyst", "skeptic", "pragmatist"]) {
      expect(again.agents.get(id)!.prompts).toHaveLength(1);
      expect(again.agents.get(id)!.prompts[0]).toContain("Critique round 2");
    }
    expect((await t.saved("versions", "before", "one.json")).rounds.map((r) => r.round)).toEqual([0, 1, 2]);
  });

  it("never lets the fallback moderator write a report", async () => {
    const t = await setup();
    await t.open(fakeFactory());
    const f = fakeFactory({ moderator: (p, n) => (p.includes("Write the final report") ? { error: { kind: "auth", message: "signed out" } } : defaultScript("moderator")(p, n)) });
    await expect(t.run(f, "before", "before", ["one"])).rejects.toThrow(/no report .*signed out/);
    expect(f.requests.map((r) => r.name)).not.toContain("moderator-fallback");
  });

  it("hides the labels and lets two outside judges see both orders", async () => {
    const t = await compared();
    const f = fakeFactory({ judge: fairJudge });
    await judgeVersions({ dir: t.dir, createAgent: f.factory, versions: ["before", "after"], random: () => 0.9 });
    expect(f.requests.map((r) => r.provider)).toEqual(["gpt", "gpt", "gemini", "gemini", "gpt", "gpt", "gemini", "gemini"]);
    expect(f.requests.every((r) => !r.workdir.startsWith(t.dir))).toBe(true);
    const s = await blindSummary(t.dir, ["before", "after"]);
    expect(s.wins).toEqual({ before: 0, after: 4, tie: 0 });
    expect(s.questions).toEqual({ before: 0, after: 2, tie: 0 });
    expect(s.scores.after!.support).toBe(5);
    expect(s.scores.before!.support).toBe(2);
    expect(s.words.after).toBeGreaterThan(s.words.before!);
    expect(s.longerWon).toBe(1);
  });

  it("counts a judge who follows the order as a tie", async () => {
    const t = await compared();
    await judgeVersions({ dir: t.dir, createAgent: fakeFactory({ judge: () => verdict("1") }).factory, versions: ["before", "after"] });
    const s = await blindSummary(t.dir, ["before", "after"]);
    expect(s.wins).toEqual({ before: 0, after: 0, tie: 4 });
    expect(s.verdicts.every((v) => !v.consistent)).toBe(true);
    expect(s.signTest).toBeNull();
  });

  it("asks a judge once more for a valid verdict, then gives up without saving", async () => {
    const t = await compared();
    const f = fakeFactory({ judge: (_p, n) => (n === 0 ? "The first one." : verdict("tie")) });
    await judgeVersions({ dir: t.dir, createAgent: f.factory, versions: ["before", "after"] });
    expect(f.agents.get("judge")!.prompts).toHaveLength(2);
    const other = await compared();
    await expect(judgeVersions({ dir: other.dir, createAgent: fakeFactory({ judge: () => "no" }).factory, versions: ["before", "after"] })).rejects.toThrow(/no valid judgement/);
  });

  it("gives the judge everything the participants recorded, in one shape for both versions", () => {
    const seat = (label: string, extra: Record<string, unknown>) => ({ label, roleTitle: "Analyst", text: "Prose", position: { thesis: `Thesis ${label}`, arguments: ["an argument"], sources: ["https://s.example"], confidence: 0.83, open_questions: ["a question"], agree_with: [], disagree_with: ["B: the price"], ...extra } });
    const result = (extra: Record<string, unknown>) => ({ rounds: [{ round: 0, positions: { a: seat("A", {}) } }, { round: 1, positions: { a: seat("A", extra) } }], report: "R" }) as unknown as ConsiliumResult;
    const p = blindJudgePrompt({ question: "Q?", language: "en", first: result({ changes: "dropped the licence", shift: "refined" }), second: result({ changes: "kept the view", withdrawn: ["the old price"] }) });
    for (const x of ["Thesis: Thesis A", "- an argument", "https://s.example", "Confidence: 0.83", "- a question", "- B: the price"]) expect(p).toContain(x);
    expect(p).toContain("Changed or withdrawn:\n- dropped the licence");
    expect(p).toContain("Changed or withdrawn:\n- kept the view\n- the old price");
    expect(p).not.toContain('"thesis"');
    expect(p).toContain("If both reports had the same length");
  });

  it("shows the judge each discussion without the JSON that differs between versions", async () => {
    const result = (text: string, report: string) => ({ rounds: [{ round: 0, positions: { a: { label: "A", roleTitle: "Analyst", position: null, text: "Shared view" } } }, { round: 1, positions: { a: { label: "A", roleTitle: "Analyst", position: null, text } } }], report }) as unknown as ConsiliumResult;
    const p = blindJudgePrompt({ question: "Q?", language: "en", first: result(position("alpha"), "R1"), second: result(position("beta"), "R2") });
    expect(p.match(/Shared view/g)).toHaveLength(1);
    expect(p.indexOf("about alpha")).toBeLessThan(p.indexOf("about beta"));
    expect(p).not.toContain('"thesis"');
    expect(p).toContain("Length is not quality");
  });

  it("exports unlabelled pairs, keeps the key apart and reads the person's answers", async () => {
    const t = await compared();
    let n = 0;
    const out = await exportPairs({ dir: t.dir, versions: ["before", "after"], random: () => (n++ ? 0.9 : 0.1) });
    const one = await readFile(path.join(out, "1-one.md"), "utf8");
    expect(one.indexOf("OLD REPORT")).toBeLessThan(one.indexOf("NEW REPORT"));
    expect(one).not.toMatch(/before|after/);
    await expect(exportPairs({ dir: t.dir, versions: ["before", "after"] })).rejects.toThrow(/already exported/);
    await writeFile(path.join(out, "answers.json"), JSON.stringify({ one: "2", two: "=" }));
    expect((await blindSummary(t.dir, ["before", "after"])).person).toEqual({ one: "after", two: "tie" });
  });

  it("removes only the moderator's own mark from a report copy", () => {
    expect(blindCopy("Cost is 5 (moderator, not discussed). Next")).toBe("Cost is 5. Next");
    expect(blindCopy("- Ціна 5 *(модератор, не обговорювалося)*\n- **(Модератор, учасники не обговорювали)** Ризик")).toBe("- Ціна 5\n- Ризик");
    expect(blindCopy("потрібні фасети (припущення модератора, не обговорювалося). Далі")).toBe("потрібні фасети. Далі");
    const kept = "The view (moderator: see above) and (не обговорено з клієнтом) stay (A, B).";
    expect(blindCopy(kept)).toBe(kept);
  });

  it("gives judges and the person copies without the mark and keeps it in the saved report", async () => {
    const t = await setup();
    await t.open(fakeFactory());
    await t.run(fakeFactory({ moderator: writes("OLD REPORT") }), "before");
    await t.run(fakeFactory({ moderator: writes("NEW REPORT (moderator, not discussed)") }), "after");
    const f = fakeFactory({ judge: fairJudge });
    await judgeVersions({ dir: t.dir, createAgent: f.factory, versions: ["before", "after"] });
    const out = await exportPairs({ dir: t.dir, versions: ["before", "after"] });
    expect(f.agents.get("judge")!.prompts[0]).not.toContain("not discussed");
    expect(await readFile(path.join(out, "1-one.md"), "utf8")).not.toContain("not discussed");
    expect((await t.saved("versions", "after", "one.json")).report).toContain("(moderator, not discussed)");
    expect((await blindSummary(t.dir, ["before", "after"])).words).toEqual({ before: 5, after: 5 });
  });

  it("judges and exports only the chosen questions and keeps what each judge answered", async () => {
    const t = await setup();
    await t.open(fakeFactory(), ["two"]);
    for (const v of ["before", "after"]) await t.run(fakeFactory(), v, v, ["two"]);
    await judgeVersions({ dir: t.dir, createAgent: fakeFactory({ judge: () => verdict("tie") }).factory, versions: ["before", "after"], only: ["two"] });
    const folder = path.join(t.dir, "judgements", "before-vs-after");
    const files = await readdir(folder);
    expect(files).toHaveLength(4);
    const saved = JSON.parse(await readFile(path.join(folder, files[0]!), "utf8")) as Judgement;
    expect(saved.turns).toMatchObject([{ ok: true, text: verdict("tie") }]);
    const out = await exportPairs({ dir: t.dir, versions: ["before", "after"], only: ["two"] });
    expect((await readdir(out)).sort()).toEqual(["1-two.md", "answers.json", "key.json"]);
    expect(JSON.parse(await readFile(path.join(out, "answers.json"), "utf8"))).toEqual({ two: "" });
  });

  it("picks judges from other companies than the moderator's", () => {
    expect(judgesFor("claude")).toEqual(["gpt", "gemini"]);
    expect(judgesFor("gemini")).toEqual(["gpt", "claude"]);
  });

  it("computes the sign test and leaves an unfinished pair undecided", () => {
    expect(signTest(8, 0)).toBeCloseTo(0.0078, 4);
    expect(signTest(6, 2)).toBeCloseTo(0.289, 3);
    expect(signTest(4, 4)).toBe(1);
    const j: Judgement = { question: "q", judge: "gpt", order: ["a", "b"], better: "1", words: [10, 20], report_1: scores(3), report_2: scores(3), problems_1: [], problems_2: [], reason: "" };
    expect(summarize(["a", "b"], [j])).toMatchObject({ wins: { a: 0, b: 0, tie: 1 }, longerWon: 0 });
  });
});
