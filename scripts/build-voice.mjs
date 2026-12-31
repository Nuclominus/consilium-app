/* global Buffer, console, fetch, process */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const RUST = {
  version: "1.101.0",
  parts: {
    rustc: "363255fc6383e76914f449499d3262fffa7cedbd1f3141f43a042656372ed1f4",
    "rust-std": "7122678529507c84881fe191fa2be6d28014b9cbf73723853d161680bffe2b0d",
    cargo: "b0605e3bfa84d23e6566f91c8b7451b75f45ea20bb43ebb86c646c48ddfc6d37",
  },
};
/** The oldest macOS each helper must start on. */
const HELPERS = { "consilium-parakeet": "14.0", "consilium-tinyasr": "13.0" };

const native = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "native");
const build = path.join(native, "build");
const bin = path.join(native, "bin");
const run = (cmd, args, opts = {}) => execFileSync(cmd, args, { stdio: "inherit", ...opts });
const output = (cmd, args) => execFileSync(cmd, args, { encoding: "utf8" }).trim();
const sha256 = (data) => createHash("sha256").update(data).digest("hex");

/** Rust of a fixed version from its own site, so that nothing has to be installed on the build machine. */
async function rust() {
  const dir = path.join(process.env.RUNNER_TOOL_CACHE ?? build, `consilium-rust-${RUST.version}`);
  if (existsSync(dir)) return dir;
  const partial = `${dir}.${process.pid}`;
  mkdirSync(partial, { recursive: true });
  await Promise.all(
    Object.entries(RUST.parts).map(async ([part, sum]) => {
      const name = `${part}-${RUST.version}-aarch64-apple-darwin.tar.xz`;
      const res = await fetch(`https://static.rust-lang.org/dist/${name}`);
      if (!res.ok) throw new Error(`${name}: HTTP ${res.status}`);
      const data = Buffer.from(await res.arrayBuffer());
      if (sha256(data) !== sum) throw new Error(`${name} does not match its checksum`);
      // The parts share one layout: <name>/<component>/{bin,lib}/…
      run("tar", ["-xJf", "-", "-C", partial, "--strip-components", "2"], { input: data, stdio: ["pipe", "inherit", "inherit"] });
    }),
  );
  renameSync(partial, dir);
  return dir;
}

function parakeet() {
  const dir = path.join(native, "parakeet");
  const args = ["--package-path", dir, "--scratch-path", path.join(build, "parakeet"), "-c", "release", "--arch", "arm64", "--only-use-versions-from-resolved-file"];
  run("swift", ["build", ...args]);
  return path.join(execFileSync("swift", ["build", ...args, "--show-bin-path"], { encoding: "utf8" }).trim(), "consilium-parakeet");
}

async function tinyasr() {
  const bins = path.join(await rust(), "bin");
  const out = path.join(build, "tinyasr");
  run(path.join(bins, "cargo"), ["build", "--release", "--locked", "--offline", "--quiet", "--target-dir", out], {
    cwd: path.join(native, "tinyasr"),
    env: { ...process.env, CARGO_HOME: path.join(build, "cargo"), RUSTC: path.join(bins, "rustc"), MACOSX_DEPLOYMENT_TARGET: HELPERS["consilium-tinyasr"] },
  });
  return path.join(out, "release", "consilium-tinyasr");
}

function checkOldestMacOS(file) {
  const oldest = /minos ([\d.]+)/.exec(output("xcrun", ["vtool", "-show-build", file]))?.[1];
  const expected = HELPERS[path.basename(file)];
  if (oldest !== expected) throw new Error(`${path.basename(file)} is built for macOS ${oldest}, expected ${expected}`);
}

if (process.platform !== "darwin") throw new Error("The speech recognition helpers are built on macOS only");
/** npm run build:voice -- consilium-tinyasr builds one helper only. */
const only = process.argv[2];
if (only && !(only in HELPERS)) throw new Error(`There is no helper ${only}`);
const sources = readdirSync(native, { recursive: true, withFileTypes: true })
  .filter((f) => f.isFile())
  .map((f) => path.join(f.parentPath, f.name))
  .filter((f) => !/^(?:bin|build)\/|\/(?:\.build|\.swiftpm|target)\//.test(path.relative(native, f)))
  .sort();
const hash = createHash("sha256");
for (const file of [fileURLToPath(import.meta.url), ...sources]) hash.update(`${path.relative(native, file)}\n${sha256(readFileSync(file))}\n`);
const stamp = hash.digest("hex");
const stampFile = path.join(build, "stamp");
if (!only && existsSync(stampFile) && readFileSync(stampFile, "utf8") === stamp && Object.keys(HELPERS).every((f) => existsSync(path.join(bin, f)))) {
  console.log("Speech recognition helpers are up to date");
} else {
  mkdirSync(build, { recursive: true });
  rmSync(stampFile, { force: true });
  rmSync(bin, { recursive: true, force: true });
  mkdirSync(bin);
  const builders = { "consilium-parakeet": parakeet, "consilium-tinyasr": tinyasr };
  for (const name of only ? [only] : Object.keys(HELPERS)) {
    const file = await builders[name]();
    const to = path.join(bin, path.basename(file));
    copyFileSync(file, to);
    run("strip", ["-x", to], { stdio: "ignore" });
    // Stripping breaks the linker's signature, and arm64 runs nothing unsigned.
    run("codesign", ["--force", "--sign", "-", "--identifier", `dev.consilium.${path.basename(to)}`, to], { stdio: "ignore" });
    chmodSync(to, 0o755);
    checkOldestMacOS(to);
  }
  if (!only) writeFileSync(stampFile, stamp);
}
