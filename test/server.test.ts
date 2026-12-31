import http from "node:http";
import { mkdtemp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { BUILTIN_DIR } from "../src/config/load.js";
import { createConsiliumServer } from "../src/server/server.js";
import type { LoggedEvent } from "../src/server/sessions.js";
import { readLimits } from "../src/server/usage.js";
import { fakeFactory } from "./fakes/fake-agent.js";
import { ConnectionStore } from "../src/agents/connections.js";

const servers: { close: () => void }[] = [];
afterEach(() => {
  for (const s of servers.splice(0)) s.close();
});

async function setup(opts: { web?: boolean; slowMs?: number; changeable?: boolean; devTools?: boolean; listModels?: Parameters<typeof createConsiliumServer>[0]["listModels"] } = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), "consilium-server-"));
  const webDir = path.join(root, "web");
  if (opts.web) {
    await mkdir(path.join(webDir, "assets"), { recursive: true });
    await writeFile(path.join(webDir, "index.html"), "<!doctype html><title>app</title>");
    await writeFile(path.join(webDir, "assets", "app.js"), "console.log(1)");
  }
  const f = fakeFactory();
  const { server, sessions } = createConsiliumServer({
    sessionsDir: path.join(root, "sessions"),
    createAgent: opts.slowMs
      ? async (req) => {
          const a = await f.factory(req);
          const send = a.send.bind(a);
          a.send = async (p, o) => {
            await new Promise((r) => setTimeout(r, opts.slowMs));
            return send(p, o);
          };
          return a;
        }
      : f.factory,
    webDir,
    ledger: null,
    configDirs: { builtin: BUILTIN_DIR, user: path.join(root, "user") },
    settingsFile: path.join(root, "user", "settings.json"),
    spacesFile: path.join(root, "user", "spaces.json"),
    sessionsDirChangeable: opts.changeable,
    listModels: opts.listModels,
    devTools: opts.devTools,
    connections: new ConnectionStore(path.join(root, "user", "connections.json"), {}, async () => null),
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  servers.push(server);
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const post = (p: string, body: unknown, headers: Record<string, string> = { "x-consilium": "1" }) =>
    fetch(base + p, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
  return { base, post, root, f, sessions };
}

/** Reads the SSE stream until the session is saved. */
async function readEvents(url: string): Promise<LoggedEvent[]> {
  const res = await fetch(url);
  const text = await res.text();
  return text
    .split("\n\n")
    .map((block) => block.split("\n").find((l) => l.startsWith("data: ")))
    .filter((l): l is string => !!l)
    .map((l) => JSON.parse(l.slice(6)) as LoggedEvent)
    .filter((e) => typeof e.seq === "number");
}

describe("web server", () => {
  it("switches a provider to its API key without ever returning the key", async () => {
    const { base } = await setup();
    const put = (body: unknown, headers: Record<string, string> = { "x-consilium": "1", "content-type": "application/json" }) =>
      fetch(`${base}/api/connections/claude`, { method: "PUT", headers, body: JSON.stringify(body) });
    expect((await put({ mode: "api" }, { "content-type": "application/json" })).status).toBe(403);
    const res = await put({ mode: "api" });
    expect(res.status).toBe(200);
    const agent = (await res.json()) as { mode: string; keySource: string | null; ready: boolean; detail?: string };
    expect(agent).toMatchObject({ mode: "api", keySource: null, ready: false });
    expect((await put({ key: "has spaces in it" })).status).toBe(400);
    expect((await fetch(`${base}/api/connections/nope`, { method: "PUT", headers: { "x-consilium": "1", "content-type": "application/json" }, body: "{}" })).status).toBe(404);
    const status = (await (await fetch(`${base}/api/setup`)).json()) as { agents: { provider: string; mode: string }[] };
    expect(status.agents.find((a) => a.provider === "claude")?.mode).toBe("api");
    expect(status.agents.find((a) => a.provider === "gemini")?.mode).toBe("subscription");
  });

  it("keeps onboarding state and moves the sessions folder only where allowed", async () => {
    const fixed = await setup();
    const status = (await (await fetch(`${fixed.base}/api/setup`)).json()) as { agents: { provider: string; install: string }[]; onboarded: boolean; sessionsDirChangeable: boolean };
    expect(status.agents.map((a) => a.provider)).toEqual(["claude", "gemini", "gpt"]);
    expect(status.agents.every((a) => a.install.length > 0)).toBe(true);
    expect(status.onboarded).toBe(false);
    expect(status.sessionsDirChangeable).toBe(false);
    expect((await fixed.post("/api/setup", { onboarded: true })).status).toBe(200);
    expect(((await (await fetch(`${fixed.base}/api/setup`)).json()) as { onboarded: boolean }).onboarded).toBe(true);
    expect((await fixed.post("/api/setup", { sessionsDir: path.join(fixed.root, "elsewhere") })).status).toBe(403);

    const app = await setup({ changeable: true });
    const dir = path.join(app.root, "My Sessions");
    expect((await app.post("/api/setup", { sessionsDir: "relative/dir" })).status).toBe(400);
    expect((await app.post("/api/setup", { sessionsDir: dir })).status).toBe(200);
    const res = await app.post("/api/sessions", { question: "Демо?", panel: "smoke", rounds: 0, demo: true });
    const { id } = (await res.json()) as { id: string };
    await readEvents(`${app.base}/api/sessions/${encodeURIComponent(id)}/events`);
    // Demo agents answered, not the fake factory, and the session landed in the new folder.
    expect(app.f.requests.length).toBe(0);
    const { stat } = await import("node:fs/promises");
    expect((await stat(path.join(dir, id, "report.md"))).isFile()).toBe(true);
  }, 30_000);

  it("takes a question that starts with an @-mention as text, not as a file path", async () => {
    const { base, post } = await setup();
    const question = "@Gorod та @Little-One-Tracker ці проєкти написані на KMP?";
    const res = await post("/api/sessions", { question, panel: "smoke", rounds: 0 });
    expect(res.status).toBe(201);
    const { id } = (await res.json()) as { id: string };
    const detail = (await (await fetch(`${base}/api/sessions/${encodeURIComponent(id)}`)).json()) as { question: string };
    expect(detail.question).toBe(question);
    await readEvents(`${base}/api/sessions/${encodeURIComponent(id)}/events`);
  });

  it("takes uploaded context files and folders into the session", async () => {
    const { base, post } = await setup();
    const { id: upload } = (await (await post("/api/uploads", {})).json()) as { id: string };
    const put = (rel: string, body: string, headers: Record<string, string> = { "x-consilium": "1", "content-type": "application/octet-stream" }) =>
      fetch(`${base}/api/uploads/${upload}?path=${encodeURIComponent(rel)}`, { method: "PUT", headers, body });
    expect((await put("notes.md", "# Нотатки")).status).toBe(200);
    expect((await put("docs/a.txt", "A")).status).toBe(200);
    expect((await put("docs/sub/b.txt", "B")).status).toBe(200);
    expect((await put("drop.txt", "x")).status).toBe(200);
    // Paths stay inside the upload, and file bodies need the CSRF header too.
    expect((await put("../escape.txt", "x")).status).toBe(400);
    expect((await put("ok.txt", "x", { "content-type": "application/octet-stream" })).status).toBe(403);
    expect((await put("ok.txt", "x", { "x-consilium": "1", "content-type": "application/json" })).status).toBe(415);
    const del = await fetch(`${base}/api/uploads/${upload}?path=drop.txt`, { method: "DELETE", headers: { "x-consilium": "1" } });
    expect(del.status).toBe(200);

    const res = await post("/api/sessions", { question: "Що в нотатках?", panel: "smoke", rounds: 0, upload });
    expect(res.status).toBe(201);
    const { id } = (await res.json()) as { id: string };
    const detail = (await (await fetch(`${base}/api/sessions/${encodeURIComponent(id)}`)).json()) as { materials: { name: string; source: string }[] };
    expect(detail.materials.map((m) => m.source).sort()).toEqual([path.join("docs", "a.txt"), path.join("docs", "sub", "b.txt"), "notes.md"]);
    // The upload is gone once the session has its own copy.
    expect((await put("late.txt", "x")).status).toBe(404);
    await readEvents(`${base}/api/sessions/${encodeURIComponent(id)}/events`);
  });

  it("lists each provider's models and starts seats on the chosen ones", async () => {
    const asked: string[] = [];
    const { base, post, f } = await setup({
      listModels: async (provider) => {
        asked.push(provider);
        return { provider, models: [{ id: "pro", name: "Pro" }], current: "auto" };
      },
    });
    const models = (await (await fetch(`${base}/api/models?provider=gemini`)).json()) as { models: { id: string }[]; current: string };
    expect(models).toMatchObject({ current: "auto", models: [{ id: "pro" }] });
    expect(asked).toEqual(["gemini"]);
    expect((await fetch(`${base}/api/models?provider=nope`)).status).toBe(400);

    const meta = (await (await fetch(`${base}/api/meta`)).json()) as { panels: { id: string; participants: { id: string }[] }[] };
    const seat = meta.panels.find((p) => p.id === "smoke")!.participants[1]!.id;
    const res = await post("/api/sessions", { question: "Чи варто?", panel: "smoke", rounds: 0, models: { [seat]: "pro", "@moderator": "opus" } });
    expect(res.status).toBe(201);
    const { id } = (await res.json()) as { id: string };
    await readEvents(`${base}/api/sessions/${encodeURIComponent(id)}/events`);
    expect(f.requests.find((r) => r.name.length > 0 && r.model === "pro")).toBeTruthy();
    expect(f.requests.some((r) => r.model === "opus")).toBe(true);

    const bad = await post("/api/sessions", { question: "x", panel: "smoke", models: { ghost: "pro" } });
    expect(bad.status).toBeGreaterThanOrEqual(400);
  });

  it("lists presets for the setup screen", async () => {
    const { base } = await setup();
    const meta = (await (await fetch(`${base}/api/meta`)).json()) as { panels: { id: string; participants: { roleTitle: string }[] }[]; scenarios: { id: string }[] };
    expect(meta.panels.map((p) => p.id)).toContain("smoke-trio");
    expect(meta.panels.find((p) => p.id === "smoke")!.participants[0]!.roleTitle).toBeTruthy();
    expect(meta.scenarios.map((s) => s.id)).toContain("debate");
  });

  it("runs a session and streams its events, then serves it from disk", async () => {
    const { base, post, root } = await setup();
    const res = await post("/api/sessions", { question: "Чи варто?", panel: "smoke", rounds: 1 });
    expect(res.status).toBe(201);
    const { id } = (await res.json()) as { id: string };

    const events = await readEvents(`${base}/api/sessions/${encodeURIComponent(id)}/events`);
    const types = events.map((e) => e.event.type);
    expect(types[0]).toBe("starting");
    expect(types).toContain("answered");
    expect(types).toContain("report");
    expect(types.at(-1)).toBe("saved");
    const answered = events.find((e) => e.event.type === "answered")!.event;
    expect(answered.type === "answered" && answered.position?.thesis).toBeTruthy();

    const list = (await (await fetch(`${base}/api/sessions`)).json()) as { id: string; status: string }[];
    expect(list[0]).toMatchObject({ id, status: "done" });
    expect((list[0] as { deepResearch?: boolean }).deepResearch).toBeUndefined();

    const detail = (await (await fetch(`${base}/api/sessions/${encodeURIComponent(id)}`)).json()) as { report: string; events: LoggedEvent[]; status: string };
    expect(detail.status).toBe("done");
    expect(detail.report).toContain("Report by moderator");
    // Rebuilt from transcript.json: same kinds of entries as the live stream.
    expect(detail.events.filter((e) => e.event.type === "answered")).toHaveLength(4);

    const md = await fetch(`${base}/api/sessions/${encodeURIComponent(id)}/report.md`);
    expect(md.headers.get("content-disposition")).toContain("attachment");
    expect(await md.text()).toContain("Report by moderator");

    const zip = await fetch(`${base}/api/sessions/${encodeURIComponent(id)}/archive.zip`);
    expect(zip.headers.get("content-type")).toBe("application/zip");
    expect(zip.headers.get("content-disposition")).toContain(`${encodeURIComponent(id)}.zip`);
    const bytes = Buffer.from(await zip.arrayBuffer());
    expect(bytes.readUInt32LE(0)).toBe(0x04034b50);
    expect(bytes.includes(Buffer.from(`${id}/transcript.json`))).toBe(true);
    expect(bytes.includes(Buffer.from(`${id}/report.md`))).toBe(true);
    expect((await fetch(`${base}/api/sessions/no-such-session/archive.zip`)).status).toBe(404);

    const url = `/api/sessions/${encodeURIComponent(id)}`;
    expect((await post(`${url}/ask`, { seat: "moderator", question: " " })).status).toBe(400);
    expect((await post(`${url}/ask`, { seat: "nobody", question: "Чому?" })).status).toBe(400);
    expect((await post(`/api/sessions/no-such-session/ask`, { seat: "moderator", question: "Чому?" })).status).toBe(404);
    expect((await post(`${url}/ask`, { seat: "moderator", question: "Чому?" })).status).toBe(202);
    const answer = await readEvents(`${base}${url}/events?after=0`);
    expect(answer.map((e) => e.event.type)).toEqual(["followup_asked", "followup_answered"]);
    expect(await (await fetch(`${base}${url}/report.md`)).text()).toContain("## Уточнення після звіту");

    expect((await post(`${url}/branch`, { afterRound: 0, note: " " })).status).toBe(400);
    expect((await post(`${url}/branch`, { afterRound: 0, note: "Бюджет удвічі менший", rounds: 4 })).status).toBe(400);
    expect((await post(`${url}/branch`, { afterRound: 9, note: "Бюджет удвічі менший" })).status).toBe(400);
    expect((await post(`/api/sessions/no-such-session/branch`, { afterRound: 0, note: "Бюджет удвічі менший" })).status).toBe(404);
    const branch = await post(`${url}/branch`, { afterRound: 0, note: "Бюджет удвічі менший" });
    expect(branch.status).toBe(201);
    const branchId = ((await branch.json()) as { id: string }).id;
    const branched = await readEvents(`${base}/api/sessions/${encodeURIComponent(branchId)}/events?after=0`);
    expect(branched.map((e) => e.event.type)).toContain("branched");
    const child = (await (await fetch(`${base}/api/sessions/${encodeURIComponent(branchId)}`)).json()) as { parent?: object };
    expect(child.parent).toMatchObject({ id, afterRound: 0, note: "Бюджет удвічі менший" });

    // A reader that got the file just before the answer was written still sees the answer.
    const file = path.join(root, "sessions", id, "followups.json");
    const stored = JSON.parse(await readFile(file, "utf8")) as { items: { answer?: string }[] };
    delete stored.items[0]!.answer;
    await writeFile(file, JSON.stringify(stored));
    const raced = (await (await fetch(base + url)).json()) as { events: { event: { type: string } }[] };
    expect(raced.events.at(-1)!.event.type).toBe("followup_answered");

    const late = await post(`/api/sessions/${encodeURIComponent(id)}/notes`, { text: "уточнення" });
    expect(late.status).toBe(409);
  });

  it("renames, pins, moves and deletes a finished session from the sidebar menu", async () => {
    const { base, post, root } = await setup({ slowMs: 150 });
    const send = (method: string, p: string, body?: unknown) =>
      fetch(base + p, { method, headers: { "x-consilium": "1", ...(body === undefined ? {} : { "content-type": "application/json" }) }, body: body === undefined ? undefined : JSON.stringify(body) });
    const { id } = (await (await post("/api/sessions", { question: "Меню?", panel: "smoke", rounds: 1 })).json()) as { id: string };
    const url = `/api/sessions/${encodeURIComponent(id)}`;
    // Still running: nothing to change on disk yet.
    expect((await send("PUT", url, { pinned: true })).status).toBe(409);
    expect((await send("DELETE", url)).status).toBe(409);
    await readEvents(`${base}${url}/events`);

    expect((await send("PUT", url, {})).status).toBe(400);
    expect((await send("PUT", url, { space: "nope" })).status).toBe(400);
    const space = (await (await post("/api/spaces", { path: root, name: "Тека" })).json()) as { id: string };
    const res = await send("PUT", url, { title: "Нова назва", pinned: true, space: space.id });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ id, title: "Нова назва", pinned: true, space: space.id });
    let list = (await (await fetch(`${base}/api/sessions`)).json()) as { id: string; title?: string; pinned?: boolean; space?: string }[];
    expect(list.find((s) => s.id === id)).toMatchObject({ title: "Нова назва", pinned: true, space: space.id });

    const back = (await (await send("PUT", url, { pinned: false, space: null })).json()) as { pinned?: boolean; space?: string };
    expect(back.pinned).toBeUndefined();
    expect(back.space).toBeUndefined();

    expect(await (await send("DELETE", url)).json()).toEqual({ removed: true, trashed: false });
    list = (await (await fetch(`${base}/api/sessions`)).json()) as { id: string }[];
    expect(list.some((s) => s.id === id)).toBe(false);
    expect((await fetch(base + url)).status).toBe(404);
    expect((await send("DELETE", url)).status).toBe(404);
    expect((await send("PUT", `/api/sessions/.uploads`, { pinned: true })).status).toBe(400);
  });

  it("tells listeners once when a session finishes (desktop notification)", async () => {
    const { base, post, sessions } = await setup();
    const finished: { id: string; status: string; question: string }[] = [];
    sessions.onFinished((s) => finished.push(s));
    const { id } = (await (await post("/api/sessions", { question: "Сповістити?", panel: "smoke", rounds: 1 })).json()) as { id: string };
    await readEvents(`${base}/api/sessions/${encodeURIComponent(id)}/events`);
    expect(finished).toEqual([expect.objectContaining({ id, status: "done", question: "Сповістити?" })]);
  });

  it("passes a note to the participants before the next round", async () => {
    const { base, post, f } = await setup({ slowMs: 100 });
    const { id } = (await (await post("/api/sessions", { question: "Q", panel: "smoke", rounds: 1 })).json()) as { id: string };
    // Queue right away: askUser runs before critique round 1.
    expect((await post(`/api/sessions/${encodeURIComponent(id)}/notes`, { text: "Врахуйте бюджет" })).status).toBe(202);
    const events = await readEvents(`${base}/api/sessions/${encodeURIComponent(id)}/events`);
    expect(events.some((e) => e.event.type === "user_note" && e.event.text === "Врахуйте бюджет")).toBe(true);
    expect(f.agents.get("analyst")!.prompts[1]).toContain("Врахуйте бюджет");
  });

  it("stops a running session on request and keeps it as stopped", async () => {
    const { base, post } = await setup({ slowMs: 150 });
    const { id } = (await (await post("/api/sessions", { question: "Стоп?", panel: "smoke", rounds: 2 })).json()) as { id: string };
    expect((await post(`/api/sessions/${encodeURIComponent(id)}/stop`, { mode: "cancel" })).status).toBe(202);
    const events = await readEvents(`${base}/api/sessions/${encodeURIComponent(id)}/events`);
    expect(events.some((e) => e.event.type === "stopped")).toBe(true);
    const detail = (await (await fetch(`${base}/api/sessions/${encodeURIComponent(id)}`)).json()) as { status: string };
    expect(detail.status).toBe("stopped");
    expect((await post(`/api/sessions/${encodeURIComponent(id)}/stop`, {})).status).toBe(409);
  });

  it("takes the panel menu's own line-up, depth, anonymity and a previous report", async () => {
    const { base, post, f, root } = await setup();
    const first = (await (await post("/api/sessions", { question: "Перше питання", panel: "smoke", rounds: 0 })).json()) as { id: string };
    await readEvents(`${base}/api/sessions/${encodeURIComponent(first.id)}/events`);
    const res = await post("/api/sessions", {
      question: "Друге питання",
      panel: "smoke",
      rounds: 1,
      depth: "deep",
      anonymous: false,
      previous: [first.id],
      participants: [
        { id: "s1", provider: "claude", role: "skeptic" },
        { id: "s2", provider: "gemini", role: "economist" },
        { id: "s3", provider: "gpt", role: "engineer" },
      ],
    });
    expect(res.status).toBe(201);
    const { id } = (await res.json()) as { id: string };
    await readEvents(`${base}/api/sessions/${encodeURIComponent(id)}/events`);
    const opening = f.agents.get("s2")!.prompts[0]!;
    expect(opening).toContain("Your role: Економіст");
    expect(opening).toContain("Deep mode");
    expect(opening).toContain(`materials/previous-sessions/${first.id}.md`);
    expect(f.agents.get("s1")!.prompts[1]).toContain("model: Gemini");
    const copied = await readFile(path.join(root, "sessions", id, "materials", "previous-sessions", `${first.id}.md`), "utf8");
    expect(copied).toContain("Report by moderator");
    expect((await post("/api/sessions", { question: "Q", panel: "smoke", previous: ["nope"] })).status).toBe(400);
  });

  it("writes the report of a saved Deep Research session again, only with dev tools on", async () => {
    for (const devTools of [false, true]) {
      const { base, post, f, root } = await setup({ devTools });
      const meta = (await (await fetch(`${base}/api/meta`)).json()) as { devTools: boolean; version: string };
      expect(meta.devTools).toBe(devTools);
      expect((await fetch(`${base}/api/evals`)).status).toBe(devTools ? 200 : 404);
      expect(meta.version).toMatch(/^\d+\.\d+\.\d+/);
      const res = await post("/api/sessions", {
        question: "Чи варто?",
        panel: "smoke",
        rounds: 1,
        research: ["s1"],
        participants: [
          { id: "s1", provider: "claude", role: "skeptic" },
          { id: "s2", provider: "gemini", role: "economist" },
        ],
      });
      expect(res.status).toBe(201);
      const { id } = (await res.json()) as { id: string };
      await readEvents(`${base}/api/sessions/${encodeURIComponent(id)}/events`);
      const regen = await post(`/api/sessions/${encodeURIComponent(id)}/regenerate-report`, {});
      if (!devTools) {
        expect(regen.status).toBe(404);
        continue;
      }
      expect(regen.status).toBe(202);
      expect((await post(`/api/sessions/${encodeURIComponent(id)}/regenerate-report`, {})).status).toBe(409);
      let detail: { regenerating?: boolean; regenerateError?: string; report: string } | null = null;
      for (let i = 0; i < 50; i++) {
        detail = (await (await fetch(`${base}/api/sessions/${encodeURIComponent(id)}`)).json()) as typeof detail;
        if (!detail!.regenerating) break;
        await new Promise((r) => setTimeout(r, 20));
      }
      expect(detail!.regenerating).toBeUndefined();
      expect(detail!.regenerateError).toBeUndefined();
      // A fresh moderator got the whole discussion with the dossiers, and nothing else ran again.
      const moderator = f.agents.get("moderator")!;
      expect(moderator.prompts).toHaveLength(1);
      expect(moderator.prompts[0]).toContain("Deep Research dossiers");
      const dir = path.join(root, "sessions", id);
      const saved = JSON.parse(await readFile(path.join(dir, "transcript.json"), "utf8")) as { result: { reportRegenerated: string[]; turns: { kind: string }[] } };
      expect(saved.result.reportRegenerated).toHaveLength(1);
      expect(saved.result.turns.filter((t) => t.kind === "synthesis")).toHaveLength(2);
      expect((await readdir(dir)).some((n) => n.startsWith("report.previous-"))).toBe(true);
      expect(await readFile(path.join(dir, "report.md"), "utf8")).toContain("Report by moderator");
    }
  });

  it("runs Deep Research for the chosen seats and keeps the dossiers in the saved session", async () => {
    const { base, post, f, root } = await setup();
    const res = await post("/api/sessions", {
      question: "Чи варто?",
      panel: "smoke",
      rounds: 1,
      research: ["s1"],
      participants: [
        { id: "s1", provider: "claude", role: "skeptic" },
        { id: "s2", provider: "gemini", role: "economist" },
      ],
    });
    expect(res.status).toBe(201);
    const { id } = (await res.json()) as { id: string };
    const live = await readEvents(`${base}/api/sessions/${encodeURIComponent(id)}/events`);
    expect(f.agents.get("s1")!.prompts[0]).toContain("Deep Research phase");
    expect(f.agents.get("s2")!.prompts[0]).not.toContain("Deep Research phase");
    expect(live.map((e) => e.event.type)).toContain("research_start");
    const detail = (await (await fetch(`${base}/api/sessions/${encodeURIComponent(id)}`)).json()) as { events: LoggedEvent[]; panel: { participants: { id: string; deep_research?: boolean }[] } };
    expect(detail.panel.participants.find((p) => p.id === "s1")?.deep_research).toBe(true);
    // The sidebar marks the chat as researched.
    const listed = (await (await fetch(`${base}/api/sessions`)).json()) as { id: string; deepResearch?: boolean }[];
    expect(listed.find((s) => s.id === id)?.deepResearch).toBe(true);
    const rebuilt = detail.events.map((e) => e.event);
    expect(rebuilt.find((e) => e.type === "research_start")).toEqual({ type: "research_start", seats: ["s1"] });
    expect(rebuilt.find((e) => e.type === "researched")).toMatchObject({ seat: "s1", ok: true });
    const md = await readFile(path.join(root, "sessions", id, "report.md"), "utf8");
    expect(md).toContain("- Deep Research: A (Claude)");
    expect(md).toContain("## Додаток: досьє Deep Research");
    expect(md).toContain("Файл: [research/s1.md](research/s1.md)");
    const file = await readFile(path.join(root, "sessions", id, "research", "s1.md"), "utf8");
    expect(file).toContain("# Досьє Deep Research: Учасник A");
    expect(file).toContain("**Питання:** Чи варто?");
    const saved = JSON.parse(await readFile(path.join(root, "sessions", id, "transcript.json"), "utf8")) as { result: { dossiers: { seat: string; file?: string; text: string }[] } };
    expect(saved.result.dossiers[0]).toMatchObject({ seat: "s1", file: "research/s1.md" });
    expect(file).toContain(saved.result.dossiers[0]!.text.trim());
    expect((await post("/api/sessions", { question: "Q", panel: "smoke", research: ["nobody"] })).status).toBe(400);

    // The report lists the dossier; its window gets the text without the file's own header and footer.
    const again = (await (await fetch(`${base}/api/sessions/${encodeURIComponent(id)}`)).json()) as { research?: { seat: string; name: string }[] };
    expect(again.research).toEqual([expect.objectContaining({ seat: "s1", name: "s1.md" })]);
    const one = (await (await fetch(`${base}/api/sessions/${encodeURIComponent(id)}/research/s1.md`)).json()) as { markdown: string; question: string };
    expect(one.question).toBe("Чи варто?");
    expect(one.markdown).toBe(saved.result.dossiers[0]!.text.trim());
    expect((await fetch(`${base}/api/sessions/${encodeURIComponent(id)}/research/..%2Ftranscript.json`)).status).toBe(404);
    expect((await fetch(`${base}/api/sessions/${encodeURIComponent(id)}/research/s2.md`)).status).toBe(404);
    // A dossier whose file was deleted is not listed.
    await rm(path.join(root, "sessions", id, "research", "s1.md"));
    const gone = (await (await fetch(`${base}/api/sessions/${encodeURIComponent(id)}`)).json()) as { research?: unknown[] };
    expect(gone.research).toEqual([]);
    expect((await fetch(`${base}/api/sessions/${encodeURIComponent(id)}/research/s1.md`)).status).toBe(404);
  });

  it("turns the moderator's early stop on or off per request", async () => {
    const { base, post, f } = await setup();
    const { id } = (await (await post("/api/sessions", { question: "Чи варто?", panel: "smoke", rounds: 2, earlyStop: true })).json()) as { id: string };
    await readEvents(`${base}/api/sessions/${encodeURIComponent(id)}/events`);
    expect(f.agents.get("moderator")!.prompts.some((p) => p.includes('"continue"'))).toBe(true);
    const off = (await (await post("/api/sessions", { question: "Чи варто?", panel: "smoke", rounds: 2, earlyStop: false })).json()) as { id: string };
    await readEvents(`${base}/api/sessions/${encodeURIComponent(off.id)}/events`);
    expect(f.agents.get("moderator")!.prompts.some((p) => p.includes('"continue"'))).toBe(false);
  });

  it("saves the person's roles and restores shipped ones", async () => {
    const { base } = await setup();
    const put = (id: string, body: unknown) => fetch(`${base}/api/roles/${id}`, { method: "PUT", headers: { "content-type": "application/json", "x-consilium": "1" }, body: JSON.stringify(body) });
    expect((await put("lawyer", { title: "Юрист", summary: "договори й право", prompt: "Ти юрист." })).status).toBe(200);
    expect((await put("skeptic", { title: "Скептик", summary: "свій опис", prompt: "Сумнівайся." })).status).toBe(200);
    type R = { id: string; summary: string; source: string };
    let roles = ((await (await fetch(`${base}/api/meta`)).json()) as { roles: R[] }).roles;
    expect(roles.find((r) => r.id === "lawyer")).toMatchObject({ summary: "договори й право", source: "user" });
    expect(roles.find((r) => r.id === "skeptic")).toMatchObject({ summary: "свій опис", source: "override" });
    await fetch(`${base}/api/roles/skeptic`, { method: "DELETE", headers: { "x-consilium": "1" } });
    roles = ((await (await fetch(`${base}/api/meta`)).json()) as { roles: R[] }).roles;
    expect(roles.find((r) => r.id === "skeptic")).toMatchObject({ summary: "шукає слабкі місця", source: "builtin" });
    expect((await put("Bad Id", { title: "x", prompt: "y" })).status).toBe(400);
  });

  it("rejects writes without the CSRF header, from other origins, and bad input", async () => {
    const { post } = await setup();
    expect((await post("/api/sessions", { question: "Q", panel: "smoke" }, {})).status).toBe(403);
    expect((await post("/api/sessions", { question: "Q", panel: "smoke" }, { "x-consilium": "1", origin: "https://evil.example" })).status).toBe(403);
    for (const origin of ["garbage", "http://"]) expect((await post("/api/sessions", { question: "Q", panel: "smoke" }, { "x-consilium": "1", origin })).status).toBe(400);
    expect((await post("/api/sessions", { question: "", panel: "smoke" })).status).toBe(400);
    expect((await post("/api/sessions", { question: "Q", panel: "no-such-panel" })).status).toBe(400);
  });

  it("rejects foreign Host headers (DNS rebinding)", async () => {
    const { base } = await setup();
    const { request } = await import("node:http");
    const status = await new Promise<number>((resolve) => {
      const u = new URL(`${base}/api/meta`);
      request({ host: u.hostname, port: u.port, path: u.pathname, headers: { host: "evil.example" } }, (res) => resolve(res.statusCode ?? 0)).end();
    });
    expect(status).toBe(403);
  });

  it("serves the app shell for client routes and blocks path traversal", async () => {
    const { base } = await setup({ web: true });
    expect(await (await fetch(`${base}/sessions/abc`)).text()).toContain("<title>app</title>");
    const js = await fetch(`${base}/assets/app.js`);
    expect(js.headers.get("content-type")).toContain("javascript");
    expect((await fetch(`${base}/api/sessions/..%2F..%2Fetc`)).status).toBe(400);
  });
});

