import { randomUUID } from "node:crypto";
import { chmod, copyFile, mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { processAlive } from "./process-alive.js";

/** Writes through a temporary file next to the target, so a crash leaves the old file or the new one, never half of it. */
export async function writeFileAtomic(file: string, text: string, mode?: number): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${randomUUID()}.tmp`;
  try {
    await writeFile(tmp, text, { flag: "wx", ...(mode !== undefined ? { mode } : {}) });
    await rename(tmp, file);
  } catch (e) {
    await rm(tmp, { force: true }).catch(() => {});
    throw e;
  }
}

export type JsonRead = { state: "ok"; data: Record<string, unknown> } | { state: "missing" } | { state: "damaged" } | { state: "failed"; error: unknown };

/** Reads a JSON object and tells a missing file from a damaged one and from one that could not be opened. */
export async function readJsonFile(file: string): Promise<JsonRead> {
  let raw: string;
  try {
    raw = await readFile(file, "utf8");
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? { state: "missing" } : { state: "failed", error };
  }
  try {
    const data: unknown = JSON.parse(raw);
    if (data && typeof data === "object" && !Array.isArray(data)) return { state: "ok", data: data as Record<string, unknown> };
  } catch {
    // Damaged, as below.
  }
  return { state: "damaged" };
}

const queues = new Map<string, Promise<unknown>>();

/** Runs the changes of one file one after another, those of other Consilium processes included, so none of them works from what another has just replaced. */
export function oneAtATime<T>(file: string, change: () => Promise<T>, makeFolder = false): Promise<T> {
  const key = path.resolve(file);
  const run = (queues.get(key) ?? Promise.resolve()).then(async () => {
    if (makeFolder) await mkdir(path.dirname(key), { recursive: true }).catch(() => {});
    return withLock(key, change);
  });
  const settled = run.then(
    () => {},
    () => {},
  );
  queues.set(key, settled);
  void settled.then(() => {
    if (queues.get(key) === settled) queues.delete(key);
  });
  return run;
}

/** How long the same lock may stand in the way: a change takes milliseconds, so its owner is gone or stuck. */
const LOCK_STALE_MS = 5_000;
const LOCK_POLL_MS = 10;
/** Ids of the locks this process holds. */
const held = new Set<string>();

async function withLock<T>(file: string, change: () => Promise<T>): Promise<T> {
  // Not ".lock": next to schedules.json that name belongs to the process that runs the schedules.
  const lock = `${file}.write-lock`;
  const id = `${process.pid} ${os.hostname()} ${randomUUID()}`;
  held.add(id);
  try {
    const locked = await takeLock(lock, id);
    try {
      return await change();
    } finally {
      if (locked && (await lockOwner(lock)) === id) await rm(lock, { force: true }).catch(() => {});
    }
  } finally {
    held.delete(id);
  }
}

/** False when no lock can be made here, as in a read-only or missing folder: the change itself then says what is wrong. */
async function takeLock(lock: string, id: string): Promise<boolean> {
  let seen: string | null = null;
  let since = 0;
  for (;;) {
    try {
      await writeFile(lock, id, { flag: "wx" });
      return true;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") return false;
    }
    const owner = await lockOwner(lock);
    if (owner === null) continue;
    if (owner !== seen) [seen, since] = [owner, performance.now()];
    // Measured by this process, not by the file's date: the clock may have been changed.
    if (ownerGone(owner) || performance.now() - since > LOCK_STALE_MS) await dropLock(lock, owner);
    await new Promise((r) => setTimeout(r, LOCK_POLL_MS * (0.5 + Math.random())));
  }
}

/** Only one process at a time may remove this very lock, or a second one could remove the lock that has just replaced it. */
async function dropLock(lock: string, owner: string): Promise<void> {
  const turn = `${lock}.${/[\w-]+$/.exec(owner)?.[0] ?? "damaged"}`;
  try {
    await writeFile(turn, "", { flag: "wx" });
  } catch {
    const age = Date.now() - (await stat(turn).then((s) => s.mtimeMs, () => Date.now()));
    if (Math.abs(age) > LOCK_STALE_MS) await rm(turn, { force: true }).catch(() => {});
    return;
  }
  try {
    if ((await lockOwner(lock)) === owner) await rm(lock, { force: true });
  } finally {
    await rm(turn, { force: true }).catch(() => {});
  }
}

const lockOwner = (lock: string): Promise<string | null> => readFile(lock, "utf8").catch(() => null);

function ownerGone(owner: string): boolean {
  const [pid, host, id] = owner.split(" ");
  if (!id || host !== os.hostname()) return false;
  return Number(pid) === process.pid ? !held.has(owner) : !processAlive(Number(pid));
}

/**
 * Changes a small JSON file. `edit` gets the current content ({} when there is none yet). A damaged
 * file is copied to `<file>.unreadable-<time>` first; one that cannot be opened is left alone and the
 * change fails.
 */
export function updateJsonFile<T>(file: string, edit: (data: Record<string, unknown>) => Promise<{ data: unknown; result: T }> | { data: unknown; result: T }, mode?: number): Promise<T> {
  return oneAtATime(file, async () => {
    const now = await readJsonFile(file);
    if (now.state === "failed") throw now.error;
    const { data, result } = await edit(now.state === "ok" ? now.data : {});
    if (now.state === "damaged") {
      const copy = `${file}.unreadable-${new Date().toISOString().replace(/[:.]/g, "-")}`;
      await copyFile(file, copy);
      if (mode !== undefined) await chmod(copy, mode);
    }
    await writeFileAtomic(file, JSON.stringify(data, null, 2) + "\n", mode);
    return result;
  }, true);
}
