import { describe, expect, it } from "vitest";
import { researchOverview, type SessionRecord } from "../src/session/store.js";

type Ev = { type: "tool_call"; id: string; title: string; kind: string; status: string; tool?: string; parent?: string; at?: number };
const rec = (events: Ev[]) => ({ result: { turns: [{ seat: "s1", kind: "research", events }] } }) as unknown as SessionRecord;
const call = (id: string, title: string, kind: string, extra: Partial<Ev> = {}): Ev => ({ type: "tool_call", id, title, kind, status: "completed", ...extra });

describe("research overview", () => {
  it("lists helpers with their steps and time, and counts every other step by type", () => {
    const o = researchOverview(
      rec([
        call("r", "Read materials/a.md", "read", { tool: "Read" }),
        call("h1", "Codecs", "think", { tool: "Agent", status: "pending", at: 1_000 }),
        call("w", 'Search "hevc"', "fetch", { tool: "WebSearch", parent: "h1" }),
        call("f", "Fetch https://x.dev", "fetch", { tool: "WebFetch", parent: "h1" }),
        call("h1", "", "think", { tool: "Agent", at: 61_000 }),
        call("h2", "iOS (high effort)", "think", { tool: "Task", status: "failed" }),
        call("todo", "Update TODOs: a", "think", { tool: "TodoWrite" }),
      ]),
      "s1",
    );
    expect(o.helpers).toEqual([
      { title: "Codecs", steps: 2, ms: 60_000, ok: true },
      { title: "iOS", steps: 0, ok: false },
    ]);
    expect(o.counts).toEqual({ search: 1, pages: 1, files: 1, other: 1 });
    expect(o.total).toBe(6);
  });
  it("finds helpers in sessions recorded without tool names", () => {
    const o = researchOverview(rec([call("h", "Codecs", "think"), call("t", "Update TODOs: x", "think"), call("s", "Web search: q", "search")]), "s1");
    expect(o.helpers).toEqual([{ title: "Codecs", ok: true }]);
    expect(o.counts.search).toBe(1);
  });
});
