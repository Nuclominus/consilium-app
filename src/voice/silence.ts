export const SAMPLE_RATE = 16_000;

const FRAME = SAMPLE_RATE / 50;
const QUIET = 0.004;
const MIN_FRAMES = 6;

/** Speech models can answer silence with invented phrases. */
export function hasSpeech(samples: Float32Array): boolean {
  const levels: number[] = [];
  for (let at = 0; at + FRAME <= samples.length; at += FRAME) {
    let sum = 0;
    for (let i = at; i < at + FRAME; i++) sum += samples[i]! ** 2;
    levels.push(Math.sqrt(sum / FRAME));
  }
  const background = [...levels].sort((a, b) => a - b)[Math.floor(levels.length / 10)] ?? 0;
  const threshold = Math.max(QUIET, background * 2);
  let run = 0;
  for (const level of levels) {
    run = level > threshold ? run + 1 : 0;
    if (run >= MIN_FRAMES) return true;
  }
  return false;
}
