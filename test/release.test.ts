import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
// @ts-expect-error -- a plain script without types
import { ciState, nextVersion } from "../scripts/release.mjs";

describe("release version", () => {
  it("raises the requested part or takes an exact newer version", () => {
    expect(nextVersion("0.6.3", "patch")).toBe("0.6.4");
    expect(nextVersion("0.6.3", "minor")).toBe("0.7.0");
    expect(nextVersion("0.6.3", "major")).toBe("1.0.0");
    expect(nextVersion("0.9.0", "v0.10.0")).toBe("0.10.0");
  });

  it("rejects an older, equal or malformed version", () => {
    for (const bad of ["0.6.3", "0.5.9", "0.7", "next"]) expect(() => nextVersion("0.6.3", bad)).toThrow();
  });
});

describe("CI state", () => {
  const check = { name: "check", status: "COMPLETED", conclusion: "SUCCESS" };
  it("passes only when the CI check is green and nothing is running or failed", () => {
    expect(ciState([])).toBe("pending");
    expect(ciState([{ ...check, name: "other" }])).toBe("pending");
    expect(ciState([check, { name: "other", status: "IN_PROGRESS", conclusion: "" }])).toBe("pending");
    expect(ciState([check])).toBe("passed");
    expect(ciState([check, { ...check, name: "other", conclusion: "FAILURE" }])).toBe("failed");
  });
});

