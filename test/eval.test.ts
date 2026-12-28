import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { BUILTIN_DIR, loadEvalSet } from "../src/config/load.js";
import { EvalQuestionSchema, EvalSetSchema, PanelSchema } from "../src/config/schema.js";
import { extractAnswer, parseChecklist, matchesExactly, matchesNumber, parseVerdict, readNumbers, shortAnswer } from "../src/eval/grade.js";
import { EvalManager } from "../src/eval/runner.js";
import { forecast, scores } from "../src/eval/score.js";
import type { EvalRun } from "../src/eval/types.js";
import { createConsiliumServer } from "../src/server/server.js";
import { SessionManager } from "../src/server/sessions.js";
import { defaultScript, fakeFactory, type Script } from "./fakes/fake-agent.js";

const q = (o: Record<string, unknown>) => EvalQuestionSchema.parse({ id: "q", question: "?", ...o });

describe("question sets", () => {
  it("ships the same ten questions in both languages", async () => {
    const dirs = { builtin: BUILTIN_DIR, user: "/nonexistent" };
    const [uk, en] = await Promise.all([loadEvalSet("basic-uk", dirs), loadEvalSet("basic-en", dirs)]);
    expect(uk.questions).toHaveLength(10);
    expect(uk.questions.map((x) => [x.id, x.check, x.tolerance])).toEqual(en.questions.map((x) => [x.id, x.check, x.tolerance]));
  });

  it("refuses a number check without a number and repeated ids", () => {
    expect(EvalQuestionSchema.safeParse({ id: "a", question: "?", answer: "many", check: "number" }).success).toBe(false);
    const one = { id: "a", question: "?", answer: 1, check: "number" };
    expect(EvalSetSchema.safeParse({ name: "S", questions: [one] }).success).toBe(true);
    expect(EvalSetSchema.safeParse({ name: "S", questions: [one, one] }).success).toBe(false);
  });

  it("does not read a set outside the evals folder", async () => {
    await expect(loadEvalSet("../panels/expert")).rejects.toThrow(/not found/);
  });
});

describe("checks", () => {
  it("finds the last answer line, whatever Markdown is around it", () => {
    expect(extractAnswer("ANSWER: 1\ntext\n**ANSWER:** 76")).toBe("76");
    expect(extractAnswer("- `ANSWER: Monday`")).toBe("Monday");
    expect(extractAnswer("The answer: 5")).toBeNull();
  });

  it("compares words without case and punctuation, but keeps signs", () => {
    expect(matchesExactly(q({ answer: "[1, 10, 100, 9]", check: "exact" }), "[1,10,100,9]")).toBe(true);
    expect(matchesExactly(q({ answer: "понеділок", check: "exact" }), "Понеділок.")).toBe(true);
    expect(matchesExactly(q({ answer: "TCP", accept: ["TCP protocol"], check: "exact" }), "tcp protocol")).toBe(true);
    expect(matchesExactly(q({ answer: "-4", check: "exact" }), "4")).toBe(false);
    expect(matchesExactly(q({ answer: "C++", check: "exact" }), "C#")).toBe(false);
  });

  it("reads numbers in both notations and applies the tolerance", () => {
    expect(readNumbers("1 854")).toEqual([1854]);
    expect(readNumbers("1,854")).toEqual([1.854, 1854]);
    const bayes = q({ answer: 15.4, tolerance: 0.5, check: "number" });
    expect(matchesNumber(bayes, "≈15,38%")).toBe(true);
    expect(matchesNumber(bayes, "16%")).toBe(false);
    expect(matchesNumber(q({ answer: -4, check: "number" }), "−4")).toBe(true);
    expect(matchesNumber(q({ answer: 76, check: "number" }), "none")).toBe(false);
  });

  it("parses a verdict and takes the first section of a report", () => {
    expect(parseVerdict('```json\n{"correct": false, "reason": "no"}\n```')).toEqual({ correct: false, reason: "no" });
    expect(parseVerdict("yes")).toBeNull();
    expect(shortAnswer("## Short answer\nYes.\nANSWER: 5\n## Positions\nANSWER: 6")).toBe("Yes.\nANSWER: 5");
  });
});

