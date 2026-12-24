import { spawn } from "node:child_process";
import { chmod, mkdir, mkdtemp, readdir, readFile, rename, rm, stat, utimes, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { INDEX_FILE, INDEX_VERSION } from "../src/server/session-index.js";
import { SessionManager } from "../src/server/sessions.js";
import { summaryOf } from "../src/server/session-view.js";
import { OWNER_FILE } from "../src/session/owner.js";
import { CHECKPOINT_FILE } from "../src/session/run.js";
import { saveSession, type SessionRecord } from "../src/session/store.js";
import { fakeFactory } from "./fakes/fake-agent.js";

const tmp = () => mkdtemp(path.join(os.tmpdir(), "consilium-index-"));
const manager = (sessionsDir: string) => new SessionManager({ sessionsDir, createAgent: fakeFactory().factory, ledger: null });

const record = (title: string, more: Partial<SessionRecord> = {}): SessionRecord =>
  ({
    question: "q?",
    panel: { id: "own", name: "p", scenario: "standard", participants: [{ id: "a", deep_research: true }] },
    materials: [],
    result: { seats: [], moderator: { provider: "claude", usedFallback: false }, rounds: [], turns: [], dropped: [], stoppedEarly: null, userNotes: [], title, report: "R", startedAt: "2026-12-01T10:00:00.000Z", finishedAt: "2026-12-01T10:05:00.000Z" },
    ...more,
  }) as unknown as SessionRecord;

async function save(root: string, id: string, title = id, more: Partial<SessionRecord> = {}): Promise<string> {
  const dir = path.join(root, id);
  await mkdir(dir, { recursive: true });
  await saveSession(dir, record(title, more), "# R");
  return path.join(dir, "transcript.json");
}

type Index = { version: number; sessions: Record<string, { file: string; summary: { title?: string } }> };
const readIndex = async (root: string) => JSON.parse(await readFile(path.join(root, INDEX_FILE), "utf8")) as Index;
const titles = async (m: SessionManager) => Object.fromEntries((await m.list()).map((s) => [s.id, s.title]));

/** Puts a title into the index that the transcript does not have: whoever shows it did not read the transcript. */
async function mark(root: string, id: string, change: (i: Index) => void = () => {}): Promise<void> {
  const index = await readIndex(root);
  index.sessions[id]!.summary.title = "from the index";
  change(index);
  await writeFile(path.join(root, INDEX_FILE), JSON.stringify(index));
}

describe("session index", () => {
  it("serves unchanged sessions without reading their transcripts", async () => {
    const root = await tmp();
    await save(root, "one");
    await save(root, "two");
    expect(await titles(manager(root))).toEqual({ one: "one", two: "two" });
    await mark(root, "one");
    expect(await titles(manager(root))).toEqual({ one: "from the index", two: "two" });
  });

  it("keeps everything the sidebar searches, groups and marks by", async () => {
    const root = await tmp();
    const more = { space: "s", requestedBy: "Codex", evalRun: "e", pinned: true, series: { id: "x", due: "2026-12-01T10:00:00.000Z" }, parent: { id: "p", afterRound: 1, note: "n" } } as unknown as Partial<SessionRecord>;
    await save(root, "full", "Full", more);
    await save(root, "plain");
    const first = await manager(root).list();
    expect(await manager(root).list()).toEqual(first);
    // A change here is a change of what the index holds: raise INDEX_VERSION with it.
    expect([INDEX_VERSION, summaryOf("full", record("Full", more), true)]).toEqual([
      2,
      {
        id: "full",
        question: "q?",
        title: "Full",
        panelName: "p",
        panelId: "own",
        scenario: "standard",
        status: "done",
        startedAt: "2026-12-01T10:00:00.000Z",
        finishedAt: "2026-12-01T10:05:00.000Z",
        hasReport: true,
        space: "s",
        requestedBy: "Codex",
        evalRun: "e",
        pinned: true,
        deepResearch: true,
        parent: { id: "p", afterRound: 1, note: "n" },
        series: { id: "x", due: "2026-12-01T10:00:00.000Z" },
      },
    ]);
    expect(first.find((s) => s.id === "full")).toEqual(summaryOf("full", record("Full", more), true));
  });

  it.each([
    ["missing", (root: string) => rm(path.join(root, INDEX_FILE))],
    ["damaged", (root: string) => writeFile(path.join(root, INDEX_FILE), '{"version": 1, "sessions": {"one"')],
    ["from another version", (root: string) => mark(root, "one", (i) => (i.version = INDEX_VERSION + 1))],
    ["of another shape", (root: string) => writeFile(path.join(root, INDEX_FILE), JSON.stringify({ version: INDEX_VERSION, sessions: { one: { file: 1 }, two: null } }))],
  ])("is built again when it is %s", async (_, spoil) => {
    const root = await tmp();
    await save(root, "one");
    await manager(root).list();
    await spoil(root);
    expect(await titles(manager(root))).toEqual({ one: "one" });
    const index = await readIndex(root);
    expect(index.version).toBe(INDEX_VERSION);
    expect(Object.keys(index.sessions)).toEqual(["one"]);
    expect(index.sessions.one!.summary.title).toBe("one");
  });

  it("notices what other processes add, change and delete", async () => {
    const root = await tmp();
    const file = await save(root, "one", "aaa");
    await save(root, "two");
    const m = manager(root);
    await m.list();
    await save(root, "three");
    await rm(path.join(root, "two"), { recursive: true });
    await save(root, "one", "bbb");
    expect(await titles(m)).toEqual({ one: "bbb", three: "three" });
    // Written in place at the same length, with the old time put back.
    const was = await stat(file);
    await writeFile(file, (await readFile(file, "utf8")).replace("bbb", "ccc"));
    await utimes(file, was.atime, was.mtime);
    expect(await titles(m)).toEqual({ one: "ccc", three: "three" });
    expect(Object.keys((await readIndex(root)).sessions).sort()).toEqual(["one", "three"]);
  });

  it("follows the report file and a transcript that breaks", async () => {
    const root = await tmp();
    const file = await save(root, "one");
    const m = manager(root);
    expect((await m.list())[0]!.hasReport).toBe(true);
    await rename(path.join(root, "one", "report.md"), path.join(root, "one", "moved.md"));
    expect((await m.list())[0]!.hasReport).toBe(false);
    await rename(path.join(root, "one", "moved.md"), path.join(root, "one", "report.md"));
    expect((await m.list())[0]!.hasReport).toBe(true);
    await writeFile(file, "{");
    expect(await m.list()).toEqual([]);
    expect((await readIndex(root)).sessions).toEqual({});
  });

  it("never keeps a running, interrupted or externally run session", async () => {
    const root = await tmp();
    const dir = path.join(root, "one");
    await mkdir(dir);
    const { question, panel, result } = record("one");
    await writeFile(path.join(dir, CHECKPOINT_FILE), JSON.stringify({ version: 1, prepared: { id: "one", question, panel, materials: [], roles: [] }, result }));
    const m = manager(root);
    expect((await m.list())[0]).toMatchObject({ id: "one", status: "interrupted" });
    // This test's parent is a live process that is not ours.
    await writeFile(path.join(dir, OWNER_FILE), JSON.stringify({ id: "other", pid: process.ppid, host: os.hostname() }));
    expect((await m.list())[0]).toMatchObject({ status: "running", elsewhere: true });
    await expect(readIndex(root)).rejects.toThrow();
    await saveSession(dir, record("one"), "# R");
    expect((await m.list())[0]).toMatchObject({ status: "done", title: "one" });
    await rm(path.join(dir, "transcript.json"));
    await rm(path.join(dir, OWNER_FILE));
    expect((await m.list())[0]).toMatchObject({ status: "interrupted" });
  });

  it("shows a session of its own through its whole life", async () => {
    const root = await tmp();
    const m = manager(root);
    const id = await m.start({ question: "q?", panel: "smoke" });
    expect((await m.list())[0]).toMatchObject({ id, status: "running" });
    await m.outcome(id);
    expect((await m.list())[0]).toMatchObject({ id, status: "done" });
    await m.update(id, { title: "Renamed" });
    expect((await m.list())[0]!.title).toBe("Renamed");
    await m.remove(id);
    expect(await m.list()).toEqual([]);
  });

  it("works in a folder it cannot write to, and in a new folder", async () => {
    const [a, b] = [await tmp(), await tmp()];
    await save(a, "one", "in a");
    await save(b, "one", "in b");
    await chmod(a, 0o555);
    const m = manager(a);
    expect(await titles(m)).toEqual({ one: "in a" });
    expect(await titles(m)).toEqual({ one: "in a" });
    await chmod(a, 0o755);
    const late = m.list();
    m.setSessionsDir(b);
    expect((await late)[0]!.title).toBe("in a");
    expect(await titles(m)).toEqual({ one: "in b" });
    expect((await readIndex(b)).sessions.one!.summary.title).toBe("in b");
  });

  it("stays whole while several processes write it", async () => {
    const root = await tmp();
    const ids = Array.from({ length: 12 }, (_, i) => `s${i}`);
    for (const id of ids) await save(root, id);
    const script = path.join(import.meta.dirname, "fakes", "list-sessions.ts");
    const children = ["a", "b", "c"].map((name, i) => {
      const c = spawn(process.execPath, ["--import", "tsx", script, root, name, ...ids.slice(i * 4, i * 4 + 4)], { stdio: ["ignore", "ignore", "pipe"] });
      let error = "";
      c.stderr.on("data", (d) => (error += String(d)));
      return new Promise<string>((resolve) => c.on("close", (code) => resolve(code ? error || `exit ${code}` : "")));
    });
    let done = false;
    const finished = Promise.all(children).finally(() => (done = true));
    let seen = 0;
    while (!done) {
      const index = await readIndex(root).catch((e: NodeJS.ErrnoException) => (e.code === "ENOENT" ? null : Promise.reject(e)));
      if (index) seen++;
      await new Promise((r) => setTimeout(r, 2));
    }
    expect(await finished).toEqual(["", "", ""]);
    expect(seen).toBeGreaterThan(0);
    expect(await titles(manager(root))).toEqual(Object.fromEntries(ids.map((id, i) => [id, `${"abc"[Math.floor(i / 4)]}19`])));
    expect((await readdir(root)).filter((f) => f.endsWith(".tmp"))).toEqual([]);
  }, 30_000);
});
