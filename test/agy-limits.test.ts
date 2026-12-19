import { describe, expect, it } from "vitest";
import { agyLimitsFrom } from "../src/usage/agyLimits.js";

// Shape of `agy usage --json` from agy 1.5.26 (2026-12-14).
const answer = (gemini: object[], thirdParty: object[] = []) => ({
  status: "SUCCESS",
  num_turns: 0,
  command: {
    data: {
      description: "Model quotas",
      groups: [
        { name: "Gemini Models", buckets: gemini },
        { name: "Claude and GPT models", buckets: thirdParty },
      ],
    },
  },
});

describe("agyLimitsFrom", () => {
  const now = new Date("2026-12-14T20:00:00Z");

  it("maps the Gemini five-hour and weekly buckets, used = 1 - remaining", () => {
    const r = agyLimitsFrom(
      answer(
        [
          { id: "gemini-weekly", name: "Weekly", window: "weekly", remaining_fraction: 0.875, reset_time: "2026-12-21T10:23:53Z" },
          { id: "gemini-5h", name: "5 hours", window: "5h", remaining_fraction: 0.4, reset_time: "2026-12-15T00:58:22Z" },
        ],
        [{ id: "3p-5h", window: "5h", remaining_fraction: 0.1, reset_time: "1970-01-01T00:00:00Z" }],
      ),
      now,
    );
    expect(r).toEqual({
      provider: "gemini",
      at: now.toISOString(),
      fiveHour: { percent: 60, resetsAt: "2026-12-15T00:58:22.000Z" },
      sevenDay: { percent: 13, resetsAt: "2026-12-21T10:23:53.000Z" },
    });
  });

  it("drops epoch or missing reset times and ignores third-party buckets", () => {
    const r = agyLimitsFrom(answer([{ id: "gemini-5h", window: "5h", remaining_fraction: 1, reset_time: "1970-01-01T00:00:00Z" }]), now);
    expect(r?.fiveHour).toEqual({ percent: 0 });
    expect(r?.sevenDay).toBeUndefined();
    expect(agyLimitsFrom(answer([], [{ id: "3p-weekly", window: "weekly", remaining_fraction: 0.5 }]), now)).toBeNull();
  });

  it("returns null for answers without quota groups", () => {
    expect(agyLimitsFrom(undefined, now)).toBeNull();
    expect(agyLimitsFrom({ status: "ERROR", error: "not signed in" }, now)).toBeNull();
  });
});
