import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { globalInstructionFiles, inheritedContext, sessionsFolderWarning } from "../src/agents/isolation.js";

let root: string;
beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "consilium-isolation-"));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("inheritedContext", () => {
  it("finds agy project instructions from the folder up to the git root", async () => {
    const repo = path.join(root, "repo");
    const sessions = path.join(repo, "work", "sessions");
    await mkdir(path.join(repo, ".git"), { recursive: true });
    await mkdir(path.join(repo, ".agents", "rules"), { recursive: true });
    await mkdir(sessions, { recursive: true });
    await writeFile(path.join(repo, "AGENTS.md"), "# project rules\n");
    await writeFile(path.join(repo, ".agents", "rules", "style.md"), "use tabs\n");
    await writeFile(path.join(repo, "work", "GEMINI.md"), "");

    const ctx = await inheritedContext(sessions);
    expect(ctx.gitRoot).toBe(repo);
    // The empty GEMINI.md loads nothing, so it is not reported.
    expect(ctx.files.sort()).toEqual([path.join(repo, ".agents", "rules"), path.join(repo, "AGENTS.md")].sort());
    expect(await sessionsFolderWarning(sessions)).toMatch(/AGENTS\.md/);
  });

  it("checks only the folder itself outside a repository", async () => {
    const sessions = path.join(root, "plain", "sessions");
    await mkdir(sessions, { recursive: true });
    await writeFile(path.join(root, "plain", "AGENTS.md"), "parent, not loaded without a repo\n");
    const ctx = await inheritedContext(sessions);
    expect(ctx.files).toEqual([]);
    expect(await sessionsFolderWarning(sessions)).toBeNull();
  });
});

describe("globalInstructionFiles", () => {
  it("lists agy global rules and skills that have content", async () => {
    await mkdir(path.join(root, ".gemini", "config", "skills", "deploy"), { recursive: true });
    await mkdir(path.join(root, ".gemini", "config", "rules"), { recursive: true });
    await writeFile(path.join(root, ".gemini", "GEMINI.md"), "old gemini cli memories\n");
    const found = await globalInstructionFiles("gemini", {}, root);
    expect(found).toEqual([path.join(root, ".gemini", "GEMINI.md"), path.join(root, ".gemini", "config", "skills")]);
  });

  it("lists the global Codex AGENTS.md when the login cannot be shared (no auth.json)", async () => {
    const codexHome = path.join(root, "codex-home");
    await mkdir(codexHome, { recursive: true });
    await writeFile(path.join(codexHome, "AGENTS.md"), "global\n");
    expect(await globalInstructionFiles("gpt", { CODEX_HOME: codexHome, CONSILIUM_CONFIG_DIR: path.join(root, "cfg") }, root)).toEqual([path.join(codexHome, "AGENTS.md")]);
    expect(await globalInstructionFiles("gpt", { CONSILIUM_CONFIG_DIR: path.join(root, "cfg") }, root)).toEqual([]);
  });

  it("reports nothing for Claude, whose files settingSources: [] already skips", async () => {
    await mkdir(path.join(root, ".claude"), { recursive: true });
    await writeFile(path.join(root, ".claude", "CLAUDE.md"), "x\n");
    expect(await globalInstructionFiles("claude", {}, root)).toEqual([]);
  });
});
