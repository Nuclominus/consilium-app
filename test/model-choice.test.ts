import { mkdtemp, readFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { modelRefused } from "../src/agents/model-error.js";
import type { AgentFactory, AgentRequest } from "../src/agents/factory.js";
import { BUILTIN_DIR } from "../src/config/load.js";
import { PanelSchema, type Panel, type Role } from "../src/config/schema.js";
import { type ModelChoice, type ModelNeed, type ProgressEvent, runConsilium, type RunOptions, StopControl } from "../src/orchestrator/orchestrator.js";
import { createConsiliumServer } from "../src/server/server.js";
import { eventsFromResult } from "../src/server/session-view.js";
import { SessionManager } from "../src/server/sessions.js";
import { resultUpTo } from "../src/session/branch.js";
import { readCheckpoint, type SessionRequest } from "../src/session/run.js";
import { shortError } from "../web/src/errors.js";
import { defaultScript, FakeAgent, type Script } from "./fakes/fake-agent.js";

const CREDITS =
  'Fable 5.2 requires usage credits. Switch to another model, or manage usage credits at https://claude.ai/settings/usage?from=cc_cli_limit_message, to continue.: {"resetsAt":"2027-01-01T00:00:00.000Z","errorKind":"rate_limit","rateLimit":{"status":"rejected","errorCode":"credits_required"}}';
const refuse: Script = () => ({ error: { kind: "rate_limit", message: CREDITS } });
const limited: Script = () => ({ error: { kind: "rate_limit", message: "usage limit reached" } });

const roles = new Map<string, Role>(["analyst", "skeptic", "pragmatist"].map((id) => [id, { id, title: id, prompt: `Be the ${id}.` }]));
const panel = (over: Partial<Panel> = {}): Panel =>
  PanelSchema.parse({
    name: "test",
    rounds: { critique: 1, early_stop: false },
    moderator: { provider: "claude", model: "fable", fallback: "gemini" },
    participants: [
      { id: "a", provider: "claude", model: "opus", role: "analyst" },
      { id: "b", provider: "gemini", role: "skeptic" },
      { id: "c", provider: "gpt", role: "pragmatist" },
    ],
    ...over,
  });

/** Scripts by "name:model" (or "name:provider" without a model); anything else answers normally. */
function agentsBy(scripts: Record<string, Script | "fail-start">) {
  const requests: AgentRequest[] = [];
  const agents: { key: string; agent: FakeAgent }[] = [];
  const createAgent: AgentFactory = async (req) => {
    const key = `${req.name}:${req.model ?? req.provider}`;
    const s = scripts[key];
    const agent = new FakeAgent(req.name, s && s !== "fail-start" ? s : defaultScript(req.name), s === "fail-start");
    requests.push(req);
    agents.push({ key, agent });
    return agent;
  };
  return { createAgent, requests, get: (key: string) => agents.find((x) => x.key === key)?.agent };
}

async function run(scripts: Record<string, Script | "fail-start">, over: Partial<RunOptions> = {}) {
  const f = agentsBy(scripts);
  const events: ProgressEvent[] = [];
  const result = await runConsilium({ question: "Q?", roles, materials: [], workdir: "/tmp/x", retryDelaysMs: [0, 0, 0], panel: panel(), createAgent: f.createAgent, onProgress: (e) => events.push(e), ...over });
  return { f, events, result, types: events.map((e) => e.type) };
}
const answer = (...choices: (ModelChoice | null)[]) => vi.fn<(need: ModelNeed) => Promise<ModelChoice | null>>(async () => choices.shift() ?? null);

describe("modelRefused", () => {
  it("tells a model that will not answer from one that may answer later", () => {
    for (const message of [CREDITS, "The model `gpt-9` does not exist or you do not have access to it", "model_not_found", "Model claude-x is not available on your plan"]) expect(modelRefused({ kind: "unknown", message }), message).toBe(true);
    for (const message of ["429 too many requests", "usage limit reached", "The model is overloaded. Please try again later", "This model is temporarily unavailable"]) expect(modelRefused({ kind: "rate_limit", message }), message).toBe(false);
  });
});

describe("choosing another model during a consilium", () => {
  it("replaces a refused moderator without retries, before the first round ends", async () => {
    const chooseModel = answer({ provider: "claude", model: "opus" });
    const { f, result, types } = await run({ "moderator:fable": refuse }, { chooseModel });
    expect(chooseModel).toHaveBeenCalledTimes(1);
    expect(chooseModel.mock.calls[0]![0]).toMatchObject({ seat: "moderator", from: { provider: "claude", model: "fable" } });
    expect(types).not.toContain("retry");
    expect(f.get("moderator:fable")!.prompts).toHaveLength(1);
    expect(result.title).toBe("Short title");
    expect(result.report).toContain("Report by moderator");
    expect(result.moderator).toMatchObject({ provider: "claude", model: "opus", usedFallback: false });
    // The whole error stays in the transcript.
    expect(result.turns.find((t) => t.kind === "title" && !t.ok)?.error?.message).toBe(CREDITS);
  });

  it("gives a participant's new model the discussion so far", async () => {
    let turns = 0;
    const { f, result } = await run({ "b:gemini": (p, n) => (turns++ ? refuse(p, n) : defaultScript("b")(p, n)) }, { chooseModel: answer({ provider: "claude", model: "haiku" }) });
    expect(result.dropped).toEqual([]);
    const prompt = f.get("b:haiku")!.prompts[0]!;
    expect(prompt).toContain("b view 0");
    expect(prompt).toContain("Q?");
    expect(result.rounds.at(-1)!.positions.b).toBeTruthy();
    expect(result.seats.find((s) => s.id === "b")).toMatchObject({ provider: "claude", model: "haiku" });
    expect(result.turns.filter((t) => t.seat === "b").map((t) => t.provider)).toEqual(["gemini", "gemini", undefined]);
  });

  it("asks again when the new model does not start, and drops the participant on a refusal to choose", async () => {
    const chooseModel = answer({ provider: "gpt", model: "nope" }, null);
    const { result, types } = await run({ "a:opus": refuse, "a:nope": "fail-start" }, { chooseModel });
    expect(chooseModel.mock.calls.map(([n]) => n.from.model)).toEqual(["opus", "nope"]);
    expect(chooseModel.mock.calls[1]![0].reason).toMatch(/failed to start/);
    expect(types).toContain("model_skipped");
    expect(result.dropped).toEqual([{ seat: "a", reason: `rate_limit: ${CREDITS}` }]);
    expect(result.report).toBeTruthy();
  });

  it("offers another model to a participant that did not start", async () => {
    const { result } = await run({ "a:opus": "fail-start" }, { chooseModel: answer({ provider: "claude", model: "haiku" }) });
    expect(result.dropped).toEqual([]);
    expect(result.rounds[0]!.positions.a).toBeTruthy();
  });

  it("does not ask when no participant could start", async () => {
    const chooseModel = answer();
    await expect(run({ "a:opus": "fail-start", "b:gemini": "fail-start", "c:gpt": "fail-start" }, { chooseModel })).rejects.toThrow(/could start/);
    expect(chooseModel).not.toHaveBeenCalled();
  });

  it("retries an ordinary limit first, then asks", async () => {
    const chooseModel = answer({ provider: "claude", model: "haiku" });
    const { result, types } = await run({ "c:gpt": limited }, { chooseModel });
    expect(types.filter((x) => x === "retry")).toHaveLength(3);
    expect(chooseModel).toHaveBeenCalledTimes(1);
    expect(result.dropped).toEqual([]);
  });

  it("goes on without an answer after the wait, and asks about that seat only once", async () => {
    const chooseModel = vi.fn(() => new Promise<null>(() => {}));
    const { result } = await run({ "moderator:fable": refuse, "a:opus": refuse }, { chooseModel, chooseModelWaitMs: 20 });
    expect(chooseModel).toHaveBeenCalledTimes(2);
    expect(result.dropped.map((d) => d.seat)).toEqual(["a"]);
    expect(result.moderator).toMatchObject({ provider: "gemini", usedFallback: true });
    expect(result.report).toContain("moderator-fallback");
  });

  it("never waits where nobody can answer", async () => {
    const { f, result, types } = await run({ "moderator:fable": refuse, "a:opus": refuse });
    expect(types).not.toContain("model_needed");
    expect(f.get("a:opus")!.prompts).toHaveLength(1);
    expect(result.dropped.map((d) => d.seat)).toEqual(["a"]);
    expect(result.moderator.usedFallback).toBe(true);
  });

  it.each(["summarize", "cancel"] as const)("a stop ends the wait (%s)", async (mode) => {
    const stop = new StopControl();
    let asked = 0;
    const { result } = await run(
      { "a:opus": refuse },
      { stop, chooseModel: () => (asked++, setTimeout(() => stop[mode](), 10), new Promise<null>(() => {})) },
    );
    expect(asked).toBe(1);
    expect(result.dropped).toEqual([]);
    expect(result.stoppedByUser).toBeTruthy();
  });

  it("asks for a moderator again at the report when the discussion was stopped during the first question", async () => {
    const stop = new StopControl();
    let asked = 0;
    const { result } = await run(
      { "moderator:fable": refuse },
      {
        stop,
        chooseModel: () => (asked++ ? Promise.resolve({ provider: "gpt" as const }) : new Promise<null>(() => {})),
        onProgress: (e) => {
          if (e.type === "answered" && e.seat === "c") setTimeout(() => stop.summarize(), 5);
        },
      },
    );
    expect(asked).toBe(2);
    expect(result.moderator.provider).toBe("gpt");
    expect(result.report).toBeTruthy();
  });

  it("keeps the choice for a resumed run, a branch and the saved chat", async () => {
    const { result } = await run({ "moderator:fable": refuse, "a:opus": refuse }, { chooseModel: async (n) => ({ provider: "gpt", model: n.seat === "a" ? "gpt-a" : "gpt-m" }) });
    const cut = resultUpTo(result, 0);
    expect(cut.replacements).toHaveLength(2);
    expect(cut.replacements!.every((x) => x.turn <= cut.turns.length)).toBe(true);
    const again = await run({ "moderator:fable": refuse, "a:opus": refuse }, { resume: cut });
    expect(again.f.requests.map((r) => r.model)).toEqual(expect.arrayContaining(["gpt-a", "gpt-m"]));
    expect(again.f.requests.map((r) => r.model)).not.toContain("fable");
    const replay = eventsFromResult(result).map((e) => e.event);
    expect(replay.filter((e) => e.type === "model_replaced").map((e) => [e.seat, e.to.model]).sort()).toEqual([["a", "gpt-a"], ["moderator", "gpt-m"]]);
  });
});

describe("short errors in the interface", () => {
  const short = (raw: string) => shortError(raw, (x) => x);
  it("never shows raw data", () => {
    expect(short(`rate_limit: ${CREDITS}`)).toBe("the model needs paid usage credits");
    expect(short("rate_limit: 429")).toBe("the model's limit has run out");
    expect(short('unknown: Internal error: {"code":-32603,"data":{"x":1}}')).toBe("Internal error");
    expect(short('unknown: {"code":1}')).toBe("agent error");
    expect(short("Cancelled before the consilium started")).toBe("Cancelled before the consilium started");
    expect(short(`unknown: ${"x".repeat(500)}`).length).toBeLessThanOrEqual(120);
  });
});

describe("the server", () => {
  const servers: { close: () => void }[] = [];
  afterEach(() => servers.splice(0).forEach((s) => s.close()));
  const configDirs = { builtin: BUILTIN_DIR, user: "/nonexistent" };
  const until = (check: () => boolean) => vi.waitFor(() => expect(check()).toBe(true), { timeout: 5000 });
  const request: SessionRequest = { question: "Q?", panel: "test", resolvedPanel: panel({ participants: [{ id: "a", provider: "claude", role: "analyst" }, { id: "b", provider: "gemini", role: "skeptic" }] }), rounds: 0 };

  it("passes the person's choice to the run that waits for it, and keeps the full error on disk", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "consilium-model-"));
    const { server, sessions } = createConsiliumServer({ sessionsDir: root, createAgent: agentsBy({ "moderator:fable": refuse }).createAgent, webDir: root, ledger: null, configDirs, settingsFile: path.join(root, ".s.json"), spacesFile: path.join(root, ".p.json") });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    servers.push(server);
    let needed = 0;
    sessions.onModelNeeded(() => needed++);
    const id = await sessions.start(request);
    const post = (body: unknown) => fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/sessions/${encodeURIComponent(id)}/model`, { method: "POST", headers: { "content-type": "application/json", "x-consilium": "1" }, body: JSON.stringify(body) });
    await until(() => needed === 1);
    expect((await post({ seat: "moderator" })).status).toBe(400);
    expect((await post({ seat: "a", skip: true })).status).toBe(409);
    expect((await post({ seat: "moderator", provider: "gpt", model: "gpt-m" })).status).toBe(202);
    expect((await post({ seat: "moderator", provider: "gpt" })).status).toBe(409);
    expect((await sessions.outcome(id))?.summary.status).toBe("done");
    const saved = await readFile(path.join(root, id, "transcript.json"), "utf8");
    expect((JSON.parse(saved) as { result: { turns: { error?: { message: string } }[] } }).result.turns.some((t) => t.error?.message === CREDITS)).toBe(true);
    expect(await readCheckpoint(path.join(root, id))).toBeNull();
  });

  it.each<[string, Partial<SessionRequest>]>([
    ["a scheduled run", { series: { id: "s", due: "2026-12-24T09:00:00.000Z" } }],
    ["a planned launch", { unattended: true }],
    ["an outside agent's run", { requestedBy: "Codex" }],
    ["an evaluation", { evalRun: "e" }],
  ])("does not wait in %s", async (_, over) => {
    const root = await mkdtemp(path.join(os.tmpdir(), "consilium-model-"));
    const sessions = new SessionManager({ sessionsDir: root, createAgent: agentsBy({ "moderator:fable": refuse }).createAgent, ledger: null, configDirs });
    const id = await sessions.start({ ...request, ...over });
    expect((await sessions.outcome(id))?.summary.status).toBe("done");
    expect((await sessions.record(id))?.result.moderator).toMatchObject({ provider: "gemini", usedFallback: true });
  });
});
