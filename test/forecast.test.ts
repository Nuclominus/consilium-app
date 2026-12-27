import { mkdir, mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ConnectionStore } from "../src/agents/connections.js";
import { BUILTIN_DIR } from "../src/config/load.js";
import { pastRun } from "../src/server/forecast.js";
import { PlannedLaunches } from "../src/server/planned.js";
import { createConsiliumServer } from "../src/server/server.js";
import type { SessionRecord } from "../src/session/store.js";
import { forecastLaunch, forecastTime, type LaunchPlan, type PastRun, type ProviderLimits, replacementFor } from "../src/usage/forecast.js";
import { fakeFactory } from "./fakes/fake-agent.js";

/** Every JSON file the server reads through the shared reader. */
const filesRead = vi.hoisted((): string[] => []);
vi.mock("../src/storage/json-file.js", async (original) => {
  const real = await original<typeof import("../src/storage/json-file.js")>();
  return { ...real, readJsonFile: (file: string) => (filesRead.push(path.basename(file)), real.readJsonFile(file)) };
});

const MIN = 60_000;
const NOW = Date.parse("2026-12-24T12:00:00Z");
const RESET = "2026-12-24T14:40:00.000Z";
const LATER = "2026-12-27T09:00:00.000Z";

const trio = { claude: 1, gemini: 1, gpt: 1 };
const plan: LaunchPlan = { depth: "deep", rounds: 2, earlyStop: false, seats: trio, research: {}, moderator: "claude" };
/** 1 + 4 + 2·4 + 3 = 16 minutes plus `extra`; GPT uses `gpt` points of its 5-hour window. */
const run = (extra = 0, gpt = 30, change: Partial<PastRun> = {}): PastRun => ({
  depth: "deep",
  rounds: 2,
  seats: trio,
  research: {},
  moderator: "claude",
  time: { start: MIN, answers: 4 * MIN, critique: 4 * MIN, report: (3 + extra) * MIN },
  use: {
    claude: { fiveHour: 20, sevenDay: 2, weights: { answers: 10, critique: 10, report: 20 } },
    gemini: { fiveHour: 10, weights: { answers: 10, critique: 10 } },
    gpt: { fiveHour: gpt, sevenDay: 3, weights: { answers: 10, critique: 10 } },
  },
  ...change,
});
const three = [run(0), run(2), run(4)];
const limits = (gpt: Partial<ProviderLimits> = {}): ProviderLimits[] => [
  { provider: "claude", fiveHour: { percent: 34, resetsAt: RESET } },
  { provider: "gemini", fiveHour: { percent: 5, resetsAt: RESET } },
  { provider: "gpt", fiveHour: { percent: 20, resetsAt: RESET }, ...gpt },
];
const of = (f: ReturnType<typeof forecastLaunch>, provider: string) => f.providers.find((p) => p.provider === provider)!;

