import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { inflateRawSync } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import { folderEntries, writeZip } from "../src/server/zip.js";

/** Reads a ZIP back through its central directory: name -> contents. */
function unzip(buf: Buffer): Map<string, string> {
  const end = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const count = buf.readUInt16LE(end + 10);
  let at = buf.readUInt32LE(end + 16);
  const out = new Map<string, string>();
  for (let i = 0; i < count; i++) {
    expect(buf.readUInt32LE(at)).toBe(0x02014b50);
    expect(buf.readUInt16LE(at + 8) & 0x0800).toBe(0x0800);
    const method = buf.readUInt16LE(at + 10);
    const size = buf.readUInt32LE(at + 20);
    const nameLen = buf.readUInt16LE(at + 28);
    const local = buf.readUInt32LE(at + 42);
    const name = buf.subarray(at + 46, at + 46 + nameLen).toString("utf8");
    const dataAt = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const body = buf.subarray(dataAt, dataAt + size);
    out.set(name, (method === 8 ? inflateRawSync(body) : body).toString("utf8"));
    at += 46 + nameLen + buf.readUInt16LE(at + 30) + buf.readUInt16LE(at + 32);
  }
  return out;
}

describe("session .zip export", () => {
  let dir = "";
  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  it("packs every file of the folder under its name, with UTF-8 names, and skips links", async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), "consilium-zip-"));
    const root = path.join(dir, "session");
    await mkdir(path.join(root, "materials", "нотатки"), { recursive: true });
    await mkdir(path.join(root, "research"));
    await writeFile(path.join(root, "transcript.json"), JSON.stringify({ q: "x".repeat(2000) }));
    await writeFile(path.join(root, "report.md"), "# Звіт\n");
    await writeFile(path.join(root, "materials", "нотатки", "план.txt"), "a");
    await writeFile(path.join(root, "research", "analyst.md"), "dossier");
    await writeFile(path.join(root, ".DS_Store"), "junk");
    await writeFile(path.join(dir, "secret.txt"), "outside");
    await symlink(path.join(dir, "secret.txt"), path.join(root, "materials", "link.txt"));

    const entries = await folderEntries(root, "2026-12-18-test");
    const sink = new PassThrough();
    const chunks: Buffer[] = [];
    sink.on("data", (c: Buffer) => chunks.push(c));
    await writeZip(entries, sink);
    const files = unzip(Buffer.concat(chunks));

    expect([...files.keys()]).toEqual([
      "2026-12-18-test/materials/нотатки/план.txt",
      "2026-12-18-test/report.md",
      "2026-12-18-test/research/analyst.md",
      "2026-12-18-test/transcript.json",
    ]);
    expect(files.get("2026-12-18-test/report.md")).toBe("# Звіт\n");
    expect(files.get("2026-12-18-test/transcript.json")).toContain("x".repeat(2000));
  });
});
