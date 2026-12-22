import { lstat, readdir, readFile } from "node:fs/promises";
import path from "node:path";
import type { Writable } from "node:stream";
import { crc32, deflateRawSync } from "node:zlib";

/** One file to put into an archive: its path inside the archive ("a/b.md") and on disk. */
export interface ZipEntry {
  name: string;
  file: string;
  /** Written instead of the file's own content. */
  text?: string;
}

/** Finder and macOS write these next to real files; they are not part of a session. */
const SKIPPED = new Set([".DS_Store"]);

/**
 * Every regular file under `dir`, named `<prefix>/<relative path>` with forward slashes.
 * Symbolic links are skipped, so an archive never reaches outside the folder.
 */
export async function folderEntries(dir: string, prefix: string): Promise<ZipEntry[]> {
  const out: ZipEntry[] = [];
  const walk = async (abs: string, rel: string): Promise<void> => {
    const items = await readdir(abs, { withFileTypes: true });
    items.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const it of items) {
      if (SKIPPED.has(it.name)) continue;
      const childAbs = path.join(abs, it.name);
      const childRel = rel ? `${rel}/${it.name}` : it.name;
      if (it.isDirectory()) await walk(childAbs, childRel);
      else if (it.isFile()) out.push({ name: `${prefix}/${childRel}`, file: childAbs });
    }
  };
  await walk(dir, "");
  return out;
}

/** The plain ZIP format (no ZIP64) stops at 4 GiB per file and in total, and at 65535 entries. */
const LIMIT = 0xffffffff;
const MAX_ENTRIES = 0xffff;

export class ZipTooLargeError extends Error {}

/** MS-DOS date and time, as ZIP headers keep them (local time, two-second steps). */
function dosTime(d: Date): { time: number; date: number } {
  const year = Math.max(1980, d.getFullYear());
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1),
    date: ((year - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  };
}

/** Bit 11: file names are UTF-8, so Cyrillic names open correctly in Finder and Windows. */
const FLAG_UTF8 = 0x0800;
const STORED = 0;
const DEFLATED = 8;

/**
 * Writes a ZIP archive of `entries` to `out`, one file at a time, so only one file is in memory.
 * Files that shrink are deflated, the rest are stored as they are. Resolves when all is written.
 */
export async function writeZip(entries: ZipEntry[], out: Writable): Promise<void> {
  if (entries.length > MAX_ENTRIES) throw new ZipTooLargeError("too many files for a ZIP archive");
  const central: Buffer[] = [];
  let offset = 0;
  const write = (chunk: Buffer): Promise<void> =>
    new Promise((resolve, reject) => {
      offset += chunk.length;
      if (out.write(chunk)) resolve();
      else {
        const onDrain = () => {
          out.off("error", onError);
          resolve();
        };
        const onError = (e: Error) => {
          out.off("drain", onDrain);
          reject(e);
        };
        out.once("drain", onDrain);
        out.once("error", onError);
      }
    });

  for (const entry of entries) {
    const info = await lstat(entry.file);
    if (!info.isFile()) continue;
    const data = entry.text === undefined ? await readFile(entry.file) : Buffer.from(entry.text, "utf8");
    const packed = deflateRawSync(data);
    const method = packed.length < data.length ? DEFLATED : STORED;
    const body = method === DEFLATED ? packed : data;
    if (data.length > LIMIT || offset + body.length > LIMIT) throw new ZipTooLargeError("the folder is too large for a ZIP archive");
    const name = Buffer.from(entry.name, "utf8");
    const crc = crc32(data);
    const { time, date } = dosTime(info.mtime);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4); // version needed: 2.0
    local.writeUInt16LE(FLAG_UTF8, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(date, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);

    const head = Buffer.alloc(46);
    head.writeUInt32LE(0x02014b50, 0);
    head.writeUInt16LE((3 << 8) | 20, 4); // made by: Unix, ZIP 2.0
    head.writeUInt16LE(20, 6);
    head.writeUInt16LE(FLAG_UTF8, 8);
    head.writeUInt16LE(method, 10);
    head.writeUInt16LE(time, 12);
    head.writeUInt16LE(date, 14);
    head.writeUInt32LE(crc, 16);
    head.writeUInt32LE(body.length, 20);
    head.writeUInt32LE(data.length, 24);
    head.writeUInt16LE(name.length, 28);
    // Extra field, comment, disk number, internal attributes: all zero.
    head.writeUInt32LE((0o100644 << 16) >>> 0, 38); // external attributes: a regular file, rw-r--r--
    head.writeUInt32LE(offset, 42);
    central.push(head, name);

    await write(Buffer.concat([local, name]));
    await write(body);
  }

  const start = offset;
  const dir = Buffer.concat(central);
  const count = central.length / 2;
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(count, 8);
  end.writeUInt16LE(count, 10);
  end.writeUInt32LE(dir.length, 12);
  end.writeUInt32LE(start, 16);
  await write(dir);
  await write(end);
}
