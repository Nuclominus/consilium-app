import { mkdtemp, readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { BUILTIN_DIR } from "../src/config/load.js";
import { PanelSchema, type Role } from "../src/config/schema.js";
import { askableSeats, askSeat, findSeat, type FollowUp } from "../src/orchestrator/followup.js";
import { runConsilium, type ConsiliumResult } from "../src/orchestrator/orchestrator.js";
import { SessionManager, type LoggedEvent } from "../src/server/sessions.js";
import { turnCosts } from "../src/server/usage.js";
import { withFollowUps } from "../src/session/followups.js";
import { renderReport } from "../src/session/report.js";
import { fakeFactory, position, type Script } from "./fakes/fake-agent.js";

const roles = new Map<string, Role>([
  ["analyst", { id: "analyst", title: "Analyst", prompt: "Analyse." }],
  ["skeptic", { id: "skeptic", title: "Skeptic", prompt: "Doubt." }],
]);
const panel = PanelSchema.parse({
  name: "test",
  moderator: { provider: "claude", fallback: "gpt" },
  participants: [
    { id: "a", provider: "claude", role: "analyst" },
    { id: "b", provider: "gemini", role: "skeptic" },
  ],
  rounds: { critique: 1, early_stop: false },
});
const base = { question: "Should we do X?", panel, materials: [], workdir: "/tmp/x" };

const consilium = (f = fakeFactory({}, { resumable: true })) => runConsilium({ ...base, roles, retryDelaysMs: [0], createAgent: f.factory });
const followUp = (over: Partial<FollowUp>): FollowUp => ({ id: "f", seat: "b", question: "Why?", askedAt: "2026-01-01T00:00:00.000Z", ...over });

describe("asking a participant after the report", () => {
  it("keeps the session ids of the participants and of the moderator who wrote the report", async () => {
    expect((await consilium()).sessions).toEqual({ a: "a-session", b: "b-session", moderator: "moderator-session" });
    const f = fakeFactory({ moderator: () => ({ error: { kind: "auth", message: "no" } }) }, { resumable: true });
    expect((await consilium(f)).sessions?.moderator).toBe("moderator-fallback-session");
  });

  it("resumes the participant's own session and sends only the report and the question", async () => {
    const result = await consilium();
    const f = fakeFactory({ b: () => "Because of the risk." }, { resumable: true });
    const out = await askSeat({ ...base, seat: "b", ask: "When would you agree?", result, earlier: [], createAgent: f.factory });
    expect(out).toMatchObject({ answer: "Because of the risk.", resumed: true, sessionId: "b-session" });
    expect(f.requests).toHaveLength(1);
    expect(f.requests[0]).toMatchObject({ name: "b", provider: "gemini", resumeSessionId: "b-session" });
    const prompt = f.agents.get("b")!.prompts[0]!;
    expect(prompt).toContain("When would you agree?");
    expect(prompt).toContain("Report by moderator");
    expect(prompt).not.toContain("you do not see your earlier turns");
    expect(f.agents.get("b")!.closed).toBe(true);

    // The second question continues the session that already has the report.
    const again = fakeFactory({ b: () => "Yes." }, { resumable: true });
    await askSeat({ ...base, seat: "b", ask: "And then?", result, earlier: [followUp({ answer: "Because.", sessionId: "b-session" })], createAgent: again.factory });
    expect(again.agents.get("b")!.prompts[0]).not.toContain("Report by moderator");
  });

  it("briefs a new session when the old one cannot be resumed", async () => {
    const result = await consilium(fakeFactory());
    expect(result.sessions).toBeUndefined();
    const f = fakeFactory({ b: () => "Still no." });
    const out = await askSeat({ ...base, seat: "b", ask: "Sure?", result, earlier: [followUp({ question: "Before?", answer: "Earlier answer." })], createAgent: f.factory });
    expect(out).toMatchObject({ answer: "Still no.", resumed: false });
    const prompt = f.agents.get("b")!.prompts[0]!;
    for (const part of ["Should we do X?", "b view 0", "b view 1", "Participant A (role: Analyst)", "a view 1", "Report by moderator", "Before?", "Earlier answer.", "Sure?"]) expect(prompt).toContain(part);
    // The others stay anonymous.
    expect(prompt).not.toMatch(/claude/i);
  });

  it("opens a new session when the resumed one fails", async () => {
    const result = await consilium();
    let turns = 0;
    const script: Script = () => (turns++ === 0 ? { error: { kind: "unknown", message: "session gone" } } : "Second try.");
    const f = fakeFactory({ b: script }, { resumable: true });
    const out = await askSeat({ ...base, seat: "b", ask: "Sure?", result, earlier: [], createAgent: f.factory });
    expect(out).toMatchObject({ answer: "Second try.", resumed: false });
    expect(f.requests.map((r) => r.resumeSessionId)).toEqual(["b-session", undefined]);
    expect(f.agents.get("b")!.prompts[0]).toContain("you do not see your earlier turns");
  });

  it("asks the moderator, with the whole discussion when its session is not resumed", async () => {
    const result = await consilium();
    const f = fakeFactory({ moderator: () => "I weighed both." });
    const out = await askSeat({ ...base, seat: "moderator", ask: "Why so?", result, earlier: [], createAgent: f.factory });
    expect(out.answer).toBe("I weighed both.");
    const prompt = f.agents.get("moderator")!.prompts[0]!;
    for (const part of ["a view 0", "b view 1", "Report by moderator", "Why so?"]) expect(prompt).toContain(part);
    expect(prompt).not.toContain("Write the final report");
  });

  it("reports a failure instead of an answer", async () => {
    const result = await consilium();
    const limit = fakeFactory({ b: () => ({ error: { kind: "rate_limit", message: "later" } }) }, { resumable: true });
    expect(await askSeat({ ...base, seat: "b", ask: "?", result, earlier: [], createAgent: limit.factory })).toMatchObject({ error: "rate_limit: later" });
    expect(limit.requests).toHaveLength(1);
    expect((await askSeat({ ...base, seat: "b", ask: "?", result, earlier: [], createAgent: fakeFactory({ b: "fail-start" }).factory })).error).toContain("cannot start");
  });

  it("finds a seat by id, letter or role, and leaves out those who never answered", async () => {
    const result = await consilium();
    expect(askableSeats(result)).toEqual(["a", "b", "moderator"]);
    expect([findSeat(result, "b"), findSeat(result, "B"), findSeat(result, "skeptic"), findSeat(result, "Moderator"), findSeat(result, "nobody")]).toEqual(["b", "b", "b", "moderator", null]);
    const silent: ConsiliumResult = { ...result, rounds: result.rounds.map((r) => ({ ...r, positions: { a: r.positions.a! } })) };
    expect(askableSeats(silent)).toEqual(["a", "moderator"]);
    expect(findSeat(silent, "b")).toBeNull();
  });

  it("puts the answers into report.md as their own section, right after the moderator's text", async () => {
    const result = await consilium();
    const report = renderReport({ question: base.question, panel, materials: [], result });
    expect(withFollowUps(report, [followUp({ error: "timeout: slow" })], result)).toBe(report);
    const md = withFollowUps(report, [followUp({ answer: "Because of the risk." })], result);
    expect(md).toContain("## Уточнення після звіту\n\n### Учасник B (Skeptic)\n\n> Why?\n\nBecause of the risk.");
    expect(md.indexOf("Report by moderator")).toBeLessThan(md.indexOf("## Уточнення"));
    expect(md.indexOf("## Уточнення")).toBeLessThan(md.indexOf("## Додаток"));
  });

  it("estimates what one more turn costs from what the session used", async () => {
    const result = await consilium();
    // Claude took two turns as "a" and two as the moderator (title and report).
    const cost = turnCosts(result, [{ provider: "claude", fiveHour: { points: 8 } }, { provider: "gemini", fiveHour: { points: 6, reset: true } }]);
    expect(cost).toEqual({ a: 2, moderator: 2 });
  });
});

describe("questions after the report in a saved session", () => {
  async function saved(script: Script = () => "Because of the risk.") {
    const root = await mkdtemp(path.join(os.tmpdir(), "consilium-ask-"));
    let after = false;
    const f = fakeFactory({ analyst: (p, n) => (after ? script(p, n) : position("analyst")) }, { resumable: true });
    const sessions = new SessionManager({ sessionsDir: root, createAgent: f.factory, ledger: null, configDirs: { builtin: BUILTIN_DIR, user: path.join(root, "user") } });
    const id = await sessions.start({ question: "Чи варто?", panel: "smoke", rounds: 0 });
    await new Promise<void>((r) => sessions.onFinished(() => r()));
    after = true;
    const seat = (await sessions.get(id))!.panel.participants[0]!.id;
    return { root, f, sessions, id, seat };
  }
  const answered = (sessions: SessionManager, id: string, from: number) =>
    new Promise<LoggedEvent[]>((resolve) => {
      const got: LoggedEvent[] = [];
      sessions.subscribe(id, from, (e) => {
        got.push(e);
        if (e.event.type === "followup_answered" || e.event.type === "followup_failed") resolve(got);
      });
    });

  it("streams the answer, keeps it in followups.json and leaves the report alone", async () => {
    const { root, sessions, id, seat } = await saved();
    const before = await readFile(path.join(root, id, "report.md"), "utf8");
    const base = (await sessions.get(id))!.events.length;
    expect(await sessions.ask(id, "nobody", "Чому?")).toBe("no_seat");
    expect(await sessions.ask("missing", seat, "Чому?")).toBe("missing");

    const first = sessions.ask(id, seat, "Чому?");
    expect(await sessions.ask(id, seat, "Двічі?")).toBe("busy");
    expect(await first).toMatchObject({ seat });
    const events = await answered(sessions, id, base);
    expect(events.map((e) => e.event.type)).toEqual(["followup_asked", "followup_answered"]);
    expect(events[0]!.seq).toBe(base + 1);

    const detail = (await sessions.get(id))!;
    expect(detail.asking).toBeUndefined();
    expect(detail.events.slice(base).map((e) => [e.seq, e.event.type])).toEqual(events.map((e) => [e.seq, e.event.type]));
    // A client that subscribes late still gets the end of the stream.
    expect((await answered(sessions, id, detail.events.at(-1)!.seq)).length).toBe(1);

    const file = JSON.parse(await readFile(path.join(root, id, "followups.json"), "utf8")) as { items: FollowUp[] };
    expect(file.items).toHaveLength(1);
    expect(file.items[0]).toMatchObject({ seat, question: "Чому?" });
    expect(file.items[0]!.answer).toBeTruthy();
    expect(await readFile(path.join(root, id, "report.md"), "utf8")).toBe(before);
    expect(await sessions.reportMarkdown(id)).toContain("## Уточнення після звіту");
    expect((await sessions.archiveEntries(id))!.find((e) => e.name.endsWith("/report.md"))!.text).toContain("Чому?");
  });

  it("shows a question the app closed on as interrupted", async () => {
    const { root, sessions, id, seat, f } = await saved();
    await sessions.ask(id, seat, "Чому?");
    await answered(sessions, id, 0);
    const file = path.join(root, id, "followups.json");
    const { writeFile } = await import("node:fs/promises");
    await writeFile(file, JSON.stringify({ version: 1, items: [{ id: "x", seat, question: "Чому?", askedAt: new Date().toISOString() }] }));
    const later = new SessionManager({ sessionsDir: root, createAgent: f.factory, ledger: null });
    expect((await later.get(id))!.events.at(-1)!.event).toMatchObject({ type: "followup_failed", id: "x" });
  });

  it("asks demo agents about a demo consilium, never real ones", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "consilium-ask-demo-"));
    const real = fakeFactory();
    const demo = fakeFactory();
    const sessions = new SessionManager({ sessionsDir: root, createAgent: real.factory, ledger: null, configDirs: { builtin: BUILTIN_DIR, user: path.join(root, "user") } });
    const id = await sessions.start({ question: "Демо?", panel: "smoke", rounds: 0 }, { createAgent: demo.factory, ledger: null });
    await new Promise<void>((r) => sessions.onFinished(() => r()));
    await sessions.ask(id, "moderator", "Чому?");
    const events = await answered(sessions, id, 0);
    expect(events.at(-1)!.event).toMatchObject({ type: "followup_answered", text: expect.stringContaining("(Демо)") as string });
    expect(real.requests).toHaveLength(0);
  }, 15_000);
});