describe("launch forecast", () => {
  it("gives no time and no cost without past runs", () => {
    const f = forecastLaunch(plan, [], limits(), [], NOW);
    expect(f).toMatchObject({ basis: "none", runs: 0 });
    expect(f.time).toBeUndefined();
    expect(of(f, "gpt")).toEqual({ provider: "gpt", limit: "known", window: "fiveHour", percent: 20, short: false });
  });

  it("does not guess from two runs, nor from runs of another depth", () => {
    expect(forecastLaunch(plan, three.slice(1), limits(), [], NOW).basis).toBe("none");
    expect(forecastLaunch({ ...plan, depth: "fast" }, three, limits(), [], NOW).basis).toBe("none");
  });

  it("takes the range and the use from similar runs", () => {
    const f = forecastLaunch(plan, three, limits(), [], NOW);
    expect(f).toMatchObject({ basis: "similar", runs: 3, time: { low: 16 * MIN, high: 20 * MIN } });
    expect(of(f, "claude")).toMatchObject({ percent: 34, cost: 20, short: false });
    expect(f.startAt).toBeUndefined();
  });

  it("marks an estimate from other line-ups as rough", () => {
    const pair = three.map((r) => ({ ...r, seats: { claude: 1, gemini: 1 } }));
    expect(forecastLaunch(plan, pair, limits(), [], NOW)).toMatchObject({ basis: "rough", runs: 3 });
  });

  it("scales time by rounds and use by the provider's own turns", () => {
    const f = forecastLaunch({ ...plan, rounds: 1, seats: { claude: 1, gpt: 2 } }, three, limits(), [], NOW);
    expect(f.time!.low).toBe(12 * MIN);
    // Two seats with two turns each instead of one with three.
    expect(of(f, "gpt").cost).toBe(40);
  });

  it("expects the early end only of a launch that allows it", () => {
    const early = [0, 1, 2].map((x) => run(x, 30, { stoppedAfter: 1, time: { start: 0, answers: 4 * MIN, critique: 4 * MIN, check: MIN, report: 3 * MIN } }));
    expect(forecastLaunch({ ...plan, earlyStop: true }, early, [], [], NOW).time!.low).toBe(12 * MIN);
    expect(forecastLaunch(plan, early, [], [], NOW).time!.low).toBe(15 * MIN);
  });

  it("estimates the moderator's use even when no past run had checks", () => {
    // 1 answer, 2 critiques, 1 check as another turn, and the report: 60 of the 50 the run took.
    expect(of(forecastLaunch({ ...plan, earlyStop: true }, three, limits(), [], NOW), "claude").cost).toBe(24);
  });

  it("names the stage, the reset and the start when a limit falls short", () => {
    const f = forecastLaunch(plan, three, limits({ fiveHour: { percent: 85, resetsAt: RESET } }), [], NOW);
    expect(of(f, "gpt")).toEqual({ provider: "gpt", limit: "known", window: "fiveHour", percent: 85, cost: 30, short: true, stage: "critique", resetsAt: RESET });
    expect(f.startAt).toBe("2026-12-24T14:41:00.000Z");
  });

  it("does not name the stage without token counts", () => {
    const plain = three.map((r) => ({ ...r, use: { gpt: { fiveHour: 30 } } }));
    const gpt = of(forecastLaunch(plan, plain, limits({ fiveHour: { percent: 85, resetsAt: RESET } }), [], NOW), "gpt");
    expect(gpt.short).toBe(true);
    expect(gpt.stage).toBeUndefined();
  });

  it("offers no start when the reset is unknown or an empty window is too small", () => {
    expect(forecastLaunch(plan, three, limits({ fiveHour: { percent: 85 } }), [], NOW).startAt).toBeUndefined();
    const big = [run(0, 120), run(0, 120), run(0, 120)];
    expect(forecastLaunch(plan, big, limits(), [], NOW).startAt).toBeUndefined();
  });

  it("says nothing about an unknown limit or an API key", () => {
    const f = forecastLaunch(plan, three, limits({ fiveHour: undefined }).filter((l) => l.provider !== "claude"), ["gemini"], NOW);
    expect(f.providers).toEqual([
      { provider: "claude", limit: "unknown", short: false },
      { provider: "gemini", limit: "apiKey", short: false },
      { provider: "gpt", limit: "unknown", short: false },
    ]);
  });

  it("shows the window that runs out first and waits for all short ones", () => {
    const weekly = forecastLaunch(plan, three, limits({ sevenDay: { percent: 98, resetsAt: LATER } }), [], NOW);
    expect(of(weekly, "gpt")).toMatchObject({ window: "sevenDay", percent: 98, cost: 3, short: true, resetsAt: LATER });
    const both = forecastLaunch(plan, three, limits({ fiveHour: { percent: 95, resetsAt: RESET }, sevenDay: { percent: 98, resetsAt: LATER } }), [], NOW);
    expect(of(both, "gpt")).toMatchObject({ window: "fiveHour", resetsAt: LATER });
  });

  it("counts a window whose reset time has passed as empty", () => {
    const f = forecastLaunch(plan, three, limits({ fiveHour: { percent: 95, resetsAt: "2026-12-24T11:00:00Z" } }), [], NOW);
    expect(of(f, "gpt")).toMatchObject({ percent: 0, short: false });
  });

  it("hands the seats to a provider with enough room, or to nobody", () => {
    const predict = (l: ProviderLimits[]) => (p: LaunchPlan) => forecastLaunch(p, three, l, [], NOW);
    const all = ["claude", "gemini", "gpt"];
    const hot = limits({ fiveHour: { percent: 95, resetsAt: RESET } });
    expect(replacementFor("gpt", plan, all, predict(hot))).toBe("gemini");
    const full = hot.map((l) => ({ ...l, fiveHour: { percent: 100 } }));
    expect(replacementFor("gpt", plan, all, predict(full))).toBeNull();
    expect(replacementFor("claude", { ...plan, seats: { gemini: 1, gpt: 1 } }, all, predict(hot))).toBeNull();
  });
});

