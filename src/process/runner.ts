import { execa } from "execa";
import { environmentReady } from "./environment.js";

export interface RunOptions {
  cwd?: string;
  timeoutMs?: number;
  env?: Record<string, string | undefined>;
}

export interface RunResult {
  ok: boolean;
  exitCode: number | undefined;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  /** Command not found or could not be started. */
  notFound: boolean;
  durationMs: number;
}

/**
 * Runs a CLI to completion with stdin closed.
 *
 * Stdin is always `ignore` (i.e. /dev/null): several agent CLIs (notably `agy -p`)
 * hang or drop stdout when they inherit an open stdin pipe.
 */
export async function runProcess(cmd: string, args: string[], opts: RunOptions = {}): Promise<RunResult> {
  await environmentReady();
  const started = Date.now();
  const result = await execa(cmd, args, {
    cwd: opts.cwd,
    // When env is given it is the complete environment (lets callers remove API keys).
    env: opts.env,
    extendEnv: opts.env === undefined,
    timeout: opts.timeoutMs,
    stdin: "ignore",
    reject: false,
    stripFinalNewline: false,
  });
  const notFound = (result as { code?: string }).code === "ENOENT";
  return {
    ok: result.exitCode === 0 && !result.timedOut,
    exitCode: result.exitCode,
    stdout: String(result.stdout ?? ""),
    stderr: String(result.stderr ?? ""),
    timedOut: Boolean(result.timedOut),
    notFound,
    durationMs: Date.now() - started,
  };
}
