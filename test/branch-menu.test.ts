// @vitest-environment happy-dom
import type { ComponentType } from "preact";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The web sources are typed by web/tsconfig.json, so the tests load them by address.
const web = <T>(file: string) => import(/* @vite-ignore */ `../web/src/${file}`) as Promise<T>;

const ID = "2026-12-28-queue";
const role = (id: string) => ({ id, title: id, summary: `about ${id}` });
const participants = [
  { id: "a", provider: "claude", role: "analyst", color: 0 },
  { id: "b", provider: "gemini", role: "skeptic", color: 1 },
  { id: "c", provider: "gpt", role: "economist", color: 2 },
];
const panel = { id: "duo", name: "Duo", source: "builtin", spaces: [], scenario: "standard", rounds: { critique: 1, early_stop: false }, depth: "standard", anonymousCritique: false, moderator: { provider: "claude" }, participants: [{ id: "x", provider: "claude", role: "analyst" }, { id: "y", provider: "gpt", role: "lawyer" }] };
const meta = { version: "0.0.0", panels: [panel], scenarios: [{ id: "standard", title: "Standard", summary: "", stances: {} }], roles: ["analyst", "skeptic", "economist", "lawyer"].map(role), providers: [] };
const answer = (seat: string, round: number) => ({ type: "answered", seat, round, thesis: "x", durationMs: 1, text: "x", position: null });
const REPORT = "## Short answer\nKeep Go.\n";
const detail = {
  id: ID,
  question: "Which queue?",
  panelName: "Three",
  scenario: "standard",
  status: "done",
  startedAt: "2026-12-28T00:00:00.000Z",
  finishedAt: "2026-12-28T00:01:00.000Z",
  hasReport: true,
  panel: { name: "Three", scenario: "standard", language: "auto", rounds: { critique: 1, early_stop: false }, moderator: { provider: "claude" }, participants },
  materials: [],
  analysis: { rounds: [0, 1], confidence: {}, agreement: {}, theses: {} },
  report: REPORT,
  reportMd: true,
  dropped: [{ seat: "c", reason: "rate_limit" }],
  turnCosts: { a: 2, b: 3, c: 4, moderator: 1 },
  research: [],
  askable: ["a", "b"],
  events: [
    { type: "starting", seats: participants.map((p, i) => ({ ...p, label: "ABC"[i], role: role(p.role), transport: "acp" })), moderator: { provider: "claude" } },
    { type: "round_start", round: 0 },
    ...["a", "b", "c"].map((s) => answer(s, 0)),
    { type: "round_start", round: 1 },
    ...["a", "b"].map((s) => answer(s, 1)),
    { type: "report", text: REPORT },
    { type: "done" },
  ].map((event, i) => ({ seq: i + 1, at: "2026-12-28T00:00:10.000Z", event })),
};

const rest = (ms = 30) => new Promise((r) => setTimeout(r, ms));
let posts: { url: string; body: Record<string, unknown> }[];
let unmount = () => {};
const all = (css: string) => [...document.querySelectorAll<HTMLElement>(css)];
const click = async (el: HTMLElement | undefined) => {
  el!.click();
  await rest();
};
const button = (text: string) => all("button").find((b) => b.textContent!.trim() === text);
const pill = () => document.querySelector<HTMLElement>(".lineup-btn")!;
const lines = () => all(".lineup-menu .seat-line[data-seat]").map((l) => l.querySelector(".who > span")!.textContent);
const enter = () => document.querySelector("#fq")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));

beforeEach(async () => {
  posts = [];
  localStorage.setItem("consilium-lang", "en");
  document.body.innerHTML = '<div id="app"></div>';
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (init?.method === "POST") {
      posts.push({ url: String(url), body: JSON.parse(String(init.body)) as Record<string, unknown> });
      return Response.json({ id: "new" });
    }
    if (String(url).startsWith("/api/models")) return Response.json({ provider: "claude", models: [{ id: "opus", name: "Opus" }], current: null });
    return Response.json(String(url).startsWith(`/api/sessions/${ID}`) ? detail : String(url).startsWith("/api/sessions") ? [] : { items: [], runs: [], agents: [], providers: [], rateLimits: [] });
  });
  history.replaceState(null, "", `/s/${ID}`);
  const { h, render } = await import("preact");
  const { SessionPage } = await web<Record<string, ComponentType<Record<string, unknown>>>>("views/SessionPage.tsx");
  const root = document.querySelector("#app")!;
  render(h(SessionPage!, { id: ID, tab: "stream", meta, spaces: [], sessions: [], decisions: [], onDecisionsChanged() {}, onChanged() {}, onSessionsChanged() {}, onFollowUp() {} }), root);
  unmount = () => render(null, root);
  await vi.waitFor(() => expect(document.querySelector("#fq")).not.toBeNull());
  await click(button("What if"));
});
afterEach(() => {
  unmount();
  vi.unstubAllGlobals();
});

describe("the line-up of a what-if branch", () => {
  it("starts as this chat was after the chosen round, and needs a condition", async () => {
    expect(pill().textContent).toBe("2 participants");
    await click(button("Round 1"));
    expect(pill().textContent).toBe("3 participants");
    enter();
    await rest();
    expect(posts).toEqual([]);
  });

  it("starts once with an empty condition after a panel was taken, and keeps the seat both have", async () => {
    await click(pill());
    expect(lines()).toEqual(["keeps their answers", "keeps their answers"]);
    await click(document.querySelector<HTMLElement>(".lineup-menu .panel-picker button")!);
    await click(all(".dropdown-option").find((o) => o.textContent === "Duo"));
    expect(lines()).toEqual(["keeps their answers", "answers from scratch"]);
    expect(pill().textContent).toBe("2 participants · 1 new");
    expect(document.querySelector<HTMLTextAreaElement>("#fq")!.placeholder).toContain("(optional)");
    expect(document.querySelector(".composer-bar .composer-hint")!.textContent).toBe("About Claude 3%, GPT 8% of the 5-hour limit");
    for (let i = 0; i < 4; i++) enter();
    await rest();
    enter();
    expect(posts).toEqual([{ url: `/api/sessions/${ID}/branch`, body: { afterRound: 1, note: "", rounds: 1, participants: [{ keep: "a", color: 0 }, { id: "y", provider: "gpt", role: "lawyer", color: 1 }] } }]);
  });

  it("goes back to the line-up of this chat", async () => {
    await click(pill());
    await click(button("Add participant"));
    expect(pill().textContent).toBe("3 participants · 1 new");
    await click(button("Put it back"));
    expect(pill().textContent).toBe("2 participants");
    expect(document.querySelector(".lineup-bar")).toBeNull();
  });

  it("says why it cannot start when nobody of this chat stays", async () => {
    await click(pill());
    await click(button("Add participant"));
    await click(button("Add participant"));
    for (let i = 0; i < 2; i++) await click(document.querySelector<HTMLElement>(".lineup-menu .seat-remove")!);
    expect(document.querySelector(".lineup-bar")!.textContent).toContain("Keep at least one participant of this chat");
    enter();
    await rest();
    expect(posts).toEqual([]);
  });
});