const tokens = { input: 100, output: 0, cachedRead: 0, cachedWrite: 0 };
function record(change: Record<string, unknown> = {}): SessionRecord {
  const turn = (seat: string, kind: string, round: number, ms: number) => ({ seat, kind, round, durationMs: ms, ok: true, tokens, prompt: "", text: "", attempts: 1, events: [] });
  return {
    question: "Q",
    panel: { name: "p", depth: "deep", rounds: { critique: 1 }, participants: [{ id: "a" }, { id: "b" }] },
    materials: [],
    result: {
      seats: [{ id: "a", provider: "claude" }, { id: "b", provider: "gpt" }],
      moderator: { provider: "claude", usedFallback: false },
      rounds: [{ round: 0 }, { round: 1 }],
      turns: [turn("a", "position", 0, 1000), turn("b", "position", 0, 3000), turn("b", "format_fix", 0, 500), turn("a", "critique", 1, 2000), turn("b", "critique", 1, 1000), turn("moderator", "synthesis", 2, 4000), turn("moderator", "synthesis", 2, 9000)],
      dropped: [],
      stoppedEarly: null,
      report: "R",
      startedAt: "2026-12-20T10:00:00.000Z",
      finishedAt: "2026-12-20T10:00:12.000Z",
      ...change,
    },
  } as unknown as SessionRecord;
}

describe("a past run", () => {
  it("is measured by its slowest participant and the report the run itself wrote", () => {
    const r = pastRun(record(), [{ provider: "gpt", fiveHour: { points: 7 }, sevenDay: { points: 1, reset: true } }])!;
    expect(r.time).toEqual({ start: 2500, answers: 3500, critique: 2000, report: 4000 });
    expect(r.use.gpt).toEqual({ fiveHour: 7, weights: { answers: 200, critique: 100 } });
    expect(r).toMatchObject({ depth: "deep", rounds: 1, seats: { claude: 1, gpt: 1 }, moderator: "claude" });
  });

  it("is left out when it was not an ordinary one or its data is damaged", () => {
    expect(pastRun(record({ dropped: [{ seat: "b", reason: "rate_limit" }] }), [])).toBeNull();
    expect(pastRun({ ...record(), demo: true }, [])).toBeNull();
    expect(pastRun(null, [])).toBeNull();
    expect(pastRun(record({ turns: [null] }), [])).toBeNull();
    for (const spent of ["{", [null], [{ provider: "gpt", fiveHour: { points: "many" } }]]) expect(pastRun(record(), spent)!.use.gpt!.fiveHour).toBeUndefined();
  });
});

const servers: { close: () => void }[] = [];
afterEach(() => {
  for (const s of servers.splice(0)) s.close();
});

