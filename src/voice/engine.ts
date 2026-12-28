import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createInterface } from "node:readline";

/**
 * A speech recognition helper (native/) kept running between phrases.
 *
 * It gets the model's path as its argument and says {"ready":true} when the model is loaded. A phrase
 * goes to its stdin as {"id":1,"samples":N,"terms":B} on a line, B bytes of terms to listen for (UTF-8, one
 * a line) and N little-endian 32-bit floats (16 kHz, mono);
 * the answer is {"id":1,"text":"…"} or {"id":1,"error":"…"} on a line. It quits when stdin closes, so it never outlives the app.
 */
export interface EngineOptions {
  helper: string;
  model: string;
  idleMs?: number;
  /** The first start on a Mac takes long: macOS prepares the model for its processor. */
  startMs?: number;
  answerMs?: number;
}

export class EngineCrashed extends Error {}

interface Running {
  child: ChildProcessWithoutNullStreams;
  ready: Promise<void>;
  waiting: Map<number, { resolve: (text: string) => void; reject: (e: Error) => void }>;
  /** Stopped on purpose: not a crash, so nothing starts again. */
  stopped: boolean;
}

export class SpeechEngine {
  private running: Running | null = null;
  private idle: NodeJS.Timeout | undefined;
  private busy = 0;
  private nextId = 1;

  constructor(private readonly o: EngineOptions) {}

  async warmUp(): Promise<void> {
    await this.use(() => this.start().ready);
  }

  async transcribe(samples: Float32Array, terms: string[] = []): Promise<string> {
    return this.use(async () => {
      try {
        return await this.ask(samples, terms);
      } catch (e) {
        if (!(e instanceof EngineCrashed)) throw e;
        return this.ask(samples, terms);
      }
    });
  }

  stop(): void {
    clearTimeout(this.idle);
    if (!this.running) return;
    this.running.stopped = true;
    this.running.child.kill();
    this.running = null;
  }

  private async use<T>(work: () => Promise<T>): Promise<T> {
    clearTimeout(this.idle);
    this.busy++;
    try {
      return await work();
    } finally {
      if (--this.busy === 0) {
        this.idle = setTimeout(() => this.stop(), this.o.idleMs ?? 180_000);
        this.idle.unref();
      }
    }
  }

  private async ask(samples: Float32Array, terms: string[]): Promise<string> {
    const run = this.start();
    await run.ready;
    const id = this.nextId++;
    const words = Buffer.from(terms.join("\n"));
    return limited(
      new Promise<string>((resolve, reject) => {
        run.waiting.set(id, { resolve, reject });
        run.child.stdin.write(`${JSON.stringify({ id, samples: samples.length, terms: words.length })}\n`);
        run.child.stdin.write(words);
        run.child.stdin.write(Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength));
      }),
      this.o.answerMs ?? 120_000,
      () => run.child.kill(),
    );
  }

  private start(): Running {
    if (this.running) return this.running;
    const child = spawn(this.o.helper, [this.o.model], { stdio: "pipe", env: { HOME: process.env.HOME, TMPDIR: process.env.TMPDIR } });
    const waiting: Running["waiting"] = new Map();
    let loaded: () => void;
    let failed: (e: Error) => void;
    const ready = new Promise<void>((resolve, reject) => {
      loaded = resolve;
      failed = reject;
    });
    const run: Running = { child, waiting, stopped: false, ready: limited(ready, this.o.startMs ?? 300_000, () => child.kill()) };
    run.ready.catch(() => {});
    this.running = run;

    const end = (e: Error) => {
      if (this.running === run) this.running = null;
      failed(e);
      for (const w of waiting.values()) w.reject(e);
      waiting.clear();
    };
    child.on("error", (e) => end(new Error(`the speech helper did not start: ${e.message}`)));
    child.on("close", (code, signal) => {
      const message = `the speech helper stopped (${signal ?? code})`;
      end(run.stopped ? new Error(message) : new EngineCrashed(message));
    });
    // Writing to a helper that has just died: "close" tells the rest.
    child.stdin.on("error", () => {});
    child.stderr.resume();
    createInterface({ input: child.stdout }).on("line", (line) => {
      const m = parse(line);
      if (m.ready) loaded();
      else if (m.id === undefined) end(new Error(m.error ?? "unexpected answer of the speech helper"));
      else {
        const w = waiting.get(m.id);
        waiting.delete(m.id);
        if (m.text !== undefined) w?.resolve(m.text);
        else w?.reject(new Error(m.error ?? "recognition failed"));
      }
    });
    return run;
  }
}

function parse(line: string): { ready?: boolean; id?: number; text?: string; error?: string } {
  try {
    return JSON.parse(line) as ReturnType<typeof parse>;
  } catch {
    return {};
  }
}

function limited<T>(work: Promise<T>, ms: number, onTimeout: () => void): Promise<T> {
  let timer: NodeJS.Timeout;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error("the speech helper does not answer"));
      onTimeout();
    }, ms);
  });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}
