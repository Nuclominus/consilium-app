import { chmod, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { USER_DIR } from "../config/load.js";

/**
 * Where a running Consilium (the desktop app or `consilium serve`) tells outside agents how to
 * reach it: the port and a per-launch token for /api/agent/*. Readable by this user only.
 */
export const AGENT_API_FILE = process.env.CONSILIUM_AGENT_API ?? path.join(USER_DIR, "agent-api.json");

export interface AgentApiInfo {
  /** http://127.0.0.1:port */
  origin: string;
  token: string;
  pid: number;
  /** "app" for the desktop app, "serve" for the web server, "headless" for the one the MCP bridge starts. */
  kind: "app" | "serve" | "headless";
}

export async function writeAgentApi(info: AgentApiInfo, file = AGENT_API_FILE): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  await writeFile(tmp, JSON.stringify(info) + "\n", { mode: 0o600 });
  await chmod(tmp, 0o600);
  await rename(tmp, file);
}

/** The file, if it names a process that is still alive. */
export async function readAgentApi(file = AGENT_API_FILE): Promise<AgentApiInfo | null> {
  let info: AgentApiInfo;
  try {
    info = JSON.parse(await readFile(file, "utf8")) as AgentApiInfo;
  } catch {
    return null;
  }
  if (typeof info?.origin !== "string" || typeof info.token !== "string" || typeof info.pid !== "number") return null;
  try {
    process.kill(info.pid, 0);
  } catch (e) {
    // EPERM: alive but another user's; ESRCH: gone.
    if ((e as NodeJS.ErrnoException).code === "ESRCH") return null;
  }
  return info;
}

/** Removes the file only if it is still ours (a second server may have replaced it). */
export async function removeAgentApi(pid = process.pid, file = AGENT_API_FILE): Promise<void> {
  try {
    const info = JSON.parse(await readFile(file, "utf8")) as AgentApiInfo;
    if (info.pid !== pid) return;
  } catch {
    return;
  }
  await rm(file, { force: true });
}
