import { mkdir, mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { pathToFileURL } from "node:url";
import { symlink } from "node:fs/promises";
import { afterEach, describe, expect, it } from "vitest";
import { BUILTIN_DIR } from "../src/config/load.js";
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

async function setup() {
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
  return { root, origin, call, started };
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
    expect(tools.tools.map((t) => t.name)).toEqual(["consilium_options", "consilium_create_space", "consilium_start", "consilium_wait", "consilium_status", "consilium_note", "consilium_ask", "consilium_stop"]);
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

  it("starts a background server when nothing runs, and keeps asking it about its own sessions", async () => {
    const { origin, call } = await setup();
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