describe("scores and forecast", () => {
  it("leaves failed answers out of the accuracy", () => {
    const cell = (status: string, durationMs?: number) => ({ column: "c", question: status, status, ...(durationMs ? { durationMs } : {}) });
    const run = { columns: [{ id: "c", expectedMs: 1 }], cells: [cell("correct", 10), cell("wrong", 30), cell("correct"), cell("failed"), cell("pending")] } as unknown as EvalRun;
    expect(scores(run)[0]).toMatchObject({ correct: 2, graded: 3, failed: 1, accuracy: 67, avgMs: 20 });
  });

  it("counts turns per provider and scales past use", () => {
    const panel = PanelSchema.parse({ name: "P", rounds: { critique: 2, early_stop: true }, moderator: { provider: "claude" }, participants: [{ id: "a", provider: "claude", role: "r" }, { id: "b", provider: "gpt", role: "r" }] });
    const f = forecast({
      questions: 10,
      judged: 5,
      columns: [
        { column: { id: "p", kind: "panel", name: "P", providers: ["claude", "gpt"] }, panel, judge: "gpt" },
        { column: { id: "a", kind: "agent", name: "Gemini", providers: ["gemini"] }, judge: "claude" },
      ],
      history: { sessions: 3, turnMs: 1000, points: { claude: { points: 10, turns: 100 } } },
    });
    expect(f.runs).toBe(20);
    // Panel: 3 rounds, 1 check, 1 report and half a judge turn.
    expect(f.columns).toEqual([{ id: "p", ms: 5500 }, { id: "a", ms: 1500 }]);
    expect(f.ms).toBe(70_000);
    // Claude: 10 × (3 rounds + title, check, report) + 5 judge turns = 65 turns.
    expect(f.limits).toEqual([{ provider: "claude", percent: 7 }, { provider: "gpt", percent: null }, { provider: "gemini", percent: null }]);
  });
});

const SET = `name: Tiny
language: en
questions:
  - { id: sum, question: "2+2?", answer: 4, check: number }
  - { id: sky, question: "Why is the sky blue?", answer: Rayleigh scattering, check: judge }
`;

const verdict: Script = () => '```json\n{"correct": true, "reason": "Same meaning."}\n```';
const moderator: Script = (prompt, turn) => (prompt.includes("Write the final report") ? "## Short answer\nIt is four.\n\nANSWER: 4\n\n## Positions\nx" : (defaultScript("moderator")(prompt, turn)));

async function setup(overrides: Parameters<typeof fakeFactory>[0] = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), "consilium-eval-"));
  const user = path.join(root, "user");
  await mkdir(path.join(user, "evals"), { recursive: true });
  await writeFile(path.join(user, "evals", "tiny.yaml"), SET);
  const f = fakeFactory({ moderator, judge: verdict, solo: () => "Four.\nANSWER: 5", ...overrides });
  const configDirs = { builtin: BUILTIN_DIR, user };
  const make = () => {
    const sessions = new SessionManager({ sessionsDir: path.join(root, "sessions"), createAgent: f.factory, ledger: null, configDirs });
    return { sessions, evals: new EvalManager({ sessions, createAgent: f.factory, configDirs, ledger: null, retryDelaysMs: [0, 0, 0] }) };
  };
  return { root, f, configDirs, make, ...make() };
}

