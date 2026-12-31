import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { updateJsonFile } from "../src/storage/json-file.js";

const tmp = () => mkdtemp(path.join(os.tmpdir(), "consilium-lock-"));
const add = (file: string, key: string) => updateJsonFile(file, (d) => ({ data: { ...d, [key]: true }, result: undefined }));
const lockOf = (file: string) => `${file}.write-lock`;

/** Another process that adds `count` keys to the file, one change after another. */
async function writer(file: string, name: string, count: number): Promise<void> {
  const module = path.join(import.meta.dirname, "..", "src", "storage", "json-file.ts");
  const code = `import { updateJsonFile } from ${JSON.stringify(module)};
for (let i = 0; i < ${count}; i++) await updateJsonFile(${JSON.stringify(file)}, (d) => ({ data: { ...d, ["${name}" + i]: true }, result: undefined }));`;
  const child = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", code], { cwd: path.join(import.meta.dirname, ".."), stdio: ["ignore", "ignore", "pipe"] });
  let stderr = "";
  child.stderr.on("data", (d) => (stderr += String(d)));
  const [exit] = (await once(child, "close")) as [number];
  if (exit !== 0) throw new Error(stderr);
}

describe("one JSON file changed by several processes", () => {
  it("keeps the changes of all of them", { timeout: 30_000 }, async () => {
    const dir = await tmp();
    const file = path.join(dir, "settings.json");
    await Promise.all(["a", "b", "c"].map((n) => writer(file, n, 40)));
    expect(Object.keys(JSON.parse(await readFile(file, "utf8")) as object)).toHaveLength(120);
    expect(await readdir(dir)).toEqual(["settings.json"]);
  });

  it("goes on at once after a process that died in the middle of a change", async () => {
    const dir = await tmp();
    const file = path.join(dir, "settings.json");
    const child = spawn(process.execPath, ["-e", ""]);
    await once(child, "close");
    await writeFile(lockOf(file), `${child.pid} ${os.hostname()} 11111111-1111-1111-1111-111111111111`);
    const started = performance.now();
    await Promise.all([add(file, "a"), add(file, "b")]);
    expect(performance.now() - started).toBeLessThan(2_000);
    expect(JSON.parse(await readFile(file, "utf8"))).toEqual({ a: true, b: true });
    expect(await readdir(dir)).toEqual(["settings.json"]);
  });

  it("goes on after a few seconds when the owner of the lock cannot be told", { timeout: 15_000 }, async () => {
    const dir = await tmp();
    const [cut, foreign] = [path.join(dir, "cut.json"), path.join(dir, "foreign.json")];
    await writeFile(lockOf(cut), "");
    await writeFile(lockOf(foreign), `${process.pid} another-computer 22222222-2222-2222-2222-222222222222`);
    await Promise.all([add(cut, "a"), add(foreign, "a")]);
    expect(await readdir(dir)).toEqual(["cut.json", "foreign.json"]);
  });
});
