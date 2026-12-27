import { describe, expect, it } from "vitest";
import { entryOf, firstEntry, Kept, nextEntry } from "../web/src/trail.js";

describe("the way back", () => {
  it("starts with nowhere to go, and each page knows the one before it", () => {
    const first = firstEntry();
    expect(first.depth).toBe(0);
    const second = nextEntry(first, "/eval");
    const third = nextEntry(second, "/eval/run-1");
    expect([second.depth, second.from, third.depth, third.from]).toEqual([1, "/eval", 2, "/eval/run-1"]);
    expect(new Set([first.key, second.key, third.key]).size).toBe(3);
  });

  it("does not take a foreign history state for its own", () => {
    for (const x of [null, undefined, 3, {}, { key: "a" }, { depth: 1 }]) expect(entryOf(x)).toBeNull();
    expect(entryOf({ key: "a", depth: 1 })).toEqual({ key: "a", depth: 1 });
  });

  it("keeps what each page left, and forgets the oldest pages", () => {
    const kept = new Kept();
    kept.set("a", "question", null);
    expect([kept.has("a", "question"), kept.get("a", "question"), kept.has("b", "question")]).toEqual([true, null, false]);
    for (let i = 0; i < 60; i++) kept.set(`p${i}`, "scroll", i);
    expect(kept.has("a", "question")).toBe(false);
    expect(kept.get("p59", "scroll")).toBe(59);
  });
});