describe("rate limits", () => {
  it("reads claude-agent-acp usage metadata defensively", () => {
    expect(readLimits({ _meta: { "_claude/rateLimit": { five_hour: { utilization: 42 }, seven_day: { utilization: 0.1 } } } })).toEqual({
      fiveHour: { percent: 42 },
      sevenDay: { percent: 10 },
    });
    expect(readLimits({ _meta: {} })).toBeNull();
  });
});

describe("recurring consiliums", () => {
  const schedule = { every: "week", weekday: 1, time: "09:00", deferOnLimit: true };
  const until = async <T>(get: () => Promise<T>, ok: (v: T) => boolean): Promise<T> => {
    for (let i = 0; i < 200; i++) {
      const v = await get();
      if (ok(v)) return v;
      await new Promise((r) => setTimeout(r, 20));
    }
    throw new Error("timed out");
  };
  type Detail = { id: string; state: string; nextRunAt?: string; live: boolean; history: { id: string; hasReport: boolean; diff?: unknown }[] };

  it("starts a series with a question, runs it again on demand, changes and stops it", async () => {
    const { base } = await setup();
    const json = async <T>(p: string, method = "GET", body?: unknown) => {
      const r = await fetch(`${base}${p}`, { method, ...(body ? { headers: { "content-type": "application/json", "x-consilium": "1" }, body: JSON.stringify(body) } : {}) });
      return { status: r.status, body: (await r.json()) as T };
    };
    expect((await json("/api/sessions", "POST", { question: "q?", panel: "smoke", repeat: { ...schedule, time: "25:00" } })).status).toBe(400);
    expect((await json("/api/sessions", "POST", { question: "q?", panel: "smoke", repeat: { ...schedule, weekday: undefined } })).status).toBe(400);
    const started = await json<{ id: string }>("/api/sessions", "POST", { question: "q?", panel: "smoke", repeat: schedule });
    expect(started.status).toBe(201);
    const [one] = (await json<Detail[]>("/api/series")).body;
    const detail = () => json<Detail>(`/api/series/${one!.id}`).then((r) => r.body);
    const first = await until(detail, (d) => !d.live);
    expect(first.history.map((r) => r.id)).toEqual([started.body.id]);
    expect(new Date(first.nextRunAt!).getDay()).toBe(1);

    expect((await json(`/api/series/${one!.id}/run`, "POST", {})).status).toBe(202);
    const second = await until(detail, (d) => !d.live && d.history.length === 2);
    expect(second.history[1]).toMatchObject({ hasReport: true, diff: { added: [], gone: [], kept: [] } });

    expect((await json(`/api/series/${one!.id}`, "PUT", {})).status).toBe(400);
    expect((await json<Detail>(`/api/series/${one!.id}`, "PUT", { state: "stopped" })).body).toMatchObject({ state: "stopped" });
    expect((await json("/api/series/nope")).status).toBe(404);
    expect((await json("/api/series", "POST", { session: started.body.id, schedule })).status).toBe(409);
  });
});

