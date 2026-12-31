import { mkdir, mkdtemp, readFile, stat, utimes, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { expect, it } from "vitest";
import { UploadStore } from "../src/server/uploads.js";

const exists = (p: string) => stat(p).then(() => true, () => false);
const root = async () => path.join(await mkdtemp(path.join(os.tmpdir(), "consilium-uploads-")), ".uploads");
const dead = JSON.stringify({ id: "33333333-3333-3333-3333-333333333333", pid: 2 ** 30, host: os.hostname() });

it("keeps the files of a server that still runs when another one starts in the same folder", async () => {
  const dir = await root();
  const first = new UploadStore(dir);
  const id = await first.create();
  await first.put(id, "a.md", Readable.from([Buffer.from("A")]));
  const second = new UploadStore(dir);
  await second.clean();
  const [file] = await first.entries(id);
  expect(await readFile(file!.path, "utf8")).toBe("A");

  await first.close();
  expect(await exists(file!.path)).toBe(false);
  expect(await exists(dir)).toBe(true);
});

it("removes what a server that is gone left, and old folders without an owner", async () => {
  const dir = await root();
  const [gone, old, fresh] = ["gone", "old", "fresh"].map((n) => path.join(dir, n)) as [string, string, string];
  for (const d of [gone, old, fresh]) await mkdir(d, { recursive: true });
  await writeFile(path.join(gone, "owner.json"), dead);
  const twoDaysAgo = new Date(Date.now() - 2 * 24 * 60 * 60_000);
  await utimes(old, twoDaysAgo, twoDaysAgo);
  await new UploadStore(dir).clean();
  expect(await Promise.all([gone, old, fresh].map(exists))).toEqual([false, false, true]);
});
