#!/usr/bin/env node
/* global process, console */
// Runs the user's `codex` with extra `-c key=value` overrides appended to the arguments.
// codex-acp starts `$CODEX_PATH app-server`; Consilium points CODEX_PATH here so that the
// app-server itself starts with the locked-down permission profile, which per-session
// config cannot register. Overrides come as a JSON array of strings in
// CONSILIUM_CODEX_OVERRIDES; the binary is CONSILIUM_CODEX_BIN or `codex` on PATH.
import { spawn } from "node:child_process";

const extra = JSON.parse(process.env.CONSILIUM_CODEX_OVERRIDES ?? "[]");
const bin = process.env.CONSILIUM_CODEX_BIN || "codex";
const child = spawn(bin, [...process.argv.slice(2), ...extra], { stdio: "inherit" });
for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(sig, () => child.kill(sig));
child.on("error", (err) => {
  console.error(`codex-with-overrides: cannot start ${bin}: ${err.message}`);
  process.exit(127);
});
child.on("exit", (code, signal) => {
  if (signal) process.kill(process.pid, signal);
  else process.exit(code ?? 1);
});
