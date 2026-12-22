#!/usr/bin/env node
// Releases the app: version bump, release notes, pull request, review, merge and tag in one command.
//   npm run release -- minor    the next version: patch, minor, major or an exact one such as 0.7.0
//   npm run release             publishes a version that is already merged into develop but has no tag
// It works in a temporary git worktree, so the current checkout and branch stay as they are.
// The same command continues a release that was stopped. Nothing is merged or published before "y".
// The tag starts .github/workflows/release.yml, which builds, signs and publishes the app.
/* global process, console, Buffer, setTimeout */
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const BASE = "origin/develop";
const CI_CHECK = "check";
const CI_TIMEOUT_MS = 30 * 60_000;
const USAGE = "npm run release -- patch|minor|major|<version>";

const parse = (version) => /^(\d+)\.(\d+)\.(\d+)$/.exec(version)?.slice(1).map(Number);

/** The version to release: `request` is patch, minor, major or an exact newer version. */
export function nextVersion(current, request) {
  const now = parse(current);
  if (!now) throw new Error(`not a version: ${current}`);
  const [major, minor, patch] = now;
  if (request === "major") return `${major + 1}.0.0`;
  if (request === "minor") return `${major}.${minor + 1}.0`;
  if (request === "patch") return `${major}.${minor}.${patch + 1}`;
  const exact = request.replace(/^v/, "");
  const wanted = parse(exact);
  if (!wanted) throw new Error(`not a version: ${request}. Usage: ${USAGE}`);
  const diff = wanted.map((n, i) => n - now[i]).find((n) => n !== 0) ?? 0;
  if (diff <= 0) throw new Error(`${exact} is not newer than ${current}`);
  return exact;
}

/** The state of CI for one commit: "pending", "passed", or "failed". */
export function ciState(checks) {
  const failed = checks.some((c) => (c.status === "COMPLETED" && !["SUCCESS", "NEUTRAL", "SKIPPED"].includes(c.conclusion)) || ["FAILURE", "ERROR"].includes(c.state));
  if (failed) return "failed";
  const done = checks.every((c) => c.status === "COMPLETED" || c.state === "SUCCESS");
  return done && checks.some((c) => c.name === CI_CHECK && c.conclusion === "SUCCESS") ? "passed" : "pending";
}

function fail(message) {
  console.error(`release: ${message}`);
  process.exit(1);
}

