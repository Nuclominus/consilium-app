/* global console, process */
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** Every built helper starts on this Mac and explains what is wrong. No model path for Parakeet: FluidAudio downloads a missing model by itself. */
const bin = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "native", "bin");
const helpers = { "consilium-parakeet": [], "consilium-tinyasr": [path.join(bin, "no-such-model")] };
for (const name of process.argv[2] ? [process.argv[2]] : Object.keys(helpers)) {
  const args = helpers[name];
  const { status, stdout, error } = spawnSync(path.join(bin, name), args, { input: "", encoding: "utf8", timeout: 60_000 });
  const answer = (() => {
    try {
      return JSON.parse(stdout.trim().split("\n").at(-1));
    } catch {
      return null;
    }
  })();
  if (error || !status || !answer?.error) {
    console.error(`${name}: exit code ${status}, answer ${JSON.stringify(stdout)}${error ? `, ${error.message}` : ""}`);
    process.exit(1);
  }
  console.log(`${name}: ${answer.error}`);
}
