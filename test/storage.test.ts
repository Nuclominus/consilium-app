import { chmod, link, mkdir, mkdtemp, readdir, readFile, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ConnectionStore } from "../src/agents/connections.js";
import { SpaceStore } from "../src/project/spaces.js";
import { SessionManager } from "../src/server/sessions.js";
import { saveSession, type SessionRecord } from "../src/session/store.js";
import { readSettings, writeSettings } from "../src/setup/setup.js";
import { appendTurn, summarizeLedger } from "../src/usage/ledger.js";
import { fakeFactory } from "./fakes/fake-agent.js";

const tmp = () => mkdtemp(path.join(os.tmpdir(), "consilium-storage-"));
const kept = async (dir: string) => (await readdir(dir)).filter((f) => f.includes(".unreadable-"));

const record = (title = "First"): SessionRecord =>
  ({ question: "q?", panel: { name: "p", scenario: "standard", participants: [] }, materials: [], result: { seats: [], moderator: { provider: "claude", usedFallback: false }, rounds: [], turns: [], dropped: [], stoppedEarly: null, userNotes: [], title, report: "R", startedAt: "2026-12-01T10:00:00.000Z", finishedAt: "2026-12-01T10:05:00.000Z" } }) as unknown as SessionRecord;

async function savedSession() {
  const root = await tmp();
  const dir = path.join(root, "one");
  await mkdir(dir);
  await saveSession(dir, record(), "# R");
  return { dir, transcript: path.join(dir, "transcript.json"), sessions: new SessionManager({ sessionsDir: root, createAgent: fakeFactory().factory, ledger: null }) };
}

/** A second name of the file as it is now: a write in place changes it, a replaced file does not. */
async function snapshot(file: string): Promise<() => Promise<string>> {
  await link(file, `${file}.before`);
  return () => readFile(`${file}.before`, "utf8");
}

describe("saved sessions", () => {
  it("replaces the transcript whole, so a crash never leaves half of it", async () => {
    const { dir, transcript, sessions } = await savedSession();
    const before = await snapshot(transcript);
    const was = await before();
    await sessions.update("one", { title: "Renamed" });
    expect(await before()).toBe(was);
    expect(JSON.parse(await readFile(transcript, "utf8")).result.title).toBe("Renamed");
    await saveSession(dir, record("Again"), "# R2");
    expect(await before()).toBe(was);
    expect((await readdir(dir)).filter((f) => f.endsWith(".tmp"))).toEqual([]);
  });

  it("keeps every one of several changes made at once", async () => {
    const { sessions } = await savedSession();
    for (let i = 0; i < 20; i++) {
      await Promise.all([sessions.update("one", { title: `T${i}` }), sessions.update("one", { pinned: i % 2 === 0 }), sessions.update("one", { space: `s${i}` })]);
      expect((await sessions.list())[0]).toMatchObject({ title: `T${i}`, space: `s${i}`, ...(i % 2 === 0 ? { pinned: true } : {}) });
    }
  });
});

describe("connections", () => {
  const store = (file: string) => new ConnectionStore(file, {}, async () => null);

  it("keeps a copy of a file it cannot read and says so", async () => {
    const dir = await tmp();
    const file = path.join(dir, "connections.json");
    await writeFile(file, '{"modes": {"claude": "api"}, "keys": {"claude"', { mode: 0o600 });
    const c = store(file);
    expect(await c.unreadable()).toBe(file);
    expect(await c.mode("claude")).toBe("subscription");
    expect(await kept(dir)).toEqual([]);
    await c.setMode("gemini", "api");
    const [copy] = await kept(dir);
    expect(await readFile(path.join(dir, copy!), "utf8")).toContain('"keys": {"claude"');
    expect((await stat(path.join(dir, copy!))).mode & 0o777).toBe(0o600);
    expect(await c.unreadable()).toBeNull();
    expect(await c.mode("gemini")).toBe("api");
  });

  it("does not overwrite a file it is not allowed to read", async () => {
    const file = path.join(await tmp(), "connections.json");
    await writeFile(file, '{"modes":{"claude":"api"}}');
    await chmod(file, 0);
    await expect(store(file).setMode("gemini", "api")).rejects.toThrow();
    await chmod(file, 0o600);
    expect(await readFile(file, "utf8")).toBe('{"modes":{"claude":"api"}}');
  });

  it("treats a missing file as no connections", async () => {
    expect(await store(path.join(await tmp(), "connections.json")).unreadable()).toBeNull();
  });

  it("keeps the changes of several providers made at once", async () => {
    const c = store(path.join(await tmp(), "connections.json"));
    await Promise.all([c.setMode("claude", "api"), c.setMode("gemini", "api"), c.setMode("gpt", "api"), c.saveKey("claude", "sk-1111")]);
    expect(await Promise.all([c.mode("claude"), c.mode("gemini"), c.mode("gpt")])).toEqual(["api", "api", "api"]);
    expect((await c.key("claude"))?.key).toBe("sk-1111");
  });
});

describe("settings and spaces", () => {
  it("keep a copy of a damaged file", async () => {
    const dir = await tmp();
    const settings = path.join(dir, "settings.json");
    const spaces = path.join(dir, "spaces.json");
    await writeFile(settings, '{"sessionsDir": "/data');
    await writeFile(spaces, '{"spaces": [{"id"');
    await writeSettings({ onboarded: true }, settings);
    await new SpaceStore(spaces).add({ path: dir });
    expect(await kept(dir)).toHaveLength(2);
    expect(await new SpaceStore(spaces).list()).toHaveLength(1);
  });

  it("keep several settings changed at once", async () => {
    const file = path.join(await tmp(), "settings.json");
    await Promise.all([writeSettings({ onboarded: true }, file), writeSettings({ allowAgents: true }, file), writeSettings({ sessionsDir: "/x" }, file)]);
    expect(await readSettings(file)).toEqual({ onboarded: true, allowAgents: true, sessionsDir: "/x" });
  });
});

describe("usage ledger", () => {
  it("skips damaged lines and does not glue a new entry to a cut one", async () => {
    const file = path.join(await tmp(), "ledger.jsonl");
    const entry = { at: "2026-12-05T10:00:00.000Z", session: "s1", provider: "claude", seat: "a", seconds: 60, ok: true };
    await appendTurn(file, entry);
    await writeFile(file, `${await readFile(file, "utf8")}null\n{"seat":"no date"}\n{"at":"2026-12-05T1`);
    await appendTurn(file, { ...entry, session: "s2" });
    expect(await summarizeLedger(file, "2026-12")).toEqual([{ provider: "claude", sessions: 2, turns: 2, failedTurns: 0, minutes: 2 }]);
  });
});
