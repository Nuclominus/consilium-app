import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({ ipcMain: {}, net: {}, session: {}, shell: {}, systemPreferences: {} }));
// @ts-expect-error -- a plain script without types
import { createMicrophone, pagePermissions } from "../desktop/voice.mjs";

describe("the microphone of the desktop app", () => {
  it("belongs to one page at a time", () => {
    const mic = createMicrophone();
    const [a, b] = [new EventEmitter(), new EventEmitter()];
    expect(mic.take(a)).toBe(true);
    expect(mic.take(b)).toBe(false);
    expect(mic.take(a)).toBe(false);
    mic.release(b);
    expect(mic.owns(a)).toBe(true);
    mic.release(a);
    expect(mic.take(b)).toBe(true);
  });

  it("comes back when its page closes, reloads or crashes", () => {
    for (const event of ["destroyed", "did-navigate", "render-process-gone"]) {
      const mic = createMicrophone();
      const page = new EventEmitter();
      mic.take(page);
      page.emit(event);
      expect(mic.owns(page)).toBe(false);
      expect(page.eventNames()).toEqual([]);
    }
  });

  it("opens only for our page while it dictates, and never with the camera", () => {
    const mic = createMicrophone();
    const page = new EventEmitter();
    const { request, check } = pagePermissions(() => "http://127.0.0.1:5000", mic);
    const ask = (permission: string, url: string, mediaTypes?: string[]) => {
      let answer: boolean | undefined;
      request(page, permission, (ok: boolean) => (answer = ok), { requestingUrl: url, mediaTypes });
      return answer;
    };
    const ours = "http://127.0.0.1:5000/s/1";
    expect(ask("media", ours, ["audio"])).toBe(false);
    mic.take(page);
    expect(ask("media", ours, ["audio"])).toBe(true);
    expect(ask("media", ours, ["audio", "video"])).toBe(false);
    expect(ask("media", ours, [])).toBe(false);
    for (const other of ["http://127.0.0.1:50001/", "https://example.com/", ""]) expect(ask("media", other, ["audio"])).toBe(false);
    expect(ask("clipboard-sanitized-write", ours)).toBe(true);
    expect(check(page, "media", "http://127.0.0.1:5000/", { mediaType: "audio" })).toBe(true);
    expect(check(page, "media", "http://127.0.0.1:5000/", { mediaType: "video" })).toBe(false);
    expect(check(page, "clipboard-read", "https://example.com/", {})).toBe(false);
  });
});
