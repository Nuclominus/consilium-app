import { spawn, type ChildProcess } from "node:child_process";
import { access, mkdtemp, readFile, stat, utimes, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BUILTIN_DIR } from "../src/config/load.js";
import { runConsilium, type ConsiliumResult } from "../src/orchestrator/orchestrator.js";
import { SessionManager } from "../src/server/sessions.js";
import { claimSession, isOwned, OWNER_FILE, OWNER_TIMING } from "../src/session/owner.js";
import { CHECKPOINT_FILE, prepareSession } from "../src/session/run.js";
import { fakeFactory } from "./fakes/fake-agent.js";

const children: ChildProcess[] = [];
const timing = { ...OWNER_TIMING };
beforeEach(() => void Object.assign(OWNER_TIMING, { beatMs: 20, probeTicks: 10, probeTickMs: 20 }));
afterEach(() => {
  Object.assign(OWNER_TIMING, timing);
  for (const c of children.splice(0)) c.kill();
});

/** A live process that is not ours. */
function otherProcess(): number {
  const c = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
  children.push(c);
  return c.pid!;
}

async function deadPid(): Promise<number> {
  const c = spawn(process.execPath, ["-e", ""], { stdio: "ignore" });
  await new Promise((r) => c.once("exit", r));
  return c.pid!;
}

const old = new Date(Date.now() - 3_600_000);

async function ownedBy(dir: string, pid: number, beat = new Date()): Promise<string> {
  const file = path.join(dir, OWNER_FILE);
  await writeFile(file, JSON.stringify({ id: "other-owner", pid, host: os.hostname() }));
  await utimes(file, beat, beat);
  return file;
}

async function setup(scripts: Parameters<typeof fakeFactory>[0] = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), "consilium-owner-"));
  const sessionsDir = path.join(root, "s");
  const configDirs = { builtin: BUILTIN_DIR, user: path.join(root, "u") };
  const f = fakeFactory(scripts);
  const manager = (createAgent = f.factory) => new SessionManager({ sessionsDir, createAgent, ledger: null, configDirs });
  /** A session whose run was cut after the opening round. */
  const interrupted = async () => {
    const p = await prepareSession({ question: "q?", panel: "smoke" }, sessionsDir, configDirs);
    const saved: ConsiliumResult[] = [];
    await runConsilium({ question: p.question, panel: p.panel, roles: p.roles, scenario: p.scenario, materials: p.materials, workdir: p.dir, createAgent: fakeFactory().factory, onCheckpoint: (c) => saved.push(c), retryDelaysMs: [0] });
    await writeFile(path.join(p.dir, CHECKPOINT_FILE), JSON.stringify({ version: 1, prepared: { ...p, roles: [...p.roles] }, result: saved.find((c) => c.rounds.length === 1) }));
    return p;
  };
  return { sessionsDir, configDirs, f, manager, interrupted };
}

async function until<T>(read: () => Promise<T>, ok: (v: T) => boolean): Promise<T> {
  let v = await read();
  for (let i = 0; i < 200 && !ok(v); i++) {
    await new Promise((r) => setTimeout(r, 25));
    v = await read();
  }
  return v;
}

describe("a session another process runs", () => {
  it("is shown as running there and cannot be resumed or deleted", async () => {
    const { manager, interrupted } = await setup();
    const p = await interrupted();
    await ownedBy(p.dir, otherProcess());
    const sessions = manager();
    expect((await sessions.list())[0]).toMatchObject({ id: p.id, status: "running", elsewhere: true });
    const detail = await sessions.get(p.id);
    expect(detail).toMatchObject({ status: "running", elsewhere: true });
    expect(detail!.resumable).toBeUndefined();
    expect(await sessions.resume(p.id)).toBe("busy");
    await expect(sessions.remove(p.id)).rejects.toThrow(/running/);
  });

  it("is interrupted once its process is gone, and can be resumed", async () => {
    const { manager, interrupted } = await setup();
    const p = await interrupted();
    await ownedBy(p.dir, await deadPid());
    const sessions = manager();
    expect((await sessions.list())[0]).toMatchObject({ status: "interrupted" });
    expect(await sessions.resume(p.id)).toBe("started");
    await until(() => sessions.get(p.id), (d) => d?.status === "done");
    await expect(access(path.join(p.dir, OWNER_FILE))).rejects.toThrow();
  });

  it("is interrupted when another program got the pid of the dead owner", async () => {
    const { manager, interrupted } = await setup();
    const p = await interrupted();
    await ownedBy(p.dir, otherProcess(), old);
    const sessions = manager();
    expect((await until(() => sessions.list(), (l) => l[0]!.status === "interrupted"))[0]!.status).toBe("interrupted");
    expect(await sessions.resume(p.id)).toBe("started");
    await until(() => sessions.get(p.id), (d) => d?.status === "done");
  });

  it("is still running when its owner beats again after a sleep", async () => {
    const { manager, interrupted } = await setup();
    const p = await interrupted();
    const file = await ownedBy(p.dir, otherProcess(), old);
    setTimeout(() => void utimes(file, new Date(), new Date()), 60);
    expect(await manager().resume(p.id)).toBe("busy");
  });

  it("marks its own runs, and a second manager sees them as running", async () => {
    const { manager, f } = await setup();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const slow: typeof f.factory = async (req) => {
      const agent = await f.factory(req);
      const send = agent.send.bind(agent);
      return Object.assign(agent, { send: async (...a: Parameters<typeof send>) => (await gate, send(...a)) });
    };
    const first = manager(slow);
    const id = await first.start({ question: "q?", panel: "smoke" });
    const second = manager();
    expect((await until(() => second.list(), (l) => l.length > 0))[0]).toMatchObject({ id, status: "running", elsewhere: true });
    expect(await second.resume(id)).toBe("busy");
    release();
    expect((await until(() => second.list(), (l) => l[0]?.status === "done"))[0]!.status).toBe("done");
  });
});

