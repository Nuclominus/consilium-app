// @vitest-environment happy-dom
import type { ComponentType } from "preact";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The web sources are typed by web/tsconfig.json, so the tests load them by address.
const web = <T>(file: string) => import(/* @vite-ignore */ `../web/src/${file}`) as Promise<T>;

interface Router {
  useRoute(): { page: string; id: string; tab: string; find?: unknown };
  navigate(to: string): void;
  canGoBack(): boolean;
  onLinkClick(e: MouseEvent): void;
}

const ID = "2026-12-27-queue";
const role = (id: string) => ({ id, title: id, summary: "", prompt: "" });
const seats = [
  { id: "engineer", label: "A", provider: "claude", role: role("engineer"), transport: "acp" },
  { id: "economist", label: "B", provider: "gemini", role: role("economist"), transport: "acp" },
];
const REPORT = "## Short answer\nKeep Go.\n\n## Participants' positions\n**engineer (A).** Go fits.\n\n**economist (B).** It does not pay off.\n";
const answered = (seat: string) => ({ type: "answered", seat, round: 0, thesis: `${seat} says`, confidence: 0.7, durationMs: 1000, text: "Because.", position: { thesis: `${seat} says`, arguments: [], sources: [], questions: [], confidence: 0.7 } });
const detail = {
  id: ID,
  question: "Which queue?",
  title: "Which queue",
  panelName: "Expert panel",
  panelId: "expert-panel",
  scenario: "expert-panel",
  status: "done",
  startedAt: "2026-12-27T00:00:00.000Z",
  finishedAt: "2026-12-27T00:01:00.000Z",
  hasReport: true,
  panel: { name: "Expert panel", scenario: "expert-panel", language: "auto", rounds: { critique: 1, early_stop: true }, depth: "standard", moderator: { provider: "claude" }, participants: seats.map((s) => ({ id: s.id, provider: s.provider, role: s.id })) },
  materials: [],
  analysis: { rounds: [0], confidence: { engineer: [0.7], economist: [0.7] }, agreement: {}, theses: { engineer: [{ round: 0, thesis: "a" }], economist: [{ round: 0, thesis: "b" }] } },
  report: REPORT,
  reportMd: true,
  dropped: [],
  research: [],
  demo: true,
  askable: ["engineer", "economist", "moderator"],
  events: [{ type: "starting", seats, moderator: { provider: "claude" } }, { type: "round_start", round: 0 }, answered("engineer"), answered("economist"), { type: "report", text: REPORT }, { type: "done" }].map((event, i) => ({ seq: i + 1, at: "2026-12-27T00:00:10.000Z", event })),
};

const $ = (css: string) => document.querySelector<HTMLElement>(css)!;
const $$ = (css: string) => [...document.querySelectorAll<HTMLElement>(css)];
const rest = () => new Promise((r) => setTimeout(r, 30));
const click = async (el: HTMLElement) => (el.click(), await rest());
const tab = (i: number) => click($$(".bar-tabs a")[i]!);
const shown = () => $('.view[data-off="false"]').getAttribute("aria-label");

let unmount: () => void;
let router: Router;

beforeEach(async () => {
  vi.stubGlobal("fetch", async (url: string) => Response.json(String(url).startsWith(`/api/sessions/${ID}`) ? detail : { items: [] }));
  localStorage.setItem("consilium-lang", "en");
  document.body.innerHTML = '<div id="app"></div>';
  history.replaceState(null, "", `/s/${ID}/report`);
  const { h, render } = await import("preact");
  const { SessionPage } = await web<{ SessionPage: ComponentType<Record<string, unknown>> }>("views/SessionPage.tsx");
  router = await web<Router>("router.ts");
  const Page = () => {
    const route = router.useRoute();
    if (route.page !== "session") return h("p", { id: "elsewhere" }, route.page);
    return h("main", { class: "main", onClick: router.onLinkClick }, h(SessionPage, { key: route.id, id: route.id, tab: route.tab, find: route.find, meta: null, spaces: [], sessions: [], decisions: [], onDecisionsChanged() {}, onChanged() {}, onSessionsChanged() {}, onFollowUp() {} }));
  };
  const root = $("#app");
  render(h(Page, null), root);
  await rest();
  unmount = () => render(null, root);
});
afterEach(() => {
  unmount();
  vi.unstubAllGlobals();
});

