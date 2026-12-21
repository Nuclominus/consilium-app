import { describe, expect, it } from "vitest";
import { limitsSpent } from "../src/server/usage.js";

const start = "2026-12-20T10:00:00Z";
const end = "2026-12-20T10:40:00Z";

describe("limitsSpent", () => {
  it("counts the points each participating provider used between start and end", () => {
    const before = [
      { provider: "claude", at: start, fiveHour: { percent: 20, resetsAt: "2026-12-20T13:00:00Z" }, sevenDay: { percent: 40 } },
      { provider: "gemini", at: start, fiveHour: { percent: 5 } },
      { provider: "gpt", at: start, fiveHour: { percent: 1 } },
    ];
    const after = [
      { provider: "claude", at: end, fiveHour: { percent: 34, resetsAt: "2026-12-20T13:00:00Z" }, sevenDay: { percent: 42 } },
      { provider: "gemini", at: end, fiveHour: { percent: 4 } },
      { provider: "gpt", at: end, fiveHour: { percent: 9 } },
    ];
    expect(limitsSpent(before, after, ["claude", "gemini", "claude"], start)).toEqual([
      { provider: "claude", fiveHour: { points: 14 }, sevenDay: { points: 2 } },
      { provider: "gemini", fiveHour: { points: 0 } },
    ]);
  });

  it("counts from the reset when a window resets during the session", () => {
    const before = [{ provider: "claude", at: start, fiveHour: { percent: 90, resetsAt: "2026-12-20T10:20:00Z" } }];
    const after = [{ provider: "claude", at: end, fiveHour: { percent: 6, resetsAt: "2026-12-20T15:20:00Z" } }];
    expect(limitsSpent(before, after, ["claude"], start)).toEqual([{ provider: "claude", fiveHour: { points: 6, reset: true } }]);
  });

  it("ignores an end reading taken before the session started", () => {
    const before = [{ provider: "claude", at: start, fiveHour: { percent: 74 }, sevenDay: { percent: 13 } }];
    const after = [{ provider: "claude", at: "2026-12-16T20:49:40Z", fiveHour: { percent: 19 }, sevenDay: { percent: 24 } }];
    expect(limitsSpent(before, after, ["claude"], start)).toEqual([]);
  });

  it("leaves out providers without a reading at both ends", () => {
    const after = [{ provider: "claude", at: end, fiveHour: { percent: 6 } }];
    expect(limitsSpent([], after, ["claude"], start)).toEqual([]);
  });
});

describe("SessionManager limits", () => {
  it("saves what a finished consilium used and returns it with the session", async () => {
    const { mkdtemp } = await import("node:fs/promises");
    const os = await import("node:os");
    const path = await import("node:path");
    const { SessionManager } = await import("../src/server/sessions.js");
    const { BUILTIN_DIR } = await import("../src/config/load.js");
    const { fakeFactory } = await import("./fakes/fake-agent.js");
    const root = await mkdtemp(path.join(os.tmpdir(), "consilium-limits-"));
    let reads = 0;
    const limits = async () => {
      const percent = reads++ === 0 ? 10 : 25;
      return [
        { provider: "gemini", at: new Date().toISOString(), fiveHour: { percent } },
        { provider: "gpt", at: new Date().toISOString(), fiveHour: { percent: 50 } },
      ];
    };
    const sessions = new SessionManager({ sessionsDir: path.join(root, "s"), createAgent: fakeFactory().factory, ledger: null, configDirs: { builtin: BUILTIN_DIR, user: path.join(root, "u") }, limits });
    const id = await sessions.start({ question: "q?", panel: "smoke" });
    let detail = await sessions.get(id);
    for (let i = 0; i < 200 && detail?.status !== "done"; i++) {
      await new Promise((r) => setTimeout(r, 25));
      detail = await sessions.get(id);
    }
    expect(detail?.status).toBe("done");
    expect(detail?.limitsSpent).toEqual([{ provider: "gemini", fiveHour: { points: 15 } }]);
  });
});
