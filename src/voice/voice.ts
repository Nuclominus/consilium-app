import { mkdir, readdir, rm, stat } from "node:fs/promises";
import path from "node:path";
import { readJsonFile, writeFileAtomic } from "../storage/json-file.js";
import { damagedFiles, downloadModel, DownloadFailed, type DownloadError, type Fetch } from "./download.js";
import { SpeechEngine } from "./engine.js";
import { keptFiles, modelSize, unavailable, VOICE_MODELS, type Unavailable, type VoiceModel, type VoiceModelId } from "./models.js";
import { hasSpeech, SAMPLE_RATE } from "./silence.js";
import { fixTerms, LISTEN_FOR, type OwnTerm } from "./terms.js";

export type VoiceModelState =
  | { state: "none" }
  | { state: "unavailable"; reason: Unavailable }
  | { state: "downloading"; bytes: number }
  | { state: "preparing" }
  | { state: "ready" }
  | { state: "failed"; reason: DownloadError | "start" };

export interface VoiceStatus {
  models: ({ id: VoiceModelId; size: number } & VoiceModelState)[];
  active: VoiceModelId | null;
  terms: OwnTerm[];
  /** Whisper's files, which this version of the app cannot use: they stay until the person deletes them. */
  retired: { bytes: number } | null;
}

export interface VoiceOptions {
  dir: string;
  helpersDir: string;
  mac: { version: string; arch: string };
  /** ~/Library/Caches: macOS keeps the model it prepared there, in a folder named after the helper. */
  caches?: string;
  fetch?: Fetch;
  onChange?: (status: VoiceStatus) => void;
  models?: Record<VoiceModelId, VoiceModel>;
  engine?: (helper: string, model: string) => Pick<SpeechEngine, "warmUp" | "transcribe" | "stop">;
}

type Engine = Pick<SpeechEngine, "warmUp" | "transcribe" | "stop">;

const IDS: VoiceModelId[] = ["parakeet", "tinyasr"];
const RETIRED = /^whisper-[0-9a-f]+(\.partial)?$/;
const RETIRED_HELPER = "consilium-whisper";
export const MAX_SECONDS = 300;
const PROGRESS_MS = 250;
const MAX_TERMS = 200;
const MAX_TERM_LENGTH = 100;
/** Why a download stops when the app quits: unlike a cancelled one, it goes on next time. */
const QUIT = new Error("the app quits");

export class Voice {
  private states = new Map<VoiceModelId, VoiceModelState>();
  private active: VoiceModelId | null = null;
  private terms: OwnTerm[] = [];
  private retired: VoiceStatus["retired"] = null;
  private downloads = new Map<VoiceModelId, { abort: AbortController; done: Promise<void> }>();
  private engines = new Map<VoiceModelId, Engine>();
  private lastProgress = 0;
  private readonly models: Record<VoiceModelId, VoiceModel>;
  private readonly loaded: Promise<void>;

  constructor(private readonly o: VoiceOptions) {
    this.models = o.models ?? VOICE_MODELS;
    this.loaded = this.load();
  }

  async status(): Promise<VoiceStatus> {
    await this.loaded;
    return this.now();
  }

  async download(id: VoiceModelId): Promise<void> {
    await this.loaded;
    const state = this.states.get(id)!.state;
    if ((state !== "none" && state !== "failed") || this.downloads.has(id)) return;
    const abort = new AbortController();
    const done = this.install(id, abort.signal).finally(() => this.downloads.delete(id));
    this.downloads.set(id, { abort, done });
    await done;
  }

  async cancel(id: VoiceModelId): Promise<void> {
    const running = this.downloads.get(id);
    running?.abort.abort();
    await running?.done;
  }

  async remove(id: VoiceModelId): Promise<void> {
    await this.loaded;
    await this.cancel(id);
    if (this.states.get(id)!.state === "unavailable") return;
    this.engines.get(id)?.stop();
    this.engines.delete(id);
    await rm(this.folder(id), { recursive: true, force: true });
    if (this.o.caches) await rm(path.join(this.o.caches, this.models[id].helper), { recursive: true, force: true });
    await rm(this.partial(id), { recursive: true, force: true });
    this.states.set(id, { state: "none" });
    if (this.active === id) await this.activate(IDS.find((x) => this.states.get(x)!.state === "ready") ?? null);
    this.changed();
  }

