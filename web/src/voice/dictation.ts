import { useEffect, useState } from "preact/hooks";
import { host, type VoiceHost } from "../host.js";
import { caretOf, type Caret } from "./insert.js";
import { startPreview } from "./preview.js";
import { record, SAMPLE_RATE, type Recording, type RecordingEvents } from "./recorder.js";

export type DictationNote = "inserted" | "off" | "busy" | "denied" | "allowed" | "no-microphone" | "nothing-heard" | "failed";

export interface DictationState {
  phase: "idle" | "starting" | "recording" | "recognizing";
  field: HTMLElement | null;
  held: boolean;
  level: number;
  since: number;
  note: DictationNote | null;
}

interface Tools {
  voice: Pick<VoiceHost, "begin" | "transcribe" | "end"> | undefined;
  record: (events: RecordingEvents) => Promise<Recording>;
  caretOf: (field: HTMLElement) => Caret;
}

/** Below MAX_SECONDS in src/voice/voice.ts. */
const MAX_MS = 290_000;
/** Shorter than any word: the key was held by accident. */
const MIN_SAMPLES = SAMPLE_RATE * 0.3;
const IDLE: DictationState = { phase: "idle", field: null, held: false, level: 0, since: 0, note: null };

export const isSearch = (field: HTMLElement): boolean => field.dataset.voice === "search";

export class Dictation {
  state: DictationState = IDLE;
  /** Grows with every start and cancel, so a late answer of an earlier one is dropped. */
  private turn = 0;
  /** The key was let go, or the window lost focus, before the microphone opened. */
  private letGo = false;
  private recording: Recording | null = null;
  private caret: Caret | null = null;
  private stopPreview = () => {};
  private limit: ReturnType<typeof setTimeout> | undefined;
  private readonly listeners = new Set<(state: DictationState) => void>();

  constructor(private readonly tools: Tools = { voice: host.voice, record, caretOf }) {}

  subscribe(listener: (state: DictationState) => void): () => void {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  }

  async start(field: HTMLElement, held = false): Promise<void> {
    const { voice } = this.tools;
    if (this.state.phase !== "idle" || !voice) return;
    const turn = ++this.turn;
    this.letGo = false;
    this.caret = this.tools.caretOf(field);
    this.set({ ...IDLE, phase: "starting", field, held });
    window.addEventListener("keydown", this.onKey, true);
    try {
      const answer = await voice.begin();
      if (turn !== this.turn) return answer === "ok" ? voice.end() : undefined;
      if (answer !== "ok") return this.finish(answer, false);
      if (this.letGo) return this.finish(null);
      const recording = await this.tools.record({
        onLevel: (level) => turn === this.turn && this.state.phase === "recording" && this.set({ ...this.state, level }),
        onEnded: () => void (turn === this.turn && this.stop()),
      });
      if (turn !== this.turn || this.letGo) {
        recording.drop();
        return turn === this.turn ? this.finish(null) : voice.end();
      }
      this.recording = recording;
      this.limit = setTimeout(() => void this.stop(), MAX_MS);
      this.set({ ...this.state, phase: "recording", since: Date.now() });
      this.stopPreview = startPreview({
        since: recording.since,
        recognize: (samples) => voice.transcribe(samples, true),
        show: (text) => this.caret?.show(text),
      });
    } catch (e) {
      if (turn !== this.turn) return voice.end();
      const name = e instanceof DOMException ? e.name : "";
      this.finish(name === "NotAllowedError" ? "denied" : name === "NotFoundError" ? "no-microphone" : "failed");
    }
  }

  async stop(): Promise<void> {
    if (this.state.phase === "starting") this.letGo = true;
    const { recording, turn } = this;
    const { field, phase } = this.state;
    if (phase !== "recording" || !recording || !field) return;
    this.recording = null;
    clearTimeout(this.limit);
    this.stopPreview();
    this.set({ ...this.state, phase: "recognizing", level: 0 });
    try {
      const samples = await recording.finish();
      if (turn !== this.turn) return;
      if (samples.length < MIN_SAMPLES) return this.finish(null);
      const text = await this.tools.voice!.transcribe(samples, isSearch(field));
      if (turn !== this.turn) return;
      const done = !!text && this.caret?.insert(text);
      this.finish(!text ? "nothing-heard" : !done ? "failed" : isSearch(field) ? null : "inserted");
    } catch {
      if (turn === this.turn) this.finish("failed");
    }
  }

  cancel(): void {
    if (this.state.phase === "idle") return;
    // Until begin() answers there is no microphone to give back: start() does it.
    const starting = this.state.phase === "starting";
    this.turn++;
    this.recording?.drop();
    this.finish(null, !starting);
  }

  leave(field: HTMLElement | null): void {
    if (!field || this.state.field !== field) return;
    this.cancel();
    this.dismiss();
  }

  dismiss(): void {
    if (this.state.note) this.set(IDLE);
  }

  private onKey = (e: KeyboardEvent): void => {
    if (e.key !== "Escape" || e.isComposing) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    this.cancel();
  };

  private finish(note: DictationNote | null, owned = true): void {
    clearTimeout(this.limit);
    window.removeEventListener("keydown", this.onKey, true);
    this.recording = null;
    this.stopPreview();
    this.caret?.clear();
    this.caret = null;
    if (owned) this.tools.voice?.end();
    this.set(note ? { ...IDLE, field: this.state.field, held: this.state.held, note } : IDLE);
  }

  private set(state: DictationState): void {
    this.state = state;
    for (const l of this.listeners) l(state);
  }
}

export const dictation = new Dictation();

export function useDictation<T>(pick: (state: DictationState) => T): T {
  const [value, setValue] = useState(() => pick(dictation.state));
  useEffect(() => {
    const read = (s: DictationState) => setValue(() => pick(s));
    read(dictation.state);
    return dictation.subscribe(read);
  }, []);
  return value;
}
