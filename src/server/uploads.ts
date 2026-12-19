import { randomUUID } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, readdir, rm } from "node:fs/promises";
import path from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";

export const MAX_UPLOAD_BYTES = 50 * 1024 * 1024;
const MAX_FILES = 2000;
const ID_RE = /^[0-9a-f-]{36}$/;

export class UploadError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/**
 * Files the browser sends for a session that has not started yet. A browser cannot give the
 * server a path on disk, so it uploads the bytes: `<sessionsDir>/.uploads/<id>/<relative path>`.
 * Starting a session copies them into its materials and drops the upload.
 */
export class UploadStore {
  private readonly usage = new Map<string, { bytes: number; files: Map<string, number> }>();

  constructor(readonly root: string) {}

  /** Leftovers from an earlier run belong to sessions that never started. */
  async reset(): Promise<void> {
    await rm(this.root, { recursive: true, force: true });
  }

  async create(): Promise<string> {
    const id = randomUUID();
    await mkdir(path.join(this.root, id), { recursive: true });
    this.usage.set(id, { bytes: 0, files: new Map() });
    return id;
  }

  async put(id: string, rel: string, body: AsyncIterable<Buffer> | NodeJS.ReadableStream): Promise<number> {
    const u = this.get(id);
    const target = this.target(id, rel);
    const key = path.relative(path.join(this.root, id), target);
    const previous = u.files.get(key) ?? 0;
    if (!u.files.has(key) && u.files.size >= MAX_FILES) throw new UploadError(413, `too many files (max ${MAX_FILES})`);
    await mkdir(path.dirname(target), { recursive: true });
    let size = 0;
    const budget = MAX_UPLOAD_BYTES - (u.bytes - previous);
    const counter = new Transform({
      transform(chunk: Buffer, _enc, cb) {
        size += chunk.length;
        if (size > budget) cb(new UploadError(413, `context exceeds ${MAX_UPLOAD_BYTES / 1024 / 1024} MB`));
        else cb(null, chunk);
      },
    });
    try {
      await pipeline(body as NodeJS.ReadableStream, counter, createWriteStream(target));
    } catch (err) {
      await rm(target, { force: true });
      u.bytes -= previous;
      u.files.delete(key);
      throw err;
    }
    u.bytes += size - previous;
    u.files.set(key, size);
    return size;
  }

  /** Removes a file or a whole uploaded folder. */
  async remove(id: string, rel: string): Promise<void> {
    const u = this.get(id);
    const target = this.target(id, rel);
    const prefix = path.relative(path.join(this.root, id), target);
    for (const [k, size] of u.files) {
      if (k === prefix || k.startsWith(prefix + path.sep)) {
        u.bytes -= size;
        u.files.delete(k);
      }
    }
    await rm(target, { recursive: true, force: true });
  }

  /** Top-level files and folders of an upload, as materials input. */
  async entries(id: string): Promise<{ path: string; label: string }[]> {
    this.get(id);
    const dir = path.join(this.root, id);
    const names = (await readdir(dir)).sort();
    return names.map((name) => ({ path: path.join(dir, name), label: name }));
  }

  async discard(id: string): Promise<void> {
    this.usage.delete(id);
    await rm(path.join(this.root, id), { recursive: true, force: true });
  }

  private get(id: string) {
    const u = ID_RE.test(id) ? this.usage.get(id) : undefined;
    if (!u) throw new UploadError(404, "unknown upload");
    return u;
  }

  private target(id: string, rel: string): string {
    const parts = rel.split(/[\\/]+/).filter(Boolean);
    if (parts.length === 0 || parts.some((p) => p === "." || p === ".." || p.length > 255) || rel.length > 1024) {
      throw new UploadError(400, "bad file path");
    }
    const base = path.join(this.root, id);
    const target = path.join(base, ...parts);
    if (!target.startsWith(base + path.sep)) throw new UploadError(400, "bad file path");
    return target;
  }
}
