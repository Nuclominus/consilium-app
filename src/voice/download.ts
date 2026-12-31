import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, open, rename, rm, stat, statfs } from "node:fs/promises";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { createGunzip } from "node:zlib";
import type { ModelFile } from "./models.js";

export type DownloadError = "network" | "space" | "damaged" | "disk";

export class DownloadFailed extends Error {
  constructor(
    readonly reason: DownloadError,
    message: string,
  ) {
    super(message);
  }
}

export type Fetch = (url: string, init: { headers: Record<string, string>; signal: AbortSignal }) => Promise<Response>;

export interface DownloadOptions {
  files: ModelFile[];
  partial: string;
  target: string;
  signal: AbortSignal;
  onProgress: (bytes: number) => void;
  fetch?: Fetch;
  freeBytes?: (dir: string) => Promise<number>;
}

/** Room left on the disk besides the model itself: macOS keeps a compiled copy of a part of it. */
const SPARE_BYTES = 300_000_000;
const STALL_MS = 30_000;

const sizeOf = async (file: string): Promise<number> => (await stat(file).catch(() => null))?.size ?? 0;
const free = async (dir: string): Promise<number> => {
  const s = await statfs(dir);
  return s.bavail * s.bsize;
};

export async function downloadModel(o: DownloadOptions): Promise<void> {
  try {
    await mkdir(o.partial, { recursive: true });
    const total = o.files.reduce((sum, f) => sum + f.size, 0);
    let done = 0;
    for (const f of o.files) done += Math.min(f.size, await sizeOf(path.join(o.partial, f.path)));
    if ((await (o.freeBytes ?? free)(o.partial)) < total - done + SPARE_BYTES) throw new DownloadFailed("space", "not enough disk space");
    let before = 0;
    for (const f of o.files) {
      await downloadFile(f, path.join(o.partial, f.path), o, (bytes) => o.onProgress(before + bytes));
      before += f.size;
    }
    for (const f of o.files) await unpack(f, o);
    for (const f of o.files) if (f.unpacked) await rm(path.join(o.partial, f.path));
    o.signal.throwIfAborted();
    await rm(o.target, { recursive: true, force: true });
    await mkdir(path.dirname(o.target), { recursive: true });
    await rename(o.partial, o.target);
  } catch (e) {
    if (e instanceof DownloadFailed || o.signal.aborted) throw e;
    const code = (e as NodeJS.ErrnoException).code;
    throw new DownloadFailed(code === "ENOSPC" ? "space" : "disk", e instanceof Error ? e.message : String(e));
  }
}

async function unpack(f: ModelFile, o: DownloadOptions): Promise<void> {
  if (!f.unpacked) return;
  const to = path.join(o.partial, f.unpacked.path);
  await pipeline(createReadStream(path.join(o.partial, f.path)), createGunzip(), createWriteStream(to), { signal: o.signal });
  if ((await sizeOf(to)) !== f.unpacked.size) throw new DownloadFailed("damaged", `${f.unpacked.path} has an unexpected size`);
}

/** Files that are missing or bad. The checksum is that of the .gz, so an unpacked file is known only by its size. */
export async function damagedFiles(files: ModelFile[], dir: string): Promise<string[]> {
  const bad: string[] = [];
  for (const f of files) {
    if (f.unpacked) {
      const file = path.join(dir, f.unpacked.path);
      if ((await sizeOf(file)) !== f.unpacked.size) bad.push(file);
      continue;
    }
    const file = path.join(dir, f.path);
    const hash = createHash("sha256");
    try {
      for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
      if (hash.digest("hex") !== f.sha256) bad.push(file);
    } catch {
      bad.push(file);
    }
  }
  return bad;
}

async function downloadFile(f: ModelFile, to: string, o: DownloadOptions, onBytes: (bytes: number) => void): Promise<void> {
  await mkdir(path.dirname(to), { recursive: true });
  let have = await sizeOf(to);
  if (have > f.size) {
    await rm(to);
    have = 0;
  }
  let hash = createHash("sha256");
  if (have) for await (const chunk of createReadStream(to, { signal: o.signal })) hash.update(chunk as Buffer);
  onBytes(have);
  if (have < f.size) {
    let received = await receive(f, to, have, hash, o, onBytes);
    if (received === null) {
      hash = createHash("sha256");
      received = await receive(f, to, 0, hash, o, onBytes);
    }
    have = received ?? 0;
  }
  if (have !== f.size || hash.digest("hex") !== f.sha256) {
    await rm(to, { force: true });
    throw new DownloadFailed("damaged", `${f.path} does not match its checksum`);
  }
}

/** The size of the file afterwards, or null when the server cannot go on from `start`. */
async function receive(f: ModelFile, to: string, start: number, hash: ReturnType<typeof createHash>, o: DownloadOptions, onBytes: (bytes: number) => void): Promise<number | null> {
  const stall = new AbortController();
  let timer = setTimeout(() => stall.abort(), STALL_MS);
  const alive = () => {
    clearTimeout(timer);
    timer = setTimeout(() => stall.abort(), STALL_MS);
  };
  const network = (e: unknown): never => {
    o.signal.throwIfAborted();
    throw new DownloadFailed("network", e instanceof Error ? e.message : String(e));
  };
  try {
    const res = await (o.fetch ?? fetch)(f.url, { headers: start ? { Range: `bytes=${start}-` } : {}, signal: AbortSignal.any([o.signal, stall.signal]) }).catch(network);
    if (!res.ok || !res.body || (res.url && !res.url.startsWith("https:"))) throw new DownloadFailed("network", `HTTP ${res.status}`);
    if (start > 0 && res.status !== 206) {
      await res.body.cancel();
      return null;
    }
    let have = start;
    const file = await open(to, start ? "a" : "w");
    const reader = res.body.getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read().catch(network);
        if (done) return have;
        alive();
        have += value.length;
        if (have > f.size) throw new DownloadFailed("damaged", `${f.path} is larger than expected`);
        hash.update(value);
        await file.appendFile(value);
        onBytes(have);
      }
    } finally {
      await file.close();
      void reader.cancel().catch(() => {});
    }
  } finally {
    clearTimeout(timer);
  }
}