describe("resuming twice", () => {
  it("starts one run", async () => {
    const { manager, interrupted, f } = await setup();
    const p = await interrupted();
    const sessions = manager();
    expect((await Promise.all([sessions.resume(p.id), sessions.resume(p.id)])).sort()).toEqual(["busy", "started"]);
    await until(() => sessions.get(p.id), (d) => d?.status === "done");
    expect(f.requests.filter((r) => r.name === "moderator")).toHaveLength(1);
  });

  it("starts one run from two processes", async () => {
    const { manager, interrupted } = await setup();
    const p = await interrupted();
    await ownedBy(p.dir, await deadPid());
    const results = await Promise.all([manager().resume(p.id), manager().resume(p.id), manager().resume(p.id)]);
    expect(results.filter((r) => r === "started")).toHaveLength(1);
  });
});

describe("a claim", () => {
  it("keeps its heartbeat and is gone after the release", async () => {
    const { interrupted } = await setup();
    const { dir } = await interrupted();
    const claim = await claimSession(dir);
    const file = path.join(dir, OWNER_FILE);
    await utimes(file, old, old);
    await until(() => stat(file), (s) => s.mtimeMs > old.getTime());
    expect((await stat(file)).mtimeMs).toBeGreaterThan(old.getTime());
    expect(await claimSession(dir)).toBeNull();
    await claim!.release();
    expect(await isOwned(dir)).toBe(false);
  });

  it("does not wait forever for an unreadable owner file", async () => {
    const { interrupted } = await setup();
    const { dir } = await interrupted();
    await writeFile(path.join(dir, OWNER_FILE), "{");
    expect(await isOwned(dir)).toBe(true);
    await utimes(path.join(dir, OWNER_FILE), old, old);
    const claim = await claimSession(dir);
    expect(claim).not.toBeNull();
    await claim!.release();
  });
});

describe("a session that ended before its first checkpoint", () => {
  it("stays in the list after a restart with the reason", async () => {
    const { manager, sessionsDir } = await setup();
    const sessions = manager(async () => {
      throw new Error("no binary");
    });
    const id = await sessions.start({ question: "q?", panel: "smoke", requestedBy: "Claude Code" });
    await until(() => sessions.get(id), (d) => d?.status === "failed");
    const later = manager();
    expect((await later.list())[0]).toMatchObject({ id, status: "failed", hasReport: false, requestedBy: "Claude Code" });
    const detail = await later.get(id);
    expect(detail!.events.at(-1)!.event).toMatchObject({ type: "failed", error: expect.stringMatching(/at least 2/) });
    expect(detail!.dropped.length).toBeGreaterThan(0);
    expect(detail!.dropped[0]!.reason).toMatch(/no binary/);
    expect(await later.resume(id)).toBe("missing");
    expect(await later.update(id, { title: "Renamed" })).toMatchObject({ title: "Renamed", status: "failed" });
    expect(JSON.parse(await readFile(path.join(sessionsDir, id, "transcript.json"), "utf8")).failure).toMatch(/at least 2/);
    expect(await later.remove(id)).toBe(true);
  });

  it("stays as stopped when it was cancelled while the context was prepared", async () => {
    const { manager, sessionsDir } = await setup();
    const sessions = manager();
    const space = { id: "sp", name: "Space", path: sessionsDir, selection: "keyword", budgetKb: 64, agentNotes: false, assets: false } as unknown as Parameters<typeof sessions.start>[2] extends (infer S)[] | undefined ? S : never;
    const id = await sessions.start({ question: "q?", panel: "smoke" }, undefined, [space]);
    expect(sessions.stop(id, "cancel")).toBe(true);
    const later = manager();
    expect((await until(() => later.list(), (l) => l.length > 0))[0]).toMatchObject({ id, status: "stopped" });
  });
});
