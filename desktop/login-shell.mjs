/* global process, setTimeout, clearTimeout */
import { execFile } from "node:child_process";
import os from "node:os";
import path from "node:path";

const MARKER = "__CONSILIUM_ENV__";

/**
 * A Dock-launched app gets launchd's bare PATH, so `node`, `npx`, `claude`, `agy` and `codex`
 * from nvm, Homebrew or ~/.local/bin are missing, and so are API key variables (ANTHROPIC_API_KEY,
 * GEMINI_API_KEY, ...) exported in ~/.zshrc or ~/.zprofile. Ask the user's login shell for both
 * at once: an interactive login shell (nvm, oh-my-zsh, ...) is slow, so it starts only once.
 * Key values already in this process's environment win. A shell that fails or hangs leaves the
 * usual install folders in PATH.
 */
export async function loginShellEnv(names, { shell = process.env.SHELL || "/bin/zsh", timeoutMs = 8000 } = {}) {
  const script = ["PATH", ...names].map((n) => `printf '${MARKER}${n}=%s${MARKER}' "$${n}"`).join("; ");
  const out = await new Promise((resolve) => {
    // Not execFile's own timeout alone: a program the shell left behind can keep its output open for good.
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      resolve("");
    }, timeoutMs);
    const child = execFile(shell, ["-ilc", script], { env: { ...process.env, TERM: "dumb" } }, (err, stdout) => {
      clearTimeout(timer);
      resolve(err ? "" : String(stdout));
    });
  });
  /** @type {Record<string, string>} */
  const vars = {};
  for (const m of out.matchAll(new RegExp(`${MARKER}([A-Z_]+)=(.*?)${MARKER}`, "gs"))) if (m[2]) vars[m[1]] = m[2];
  const home = os.homedir();
  const extra = [path.join(home, ".local/bin"), "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"];
  const PATH = [...new Set([...(vars.PATH ?? "").split(":"), ...(process.env.PATH ?? "").split(":"), ...extra].filter(Boolean))].join(":");
  /** @type {Record<string, string>} */
  const keys = {};
  for (const n of names) {
    const v = process.env[n] || vars[n];
    if (v) keys[n] = v;
  }
  return { PATH, keys };
}