describe("npm run release", { timeout: 60_000 }, () => {
  let dir: string;
  let repo: string;
  let origin: string;

  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, encoding: "utf8", stdio: "pipe" }).trim();
  const onOrigin = (...args: string[]) => execFileSync("git", ["-C", origin, ...args], { encoding: "utf8", stdio: "pipe" }).trim();
  const release = (request: string[], input: string, env = {}) => {
    const r = spawnSync(process.execPath, ["scripts/release.mjs", ...request], {
      cwd: repo,
      input,
      encoding: "utf8",
      env: { ...process.env, PATH: `${dir}/bin:${process.env.PATH}`, GH_STATE: `${dir}/pr.json`, GH_ORIGIN: origin, VISUAL: `${dir}/bin/edit`, ...env },
    });
    return { status: r.status, output: r.stdout + r.stderr };
  };
  const executable = (name: string, text: string) => {
    writeFileSync(`${dir}/bin/${name}`, text);
    chmodSync(`${dir}/bin/${name}`, 0o755);
  };

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), "release-test-"));
    repo = `${dir}/repo`;
    origin = `${dir}/origin.git`;
    mkdirSync(`${dir}/bin`);
    mkdirSync(`${repo}/src/mcp`, { recursive: true });
    copyFileSync("test/fakes/gh-release.mjs", `${dir}/bin/gh`);
    chmodSync(`${dir}/bin/gh`, 0o755);
    const answer = { structured_output: { added: [{ uk: "Нова кнопка.", en: "A new button." }], improved: [], fixed: [] } };
    executable("claude", `#!/bin/sh\ncat >/dev/null\necho '${JSON.stringify(answer)}'\n`);
    executable("edit", `#!/bin/sh\necho "Edited by hand." >> "$1"\n`);

    cpSync("scripts", `${repo}/scripts`, { recursive: true });
    writeFileSync(`${repo}/package.json`, `${JSON.stringify({ name: "x", version: "0.6.3", type: "module" }, null, 2)}\n`);
    writeFileSync(`${repo}/package-lock.json`, `${JSON.stringify({ version: "0.6.3", packages: { "": { version: "0.6.3" } } }, null, 2)}\n`);
    writeFileSync(`${repo}/src/mcp/bridge.ts`, `const INFO = { version: "0.6.3" };\n`);
    execFileSync("git", ["init", "-q", "--bare", "-b", "develop", origin]);
    git("init", "-q", "-b", "develop");
    for (const at of [repo, origin]) {
      execFileSync("git", ["-C", at, "config", "user.name", "Test"]);
      execFileSync("git", ["-C", at, "config", "user.email", "test@example.test"]);
    }
    git("config", "commit.gpgsign", "false");
    git("config", "tag.gpgsign", "false");
    git("remote", "add", "origin", origin);
    git("add", "-A");
    git("commit", "-q", "-m", "Release 0.6.3");
    git("tag", "-a", "v0.6.3", "-m", "0.6.3");
    git("commit", "-q", "--allow-empty", "-m", "Add a button");
    git("push", "-q", "origin", "develop", "v0.6.3");
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("merges and tags the reviewed commit, and leaves the checkout alone", () => {
    git("switch", "-q", "-c", "other-work");
    writeFileSync(`${repo}/unsaved.txt`, "mine");
    const before = git("rev-parse", "HEAD");
    const r = release(["minor"], "e\ny\n");
    expect(r.output).toContain("Pushed v0.7.0");
    expect(r.status).toBe(0);
    expect(onOrigin("rev-parse", "v0.7.0^{commit}")).toBe(onOrigin("rev-parse", "develop"));
    expect(JSON.parse(onOrigin("show", "v0.7.0:package.json")).version).toBe("0.7.0");
    expect(JSON.parse(onOrigin("show", "v0.7.0:package-lock.json")).packages[""].version).toBe("0.7.0");
    expect(onOrigin("show", "v0.7.0:src/mcp/bridge.ts")).toContain('"0.7.0"');
    expect(onOrigin("show", "v0.7.0:changelog/0.7.0.md")).toMatch(/A new button\.[^]*Edited by hand\./);
    expect(onOrigin("branch", "--list", "release/*")).toBe("");
    expect(git("rev-parse", "HEAD")).toBe(before);
    expect(git("branch", "--show-current")).toBe("other-work");
    expect(existsSync(`${repo}/unsaved.txt`)).toBe(true);
    expect(git("worktree", "list").split("\n")).toHaveLength(1);
  });

  it("stops without a yes, then continues with the same notes and the new commits of develop", () => {
    const develop = onOrigin("rev-parse", "develop");
    for (const input of ["\n", ""]) {
      const stopped = release(["minor"], input);
      expect(stopped.status).toBe(1);
      expect(stopped.output).toContain("nothing was merged or published");
    }
    expect(onOrigin("rev-parse", "develop")).toBe(develop);
    expect(onOrigin("tag", "--list", "v0.7.0")).toBe("");

    git("commit", "-q", "--allow-empty", "-m", "Late change");
    git("push", "-q", "origin", "develop");
    executable("claude", "#!/bin/sh\nexit 1\n");
    const r = release(["minor"], "y\n");
    expect(r.output).toMatch(/after the notes were last changed:\n.*Late change/);
    expect(r.output).toContain("Pushed v0.7.0");
  });

  it("does not merge when CI fails", () => {
    const develop = onOrigin("rev-parse", "develop");
    const r = release(["patch"], "y\n", { GH_CI: "FAILURE" });
    expect(r.status).toBe(1);
    expect(r.output).toContain("CI failed, nothing was merged");
    expect(onOrigin("rev-parse", "develop")).toBe(develop);
    expect(onOrigin("tag", "--list", "v0.6.4")).toBe("");
  });

  it("publishes a merged version without a tag before starting the next one", () => {
    const manifest = JSON.parse(readFileSync(`${repo}/package.json`, "utf8"));
    writeFileSync(`${repo}/package.json`, JSON.stringify({ ...manifest, version: "0.7.0" }));
    mkdirSync(`${repo}/changelog`);
    writeFileSync(`${repo}/changelog/0.7.0.md`, "Notes\n");
    git("add", "-A");
    git("commit", "-q", "-m", "Release 0.7.0");
    git("push", "-q", "origin", "develop");
    expect(release(["minor"], "y\n").output).toContain("0.7.0 is merged but not published yet");
    expect(release([], "n\n").output).toContain("cancelled");
    expect(onOrigin("tag", "--list", "v0.7.0")).toBe("");
    expect(release([], "y\n").output).toContain("Pushed v0.7.0");
    expect(onOrigin("rev-parse", "v0.7.0^{commit}")).toBe(onOrigin("rev-parse", "develop"));
  });
});