describe("the tabs of a session", () => {
  it("are Chat, Report and Positions map; the button beside the report shows the progress", async () => {
    expect($$(".bar-tabs a").map((a) => a.textContent)).toEqual(["Chat", "Report", "Positions map"]);
    await click($('[aria-controls="session-rounds"]'));
    expect($(".rounds h2").textContent).toBe("Progress");
    expect($$(".rounds .msg").length).toBe(3);
    expect($$(".rounds :is(textarea, input, form)")).toEqual([]);
  });

  it("change the content and leave the bar, the pill and the panel's switch as they are", async () => {
    const same = () => [$(".session-bar"), $(".bar-name"), $(".bar-tabs"), $(".bar-tabs .seg-pill"), $(".report-body")];
    const before = same();
    expect(shown()).toBe("Report");
    for (const [i, name] of [
      [0, "Chat"],
      [2, "Positions map"],
      [1, "Report"],
    ] as const) {
      await tab(i);
      expect(shown()).toBe(name);
      same().forEach((el, k) => expect(el).toBe(before[k]));
    }
  });

  it("have one top heading each", async () => {
    const top = () => $$('.session :is(h1, [role="heading"][aria-level="1"])').filter((e) => !e.closest("[inert]")).map((e) => e.className);
    expect(top()).toEqual(["q"]);
    for (const i of [0, 2]) {
      await tab(i);
      expect(top()).toEqual(["bar-name"]);
    }
  });

  it("wait on the side their tab lies on, and only the open one can be used", async () => {
    await tab(0);
    await tab(2);
    await tab(1);
    const views = Object.fromEntries($$(".view").map((v) => [v.getAttribute("aria-label"), [v.dataset.side, v.hasAttribute("inert")]]));
    expect(views).toMatchObject({ Chat: ["left", true], "Positions map": ["right", true] });
    expect(views.Report![1]).toBe(false);
  });

  it("are one step for Back", async () => {
    router.navigate("/panels");
    await rest();
    expect($("#elsewhere").textContent).toBe("panels");
    expect(router.canGoBack()).toBe(true);
    router.navigate(`/s/${ID}/report`);
    await rest();
    const steps = history.length;
    await tab(0);
    await tab(2);
    expect(history.length).toBe(steps);
    expect(location.pathname).toBe(`/s/${ID}/map`);
    expect(history.state).toMatchObject({ depth: 2, from: "/panels" });
    expect($(".session-bar .back-btn").getAttribute("aria-label")).toBe("Back: Participant panels");
  });
});

describe("switching between sessions", () => {
  const open = async (to: string) => (router.navigate(to), await rest());
  const other = (n: number) => `/s/${ID}-${n}/report`;

  it("leaves the main screen one step back, however many were opened", async () => {
    await open("/");
    await open(other(1));
    const steps = history.length;
    const { key } = history.state;
    await open(other(2));
    await open(`/s/${ID}-3`);
    expect(history.length).toBe(steps);
    expect(history.state).toMatchObject({ depth: 1, from: "/" });
    expect(history.state.key).not.toBe(key);
    expect($(".session-bar .back-btn").getAttribute("aria-label")).toBe("Back: New question");
  });

  it("keeps the page the first of them was opened from", async () => {
    await open("/search?q=go");
    await open(other(1));
    await open(other(2));
    expect(history.state).toMatchObject({ depth: 2, from: "/search?q=go" });
  });

  it("does not come back through the main screen: nothing is behind it", async () => {
    await open(other(1));
    await open("/");
    expect(router.canGoBack()).toBe(false);
    await open(other(2));
    expect(history.state).toMatchObject({ depth: 1, from: "/" });
  });
});

describe("the field under a finished consilium", () => {
  it("stays the same field with the same text in every mode", async () => {
    await tab(0);
    const field = $(".chat textarea") as HTMLTextAreaElement;
    const send = $(".chat .send-btn");
    field.value = "And what about Kafka?";
    field.dispatchEvent(new Event("input", { bubbles: true }));
    for (const i of [1, 2, 0]) {
      await click($$(".composer-modes button")[i]!);
      expect($(".chat textarea")).toBe(field);
      expect($(".chat .send-btn")).toBe(send);
      expect(field.value).toBe("And what about Kafka?");
    }
  });

  it("opens for the participant asked from the panel", async () => {
    await click($$(".info .ask-btn")[1] ?? $$(".report .ask-btn")[1]!);
    expect(shown()).toBe("Chat");
    expect($('.ask-pill[aria-pressed="true"]').textContent).toContain("conomist");
  });
});
