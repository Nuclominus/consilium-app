import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cutAt, startPreview, Steady } from "../web/src/voice/preview.js";

const RATE = 16_000;
const sound = (...parts: [seconds: number, loudness: number][]) => {
  const all: number[] = [];
  for (const [seconds, loudness] of parts) for (let i = 0; i < seconds * RATE; i++) all.push(i % 2 ? loudness : -loudness);
  return Float32Array.from(all);
};
const grow = (...texts: string[]) => {
  const steady = new Steady();
  return texts.map((t) => steady.next(t));
};

describe("keeping the shown words steady", () => {
  it("lets the last words change", () => {
    expect(grow("Подивись, чи нема", "Подивись, чи немає конфлікту", "Подивись, чи немає конфліктів")).toEqual(["Подивись, чи нема", "Подивись, чи немає конфлікту", "Подивись, чи немає конфліктів"]);
  });

  it("keeps a word that two passes agreed on", () => {
    expect(grow("один два три чотири", "один два три чотири п'ять", "один дві три чотири п'ять шість").at(-1)).toBe("один два три чотири п'ять шість");
  });

  it("neither repeats nor loses words when a pass hears one more or one fewer", () => {
    const before = ["один два три чотири", "один два три чотири п'ять"];
    expect(grow(...before, "ну один два три чотири п'ять").at(-1)).toBe("один два три чотири п'ять");
    expect(grow(...before, "один три чотири п'ять").at(-1)).toBe("один два три чотири п'ять");
  });

  it("does not go blank when a pass hears nothing", () => {
    expect(grow("один два", "", "один два три")).toEqual(["один два", "один два", "один два три"]);
  });
});

describe("closing a piece of a long dictation", () => {
  it("leaves the words after the cut to the next piece", () => {
    const steady = new Steady();
    const text = "Перший варіант простий. Другий потребує окремої команди і часу";
    steady.next(text);
    steady.next(text);
    expect(steady.close("Перший варіант простий.")).toBe("Перший варіант простий.");
    expect(new Steady().close("Перший варіант.")).toBe("Перший варіант.");
  });

  it("cuts in the last pause of a long piece only", () => {
    expect(cutAt(sound([3, 0.2], [1, 0], [2, 0.2]))).toBeNull();
    const at = cutAt(sound([5, 0.2], [1, 0], [4, 0.2]))! / RATE;
    expect(at).toBeGreaterThan(5);
    expect(at).toBeLessThan(6);
    expect(cutAt(sound([12, 0.2]))).toBeNull();
  });

  it("cuts at the quietest moment when there is no pause for too long", () => {
    const at = cutAt(sound([12, 0.2], [0.1, 0.05], [9, 0.2]))! / RATE;
    expect(at).toBeGreaterThan(11.9);
    expect(at).toBeLessThan(12.2);
  });
});

describe("recognizing while the recording goes on", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it("closes a piece at a pause and goes on after it", async () => {
    const all = sound([5, 0.2], [1, 0], [4, 0.2]);
    const recognize = vi.fn(async (s: Float32Array) => (s.length > 5 * RATE ? "Перше речення." : "друге речення."));
    const show = vi.fn();
    const since = vi.fn((from: number) => all.subarray(from));
    const stop = startPreview({ since, recognize, show });
    await vi.advanceTimersByTimeAsync(500);
    expect(show.mock.calls).toEqual([["Перше речення. друге речення"]]);
    await vi.advanceTimersByTimeAsync(500);
    expect(since.mock.lastCall![0]).toBeGreaterThan(5 * RATE);
    expect(recognize).toHaveBeenCalledTimes(3);
    stop();
    await vi.advanceTimersByTimeAsync(5000);
    expect(recognize).toHaveBeenCalledTimes(3);
  });

  it("runs one pass at a time, rests longer after a slow one and gives up on a computer that is too slow", async () => {
    let running = 0;
    const recognize = vi.fn(async () => {
      expect(++running).toBe(1);
      await new Promise((r) => setTimeout(r, 2000));
      running--;
      return "так";
    });
    startPreview({ since: () => sound([1, 0.2]), recognize, show: () => {} });
    await vi.advanceTimersByTimeAsync(500 + 2000 + 7900);
    expect(recognize).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(recognize).toHaveBeenCalledTimes(3);
  });
});
