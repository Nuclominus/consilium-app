import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SpeechEngine } from "../src/voice/engine.js";

const helper = path.join(import.meta.dirname, "fakes", "fake-speech-helper.mjs");
let dir: string;
let model: string;
let engine: SpeechEngine;
const starts = () => readFileSync(`${model}.starts`, "utf8").length;
const phrase = (first: number, length = 4) => Float32Array.from({ length }, (_, i) => (i ? 0 : first));

// The helper is started with a bare environment: give it a wrapper that knows where Node is.
const wrapped = () => {
  const file = path.join(dir, "helper");
  writeFileSync(file, `#!/bin/sh\nexec "${process.execPath}" "${helper}" "$@"\n`, { mode: 0o755 });
  return file;
};

beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), "consilium-engine-"));
  model = path.join(dir, "model");
  engine = new SpeechEngine({ helper: wrapped(), model });
});
afterEach(() => {
  engine.stop();
  rmSync(dir, { recursive: true, force: true });
});

describe("the speech helper process", () => {
  it("starts once and answers several phrases, also at the same time", async () => {
    await engine.warmUp();
    expect(await Promise.all([engine.transcribe(phrase(1, 3)), engine.transcribe(phrase(1, 50_000))])).toEqual(["3 samples", "50000 samples"]);
    expect(starts()).toBe(1);
  });

  it("tells the helper which terms to listen for", async () => {
    expect(await engine.transcribe(phrase(1), ["worktree", "Олеаріс"])).toBe("4 samples worktree\nОлеаріс");
    expect(await engine.transcribe(phrase(1))).toBe("4 samples");
  });

  it("starts again after a crash and repeats the phrase", async () => {
    expect(await engine.transcribe(phrase(9))).toBe("4 samples");
    expect(starts()).toBe(2);
  });

  it("gives up after a second crash, and still works for the next phrase", async () => {
    await expect(engine.transcribe(phrase(13))).rejects.toThrow("stopped");
    expect(await engine.transcribe(phrase(1))).toBe("4 samples");
  });

  it("passes on an error about one phrase without a restart", async () => {
    await expect(engine.transcribe(phrase(7))).rejects.toThrow("cannot hear");
    expect(await engine.transcribe(phrase(1))).toBe("4 samples");
    expect(starts()).toBe(1);
  });

  it("does not start again when it was stopped on purpose", async () => {
    const answer = engine.transcribe(phrase(5));
    const failed = expect(answer).rejects.toThrow("stopped");
    await engine.warmUp();
    await new Promise((r) => setTimeout(r, 50));
    engine.stop();
    await failed;
    expect(starts()).toBe(1);
  });

  it("stops when idle and comes back when needed", async () => {
    engine = new SpeechEngine({ helper: wrapped(), model, idleMs: 30 });
    await engine.warmUp();
    await new Promise((r) => setTimeout(r, 150));
    expect(await engine.transcribe(phrase(1))).toBe("4 samples");
    expect(starts()).toBe(2);
  });

  it("does not wait forever for an answer", async () => {
    engine = new SpeechEngine({ helper: wrapped(), model, answerMs: 60 });
    await expect(engine.transcribe(phrase(5))).rejects.toThrow("does not answer");
  });

  it("reports a model that does not load and a helper that is not there", async () => {
    writeFileSync(`${model}.broken`, "");
    await expect(engine.warmUp()).rejects.toThrow("no such model");
    await expect(new SpeechEngine({ helper: path.join(dir, "nothing"), model }).warmUp()).rejects.toThrow("did not start");
  });
});
