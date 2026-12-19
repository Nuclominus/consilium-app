import { describe, expect, it } from "vitest";
import { codexLimitsFrom } from "../src/usage/codexLimits.js";

describe("codexLimitsFrom", () => {
  const now = new Date("2026-12-07T12:00:00Z");

  it("maps the primary and weekly windows", () => {
    const r = codexLimitsFrom(
      {
        rateLimits: {
          primary: { usedPercent: 37.4, windowDurationMins: 300, resetsAt: 1_796_000_000 },
          secondary: { usedPercent: 12, windowDurationMins: 10080, resetsAt: null },
        },
      },
      now,
    );
    expect(r).toEqual({
      provider: "gpt",
      at: now.toISOString(),
      fiveHour: { percent: 37, resetsAt: new Date(1_796_000_000_000).toISOString() },
      sevenDay: { percent: 12 },
    });
  });

  it("prefers the codex bucket and ignores empty answers", () => {
    expect(codexLimitsFrom({ rateLimitsByLimitId: { codex: { primary: { usedPercent: 5, windowDurationMins: 300 } } } }, now)?.fiveHour).toEqual({ percent: 5 });
    expect(codexLimitsFrom({ rateLimits: { primary: null, secondary: null } }, now)).toBeNull();
    expect(codexLimitsFrom(undefined, now)).toBeNull();
  });
});
