import { copyFile, lstat, mkdir, readlink, rm, stat, symlink } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

/**
 * A separate CODEX_HOME for consilium runs.
 *
 * Codex loads `$CODEX_HOME/AGENTS.md` into every session, and no setting turns that off. The
 * GPT seat would then carry the user's personal instructions while the others do not. So
 * Consilium runs Codex with its own home that holds only a link to the user's `auth.json`:
 * - Codex follows a symlinked auth.json when it refreshes tokens (resolve_auth_file in
 *   codex-rs/login/src/auth/storage_file.rs), so the user's own login stays current.
 * - The user's config.toml (MCP servers, profiles, default model) stays out as well.
 * - Codex writes consilium sessions and logs here, not into the user's Codex history.
 *
 * A login kept in the system keyring is stored under a key derived from the CODEX_HOME path,
 * so it cannot be shared this way: then Consilium keeps the user's CODEX_HOME.
 */

export interface CodexHome {
  /** CODEX_HOME to start Codex with. */
  dir: string;
  /** True when it is Consilium's own home; false when the user's had to be kept. */
  isolated: boolean;
  /** Why the user's home was kept. */
  reason?: string;
}

export function userCodexHome(env: NodeJS.ProcessEnv = process.env, home: string = os.homedir()): string {
  return env.CODEX_HOME || path.join(home, ".codex");
}

export function consiliumCodexHome(env: NodeJS.ProcessEnv = process.env, home: string = os.homedir()): string {
  const configDir = env.CONSILIUM_CONFIG_DIR ?? path.join(home, ".config", "consilium");
  return path.join(configDir, "codex-home");
}

/** Creates (or repairs) Consilium's Codex home and returns which home to use. */
export async function prepareCodexHome(env: NodeJS.ProcessEnv = process.env, home: string = os.homedir()): Promise<CodexHome> {
  const user = userCodexHome(env, home);
  const auth = path.join(user, "auth.json");
  const authInfo = await stat(auth).catch(() => null);
  if (!authInfo?.isFile()) {
    return { dir: user, isolated: false, reason: `no ${auth}: the login is in the keyring or missing, so ${path.join(user, "AGENTS.md")} still reaches GPT` };
  }
  const dir = consiliumCodexHome(env, home);
  if (path.resolve(dir) === path.resolve(user)) return { dir: user, isolated: false, reason: "CODEX_HOME already points at Consilium's folder" };
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const link = path.join(dir, "auth.json");
  const current = await lstat(link).catch(() => null);
  if (current?.isSymbolicLink() && (await readlink(link)) === auth) return { dir, isolated: true };
  // A plain file here means a Codex that replaced the link instead of following it. If it is
  // newer, it holds the latest (rotated) tokens: give them back to the user's login first.
  if (current?.isFile() && current.mtimeMs > authInfo.mtimeMs) await copyFile(link, auth);
  if (current) await rm(link, { force: true });
  await symlink(auth, link);
  return { dir, isolated: true };
}
