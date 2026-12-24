import { mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { AcpAgent, type AgentEvent } from "../src/agents/acp-agent.js";
import { fakeAcpAgent, type FakeScript } from "./fakes/fake-acp-agent.js";

async function setup(scripts: FakeScript[], cancelGraceMs?: number) {
  const workdir = await mkdtemp(path.join(os.tmpdir(), "consilium-test-"));
  const fake = fakeAcpAgent(scripts);
  const agent = new AcpAgent({ name: "fake", workdir, cancelGraceMs, connect: (app) => app.connect(fake.app) });
  await agent.start();
  return { agent, workdir, log: fake.log };
}

describe("AcpAgent", () => {
  it("initializes and collects streamed text", async () => {
    const { agent, log } = await setup([{ chunks: ["Hel", "lo"] }]);
    expect(agent.initializeResponse?.agentInfo?.name).toBe("fake-agent");
    const events: AgentEvent[] = [];
    const r = await agent.send("hi", { onEvent: (e) => events.push(e) });
    expect(r).toMatchObject({ ok: true, text: "Hello", stopReason: "end_turn" });
    expect(events.filter((e) => e.type === "text")).toHaveLength(2);
    expect(log.prompts).toEqual(["hi"]);
    await agent.close();
  });

  it("refuses to start when the agent is not in the required mode", async () => {
    const workdir = await mkdtemp(path.join(os.tmpdir(), "consilium-test-"));
    const ok = new AcpAgent({ name: "ok", workdir, requiredModeId: "locked", connect: (app) => app.connect(fakeAcpAgent([], { modeId: "locked" }).app) });
    await expect(ok.start()).resolves.toBeDefined();
    await ok.close();
    const bad = new AcpAgent({ name: "bad", workdir, requiredModeId: "locked", connect: (app) => app.connect(fakeAcpAgent([], { modeId: "agent" }).app) });
    await expect(bad.start()).rejects.toThrow(/mode "agent", expected "locked"/);
    await bad.close();
  });

  it("sends the role as a system prompt only to agents that advertise it", async () => {
    const workdir = await mkdtemp(path.join(os.tmpdir(), "consilium-test-"));
    const capable = fakeAcpAgent([], { systemPrompt: true });
    const a = new AcpAgent({ name: "a", workdir, systemPrompt: "You are the skeptic.", connect: (app) => app.connect(capable.app) });
    await a.start();
    expect(a.systemPromptApplied).toBe(true);
    expect(capable.log.systemPrompt).toEqual({ mode: "append", content: [{ type: "text", text: "You are the skeptic." }] });
    await a.close();

    const plain = fakeAcpAgent([]);
    const b = new AcpAgent({ name: "b", workdir, systemPrompt: "You are the skeptic.", connect: (app) => app.connect(plain.app) });
    await b.start();
    expect(b.systemPromptApplied).toBe(false);
    expect(plain.log.systemPrompt).toBeUndefined();
    await b.close();
  });

  it("returns the tokens the agent reported for the turn", async () => {
    const { agent } = await setup([{ chunks: ["a"], usage: { inputTokens: 5, outputTokens: 2, cachedReadTokens: 40, cachedWriteTokens: 0, totalTokens: 47 } }, { chunks: ["b"] }]);
    expect((await agent.send("one")).tokens).toEqual({ input: 5, output: 2, cachedRead: 40, cachedWrite: 0 });
    expect((await agent.send("two")).tokens).toBeUndefined();
    await agent.close();
  });

  it("keeps one session across turns", async () => {
    const { agent, log } = await setup([{ chunks: ["one"] }, { chunks: ["two"] }]);
    expect((await agent.send("a")).text).toBe("one");
    expect((await agent.send("b")).text).toBe("two");
    expect(log.prompts).toEqual(["a", "b"]);
    await agent.close();
  });

  it("allows a search tool once", async () => {
    const { agent, log } = await setup([{ chunks: ["ok"], permission: { kind: "search", title: "web search" } }]);
    const r = await agent.send("q");
    expect(log.permissionOutcome).toEqual({ outcome: "selected", optionId: "allow" });
    expect(r.events).toContainEqual(expect.objectContaining({ type: "permission", allowed: true, kind: "search" }));
    await agent.close();
  });

  it("rejects an edit tool", async () => {
    const { agent, log } = await setup([{ chunks: ["ok"], permission: { kind: "edit", title: "write file" } }]);
    const r = await agent.send("q");
    expect(log.permissionOutcome).toEqual({ outcome: "selected", optionId: "reject" });
    expect(r.events).toContainEqual(expect.objectContaining({ type: "permission", allowed: false, kind: "edit" }));
    await agent.close();
  });

  it("serves reads inside the workspace and refuses reads outside", async () => {
    const workdirProbe = await mkdtemp(path.join(os.tmpdir(), "consilium-test-"));
    const outside = path.join(workdirProbe, "secret.txt");
    await writeFile(outside, "nope");

    const { agent: a1, workdir, log: l1 } = await setup([]);
    await a1.close();
    const inside = path.join(workdir, "note.txt");
    await writeFile(inside, "line1\nline2\n");

    const fakeIn = fakeAcpAgent([{ chunks: ["x"], readPath: inside }]);
    const agentIn = new AcpAgent({ name: "in", workdir, connect: (app) => app.connect(fakeIn.app) });
    await agentIn.start();
    await agentIn.send("read");
    expect(fakeIn.log.readResult).toEqual({ ok: true, content: "line1\nline2\n" });
    await agentIn.close();

    const fakeOut = fakeAcpAgent([{ chunks: ["x"], readPath: outside }]);
    const agentOut = new AcpAgent({ name: "out", workdir, connect: (app) => app.connect(fakeOut.app) });
    await agentOut.start();
    const r = await agentOut.send("read");
    expect(fakeOut.log.readResult?.ok).toBe(false);
    expect(r.events).toContainEqual({ type: "fs_read", path: outside, allowed: false });
    await agentOut.close();
    expect(l1.prompts).toEqual([]);
  });

  it("cancels a turn that runs past the timeout", async () => {
    const { agent, log } = await setup([{ chunks: [], hang: true }]);
    const r = await agent.send("slow", { timeoutMs: 200 });
    expect(r.ok).toBe(false);
    expect(r.error?.kind).toBe("timeout");
    expect(log.cancelled).toBe(1);
    await agent.close();
  });

  it("never takes the late answer of a turn that ignored the cancellation for the next one", async () => {
    const { agent, log } = await setup([{ chunks: ["OLD1 ", "OLD2 "], answerAfterMs: 400 }, { chunks: ["new"] }, { chunks: ["third"] }], 100);
    const first = await agent.send("one", { timeoutMs: 100 });
    expect(first).toMatchObject({ ok: false, text: "", error: { kind: "timeout" } });
    const events: AgentEvent[] = [];
    expect(await agent.send("two", { timeoutMs: 5000, onEvent: (e) => events.push(e) })).toMatchObject({ ok: true, text: "new" });
    expect(events).toEqual([{ type: "text", text: "new" }]);
    expect(await agent.send("three")).toMatchObject({ ok: true, text: "third" });
    expect(log.prompts).toEqual(["one", "two", "three"]);
    await agent.close();
  });

  it("notices a given-up turn that ended between two prompts", async () => {
    const { agent } = await setup([{ chunks: [], answerAfterMs: 150 }, { chunks: ["new"] }], 50);
    await agent.send("one", { timeoutMs: 50 });
    await new Promise((r) => setTimeout(r, 150));
    expect(await agent.send("two", { timeoutMs: 500 })).toMatchObject({ ok: true, text: "new" });
    await agent.close();
  });

  it("does not prompt an agent again while its cancelled turn still runs", async () => {
    const { agent, log } = await setup([{ chunks: ["OLD"], answerAfterMs: 1000 }, { chunks: ["new"] }], 50);
    await agent.send("one", { timeoutMs: 50 });
    expect(await agent.send("two", { timeoutMs: 100 })).toMatchObject({ ok: false, text: "", error: { kind: "timeout" } });
    expect(log.prompts).toEqual(["one"]);
    await agent.close();
  });

  it("reports a failed prompt", async () => {
    const { agent } = await setup([{ chunks: [], fail: "usage limit reached" }]);
    const r = await agent.send("x");
    expect(r.ok).toBe(false);
    expect(r.error?.kind).toBe("rate_limit");
    await agent.close();
  });

  it("reports a missing agent binary as a spawn error", async () => {
    const workdir = await mkdtemp(path.join(os.tmpdir(), "consilium-test-"));
    const agent = new AcpAgent({ name: "missing", workdir, launch: { command: "definitely-not-a-real-binary-xyz", args: [] } });
    await expect(agent.start()).rejects.toMatchObject({ code: "ENOENT" });
    await agent.close();
  });
});

describe("AcpAgent over a real subprocess", () => {
  it("spawns, talks ndjson over stdio and shuts down", async () => {
    const workdir = await mkdtemp(path.join(os.tmpdir(), "consilium-test-"));
    const script = path.join(import.meta.dirname, "fakes", "fake-agent-process.ts");
    const agent = new AcpAgent({ name: "proc", workdir, launch: { command: process.execPath, args: ["--import", import.meta.resolve("tsx"), script] } });
    await agent.start(20_000);
    const r = await agent.send("hi", { timeoutMs: 10_000 });
    expect(r).toMatchObject({ ok: true, text: "from subprocess" });
    await agent.close();
  });
});

describe("AcpAgent that dies on start", () => {
  it("names the exit code and stderr in the error", async () => {
    const workdir = await mkdtemp(path.join(os.tmpdir(), "consilium-test-"));
    const agent = new AcpAgent({ name: "dead", workdir, launch: { command: process.execPath, args: ["-e", "console.error('npm error ENOTEMPTY'); process.exitCode = 66"] } });
    await expect(agent.start(10_000)).rejects.toThrow(/exit code 66: npm error ENOTEMPTY/);
    await agent.close();
  });
});

describe("session lockdown", () => {
  it("passes provider session _meta to session/new", async () => {
    const { CLAUDE_SESSION_META } = await import("../src/agents/providers.js");
    const workdir = await mkdtemp(path.join(os.tmpdir(), "consilium-test-"));
    const fake = fakeAcpAgent([]);
    const agent = new AcpAgent({ name: "meta", workdir, sessionMeta: CLAUDE_SESSION_META, connect: (app) => app.connect(fake.app) });
    await agent.start();
    expect(fake.log.sessionMeta).toEqual(CLAUDE_SESSION_META);
    expect(CLAUDE_SESSION_META.claudeCode.options.settingSources).toEqual([]);
    expect(CLAUDE_SESSION_META.claudeCode.options.settings.permissions.ask).toEqual(["Read", "Grep", "Glob"]);
    expect(CLAUDE_SESSION_META.claudeCode.options.disallowedTools).toEqual(expect.arrayContaining(["Bash", "Edit", "Write"]));
    await agent.close();
  });
});

describe("model selection over ACP", () => {
  const start = async (opts: { model?: string; modelSetAtLaunch?: boolean }) => {
    const workdir = await mkdtemp(path.join(os.tmpdir(), "consilium-test-"));
    const fake = fakeAcpAgent([], { models: { current: "auto", ids: ["auto", "pro", "flash"] } });
    const agent = new AcpAgent({ name: "m", workdir, connect: (app) => app.connect(fake.app), ...opts });
    return { agent, fake };
  };

  it("lists the agent's models, flattening groups", async () => {
    const { agent } = await start({});
    await agent.start();
    expect(agent.models).toEqual({ configId: "model", current: "auto", models: [{ id: "auto", name: "AUTO" }, { id: "pro", name: "PRO" }, { id: "flash", name: "FLASH" }] });
    await agent.close();
  });

  it("switches to the chosen model through session/set_config_option", async () => {
    const { agent, fake } = await start({ model: "pro" });
    await agent.start();
    expect(fake.log.configSets).toEqual(["model=pro"]);
    await agent.close();
  });

  it("does nothing when the agent already runs the chosen model", async () => {
    const { agent, fake } = await start({ model: "auto" });
    await agent.start();
    expect(fake.log.configSets).toEqual([]);
    await agent.close();
  });

  it("refuses a model the agent does not offer, naming the ones it does", async () => {
    const { agent } = await start({ model: "ultra" });
    await expect(agent.start()).rejects.toThrow(/"ultra" is not available.*auto, pro, flash/);
    await agent.close();
  });

  it("accepts an unlisted name when the model was already given at launch", async () => {
    const { agent, fake } = await start({ model: "sonnet", modelSetAtLaunch: true });
    await agent.start();
    expect(fake.log.configSets).toEqual([]);
    await agent.close();
  });

  it("continues an earlier session with session/resume and streams its answers", async () => {
    const workdir = await mkdtemp(path.join(os.tmpdir(), "consilium-test-"));
    const fake = fakeAcpAgent([{ chunks: ["still ", "here"] }], { resume: "ok", modeId: "locked" });
    const agent = new AcpAgent({ name: "r", workdir, requiredModeId: "locked", resumeSessionId: "old-1", connect: (app) => app.connect(fake.app) });
    await agent.start();
    expect(fake.log.resumed).toEqual(["old-1"]);
    expect(fake.log.created).toBe(0);
    expect(agent.resumed).toBe(true);
    expect(agent.sessionId).toBe("old-1");
    expect((await agent.send("go on")).text).toBe("still here");
    await agent.close();
  });

  it("opens a new session when resuming fails or is not offered", async () => {
    const workdir = await mkdtemp(path.join(os.tmpdir(), "consilium-test-"));
    const failing = fakeAcpAgent([], { resume: "fail" });
    const a = new AcpAgent({ name: "f", workdir, resumeSessionId: "gone", connect: (app) => app.connect(failing.app) });
    await a.start();
    expect([a.resumed, a.sessionId, failing.log.created]).toEqual([false, "s1", 1]);
    expect(a.resumeError).toBeTruthy();
    await a.close();

    const plain = fakeAcpAgent([]);
    const b = new AcpAgent({ name: "p", workdir, resumeSessionId: "old", connect: (app) => app.connect(plain.app) });
    await b.start();
    expect([b.resumed, plain.log.resumed.length, plain.log.created]).toEqual([false, 0, 1]);
    await b.close();
  });
});

