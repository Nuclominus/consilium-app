import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { VOICE_MODELS, modelSize, unavailable, type VoiceModel, type VoiceModelId } from "../src/voice/models.js";
import { Voice, type VoiceOptions, type VoiceStatus } from "../src/voice/voice.js";

const BODY = { a: Buffer.alloc(300_000, "a"), b: Buffer.from("small file"), w: Buffer.alloc(1000, "w") };
let dir: string;
let server: http.Server;
let requests: { url: string; range?: string }[];
let serve: (req: http.IncomingMessage, res: http.ServerResponse, body: Buffer) => void;
let models: Record<VoiceModelId, VoiceModel>;
let heard: string;
let warm: () => Promise<void>;
const engine = { warmUp: () => warm(), transcribe: async () => heard, stop: vi.fn() };

const normal: typeof serve = (req, res, body) => {
  const from = Number(/bytes=(\d+)-/.exec(req.headers.range ?? "")?.[1] ?? 0);
  res.writeHead(from ? 206 : 200);
  res.end(body.subarray(from));
};
const voice = (o: Partial<VoiceOptions> = {}) =>
  new Voice({ dir, helpersDir: "/helpers", mac: { version: "15.2", arch: "arm64" }, models, engine: () => engine, ...o, fetch: (url, init) => fetch(url, init) });
const state = async (v: Voice, id: VoiceModelId) => (await v.status()).models.find((m) => m.id === id)!;
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
const speech = Float32Array.from({ length: 16_000 }, (_, i) => (i % 8000 < 4000 ? 0.2 * Math.sin(i / 5) : 0));

