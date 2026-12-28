/* global console, process */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const WHISPER = { url: "https://github.com/ggml-org/whisper.cpp", tag: "v1.9.6", commit: "96ec4d9823e9d0211944172da35f9f29134af990" };
const CMAKE_VERSION = "4.1.2";
const SOURCES = ["parakeet/Package.swift", "parakeet/Package.resolved", "parakeet/Sources/consilium-parakeet/main.swift", "whisper/CMakeLists.txt", "whisper/main.cpp"];

const native = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "native");
const build = path.join(native, "build");
const bin = path.join(native, "bin");
const run = (cmd, args, opts = {}) => execFileSync(cmd, args, { stdio: "inherit", ...opts });
const works = (cmd) => {
  try {
    run(cmd, ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
};

function cmake() {
  if (works("cmake")) return "cmake";
  const own = path.join(build, "cmake", "bin", "cmake");
  if (!works(own)) {
    run("python3", ["-m", "venv", path.join(build, "cmake")]);
    run(path.join(build, "cmake", "bin", "pip"), ["install", "--quiet", "--disable-pip-version-check", `cmake==${CMAKE_VERSION}`]);
  }
  return own;
}

function parakeet() {
  const dir = path.join(native, "parakeet");
  const args = ["--package-path", dir, "--scratch-path", path.join(build, "parakeet"), "-c", "release", "--arch", "arm64", "--only-use-versions-from-resolved-file"];
  run("swift", ["build", ...args]);
  return path.join(execFileSync("swift", ["build", ...args, "--show-bin-path"], { encoding: "utf8" }).trim(), "consilium-parakeet");
}

function whisper() {
  const src = path.join(build, "whisper.cpp");
  const head = () => execFileSync("git", ["-C", src, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  if (!existsSync(src)) run("git", ["-c", "advice.detachedHead=false", "clone", "--quiet", "--depth", "1", "--branch", WHISPER.tag, WHISPER.url, src]);
  if (head() !== WHISPER.commit) throw new Error(`whisper.cpp ${WHISPER.tag} is ${head()}, expected ${WHISPER.commit}`);
  const out = path.join(build, "whisper");
  const tool = cmake();
  rmSync(out, { recursive: true, force: true });
  run(tool, ["-S", path.join(native, "whisper"), "-B", out, "-G", "Unix Makefiles", "-DCMAKE_MAKE_PROGRAM=/usr/bin/make", `-DWHISPER_SOURCE=${src}`, "-DCMAKE_BUILD_TYPE=Release", "-DCMAKE_OSX_ARCHITECTURES=arm64", "-DCMAKE_OSX_DEPLOYMENT_TARGET=13.0"], { stdio: ["ignore", "ignore", "inherit"] });
  run(tool, ["--build", out, "--parallel", "8", "--target", "consilium-whisper"], { stdio: ["ignore", "ignore", "inherit"] });
  return path.join(out, "consilium-whisper");
}

if (process.platform !== "darwin") throw new Error("The speech recognition helpers are built on macOS only");
const hash = createHash("sha256").update(readFileSync(fileURLToPath(import.meta.url)));
for (const file of SOURCES) hash.update(readFileSync(path.join(native, file)));
const stamp = hash.digest("hex");
const stampFile = path.join(build, "stamp");
if (existsSync(stampFile) && readFileSync(stampFile, "utf8") === stamp && existsSync(path.join(bin, "consilium-parakeet")) && existsSync(path.join(bin, "consilium-whisper"))) {
  console.log("Speech recognition helpers are up to date");
} else {
  mkdirSync(build, { recursive: true });
  rmSync(bin, { recursive: true, force: true });
  mkdirSync(bin);
  for (const file of [parakeet(), whisper()]) {
    const to = path.join(bin, path.basename(file));
    copyFileSync(file, to);
    run("strip", ["-x", to], { stdio: "ignore" });
    // Stripping breaks the linker's signature, and arm64 runs nothing unsigned.
    run("codesign", ["--force", "--sign", "-", "--identifier", `dev.consilium.${path.basename(to)}`, to], { stdio: "ignore" });
    chmodSync(to, 0o755);
  }
  writeFileSync(stampFile, stamp);
}
