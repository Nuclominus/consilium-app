import { mkdtemp, readFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ConnectionStore } from "../src/agents/connections.js";
import { demoFactory } from "../src/agents/demo-agent.js";
import type { AgentFactory } from "../src/agents/factory.js";
import { BUILTIN_DIR } from "../src/config/load.js";
import { createConsiliumServer } from "../src/server/server.js";
import type { SessionDetail } from "../src/server/session-types.js";

const servers: { close: () => void }[] = [];
afterEach(() => servers.splice(0).forEach((s) => s.close()));

async function session(edit: (answer: string, prompt: string) => string = (a) => a) {
  const root = await mkdtemp(path.join(os.tmpdir(), "consilium-numbers-"));
  const demo = demoFactory(0);
  const prompts: string[] = [];
  const createAgent: AgentFactory = async (req) => {
    const agent = await demo(req);
    const send = agent.send.bind(agent);
    agent.send = async (prompt, o) => {
      prompts.push(prompt);
      const r = await send(prompt, o);
      return { ...r, text: edit(r.text, prompt) };
    };
    return agent;
  };
  const user = path.join(root, "user");
  const { server } = createConsiliumServer({
    sessionsDir: path.join(root, "sessions"),
    createAgent,
    ledger: null,
    configDirs: { builtin: BUILTIN_DIR, user },
    settingsFile: path.join(user, "settings.json"),
    spacesFile: path.join(user, "spaces.json"),
    devTools: true,
    connections: new ConnectionStore(path.join(user, "connections.json"), {}, async () => null),
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  servers.push(server);
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const post = (p: string, body: unknown = {}) => fetch(base + p, { method: "POST", headers: { "content-type": "application/json", "x-consilium": "1" }, body: JSON.stringify(body) });
  const { id } = (await (await post("/api/sessions", { question: "Go чи Rust?", panel: "smoke", rounds: 1 })).json()) as { id: string };
  const at = `/api/sessions/${encodeURIComponent(id)}`;
  await (await fetch(`${base}${at}/events`)).text();
  const detail = async (until: (d: SessionDetail) => boolean = () => true) => {
    for (let i = 0; ; i++) {
      const d = (await (await fetch(base + at)).json()) as SessionDetail;
      if (until(d) || i > 100) return d;
      await new Promise((r) => setTimeout(r, 20));
    }
  };
  const file = (name: string) => readFile(path.join(root, "sessions", id, name), "utf8");
  return { post: (p: string, body?: unknown) => post(at + p, body), detail, file, prompts };
}

const settled = (d: SessionDetail) => !d.listingNumbers && !d.regenerating;

describe("the numbers of a saved report", () => {
  it("come checked with the report, and the list stays out of it", async () => {
    const { detail, file, prompts } = await session();
    const d = await detail();
    expect(d.numbers!.map((n) => [n.text, n.state])).toEqual([
      ["30–40%", "none"],
      ["5 200", "named"],
      ["196 800 $", "ok"],
      ["264 000 $", "mismatch"],
    ]);
    expect(d.report).not.toMatch(/"numbers"|```json/);
    expect(await file("report.md")).not.toMatch(/"numbers"|```json/);
    expect(prompts.filter((p) => p.includes('{"numbers"'))).toHaveLength(1);
  });

  it("can be corrected, with a note, and put back", async () => {
    const { post, detail, file } = await session();
    const before = await detail();
    const number = before.numbers!.findIndex((n) => n.state === "mismatch");
    const { text, result } = before.numbers![number]!;
    const fix = { number, text, to: result, places: [0] };
    expect((await post("/numbers/fix", { ...fix, to: "1 $" })).status).toBe(409);
    expect((await post("/numbers/fix", { ...fix, places: [] })).status).toBe(400);
    expect((await post("/numbers/fix", fix)).status).toBe(200);
    const after = await detail();
    expect(after.report).toContain(result);
    expect(after.numbers![number]!.state).toBe("ok");
    expect(after.numberFixes).toMatchObject([{ from: text, to: result, places: 1 }]);
    const md = await file("report.md");
    expect(md).toContain(`${text} → ${result}`);
    expect((await post("/numbers/fix", fix)).status).toBe(409);
    expect((await post("/numbers/restore")).status).toBe(200);
    const back = await detail();
    expect(back.report).toBe(before.report);
    expect(back.numbers).toEqual(before.numbers);
    expect(back.numberFixes).toBeUndefined();
    expect(await file("report.md")).not.toContain("→ " + result);
  });

  it("are listed by one turn of the moderator when the report came without them", async () => {
    let bad = true;
    const { post, detail, prompts } = await session((a, p) => (p.includes("List the key numbers") ? (bad ? "I cannot." : a) : a.replace(/\n*```json[\s\S]*"numbers"[\s\S]*```\s*$/, "")));
    const before = await detail();
    expect(before.numbers).toBeUndefined();
    const turns = prompts.length;
    expect((await post("/numbers")).status).toBe(202);
    expect((await post("/numbers")).status).toBe(409);
    const failed = await detail(settled);
    expect(failed.numbersError).toMatch(/could not be read/);
    expect(failed.numbers).toBeUndefined();
    bad = false;
    await post("/numbers");
    const after = await detail(settled);
    expect(after.numbersError).toBeUndefined();
    expect(after.numbers).toHaveLength(4);
    expect(after.report).toBe(before.report);
    expect(prompts.length).toBe(turns + 2);
  });

  it("start afresh when the report is written again", async () => {
    const { post, detail } = await session();
    const { numbers } = await detail();
    const number = numbers!.findIndex((n) => n.state === "mismatch");
    await post("/numbers/fix", { number, text: numbers![number]!.text, to: numbers![number]!.result, places: [0] });
    expect((await post("/regenerate-report")).status).toBe(202);
    const d = await detail(settled);
    expect(d.regenerateError).toBeUndefined();
    expect(d.numberFixes).toBeUndefined();
    expect(d.numbers![number]!.state).toBe("mismatch");
  });
});