  async removeRetired(): Promise<void> {
    await this.loaded;
    for (const name of await this.retiredFolders()) await rm(path.join(this.o.dir, name), { recursive: true, force: true });
    if (this.o.caches) await rm(path.join(this.o.caches, RETIRED_HELPER), { recursive: true, force: true });
    this.retired = await this.findRetired();
    this.changed();
  }

  async choose(id: VoiceModelId): Promise<void> {
    await this.loaded;
    if (this.states.get(id)!.state !== "ready" || this.active === id) return;
    if (this.active) this.engines.get(this.active)?.stop();
    await this.activate(id);
    this.changed();
  }

  async setTerms(terms: unknown): Promise<void> {
    await this.loaded;
    this.terms = ownTerms(terms);
    await this.save();
    this.changed();
  }

  async warmUp(): Promise<void> {
    await this.loaded;
    const id = this.active;
    if (id) await this.whole(id, () => this.engine(id).warmUp());
  }

  async transcribe(samples: Float32Array, { search = false }: { search?: boolean } = {}): Promise<string> {
    await this.loaded;
    const id = this.active;
    if (!id) throw new Error("no speech model is on");
    if (samples.length > MAX_SECONDS * SAMPLE_RATE) throw new Error("the recording is too long");
    if (!hasSpeech(samples)) return "";
    const listenFor = id === "parakeet" ? [...this.terms.map((t) => t.term), ...LISTEN_FOR] : [];
    return tidy(await this.whole(id, () => this.engine(id).transcribe(samples, listenFor)), this.terms, search);
  }

  close(): void {
    for (const d of this.downloads.values()) d.abort.abort(QUIT);
    for (const e of this.engines.values()) e.stop();
  }

  private async load(): Promise<void> {
    await mkdir(this.o.dir, { recursive: true });
    for (const id of IDS) {
      const reason = unavailable(id, this.o.mac);
      this.states.set(id, reason ? { state: "unavailable", reason } : { state: (await this.installed(id)) ? "ready" : "none" });
    }
    await this.dropOldRevisions();
    this.retired = await this.findRetired();
    const saved = await readJsonFile(this.settingsFile);
    const id = IDS.find((x) => saved.state === "ok" && saved.data.active === x);
    const ready = IDS.filter((x) => this.states.get(x)!.state === "ready");
    this.terms = saved.state === "ok" ? ownTerms(saved.data.terms) : [];
    this.active = id && ready.includes(id) ? id : (ready[0] ?? null);
  }

  private async install(id: VoiceModelId, signal: AbortSignal): Promise<void> {
    try {
      if (!(await this.installed(id))) {
        this.set(id, { state: "downloading", bytes: 0 });
        await downloadModel({ files: this.models[id].files, partial: this.partial(id), target: this.folder(id), signal, fetch: this.o.fetch, onProgress: (bytes) => this.progress(id, bytes) });
      }
    } catch (e) {
      if (signal.aborted && signal.reason !== QUIT) await rm(this.partial(id), { recursive: true, force: true });
      return this.set(id, signal.aborted ? { state: "none" } : { state: "failed", reason: e instanceof DownloadFailed ? e.reason : "disk" });
    }
    this.set(id, { state: "preparing" });
    try {
      await this.engine(id).warmUp();
    } catch {
      if (signal.aborted) return this.set(id, { state: "ready" });
      return this.set(id, { state: "failed", reason: (await this.dropDamaged(id)) ? "damaged" : "start" });
    }
    this.states.set(id, { state: "ready" });
    if (!this.active) await this.activate(id);
    this.changed();
  }

  private async activate(id: VoiceModelId | null): Promise<void> {
    this.active = id;
    await this.save();
  }

  private async save(): Promise<void> {
    await writeFileAtomic(this.settingsFile, JSON.stringify({ active: this.active, terms: this.terms }) + "\n");
  }

  private engine(id: VoiceModelId): Engine {
    const known = this.engines.get(id);
    if (known) return known;
    const model = this.models[id];
    const paths = [path.join(this.o.helpersDir, model.helper), path.join(this.folder(id), model.entry)] as const;
    const engine = this.o.engine ? this.o.engine(...paths) : new SpeechEngine({ helper: paths[0], model: paths[1] });
    this.engines.set(id, engine);
    return engine;
  }

