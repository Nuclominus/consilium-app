import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import type { SessionRecord } from "../session/store.js";
import { oneAtATime, readJsonFile, writeFileAtomic } from "../storage/json-file.js";
import type { SessionSummary } from "./session-types.js";
import { summaryOf } from "./session-view.js";

/** In the sessions folder; safe to delete, the next list builds it again. */
export const INDEX_FILE = ".sessions-index.json";

/** Raise it whenever summaryOf returns something else for the same transcript, or old rows stay in the list. */
export const INDEX_VERSION = 2;

/** Transcripts reach megabytes each: reading them all at once would hold every one in memory. */
const READS_AT_ONCE = 8;

interface Entry {
  /** Identity of the transcript file the summary was made from. */
  file: string;
  summary: SessionSummary;
}

/**
 * Summaries of saved sessions, so the list does not read every transcript. The transcripts stay the
 * source of truth: a summary counts only while its transcript is the very same file, whoever changed it.
 */
export class SessionIndex {
  private dir?: string;
  private entries = new Map<string, Entry>();
  private loading: Promise<void> = Promise.resolve();
  private readonly reading = new Map<string, Promise<SessionSummary | null>>();
  private active = 0;
  private readonly waiting: (() => void)[] = [];

  /** The summaries of those `ids` that have a readable transcript in `dir`. */
  async summaries(dir: string, ids: string[]): Promise<Map<string, SessionSummary>> {
    if (this.dir !== dir) {
      this.dir = dir;
      this.entries = new Map();
      this.loading = this.load(dir, this.entries);
    }
    await this.loading;
    const entries = this.entries;
    const out = new Map<string, SessionSummary>();
    let changed = false;
    await Promise.all(
      ids.map(async (id) => {
        const file = await identity(path.join(dir, id, "transcript.json"));
        const known = entries.get(id);
        let summary = file !== null && known?.file === file ? known.summary : null;
        if (file !== null && !summary) {
          summary = await this.fresh(dir, id, file);
          if (summary) {
            entries.set(id, { file, summary });
            changed = true;
          }
        }
        if (summary) out.set(id, { ...summary, hasReport: summary.hasReport && (await isFile(path.join(dir, id, "report.md"))) });
        else if (known && entries.get(id) === known) {
          entries.delete(id);
          changed = true;
        }
      }),
    );
    const present = new Set(ids);
    for (const id of entries.keys()) {
      if (present.has(id)) continue;
      entries.delete(id);
      changed = true;
    }
    if (changed) await this.save(dir, entries);
    return out;
  }

  /** Reads a transcript once for all lists that ask for this version of it at the same time. */
  private fresh(dir: string, id: string, file: string): Promise<SessionSummary | null> {
    const key = `${path.join(dir, id)} ${file}`;
    let job = this.reading.get(key);
    if (!job) {
      job = this.limited(async () => {
        try {
          return summaryOf(id, JSON.parse(await readFile(path.join(dir, id, "transcript.json"), "utf8")) as SessionRecord, true);
        } catch {
          return null;
        }
      }).finally(() => this.reading.delete(key));
      this.reading.set(key, job);
    }
    return job;
  }

  private async limited<T>(job: () => Promise<T>): Promise<T> {
    if (this.active >= READS_AT_ONCE) await new Promise<void>((go) => this.waiting.push(go));
    else this.active++;
    try {
      return await job();
    } finally {
      const next = this.waiting.shift();
      if (next) next();
      else this.active--;
    }
  }

  private async load(dir: string, into: Map<string, Entry>): Promise<void> {
    const saved = await readJsonFile(path.join(dir, INDEX_FILE));
    if (saved.state !== "ok" || saved.data.version !== INDEX_VERSION) return;
    const rows = saved.data.sessions;
    if (!rows || typeof rows !== "object") return;
    for (const [id, row] of Object.entries(rows)) if (isEntry(id, row)) into.set(id, row);
  }

  /** Other processes write the file too. The last one wins, and rows it did not have are read again. */
  private save(dir: string, entries: Map<string, Entry>): Promise<void> {
    const file = path.join(dir, INDEX_FILE);
    return oneAtATime(file, () => writeFileAtomic(file, JSON.stringify({ version: INDEX_VERSION, sessions: Object.fromEntries(entries) }))).catch(() => {
      // A folder that cannot be written to only makes the next start slower.
    });
  }
}

/** Atomic writes give a new inode and edits in place a new time, so any change shows. */
export async function identity(file: string): Promise<string | null> {
  const s = await stat(file, { bigint: true }).catch(() => null);
  return s?.isFile() ? [s.ino, s.size, s.mtimeNs, s.ctimeNs].join(":") : null;
}

const isFile = (file: string): Promise<boolean> =>
  stat(file).then(
    (s) => s.isFile(),
    () => false,
  );

function isEntry(id: string, row: unknown): row is Entry {
  const e = row as Entry | null;
  const s = e?.summary;
  return typeof e?.file === "string" && !!s && s.id === id && typeof s.question === "string" && typeof s.panelName === "string" && typeof s.status === "string" && typeof s.startedAt === "string" && typeof s.hasReport === "boolean";
}