beforeEach(async () => {
  dir = path.join(mkdtempSync(path.join(os.tmpdir(), "consilium-voice-")), "voice");
  requests = [];
  serve = normal;
  heard = " Текст. ";
  warm = async () => {};
  engine.stop.mockClear();
  server = http.createServer((req, res) => {
    requests.push({ url: req.url!, range: req.headers.range });
    serve(req, res, BODY[req.url!.slice(1) as keyof typeof BODY]);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const file = (name: keyof typeof BODY, at: string) => ({ path: at, url: `${base}/${name}`, size: BODY[name].length, sha256: sha(BODY[name]) });
  models = {
    parakeet: { id: "parakeet", revision: "aaaaaaaaaaaaaaaa", entry: "m", helper: "p", files: [file("a", "m/weights/a.bin"), file("b", "m/b.json")] },
    whisper: { id: "whisper", revision: "bbbbbbbbbbbbbbbb", entry: "w.bin", helper: "w", files: [file("w", "w.bin")] },
  };
  // The download insists on HTTPS; the test server has none.
  vi.spyOn(Response.prototype, "url", "get").mockReturnValue("");
});
afterEach(() => {
  vi.restoreAllMocks();
  server.closeAllConnections();
  server.close();
  rmSync(path.dirname(dir), { recursive: true, force: true });
});

describe("the list of speech models", () => {
  it("names every file by a fixed revision, over HTTPS, with a checksum", () => {
    for (const m of Object.values(VOICE_MODELS)) {
      expect(m.revision).toMatch(/^[0-9a-f]{40}$/);
      for (const f of m.files) {
        expect(f.url).toMatch(new RegExp(`^https://huggingface\\.co/.+/resolve/${m.revision}/.*${f.path.split("/").pop()!.replace(/\./g, "\\.")}$`));
        expect(f.sha256).toMatch(/^[0-9a-f]{64}$/);
      }
    }
    expect(Math.round(modelSize(VOICE_MODELS.parakeet) / 1e6)).toBe(632);
    expect(Math.round(modelSize(VOICE_MODELS.whisper) / 1e6)).toBe(574);
  });

  it("knows which Macs run which model", () => {
    expect(unavailable("parakeet", { version: "13.6.1", arch: "arm64" })).toBe("macos");
    expect(unavailable("whisper", { version: "13.6.1", arch: "arm64" })).toBeNull();
    expect(unavailable("parakeet", { version: "14.0", arch: "arm64" })).toBeNull();
    expect(unavailable("whisper", { version: "15.0", arch: "x64" })).toBe("chip");
  });
});

describe("downloading a speech model", () => {
  it("asks for nothing on its own", async () => {
    expect(await voice().status()).toMatchObject({ active: null, models: [{ id: "parakeet", state: "none" }, { id: "whisper", state: "none" }] });
    expect(requests).toEqual([]);
  });

  it("downloads, prepares and turns on the first model, and finds it after a restart", async () => {
    const seen: string[] = [];
    const v = voice({ onChange: (s: VoiceStatus) => seen.push(s.models[0]!.state) });
    await v.download("parakeet");
    expect([...new Set(seen)]).toEqual(["downloading", "preparing", "ready"]);
    expect(await v.status()).toMatchObject({ active: "parakeet" });
    expect(readFileSync(path.join(dir, "parakeet-aaaaaaaaaaaa/m/weights/a.bin")).equals(BODY.a)).toBe(true);
    expect(readdirSync(dir).filter((f) => f.endsWith(".partial"))).toEqual([]);
    expect(await voice().status()).toMatchObject({ active: "parakeet", models: [{ state: "ready" }, { state: "none" }] });
  });

  it("goes on from where a broken connection stopped", async () => {
    serve = (_req, res, body) => {
      res.writeHead(200, { "Content-Length": body.length });
      res.write(body.subarray(0, 100_000), () => setTimeout(() => res.destroy(), 30));
    };
    const v = voice();
    await v.download("parakeet");
    expect(await state(v, "parakeet")).toMatchObject({ state: "failed", reason: "network" });
    serve = normal;
    await v.download("parakeet");
    expect((await state(v, "parakeet")).state).toBe("ready");
    expect(requests.filter((r) => r.url === "/a").map((r) => r.range)).toEqual([undefined, "bytes=100000-"]);
  });

  it("starts the file over when the server cannot go on", async () => {
    mkdirSync(path.join(dir, "whisper-bbbbbbbbbbbb.partial"), { recursive: true });
    writeFileSync(path.join(dir, "whisper-bbbbbbbbbbbb.partial/w.bin"), "other start");
    serve = (_req, res, body) => res.writeHead(200).end(body);
    const v = voice();
    await v.download("whisper");
    expect((await state(v, "whisper")).state).toBe("ready");
  });

  it("never uses a file with a wrong checksum", async () => {
    serve = (_req, res, body) => res.writeHead(200).end(Buffer.alloc(body.length, "x"));
    const v = voice();
    await v.download("whisper");
    expect(await state(v, "whisper")).toMatchObject({ state: "failed", reason: "damaged" });
    expect(existsSync(path.join(dir, "whisper-bbbbbbbbbbbb"))).toBe(false);
    serve = normal;
    await v.download("whisper");
    expect((await state(v, "whisper")).state).toBe("ready");
  });

  it("leaves nothing behind when cancelled", async () => {
    serve = (_req, res, body) => void res.writeHead(200).write(body.subarray(0, 1000));
    const v = voice();
    const done = v.download("parakeet");
    await vi.waitFor(() => expect(requests).toHaveLength(1));
    await v.cancel("parakeet");
    await done;
    expect((await state(v, "parakeet")).state).toBe("none");
    expect(readdirSync(dir)).toEqual([]);
  });

  it("says so when the model does not start, and tries again without a new download", async () => {
    warm = async () => Promise.reject(new Error("no"));
    const v = voice();
    await v.download("whisper");
    expect(await state(v, "whisper")).toMatchObject({ state: "failed", reason: "start" });
    warm = async () => {};
    await v.download("whisper");
    expect(await v.status()).toMatchObject({ active: "whisper" });
    expect(requests).toHaveLength(1);
  });

  it("does not offer Parakeet on macOS 13", async () => {
    const v = voice({ mac: { version: "13.5", arch: "arm64" } });
    await v.download("parakeet");
    expect(await state(v, "parakeet")).toMatchObject({ state: "unavailable", reason: "macos" });
    expect(requests).toEqual([]);
  });

  it("removes the model of an older revision", async () => {
    mkdirSync(path.join(dir, "whisper-0123456789ab"), { recursive: true });
    await voice().status();
    expect(existsSync(path.join(dir, "whisper-0123456789ab"))).toBe(false);
  });
});

describe("choosing a speech model", () => {
  it("keeps the first one on until the person switches, and remembers the choice", async () => {
    const v = voice();
    await v.download("parakeet");
    await v.download("whisper");
    expect((await v.status()).active).toBe("parakeet");
    await v.choose("whisper");
    expect((await voice().status()).active).toBe("whisper");
  });

  it("falls back to the other one when the active one is deleted, then turns off", async () => {
    const caches = path.join(path.dirname(dir), "Caches");
    mkdirSync(path.join(caches, "p"), { recursive: true });
    mkdirSync(path.join(caches, "other"));
    const v = voice({ caches });
    await v.choose("whisper");
    expect((await v.status()).active).toBeNull();
    await v.download("parakeet");
    await v.download("whisper");
    await v.remove("parakeet");
    expect(await v.status()).toMatchObject({ active: "whisper", models: [{ state: "none" }, { state: "ready" }] });
    expect(readdirSync(caches)).toEqual(["other"]);
    await v.remove("whisper");
    expect((await v.status()).active).toBeNull();
    await expect(v.transcribe(speech)).rejects.toThrow("no speech model");
  });
});

describe("the person's own terms", () => {
  it("are kept with the choice of the model and used for the next phrase", async () => {
    const v = voice();
    await v.download("parakeet");
    await v.setTerms([{ term: "  Obsidian ", heard: "" }, { term: "Текстовий", heard: "текст,\nтекс" }, { term: "?" }, null, { heard: "x" }]);
    const terms = [{ term: "Obsidian" }, { term: "Текстовий", heard: "текст, текс" }];
    expect(await v.status()).toMatchObject({ active: "parakeet", terms });
    expect(await v.transcribe(speech)).toBe("Текстовий.");
    expect(await voice().status()).toMatchObject({ active: "parakeet", terms });
    await v.setTerms("nonsense");
    expect((await v.status()).terms).toEqual([]);
  });
});

describe("recognizing a phrase", () => {
  it("tidies the text, and leaves out the full stop for a search", async () => {
    const v = voice();
    await v.download("parakeet");
    expect(await v.transcribe(speech)).toBe("Текст.");
    expect(await v.transcribe(speech, { search: true })).toBe("Текст");
    heard = " Чому?";
    expect(await v.transcribe(speech, { search: true })).toBe("Чому?");
    heard = " .";
    expect(await v.transcribe(speech)).toBe("");
  });

  it("does not ask the model about silence, noise or a click", async () => {
    heard = "Дякую за перегляд!";
    const v = voice();
    await v.download("whisper");
    const noise = Float32Array.from({ length: 48_000 }, (_, i) => 0.03 * Math.sin(i * i));
    const click = Float32Array.from({ length: 48_000 }, (_, i) => (i > 9000 && i < 9400 ? 0.5 : 0));
    for (const quiet of [new Float32Array(48_000), noise, click, new Float32Array(0)]) expect(await v.transcribe(quiet)).toBe("");
    expect(await v.transcribe(speech)).toBe("Дякую за перегляд!");
  });

  it("refuses a recording longer than five minutes", async () => {
    const v = voice();
    await v.download("whisper");
    await expect(v.transcribe(new Float32Array(16_000 * 301))).rejects.toThrow("too long");
  });
});
