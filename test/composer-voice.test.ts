// @vitest-environment happy-dom
import type { ComponentType } from "preact";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const samples = new Float32Array(16_000);
vi.mock("../web/src/voice/recorder.ts", () => ({ SAMPLE_RATE: 16_000, record: async () => ({ finish: async () => samples, drop() {} }) }));

// The web sources are typed by web/tsconfig.json, so the tests load them by address.
const web = <T>(file: string) => import(/* @vite-ignore */ `../web/src/${file}`) as Promise<T>;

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

const $ = <T extends HTMLElement>(css: string) => document.querySelector<T>(css)!;
const rest = (ms = 30) => new Promise((r) => setTimeout(r, ms));
const click = async (el: HTMLElement) => (el.click(), await rest());
const field = () => $<HTMLTextAreaElement>(".chat textarea");
const type = async (text: string) => {
  field().value = text;
  field().dispatchEvent(new Event("input", { bubbles: true }));
  await rest();
};
/** What stands in the round place, and whether a microphone stands on the left. */
const bar = () => {
  const round = $<HTMLButtonElement>(".chat .send-btn");
  return [round.type === "submit" ? "send" : round.getAttribute("aria-label"), round.disabled ? "off" : "on", !!$(".chat .icon-btn.mic-btn")];
};
const shows = (want: unknown[]) => vi.waitFor(() => expect(bar()).toEqual(want));

const status = { terms: [], active: "parakeet", models: [], retired: null };
const voice = { status: vi.fn(), onStatus: vi.fn(), begin: vi.fn(), end: vi.fn(), transcribe: vi.fn() };
let report: (s: typeof status | null) => void;
let heard: (text: string) => void;
let asked: string[];
let unmount: () => void;
let dictation: { start(field: HTMLElement, held?: boolean): Promise<void>; stop(): Promise<void>; cancel(): void; dismiss(): void; state: { note: string | null; phase: string } };
let setVoiceKey: (key: string | null) => void;

beforeAll(async () => {
  voice.status.mockResolvedValue(status);
  voice.onStatus.mockImplementation((f: typeof report) => ((report = f), () => {}));
  vi.stubGlobal("consiliumHost", { voice });
  document.execCommand = (_: string, __?: boolean, text?: string) => {
    const el = document.activeElement as HTMLTextAreaElement;
    el.value += text;
    el.dispatchEvent(new Event("input", { bubbles: true }));
    return true;
  };
  ({ dictation } = await web<{ dictation: typeof dictation }>("voice/dictation.ts"));
  ({ setVoiceKey } = await web<{ setVoiceKey: typeof setVoiceKey }>("voice/status.ts"));
});
afterAll(() => vi.unstubAllGlobals());

beforeEach(async () => {
  asked = [];
  voice.begin.mockResolvedValue("ok");
  voice.transcribe.mockImplementation(() => new Promise((r) => (heard = r)));
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (init?.method === "POST") asked.push(String(url));
    return Response.json(String(url).startsWith(`/api/sessions/${ID}`) ? detail : { items: [] });
  });
  localStorage.setItem("consilium-lang", "en");
  document.body.innerHTML = '<div id="app"></div>';
  history.replaceState(null, "", `/s/${ID}`);
  const { h, render } = await import("preact");
  const { SessionPage } = await web<{ SessionPage: ComponentType<Record<string, unknown>> }>("views/SessionPage.tsx");
  const root = $("#app");
  render(h(SessionPage, { id: ID, tab: "stream", meta: null, spaces: [], sessions: [], decisions: [], onDecisionsChanged() {}, onChanged() {}, onSessionsChanged() {}, onFollowUp() {} }), root);
  unmount = () => render(null, root);
  await vi.waitFor(() => expect([typeof report, !!$(".composer-modes button")]).toEqual(["function", true]));
  report(status);
  setVoiceKey("AltRight");
  await type("");
  await click($(".composer-modes button:nth-of-type(2)"));
  await shows(["Dictate", "on", false]);
});
afterEach(() => {
  dictation.cancel();
  dictation.dismiss();
  unmount();
});

describe("the round button of a composer", () => {
  it("is the microphone in an empty field and the arrow once there is text", async () => {
    await shows(["Dictate", "on", false]);
    await type("  ");
    await shows(["Dictate", "on", false]);
    await type("Why?");
    await shows(["send", "on", false]);
  });

  it("stays the disabled arrow where dictation is not offered", async () => {
    report(null);
    await rest();
    await shows(["send", "off", false]);
  });

  it("listens, recognizes and gives way to the arrow, which a late second click does not press", async () => {
    await click($(".chat .send-btn"));
    await shows(["Finish dictation", "on", false]);
    await click($(".chat .send-btn"));
    await shows(["Recognizing…", "off", false]);
    heard("Why Go?");
    await rest();
    expect(field().value).toBe("Why Go?");
    await shows(["send", "on", false]);
    expect(dictation.state.note).toBe("inserted");
    await click($(".chat .send-btn"));
    expect(asked).toEqual([]);
    await rest(750);
    await click($(".chat .send-btn"));
    expect(asked).toHaveLength(1);
  });

  it("is the microphone until the end when the key is held over text, and Enter sends nothing", async () => {
    await type("Why?");
    await dictation.start(field(), true);
    await rest();
    await shows(["Finish dictation", "on", false]);
    field().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await rest();
    expect(asked).toEqual([]);
    void dictation.stop();
    await rest();
    await shows(["Recognizing…", "off", false]);
    dictation.cancel();
    await rest();
    await shows(["send", "on", false]);
  });

  it("does not send when the Enter that cancels a held dictation reaches the field", async () => {
    await type("Why?");
    await dictation.start(field(), true);
    await rest();
    dictation.cancel();
    const enter = () => field().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    enter();
    await rest();
    enter();
    await rest();
    expect(asked).toEqual([]);
  });

  it("does not record on Enter in an empty field", async () => {
    field().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await rest();
    expect(dictation.state.phase).toBe("idle");
  });

  it("leaves a microphone on the left for text when no key is set", async () => {
    setVoiceKey(null);
    await rest();
    await shows(["Dictate", "on", false]);
    await type("Why?");
    await shows(["send", "on", true]);
    await click($(".chat .icon-btn.mic-btn"));
    expect($(".chat .icon-btn.mic-btn").getAttribute("aria-label")).toBe("Finish dictation");
    await shows(["send", "off", true]);
    await click($(".chat .icon-btn.mic-btn"));
    heard("And Rust?");
    await rest();
    await shows(["send", "on", true]);
  });

  it("ends the dictation when the page goes away", async () => {
    await click($(".chat .send-btn"));
    unmount();
    await rest();
    expect(dictation.state.phase).toBe("idle");
  });
});
