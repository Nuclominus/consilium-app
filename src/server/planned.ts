import { randomUUID } from "node:crypto";
import { cp, readdir, rename, rm } from "node:fs/promises";
import path from "node:path";
import type { z } from "zod";
import { readJsonFile, writeFileAtomic } from "../storage/json-file.js";
import { HttpError } from "./http.js";
import type { NewSessionSchema } from "./schemas.js";

const TICK_MS = 30_000;
/** Weekly limits reset within a week; anything later is a mistake. */
const MAX_AHEAD_MS = 8 * 24 * 60 * 60_000;
const ID_RE = /^[0-9a-f-]{36}$/;

export type LaunchRequest = z.infer<typeof NewSessionSchema>;
type Kept = { path: string; label: string }[];

export interface PlannedLaunch {
  id: string;
  at: string;
  request: LaunchRequest;
  /** Copies of the files the browser uploaded: the uploads themselves do not outlive the server. */
  uploaded?: Kept;
  /** Why it could not start; it stays in the list until the person removes it. */
  error?: string;
}

export type PlannedView = Pick<PlannedLaunch, "id" | "at" | "error"> & { question: string };

const viewOf = ({ id, at, request, error }: PlannedLaunch): PlannedView => ({ id, at, question: request.question, ...(error ? { error } : {}) });

/** One file per launch, apart from the series: the release build shares the schedules file and does not know such a schedule. */
export class PlannedLaunches {
  private timer: NodeJS.Timeout | null = null;
  private ticking: Promise<void> | null = null;
  private readonly startedListeners = new Set<(sessionId: string) => void>();
  private readonly failedListeners = new Set<(p: PlannedView) => void>();

  constructor(
    private readonly opts: {
      dir: string;
      launch: (request: LaunchRequest, uploaded?: Kept) => Promise<string>;
      uploads: (id: string) => Promise<Kept>;
      now?: () => number;
    },
  ) {}

  private now(): number {
    return this.opts.now?.() ?? Date.now();
  }

  onStarted(listener: (sessionId: string) => void): void {
    this.startedListeners.add(listener);
  }

  onFailed(listener: (p: PlannedView) => void): void {
    this.failedListeners.add(listener);
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.tick(), TICK_MS);
    this.timer.unref();
    void this.recover().then(() => this.tick());
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  async hasActive(): Promise<boolean> {
    return (await this.all()).some((p) => !p.error);
  }

  async list(): Promise<PlannedView[]> {
    return (await this.all()).map(viewOf);
  }

  async add(at: string, { upload, ...request }: LaunchRequest): Promise<PlannedView> {
    const wait = Date.parse(at) - this.now();
    if (!(wait > 0 && wait <= MAX_AHEAD_MS)) throw new HttpError(400, "the start must be in the future, at most 8 days ahead");
    // Drafts live in memory for an hour.
    if (request.context) throw new HttpError(400, "a reviewed context cannot wait; mention the space instead");
    const id = randomUUID();
    const files = upload ? await this.opts.uploads(upload) : [];
    const uploaded = files.map((f, i) => ({ path: path.join(this.filesDir(id), String(i), path.basename(f.path)), label: f.label }));
    try {
      for (const [i, f] of files.entries()) await cp(f.path, uploaded[i]!.path, { recursive: true });
      const p: PlannedLaunch = { id, at: new Date(at).toISOString(), request, ...(uploaded.length ? { uploaded } : {}) };
      await this.save(p);
      return viewOf(p);
    } catch (e) {
      await rm(this.filesDir(id), { recursive: true, force: true });
      throw e;
    }
  }

  async cancel(id: string): Promise<boolean> {
    if (!ID_RE.test(id) || !(await this.claim(id))) return false;
    await this.drop(id);
    return true;
  }

  /** Starts what is due; calls while one is in progress share it. */
  tick(): Promise<void> {
    this.ticking ??= this.check()
      .catch((e: unknown) => console.error("consilium planned launches:", e))
      .finally(() => (this.ticking = null));
    return this.ticking;
  }

  private async check(): Promise<void> {
    for (const p of await this.all()) {
      if (p.error || Date.parse(p.at) > this.now() || !(await this.claim(p.id))) continue;
      let session: string;
      try {
        session = await this.opts.launch(p.request, p.uploaded);
      } catch (e) {
        await this.fail(p, e instanceof Error ? e.message : String(e));
        continue;
      }
      await this.drop(p.id);
      for (const l of this.startedListeners) l(session);
    }
  }

  private async fail(p: PlannedLaunch, error: string): Promise<void> {
    const failed = { ...p, error };
    await this.save(failed);
    await rm(this.claimed(p.id), { force: true });
    for (const l of this.failedListeners) l(viewOf(failed));
  }

  /** The app closed in the middle of a launch: starting it again could spend the limits twice, so the person decides. */
  private async recover(): Promise<void> {
    for (const name of await readdir(this.opts.dir).catch(() => [])) {
      if (!name.endsWith(".starting")) continue;
      const r = await readJsonFile(path.join(this.opts.dir, name));
      if (r.state === "ok" && isPlanned(r.data)) await this.fail(r.data, "Consilium closed while it was starting");
    }
  }

  private async all(): Promise<PlannedLaunch[]> {
    const names = (await readdir(this.opts.dir).catch(() => [])).filter((n) => n.endsWith(".json"));
    const read = await Promise.all(names.map((n) => readJsonFile(path.join(this.opts.dir, n))));
    return read.flatMap((r) => (r.state === "ok" && isPlanned(r.data) ? [r.data] : [])).sort((a, b) => a.at.localeCompare(b.at));
  }

  private save(p: PlannedLaunch): Promise<void> {
    return writeFileAtomic(this.file(p.id), JSON.stringify(p, null, 2));
  }

  /** Only one caller, in any process, can rename the file: the launch starts once or is cancelled. */
  private claim(id: string): Promise<boolean> {
    return rename(this.file(id), this.claimed(id)).then(
      () => true,
      () => false,
    );
  }

  private async drop(id: string): Promise<void> {
    await rm(this.claimed(id), { force: true });
    await rm(this.filesDir(id), { recursive: true, force: true });
  }

  private file(id: string): string {
    return path.join(this.opts.dir, `${id}.json`);
  }

  private claimed(id: string): string {
    return path.join(this.opts.dir, `${id}.starting`);
  }

  private filesDir(id: string): string {
    return path.join(this.opts.dir, `${id}.files`);
  }
}

function isPlanned(v: unknown): v is PlannedLaunch {
  const p = v as Partial<PlannedLaunch> | null;
  return !!p && typeof p.id === "string" && ID_RE.test(p.id) && typeof p.at === "string" && typeof p.request?.question === "string";
}
