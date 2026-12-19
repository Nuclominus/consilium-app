#!/usr/bin/env node
// One-command start: install dependencies if missing, rebuild the web UI when its sources changed, then serve and open the browser.
/* global process, console */
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const npm = process.platform === "win32" ? "npm.cmd" : "npm";
const run = (cmd, args) => {
  const r = spawnSync(cmd, args, { cwd: root, stdio: "inherit", shell: process.platform === "win32" });
  if (r.status !== 0) process.exit(r.status ?? 1);
};

const newest = (p) => {
  if (!existsSync(p)) return 0;
  const s = statSync(p);
  if (!s.isDirectory()) return s.mtimeMs;
  return Math.max(s.mtimeMs, ...readdirSync(p).map((n) => newest(path.join(p, n))));
};

if (!existsSync(path.join(root, "node_modules", ".bin", "tsx"))) {
  console.log("Встановлюю залежності (лише перший раз)...");
  run(npm, ["install", "--no-audit", "--no-fund"]);
}

const built = path.join(root, "dist", "web", "index.html");
const sources = ["web", "package-lock.json"].map((p) => newest(path.join(root, p)));
if (!existsSync(built) || Math.max(...sources) > statSync(built).mtimeMs) {
  console.log("Збираю вебінтерфейс...");
  run(npm, ["run", "--silent", "build:web"]);
}

run(path.join(root, "node_modules", ".bin", process.platform === "win32" ? "tsx.cmd" : "tsx"), [
  "src/cli/index.ts",
  "serve",
  "--open",
  ...process.argv.slice(2),
]);
