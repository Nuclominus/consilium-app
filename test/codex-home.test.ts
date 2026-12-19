import { lstat, mkdir, mkdtemp, readFile, readlink, rm, utimes, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { prepareCodexHome } from "../src/agents/codex-home.js";
import { globalInstructionFiles } from "../src/agents/isolation.js";

let root: string;
let env: NodeJS.ProcessEnv;
beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "consilium-codex-home-"));
  env = { CONSILIUM_CONFIG_DIR: path.join(root, "config") };
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("prepareCodexHome", () => {
  it("links the user's auth.json into Consilium's own home, without AGENTS.md or config.toml", async () => {
    const user = path.join(root, ".codex");
    await mkdir(user, { recursive: true });
    await writeFile(path.join(user, "auth.json"), '{"tokens":1}');
    await writeFile(path.join(user, "AGENTS.md"), "personal rules\n");
    await writeFile(path.join(user, "config.toml"), 'model = "x"\n');

    const h = await prepareCodexHome(env, root);
    expect(h).toEqual({ dir: path.join(root, "config", "codex-home"), isolated: true });
    expect(await readlink(path.join(h.dir, "auth.json"))).toBe(path.join(user, "auth.json"));
    await expect(lstat(path.join(h.dir, "AGENTS.md"))).rejects.toThrow();
    await expect(lstat(path.join(h.dir, "config.toml"))).rejects.toThrow();
    // Idempotent.
    expect(await prepareCodexHome(env, root)).toEqual(h);
    // The GPT seat no longer gets the personal AGENTS.md.
    expect(await globalInstructionFiles("gpt", env, root)).toEqual([]);
  });

  it("gives newer tokens from a plain file back to the user's login before relinking", async () => {
    const user = path.join(root, ".codex");
    await mkdir(user, { recursive: true });
    await writeFile(path.join(user, "auth.json"), '{"tokens":"old"}');
    await utimes(path.join(user, "auth.json"), new Date(1000), new Date(1000));
    const dir = path.join(root, "config", "codex-home");
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, "auth.json"), '{"tokens":"new"}');

    await prepareCodexHome(env, root);
    expect(await readFile(path.join(user, "auth.json"), "utf8")).toBe('{"tokens":"new"}');
    expect((await lstat(path.join(dir, "auth.json"))).isSymbolicLink()).toBe(true);
  });

  it("keeps the user's CODEX_HOME when the login is not in auth.json", async () => {
    const user = path.join(root, "custom-codex");
    await mkdir(user, { recursive: true });
    const h = await prepareCodexHome({ ...env, CODEX_HOME: user }, root);
    expect(h.isolated).toBe(false);
    expect(h.dir).toBe(user);
    expect(h.reason).toMatch(/keyring/);
  });
});
