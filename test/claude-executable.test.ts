import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { claude } from "../src/agents/providers.js";

describe("Claude Code used by the ACP adapter", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), "consilium-claude-bin-"));
    vi.stubEnv("PATH", `${dir}:/usr/bin:/bin`);
    vi.stubEnv("CLAUDE_CODE_EXECUTABLE", undefined);
    // On PATH, so that resolveAcp does not install the adapter through npx.
    await writeFile(path.join(dir, "claude-agent-acp"), "#!/bin/sh\n", { mode: 0o755 });
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await rm(dir, { recursive: true, force: true });
  });

  const install = async (script: string) => {
    const bin = path.join(dir, "claude");
    await writeFile(bin, `#!/bin/sh\n${script}\n`);
    await chmod(bin, 0o755);
    return bin;
  };
  const executable = async () => (await claude.resolveAcp()).env?.CLAUDE_CODE_EXECUTABLE;

  it("is the installed CLI, so its models are offered", async () => {
    const bin = await install('echo "2.1.354 (Claude Code)"');
    expect(await executable()).toBe(bin);
  });

  it("is the adapter's own copy when the installed CLI is older than the minimum", async () => {
    await install('echo "2.1.351 (Claude Code)"');
    expect(await executable()).toBeUndefined();
  });

  it("is the adapter's own copy when the installed CLI is missing or does not tell its version", async () => {
    expect(await executable()).toBeUndefined();
    await install("exit 1");
    expect(await executable()).toBeUndefined();
    await install("echo unknown");
    expect(await executable()).toBeUndefined();
  });

  it("stays the one the user named in the environment", async () => {
    await install('echo "2.1.354 (Claude Code)"');
    vi.stubEnv("CLAUDE_CODE_EXECUTABLE", "/opt/claude");
    expect(await executable()).toBe("/opt/claude");
  });
});
