export const SAMPLE_RATE = 16_000;

export interface Recording {
  /** What was recorded from this sample on, while the recording goes on. */
  since: (sample: number) => Float32Array;
  finish: () => Promise<Float32Array>;
  drop: () => void;
}

export interface RecordingEvents {
  onLevel: (level: number) => void;
  onEnded: () => void;
}

export async function record({ onLevel, onEnded }: RecordingEvents): Promise<Recording> {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, noiseSuppression: true, autoGainControl: true, echoCancellation: false } });
  const context = new AudioContext({ sampleRate: SAMPLE_RATE });
  const release = () => {
    for (const track of stream.getTracks()) track.stop();
    if (context.state !== "closed") void context.close();
  };
  try {
    await context.audioWorklet.addModule("/voice-worklet.js");
    const tap = new AudioWorkletNode(context, "consilium-tap", { numberOfOutputs: 0 });
    context.createMediaStreamSource(stream).connect(tap);
    await context.resume();
    let pieces: Float32Array[] = [];
    let flushed = () => {};
    tap.port.onmessage = ({ data }: MessageEvent<Float32Array | null>) => {
      if (!data) return flushed();
      pieces.push(data);
      onLevel(level(data));
    };
    stream.getAudioTracks()[0]?.addEventListener("ended", onEnded);
    return {
      since: (sample) => joined(pieces, sample),
      finish: async () => {
        await new Promise<void>((resolve) => {
          flushed = resolve;
          tap.port.postMessage("flush");
          setTimeout(resolve, 500);
        });
        release();
        return joined(pieces);
      },
      drop: () => {
        release();
        pieces = [];
      },
    };
  } catch (e) {
    release();
    throw e;
  }
}

export function joined(pieces: Float32Array[], from = 0): Float32Array {
  const all = new Float32Array(Math.max(0, pieces.reduce((n, p) => n + p.length, 0) - from));
  let at = -from;
  for (const p of pieces) {
    if (at + p.length > 0) all.set(at < 0 ? p.subarray(-at) : p, Math.max(0, at));
    at += p.length;
  }
  return all;
}

/** Loudness on a scale the eye reads evenly: -60 dB is 0, -10 dB is 1. */
export function level(samples: Float32Array): number {
  let sum = 0;
  for (const s of samples) sum += s * s;
  const db = 10 * Math.log10(sum / Math.max(1, samples.length) + 1e-10);
  return Math.min(1, Math.max(0, (db + 60) / 50));
}