describe("access token", () => {
  it("requires the token, trades ?token= for a cookie", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "consilium-token-"));
    const { server } = createConsiliumServer({ sessionsDir: path.join(root, "s"), createAgent: fakeFactory().factory, webDir: root, ledger: null, token: "secret-123" });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    servers.push(server);
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    expect((await fetch(`${base}/api/sessions`)).status).toBe(401);
    expect((await fetch(`${base}/?token=wrong`, { redirect: "manual" })).status).toBe(401);
    const ok = await fetch(`${base}/?token=secret-123`, { redirect: "manual" });
    expect(ok.status).toBe(303);
    const cookie = ok.headers.get("set-cookie")!.split(";")[0]!;
    expect(ok.headers.get("set-cookie")).toContain("HttpOnly");
    expect((await fetch(`${base}/api/sessions`, { headers: { cookie } })).status).toBe(200);
    expect((await fetch(`${base}/api/sessions`, { headers: { authorization: "Bearer secret-123" } })).status).toBe(200);
  });
});

describe("project context over HTTP", () => {
  it("prepares a draft, starts a session with the reviewed items and records the pack", async () => {
    const app = await setup();
    const proj = path.join(app.root, "proj");
    await mkdir(path.join(proj, "docs"), { recursive: true });
    await writeFile(path.join(proj, "README.md"), "# Proj\n\nCache service.\n");
    await writeFile(path.join(proj, "docs", "cache.md"), "# Cache\n\nLRU with queue invalidation.\n");
    await writeFile(path.join(proj, "AGENTS.md"), "agent memory\n");

    const peek = (await (await fetch(`${app.base}/api/context/peek?path=${encodeURIComponent(proj)}`)).json()) as { docs: number; agentNotes: string[] };
    expect(peek).toMatchObject({ docs: 1, agentNotes: ["AGENTS.md"] });
    expect((await app.post("/api/context/prepare", { question: "q", panel: "smoke", project: { path: "relative" } })).status).toBe(400);

    const res = await app.post("/api/context/prepare", { question: "How does the cache work?", panel: "smoke", project: { path: proj } });
    expect(res.status).toBe(200);
    const draft = (await res.json()) as { id: string; items: { path: string; bytes: number }[]; fallbackReason?: string };
    // The fake librarian answers like a participant, so keyword search takes over.
    expect(draft.fallbackReason).toBeTruthy();
    expect(draft.items[0]).toMatchObject({ path: "README.md" });
    expect(draft.items[0]!.bytes).toBeGreaterThan(0);

    const bad = await app.post("/api/sessions", { question: "How does the cache work?", panel: "smoke", context: { draft: draft.id, items: [{ path: "AGENTS.md" }] } });
    expect(bad.status).toBe(400);
    const ok = await app.post("/api/sessions", { question: "How does the cache work?", panel: "smoke", context: { draft: draft.id, items: [{ path: "docs/cache.md" }] } });
    expect(ok.status).toBe(201);
    const { id } = (await ok.json()) as { id: string };
    await readEvents(`${app.base}/api/sessions/${encodeURIComponent(id)}/events`);
    const transcript = JSON.parse(await readFile(path.join(app.root, "sessions", id, "transcript.json"), "utf8")) as { packs: { entries: { path: string }[]; sha256: string }[] };
    expect(transcript.packs[0]!.entries.map((e) => e.path)).toEqual(["docs/cache.md"]);
    const report = await readFile(path.join(app.root, "sessions", id, "report.md"), "utf8");
    expect(report).toContain("## Контекст проєкту");
    expect(report).toContain(transcript.packs[0]!.sha256);
    // The draft is used up.
    expect((await app.post("/api/sessions", { question: "q", panel: "smoke", context: { draft: draft.id, items: [] } })).status).toBe(404);
  });
});

