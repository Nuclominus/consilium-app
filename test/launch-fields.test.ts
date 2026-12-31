// @vitest-environment happy-dom
import type { ComponentType } from "preact";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The web sources are typed by web/tsconfig.json, so the tests load them by address.
const web = <T>(file: string) => import(/* @vite-ignore */ `../web/src/${file}`) as Promise<T>;

const ID = "2026-12-27-queue";
const seats = [
  { id: "engineer", provider: "claude", role: "engineer" },
  { id: "economist", provider: "gemini", role: "economist" },
];
const panel = {
  id: "expert-panel",
  name: "Expert panel",
  source: "builtin",
  spaces: [],
  scenario: "expert-panel",
  rounds: { critique: 1, early_stop: true },
  depth: "standard",
  anonymousCritique: false,
  moderator: { provider: "claude" },
  participants: seats,
};
const meta = {
  version: "0.0.0",
  panels: [panel],
  scenarios: [{ id: "expert-panel", title: "Expert panel", summary: "", stances: {} }],
  roles: seats.map((s) => ({ id: s.role, title: s.role, summary: "" })),
  providers: [],
};
const space = { id: "app", name: "App", path: "/app", selection: "keyword", budgetKb: 100 };
const repeat = { every: "week", weekday: 1, time: "09:00", deferOnLimit: true };
const REPORT = "## Short answer\nKeep Go.\n";
const detail = {
  id: ID,
  question: "Which queue?",
  panelName: "Expert panel",
  scenario: "expert-panel",
  status: "done",
  startedAt: "2026-12-27T00:00:00.000Z",
  finishedAt: "2026-12-27T00:01:00.000Z",
  hasReport: true,
  space: "app",
  panel: { name: "Expert panel", scenario: "expert-panel", language: "auto", rounds: { critique: 1, early_stop: true }, depth: "standard", moderator: { provider: "gpt", model: "gpt-x", fallback: "gemini" }, participants: seats },
  materials: [],
  analysis: { rounds: [0], confidence: {}, agreement: {}, theses: {} },
  report: REPORT,
  reportMd: true,
  dropped: [],
  research: [],
  askable: [],
  events: [{ type: "report", text: REPORT }, { type: "done" }].map((event, i) => ({ seq: i + 1, at: "2026-12-27T00:00:10.000Z", event })),
};

const rest = (ms = 30) => new Promise((r) => setTimeout(r, ms));
let posts: { url: string; body: Record<string, unknown> }[];
/** What the server answers to the next launches. */
let answers: (() => Promise<Response> | Response)[];
let unmount = () => {};

const show = async (file: string, name: string, props: Record<string, unknown>) => {
  const { h, render } = await import("preact");
  const page = (await web<Record<string, ComponentType<Record<string, unknown>>>>(file))[name]!;
  const root = document.querySelector("#app")!;
  render(h(page, props), root);
  unmount = () => render(null, root);
  await rest();
};
const enter = (css: string) => document.querySelector(css)!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));

beforeEach(() => {
  posts = [];
  answers = [];
  localStorage.setItem("consilium-lang", "en");
  document.body.innerHTML = '<div id="app"></div>';
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (init?.method === "POST") {
      posts.push({ url: String(url), body: JSON.parse(String(init.body)) as Record<string, unknown> });
      return (answers.shift() ?? (() => Response.json({ id: "new" })))();
    }
    return Response.json(String(url).startsWith(`/api/sessions/${ID}`) ? detail : String(url).startsWith("/api/sessions") ? [] : { items: [], runs: [], providers: [], rateLimits: [] });
  });
});
afterEach(() => {
  unmount();
  vi.unstubAllGlobals();
});

describe("the question field of the home screen", () => {
  const home = async (choices: Record<string, unknown> = {}) => {
    history.replaceState(null, "", "/");
    const { newDraft } = await import("../web/src/draft.js");
    const ctx = { items: [], busy: false, request: () => ({ files: [], urls: [] }), forget() {}, remove() {}, addFiles() {}, addText: () => null, addPaths() {} };
    await show("views/HomePage.tsx", "HomePage", { meta, metaError: null, onStarted() {}, onMetaChanged: async () => {}, spaces: [space], space, onSettings() {}, draft: Object.assign(newDraft(), { question: "Which queue?", panelId: panel.id }, choices), ctx });
  };

  it.each([
    ["a question", {}],
    ["the first run of a series", { repeat }],
    ["a question with Deep Research, which first asks for the limits", { research: ["engineer"] }],
  ])("starts %s once, however often Enter comes", async (_, choices) => {
    await home(choices);
    for (let i = 0; i < 4; i++) enter("#q");
    await rest();
    enter("#q");
    await rest();
    expect(posts.map((p) => p.url)).toEqual(["/api/sessions"]);
    expect(posts[0]!.body).toMatchObject({ question: "Which queue?", panel: "expert-panel", space: "app", spaces: ["app"], ...("repeat" in choices ? { repeat } : {}) });
  });

  it("starts again after a failed launch", async () => {
    answers = [() => Response.json({ error: "no" }, { status: 500 })];
    await home();
    enter("#q");
    enter("#q");
    await rest();
    expect(posts).toHaveLength(1);
    enter("#q");
    await rest();
    expect(posts).toHaveLength(2);
  });
});

describe("the field under a report", () => {
  const followUp = async (spaces: unknown[]) => {
    history.replaceState(null, "", `/s/${ID}`);
    await show("views/SessionPage.tsx", "SessionPage", { id: ID, tab: "stream", meta, spaces, sessions: [], decisions: [], onDecisionsChanged() {}, onChanged() {}, onSessionsChanged() {}, onFollowUp() {} });
    const field = await vi.waitFor(() => {
      const el = document.querySelector<HTMLTextAreaElement>("#fq");
      expect(el).not.toBeNull();
      return el!;
    });
    field.value = "And with half the budget?";
    field.dispatchEvent(new Event("input", { bubbles: true }));
    await rest();
    enter("#fq");
    enter("#fq");
    await rest();
    expect(posts.map((p) => p.url)).toEqual(["/api/sessions"]);
    return posts[0]!.body;
  };

  it("asks the same moderator, in the same space", async () => {
    expect(await followUp([space])).toMatchObject({ question: "And with half the budget?", moderator: { provider: "gpt", model: "gpt-x", fallback: "gemini" }, space: "app", previous: [ID], participants: seats });
  });

  it("starts outside a space that is gone", async () => {
    expect(await followUp([])).not.toHaveProperty("space");
  });
});
