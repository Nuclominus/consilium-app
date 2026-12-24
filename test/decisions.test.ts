import type { AddressInfo } from "node:net";
import { mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ConnectionStore } from "../src/agents/connections.js";
import { BUILTIN_DIR } from "../src/config/load.js";
import { DecisionManager, type DecisionInput } from "../src/server/decisions.js";
import { createConsiliumServer } from "../src/server/server.js";
import type { SessionSummary } from "../src/server/sessions.js";
import { addMonths, dayOf, isDay, isDue, remindAt } from "../src/session/decision-dates.js";
import { countDecisions, dueFirst, listOrder, needsYear } from "../web/src/decisions.js";
import type { Decision } from "../web/src/types.js";
import { fakeFactory } from "./fakes/fake-agent.js";

const local = (y: number, m: number, d: number, h = 0, min = 0) => new Date(y, m - 1, d, h, min);

const zone = process.env.TZ;
const servers: { close: () => void }[] = [];
afterEach(() => {
  if (zone === undefined) delete process.env.TZ;
  else process.env.TZ = zone;
  for (const s of servers.splice(0)) s.close();
});

describe("review days", () => {
  it.each([
    ["2026-12-24", 1, "2027-01-24"],
    ["2027-01-31", 1, "2027-02-28"],
    ["2028-01-31", 1, "2028-02-29"],
    ["2027-03-31", 1, "2027-04-30"],
    ["2027-02-28", 1, "2027-03-28"],
    ["2026-12-31", 2, "2027-02-28"],
  ])("%s and %i month(s) more is %s", (day, n, expected) => {
    expect(addMonths(day, n)).toBe(expected);
  });

  it("takes only real days", () => {
    expect(["2027-02-28", "2028-02-29"].every(isDay)).toBe(true);
    expect(["2027-02-29", "2027-13-01", "2027-1-1", "", "tomorrow", "2027-01-01T00:00:00Z"].some(isDay)).toBe(false);
  });

  it("is due from local midnight, whatever the time zone", () => {
    const at = new Date("2027-01-14T22:30:00Z");
    process.env.TZ = "Europe/Kyiv";
    expect(dayOf(at)).toBe("2027-01-15");
    expect(isDue({ reviewOn: "2027-01-15" }, at)).toBe(true);
    process.env.TZ = "America/New_York";
    expect(dayOf(at)).toBe("2027-01-14");
    expect(isDue({ reviewOn: "2027-01-15" }, at)).toBe(false);
    expect(isDue({ reviewOn: "2027-01-01", verdict: "true" }, at)).toBe(false);
  });

  it("reminds at 9 in the morning local time on both sides of a clock change", () => {
    process.env.TZ = "Europe/Kyiv";
    expect(remindAt("2027-03-27").toISOString()).toBe("2027-03-27T07:00:00.000Z");
    expect(remindAt("2027-03-28").toISOString()).toBe("2027-03-28T06:00:00.000Z");
  });
});

const INPUT: DecisionInput = { title: "Move to PostgreSQL", decidedOn: "2026-12-24", expectation: "Support gets cheaper", reviewOn: "2027-01-15" };

const session = (id: string, over: Partial<SessionSummary> = {}): SessionSummary => ({ id, question: `Question ${id}?`, panelName: "Panel", status: "done", startedAt: "2026-12-20T10:00:00Z", hasReport: true, ...over });

async function setup(now = local(2026, 12, 24, 12)) {
  const root = await mkdtemp(path.join(os.tmpdir(), "consilium-decisions-"));
  const file = path.join(root, "decisions.json");
  const state = { now, sessions: [session("s1", { title: "Database" })] };
  const open = () => {
    const manager = new DecisionManager({ file, sessions: { list: async () => state.sessions }, now: () => state.now });
    const shown: string[][] = [];
    manager.onDue((due) => shown.push(due.map((d) => d.title)));
    return { manager, shown };
  };
  return { file, state, open, ...open() };
}

