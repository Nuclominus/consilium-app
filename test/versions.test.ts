import { describe, expect, it } from "vitest";
import { compareVersions, outdated, PROVIDERS } from "../src/agents/providers.js";

describe("CLI minimum versions", () => {
  it("compares dotted versions numerically", () => {
    expect(compareVersions("2.1.352", "2.1.40")).toBe(1);
    expect(compareVersions("2.1", "2.1.0")).toBe(0);
    expect(compareVersions("1.5.9", "1.5.22")).toBe(-1);
  });

  it("flags a CLI older than the minimum, with the reason", () => {
    expect(outdated(PROVIDERS.claude, "2.1.351")).toEqual({ version: "2.1.352", why: expect.stringMatching(/headless/) });
    expect(outdated(PROVIDERS.claude, "2.1.353")).toBeNull();
    expect(outdated(PROVIDERS.gemini, "1.5.21")?.version).toBe("1.5.22");
  });

  it("does not guess from an unreadable version or a provider without a minimum", () => {
    expect(outdated(PROVIDERS.claude, "dev build")).toBeNull();
    expect(outdated(PROVIDERS.claude, undefined)).toBeNull();
    expect(outdated(PROVIDERS.gpt, "0.1.0")).toBeNull();
  });
});
