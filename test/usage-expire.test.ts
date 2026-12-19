import { describe, expect, it } from "vitest";
import { expireWindows } from "../src/server/usage.js";

describe("expireWindows", () => {
  const now = new Date("2026-12-16T18:00:00Z");

  it("shows a window whose reset time has passed as unused", () => {
    const l = { provider: "claude", at: "2026-12-16T10:00:00Z", fiveHour: { percent: 78, resetsAt: "2026-12-16T13:00:00Z" }, sevenDay: { percent: 40, resetsAt: "2026-12-20T00:00:00Z" } };
    expect(expireWindows(l, now)).toEqual({ ...l, fiveHour: { percent: 0 }, sevenDay: l.sevenDay });
  });

  it("keeps windows without a reset time or not reset yet", () => {
    const l = { provider: "gpt", at: "2026-12-16T17:59:00Z", fiveHour: { percent: 20 }, sevenDay: { percent: 5, resetsAt: "2026-12-17T00:00:00Z" } };
    expect(expireWindows(l, now)).toEqual(l);
  });
});
