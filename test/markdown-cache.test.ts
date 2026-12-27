import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TextCache } from "../web/src/textCache.js";

const sanitize = vi.hoisted(() => vi.fn((html: string) => html));
vi.mock("dompurify", () => ({ default: { addHook: () => {}, sanitize } }));

describe("TextCache", () => {
  it("makes a value once and drops the least recently used one", () => {
    const cache = new TextCache(2, 1000);
    const make = vi.fn(() => "v");
    cache.get("a", make);
    cache.get("b", make);
    cache.get("a", make);
    cache.get("c", make);
    expect(make).toHaveBeenCalledTimes(3);
    cache.get("a", make);
    expect(make).toHaveBeenCalledTimes(3);
    cache.get("b", make);
    expect(make).toHaveBeenCalledTimes(4);
  });

  it("stays within its size in characters and still returns a value too big to keep", () => {
    const cache = new TextCache(100, 10);
    cache.get("a", () => "1234");
    cache.get("b", () => "1234");
    cache.get("c", () => "1234");
    expect(cache.size).toBe(2);
    expect(cache.get("big", () => "x".repeat(50))).toHaveLength(50);
    expect(cache.size).toBe(0);
    const make = vi.fn(() => "1");
    cache.get("d", make);
    cache.get("d", make);
    expect(make).toHaveBeenCalledTimes(1);
  });
});

// @ts-expect-error -- the page's own imports have no file extensions, which this TypeScript project requires
const markdown = () => import("../web/src/markdown");
// @ts-expect-error -- the same
const i18n = () => import("../web/src/i18n");

describe("renderMarkdown", () => {
  const CHART = '```chart\n{"type":"bar","title":"T","x":["a","b"],"series":[{"name":"Analyst","data":[1.5,2]}]}\n```';
  beforeEach(() => {
    vi.resetModules();
    sanitize.mockClear();
  });
  afterEach(() => vi.unstubAllGlobals());

  it("parses the same text once", async () => {
    const { renderMarkdown } = await markdown();
    const first = renderMarkdown("**one**");
    expect(renderMarkdown("**one**")).toBe(first);
    expect(sanitize).toHaveBeenCalledTimes(1);
    expect(renderMarkdown("**two**")).toContain("two");
    expect(sanitize).toHaveBeenCalledTimes(2);
  });

  it("keeps apart the seat colours and the languages of one text", async () => {
    vi.stubGlobal("window", Object.assign(new EventTarget(), {}));
    vi.stubGlobal("document", { documentElement: {} });
    const { renderMarkdown } = await markdown();
    const { setLang } = await i18n();
    const uk = renderMarkdown(CHART);
    expect(renderMarkdown(CHART, { seats: [{ title: "Skeptic", color: 0 }, { title: "Analyst", color: 1 }] })).not.toBe(uk);
    setLang("en");
    const en = renderMarkdown(CHART);
    expect(uk).toContain("1,5");
    expect(en).toContain("1.5");
    expect(en).toContain("Data as a table");
  });
});
