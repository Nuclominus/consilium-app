import { randomBytes } from "node:crypto";
import path from "node:path";
import type { Panel } from "../config/schema.js";
import { type MaterialOrigin, originOf } from "../materials/materials.js";
import { readJsonFile, updateJsonFile } from "../storage/json-file.js";
import type { Schedule } from "./schedule.js";

/** What a session of a series knows about its place in it. */
export interface SeriesRun {
  id: string;
  /** When it was planned; absent for the first run and for "run now". */
  due?: string;
  /** Why it started later than planned. */
  late?: "closed" | "limit";
  /** The report this one is compared with. */
  previous?: { id: string; at: string; report: string };
}

/** One question asked again on a schedule. */
export interface Series {
  id: string;
  createdAt: string;
  question: string;
  panel: Panel;
  scenario?: string;
  files: string[];
  urls: string[];
  /** Files without an original path (uploaded in a browser): the first session's own copies. */
  uploaded: { path: string; label: string }[];
  /** An outside agent named the files: the same limits hold for every run. Absent only in series of earlier versions. */
  noSecrets?: boolean;
  /** Sessions the person attached as context, besides the previous report. */
  previous: string[];
  space?: string;
  /** Spaces whose librarians pick the context while no run has an approved one. */
  contexts: string[];
  /** Project folders outside any space whose files the person gave to this question. */
  outside?: string[];
  demo?: boolean;
  schedule: Schedule;
  /** The next run is the first planned moment after this one. */
  nextAfter: string;
  /** A run whose time has come but which waits for a limit, or for another try. */
  waiting?: { due: string; until: string; reason: "limit" | "retry"; tries?: number };
  /** The last planned run that did not happen. */
  missed?: { due: string; reason: "limit" | "error"; error?: string };
  state: "active" | "paused" | "stopped";
}

export const newSeriesId = (): string => `series-${randomBytes(6).toString("hex")}`;

/** Series in one JSON file. */
export class SeriesStore {
  constructor(readonly file: string) {}

  async list(): Promise<Series[]> {
    const r = await readJsonFile(this.file);
    if (r.state === "failed") throw r.error;
    return r.state === "ok" ? seriesIn(r.data) : [];
  }

  async get(id: string): Promise<Series | null> {
    return (await this.list()).find((s) => s.id === id) ?? null;
  }

  add(s: Series): Promise<Series> {
    return this.change((all) => [...all, s]).then(() => s);
  }

  /** Changes the stored series, read again right before the write; null if it is gone. */
  async update(id: string, patch: (s: Series) => Series): Promise<Series | null> {
    let out: Series | null = null;
    await this.change((all) => all.map((s) => (s.id === id ? (out = patch(s)) : s)));
    return out;
  }

  private change(edit: (all: Series[]) => Series[]): Promise<void> {
    return updateJsonFile(this.file, (now) => ({ data: { ...now, series: edit(seriesIn(now)) }, result: undefined }));
  }
}

const seriesIn = (v: { series?: unknown }): Series[] => (Array.isArray(v.series) ? (v.series as Series[]) : []);

/**
 * Where a session's materials came from, so that the next run reads them again: original paths,
 * links, and the session's own copy for uploads. A folder comes back as the folder, not its files.
 */
export function materialInputs(dir: string, materials: { path: string; source: string; origin?: MaterialOrigin }[]): Pick<Series, "files" | "urls" | "uploaded" | "previous"> {
  const files = new Set<string>();
  const urls = new Set<string>();
  const uploaded = new Map<string, string>();
  const previous = new Set<string>();
  for (const m of materials) {
    const [, top, ...rest] = m.path.split(path.sep);
    const origin = originOf(m);
    if (!top || origin === "project") continue;
    if (origin === "previous") {
      previous.add(path.basename(m.path, ".md"));
      continue;
    }
    if (/^https?:\/\//i.test(m.source)) {
      urls.add(m.source);
      continue;
    }
    const inside = rest.join(path.sep);
    const base = inside && m.source.endsWith(path.sep + inside) ? m.source.slice(0, -inside.length - 1) : m.source;
    if (path.isAbsolute(base)) files.add(base);
    else uploaded.set(path.join(dir, "materials", top), base);
  }
  return { files: [...files], urls: [...urls], uploaded: [...uploaded].map(([p, label]) => ({ path: p, label })), previous: [...previous] };
}
