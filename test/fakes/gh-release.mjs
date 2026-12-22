#!/usr/bin/env node
// Stands in for `gh` in release.test.ts: one pull request, squash-merged in a local bare repository.
/* global process, console */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const { GH_STATE: file, GH_ORIGIN: origin, GH_CI: conclusion = "SUCCESS" } = process.env;
const args = process.argv.slice(2);
const option = (name) => args[args.indexOf(name) + 1];
const git = (...a) => execFileSync("git", ["-C", origin, ...a], { encoding: "utf8" }).trim();
const pr = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : null;
const save = (value) => writeFileSync(file, JSON.stringify(value));

const command = args.slice(0, 2).join(" ");
if (command === "pr list") {
  console.log(JSON.stringify(pr?.state === "OPEN" ? [{ number: 7, url: "https://example.test/7" }] : []));
} else if (command === "pr create") {
  save({ state: "OPEN", branch: option("--head"), mergeCommit: null });
} else if (command === "pr view") {
  const headRefOid = pr.head ?? git("rev-parse", pr.branch);
  console.log(JSON.stringify({ ...pr, headRefOid, statusCheckRollup: [{ name: "check", status: "COMPLETED", conclusion }] }));
} else if (command === "pr merge") {
  const head = git("rev-parse", pr.branch);
  if (option("--match-head-commit") !== head) process.exit(1);
  const oid = git("commit-tree", `${head}^{tree}`, "-p", "develop", "-m", option("--subject"));
  git("update-ref", "refs/heads/develop", oid);
  save({ ...pr, state: "MERGED", head, mergeCommit: { oid } });
} else if (command !== "auth status") {
  console.error(`unexpected gh ${args.join(" ")}`);
  process.exit(1);
}
