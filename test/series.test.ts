import { mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, utimes, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { BUILTIN_DIR } from "../src/config/load.js";
import { SeriesManager } from "../src/server/series.js";
import { SessionManager } from "../src/server/sessions.js";
import type { Space } from "../src/project/spaces.js";
import type { ProviderRateLimits } from "../src/server/usage.js";
import { diffPoints, reportParts } from "../src/session/diff.js";
import { nextAfterRun, nextRun, type Schedule } from "../src/session/schedule.js";
import type { MaterialOrigin } from "../src/materials/materials.js";
import { materialInputs } from "../src/session/series.js";
import type { SessionRecord } from "../src/session/store.js";
import type { AgentFactory } from "../src/agents/factory.js";
import { FakeAgent, fakeFactory } from "./fakes/fake-agent.js";

const daily: Schedule = { every: "day", time: "09:00", deferOnLimit: true };
const monday: Schedule = { every: "week", weekday: 1, time: "09:00", deferOnLimit: true };
const local = (y: number, m: number, d: number, h = 0, min = 0) => new Date(y, m - 1, d, h, min);

describe("the next run", () => {
  it.each([
    [daily, local(2026, 12, 23, 8, 59), local(2026, 12, 23, 9)],
    [daily, local(2026, 12, 23, 9), local(2026, 12, 24, 9)],
    [daily, local(2026, 12, 31, 10), local(2027, 1, 1, 9)],
    [monday, local(2026, 12, 23, 12), local(2026, 12, 28, 9)],
    [monday, local(2026, 12, 28, 9), local(2027, 1, 4, 9)],
    [{ ...monday, weekday: 7 }, local(2026, 12, 23, 12), local(2026, 12, 27, 9)],
    [{ ...daily, every: "month", monthday: 31 } as Schedule, local(2027, 1, 31, 10), local(2027, 2, 28, 9)],
    [{ ...daily, every: "month", monthday: 5 } as Schedule, local(2026, 12, 23, 10), local(2027, 1, 5, 9)],
  ])("%o after %s", (s, after, expected) => {
    expect(nextRun(s, after)).toEqual(expected);
  });

  describe("across a clock change", () => {
    const zone = process.env.TZ;
    afterEach(() => {
      if (zone === undefined) delete process.env.TZ;
      else process.env.TZ = zone;
    });
    it("stays at the same local time", () => {
      process.env.TZ = "Europe/Kyiv";
      expect(nextRun(daily, new Date("2026-10-24T07:00:00Z")).toISOString()).toBe("2026-10-25T07:00:00.000Z");
      expect(nextRun(daily, new Date("2026-10-23T07:00:00Z")).toISOString()).toBe("2026-10-24T06:00:00.000Z");
      process.env.TZ = "America/New_York";
      expect(nextRun(daily, new Date("2026-12-23T07:00:00Z")).toISOString()).toBe("2026-12-23T14:00:00.000Z");
    });
  });

  it("keeps a distance from the run before", () => {
    expect(nextAfterRun(daily, local(2026, 12, 23, 8))).toEqual(local(2026, 12, 24, 9));
    expect(nextAfterRun(daily, local(2026, 12, 23, 2))).toEqual(local(2026, 12, 23, 9));
    expect(nextAfterRun(daily, local(2026, 12, 1), local(2026, 12, 23, 8))).toEqual(local(2026, 12, 23, 9));
  });
});

const REPORT = (agree: string[], open: string[], change?: string) =>
  [...(change ? ["## Що змінилося від минулого разу", change] : []), "## Коротка відповідь", "Так, **варто**.", "## Позиції учасників", "- **Аналітик (A).** За", "## Точки згоди", ...agree.map((x) => `- ${x}`), "## Розбіжності", "### Строки", "Одні за рік.", "### Ціна", "Дорого.", "## Джерела", "- https://example.com", "## Впевненість і що лишається відкритим", ...open.map((x, i) => `${i + 1}. ${x} [A, C]`)].join("\n\n");

describe("the difference between two reports", () => {
  const diff = (before: string[], after: string[]) => {
    const points = (titles: string[]) => titles.map((title) => ({ group: "conclusion" as const, title, body: "" }));
    const d = diffPoints(points(before), points(after));
    return Object.fromEntries(Object.entries(d).map(([k, v]) => [k, v.map((p: { title: string }) => p.title)]));
  };

  it("takes the moderator's sentence, the answer and the points, but not positions and sources", () => {
    expect(reportParts(REPORT(["Міграція потрібна"], ["Хто платить?"], "Порада та сама."), true)).toEqual({
      change: "Порада та сама.",
      answer: "Так, **варто**.",
      points: [
        { group: "conclusion", title: "Міграція потрібна", body: "" },
        { group: "dispute", title: "Строки", body: "Одні за рік." },
        { group: "dispute", title: "Ціна", body: "Дорого." },
        { group: "question", title: "Хто платить?", body: "" },
      ],
    });
    expect(reportParts(REPORT(["Міграція потрібна"], []), true).change).toBeNull();
  });

  it("matches points that were only reworded, and treats another figure as news", () => {
    const d = diff(
      ["Міграція на PostgreSQL знижує витрати на підтримку", "Ринок зріс на 12 відсотків за рік", "Потрібен окремий інженер з безпеки"],
      ["Міграція на PostgreSQL знизить витрати на підтримку", "Ринок зріс на 15 відсотків за рік", "Постачальник підняв ціни"],
    );
    expect(d).toEqual({
      kept: ["Міграція на PostgreSQL знизить витрати на підтримку"],
      added: ["Ринок зріс на 15 відсотків за рік", "Постачальник підняв ціни"],
      gone: ["Ринок зріс на 12 відсотків за рік", "Потрібен окремий інженер з безпеки"],
    });
  });

  it("joins the wrapped lines of a point and keeps nested ones as its text", () => {
    expect(reportParts("## Short answer\nYes.\n## Agreement\n- One point\n  goes on\n  - detail\n- Two", false).points).toEqual([
      { group: "conclusion", title: "One point goes on", body: "- detail" },
      { group: "conclusion", title: "Two", body: "" },
    ]);
  });

  it("matches a dispute by its title, whether it is a heading or a list item, and gives each speaker a paragraph", () => {
    const report = (disputes: string) => `## Відповідь\nТак.\n## Позиції\n**Аналітик (A).** За.\n\n**Скептик (B).** Проти.\n## Згода\n- Так\n## Розбіжності\n${disputes}\n## Джерела\n- x\n## Відкрите\n1. Хто?`;
    const before = reportParts(report("### Скільки коштує переривання\n\n- **Аналітик:** 23 хвилини.\n\n1. Крок"), false).points;
    const after = reportParts(report("- **Скільки коштує переривання.** Аналітик: 25 хвилин. Скептик: цифри зайві. На висновок це не впливає: так чи так. **Оцінка:** слушно."), false).points;
    const d = diffPoints(before, after);
    expect([d.added, d.gone]).toEqual([[], []]);
    expect(d.kept[1]).toEqual({
      group: "dispute",
      title: "Скільки коштує переривання",
      body: "**Аналітик:** 25 хвилин.\n\n**Скептик:** цифри зайві. На висновок це не впливає: так чи так.\n\n**Оцінка:** слушно.",
    });
  });

  it("shows a question that became a conclusion as a change", () => {
    const d = diffPoints([{ group: "question", title: "Чи потрібна міграція", body: "" }], [{ group: "conclusion", title: "Чи потрібна міграція", body: "" }]);
    expect([d.added.length, d.gone.length, d.kept.length]).toEqual([1, 1, 0]);
  });
});

it("finds where a session's materials came from", () => {
  const at = (p: string, source: string) => ({ path: path.join("materials", p), source });
  expect(
    materialInputs("/s/one", [
      at("a.md", "/home/a.md"),
      at("docs-2/x/b.md", "/home/docs/x/b.md"),
      at("docs-2/c.md", "/home/docs/c.md"),
      at("url-1-example.md", "https://example.com/a"),
      at("up.pdf", "up.pdf"),
      at("pics/1.png", "pics/1.png"),
      at("previous-sessions/2026-old.md", "Попередня сесія: q"),
      at("project/app/PACK.md", "x"),
    ]),
  ).toEqual({
    files: ["/home/a.md", "/home/docs"],
    urls: ["https://example.com/a"],
    uploaded: [{ path: "/s/one/materials/up.pdf", label: "up.pdf" }, { path: "/s/one/materials/pics", label: "pics" }],
    previous: ["2026-old"],
  });
});

it("takes the person's own folders named like the ones Consilium makes", () => {
  const at = (p: string, source: string, origin?: MaterialOrigin) => ({ path: path.join("materials", p), source, ...(origin ? { origin } : {}) });
  const expected = { files: ["/home/project", "/home/previous-sessions"], urls: [], uploaded: [{ path: "/s/one/materials/project", label: "project" }], previous: ["2026-old"] };
  const old = [
    at("project/a.md", "/home/project/a.md"),
    at("previous-sessions/x.md", "/home/previous-sessions/x.md"),
    at("project/up.md", "project/up.md"),
    at("previous-sessions/2026-old.md", "Попередня сесія: q"),
    at("project/app/PACK.md", "app: context pack"),
    at("project/app/files/a.md", "project/a.md"),
  ];
  expect(materialInputs("/s/one", old)).toEqual(expected);
  const origins: MaterialOrigin[] = ["given", "given", "given", "previous", "project", "project"];
  expect(materialInputs("/s/one", old.map((m, i) => ({ ...m, source: i === 5 ? "/looks/like/a/file" : m.source, origin: origins[i]! })))).toEqual(expected);
});

describe("SeriesManager", () => {
  async function setup() {
    const root = await mkdtemp(path.join(os.tmpdir(), "consilium-series-"));
    const sessionsDir = path.join(root, "s");
    const file = path.join(root, "schedules.json");
    const agents = { create: fakeFactory().factory };
    const sessions = new SessionManager({ sessionsDir, createAgent: (req) => agents.create(req), ledger: null, configDirs: { builtin: BUILTIN_DIR, user: path.join(root, "u") } });
    const clock = { now: new Date() };
    const limits: { value: ProviderRateLimits[] } = { value: [] };
    const spaces: { value: Space[] } = { value: [] };
    const open = (devTools = false) => new SeriesManager({ devTools, sessions, file, limits: async () => limits.value, spaces: async () => spaces.value, now: () => clock.now });
    const series = open();
    const settle = async () => {
      for (let i = 0; i < 400; i++) {
        const l = await sessions.list();
        if (!l.some((s) => s.status === "running")) return l;
        await new Promise((r) => setTimeout(r, 10));
      }
      throw new Error("timed out");
    };
    const note = path.join(root, "note.md");
    await writeFile(note, "first text");
    const first = await sessions.start({ question: "Is it time?", panel: "smoke", files: [note] });
    await settle();
    /** Moves the clock to the planned time of the next run (plus some minutes). */
    const toNextRun = async (id: string, minutes = 1) => {
      clock.now = new Date(Date.parse((await series.get(id)).nextRunAt!) + minutes * 60_000);
    };
    const last = async (id: string) => (await series.get(id)).history.at(-1)!;
    const record = async (id: string) => JSON.parse(await readFile(path.join(sessionsDir, id, "transcript.json"), "utf8")) as SessionRecord;
    return { root, file, sessionsDir, sessions, series, open, clock, limits, spaces, settle, note, first, toNextRun, last, record, agents };
  }

  it("repeats a finished session: fresh files, the previous report, a report that says what changed", async () => {
    const { series, sessionsDir, first, note, toNextRun, settle, last, record } = await setup();
    const s = await series.create(first, daily);
    expect(s).toMatchObject({ question: "Is it time?", state: "active", runs: 1, live: false });
    await series.tick();
    expect((await series.get(s.id)).runs).toBe(1);

    await writeFile(note, "second text");
    await toNextRun(s.id);
    await series.tick();
    await settle();
    const run = await last(s.id);
    expect(run.id).not.toBe(first);
    expect(run).toMatchObject({ status: "done", confidence: 70 });
    expect(run.late).toBeUndefined();
    expect(run.previousAt).toBeDefined();
    expect(await readFile(path.join(sessionsDir, run.id, "materials", "note.md"), "utf8")).toBe("second text");
    expect(await readdir(path.join(sessionsDir, run.id, "materials", "previous-sessions"))).toEqual([`${first}.md`]);
    const rec = await record(run.id);
    const prompt = rec.result.turns.find((t) => t.kind === "synthesis")!.prompt;
    expect(prompt).toContain("What changed since last time");
    expect(prompt).toContain("<previous_report>");
    expect(rec.panel).toEqual((await record(first)).panel);

    await series.tick();
    expect((await series.get(s.id)).runs).toBe(2);
  });

  it.each(["the session", "a branch", "an older series", "an older branch", "an older branch of a deleted session"])("keeps a new secret out of a folder that an outside agent named: %s", async (from) => {
    const { root, file, sessions, sessionsDir, series, settle, last, record } = await setup();
    const dir = path.join(root, "app");
    await mkdir(dir);
    await writeFile(path.join(dir, "a.md"), "one");
    const agents = await sessions.start({ question: "And now?", panel: "smoke", files: [dir], requestedBy: "Codex" });
    await settle();
    // The person's branch is no longer the agent's session, but its files still are the agent's choice.
    const branch = await sessions.branch(agents, { afterRound: 0, note: "And if?", rounds: 1 });
    await settle();
    const first = from.includes("branch") ? (branch as { id: string }).id : agents;
    if (from.startsWith("an older branch")) {
      const id = (branch as { id: string }).id;
      const { noSecrets, ...rec } = await record(id);
      expect(noSecrets).toBe(true);
      await writeFile(path.join(sessionsDir, id, "transcript.json"), JSON.stringify(rec));
    }
    if (from.endsWith("deleted session")) await rm(path.join(sessionsDir, agents), { recursive: true });
    const s = await series.create(first, daily);
    if (from.startsWith("an older")) {
      const saved = JSON.parse(await readFile(file, "utf8")) as { series: { noSecrets?: true }[] };
      expect(saved.series[0]!.noSecrets).toBe(true);
      delete saved.series[0]!.noSecrets;
      await writeFile(file, JSON.stringify(saved));
    }
    await writeFile(path.join(dir, ".env"), "TOKEN=x");
    await series.runNow(s.id);
    await settle();
    expect(await readdir(path.join(sessionsDir, (await last(s.id)).id, "materials", "app"))).toEqual(["a.md"]);
  });

  describe("an older series, saved without a mark", () => {
    async function older(requestedBy?: string) {
      const s = await setup();
      const dir = path.join(s.root, "app");
      await mkdir(dir);
      await writeFile(path.join(dir, "a.md"), "one");
      const first = await s.sessions.start({ question: "And now?", panel: "smoke", files: [dir], ...(requestedBy ? { requestedBy } : {}) });
      await s.settle();
      s.clock.now = new Date();
      const { id } = await s.series.create(first, daily);
      await s.series.runNow(id);
      await s.settle();
      const run = (await s.last(id)).id;
      const rec = await s.record(run);
      delete rec.noSecrets;
      await writeFile(path.join(s.sessionsDir, run, "transcript.json"), JSON.stringify(rec));
      const saved = JSON.parse(await readFile(s.file, "utf8")) as { series: { noSecrets?: boolean }[] };
      delete saved.series[0]!.noSecrets;
      await writeFile(s.file, JSON.stringify(saved));
      await writeFile(path.join(dir, ".env"), "TOKEN=x");
      const forget = () => rm(path.join(s.sessionsDir, first), { recursive: true });
      const next = async () => {
        await s.series.runNow(id);
        await s.settle();
        return (await readdir(path.join(s.sessionsDir, (await s.last(id)).id, "materials", "app"))).sort();
      };
      const mark = async () => (JSON.parse(await readFile(s.file, "utf8")) as { series: { noSecrets?: boolean }[] }).series[0]!.noSecrets;
      return { ...s, id, forget, next, mark };
    }

    it("is protected when nobody can tell who named the files", async () => {
      const s = await older("Codex");
      await s.forget();
      expect(await s.next()).toEqual(["a.md"]);
      expect(await s.mark()).toBe(true);
    });

    it("stays the person's while its first session is there, and remembers it", async () => {
      const s = await older();
      expect(await s.next()).toEqual([".env", "a.md"]);
      expect(await s.mark()).toBe(false);
      await s.forget();
      expect(await s.next()).toEqual([".env", "a.md"]);
    });

    it.each([["Codex", true], [undefined, false]] as const)("gets its mark when the app starts, before its sessions are deleted: %s", async (by, expected) => {
      const s = await older(by);
      await s.open().tick();
      expect(await s.mark()).toBe(expected);
      await s.forget();
      expect(await s.next()).toEqual(by ? ["a.md"] : [".env", "a.md"]);
    });
  });

  it("keeps the person's own files whole after a branch whose source was deleted", async () => {
    const { root, sessions, sessionsDir, series, settle, last } = await setup();
    const dir = path.join(root, "app");
    await mkdir(dir);
    await writeFile(path.join(dir, ".env"), "TOKEN=x");
    const own = await sessions.start({ question: "And now?", panel: "smoke", files: [dir] });
    await settle();
    const { id } = (await sessions.branch(own, { afterRound: 0, note: "And if?", rounds: 1 })) as { id: string };
    await settle();
    await rm(path.join(sessionsDir, own), { recursive: true });
    const s = await series.create(id, daily);
    await series.runNow(s.id);
    await settle();
    expect(await readdir(path.join(sessionsDir, (await last(s.id)).id, "materials", "app"))).toEqual([".env"]);
  });

  it("reads a folder named project again on the next run", async () => {
    const { root, sessions, sessionsDir, series, settle, last } = await setup();
    const dir = path.join(root, "project");
    await mkdir(dir);
    await writeFile(path.join(dir, "a.md"), "one");
    const first = await sessions.start({ question: "And now?", panel: "smoke", files: [dir] });
    await settle();
    const s = await series.create(first, daily);
    await writeFile(path.join(dir, "a.md"), "two");
    await series.runNow(s.id);
    await settle();
    const run = await last(s.id);
    expect(run.id).not.toBe(first);
    expect(await readFile(path.join(sessionsDir, run.id, "materials", "project", "a.md"), "utf8")).toBe("two");
  });

  it("opens the list when the file is damaged, and keeps a copy of it before the next change", async () => {
    const { root, file, series, first } = await setup();
    const damaged = '{"series": [{"id": "series-1", "question": "Is it ti';
    await writeFile(file, damaged);
    expect(await series.list()).toEqual([]);
    expect(await readFile(file, "utf8")).toBe(damaged);
    await series.create(first, daily);
    expect(await series.list()).toHaveLength(1);
    const copies = (await readdir(root)).filter((f) => f.startsWith("schedules.json.unreadable-"));
    expect(copies).toHaveLength(1);
    expect(await readFile(path.join(root, copies[0]!), "utf8")).toBe(damaged);
  });

  it("runs once after the app was closed for several planned runs, and says so", async () => {
    const { series, open, first, toNextRun, settle, last } = await setup();
    const s = await series.create(first, daily);
    await toNextRun(s.id, 3 * 24 * 60);
    await series.stop();
    const again = open();
    await again.tick();
    await settle();
    await again.tick();
    expect((await again.get(s.id)).runs).toBe(2);
    expect(await last(s.id)).toMatchObject({ late: "closed" });
  });

  it("waits for the limit to reset, or skips the run", async () => {
    const { series, first, toNextRun, limits, clock, settle, last } = await setup();
    const s = await series.create(first, daily);
    await toNextRun(s.id);
    const due = (await series.get(s.id)).nextRunAt;
    const resetsAt = new Date(clock.now.getTime() + 2 * 60 * 60_000);
    const hot = ["claude", "gemini", "gpt"].map((provider) => ({ provider, at: clock.now.toISOString(), fiveHour: { percent: 51, resetsAt: resetsAt.toISOString() } }));
    limits.value = hot;
    await series.tick();
    expect(await series.get(s.id)).toMatchObject({ runs: 1, waiting: { due, reason: "limit" } });
    clock.now = new Date(resetsAt.getTime() + 2 * 60_000);
    await series.tick();
    await settle();
    expect((await series.get(s.id)).waiting).toBeUndefined();
    expect(await last(s.id)).toMatchObject({ due, late: "limit" });

    await series.update(s.id, { schedule: { ...daily, deferOnLimit: false } });
    await toNextRun(s.id);
    const skipped = (await series.get(s.id)).nextRunAt!;
    limits.value = hot.map((l) => ({ ...l, fiveHour: { percent: 80 } }));
    await series.tick();
    const after = await series.get(s.id);
    expect(after).toMatchObject({ runs: 2, missed: { due: skipped, reason: "limit" } });
    expect(Date.parse(after.nextRunAt!)).toBeGreaterThan(Date.parse(skipped));
  });

  it("tries again when a run cannot start, then gives up until the next time", async () => {
    const { series, sessionsDir, first, note, toNextRun, clock } = await setup();
    const s = await series.create(first, daily);
    const failed: string[] = [];
    series.onFailed((_s, e) => failed.push(e));
    await rm(note);
    const folders = (await readdir(sessionsDir)).length;
    await toNextRun(s.id);
    for (let i = 0; i < 3; i++) {
      await series.tick();
      clock.now = new Date(clock.now.getTime() + 11 * 60_000);
    }
    const d = await series.get(s.id);
    expect(d.missed).toMatchObject({ reason: "error", error: expect.stringContaining("material not found") as string });
    expect(d.waiting).toBeUndefined();
    expect(failed).toHaveLength(1);
    expect((await readdir(sessionsDir)).length).toBe(folders);
  });

  describe("a planned run in which nobody answered", () => {
    const offline = (agents: { create: AgentFactory }, how: "start" | "answer") => {
      const online = agents.create;
      agents.create = async (req) => new FakeAgent(req.name, () => ({ error: { kind: "auth", message: "offline" } }), how === "start");
      return { end: () => (agents.create = online) };
    };

    it.each(["start", "answer"] as const)("is tried three times, then given up until the next time (%s)", async (how) => {
      const { series, first, toNextRun, clock, settle, agents } = await setup();
      const s = await series.create(first, daily);
      const failed: string[] = [];
      series.onFailed((_s, e) => failed.push(e));
      offline(agents, how);
      await toNextRun(s.id);
      const due = (await series.get(s.id)).nextRunAt!;
      for (let i = 1; i <= 3; i++) {
        await series.tick();
        await settle();
        await series.idle();
        const d = await series.get(s.id);
        expect(d.runs).toBe(1 + i);
        expect(d.history.at(-1)).toMatchObject({ status: "failed" });
        if (i < 3) {
          expect(d.waiting).toMatchObject({ due, reason: "retry", tries: i, until: new Date(clock.now.getTime() + 10 * 60_000).toISOString() });
          expect(failed).toEqual([]);
          await series.tick();
          expect((await series.get(s.id)).runs).toBe(1 + i);
        }
        clock.now = new Date(clock.now.getTime() + 11 * 60_000);
      }
      const d = await series.get(s.id);
      expect(d.waiting).toBeUndefined();
      expect(d.missed).toMatchObject({ due, reason: "error" });
      expect(Date.parse(d.nextRunAt!)).toBeGreaterThan(clock.now.getTime());
      expect(failed).toHaveLength(1);
    });

    it("goes on as planned when the next try works", async () => {
      const { series, first, toNextRun, clock, settle, agents, last } = await setup();
      const s = await series.create(first, daily);
      const net = offline(agents, "start");
      await toNextRun(s.id);
      const due = (await series.get(s.id)).nextRunAt!;
      await series.tick();
      await settle();
      await series.idle();
      net.end();
      clock.now = new Date(clock.now.getTime() + 11 * 60_000);
      await series.tick();
      await settle();
      await series.idle();
      const d = await series.get(s.id);
      expect(d.waiting).toBeUndefined();
      expect(d.missed).toBeUndefined();
      expect(await last(s.id)).toMatchObject({ status: "done", due });
    });

    it("is not tried again once the person pauses the series", async () => {
      const { series, first, toNextRun, clock, settle, agents } = await setup();
      const s = await series.create(first, daily);
      offline(agents, "start");
      await toNextRun(s.id);
      await series.tick();
      await series.update(s.id, { state: "paused" });
      await settle();
      await series.idle();
      clock.now = new Date(clock.now.getTime() + 11 * 60_000);
      await series.tick();
      expect(await series.get(s.id)).toMatchObject({ state: "paused", runs: 2 });
    });
  });

  describe("uploaded files", () => {
    async function withUpload() {
      const env = await setup();
      const up = path.join(env.root, "up");
      await mkdir(path.join(up, "docs"), { recursive: true });
      await writeFile(path.join(up, "plan.md"), "the plan");
      await writeFile(path.join(up, "docs", "a.md"), "in a folder");
      const id = await env.sessions.start({ question: "With files?", panel: "smoke", uploaded: [{ path: path.join(up, "plan.md"), label: "plan.md" }, { path: path.join(up, "docs"), label: "docs" }] });
      await env.settle();
      await rm(up, { recursive: true });
      const runAgain = async (sid: string) => {
        const before = (await env.series.get(sid)).runs;
        await env.toNextRun(sid);
        await env.series.tick();
        await env.settle();
        await env.series.idle();
        expect((await env.series.get(sid)).runs).toBe(before + 1);
        const run = await env.last(sid);
        expect(run.status).toBe("done");
        const dir = path.join(env.sessionsDir, run.id, "materials");
        expect([await readFile(path.join(dir, "plan.md"), "utf8"), await readFile(path.join(dir, "docs", "a.md"), "utf8")]).toEqual(["the plan", "in a folder"]);
        expect((await env.record(run.id)).materials.map((m) => m.source).sort()).toContain("plan.md");
        return run.id;
      };
      /** A series as versions before this one stored it: the files stay in the first session. */
      const asBefore = async () => {
        const all = JSON.parse(await readFile(env.file, "utf8")) as { series: { uploaded: { path: string; label: string }[] }[] };
        for (const s of all.series) s.uploaded = ["plan.md", "docs"].map((n) => ({ path: path.join(env.sessionsDir, id, "materials", n), label: n }));
        await writeFile(env.file, JSON.stringify(all));
        await rm(`${env.file}.files`, { recursive: true, force: true });
      };
      return { ...env, id, runAgain, asBefore };
    }

    it("outlive the first session", async () => {
      const { series, sessions, id, runAgain } = await withUpload();
      const s = await series.create(id, daily);
      await sessions.remove(id);
      const second = await runAgain(s.id);
      await sessions.remove(second);
      await runAgain(s.id);
    });

    it("of a series made earlier are copied while its first session is still there", async () => {
      const { series, open, sessions, id, runAgain, asBefore } = await withUpload();
      const s = await series.create(id, daily);
      await asBefore();
      await series.stop();
      const next = open();
      await next.tick();
      await next.stop();
      await sessions.remove(id);
      await runAgain(s.id);
    });

    it("are dropped once a series has ended and its runs are deleted", async () => {
      const { series, open, sessions, file, id } = await withUpload();
      const s = await series.create(id, daily);
      expect(await readdir(`${file}.files`)).toEqual([s.id]);
      await series.update(s.id, { state: "stopped" });
      await sessions.remove(id);
      await series.stop();
      const next = open();
      await next.tick();
      await next.stop();
      expect(await readdir(`${file}.files`)).toEqual([]);
    });

    it("of a series whose first session is already gone come from a later run", async () => {
      const { series, sessions, id, runAgain, asBefore } = await withUpload();
      const s = await series.create(id, daily);
      await runAgain(s.id);
      await asBefore();
      await sessions.remove(id);
      await runAgain(s.id);
    });
  });

  it("pauses, resumes without catching up, changes and stops; the reports stay", async () => {
    const { series, first, toNextRun, clock } = await setup();
    const s = await series.create(first, daily);
    await toNextRun(s.id);
    expect((await series.update(s.id, { state: "paused" })).nextRunAt).toBeUndefined();
    expect(await series.hasActive()).toBe(false);
    await series.tick();
    clock.now = new Date(clock.now.getTime() + 3 * 24 * 60 * 60_000);
    const resumed = await series.update(s.id, { state: "active" });
    expect(Date.parse(resumed.nextRunAt!)).toBeGreaterThan(clock.now.getTime());
    expect(new Date((await series.update(s.id, { schedule: monday })).nextRunAt!).getDay()).toBe(1);
    await series.update(s.id, { state: "stopped" });
    expect(await series.list()).toMatchObject([{ id: s.id, state: "stopped", runs: 1 }]);
  });

  it("runs on demand, and refuses a second run at the same time", async () => {
    const { series, first, settle } = await setup();
    const s = await series.create(first, daily);
    const both = await Promise.allSettled([series.runNow(s.id), series.runNow(s.id)]);
    expect(both.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    await settle();
    expect((await series.get(s.id)).history).toHaveLength(2);
    await expect(series.create(first, daily)).rejects.toMatchObject({ status: 409 });
  });

  it("runs every 10 minutes in a dev build only, even while the release build holds the lock", async () => {
    const { series, open, clock, first, settle } = await setup();
    const often: Schedule = { ...daily, every: "10min" };
    await expect(series.create(first, often)).rejects.toMatchObject({ status: 400 });
    const dev = open(true);
    clock.now = new Date();
    const s = await dev.create(first, often);
    expect(Date.parse(s.nextRunAt!) - clock.now.getTime()).toBe(10 * 60_000);
    await expect(series.update(s.id, { schedule: often })).rejects.toMatchObject({ status: 400 });
    expect([await series.hasActive(), await dev.hasActive()]).toEqual([false, true]);
    for (const runs of [2, 3]) {
      clock.now = new Date(clock.now.getTime() + 10 * 60_000);
      await series.tick();
      expect((await dev.get(s.id)).runs).toBe(runs - 1);
      await dev.tick();
      await settle();
      expect((await dev.get(s.id)).runs).toBe(runs);
    }
    await dev.update(s.id, { schedule: daily });
    const back = await dev.update(s.id, { schedule: often });
    expect(Date.parse(back.nextRunAt!) - clock.now.getTime()).toBe(10 * 60_000);
  });

  it("leaves the schedules to the app that already runs them", async () => {
    const { series, open, file, first, toNextRun, settle } = await setup();
    const s = await series.create(first, daily);
    await series.tick();
    await toNextRun(s.id);
    const other = open();
    await other.tick();
    expect((await series.get(s.id)).runs).toBe(1);
    const old = new Date(Date.now() - 10 * 60_000);
    await utimes(`${file}.lock`, old, old);
    await other.tick();
    await settle();
    expect((await series.get(s.id)).runs).toBe(2);
    await series.stop();
    expect((await stat(`${file}.lock`)).isFile()).toBe(true);
    await other.stop();
    await expect(stat(`${file}.lock`)).rejects.toThrow();
  });

  it.each([
    ["reads the approved project files again without asking", "space"],
    ["reads the files of a project outside any space again", "outside"],
    ["does not read a space the person removed", "removed"],
    ["does not read a space removed before the series was made", "removed before"],
  ])("%s", async (_name, kind) => {
    const kept = !kind.startsWith("removed");
    const { spaces, root, series, sessionsDir, first, record, settle, toNextRun, last } = await setup();
    const project = path.join(root, "app");
    await mkdir(project);
    await writeFile(path.join(project, "README.md"), "# App v2");
    await writeFile(path.join(project, ".env"), "TOKEN=x");
    await writeFile(path.join(root, "private.md"), "outside the project");
    await symlink(path.join(root, "private.md"), path.join(project, "link.md"));
    await mkdir(path.join(project, "node_modules"));
    await writeFile(path.join(project, "node_modules", "x.md"), "skipped by the index");
    await symlink(path.join(project, "node_modules", "x.md"), path.join(project, "inner.md"));
    if (kind === "space" || kind === "removed") spaces.value = [{ id: "app-1", name: "app", path: project, selection: "librarian", budgetKb: 160, assets: false, agentNotes: false, createdAt: "" }];
    const rec = await record(first);
    rec.packs = [
      {
        project: { name: "app", root: project, commit: null, branch: null, dirty: false },
        summary: "",
        selection: "librarian",
        entries: ["README.md", ".env", "link.md", "inner.md"].map((p) => ({ path: p, reason: "overview", by: "librarian" as const, file: `materials/project/app-1/files/${p}`, bytes: 8 })),
        overBudget: [],
        notIncluded: [],
        agentNotes: [],
        budgetKb: 160,
        bytes: 8,
        ...(kind === "outside" ? {} : { dir: "materials/project/app-1" }),
        sha256: "",
        createdAt: "",
      },
    ];
    await writeFile(path.join(sessionsDir, first, "transcript.json"), JSON.stringify(rec));
    const s = await series.create(first, daily);
    if (!kept) spaces.value = [];
    await toNextRun(s.id);
    await series.tick();
    await settle();
    const run = await last(s.id);
    expect(run.status).toBe("done");
    const files = await readdir(path.join(sessionsDir, run.id, `materials/project/${kind === "outside" ? "app" : "app-1"}/files`)).catch(() => []);
    expect(files).toEqual(kept ? ["README.md"] : []);
    if (kept) expect(await readFile(path.join(sessionsDir, run.id, `materials/project/${kind === "outside" ? "app" : "app-1"}/files/README.md`), "utf8")).toContain("# App v2");
  });
});
