import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConnectionStore } from "../src/agents/connections.js";
import { createAgent } from "../src/agents/factory.js";
import { PROVIDERS } from "../src/agents/providers.js";
import { environmentReady, holdUntilLoaded } from "../src/process/environment.js";
import { runProcess } from "../src/process/runner.js";
import { readAgyLimits } from "../src/usage/agyLimits.js";
import { readCodexLimits } from "../src/usage/codexLimits.js";
// @ts-expect-error -- a plain script without types
import { loginShellEnv } from "../desktop/login-shell.mjs";

let dir: string;
const PATH = process.env.PATH;
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), "consilium-env-"));
});
afterEach(() => {
  process.env.PATH = PATH;
  holdUntilLoaded(Promise.resolve());
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

function script(name: string, body: string): string {
  const file = path.join(dir, name);
  writeFileSync(file, `#!/bin/sh\n${body}\n`);
  chmodSync(file, 0o755);
  return file;
}

/** The PATH arrives later, as from a slow login shell; `state` tells whether the work under test got ahead of it. */
function slowPath() {
  const state = { loaded: false };
  let load!: () => void;
  holdUntilLoaded(
    new Promise<void>((r) => (load = r)).then(() => {
      process.env.PATH = `${dir}${path.delimiter}${PATH}`;
      state.loaded = true;
    }),
  );
  return { state, load };
}

const pause = () => new Promise((r) => setTimeout(r, 60));

describe("what starts before the login shell has answered", () => {
  it("runs a CLI only once PATH is there, and finds it", async () => {
    script("late-cli", "echo hello");
    const { state, load } = slowPath();
    let done = false;
    const run = runProcess("late-cli", []).then((r) => ((done = true), r));
    await pause();
    expect(done).toBe(false);
    load();
    expect((await run).stdout).toBe("hello\n");
    expect(state.loaded).toBe(true);
  });

  it("resolves an agent's launch only then", async () => {
    const { state, load } = slowPath();
    const seen: boolean[] = [];
    vi.spyOn(PROVIDERS.gemini, "resolveAcp").mockImplementation(async () => (seen.push(state.loaded), { command: "agy", args: ["acp"] }));
    const agent = createAgent({ name: "a", provider: "gemini", transport: "acp", workdir: dir });
    await pause();
    expect(seen).toEqual([]);
    load();
    await agent;
    expect(seen).toEqual([true]);
  });

  it("reads the plan limits with the loaded PATH", async () => {
    script("agy", `echo '{"command":{"data":{"groups":[{"buckets":[{"id":"gemini-5h","window":"5h","remaining_fraction":0.25}]}]}}}'`);
    script("codex", `read a; echo x > "${dir}/codex-ran"`);
    const { load } = slowPath();
    const agy = readAgyLimits();
    const codex = readCodexLimits(2000);
    await pause();
    load();
    expect((await agy)?.fiveHour?.percent).toBe(75);
    await codex;
    expect((await runProcess("cat", [path.join(dir, "codex-ran")])).stdout).toBe("x\n");
  });

  it("does not report a missing API key before the shell's variables are there", async () => {
    const store = new ConnectionStore(path.join(dir, "connections.json"), {}, () => Promise.resolve(null));
    let load!: () => void;
    holdUntilLoaded(new Promise<void>((r) => (load = r)).then(() => store.setEnv({ OPENAI_API_KEY: "sk-from-shell" })));
    const status = store.status("gpt");
    await pause();
    load();
    expect(await status).toMatchObject({ keySource: "env", keyTail: "hell" });
  });

  it("goes on when loading fails", async () => {
    holdUntilLoaded(Promise.reject(new Error("no shell")));
    await expect(environmentReady()).resolves.toBeUndefined();
  });
});

describe("the login shell's environment", () => {
  it("takes PATH and the keys, past anything the profile prints", async () => {
    const shell = script("shell", `echo welcome; PATH="/from/profile:$PATH"; TEST_SHELL_KEY=abc; eval "$2"; echo bye`);
    const env = await loginShellEnv(["TEST_SHELL_KEY"], { shell });
    expect(env.PATH.split(":")[0]).toBe("/from/profile");
    expect(env.keys).toEqual({ TEST_SHELL_KEY: "abc" });
  });

  it("falls back to the usual folders when the shell fails or is missing", async () => {
    for (const shell of [script("broken", "exit 3"), path.join(dir, "missing")]) {
      const env = await loginShellEnv(["TEST_SHELL_KEY"], { shell });
      expect(env.PATH.split(":")).toEqual(expect.arrayContaining(["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin"]));
      expect(env.keys).toEqual({});
    }
  });

  it("stops waiting for a shell that hangs, even one that left a program behind", async () => {
    const shell = script("hangs", "trap '' TERM; sleep 3 & wait; sleep 3");
    const started = Date.now();
    const env = await loginShellEnv([], { shell, timeoutMs: 200 });
    expect(Date.now() - started).toBeLessThan(1500);
    expect(env.PATH).toContain("/usr/bin");
  });
});