async function serve(devTools: boolean) {
  const root = await mkdtemp(path.join(os.tmpdir(), "consilium-forecast-"));
  const sessionsDir = path.join(root, "sessions");
  const ledger = path.join(root, "ledger.jsonl");
  await writeFile(ledger, '{"at":"2026-12-\nnot json\n');
  const connections = new ConnectionStore(path.join(root, "connections.json"), {}, async () => null);
  const { server, planned } = createConsiliumServer({ sessionsDir, createAgent: fakeFactory().factory, ledger, configDirs: { builtin: BUILTIN_DIR, user: path.join(root, "user") }, settingsFile: path.join(root, "s.json"), spacesFile: path.join(root, "sp.json"), connections, devTools });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  servers.push(server);
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const send = (method: string, p: string, body?: unknown) => fetch(base + p, { method, headers: { "content-type": "application/json", "x-consilium": "1" }, body: JSON.stringify(body ?? {}) });
  return { base, send, planned, sessionsDir, connections };
}

describe("the dev gate", () => {
  it("has no forecast and no planned launches in a normal build", async () => {
    const { base, send, planned } = await serve(false);
    expect(planned).toBeUndefined();
    expect((await fetch(`${base}/api/forecast`)).status).toBe(404);
    expect((await fetch(`${base}/api/planned`)).status).toBe(404);
    expect((await send("POST", "/api/planned", { at: new Date(Date.now() + MIN).toISOString(), request: { question: "Q", panel: "expert" } })).status).toBe(404);
  });

  it("reads past runs in a dev build, whatever damaged files lie around", async () => {
    const { base, sessionsDir, connections } = await serve(true);
    const add = async (id: string, transcript: string, spent: string) => {
      await mkdir(path.join(sessionsDir, id), { recursive: true });
      await writeFile(path.join(sessionsDir, id, "transcript.json"), transcript);
      await writeFile(path.join(sessionsDir, id, "report.md"), "R");
      await writeFile(path.join(sessionsDir, id, "limits.json"), spent);
    };
    await add("good", JSON.stringify(record()), JSON.stringify({ spent: [{ provider: "gpt", fiveHour: { points: 7 } }] }));
    await add("cut-limits", JSON.stringify(record({ startedAt: "2026-12-21T10:00:00.000Z", finishedAt: "2026-12-21T10:00:12.000Z" })), '{"spent": [');
    await add("cut", '{"question": "Q', "{}");
    await connections.setMode("gemini", "api");
    const got = (await (await fetch(`${base}/api/forecast?limits=1`)).json()) as { runs: PastRun[]; apiKey: string[] };
    expect(got.apiKey).toEqual(["gemini"]);
    expect(got.runs.map((r) => r.use.gpt!.fiveHour)).toEqual([undefined, 7]);
  });

  it("reads and sends no limits until the forecast asks for them", async () => {
    const { base, sessionsDir } = await serve(true);
    for (const [i, day] of ["19", "20", "21"].entries()) {
      const dir = path.join(sessionsDir, `run-${i}`);
      await mkdir(dir, { recursive: true });
      await writeFile(path.join(dir, "transcript.json"), JSON.stringify(record({ startedAt: `2026-12-${day}T10:00:00.000Z`, finishedAt: `2026-12-${day}T10:00:12.000Z` })));
      await writeFile(path.join(dir, "report.md"), "R");
      await writeFile(path.join(dir, "limits.json"), JSON.stringify({ spent: [{ provider: "gpt", fiveHour: { points: 7 } }] }));
    }
    filesRead.length = 0;
    const times = (await (await fetch(`${base}/api/forecast`)).json()) as { runs: PastRun[]; apiKey?: string[] };
    expect(times.apiKey).toBeUndefined();
    expect(times.runs.map((r) => r.use)).toEqual([{}, {}, {}]);
    expect(filesRead).not.toContain("limits.json");

    const full = (await (await fetch(`${base}/api/forecast?limits=1`)).json()) as { runs: PastRun[] };
    expect(full.runs.map((r) => r.use.gpt!.fiveHour)).toEqual([7, 7, 7]);
    expect(filesRead.filter((f) => f === "limits.json")).toHaveLength(3);
    const now = { ...plan, rounds: 1, seats: { claude: 1, gpt: 1 } };
    expect(forecastTime(now, times.runs)).toEqual({ basis: "similar", runs: 3, time: { low: 12_000, high: 12_000 } });
    expect(forecastLaunch(now, full.runs, [], [], NOW)).toMatchObject(forecastTime(now, times.runs));
  });

  it("keeps the forecast off until it is turned on, and remembers the choice", async () => {
    const { base, send } = await serve(true);
    const forecast = async (at: string) => ((await (await fetch(`${at}/api/meta`)).json()) as { forecast?: boolean }).forecast;
    expect(await forecast(base)).toBe(false);
    await send("POST", "/api/setup", { forecast: true });
    expect(await forecast(base)).toBe(true);
    await send("POST", "/api/setup", { allowAgents: false });
    expect(await forecast(base)).toBe(true);

    const release = await serve(false);
    await release.send("POST", "/api/setup", { forecast: true });
    expect(await forecast(release.base)).toBeUndefined();
  });

  it("plans, lists and cancels a launch, and refuses one in the past", async () => {
    const { base, send } = await serve(true);
    const request = { question: "Later?", panel: "expert" };
    expect((await send("POST", "/api/planned", { at: "2020-01-01T00:00:00Z", request })).status).toBe(400);
    const made = await send("POST", "/api/planned", { at: new Date(Date.now() + MIN).toISOString(), request });
    expect(made.status).toBe(201);
    const { id } = (await made.json()) as { id: string };
    expect(await (await fetch(`${base}/api/planned`)).json()).toMatchObject([{ id, question: "Later?" }]);
    expect((await send("DELETE", `/api/planned/${id}`)).status).toBe(200);
    expect((await send("DELETE", `/api/planned/${id}`)).status).toBe(404);
    expect((await send("DELETE", "/api/planned/..%2Fx")).status).toBe(404);
    expect(await (await fetch(`${base}/api/planned`)).json()).toEqual([]);
  });
});

