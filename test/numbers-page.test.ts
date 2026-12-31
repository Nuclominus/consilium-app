// @vitest-environment happy-dom
import type { ComponentType } from "preact";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CheckedNumber } from "../src/report/numbers.js";

// The web sources are typed by web/tsconfig.json, so the tests load them by address.
const web = <T>(file: string) => import(/* @vite-ignore */ `../web/src/${file}`) as Promise<T>;

const ID = "2026-12-28-team";
const seats = ["engineer", "economist"].map((id, i) => ({ id, label: "AB"[i], provider: "claude", role: { id, title: id, summary: "", prompt: "" }, transport: "acp" }));
const REPORT = "## Brief answer\nThe team costs **172,400** $ a year.\n\n## Disagreements\nHiring is 30–40% faster. `30–40%` is a number, `f(30–40%)` stays code.\n\n| Item | Sum |\n|---|---|\n| Team | 172,400 $ |\n| Licences | 9,600 $ |\n";
const numbers: CheckedNumber[] = [
  { text: "9,600 $", meaning: "licences", source: "budget.md", state: "ok", reason: "in_file", origin: { kind: "file", ref: "budget.md" } },
  { text: "172,400 $", meaning: "a year of the team", formula: "3*4800*12+9600", state: "mismatch", reason: "differs", result: "182,400 $" },
  { text: "30–40%", meaning: "faster hiring", source: "B", state: "none", reason: "estimate", origin: { kind: "seat", ref: "economist" } },
];
const base = {
  id: ID,
  question: "What does the team cost?",
  title: "Team cost",
  panelName: "P",
  panelId: "p",
  scenario: "expert-panel",
  status: "done",
  startedAt: "2026-12-28T00:00:00.000Z",
  finishedAt: "2026-12-28T00:01:00.000Z",
  hasReport: true,
  panel: { name: "P", scenario: "expert-panel", language: "auto", rounds: { critique: 1, early_stop: true }, depth: "standard", moderator: { provider: "claude" }, participants: seats.map((s) => ({ id: s.id, provider: s.provider, role: s.id })) },
  materials: [],
  analysis: { rounds: [0], confidence: { engineer: [0.7], economist: [0.7] }, agreement: {}, theses: {} },
  report: REPORT,
  reportMd: true,
  dropped: [],
  research: [],
  demo: true,
  askable: ["engineer", "economist", "moderator"],
  events: [{ type: "starting", seats, moderator: { provider: "claude" } }, { type: "report", text: REPORT }, { type: "done" }].map((event, i) => ({ seq: i + 1, at: "2026-12-28T00:00:10.000Z", event })),
};

const $ = (css: string) => document.querySelector<HTMLElement>(css)!;
const $$ = (css: string) => [...document.querySelectorAll<HTMLElement>(css)];
const rest = () => new Promise((r) => setTimeout(r, 30));
const click = async (el: HTMLElement) => (el.click(), await rest());
const button = (text: string, inside = "") => $$(`${inside} button`).find((b) => b.textContent === text)!;

let unmount: () => void = () => {};
let posts: [string, unknown][];
let detail: Record<string, unknown>;

async function open(extra: Record<string, unknown>) {
  detail = { ...base, ...extra };
  const { h, render } = await import("preact");
  const { SessionPage } = await web<{ SessionPage: ComponentType<Record<string, unknown>> }>("views/SessionPage.tsx");
  const root = $("#app");
  render(h("main", { class: "main" }, h(SessionPage, { id: ID, tab: "report", meta: null, spaces: [], sessions: [], decisions: [], onDecisionsChanged() {}, onChanged() {}, onSessionsChanged() {}, onFollowUp() {} })), root);
  unmount = () => render(null, root);
  await vi.waitFor(() => expect($(".report-prose")).not.toBeNull());
  await rest();
}

beforeEach(() => {
  posts = [];
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (init?.method === "POST") posts.push([String(url).split(ID)[1]!, JSON.parse(String(init.body))]);
    return Response.json(String(url).startsWith(`/api/sessions/${ID}`) ? detail : { items: [], agents: [] });
  });
  localStorage.setItem("consilium-lang", "en");
  document.body.innerHTML = '<div id="app"></div>';
  history.replaceState(null, "", `/s/${ID}/report`);
});
afterEach(() => {
  unmount();
  vi.unstubAllGlobals();
});

