import { cp, mkdir, mkdtemp, readdir, readFile, stat, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { pathToFileURL } from "node:url";
import { symlink } from "node:fs/promises";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BUILTIN_DIR } from "../src/config/load.js";
import { AgentBranchSchema } from "../src/server/schemas.js";
import { createConsiliumServer } from "../src/server/server.js";
import { runBridge } from "../src/mcp/bridge.js";
import { readAgentApi, removeAgentApi, writeAgentApi } from "../src/mcp/discovery.js";
import { runConsilium, type ConsiliumResult } from "../src/orchestrator/orchestrator.js";
import { CHECKPOINT_FILE, prepareSession } from "../src/session/run.js";
import { ConnectionStore } from "../src/agents/connections.js";
import { fakeFactory } from "./fakes/fake-agent.js";

const closers: (() => void)[] = [];
afterEach(() => {
  for (const c of closers.splice(0)) c();
});

const UI = "ui-token-ui-token-ui-token";
const AGENT = "agent-token-agent-token-agent";

async function setup(over: Partial<Parameters<typeof createConsiliumServer>[0]> = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), "consilium-agent-"));
  const started: { id: string; requestedBy: string }[] = [];
  const { server } = createConsiliumServer({
    sessionsDir: path.join(root, "sessions"),
    createAgent: fakeFactory().factory,
    webDir: path.join(root, "web"),
    ledger: null,
    configDirs: { builtin: BUILTIN_DIR, user: path.join(root, "user") },
    settingsFile: path.join(root, "user", "settings.json"),
    spacesFile: path.join(root, "user", "spaces.json"),
    connections: new ConnectionStore(path.join(root, "user", "connections.json"), {}, async () => null),
    token: UI,
    agentToken: AGENT,
    onAgentStart: (s) => started.push(s),
    ...over,
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  closers.push(() => server.close());
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = (p: string, token: string, body?: unknown) =>
    fetch(origin + p, {
      method: body === undefined ? "GET" : "POST",
      headers: { Authorization: `Bearer ${token}`, "x-consilium": "1", ...(body !== undefined ? { "content-type": "application/json" } : {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
  const quit = () => {
    server.close();
    server.closeAllConnections();
  };
  return { root, origin, call, started, quit };
}

/** A server that accepts agents, and a connected client. */
async function connected(over: Parameters<typeof setup>[0] = {}) {
  const s = await setup(over);
  await s.call("/api/setup", UI, { allowAgents: true });
  const c = client(s.origin);
  await c.request("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "claude-code" } });
  const finish = async (id: string) => (await c.tool("consilium_wait", { id, timeout_seconds: 60 })).structuredContent!;
  /** A finished session, the agent's or the person's. */
  const run = async (question: string, own = false) => {
    if (!own) {
      const id = (await c.tool("consilium_start", { question, panel: "smoke", rounds: 1 })).structuredContent!.id as string;
      await finish(id);
      return id;
    }
    const { id } = (await (await s.call("/api/sessions", UI, { question, panel: "smoke", rounds: 1 })).json()) as { id: string };
    await vi.waitFor(async () => expect(((await (await s.call(`/api/sessions/${encodeURIComponent(id)}`, UI)).json()) as { status: string }).status).toBe("done"), 30_000);
    return id;
  };
  return { ...s, c, finish, run };
}

/** An MCP client over in-memory stdio. */
function client(origin: string, cwd?: string, roots?: string[]) {
  const input = new PassThrough();
  const output = new PassThrough();
  const done = runBridge({ input, output, cwd: cwd ?? "/", locate: async () => ({ origin, token: AGENT, pid: process.pid, kind: "serve" }), launch: async () => false, pollMs: 20 });
  closers.push(() => input.end());
  const waiting = new Map<number, (v: Record<string, unknown>) => void>();
  const notes: Record<string, unknown>[] = [];
  let buf = "";
  output.on("data", (chunk: Buffer) => {
    buf += chunk.toString("utf8");
    let nl;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const msg = JSON.parse(buf.slice(0, nl)) as Record<string, unknown>;
      buf = buf.slice(nl + 1);
      if (msg.method === "roots/list" && roots) {
        input.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { roots: roots.map((r) => ({ uri: pathToFileURL(r).href })) } }) + "\n");
        continue;
      }
      if (typeof msg.id === "number" && waiting.has(msg.id)) waiting.get(msg.id)!(msg);
      else notes.push(msg);
    }
  });
  let next = 1;
  const request = (method: string, params?: unknown) =>
    new Promise<Record<string, unknown>>((resolve) => {
      const id = next++;
      waiting.set(id, resolve);
      input.write(JSON.stringify({ jsonrpc: "2.0", id, method, ...(params !== undefined ? { params } : {}) }) + "\n");
    });
  const tool = async (name: string, args: unknown = {}, meta?: unknown) => {
    const r = await request("tools/call", { name, arguments: args, ...(meta ? { _meta: meta } : {}) });
    return r.result as { content: { text: string }[]; structuredContent?: Record<string, unknown>; isError?: boolean };
  };
  return { request, tool, notes, done, input };
}

describe("agent API", () => {
  it("is closed until the person allows agents, and the agent token opens nothing else", async () => {
    const { call } = await setup();
    const off = await call("/api/agent/options", AGENT);
    expect(off.status).toBe(403);
    expect(((await off.json()) as { error: string }).error).toMatch(/Дозволити запуск агентами/);
    expect((await call("/api/sessions", AGENT)).status).toBe(404);
    expect((await call("/api/setup", AGENT)).status).toBe(404);
    // The UI token does not open the agent API, and the agent token cannot turn itself on.
    expect((await call("/api/agent/options", UI)).status).toBe(404);
    expect((await call("/api/setup", AGENT, { allowAgents: true })).status).toBe(404);
    const info = (await (await call("/api/setup", UI)).json()) as { allowAgents: boolean; agentBridge: { command: string } | null };
    expect(info.allowAgents).toBe(false);
    expect(info.agentBridge?.command).toMatch(/bin[/\\]consilium-mcp$/);
    expect((await call("/api/setup", UI, { allowAgents: true })).status).toBe(200);
    const on = await call("/api/agent/options", AGENT);
    expect(on.status).toBe(200);
    const o = (await on.json()) as { scenarios: { id: string }[]; panels: { id: string }[] };
    expect(o.scenarios.map((s) => s.id)).toContain("debate");
    expect(o.panels.map((p) => p.id)).toContain("expert");
  });

  it("keeps the person's own chats private from agents", async () => {
    const { call } = await setup();
    await call("/api/setup", UI, { allowAgents: true });
    const own = (await (await call("/api/sessions", UI, { question: "Моє питання", panel: "smoke", rounds: 0 })).json()) as { id: string };
    expect((await call(`/api/agent/sessions/${encodeURIComponent(own.id)}`, AGENT)).status).toBe(404);
  });
});

describe("consilium mcp", () => {
  it("starts a consilium with a scenario, waits for it and returns the report and its link", async () => {
    const { origin, call, started } = await setup();
    await call("/api/setup", UI, { allowAgents: true });
    const c = client(origin);
    const init = (await c.request("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "claude-code", version: "2.0" } })).result as {
      protocolVersion: string;
      capabilities: { tools: object };
    };
    expect(init.protocolVersion).toBe("2025-06-18");
    expect(init.capabilities.tools).toBeDefined();
    c.input.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");

    const tools = (await c.request("tools/list")).result as { tools: { name: string; inputSchema: { type: string; properties?: Record<string, unknown> } }[] };
    expect(tools.tools.map((t) => t.name)).toEqual([
      "consilium_options",
      "consilium_limits",
      "consilium_create_space",
      "consilium_start",
      "consilium_wait",
      "consilium_status",
      "consilium_list",
      "consilium_search",
      "consilium_note",
      "consilium_ask",
      "consilium_branch",
      "consilium_stop",
    ]);
    const startTool = tools.tools.find((t) => t.name === "consilium_start")!;
    expect(startTool.inputSchema.type).toBe("object");
    expect(Object.keys(startTool.inputSchema.properties ?? {})).toEqual(expect.arrayContaining(["question", "scenario", "depth", "space"]));

    const start = await c.tool("consilium_start", { question: "Чи переходити на pnpm?", scenario: "debate", rounds: 1 });
    expect(start.isError).toBeFalsy();
    const id = start.structuredContent!.id as string;
    expect(started).toEqual([{ id, question: "Чи переходити на pnpm?", requestedBy: "Claude Code" }]);

    const done = await c.tool("consilium_wait", { id, timeout_seconds: 60 }, { progressToken: "p1" });
    expect(done.structuredContent).toMatchObject({ id, status: "done", scenario: "debate", link: `consilium://session/${encodeURIComponent(id)}/report` });
    expect(done.structuredContent!.report).toBeTruthy();
    expect(done.content[0]!.text).toContain("--- Report ---");
    const file = done.structuredContent!.reportFile as string;
    expect(await readFile(file, "utf8")).toContain(done.structuredContent!.report as string);

    // After the report one participant can be asked; the report stays as it was.
    const people = done.structuredContent!.participants as { seat: string; role: string }[];
    expect(people.at(-1)!.seat).toBe("moderator");
    const asked = await c.tool("consilium_ask", { id, to: people[0]!.seat, question: "Чому саме так?" });
    expect(asked.isError).toBeFalsy();
    expect(asked.structuredContent).toMatchObject({ seat: people[0]!.seat, status: "answered" });
    const after = await c.tool("consilium_status", { id });
    expect(after.content[0]!.text).toContain("Чому саме так?");
    expect(after.structuredContent!.report).toBe(done.structuredContent!.report);
    const wrong = await c.tool("consilium_ask", { id, to: "nobody", question: "?" });
    expect(wrong.isError).toBe(true);
    expect(wrong.content[0]!.text).toContain("You can ask:");

    // The app's sidebar marks it as the agent's.
    const list = (await (await call("/api/sessions", UI)).json()) as { id: string; requestedBy?: string }[];
    expect(list.find((s) => s.id === id)?.requestedBy).toBe("Claude Code");
  });

  it("reports an interrupted consilium with what to do, instead of an empty status", async () => {
    const { root, origin, call } = await setup();
    await call("/api/setup", UI, { allowAgents: true });
    const dirs = { builtin: BUILTIN_DIR, user: path.join(root, "user") };
    const p = await prepareSession({ question: "q?", panel: "smoke", requestedBy: "Claude Code" }, path.join(root, "sessions"), dirs);
    const saved: ConsiliumResult[] = [];
    await runConsilium({ question: p.question, panel: p.panel, roles: p.roles, scenario: p.scenario, materials: p.materials, workdir: p.dir, createAgent: fakeFactory().factory, onCheckpoint: (c) => saved.push(c), retryDelaysMs: [0] });
    await writeFile(path.join(p.dir, CHECKPOINT_FILE), JSON.stringify({ version: 1, prepared: { ...p, roles: [...p.roles] }, result: { ...saved[1], title: undefined } }));
    const c = client(origin);
    await c.request("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "claude-code" } });
    const r = await c.tool("consilium_wait", { id: p.id, timeout_seconds: 5 });
    expect(r.structuredContent).toMatchObject({ status: "interrupted" });
    expect(r.content[0]!.text).toMatch(/^Consilium: interrupted before the report/);
    expect(r.content[0]!.text).toMatch(/press Continue/);
    expect(r.content[0]!.text).not.toContain("undefined");
  });

  it("waits for the person's approval when the agent names a space by its folder", async () => {
    const { root, origin, call } = await setup();
    await call("/api/setup", UI, { allowAgents: true });
    const project = path.join(root, "app");
    await mkdir(path.join(project, "src"), { recursive: true });
    await writeFile(path.join(project, "README.md"), "# App\n\nCache service.\n");
    const space = (await (await call("/api/spaces", UI, { path: project, name: "App" })).json()) as { id: string };
    const c = client(origin);
    await c.request("initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "codex" } });

    const missing = await c.tool("consilium_start", { question: "Q", panel: "smoke", space: "/nowhere" });
    expect(missing.isError).toBe(true);
    expect(missing.content[0]!.text).toMatch(/no such space.*App/);

    const start = await c.tool("consilium_start", { question: "Як кешувати?", panel: "smoke", rounds: 0, space: path.join(project, "src") });
    const id = start.structuredContent!.id as string;
    const waiting = await c.tool("consilium_wait", { id, timeout_seconds: 5 });
    expect(waiting.structuredContent!.status).toBe("review");
    expect(waiting.content[0]!.text).toMatch(/approve the project context/);
    const list = (await (await call("/api/sessions", UI)).json()) as { id: string; space?: string; requestedBy?: string }[];
    expect(list.find((s) => s.id === id)).toMatchObject({ space: space.id, requestedBy: "Codex" });

    // Notes wait in the queue while the person reviews the context.
    const note = await c.tool("consilium_note", { id, text: "Зваж вартість", to: "moderator" });
    expect(note.isError).toBeFalsy();
    expect(note.structuredContent).toMatchObject({ queued: true, to: "moderator" });

    const stopped = await c.tool("consilium_stop", { id, mode: "cancel" });
    expect(stopped.isError).toBeFalsy();
  });

  it("briefs the moderator at the start and refuses notes once the consilium is over", async () => {
    const { origin, call } = await setup();
    await call("/api/setup", UI, { allowAgents: true });
    const c = client(origin);
    await c.request("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "claude-code" } });

    const start = await c.tool("consilium_start", { question: "Redis чи Memcached?", panel: "smoke", rounds: 1, moderatorBrief: "Оціни насамперед вартість підтримки" });
    const id = start.structuredContent!.id as string;
    const done = await c.tool("consilium_wait", { id, timeout_seconds: 60 });
    expect(done.structuredContent!.status).toBe("done");

    const transcript = JSON.parse(await readFile(path.join(path.dirname(done.structuredContent!.reportFile as string), "transcript.json"), "utf8")) as {
      result: { moderatorNotes?: string[]; turns: { seat: string; kind: string; prompt: string }[] };
    };
    expect(transcript.result.moderatorNotes).toEqual(["Оціни насамперед вартість підтримки"]);
    const synthesis = transcript.result.turns.find((t) => t.kind === "synthesis")!;
    expect(synthesis.prompt).toContain("Оціни насамперед вартість підтримки");
    expect(transcript.result.turns.filter((t) => t.seat !== "moderator").map((t) => t.prompt).join("\n")).not.toContain("Оціни насамперед");

    const detail = (await (await call(`/api/sessions/${encodeURIComponent(id)}`, UI)).json()) as { events: { event: { type: string; to?: string; text?: string } }[] };
    expect(detail.events.map((e) => e.event)).toContainEqual(expect.objectContaining({ type: "user_note", to: "moderator", text: "Оціни насамперед вартість підтримки" }));

    const late = await c.tool("consilium_note", { id, text: "Ще одне" });
    expect(late.isError).toBe(true);
    expect(late.content[0]!.text).toMatch(/not running/);
  });

  it("takes the calling agent's own choice of project files as the shared pack, with no review", async () => {
    const { root, origin, call } = await setup();
    await call("/api/setup", UI, { allowAgents: true });
    const project = path.join(root, "proj");
    await mkdir(path.join(project, "src"), { recursive: true });
    await writeFile(path.join(project, "README.md"), "# Proj\n\nCache service.\n");
    await writeFile(path.join(project, "src", "cache.ts"), "export const a = 1;\nexport const b = 2;\nexport const c = 3;\n");
    await writeFile(path.join(project, ".env"), "TOKEN=secret\n");
    await writeFile(path.join(project, "CLAUDE.md"), "# rules\n");
    await writeFile(path.join(project, "big.md"), "x".repeat(20 * 1024));
    const space = (await (await call("/api/spaces", UI, { path: project, name: "Proj" })).json()) as { id: string };
    const c = client(origin);
    await c.request("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "claude-code" } });

    const bad = await c.tool("consilium_start", {
      question: "Q",
      panel: "smoke",
      context: {
        project,
        items: [
          { path: ".env", reason: "r" },
          { path: "CLAUDE.md", reason: "r" },
          { path: "../outside.md", reason: "r" },
          { path: "README.md", lines: { from: 5, to: 2 }, reason: "r" },
        ],
      },
    });
    expect(bad.isError).toBe(true);
    const lines = bad.content[0]!.text.split("\n").filter((l) => l.startsWith("- "));
    expect(lines).toHaveLength(4);
    expect(lines[0]).toMatch(/\.env: .*secret/);
    expect(lines[1]).toMatch(/CLAUDE\.md: agent instruction/);

    const big = await c.tool("consilium_start", { question: "Q", panel: "smoke", context: { project, budgetKb: 16, items: [{ path: "big.md", reason: "r" }] } });
    expect(big.isError).toBe(true);
    expect(big.content[0]!.text).toMatch(/over the 16 KB budget[\s\S]*big\.md/);

    const both = await c.tool("consilium_start", { question: "Q", panel: "smoke", space: "Proj", context: { project, items: [{ path: "README.md", reason: "r" }] } });
    expect(both.content[0]!.text).toMatch(/either space .* or context/);

    const start = await c.tool("consilium_start", {
      question: "Як кешувати?",
      panel: "smoke",
      rounds: 0,
      context: {
        project,
        summary: "Сервіс кешу на TypeScript.",
        items: [
          { path: path.join(project, "src", "cache.ts"), lines: { from: 2, to: 3 }, reason: "поточна реалізація" },
          { path: "README.md", reason: "огляд" },
        ],
      },
    });
    expect(start.isError).toBeFalsy();
    const id = start.structuredContent!.id as string;
    const done = await c.tool("consilium_wait", { id, timeout_seconds: 60 });
    expect(done.structuredContent!.status).toBe("done");
    const dir = path.dirname(done.structuredContent!.reportFile as string);
    const packMd = await readFile(path.join(dir, "materials", "project", "PACK.md"), "utf8");
    expect(packMd).toMatch(/Chosen by: the AI agent that works on this project/);
    expect(packMd).toContain("Сервіс кешу на TypeScript.");
    expect(packMd).toContain("src/cache.ts");
    expect(packMd).not.toContain("TOKEN=secret");
    expect(await readFile(path.join(dir, "report.md"), "utf8")).toMatch(/Відбір: агент, який працює з проєктом/);
    const list = (await (await call("/api/sessions", UI)).json()) as { id: string; space?: string }[];
    expect(list.find((s) => s.id === id)?.space).toBe(space.id);
  });

  it("refuses secrets in files, and tells what it left out of a folder", async () => {
    const { root, origin, call } = await setup();
    await call("/api/setup", UI, { allowAgents: true });
    const folder = path.join(root, "app");
    await mkdir(folder);
    await writeFile(path.join(folder, "README.md"), "# App\n");
    await writeFile(path.join(folder, ".env"), "TOKEN=secret\n");
    const c = client(origin);
    await c.request("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "claude-code" } });
    const refused = await c.tool("consilium_start", { question: "Q", panel: "smoke", rounds: 0, files: [path.join(folder, ".env")] });
    expect(refused.isError).toBe(true);
    expect(refused.content[0]!.text).toMatch(/look like secrets[\s\S]*\.env/);
    expect((await call("/api/agent/sessions", AGENT, { question: "Q", panel: "smoke", files: [path.join(folder, ".env")] })).status).toBe(400);
    expect(await (await call("/api/sessions", UI)).json()).toEqual([]);

    const start = await c.tool("consilium_start", { question: "Q", panel: "smoke", rounds: 0, files: [folder] });
    expect(start.structuredContent!.leftOut).toEqual([{ path: path.join(folder, ".env"), reason: "secret" }]);
    expect(start.content[0]!.text).toContain(`- ${path.join(folder, ".env")}: looks like a secret`);
    const id = start.structuredContent!.id as string;
    await c.tool("consilium_wait", { id, timeout_seconds: 60 });
    expect(await readdir(path.join(root, "sessions", id, "materials", "app"))).toEqual(["README.md"]);

    // The same places are closed as a project: names inside them need not look like secrets.
    const home = path.join(root, "home");
    await mkdir(path.join(home, ".config", "gh"), { recursive: true });
    await writeFile(path.join(home, ".config", "gh", "hosts.yml"), "token: x\n");
    vi.stubEnv("HOME", home);
    try {
      const gh = path.join(home, ".config", "gh");
      for (const project of [gh, home]) {
        const r = await call("/api/agent/sessions", AGENT, { question: "Q", panel: "smoke", context: { project, items: [{ path: path.join(gh, "hosts.yml"), reason: "r" }] } });
        expect(r.status).toBe(400);
        expect(((await r.json()) as { error: string }).error).toMatch(/context\.project is one project folder/);
      }
      expect((await call("/api/agent/spaces", AGENT, { path: gh })).status).toBe(400);
    } finally {
      vi.unstubAllEnvs();
    }

    // The person's own files are theirs to give.
    const own = (await (await call("/api/sessions", UI, { question: "Q", panel: "smoke", rounds: 0, files: [folder] })).json()) as { id: string };
    expect((await readdir(path.join(root, "sessions", own.id, "materials", "app"))).sort()).toEqual([".env", "README.md"]);
  });

  it("starts a background server when nothing runs, and keeps asking it about its own sessions", async () => {
    const { root, origin, call, quit } = await setup();
    await call("/api/setup", UI, { allowAgents: true });
    let current: { origin: string; token: string; pid: number; kind: "headless" } | null = null;
    let launched = 0;
    const input = new PassThrough();
    const output = new PassThrough();
    void runBridge({
      input,
      output,
      pollMs: 20,
      locate: async () => current,
      launch: async () => {
        launched++;
        setTimeout(() => (current = { origin, token: AGENT, pid: process.pid, kind: "headless" }), 50);
        return true;
      },
    });
    closers.push(() => input.end());
    const replies: Record<string, unknown>[] = [];
    output.on("data", (b: Buffer) => b.toString().split("\n").filter(Boolean).forEach((l) => replies.push(JSON.parse(l) as Record<string, unknown>)));
    const ask = async (id: number, name: string, args: unknown) => {
      input.write(JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } }) + "\n");
      for (let i = 0; i < 400 && !replies.some((r) => r.id === id); i++) await new Promise((r) => setTimeout(r, 25));
      return (replies.find((r) => r.id === id)!.result as { structuredContent: Record<string, unknown> }).structuredContent;
    };
    const s = await ask(1, "consilium_start", { question: "Q", panel: "smoke", rounds: 0 });
    expect(launched).toBe(1);
    // The app opens and takes over agent-api.json; this session still lives on the background server.
    current = { origin: "http://127.0.0.1:1", token: "other", pid: process.pid, kind: "headless" };
    const done = await ask(2, "consilium_wait", { id: s.id, timeout_seconds: 60 });
    expect(done.status).toBe("done");

    // The background server quits when idle; the app that runs now has the session in the same folder.
    const app = await setup({ sessionsDir: path.join(root, "sessions") });
    await app.call("/api/setup", UI, { allowAgents: true });
    current = { origin: app.origin, token: AGENT, pid: process.pid, kind: "headless" };
    quit();
    expect(await ask(3, "consilium_status", { id: s.id })).toMatchObject({ id: s.id, status: "done" });
  });

  it("puts the chat into the space of the project the agent works in, without a librarian", async () => {
    const { root, origin, call } = await setup();
    await call("/api/setup", UI, { allowAgents: true });
    const mono = path.join(root, "mono");
    const app = path.join(mono, "apps", "web");
    await mkdir(path.join(app, "src"), { recursive: true });
    await writeFile(path.join(mono, "README.md"), "# Mono\n");
    const outer = (await (await call("/api/spaces", UI, { path: mono, name: "Mono" })).json()) as { id: string };
    const inner = (await (await call("/api/spaces", UI, { path: app, name: "Web" })).json()) as { id: string };
    const link = path.join(root, "link-to-mono");
    await symlink(mono, link);
    const spaceOf = async (id: string) => ((await (await call("/api/sessions", UI)).json()) as { id: string; space?: string; status: string }[]).find((x) => x.id === id);
    const run = async (c: ReturnType<typeof client>, args: Record<string, unknown> = {}, roots = false) => {
      await c.request("initialize", { protocolVersion: "2025-06-18", capabilities: roots ? { roots: {} } : {}, clientInfo: { name: "claude-code" } });
      const s = await c.tool("consilium_start", { question: "Q", panel: "smoke", rounds: 0, ...args });
      return s.structuredContent!.id as string;
    };

    // The folder the client started the bridge in (Claude Code: the project), innermost space wins.
    const a = await run(client(origin, path.join(app, "src")));
    expect(await spaceOf(a)).toMatchObject({ space: inner.id });
    expect((await spaceOf(a))!.status).not.toBe("review");
    // MCP roots from the client win over the bridge's own folder; symlinks resolve.
    const b = await run(client(origin, "/", [link]), {}, true);
    expect((await spaceOf(b))?.space).toBe(outer.id);
    // An explicit cwd, and files from a project when nothing else says where.
    const c = await run(client(origin, "/"), { cwd: path.join(mono, "README.md") });
    expect((await spaceOf(c))?.space).toBe(outer.id);
    const d = await run(client(origin, "/"), { files: [path.join(mono, "README.md")] });
    expect((await spaceOf(d))?.space).toBe(outer.id);
    // Outside every space: no space.
    const e = await run(client(origin, os.tmpdir()));
    expect((await spaceOf(e))?.space).toBeUndefined();
  });

  it("creates a space for a project folder once, and refuses the home folder", async () => {
    const { root, origin, call } = await setup();
    await call("/api/setup", UI, { allowAgents: true });
    const project = path.join(root, "shop");
    await mkdir(project, { recursive: true });
    const c = client(origin, project);
    await c.request("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "claude-code" } });
    const made = await c.tool("consilium_create_space", { path: project, name: "Shop" });
    expect(made.structuredContent).toMatchObject({ created: true, space: { name: "Shop", path: project } });
    const again = await c.tool("consilium_create_space", { path: project });
    expect(again.structuredContent).toMatchObject({ created: false, space: { id: (made.structuredContent!.space as { id: string }).id } });
    const listed = (await (await call("/api/spaces", UI)).json()) as { spaces: { name: string }[] };
    expect(listed.spaces.map((x) => x.name)).toEqual(["Shop"]);
    expect((await c.tool("consilium_create_space", { path: os.homedir() })).isError).toBe(true);
    expect((await c.tool("consilium_create_space", { path: path.join(root, "missing") })).content[0]!.text).toMatch(/not found/);
    // The next consilium from that folder goes into the new space.
    const s = await c.tool("consilium_start", { question: "Q", panel: "smoke", rounds: 0 });
    const list = (await (await call("/api/sessions", UI)).json()) as { id: string; space?: string }[];
    expect(list.find((x) => x.id === s.structuredContent!.id)?.space).toBe((made.structuredContent!.space as { id: string }).id);
  });

  it("explains when the app is closed or agents are not allowed", async () => {
    const { origin } = await setup();
    const c = client(origin);
    await c.request("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "x" } });
    const r = await c.tool("consilium_options");
    expect(r.isError).toBe(true);
    expect(r.content[0]!.text).toMatch(/Дозволити запуск агентами/);

    const input = new PassThrough();
    const output = new PassThrough();
    void runBridge({ input, output, locate: async () => null, launch: async () => false });
    const line = new Promise<string>((res) => output.once("data", (b: Buffer) => res(b.toString())));
    input.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "consilium_options", arguments: {} } }) + "\n");
    expect(JSON.parse(await line).result).toMatchObject({ isError: true, content: [{ text: expect.stringMatching(/not running/) }] });
    input.end();
  });
});

describe("choices an agent makes for a run", () => {
  it("shows roles and participants, and models only when asked", async () => {
    const listModels = vi.fn(async () => ({ models: [{ id: "opus", name: "Opus" }], current: null }));
    const { c } = await connected({ listModels: listModels as never });
    const o = (await c.tool("consilium_options")).structuredContent as { roles: { id: string }[]; panels: { id: string; participants: object[] }[]; models?: object[] };
    expect(o.roles.map((r) => r.id)).toContain("skeptic");
    expect(o.panels.find((p) => p.id === "smoke")!.participants[0]).toMatchObject({ id: "analyst", role: "analyst", provider: "claude", model: "sonnet" });
    expect(o.models).toBeUndefined();
    expect(listModels).not.toHaveBeenCalled();
    const all = (await c.tool("consilium_options", { include_models: true })).structuredContent as { models: { provider: string; models: { id: string }[] }[] };
    expect(all.models).toHaveLength(3);
    expect(all.models[0]!.models).toEqual([{ id: "opus", name: "Opus" }]);
  });

  it("starts with its own line-up, moderator, models and an earlier report", async () => {
    const fake = fakeFactory();
    const { c, root, run, finish } = await connected({ createAgent: fake.factory });
    const before = await run("Перше питання");
    const start = await c.tool("consilium_start", {
      question: "Друге питання",
      panel: "smoke",
      rounds: 1,
      participants: [
        { provider: "gpt", role: "engineer" },
        { provider: "gemini", role: "economist", id: "money", model: "pro" },
      ],
      moderator: { provider: "gemini" },
      models: { p1: "gpt-x", "@moderator": "flash" },
      research: [],
      earlyStop: true,
      anonymous: false,
      previous: [before],
    });
    expect(start.isError, start.content[0]!.text).toBeFalsy();
    const id = start.structuredContent!.id as string;
    expect((await finish(id)).status).toBe("done");
    const rec = JSON.parse(await readFile(path.join(root, "sessions", id, "transcript.json"), "utf8")) as { panel: Record<string, unknown>; materials: { path: string }[] };
    expect(rec.panel).toMatchObject({
      participants: [
        { id: "p1", provider: "gpt", role: "engineer", model: "gpt-x" },
        { id: "money", provider: "gemini", role: "economist", model: "pro" },
      ],
      moderator: { provider: "gemini", model: "flash" },
      rounds: { critique: 1, early_stop: true },
      anonymous_critique: false,
    });
    expect(rec.materials.some((m) => m.path.includes("previous-sessions"))).toBe(true);
  });

  it("takes a panel from a file, but not how its agents are started", async () => {
    const fake = fakeFactory();
    const { c, root, finish } = await connected({ createAgent: fake.factory });
    const smoke = await readFile(path.join(BUILTIN_DIR, "panels", "smoke.yaml"), "utf8");
    const file = path.join(root, "mine.yaml");
    await writeFile(file, `transport: headless\n${smoke.replace("role: skeptic", "role: skeptic, transport: headless")}`);
    const start = await c.tool("consilium_start", { question: "Q", panel: file, rounds: 0 });
    expect(start.isError, start.content[0]!.text).toBeFalsy();
    expect((await finish(start.structuredContent!.id as string)).status).toBe("done");
    expect(new Set(fake.requests.map((r) => r.transport))).toEqual(new Set(["acp"]));

    await writeFile(path.join(root, "secrets.yaml"), "token: [x\n");
    const link = path.join(root, "panel.yaml");
    await symlink(path.join(root, "secrets.yaml"), link);
    const refused = await c.tool("consilium_start", { question: "Q", panel: link });
    expect(refused.isError).toBe(true);
    expect(refused.content[0]!.text).toMatch(/^panel: this file looks like a secret/);
  });

  it("explains a line-up it cannot start", async () => {
    const { c, call } = await connected();
    const seats = (role: string) => [{ provider: "claude", role }, { provider: "gpt", role: "skeptic" }];
    for (const role of ["../../secret", "/etc/role.yaml", "nobody"]) {
      const r = await c.tool("consilium_start", { question: "Q", panel: "smoke", participants: seats(role) });
      expect(r.isError).toBe(true);
      expect(r.content[0]!.text).toMatch(/no such role: .*Known roles: .*skeptic/);
    }
    expect((await call("/api/agent/sessions", AGENT, { question: "Q", panel: "smoke", participants: seats("analyst").slice(1) })).status).toBe(400);
    expect((await c.tool("consilium_start", { question: "Q", panel: "smoke", research: ["nobody"] })).isError).toBe(true);
    expect(await (await call("/api/sessions", UI)).json()).toEqual([]);
  });

  it("tells how much of the limits is used", async () => {
    const { c } = await connected();
    const r = await c.tool("consilium_limits");
    expect(r.isError).toBeFalsy();
    expect((r.structuredContent as { providers: { provider: string }[] }).providers.map((p) => p.provider).sort()).toEqual(["claude", "gemini", "gpt"]);
    expect(r.content[0]!.text).toMatch(/^claude: /m);
  });
});

describe("the person's own chats on the disk", () => {
  const SECRET = "Приватний висновок";
  async function withOwnChat(sessions = "sessions") {
    const dir = await mkdtemp(path.join(os.tmpdir(), "consilium-own-"));
    const app = path.join(dir, "app");
    const sessionsDir = path.join(app, sessions);
    await mkdir(path.join(app, "docs"), { recursive: true });
    await writeFile(path.join(app, "docs", "ours.md"), "# Our heading\n");
    const fake = fakeFactory({ moderator: () => `## ${SECRET}\nText.` });
    const s = await connected({ sessionsDir, createAgent: fake.factory });
    const own = await s.run("Моє питання", true);
    const start = (args: object) => s.call("/api/agent/sessions", AGENT, { question: "Q", panel: "smoke", rounds: 0, ...args });
    /** Everything the participants of a session could read. */
    const readable = async (id: string) => {
      const materials = path.join(sessionsDir, id, "materials");
      const names = await readdir(materials, { recursive: true }).catch(() => []);
      return (await Promise.all(names.map((n) => readFile(path.join(materials, n), "utf8").catch(() => "")))).join("\n");
    };
    return { ...s, app, dir, sessionsDir, own, start, readable, report: path.join(sessionsDir, own, "report.md") };
  }

  it("are refused in files, however they are named", async () => {
    const { app, dir, sessionsDir, own, start, report } = await withOwnChat();
    expect(await readFile(report, "utf8")).toContain(SECRET);
    const link = path.join(dir, "notes.md");
    const folderLink = path.join(dir, "notes");
    await symlink(report, link);
    await symlink(sessionsDir, folderLink);
    await mkdir(path.join(sessionsDir, ".uploads", "x"), { recursive: true });
    await writeFile(path.join(sessionsDir, ".uploads", "x", "a.txt"), "x");
    await writeFile(path.join(sessionsDir, ".schedules.json"), "{}");
    const other = path.join(app, "SESSIONS", own, "report.md");
    const named = [report, path.dirname(report), sessionsDir, link, folderLink, path.join(folderLink, own, "report.md"), path.join(sessionsDir, ".uploads", "x", "a.txt"), path.join(sessionsDir, ".schedules.json"), ...((await stat(other).catch(() => null)) ? [other] : [])];
    for (const f of named) {
      const r = await start({ files: [f] });
      expect(r.status, f).toBe(400);
      expect(((await r.json()) as { error: string }).error, f).toMatch(/previous/);
    }
  });

  it("are recognised in a folder that is no longer in use", async () => {
    const { app, dir, sessionsDir, own, start, finish, readable } = await withOwnChat();
    const old = path.join(dir, "old");
    await cp(path.join(sessionsDir, own), path.join(old, own), { recursive: true });
    await writeFile(path.join(old, ".schedules.json"), SECRET);
    await mkdir(path.join(old, "2026-01-02-1200-notes"));
    await writeFile(path.join(old, "2026-01-02-1200-notes", "ours.md"), "Just a dated folder");
    for (const f of [path.join(old, own), path.join(old, own, "report.md"), path.join(old, ".schedules.json")]) expect((await start({ files: [f] })).status, f).toBe(400);
    expect((await start({ context: { project: path.join(old, own), items: [{ path: "report.md", reason: "r" }] } })).status).toBe(400);
    const s = (await (await start({ files: [old, app] })).json()) as { id: string; leftOut: { path: string; reason: string }[] };
    expect(s.leftOut.map((l) => `${l.reason} ${l.path}`).sort()).toEqual([path.join(old, ".schedules.json"), path.join(old, own), sessionsDir].map((p) => `chats ${p}`).sort());
    await finish(s.id);
    expect(await readable(s.id)).toContain("Just a dated folder");
    expect(await readable(s.id)).not.toContain(SECRET);
  });

  it("stay out of a folder around them", async () => {
    const { app, sessionsDir, start, finish, readable } = await withOwnChat();
    const r = await start({ files: [app] });
    const s = (await r.json()) as { id: string; leftOut: object[]; error?: string };
    expect(r.status, s.error).toBe(201);
    expect(s.leftOut).toEqual([{ path: sessionsDir, reason: "chats" }]);
    await finish(s.id);
    expect(await readable(s.id)).toContain("Our heading");
    expect(await readable(s.id)).not.toContain(SECRET);
  });

  it("stay out of a project's pack and its index", async () => {
    const { app, sessionsDir, own, start, call, finish, readable } = await withOwnChat("docs/sessions");
    const item = (p: string) => ({ project: app, items: [{ path: p, reason: "r" }] });
    expect((await start({ context: item(`docs/sessions/${own}/report.md`) })).status).toBe(400);
    expect((await start({ context: { project: path.join(sessionsDir, own), items: [{ path: "report.md", reason: "r" }] } })).status).toBe(400);
    for (const p of [sessionsDir, path.join(sessionsDir, own)]) expect((await call("/api/agent/spaces", AGENT, { path: p })).status).toBe(400);
    const s = (await (await start({ context: item("docs/ours.md") })).json()) as { id: string };
    await finish(s.id);
    expect(await readable(s.id)).toContain("Our heading");
    expect(await readable(s.id)).not.toContain(SECRET);
  });

  it("stay out of the index a librarian reads for an agent, not for the person", async () => {
    const { app, own, start, call } = await withOwnChat("docs/sessions");
    await call("/api/agent/spaces", AGENT, { path: app, name: "App" });
    const space = ((await (await call("/api/spaces", UI)).json()) as { spaces: { id: string }[] }).spaces[0]!.id;
    const review = async (id: string) => {
      const get = async () => (await (await call(`/api/sessions/${encodeURIComponent(id)}`, UI)).json()) as { status: string; events: { event: { type: string; preview?: { project: { files: number } } } }[] };
      await vi.waitFor(async () => expect((await get()).status).toBe("review"), 20_000);
      return (await get()).events.find((e) => e.event.type === "context_ready")!.event.preview!.project.files;
    };
    expect(own).toBeTruthy();
    const agents = (await (await start({ space })).json()) as { id: string };
    expect(await review(agents.id)).toBe(1);
    const mine = (await (await call("/api/sessions", UI, { question: "Q", panel: "smoke", rounds: 0, spaces: [space] })).json()) as { id: string };
    expect(await review(mine.id)).toBeGreaterThan(1);
  });

  it("are still the person's to give, and an agent still passes its own report by id", async () => {
    const { report, call, run, start, sessionsDir } = await withOwnChat();
    const mine = await call("/api/sessions", UI, { question: "Q", panel: "smoke", rounds: 0, files: [report] });
    const { id } = (await mine.json()) as { id: string };
    expect(await readFile(path.join(sessionsDir, id, "materials", "report.md"), "utf8")).toContain(SECRET);
    const first = await run("Питання агента");
    expect((await start({ previous: [first] })).status).toBe(201);
  });
});

describe("sessions an agent finds again", () => {
  it("lists and searches the sessions agents started, never the person's", async () => {
    const { c, run, call } = await connected();
    const own = await run("Моя приватна капібара", true);
    const first = await run("Капібара перша");
    const second = await run("Капібара друга");

    const list = await c.tool("consilium_list");
    expect(list.structuredContent).toMatchObject({ total: 2, sessions: [{ id: second, requestedBy: "Claude Code", status: "done", hasReport: true }, { id: first }] });
    expect(list.content[0]!.text).toContain(`Session id: ${first}`);
    expect((await c.tool("consilium_list", { limit: 1 })).structuredContent).toMatchObject({ total: 2, sessions: [{ id: second }] });
    expect((await c.tool("consilium_list", { status: "running" })).structuredContent).toEqual({ total: 0, sessions: [] });
    expect((await c.tool("consilium_list", { space: "nowhere" })).isError).toBe(true);

    const found = await c.tool("consilium_search", { query: "капібара" });
    expect((found.structuredContent as { sessions: { id: string }[] }).sessions.map((s) => s.id).sort()).toEqual([first, second].sort());
    expect((await c.tool("consilium_search", { query: "приватна" })).structuredContent).toEqual({ total: 0, sessions: [] });

    // The server refuses too, whatever client asks.
    for (const p of ["sessions", `search?query=${encodeURIComponent("капібара")}`]) {
      const text = await (await call(`/api/agent/${p}`, AGENT)).text();
      expect(text).toContain(first);
      expect(text).not.toContain(own);
    }
    const id = encodeURIComponent(own);
    expect((await call(`/api/agent/sessions/${id}?report=0`, AGENT)).status).toBe(404);
    expect((await call(`/api/agent/sessions/${id}/branch`, AGENT, { afterRound: 0, note: "А якщо?" })).status).toBe(404);
    const missing = await call("/api/agent/sessions", AGENT, { question: "Q", panel: "smoke", previous: ["2020-01-01-none"] });
    const refused = await call("/api/agent/sessions", AGENT, { question: "Q", panel: "smoke", previous: [own] });
    expect([missing.status, refused.status]).toEqual([400, 400]);
    expect(((await refused.json()) as { error: string }).error).toBe(((await missing.json()) as { error: string }).error.replace("2020-01-01-none", own));
    expect(((await (await call("/api/sessions", UI)).json()) as unknown[]).length).toBe(3);
  });

  it("branches a finished session as its own, and never waits for the person to choose a model", async () => {
    const fake = fakeFactory();
    let refuse = false;
    const { c, run, finish, started } = await connected({
      createAgent: async (req) => {
        if (refuse && req.name.startsWith("moderator") && req.provider === "claude")
          return fakeFactory({ [req.name]: () => ({ error: { kind: "rate_limit", message: "The model `x` does not exist or you do not have access to it" } }) }).factory(req);
        return fake.factory(req);
      },
    });
    const id = await run("Чи переходити на pnpm?");
    refuse = true;
    const b = await c.tool("consilium_branch", { id, after_round: 0, note: "А якщо команда вдвічі менша?", rounds: 1 });
    expect(b.isError, b.content[0]!.text).toBeFalsy();
    const made = b.structuredContent!.id as string;
    expect(made).not.toBe(id);
    expect(started.at(-1)).toEqual({ id: made, question: "А якщо команда вдвічі менша?", requestedBy: "Claude Code" });
    const done = await finish(made);
    expect(done).toMatchObject({ status: "done", hasReport: true, branchOf: { id } });
    expect(done.report).toBeTruthy();
    expect((await c.tool("consilium_list")).structuredContent).toMatchObject({ total: 2, sessions: [{ id: made, branchOf: id }, { id }] });
    const wrong = await c.tool("consilium_branch", { id, after_round: 9, note: "?" });
    expect(wrong.isError).toBe(true);
    expect(wrong.content[0]!.text).toMatch(/no such round/);
  });

  it("asks an agent's branch for a condition and leaves the line-up to the person", () => {
    const participants = [{ keep: "a" }, { keep: "b" }];
    expect(AgentBranchSchema.safeParse({ afterRound: 0, note: " ", participants }).success).toBe(false);
    expect(AgentBranchSchema.parse({ afterRound: 0, note: "What if?", participants, moderator: { provider: "gpt" } })).toEqual({ afterRound: 0, note: "What if?", rounds: 1 });
  });

  it("tells the round, who answered and who dropped out, and leaves the report out on request", async () => {
    const fake = fakeFactory({ p3: "fail-start" });
    let open = () => {};
    const gate = new Promise<void>((r) => (open = r));
    const { c, finish } = await connected({
      createAgent: async (req) => {
        const agent = await fake.factory(req);
        if (req.name !== "p2") return agent;
        const send = agent.send.bind(agent);
        agent.send = async (...a: Parameters<typeof send>) => (await gate, send(...a));
        return agent;
      },
    });
    const participants = [{ provider: "claude", role: "analyst" }, { provider: "gemini", role: "skeptic" }, { provider: "gpt", role: "engineer" }];
    const id = (await c.tool("consilium_start", { question: "Q", panel: "smoke", rounds: 1, participants })).structuredContent!.id as string;
    try {
      await vi.waitFor(async () => {
        const s = await c.tool("consilium_status", { id });
        expect(s.structuredContent).toMatchObject({ status: "running", hasReport: false, progress: { stage: "answers", done: 1, of: 2, answered: [expect.any(String)], pending: [expect.any(String)] }, dropped: [{ seat: "p3" }] });
        expect(s.content[0]!.text).toMatch(/Progress: first answers[\s\S]*Answered: [\s\S]*Still working: [\s\S]*Dropped out: /);
      }, 20_000);
    } finally {
      open();
    }
    const done = await finish(id);
    expect(done.progress).toBeUndefined();
    expect((await c.tool("consilium_status", { id })).structuredContent!.report).toBe(done.report);
    const short = await c.tool("consilium_status", { id, include_report: false });
    expect(short.structuredContent).toMatchObject({ status: "done", hasReport: true });
    expect(short.structuredContent).not.toHaveProperty("report");
    expect(short.content[0]!.text).not.toContain("--- Report ---");
  });
});

describe("secrets", () => {
  it("keeps likely secrets out of the project index", async () => {
    const { isSecretPath } = await import("../src/project/indexer.js");
    for (const p of [".env", ".env.local", "config/prod.pem", "id_ed25519", "a/.ssh/config", "credentials.json", "secrets.yaml", ".npmrc", "release.keystore"]) expect(isSecretPath(p), p).toBe(true);
    for (const p of [".env.example", "src/env.ts", "keys.md", "docs/secrets.md", "README.md"]) expect(isSecretPath(p), p).toBe(false);
  });
});

describe("agent-api.json", () => {
  it("is written for this user only and removed only by its owner", async () => {
    const file = path.join(await mkdtemp(path.join(os.tmpdir(), "consilium-api-")), "agent-api.json");
    await writeAgentApi({ origin: "http://127.0.0.1:1", token: "t", pid: process.pid, kind: "serve" }, file);
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    expect(await readAgentApi(file)).toMatchObject({ token: "t" });
    await removeAgentApi(process.pid + 1, file);
    expect(await readAgentApi(file)).not.toBeNull();
    await removeAgentApi(process.pid, file);
    expect(await readAgentApi(file)).toBeNull();
    // A file left by a process that is gone is ignored.
    await writeAgentApi({ origin: "http://127.0.0.1:1", token: "t", pid: 2 ** 22 + 12345, kind: "app" }, file);
    expect(await readAgentApi(file)).toBeNull();
  });
});