describe("the decision journal", () => {
  it("keeps decisions across a restart", async () => {
    const { manager, open } = await setup();
    const objection = { seat: "b", role: "Skeptic", index: 1, text: "Migration takes a year" };
    const made = await manager.create({ ...INPUT, session: "s1", objection });
    expect(made).toMatchObject({ ...INPUT, objection, report: { id: "s1", question: "Question s1?", title: "Database" } });
    expect(await open().manager.list()).toEqual([made]);
  });

  it("outlives its report, and can still be edited", async () => {
    const { manager, state } = await setup();
    const { id } = await manager.create({ ...INPUT, session: "s1" });
    state.sessions = [session("s1", { title: "Renamed" })];
    expect((await manager.list())[0]!.report).toEqual({ id: "s1", question: "Question s1?", title: "Renamed" });
    state.sessions = [];
    const gone = { id: "s1", question: "Question s1?", title: "Database", gone: true };
    expect((await manager.list())[0]!.report).toEqual(gone);
    expect(await manager.update(id, { session: "s1", title: "Edited" })).toMatchObject({ title: "Edited", report: gone });
    expect((await manager.update(id, { session: null })).report).toBeUndefined();
    await expect(manager.update(id, { session: "s1" })).rejects.toMatchObject({ status: 404 });
  });

  it("records a verdict with its day, changes it and takes it back", async () => {
    const { manager, state } = await setup();
    const { id } = await manager.create(INPUT);
    state.now = local(2027, 1, 16);
    expect(await manager.update(id, { verdict: "partly", outcome: "Half of it" })).toMatchObject({ verdict: "partly", outcome: "Half of it", reviewedOn: "2027-01-16" });
    state.now = local(2027, 1, 20);
    expect(await manager.update(id, { verdict: "false" })).toMatchObject({ verdict: "false", reviewedOn: "2027-01-16" });
    await expect(manager.postpone(id)).rejects.toMatchObject({ status: 409 });
    const back = await manager.update(id, { verdict: null });
    expect([back.verdict, back.reviewedOn, back.outcome]).toEqual([undefined, undefined, "Half of it"]);
  });

  it("postpones to a month from today, not from a long overdue day", async () => {
    const { manager, state } = await setup();
    const { id } = await manager.create(INPUT);
    state.now = local(2027, 3, 31, 10);
    expect(await manager.postpone(id, "Too early to tell")).toMatchObject({ reviewOn: "2027-04-30", outcome: "Too early to tell" });
  });

  it("refuses a review before the decision, also when only one of the days changes", async () => {
    const { manager } = await setup();
    await expect(manager.create({ ...INPUT, reviewOn: "2026-12-23" })).rejects.toMatchObject({ status: 400 });
    const { id } = await manager.create(INPUT);
    await expect(manager.update(id, { decidedOn: "2027-01-16" })).rejects.toMatchObject({ status: 400 });
    expect((await manager.list())[0]!.decidedOn).toBe("2026-12-24");
  });

  it("deletes for good and says when there is nothing to delete", async () => {
    const { manager } = await setup();
    const { id } = await manager.create(INPUT);
    expect([await manager.remove(id), await manager.remove(id)]).toEqual([true, false]);
    expect(await manager.list()).toEqual([]);
    await expect(manager.update(id, { title: "x" })).rejects.toMatchObject({ status: 404 });
  });

  it("keeps a copy of a damaged file instead of overwriting it", async () => {
    const { manager, file } = await setup();
    await writeFile(file, "{ half of");
    await manager.create(INPUT);
    const dir = path.dirname(file);
    const copy = (await readdir(dir)).find((f) => f.includes("unreadable"))!;
    expect(await readFile(path.join(dir, copy), "utf8")).toBe("{ half of");
  });
});

describe("the reminder", () => {
  it("comes once on the review day, from 9 in the morning", async () => {
    const { manager, shown, state } = await setup();
    await manager.create(INPUT);
    for (const now of [local(2027, 1, 14, 23), local(2027, 1, 15, 8, 59)]) {
      state.now = now;
      await manager.tick();
    }
    expect(shown).toEqual([]);
    state.now = local(2027, 1, 15, 9);
    await manager.tick();
    await manager.tick();
    expect(shown).toEqual([[INPUT.title]]);
  });

  it("brings everything that passed while the app was closed, once", async () => {
    const { manager, state, open } = await setup();
    await manager.create(INPUT);
    await manager.create({ ...INPUT, title: "Hire an engineer", reviewOn: "2027-01-10" });
    await manager.create({ ...INPUT, title: "Later", reviewOn: "2027-06-01" });
    state.now = local(2027, 2, 1, 7);
    const second = open();
    await second.manager.tick();
    expect(second.shown).toEqual([[INPUT.title, "Hire an engineer"]]);
    const third = open();
    await third.manager.tick();
    expect(third.shown).toEqual([]);
  });

  it("comes again after a postponement, and not for a checked decision", async () => {
    const { manager, shown, state } = await setup();
    const a = await manager.create(INPUT);
    const b = await manager.create({ ...INPUT, title: "Checked early" });
    await manager.update(b.id, { verdict: "true" });
    state.now = local(2027, 1, 15, 10);
    await manager.tick();
    await manager.postpone(a.id);
    state.now = local(2027, 2, 15, 10);
    await manager.tick();
    expect(shown).toEqual([[INPUT.title], [INPUT.title]]);
  });

  it("is not needed for a day the person has just set in the past", async () => {
    const { manager, shown, state } = await setup();
    const { id } = await manager.create({ ...INPUT, decidedOn: "2026-10-01", reviewOn: "2026-12-01" });
    await manager.tick();
    expect(shown).toEqual([]);
    await manager.update(id, { reviewOn: "2026-12-25" });
    state.now = local(2026, 12, 25, 9);
    await manager.tick();
    expect(shown).toHaveLength(1);
  });

  it("stays pending while nobody listens, as in the browser version", async () => {
    const { manager, state, file, open } = await setup();
    await manager.create(INPUT);
    state.now = local(2027, 1, 15, 10);
    await new DecisionManager({ file, sessions: { list: async () => [] }, now: () => state.now }).tick();
    const app = open();
    await app.manager.tick();
    expect(app.shown).toHaveLength(1);
  });
});

