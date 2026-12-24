import { randomUUID } from "node:crypto";
import { chmod, copyFile, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";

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

/** Runs the changes of one file one after another, so none of them works from what another has just replaced. */
export function oneAtATime<T>(file: string, change: () => Promise<T>): Promise<T> {
  const key = path.resolve(file);
  const run = (queues.get(key) ?? Promise.resolve()).then(change);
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
  });
}
