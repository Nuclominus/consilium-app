import { mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { AcpAgent, classifyError } from "../src/agents/acp-agent.js";

const kind = (message: string, stderr = "") => classifyError(new Error(message), stderr).kind;

describe("the kind of an agent's error", () => {
  it.each([
    "Authentication required",
    "auth_required",
    "AuthRequiredError: no session",
    "OAuth token has expired",
    "Please run /login",
    "Not logged in",
    "You are not signed in",
    "HTTP/1.1 401 Unauthorized",
    '{"error":{"code":403,"status":"PERMISSION_DENIED"}}',
    "Request failed with status code 401.",
    "No license for this account",
  ])("is a sign-in problem: %s", (message) => {
    expect(kind(message)).toBe("auth");
    expect(kind("Internal error", message)).toBe("auth");
  });

  it.each([
    "fetch failed: ECONNRESET",
    "503 Service Unavailable",
    "The author of the page did not answer",
    "at run (/app/agent.js:401:13)",
    "no answer after 401 ms",
    "read 1403 bytes",
  ])("is not a sign-in problem: %s", (message) => {
    expect(kind(message)).toBe("unknown");
  });

  it("follows the error itself, not what else the agent has logged", () => {
    expect(kind("fetch failed: ECONNRESET", "loaded auth from ~/.agent, login ok")).toBe("unknown");
    expect(kind("429 Too Many Requests", "401 Unauthorized")).toBe("rate_limit");
    expect(kind("401 Unauthorized", "quota left: 90%")).toBe("auth");
    expect(kind("Internal error", "RateLimitError: usageLimit reached")).toBe("rate_limit");
  });

  it("does not take a sign-in message of an earlier turn for the reason", async () => {
    const workdir = await mkdtemp(path.join(os.tmpdir(), "consilium-test-"));
    const script = path.join(import.meta.dirname, "fakes", "noisy-agent-process.ts");
    const agent = new AcpAgent({ name: "noisy", workdir, launch: { command: process.execPath, args: ["--import", import.meta.resolve("tsx"), script] } });
    await agent.start(20_000);
    const kinds = [];
    for (let i = 0; i < 2; i++) kinds.push((await agent.send("hi", { timeoutMs: 10_000 })).error?.kind);
    expect(kinds).toEqual(["auth", "protocol"]);
    await agent.close();
  });
});