describe("a planned launch", () => {
  const request = { question: "Later?", panel: "expert" };
  async function setup(launch?: (uploaded?: { path: string }[]) => Promise<string>) {
    const root = await mkdtemp(path.join(os.tmpdir(), "consilium-planned-"));
    const clock = { now: NOW };
    const started: string[] = [];
    const dir = path.join(root, "planned");
    await writeFile(path.join(root, "notes.txt"), "text");
    const open = () =>
      new PlannedLaunches({
        dir,
        now: () => clock.now,
        uploads: async () => [{ path: path.join(root, "notes.txt"), label: "notes.txt" }],
        launch: async (r, uploaded) => (started.push(r.question), launch ? launch(uploaded) : "s1"),
      });
    return { dir, clock, started, open };
  }

  it("starts once at its time, also after a restart and with two processes", async () => {
    const texts: string[] = [];
    const { dir, clock, started, open } = await setup(async (files) => (texts.push(await readFile(files![0]!.path, "utf8")), "s1"));
    await open().add(RESET, { ...request, upload: "u" });
    const [a, b] = [open(), open()];
    await a.tick();
    expect(started).toEqual([]);
    clock.now = Date.parse(RESET) + 1000;
    await Promise.all([a.tick(), b.tick()]);
    await a.tick();
    expect(started).toEqual(["Later?"]);
    expect(texts).toEqual(["text"]);
    expect(await readdir(dir)).toEqual([]);
  });

  it("does not start once cancelled", async () => {
    const { clock, started, open } = await setup();
    const p = open();
    const { id } = await p.add(RESET, request);
    expect(await p.hasActive()).toBe(true);
    expect(await p.cancel(id)).toBe(true);
    clock.now = Date.parse(LATER);
    await p.tick();
    expect(started).toEqual([]);
  });

  it("stays in the list with the reason when it cannot start, and is not tried again", async () => {
    const { clock, started, open } = await setup(async () => {
      throw new Error("no such space");
    });
    const p = open();
    await p.add(RESET, request);
    clock.now = Date.parse(LATER);
    await p.tick();
    await p.tick();
    expect(started).toHaveLength(1);
    expect(await p.list()).toMatchObject([{ question: "Later?", error: "no such space" }]);
    expect(await p.hasActive()).toBe(false);
  });
});