describe("evaluation run", () => {
  it("asks panels and agents, grades the answers and saves the results", async () => {
    const { evals, sessions, f, root } = await setup();
    const { id } = await evals.start("tiny", [{ panel: "smoke" }, { agent: "claude" }]);
    await expect(evals.start("tiny", [{ agent: "gpt" }])).rejects.toMatchObject({ status: 409 });
    await evals.settled();
    const run = (await evals.get(id))!;
    expect(run.status).toBe("done");
    expect(run.cells.map((c) => [c.column, c.question, c.status])).toEqual([
      ["panel:smoke", "sum", "correct"],
      ["agent:claude", "sum", "wrong"],
      ["panel:smoke", "sky", "correct"],
      ["agent:claude", "sky", "correct"],
    ]);
    expect(run.scores.map((s) => s.accuracy)).toEqual([100, 50]);
    // The judge never shares a provider with the moderator (claude here) or the answering agent.
    expect(run.cells.map((c) => c.judge)).toEqual([undefined, undefined, "gpt", "gpt"]);
    expect(f.agents.get("moderator")!.prompts.at(-1)).toContain("ANSWER:");
    // The reference answer reaches only the judge.
    expect(f.agents.get("solo")!.prompts.join()).not.toContain("Rayleigh");
    expect((await sessions.get(run.cells[0]!.sessionId!))?.evalRun).toBe(id);
    expect(await readFile(path.join(root, "sessions", "evals", id, "report.md"), "utf8")).toContain("100% (2/2)");
    expect((await evals.list())[0]).toMatchObject({ id, done: 4, total: 4, best: 100 });
  });

  it("grades a checklist by its points, on the answer line only, at the chosen depth", async () => {
    const verdicts = [[true, true, false], [true, false, false], [true, true, true]];
    const t = await setup({
      solo: () => "Long reasoning.\nANSWER: Rent it, unless demand doubles.",
      judge: () => {
        const [a, b, bad] = verdicts.shift()!;
        return `\`\`\`json\n${JSON.stringify({ must: [a, b], must_not: [bad], reason: "r" })}\n\`\`\``;
      },
    });
    const q = (id: string) => `  - { id: ${id}, question: "Rent or buy?", answer: Rent, check: judge, must: [Says rent, Names the condition], must_not: [Says buy] }\n`;
    await writeFile(path.join(t.configDirs.user, "evals", "list.yaml"), `name: List\nlanguage: en\nquestions:\n${q("a")}${q("b")}${q("c")}`);
    const { id } = await t.evals.start("list", [{ agent: "claude" }], "standard");
    await t.evals.settled();
    const run = (await t.evals.get(id))!;
    expect(run.depth).toBe("standard");
    expect(run.cells.map((c) => c.status)).toEqual(["correct", "wrong", "wrong"]);
    expect(run.cells[1]).toMatchObject({ must: [true, false], must_not: [false] });
    expect(t.f.agents.get("solo")!.prompts.join()).toContain("at most about 400 words");
    expect(t.f.agents.get("solo")!.prompts.join()).not.toContain("Names the condition");
    expect(t.f.agents.get("judge")!.prompts.join()).toContain("Names the condition");
    expect(t.f.agents.get("judge")!.prompts.join()).not.toContain("Long reasoning");
  });

  it("rejects a checklist verdict of the wrong size", () => {
    const q = { id: "a", question: "?", answer: "x", accept: [], check: "judge" as const, tolerance: 0, must: ["one", "two"] };
    expect(parseChecklist(q, '{"must": [true], "must_not": []}')).toBeNull();
    expect(parseChecklist(q, '```json\n{"must": [true, true], "must_not": []}\n```')).toMatchObject({ correct: true });
  });

  it("pauses after the current answer and continues, also after a restart", async () => {
    const t = await setup();
    const { id } = await t.evals.start("tiny", [{ agent: "claude" }, { agent: "gpt" }]);
    expect(t.evals.pause(id).status).toBe("pausing");
    await t.evals.settled();
    const paused = (await t.evals.get(id))!;
    expect(paused).toMatchObject({ status: "paused", pauseReason: "person" });
    const left = paused.cells.filter((c) => c.status === "pending").length;
    expect(left).toBeGreaterThan(0);
    const asked = t.f.requests.filter((r) => r.name === "solo").length;

    const again = t.make();
    await again.evals.resume(id);
    await again.evals.settled();
    expect((await again.evals.get(id))!.status).toBe("done");
    expect(t.f.requests.filter((r) => r.name === "solo").length).toBe(asked + left);
    await expect(again.evals.resume(id)).rejects.toMatchObject({ status: 409 });
  });

  it("shows a run cut off by closing the app as paused, and does not ask a finished consilium twice", async () => {
    const t = await setup();
    const { id } = await t.evals.start("tiny", [{ panel: "smoke" }]);
    await t.evals.settled();
    const file = path.join(t.root, "sessions", "evals", id, "results.json");
    const run = JSON.parse(await readFile(file, "utf8")) as EvalRun;
    run.status = "running";
    run.cells[1]!.status = "running";
    await writeFile(file, JSON.stringify(run));

    const again = t.make();
    expect(await again.evals.get(id)).toMatchObject({ status: "paused", pauseReason: "interrupted" });
    const before = t.f.requests.length;
    await again.evals.resume(id);
    await again.evals.settled();
    expect((await again.evals.get(id))!.status).toBe("done");
    expect(t.f.requests.slice(before).map((r) => r.name)).toEqual(["judge"]);
  });

  it("pauses when a limit runs out and keeps the question for later", async () => {
    let limited = true;
    const t = await setup({ solo: () => (limited ? { error: { kind: "rate_limit", message: "limit" } } : "ANSWER: 4") });
    const stopped: string[] = [];
    t.evals.onStopped((r) => stopped.push(r.pauseReason ?? r.status));
    const { id } = await t.evals.start("tiny", [{ agent: "gemini" }]);
    await t.evals.settled();
    expect(await t.evals.get(id)).toMatchObject({ status: "paused", pauseReason: "limit" });
    expect((await t.evals.get(id))!.cells.every((c) => c.status === "pending")).toBe(true);
    limited = false;
    await t.evals.resume(id);
    await t.evals.settled();
    expect(stopped).toEqual(["limit", "done"]);
  });

  it("falls back to a judge without an answer line, and retries failed answers", async () => {
    let broken = true;
    const t = await setup({ solo: () => "It is four.", judge: () => (broken ? "no json" : '{"correct": true, "reason": "ok"}') });
    const { id } = await t.evals.start("tiny", [{ agent: "gpt" }]);
    await t.evals.settled();
    const run = (await t.evals.get(id))!;
    expect(run.cells.map((c) => c.status)).toEqual(["failed", "failed"]);
    expect(run.scores[0]!.accuracy).toBeNull();
    broken = false;
    await t.evals.resume(id);
    await t.evals.settled();
    const done = (await t.evals.get(id))!;
    expect(done.cells.map((c) => [c.status, c.judge])).toEqual([["correct", "claude"], ["correct", "claude"]]);
    // The agent's answer was already there: only the check ran again.
    expect(t.f.requests.filter((r) => r.name === "solo")).toHaveLength(2);
  });

  it("stops after several failures in a row", async () => {
    const t = await setup({ solo: "fail-start" });
    const { id } = await t.evals.start("tiny", [{ agent: "gpt" }, { agent: "claude" }]);
    await t.evals.settled();
    const run = (await t.evals.get(id))!;
    expect(run).toMatchObject({ status: "paused", pauseReason: "errors" });
    expect(run.cells.map((c) => c.status)).toEqual(["failed", "failed", "failed", "pending"]);
  });
});