describe("the check of numbers on the report page", () => {
  it("marks the numbers in the text without changing it", async () => {
    await open({ numbers });
    const marks = $$(".report-prose .num-mark");
    expect(marks.map((m) => [m.textContent, m.getAttribute("aria-label")])).toEqual([
      ["172,400 $", "172,400 $: Does not add up"],
      ["30–40%", "30–40%: No source"],
      ["30–40%", "30–40%: No source"],
      ["172,400 $", "172,400 $: Does not add up"],
      ["9,600 $", "9,600 $: Adds up"],
    ]);
    expect($$(".report-prose code").map((c) => c.textContent)).toEqual(["30–40%", "f(30–40%)"]);
    expect($(".report-prose").textContent).toContain("The team costs 172,400 $ a year.");
  });

  it("opens the tab at the number from a mark, by mouse or keyboard", async () => {
    await open({ numbers });
    await click($('[aria-controls="session-panel"]'));
    expect($$(".info-tabs button").map((b) => b.textContent)).toEqual(["Positions", "Numbers", "About"]);
    await click($(".report-prose .num-mark.none"));
    expect($('.info-tabs [aria-selected="true"]').textContent).toBe("Numbers");
    expect($(".num-card.current").getAttribute("aria-label")).toBe("30–40%: No source");
    $(".report-prose .num-mark.ok").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await rest();
    expect(document.activeElement!.getAttribute("aria-label")).toBe("9,600 $: Adds up");
  });

  it("lists what needs attention first and shows the calculation and the origin", async () => {
    await open({ numbers });
    await click($('[aria-controls="session-panel"]'));
    await click(button("Numbers"));
    expect($(".num-summary").textContent).toBe("3 numbers in the report1 adds up, 1 does not add up, 1 without a source");
    expect($$(".num-card .num-pill").map((p) => p.textContent)).toEqual(["Does not add up", "No source", "Adds up"]);
    expect($$(".num-origin").map((p) => p.textContent)).toEqual(["Calculated by the moderator", "economist, own estimate", "budget.md"]);
    expect($(".num-formula").textContent!.replaceAll("\u00a0", " ")).toBe("3 × 4,800 × 12 + 9,600 = 182,400 $");
  });

  it("corrects a number in the chosen places after showing them", async () => {
    await open({ numbers });
    expect($(".num-strip span").textContent).toBe("One number does not match its calculation.");
    await click(button("Correct in the report", ".num-strip"));
    expect(posts).toEqual([]);
    expect($(".num-fix del").textContent).toBe("172,400 $");
    expect($(".num-fix ins").textContent).toBe("182,400 $");
    const places = $$(".num-fix input") as HTMLInputElement[];
    expect(places.map((p) => p.checked)).toEqual([true, false]);
    expect($$(".num-fix label b").map((b) => b.textContent)).toEqual(["Brief answer", "Disagreements"]);
    await click(places[1]!);
    await click(button("Replace"));
    expect(posts).toEqual([["/numbers/fix", { number: 1, text: "172,400 $", to: "182,400 $", places: [0, 1] }]]);
  });

  it("notes a correction and can put the report back", async () => {
    await open({ numbers: numbers.map((n) => ({ ...n, state: "ok" })), numberFixes: [{ from: "172,400 $", to: "182,400 $", meaning: "", formula: "", at: "x", places: 1 }] });
    expect($(".num-strip")).toBeNull();
    expect($(".num-note").textContent).toContain("172,400 $ → 182,400 $");
    await click($('[aria-controls="session-panel"]'));
    await click(button("Numbers"));
    await click(button("Put the report back"));
    expect(posts).toEqual([["/numbers/restore", {}]]);
  });

  it("asks the moderator only on a click when there is no list, and says when there are no numbers", async () => {
    await open({});
    expect($$(".num-mark, .num-strip")).toEqual([]);
    await click($('[aria-controls="session-panel"]'));
    await click(button("Numbers"));
    expect(posts).toEqual([]);
    expect($(".num-empty").textContent).toContain("One turn of the moderator:");
    await click(button("Check the numbers"));
    expect(posts).toEqual([["/numbers", {}]]);
    unmount();
    await open({ numbers: [] });
    await click($('[aria-controls="session-panel"]'));
    expect($(".num-empty").textContent).toBe("The moderator found no key numbers in this report.");
  });
});
