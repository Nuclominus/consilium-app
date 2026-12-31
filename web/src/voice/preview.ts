import { SAMPLE_RATE } from "./recorder.js";

export interface PreviewTools {
  /** What was recorded from this sample on. */
  since: (sample: number) => Float32Array;
  recognize: (samples: Float32Array) => Promise<string>;
  show: (text: string) => void;
}

const FRAME = SAMPLE_RATE / 50;
const FIRST_MS = 500;
const REST_MS = 500;
/** Recognition may take at most a fifth of the time. */
const REST_FOR_WORK = 4;
const SLOW_MS = 1500;
/** Speech after which a pause closes a piece, and the longest piece without one: a pass must stay short. */
const PIECE = 8 * SAMPLE_RATE;
const LONGEST = 20 * SAMPLE_RATE;
const PAUSE_FRAMES = 20;
/** The last words are still being said: the model often changes them. */
const OPEN_WORDS = 2;

/** Recognizes a recording while it goes on. One pass runs at a time, and only over the piece still open. */
export function startPreview({ since, recognize, show }: PreviewTools): () => void {
  let on = true;
  let timer: ReturnType<typeof setTimeout>;
  let from = 0;
  let closed = "";
  let slow = 0;
  let steady = new Steady();
  const pass = async () => {
    const started = performance.now();
    try {
      const samples = since(from);
      const cut = cutAt(samples);
      if (cut) {
        closed = `${closed} ${steady.close(await recognize(samples.subarray(0, cut)))}`.trim();
        from += cut;
        steady = new Steady();
      }
      const open = steady.next(withoutStop(await recognize(cut ? samples.subarray(cut) : samples)));
      if (!on) return;
      show(`${closed} ${open}`.trim());
    } catch {
      return;
    }
    const took = performance.now() - started;
    slow = took > SLOW_MS ? slow + 1 : 0;
    if (slow < 3) timer = setTimeout(() => void pass(), Math.max(REST_MS, took * REST_FOR_WORK));
  };
  timer = setTimeout(() => void pass(), FIRST_MS);
  return () => {
    on = false;
    clearTimeout(timer);
  };
}

/** Where a long piece can be closed: in the middle of its last pause, or at its quietest moment. */
export function cutAt(samples: Float32Array): number | null {
  if (samples.length < PIECE) return null;
  const levels: number[] = [];
  for (let at = 0; at + FRAME <= samples.length; at += FRAME) {
    let sum = 0;
    for (let i = at; i < at + FRAME; i++) sum += samples[i]! ** 2;
    levels.push(Math.sqrt(sum / FRAME));
  }
  const sorted = [...levels].sort((a, b) => a - b);
  const share = (part: number) => sorted[Math.floor(sorted.length * part)]!;
  const quiet = Math.max(0.002, Math.min(share(0.1) * 2, share(0.8) / 4));
  const first = Math.floor(levels.length / 3);
  const last = levels.length - PAUSE_FRAMES;
  let run = 0;
  for (let i = last; i >= first; i--) {
    run = levels[i]! <= quiet ? run + 1 : 0;
    if (run === PAUSE_FRAMES) return (i + PAUSE_FRAMES / 2) * FRAME;
  }
  if (samples.length < LONGEST) return null;
  let best = first;
  let least = Infinity;
  for (let i = first; i + 5 <= last; i++) {
    const sum = levels.slice(i, i + 5).reduce((a, b) => a + b, 0);
    if (sum < least) [best, least] = [i, sum];
  }
  return (best + 2) * FRAME;
}

const withoutStop = (text: string) => text.replace(/[.…]+$/, "");
const plain = (word: string) => word.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

/** Keeps the words that two passes in a row agreed on, so the text does not jump while it grows. */
export class Steady {
  private kept: string[] = [];
  private before: string[] = [];

  next(text: string): string {
    const words = text.split(/\s+/).filter(Boolean);
    if (!words.length) return this.before.join(" ");
    const shown = [...this.kept, ...words.slice(matched(this.kept, words))];
    let agreed = this.kept.length;
    while (agreed < shown.length - OPEN_WORDS && agreed < this.before.length && plain(shown[agreed]!) === plain(this.before[agreed]!)) agreed++;
    this.kept = shown.slice(0, agreed);
    this.before = shown;
    return shown.join(" ");
  }

  /** The text of a piece that ends earlier than what was shown so far. */
  close(text: string): string {
    const words = text.split(/\s+/).filter(Boolean);
    const said = matched(words, this.kept);
    return said < this.kept.length ? this.kept.slice(0, said).join(" ") : this.next(text);
  }
}

/** How many first words of `words` say what `kept` says, by the smallest number of word changes. */
function matched(kept: string[], words: string[]): number {
  let row = words.map((_, j) => j).concat(words.length);
  for (let i = 1; i <= kept.length; i++) {
    const next = [i];
    for (let j = 1; j <= words.length; j++) {
      const change = plain(kept[i - 1]!) === plain(words[j - 1]!) ? 0 : 1;
      next.push(Math.min(row[j - 1]! + change, row[j]! + 1, next[j - 1]! + 1));
    }
    row = next;
  }
  let best = 0;
  for (let j = 1; j < row.length; j++) {
    if (row[j]! < row[best]! || (row[j] === row[best] && Math.abs(j - kept.length) < Math.abs(best - kept.length))) best = j;
  }
  return best;
}
