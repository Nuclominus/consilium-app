import { randomUUID } from "node:crypto";
import { readFile, rename, rm, stat, utimes, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

/** owner.json in a session's folder: the process that runs it now. Its modification time is the heartbeat. */
export const OWNER_FILE = "owner.json";

export const OWNER_TIMING = {
  beatMs: 5_000,
  /** A heartbeat this recent needs no further check. */
  freshMs: 30_000,
  /** How long to watch for a new heartbeat when the last one is old. */
  probeTicks: 15,
  probeTickMs: 1_000,
};

/** A takeover that did not finish in this time was cut short by a crash. */
const TAKEOVER_STALE_MS = 60_000;

interface Owner {
  id: string;
  pid: number;
  host: string;
}

export interface Claim {
  release(): Promise<void>;
}

/** Ids of the claims this process holds. */
const held = new Set<string>();

/** Marks the session as run by this process; null when another run of it is going on. */
export async function claimSession(dir: string): Promise<Claim | null> {
  const file = path.join(dir, OWNER_FILE);
  const me: Owner = { id: randomUUID(), pid: process.pid, host: os.hostname() };
  for (let attempt = 0; attempt < 3; attempt++) {
    held.add(me.id);
    try {
      await writeFile(file, JSON.stringify(me), { flag: "wx" });
      return hold(file, me);
    } catch (e) {
      held.delete(me.id);
      // A folder that cannot be written to must not stop the consilium: it runs without a mark, as checkpoints do.
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") return { release: async () => {} };
    }
    const current = await readOwner(file);
    if (!current) continue;
    if (await isActive(file, current, true)) return null;
    // Only one process may replace this very owner, or two could both see it as gone and run the session.
    const turn = `${file}.${current.id}`;
    try {
      await writeFile(turn, "", { flag: "wx" });
    } catch {
      const age = Date.now() - (await stat(turn).then((s) => s.mtimeMs, () => Date.now()));
      if (age < TAKEOVER_STALE_MS) return null;
      await rm(turn, { force: true });
      continue;
    }
    try {
      if ((await readOwner(file))?.id !== current.id) return null;
      const tmp = `${file}.${me.id}.tmp`;
      await writeFile(tmp, JSON.stringify(me));
      held.add(me.id);
      await rename(tmp, file);
      return hold(file, me);
    } finally {
      await rm(turn, { force: true });
    }
  }
  return null;
}

/**
 * Whether some process runs the session now. While an old heartbeat is still being checked the
 * answer is yes; `wait` waits for the check instead.
 */
export async function isOwned(dir: string, wait = false): Promise<boolean> {
  const file = path.join(dir, OWNER_FILE);
  const owner = await readOwner(file);
  return !!owner && isActive(file, owner, wait);
}

function hold(file: string, me: Owner): Claim {
  const beat = setInterval(() => void utimes(file, new Date(), new Date()).catch(() => {}), OWNER_TIMING.beatMs);
  beat.unref();
  return {
    release: async () => {
      clearInterval(beat);
      if ((await readOwner(file))?.id === me.id) await rm(file, { force: true }).catch(() => {});
      held.delete(me.id);
    },
  };
}

async function readOwner(file: string): Promise<Owner | null> {
  try {
    const o = JSON.parse(await readFile(file, "utf8")) as Owner;
    if (typeof o.id === "string" && /^[\w-]+$/.test(o.id)) return o;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
  }
  // Caught half-written, or damaged: only its heartbeat can tell.
  return { id: "unreadable", pid: 0, host: "" };
}

/** Checks of old heartbeats that go on now, and the owners found gone (with the heartbeat they were left at). */
const probes = new Map<string, Promise<boolean>>();
const gone = new Map<string, number>();

async function isActive(file: string, owner: Owner, wait: boolean): Promise<boolean> {
  if (held.has(owner.id)) return true;
  if (owner.host === os.hostname() && (owner.pid === process.pid || !processAlive(owner.pid))) return false;
  const at = await heartbeat(file);
  if (at === null) return false;
  if (Math.abs(Date.now() - at) < OWNER_TIMING.freshMs) return true;
  const key = `${file} ${owner.id}`;
  if (gone.get(key) === at) return false;
  let probe = probes.get(key);
  if (!probe) {
    probe = stillBeats(file, at).then((alive) => {
      if (!alive) gone.set(key, at);
      return alive;
    });
    probes.set(key, probe);
    void probe.finally(() => probes.delete(key));
  }
  return wait ? probe : true;
}

/**
 * An old heartbeat has two causes: the process died and its pid went to another program, or the
 * computer slept and the owner has not run yet since. Counting short ticks, not clock time, gives
 * an owner that just woke up the time to beat again.
 */
async function stillBeats(file: string, last: number): Promise<boolean> {
  for (let i = 0; i < OWNER_TIMING.probeTicks; i++) {
    await new Promise((r) => setTimeout(r, OWNER_TIMING.probeTickMs));
    const at = await heartbeat(file);
    if (at === null) return false;
    if (at !== last) return true;
  }
  return false;
}

const heartbeat = (file: string): Promise<number | null> => stat(file).then((s) => s.mtimeMs, () => null);

function processAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}
