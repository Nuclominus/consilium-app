import { describe, expect, it } from "vitest";
import { hotLimits } from "../web/src/limits.js";
import type { Usage } from "../web/src/types.js";

const usage = (rows: Usage["rateLimits"]): Usage => ({ month: "2026-12", providers: [], rateLimits: rows });
const at = "2026-12-16T16:00:00Z";

describe("hotLimits", () => {
  it("flags only researching providers whose 5-hour limit is past half", () => {
    const u = usage([
      { provider: "claude", at, fiveHour: { percent: 62, resetsAt: "2026-12-16T18:00:00Z" }, sevenDay: { percent: 10 } },
      { provider: "gemini", at, fiveHour: { percent: 50 } },
      { provider: "gpt", at, fiveHour: { percent: 90 } },
    ]);
    expect(hotLimits(u, ["claude", "gemini", "claude"])).toEqual([{ provider: "claude", percent: 62, resetsAt: "2026-12-16T18:00:00Z" }]);
  });

  it("ignores the weekly limit and unknown limits", () => {
    const u = usage([{ provider: "claude", at, sevenDay: { percent: 95 } }]);
    expect(hotLimits(u, ["claude", "gemini"])).toEqual([]);
    expect(hotLimits(null, ["claude"])).toEqual([]);
  });
});
