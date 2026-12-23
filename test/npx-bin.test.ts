import { access, chmod, constants, mkdir, mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { npxBin } from "../src/agents/npx-bin.js";
import type { RunOptions, RunResult } from "../src/process/runner.js";

const result = (r: Partial<RunResult>): RunResult => ({ ok: true, exitCode: 0, stdout: "", stderr: "", timedOut: false, notFound: false, durationMs: 1, ...r });

async function fakeCache(mode: number) {
  const root = await mkdtemp(path.join(os.tmpdir(), "consilium-npx-test-"));
  const dir = path.join(root, "_npx", "1", "node_modules", ".bin");
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, "adapter");
  await writeFile(file, "#!/bin/sh\n");
  await chmod(file, mode);
  return { file, PATH: ["/nonexistent", dir].join(path.delimiter) };
}

describe("npxBin", () => {
  it("runs one install for concurrent callers", async () => {
    const { file, PATH } = await fakeCache(0o755);
    let runs = 0;
    const run = async () => {
      runs++;
      await new Promise((r) => setTimeout(r, 20));
      return result({ stdout: PATH });
    };
    expect(await Promise.all([npxBin("pkg", "adapter", {}, run), npxBin("pkg", "adapter", {}, run)])).toEqual([file, file]);
    expect(runs).toBe(1);
  });

  it("installs from a private folder with the given environment, and ignores commands outside the npx cache", async () => {
    const outside = await mkdtemp(path.join(os.tmpdir(), "consilium-outside-"));
    await writeFile(path.join(outside, "adapter"), "", { mode: 0o755 });
    const { file, PATH } = await fakeCache(0o755);
    const env = { HOME: "/home/x" };
    let seen: RunOptions = {};
    const run = async (_cmd: string, _args: string[], opts: RunOptions = {}) => {
      seen = opts;
      return result({ stdout: `${outside}${path.delimiter}${PATH}` });
    };
    expect(await npxBin("pkg", "adapter", env, run)).toBe(file);
    expect(seen.env).toEqual(env);
    expect(seen.cwd).not.toBe(os.tmpdir());
    await expect(access(seen.cwd!)).rejects.toThrow();
  });

  it("restores a lost execute bit", async () => {
    const { file, PATH } = await fakeCache(0o644);
    await npxBin("pkg", "adapter", {}, async () => result({ stdout: PATH }));
    await expect(access(file, constants.X_OK)).resolves.toBeUndefined();
  });

  it("retries once, then reports what npm said", async () => {
    const { file, PATH } = await fakeCache(0o755);
    const failed = result({ ok: false, exitCode: 190, stderr: "npm error ENOTEMPTY" });
    const answers = [failed, result({ stdout: PATH })];
    expect(await npxBin("pkg", "adapter", {}, async () => answers.shift()!)).toBe(file);
    await expect(npxBin("pkg", "adapter", {}, async () => failed)).rejects.toThrow("could not install pkg: npm error ENOTEMPTY");
  });
});
