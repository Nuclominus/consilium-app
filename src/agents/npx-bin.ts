import { access, chmod, constants, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { runProcess } from "../process/runner.js";

type Run = typeof runProcess;
type Env = Record<string, string | undefined>;

const installing = new Map<string, Promise<string>>();

/**
 * Installs an npm package into the npx cache and returns the path of its command.
 * Concurrent npx installs of one package break each other (ENOTEMPTY), so callers share one.
 * `env` is the complete environment of the install: pass one without API keys.
 */
export function npxBin(pkg: string, bin: string, env: Env, run: Run = runProcess): Promise<string> {
  const running = installing.get(pkg);
  if (running) return running;
  const p = install(pkg, bin, env, run).finally(() => installing.delete(pkg));
  installing.set(pkg, p);
  return p;
}

async function install(pkg: string, bin: string, env: Env, run: Run): Promise<string> {
  // npx prefers packages found in the current folder or above it: a private one with its own package.json has none.
  const cwd = await mkdtemp(path.join(os.tmpdir(), "consilium-npx-"));
  try {
    await writeFile(path.join(cwd, "package.json"), "{}");
    return await installFrom(cwd, pkg, bin, env, run);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}

async function installFrom(cwd: string, pkg: string, bin: string, env: Env, run: Run): Promise<string> {
  let reason = "";
  // The second attempt covers another process updating the same cache.
  for (let attempt = 0; attempt < 2; attempt++) {
    const r = await run("npx", ["-y", "-p", pkg, "-c", 'printf %s "$PATH"'], { cwd, env, timeoutMs: 180_000 });
    if (r.notFound) throw new Error("npx not found: install Node.js");
    if (r.ok) {
      const file = await findBin(r.stdout.trim().split(path.delimiter), bin);
      if (file) return file;
      reason = `no ${bin} command in the package`;
    } else {
      reason = r.timedOut ? "npx timed out" : r.stderr.trim().slice(-400) || `npx exited with code ${r.exitCode}`;
    }
  }
  throw new Error(`could not install ${pkg}: ${reason}`);
}

async function findBin(dirs: string[], bin: string): Promise<string | null> {
  for (const dir of dirs) {
    if (!dir.split(path.sep).includes("_npx")) continue;
    const file = path.join(dir, bin);
    try {
      await access(file);
    } catch {
      continue;
    }
    // An interrupted npx install leaves the command without its execute bit, and npx never repairs it.
    await access(file, constants.X_OK).catch(() => chmod(file, 0o755));
    return file;
  }
  return null;
}
