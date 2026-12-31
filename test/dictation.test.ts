import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Dictation, type DictationState } from "../web/src/voice/dictation.js";
import { HOLD_MS, HoldKey } from "../web/src/voice/hold.js";
import { spaced } from "../web/src/voice/insert.js";
import { joined, level, type RecordingEvents } from "../web/src/voice/recorder.js";

let keys: ((e: unknown) => void)[];
let events: RecordingEvents;
const voice = { begin: vi.fn(), transcribe: vi.fn(), end: vi.fn() };
const recording = { since: vi.fn(), finish: vi.fn(), drop: vi.fn() };
const record = vi.fn();
const insert = vi.fn();
const show = vi.fn();
const clear = vi.fn();
let states: DictationState[];
const field = { dataset: { voice: "text" } } as unknown as HTMLElement;
const searchField = { dataset: { voice: "search" } } as unknown as HTMLElement;
const create = () => {
  const d = new Dictation({ voice, record, caretOf: () => ({ show, clear, insert }) });
  d.subscribe((s) => states.push(s));
  return d;
};
const esc = () => {
  const e = { key: "Escape", isComposing: false, preventDefault: vi.fn(), stopImmediatePropagation: vi.fn() };
  for (const k of [...keys]) k(e);
  return e;
};

beforeEach(() => {
  keys = [];
  states = [];
  vi.resetAllMocks();
  vi.stubGlobal("window", { addEventListener: (_: string, f: (e: unknown) => void) => keys.push(f), removeEventListener: (_: string, f: (e: unknown) => void) => (keys = keys.filter((k) => k !== f)) });
  voice.begin.mockResolvedValue("ok");
  voice.transcribe.mockResolvedValue("ризики міграції");
  recording.since.mockReturnValue(new Float32Array(16_000));
  recording.finish.mockResolvedValue(new Float32Array(16_000));
  insert.mockReturnValue(true);
  record.mockImplementation(async (e: RecordingEvents) => {
    events = e;
    return recording;
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("dictating into a field", () => {
  it("records, recognizes, inserts the text and gives the microphone back", async () => {
    const d = create();
    await d.start(searchField);
    events.onLevel(0.5);
    expect(d.state).toMatchObject({ phase: "recording", level: 0.5, note: null });
    await d.stop();
    expect(voice.transcribe).toHaveBeenCalledWith(expect.any(Float32Array), true);
    expect(insert.mock.calls).toEqual([["ризики міграції"]]);
    expect(voice.end).toHaveBeenCalledTimes(1);
    expect(states.map((s) => s.phase).filter((p, i, a) => p !== a[i - 1])).toEqual(["starting", "recording", "recognizing", "idle"]);
    expect(keys).toEqual([]);
  });

  it("drops the recording on Esc and keeps the key from the page", async () => {
    const d = create();
    await d.start(field);
    expect(esc().stopImmediatePropagation).toHaveBeenCalled();
    expect(recording.drop).toHaveBeenCalled();
    expect(d.state).toMatchObject({ phase: "idle", field: null, note: null });
    expect(voice.end).toHaveBeenCalledTimes(1);
    expect(esc().stopImmediatePropagation).not.toHaveBeenCalled();
  });

  it("inserts nothing when cancelled during recognition", async () => {
    let answer: (text: string) => void = () => {};
    voice.transcribe.mockReturnValue(new Promise((r) => (answer = r)));
    const d = create();
    await d.start(field);
    const stopped = d.stop();
    await vi.waitFor(() => expect(voice.transcribe).toHaveBeenCalled());
    d.cancel();
    answer("пізно");
    await stopped;
    expect(insert).not.toHaveBeenCalled();
    expect(voice.end).toHaveBeenCalledTimes(1);
  });

  it("gives the microphone back when cancelled before it opened", async () => {
    let open: (r: typeof recording) => void = () => {};
    record.mockReturnValue(new Promise((r) => (open = r)));
    const d = create();
    const started = d.start(field);
    await vi.waitFor(() => expect(record).toHaveBeenCalled());
    d.cancel();
    expect(voice.end).not.toHaveBeenCalled();
    open(recording);
    await started;
    expect(recording.drop).toHaveBeenCalled();
    expect(voice.end).toHaveBeenCalledTimes(1);
    expect(d.state.phase).toBe("idle");
  });

  it("does not take the microphone from another field", async () => {
    voice.begin.mockResolvedValue("busy");
    const d = create();
    await d.start(field);
    expect(d.state.note).toBe("busy");
    expect(record).not.toHaveBeenCalled();
    expect(voice.end).not.toHaveBeenCalled();
  });

  it("explains what went wrong", async () => {
    for (const [name, note] of [["NotAllowedError", "denied"], ["NotFoundError", "no-microphone"], ["AbortError", "failed"]] as const) {
      record.mockRejectedValueOnce(new DOMException("", name));
      const d = create();
      await d.start(field);
      expect(d.state).toMatchObject({ phase: "idle", field, note });
    }
    const silent = create();
    voice.transcribe.mockResolvedValue("");
    await silent.start(field);
    await silent.stop();
    expect(silent.state.note).toBe("nothing-heard");
    expect(insert).not.toHaveBeenCalled();
  });

  it("recognizes what it has when the microphone goes away or time runs out", async () => {
    const gone = create();
    await gone.start(field);
    events.onEnded();
    await vi.waitFor(() => expect(insert).toHaveBeenCalledTimes(1));
    vi.useFakeTimers();
    const long = create();
    await long.start(field);
    await vi.advanceTimersByTimeAsync(290_000);
    expect(insert).toHaveBeenCalledTimes(2);
  });
});

describe("showing the text while the person speaks", () => {
  beforeEach(() => void vi.useFakeTimers());

  it("shows it in the field and inserts only what the whole recording says", async () => {
    voice.transcribe.mockResolvedValueOnce("ризики").mockResolvedValueOnce("ризики мі");
    const d = create();
    await d.start(field);
    await vi.advanceTimersByTimeAsync(1000);
    expect(show.mock.calls).toEqual([["ризики"], ["ризики мі"]]);
    expect(insert).not.toHaveBeenCalled();
    const whole = Float32Array.of(...new Array<number>(8000).fill(1));
    recording.finish.mockResolvedValue(whole);
    await d.stop();
    expect(voice.transcribe).toHaveBeenLastCalledWith(whole, false);
    expect(insert.mock.calls).toEqual([["ризики міграції"]]);
    expect(clear).toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(5000);
    expect(show).toHaveBeenCalledTimes(2);
  });

  it("keeps the text while the recording is recognized, and takes it away on Esc", async () => {
    const d = create();
    await d.start(field);
    await vi.advanceTimersByTimeAsync(500);
    voice.transcribe.mockReturnValue(new Promise(() => {}));
    void d.stop();
    await vi.advanceTimersByTimeAsync(0);
    expect(d.state.phase).toBe("recognizing");
    expect(clear).not.toHaveBeenCalled();
    esc();
    expect(clear).toHaveBeenCalled();
    expect(insert).not.toHaveBeenCalled();
  });

  it("drops an answer that comes after the key is up", async () => {
    let answer: (text: string) => void = () => {};
    voice.transcribe.mockReturnValueOnce(new Promise((r) => (answer = r)));
    const d = create();
    await d.start(field);
    await vi.advanceTimersByTimeAsync(500);
    await d.stop();
    answer("ризики");
    await vi.advanceTimersByTimeAsync(5000);
    expect(show).not.toHaveBeenCalled();
    expect(insert).toHaveBeenCalledTimes(1);
  });

  it("dictates as before when it fails", async () => {
    voice.transcribe.mockRejectedValueOnce(new Error("no"));
    const d = create();
    await d.start(field);
    await vi.advanceTimersByTimeAsync(5000);
    expect(voice.transcribe).toHaveBeenCalledTimes(1);
    await d.stop();
    expect(insert.mock.calls).toEqual([["ризики міграції"]]);
  });
});

describe("letting go", () => {
  it("records nothing when the key is up before the microphone opened", async () => {
    let answer: (a: string) => void = () => {};
    voice.begin.mockReturnValue(new Promise((r) => (answer = r)));
    const d = create();
    const started = d.start(field, true);
    void d.stop();
    answer("ok");
    await started;
    expect(record).not.toHaveBeenCalled();
    expect(voice.end).toHaveBeenCalledTimes(1);
    expect(d.state).toMatchObject({ phase: "idle", note: null });
  });

  it("asks to press again after macOS has asked about the microphone", async () => {
    voice.begin.mockResolvedValue("allowed");
    const d = create();
    const started = d.start(field, true);
    void d.stop();
    await started;
    expect(d.state).toMatchObject({ phase: "idle", held: true, note: "allowed" });
    expect(voice.end).not.toHaveBeenCalled();
    d.dismiss();
    expect(d.state.field).toBeNull();
  });

  it("says nothing about a hold too short for a word", async () => {
    recording.finish.mockResolvedValue(new Float32Array(3000));
    const d = create();
    await d.start(field, true);
    await d.stop();
    expect(voice.transcribe).not.toHaveBeenCalled();
    expect(d.state.note).toBeNull();
  });

  it("stops when its field leaves the page, not when another does", async () => {
    const d = create();
    await d.start(field);
    d.leave(searchField);
    expect(d.state.phase).toBe("recording");
    d.leave(field);
    expect(recording.drop).toHaveBeenCalled();
    expect(d.state.phase).toBe("idle");
  });
});

describe("holding a key to talk", () => {
  const none = { altKey: false, metaKey: false, ctrlKey: false, shiftKey: false, repeat: false, isComposing: false };
  const option = { ...none, code: "AltRight", altKey: true };
  const on = { start: vi.fn(), release: vi.fn(), cancel: vi.fn() };
  const calls = () => [on.start, on.release, on.cancel].map((f) => f.mock.calls.length);
  let hold: HoldKey;
  beforeEach(() => {
    vi.useFakeTimers();
    on.start.mockReturnValue(true);
    hold = new HoldKey(() => "AltRight", on);
  });

  it("starts after a short hold and ends when the key is up", () => {
    hold.down(option);
    vi.advanceTimersByTime(HOLD_MS - 1);
    expect(calls()).toEqual([0, 0, 0]);
    vi.advanceTimersByTime(1);
    hold.down({ ...option, repeat: true });
    hold.up({ code: "AltRight" });
    expect(calls()).toEqual([1, 1, 0]);
  });

  it("stays out of typing special characters and shortcuts", () => {
    for (const code of ["KeyU", "Digit3", "MetaLeft", "ArrowLeft"]) {
      hold.down(option);
      hold.down({ ...option, code });
      hold.up({ code: "AltRight" });
      vi.advanceTimersByTime(1000);
    }
    hold.down({ ...option, shiftKey: true });
    hold.down({ ...option, code: "AltLeft" });
    hold.down({ ...option, isComposing: true });
    vi.advanceTimersByTime(1000);
    expect(calls()).toEqual([0, 0, 0]);
  });

  it("cancels when a character is typed after a long pause with the key down", () => {
    hold.down(option);
    vi.advanceTimersByTime(2000);
    hold.down({ ...option, code: "KeyU" });
    hold.up({ code: "AltRight" });
    expect(calls()).toEqual([1, 0, 1]);
  });

  it("leaves Esc to the dictation", () => {
    hold.down(option);
    vi.advanceTimersByTime(500);
    hold.down({ ...option, code: "Escape" });
    hold.up({ code: "AltRight" });
    expect(calls()).toEqual([1, 0, 0]);
  });

  it("ends when the window loses focus or the key-up never came", () => {
    hold.down(option);
    vi.advanceTimersByTime(500);
    hold.pointer({ ...none, altKey: true }, false);
    expect(calls()).toEqual([1, 0, 0]);
    hold.pointer(none, false);
    expect(calls()).toEqual([1, 1, 0]);
    hold.down(option);
    hold.release();
    vi.advanceTimersByTime(500);
    expect(calls()).toEqual([1, 1, 0]);
  });

  it("does nothing outside a field, on a click with the key, or when only the button is used", () => {
    on.start.mockReturnValue(false);
    hold.down(option);
    vi.advanceTimersByTime(500);
    hold.up({ code: "AltRight" });
    expect(calls()).toEqual([1, 0, 0]);
    hold.down(option);
    hold.pointer({ ...none, altKey: true }, true);
    vi.advanceTimersByTime(500);
    const off = new HoldKey(() => null, on);
    off.down(option);
    vi.advanceTimersByTime(500);
    expect(calls()).toEqual([1, 0, 0]);
  });
});

describe("putting dictated text at the caret", () => {
  it("adds only the spaces that are missing", () => {
    expect(spaced("текст", "", "")).toBe("текст");
    expect(spaced("текст", "Порівняй", "далі")).toBe(" текст ");
    expect(spaced("текст", "Порівняй ", ", далі")).toBe("текст");
    expect(spaced("текст", "(", ")")).toBe("текст");
    expect(spaced(", так", "Отже", "")).toBe(", так");
    expect(spaced("текст", "@Проєкт\u200b", "\u200b")).toBe(" текст");
    expect(spaced("текст", "\u200b", "")).toBe("текст");
    expect(spaced("текст", "рядок\n", "")).toBe("текст");
  });

  it("joins the recorded pieces and measures loudness", () => {
    expect([...joined([Float32Array.of(1, 2), new Float32Array(0), Float32Array.of(3)])]).toEqual([1, 2, 3]);
    expect([...joined([Float32Array.of(1, 2), Float32Array.of(3, 4)], 1)]).toEqual([2, 3, 4]);
    expect([...joined([Float32Array.of(1, 2), Float32Array.of(3, 4)], 3)]).toEqual([4]);
    expect(joined([Float32Array.of(1)], 5)).toHaveLength(0);
    expect(level(new Float32Array(100))).toBe(0);
    expect(level(new Float32Array(100).fill(1))).toBe(1);
    expect(level(new Float32Array(100).fill(0.03))).toBeGreaterThan(0.4);
  });
});