  /** The folder appears only after every checksum matched, so the sizes are enough here. */
  private async installed(id: VoiceModelId): Promise<boolean> {
    for (const f of keptFiles(this.models[id])) {
      if ((await stat(path.join(this.folder(id), f.path)).catch(() => null))?.size !== f.size) return false;
    }
    return true;
  }

  /** A model whose files went missing or bad after the download is offered for download again. */
  private async whole<T>(id: VoiceModelId, work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (e) {
      if (this.states.get(id)!.state === "ready" && (await this.dropDamaged(id)) && this.states.get(id)!.state === "ready") {
        this.engines.get(id)?.stop();
        this.engines.delete(id);
        this.states.set(id, { state: "none" });
        if (this.active === id) await this.activate(IDS.find((x) => this.states.get(x)!.state === "ready") ?? null);
        this.changed();
      }
      throw e;
    }
  }

  private async dropDamaged(id: VoiceModelId): Promise<boolean> {
    const bad = await damagedFiles(this.models[id].files, this.folder(id));
    for (const file of bad) await rm(file, { force: true });
    return bad.length > 0;
  }

  /** An update of the app may bring a newer model: the old one is not used any more. */
  private async dropOldRevisions(): Promise<void> {
    const keep = new Set(IDS.flatMap((id) => [this.folder(id), this.partial(id)]).map((p) => path.basename(p)));
    for (const name of await readdir(this.o.dir)) {
      if (/^(parakeet|tinyasr)-[0-9a-f]+(\.partial)?$/.test(name) && !keep.has(name)) await rm(path.join(this.o.dir, name), { recursive: true, force: true });
    }
  }

  private async retiredFolders(): Promise<string[]> {
    return (await readdir(this.o.dir)).filter((name) => RETIRED.test(name));
  }

  private async findRetired(): Promise<VoiceStatus["retired"]> {
    let bytes = 0;
    for (const name of await this.retiredFolders()) {
      const folder = path.join(this.o.dir, name);
      for (const file of await readdir(folder, { recursive: true })) {
        const s = await stat(path.join(folder, file)).catch(() => null);
        if (s?.isFile()) bytes += s.size;
      }
    }
    return bytes ? { bytes } : null;
  }

  private progress(id: VoiceModelId, bytes: number): void {
    this.states.set(id, { state: "downloading", bytes });
    if (Date.now() - this.lastProgress < PROGRESS_MS) return;
    this.lastProgress = Date.now();
    this.changed();
  }

  private set(id: VoiceModelId, state: VoiceModelState): void {
    this.states.set(id, state);
    this.changed();
  }

  private now(): VoiceStatus {
    return { active: this.active, terms: this.terms, retired: this.retired, models: IDS.map((id) => ({ id, size: modelSize(this.models[id]), ...this.states.get(id)! })) };
  }

  private changed(): void {
    this.o.onChange?.(this.now());
  }

  private get settingsFile(): string {
    return path.join(this.o.dir, "settings.json");
  }

  private folder(id: VoiceModelId): string {
    return path.join(this.o.dir, `${id}-${this.models[id].revision.slice(0, 12)}`);
  }

  private partial(id: VoiceModelId): string {
    return `${this.folder(id)}.partial`;
  }
}

function ownTerms(value: unknown): OwnTerm[] {
  if (!Array.isArray(value)) return [];
  const clean = (s: unknown) => (typeof s === "string" ? s.replace(/\s+/g, " ").trim().slice(0, MAX_TERM_LENGTH) : "");
  return value
    .map((t: Partial<OwnTerm> | null) => ({ term: clean(t?.term), heard: clean(t?.heard) }))
    .filter((t) => /[\p{L}\p{N}]/u.test(t.term))
    .slice(0, MAX_TERMS)
    .map(({ term, heard }) => (heard ? { term, heard } : { term }));
}

function tidy(heard: string, own: OwnTerm[], search: boolean): string {
  const text = fixTerms(heard.replace(/\s+/g, " ").trim(), own);
  if (!/[\p{L}\p{N}]/u.test(text)) return "";
  return search ? text.replace(/[.…]+$/, "") : text;
}