describe("spaces and context in the chat", () => {
  const put = (base: string, p: string, body: unknown) => fetch(base + p, { method: "PUT", headers: { "content-type": "application/json", "x-consilium": "1" }, body: JSON.stringify(body) });
  const getJson = async <T,>(url: string) => (await (await fetch(url)).json()) as T;
  async function waitFor<T>(fn: () => Promise<T>, ok: (v: T) => boolean): Promise<T> {
    for (let i = 0; i < 200; i++) {
      const v = await fn();
      if (ok(v)) return v;
      await new Promise((r) => setTimeout(r, 25));
    }
    throw new Error("timed out");
  }

  it("runs one librarian per space, waits for approval, then builds one pack per space", async () => {
    const app = await setup();
    const p1 = path.join(app.root, "app");
    const p2 = path.join(app.root, "design");
    await mkdir(path.join(p1, "docs"), { recursive: true });
    await writeFile(path.join(p1, "README.md"), "# App\n\nCache service.\n");
    await writeFile(path.join(p1, "docs", "cache.md"), "# Cache\n\nLRU with queue invalidation.\n");
    await mkdir(p2, { recursive: true });
    await writeFile(path.join(p2, "README.md"), "# Design\n\nScreens of the cache admin.\n");
    await writeFile(path.join(p2, "shot.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 3]));

    expect((await app.post("/api/spaces", { path: "relative" })).status).toBe(400);
    const s1 = (await (await app.post("/api/spaces", { path: p1 })).json()) as { id: string; name: string; budgetKb: number };
    expect(s1).toMatchObject({ name: "app", budgetKb: 160 });
    expect(((await (await app.post("/api/spaces", { path: p1 })).json()) as { id: string }).id).toBe(s1.id);
    const s2 = (await (await app.post("/api/spaces", { path: p2, name: "Дизайн" })).json()) as { id: string };
    expect((await put(app.base, `/api/spaces/${s2.id}`, { budgetKb: 999 })).status).toBe(400);
    expect((await put(app.base, `/api/spaces/${s2.id}`, { budgetKb: 320, assets: true })).status).toBe(200);
    const listed = await getJson<{ spaces: { id: string; budgetKb: number; assets: boolean }[]; budgets: number[] }>(`${app.base}/api/spaces`);
    expect(listed.budgets).toEqual([160, 320, 512, 1024, 2048]);
    expect(listed.spaces.find((x) => x.id === s2.id)).toMatchObject({ budgetKb: 320, assets: true });

    expect((await app.post("/api/sessions", { question: "q", panel: "smoke", space: "nope" })).status).toBe(400);
    expect((await app.post("/api/sessions", { question: "q", panel: "smoke", spaces: ["nope"] })).status).toBe(400);

    const res = await app.post("/api/sessions", { question: "How does the cache work?", panel: "smoke", space: s1.id, spaces: [s1.id, s2.id] });
    expect(res.status).toBe(201);
    const { id } = (await res.json()) as { id: string };
    const url = `${app.base}/api/sessions/${encodeURIComponent(id)}`;
    const detail = await waitFor(
      () => getJson<{ status: string; space: string; events: LoggedEvent[] }>(url),
      (d) => d.status === "review",
    );
    expect(detail.space).toBe(s1.id);
    const types = detail.events.map((e) => e.event.type);
    expect(types[0]).toBe("context_start");
    expect(types.filter((t) => t === "context_ready")).toHaveLength(2);
    expect(types.at(-1)).toBe("context_review");
    expect(types).not.toContain("starting");
    const ready = detail.events.flatMap((e) => (e.event.type === "context_ready" ? [e.event] : []));
    expect(ready.find((r) => r.space === s2.id)!.preview).toMatchObject({ budgetKb: 320, assets: { enabled: true } });
    const list = await getJson<{ id: string; status: string; space?: string }[]>(`${app.base}/api/sessions`);
    expect(list.find((x) => x.id === id)).toMatchObject({ status: "review", space: s1.id });

    // A path outside the index is refused, and the session keeps waiting.
    expect((await app.post(`/api/sessions/${encodeURIComponent(id)}/context`, { spaces: [{ space: s1.id, items: [{ path: "../secret" }] }] })).status).toBe(400);
    const ok = await app.post(`/api/sessions/${encodeURIComponent(id)}/context`, {
      spaces: [
        { space: s1.id, items: [{ path: "docs/cache.md" }] },
        { space: s2.id, items: [{ path: "README.md" }, { path: "shot.png" }] },
      ],
    });
    expect(ok.status).toBe(202);
    expect((await app.post(`/api/sessions/${encodeURIComponent(id)}/context`, { skip: true })).status).toBe(409);
    const events = await readEvents(`${url}/events`);
    expect(events.some((e) => e.event.type === "context_approved")).toBe(true);
    expect(events.at(-1)!.event.type).toBe("saved");

    const transcript = JSON.parse(await readFile(path.join(app.root, "sessions", id, "transcript.json"), "utf8")) as {
      space: string;
      packs: { dir: string; bytes: number; assetBytes?: number; entries: { path: string; asset?: boolean; file: string }[] }[];
      materials: { path: string }[];
    };
    expect(transcript.space).toBe(s1.id);
    expect(transcript.packs).toHaveLength(2);
    expect(transcript.packs[0]!.dir).toBe(`materials/project/${s1.id}`);
    const shot = transcript.packs[1]!.entries.find((e) => e.path === "shot.png")!;
    expect(shot.asset).toBe(true);
    expect(transcript.packs[1]!.assetBytes).toBe(8);
    expect(await readFile(path.join(app.root, "sessions", id, shot.file))).toHaveLength(8);
    expect(transcript.materials.some((m) => m.path === `materials/project/${s2.id}/PACK.md`)).toBe(true);
    // Every participant was told about both packs.
    expect([...app.f.agents.values()].some((a) => a.prompts.some((p) => p.includes(`materials/project/${s1.id}/PACK.md`) && p.includes(`materials/project/${s2.id}/PACK.md`)))).toBe(true);
  });

  it("starts without context when the person skips it, and a waiting session can be cancelled", async () => {
    const app = await setup();
    const p1 = path.join(app.root, "app");
    await mkdir(p1, { recursive: true });
    await writeFile(path.join(p1, "README.md"), "# App\n");
    const sp = (await (await app.post("/api/spaces", { path: p1 })).json()) as { id: string };

    const start = async () => ((await (await app.post("/api/sessions", { question: "q?", panel: "smoke", space: sp.id, spaces: [sp.id] })).json()) as { id: string }).id;
    const a = await start();
    await waitFor(() => getJson<{ status: string }>(`${app.base}/api/sessions/${encodeURIComponent(a)}`), (d) => d.status === "review");
    expect((await app.post(`/api/sessions/${encodeURIComponent(a)}/context`, { skip: true })).status).toBe(202);
    const events = await readEvents(`${app.base}/api/sessions/${encodeURIComponent(a)}/events`);
    expect(events.some((e) => e.event.type === "context_skipped")).toBe(true);
    const ta = JSON.parse(await readFile(path.join(app.root, "sessions", a, "transcript.json"), "utf8")) as { packs?: unknown[]; space: string };
    expect(ta.packs).toBeUndefined();
    expect(ta.space).toBe(sp.id);

    const b = await start();
    await waitFor(() => getJson<{ status: string }>(`${app.base}/api/sessions/${encodeURIComponent(b)}`), (d) => d.status === "review");
    expect((await app.post(`/api/sessions/${encodeURIComponent(b)}/stop`, { mode: "summarize" })).status).toBe(202);
    expect((await getJson<{ status: string }>(`${app.base}/api/sessions/${encodeURIComponent(b)}`)).status).toBe("stopped");
    expect((await app.post(`/api/sessions/${encodeURIComponent(b)}/context`, { skip: true })).status).toBe(409);
  });
});

describe("malformed addresses", () => {
  it("answers 400 to a broken percent-encoding, in the API, the pages and the agent API", async () => {
    const { base } = await setup({ web: true });
    for (const p of ["/api/sessions/%E0%A4%A", "/api/%", "/s/%zz"]) {
      const res = await fetch(base + p, { headers: { "x-consilium": "1" } });
      expect([p, res.status]).toEqual([p, 400]);
      expect(((await res.json()) as { error: string }).error).toMatch(/malformed/);
    }
    expect((await fetch(`${base}/s/%D1%82%D0%B5%D1%81%D1%82`)).status).toBe(200);
  });

  it("answers 400 to a request target that is no address", async () => {
    const { base } = await setup();
    const { port } = new URL(base);
    const status = await new Promise<number>((resolve, reject) => {
      http.get({ host: "127.0.0.1", port, path: "//" }, (r) => (r.resume(), resolve(r.statusCode!))).on("error", reject);
    });
    expect(status).toBe(400);
  });
});