describe("the decisions API", () => {
  async function serve() {
    const root = await mkdtemp(path.join(os.tmpdir(), "consilium-decisions-api-"));
    const { server } = createConsiliumServer({
      sessionsDir: path.join(root, "sessions"),
      createAgent: fakeFactory().factory,
      webDir: path.join(root, "web"),
      ledger: null,
      configDirs: { builtin: BUILTIN_DIR, user: path.join(root, "user") },
      settingsFile: path.join(root, "user", "settings.json"),
      spacesFile: path.join(root, "user", "spaces.json"),
      connections: new ConnectionStore(path.join(root, "user", "connections.json"), {}, async () => null),
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    servers.push(server);
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/decisions`;
    return async (method: string, url = "", body?: unknown) => {
      const res = await fetch(base + url, { method, headers: { "x-consilium": "1", ...(body !== undefined ? { "content-type": "application/json" } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
      return { status: res.status, body: (await res.json()) as Record<string, unknown> & { length?: number } };
    };
  }

  it("creates, checks, postpones and deletes", async () => {
    const call = await serve();
    const made = await call("POST", "", { ...INPUT, objection: { role: "Finance", text: "" } });
    expect(made.status).toBe(201);
    const url = `/${String(made.body.id)}`;
    expect((await call("GET")).body).toEqual([made.body]);
    expect((await call("POST", `${url}/postpone`, { outcome: "Wait" })).body).toMatchObject({ outcome: "Wait" });
    expect((await call("PUT", url, { verdict: "true" })).body).toMatchObject({ verdict: "true" });
    expect((await call("DELETE", url)).body).toEqual({ removed: true });
    expect((await call("GET")).body).toEqual([]);
  });

  it("refuses bad input", async () => {
    const call = await serve();
    const bad = [{ ...INPUT, title: " " }, { ...INPUT, reviewOn: "2027-02-30" }, { ...INPUT, decidedOn: "2027-02-01" }, { ...INPUT, expectation: undefined }];
    for (const body of bad) expect((await call("POST", "", body)).status).toBe(400);
    expect((await call("POST", "", { ...INPUT, session: "missing" })).status).toBe(404);
    expect((await call("PUT", "/missing", { title: "x" })).status).toBe(404);
    expect((await call("PUT", "/missing", {})).status).toBe(400);
    expect((await call("GET", "/missing")).status).toBe(404);
  });
});

describe("the decisions page", () => {
  const d = (id: string, over: Partial<Decision>): Decision => ({ id, createdAt: "2026-12-01T10:00:00Z", title: id, decidedOn: "2026-12-01", expectation: "x", reviewOn: "2027-01-15", ...over });
  const now = local(2026, 12, 24, 12);
  const all = [
    d("old-check", { verdict: "true", reviewedOn: "2026-12-05" }),
    d("later", { reviewOn: "2027-03-01" }),
    d("overdue", { reviewOn: "2026-12-10" }),
    d("today", { reviewOn: "2026-12-24" }),
    d("new-check", { verdict: "false", reviewedOn: "2026-12-20" }),
  ];

  it("counts and orders: the due ones by day, then the waiting ones, then the latest checks", () => {
    expect(countDecisions(all)).toEqual({ all: 5, waiting: 3, checked: 2 });
    expect(dueFirst(all, now).map((x) => x.id)).toEqual(["overdue", "today"]);
    expect(listOrder(all, "all").map((x) => x.id)).toEqual(["overdue", "today", "later", "new-check", "old-check"]);
    expect(listOrder(all, "waiting").map((x) => x.id)).toEqual(["overdue", "today", "later"]);
    expect(listOrder(all, "checked").map((x) => x.id)).toEqual(["new-check", "old-check"]);
  });

  it("names the year only when the day alone would leave a doubt", () => {
    expect(["2026-01-23", "2027-01-15", "2027-09-15", "2025-12-30"].map((x) => needsYear(x, now))).toEqual([false, false, true, true]);
  });
});