describe("evaluation API", () => {
  const servers: { close: () => void }[] = [];
  afterEach(() => {
    for (const s of servers.splice(0)) s.close();
  });

  it("starts a run and keeps its sessions out of the session list", async () => {
    const t = await setup();
    const { server, evals } = createConsiliumServer({ sessionsDir: path.join(t.root, "sessions"), createAgent: t.f.factory, ledger: null, configDirs: t.configDirs, settingsFile: path.join(t.root, "s.json"), spacesFile: path.join(t.root, "sp.json"), devTools: true });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    servers.push(server);
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
    const post = (p: string, body: unknown) => fetch(base + p, { method: "POST", headers: { "content-type": "application/json", "x-consilium": "1" }, body: JSON.stringify(body) });
    const plan = { set: "tiny", columns: [{ panel: "smoke" }] };
    expect(((await (await fetch(`${base}/evals`)).json()) as { sets: { id: string }[] }).sets.map((s) => s.id)).toEqual(["basic-en", "basic-uk", "tiny"]);
    expect(await (await post("/evals/forecast", plan)).json()).toMatchObject({ runs: 2, basedOn: 0 });
    expect((await post("/evals", { set: "tiny", columns: [{ panel: "../x" }] })).status).toBe(400);
    const res = await post("/evals", plan);
    expect(res.status).toBe(201);
    const { id } = (await res.json()) as { id: string };
    await evals.settled();
    const run = (await (await fetch(`${base}/evals/${id}`)).json()) as EvalRun;
    expect(run.status).toBe("done");
    expect(await (await fetch(`${base}/sessions`)).json()).toEqual([]);
    expect((await fetch(`${base}/sessions/${encodeURIComponent(run.cells[0]!.sessionId!)}`)).status).toBe(200);
    expect((await fetch(`${base}/evals/${id}/report.md`)).headers.get("content-type")).toContain("markdown");
    expect((await fetch(`${base}/evals/nope`)).status).toBe(400);
    expect((await fetch(`${base}/evals/2020-01-01-0000`)).status).toBe(404);
  });
});