function run(command, args, { cwd = root, allowFail = false } = {}) {
  const r = spawnSync(command, args, { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (r.error) fail(r.error.code === "ENOENT" ? `${command} is not installed` : `${command}: ${r.error.message}`);
  if (r.status !== 0) {
    if (allowFail) return null;
    fail(`${command} ${args.slice(0, 2).join(" ")}: ${(r.stderr || r.stdout).trim()}`);
  }
  return r.stdout.trim();
}

const git = (...args) => run("git", args);
const succeeds = (command, args, cwd) => run(command, args, { cwd, allowFail: true }) !== null;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Synchronous, so that no reader holds the terminal while the editor is open.
function ask(question) {
  process.stdout.write(question);
  const byte = Buffer.alloc(1);
  const line = [];
  while (readSync(0, byte, 0, 1, null) === 1 && byte[0] !== 10) line.push(byte[0]);
  return Buffer.from(line).toString("utf8").trim().toLowerCase();
}

const fetch = () => git("fetch", "-q", "origin", "--tags");
const versionAt = (ref) => JSON.parse(git("show", `${ref}:package.json`)).version;
const tagExists = (version) => succeeds("git", ["rev-parse", "-q", "--verify", `refs/tags/v${version}`]);
const notesPath = (version) => `changelog/${version}.md`;

function showNotes(version, ref) {
  const file = notesPath(version);
  console.log(`\n──── ${file} ────\n\n${git("show", `${ref}:${file}`)}\n\n────\n`);
  const newer = git("log", "--format=  %h %s", `${git("log", "-1", "--format=%H", ref, "--", file)}..${BASE}`);
  if (newer) console.log(`In this release, but added to develop after the notes were last changed:\n${newer}\n`);
}

function pushTag(version, commit) {
  const tag = `v${version}`;
  git("tag", "-a", tag, "-m", `Consilium ${version}`, commit);
  if (!succeeds("git", ["push", "-q", "origin", `refs/tags/${tag}`])) {
    git("tag", "-d", tag);
    fail(`could not push ${tag}. ${version} is merged; publish it with: npm run release`);
  }
  console.log(`Pushed ${tag}. Follow the build: gh run watch $(gh run list --workflow release.yml -L 1 --json databaseId -q '.[0].databaseId')`);
}

/** Publishes the version that develop already has. */
function publishMerged(version) {
  const commit = git("rev-parse", BASE);
  if (!succeeds("git", ["cat-file", "-e", `${commit}:${notesPath(version)}`])) {
    fail(`${notesPath(version)} is missing: run npm run changelog and add the file through a pull request first`);
  }
  showNotes(version, commit);
  console.log(`Release v${version} from ${git("log", "-1", "--format=%h %s", commit)}`);
  if (ask(`Publish ${version}? [y/N] `) !== "y") fail("cancelled, nothing was published");
  pushTag(version, commit);
}

function setVersion(dir, from, to) {
  for (const name of ["package.json", "package-lock.json"]) {
    const file = path.join(dir, name);
    const json = JSON.parse(readFileSync(file, "utf8"));
    json.version = to;
    if (json.packages?.[""]) json.packages[""].version = to;
    writeFileSync(file, `${JSON.stringify(json, null, 2)}\n`);
  }
  const file = path.join(dir, "src/mcp/bridge.ts");
  const parts = readFileSync(file, "utf8").split(`version: "${from}"`);
  if (parts.length !== 2) fail(`src/mcp/bridge.ts: expected version: "${from}" exactly once`);
  writeFileSync(file, parts.join(`version: "${to}"`));
}

async function prepareAndRelease(current, version) {
  const branch = `release/${version}`;
  const notes = notesPath(version);
  const title = `Release ${version}`;
  const parent = mkdtempSync(path.join(tmpdir(), "consilium-release-"));
  const dir = path.join(parent, "tree");
  process.on("exit", () => {
    spawnSync("git", ["worktree", "remove", "--force", dir], { cwd: root });
    rmSync(parent, { recursive: true, force: true });
  });

  const inTree = (...args) => run("git", args, { cwd: dir });
  const gh = (...args) => run("gh", args, { cwd: dir });
  const onRemote = () => Boolean(git("ls-remote", "--heads", "origin", `refs/heads/${branch}`));
  const push = () => inTree("push", "-q", "origin", `HEAD:refs/heads/${branch}`);
  const commit = (message) => {
    inTree("add", "-A");
    if (inTree("status", "--porcelain")) inTree("commit", "-q", "-m", message);
  };
  const writeNotes = (...flags) => {
    const r = spawnSync(process.execPath, ["scripts/changelog.mjs", version, ...flags], { cwd: dir, stdio: "inherit" });
    return r.status === 0;
  };
  /** Brings in edits made on GitHub and new commits of develop; returns the commit to review. */
  const sync = () => {
    fetch();
    if (onRemote() && !succeeds("git", ["merge", "-q", "--ff-only", `origin/${branch}`], dir)) fail(`${branch} was rewritten on GitHub, run the command again`);
    if (!succeeds("git", ["merge-base", "--is-ancestor", BASE, "HEAD"], dir)) {
      if (!succeeds("git", ["merge", "-q", "--no-edit", BASE], dir)) fail(`${branch} conflicts with develop: resolve it in the pull request, then run the command again`);
      push();
    }
    return inTree("rev-parse", "HEAD");
  };

  const resumed = onRemote();
  git("worktree", "add", "-q", "--detach", dir, resumed ? `origin/${branch}` : BASE);
  if (resumed) {
    console.log(`Continuing ${branch}.`);
    if (JSON.parse(readFileSync(path.join(dir, "package.json"), "utf8")).version !== version) fail(`${branch} does not have version ${version}`);
  } else {
    setVersion(dir, current, version);
    if (!existsSync(path.join(dir, notes)) && !writeNotes()) fail("no notes, nothing was pushed");
    commit(title);
    push();
  }
  sync();

  const findPr = () => JSON.parse(gh("pr", "list", "--head", branch, "--base", "develop", "--state", "open", "--json", "number,url"))[0];
  if (!findPr()) {
    gh("pr", "create", "--base", "develop", "--head", branch, "--title", title, "--body", `Version ${version} and its release notes: \`${notes}\` becomes the text of the release page.`);
  }
  const pr = findPr() ?? fail(`no open pull request for ${branch}`);
  const view = () => JSON.parse(gh("pr", "view", String(pr.number), "--json", "state,headRefOid,statusCheckRollup,mergeCommit"));

  const waitForCi = async (head) => {
    console.log("Waiting for CI…");
    for (const deadline = Date.now() + CI_TIMEOUT_MS; Date.now() < deadline; await sleep(10_000)) {
      const { headRefOid, statusCheckRollup } = view();
      const state = headRefOid === head ? ciState(statusCheckRollup ?? []) : "pending";
      if (state === "passed") return;
      if (state === "failed") fail(`CI failed, nothing was merged: ${pr.url}`);
    }
    fail(`CI has not finished in ${CI_TIMEOUT_MS / 60_000} minutes, nothing was merged: ${pr.url}`);
  };

  let head;
  for (;;) {
    head = sync();
    showNotes(version, head);
    console.log(`Pull request: ${pr.url}`);
    const answer = ask(`Merge it and publish ${version}? [y] yes, [e] edit the notes, [r] write them again, [N] stop: `);
    if (answer === "e") {
      const editor = process.env.VISUAL || process.env.EDITOR || "nano";
      const r = spawnSync("sh", ["-c", `${editor} "$1"`, "sh", path.join(dir, notes)], { stdio: "inherit" });
      if (r.status !== 0) fail(`the editor failed: ${editor}`);
    } else if (answer === "r") {
      if (!writeNotes("--force")) console.log("The notes stay as they were.");
    } else if (answer === "y") {
      await waitForCi(head);
      if (sync() === head) break;
      console.log("The pull request or develop changed in the meantime, review it again.");
      continue;
    } else {
      fail(`stopped, nothing was merged or published. Continue with: npm run release -- ${version}`);
    }
    commit(`Edit the notes for ${version}`);
    if (inTree("rev-parse", "HEAD") !== head) push();
  }

  if (view().state === "OPEN") gh("pr", "merge", String(pr.number), "--squash", "--match-head-commit", head, "--subject", `${title} (#${pr.number})`, "--body", "");
  let merged = view();
  for (let i = 0; i < 10 && !merged.mergeCommit; i++) {
    await sleep(2000);
    merged = view();
  }
  if (merged.state !== "MERGED" || !merged.mergeCommit) fail(`the pull request is not merged: ${pr.url}`);
  console.log(`Merged ${pr.url}`);
  fetch();
  if (!succeeds("git", ["push", "-q", "origin", "--delete", branch])) console.log(`Could not delete ${branch}, delete it on GitHub.`);

  const released = merged.mergeCommit.oid;
  if (git("rev-parse", `${released}^{tree}`) !== git("rev-parse", `${head}^{tree}`)) {
    console.log("develop received other commits right before the merge, so confirm once more.");
    publishMerged(version);
    return;
  }
  pushTag(version, released);
}

async function main(argv) {
  if (argv.length > 1 || argv[0]?.startsWith("-")) fail(`usage: ${USAGE}`);
  const [request] = argv;
  fetch();
  const current = versionAt(BASE);
  if (!tagExists(current)) {
    if (request && request.replace(/^v/, "") !== current) fail(`${current} is merged but not published yet. Publish it first: npm run release`);
    publishMerged(current);
    return;
  }
  if (!request) fail(`${current} is already released. Usage: ${USAGE}`);
  let version;
  try {
    version = nextVersion(current, request);
  } catch (error) {
    fail(error.message);
  }
  if (tagExists(version)) fail(`v${version} already exists`);
  if (!succeeds("gh", ["auth", "status"])) fail("sign in to GitHub first: gh auth login");
  console.log(`Release ${current} → ${version}`);
  await prepareAndRelease(current, version);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main(process.argv.slice(2));
