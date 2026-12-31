import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { VOICE_MODELS, modelSize, unavailable, type VoiceModel, type VoiceModelId } from "../src/voice/models.js";
import { Voice, type VoiceOptions, type VoiceStatus } from "../src/voice/voice.js";

const PLAIN = Buffer.alloc(1000, "w");
const BODY = { a: Buffer.alloc(300_000, "a"), b: Buffer.from("small file"), w: gzipSync(PLAIN) };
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
    tinyasr: { id: "tinyasr", revision: "bbbbbbbbbbbbbbbb", entry: ".", helper: "w", files: [{ ...file("w", "w.bin.gz"), unpacked: { path: "w.bin", size: PLAIN.length } }] },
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
    expect(Math.round(modelSize(VOICE_MODELS.tinyasr) / 1e6)).toBe(35);
  });

  it("knows which Macs run which model", () => {
    expect(unavailable("parakeet", { version: "13.6.1", arch: "arm64" })).toBe("macos");
    expect(unavailable("tinyasr", { version: "13.6.1", arch: "arm64" })).toBeNull();
    expect(unavailable("parakeet", { version: "14.0", arch: "arm64" })).toBeNull();
    expect(unavailable("tinyasr", { version: "15.0", arch: "x64" })).toBe("chip");
  });
});

describe("downloading a speech model", () => {
  it("asks for nothing on its own", async () => {
    expect(await voice().status()).toMatchObject({ active: null, models: [{ id: "parakeet", state: "none" }, { id: "tinyasr", state: "none" }] });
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
    mkdirSync(path.join(dir, "tinyasr-bbbbbbbbbbbb.partial"), { recursive: true });
    writeFileSync(path.join(dir, "tinyasr-bbbbbbbbbbbb.partial/w.bin.gz"), "other start");
    serve = (_req, res, body) => res.writeHead(200).end(body);
    const v = voice();
    await v.download("tinyasr");
    expect((await state(v, "tinyasr")).state).toBe("ready");
    expect(readdirSync(path.join(dir, "tinyasr-bbbbbbbbbbbb"))).toEqual(["w.bin"]);
    expect(readFileSync(path.join(dir, "tinyasr-bbbbbbbbbbbb/w.bin")).equals(PLAIN)).toBe(true);
    expect((await state(voice(), "tinyasr")).state).toBe("ready");
  });

  it("never uses a file with a wrong checksum", async () => {
    serve = (_req, res, body) => res.writeHead(200).end(Buffer.alloc(body.length, "x"));
    const v = voice();
    await v.download("tinyasr");
    expect(await state(v, "tinyasr")).toMatchObject({ state: "failed", reason: "damaged" });
    expect(existsSync(path.join(dir, "tinyasr-bbbbbbbbbbbb"))).toBe(false);
    serve = normal;
    await v.download("tinyasr");
    expect((await state(v, "tinyasr")).state).toBe("ready");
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

  it("goes on after the app was closed in the middle, and still checks the whole file", async () => {
    const cut: typeof serve = (_req, res, body) => void res.writeHead(200, { "Content-Length": body.length }).write(body.subarray(0, 100_000));
    const partial = path.join(dir, "parakeet-aaaaaaaaaaaa.partial/m/weights/a.bin");
    const quit = async () => {
      serve = cut;
      const v = voice();
      const done = v.download("parakeet");
      await vi.waitFor(() => expect(existsSync(partial) && readFileSync(partial).length).toBe(100_000));
      v.close();
      await done;
      expect(readFileSync(partial).length).toBe(100_000);
      serve = normal;
      requests = [];
    };
    await quit();
    const again = voice();
    expect((await state(again, "parakeet")).state).toBe("none");
    await again.download("parakeet");
    expect((await state(again, "parakeet")).state).toBe("ready");
    expect(requests[0]).toEqual({ url: "/a", range: "bytes=100000-" });
    expect(readFileSync(path.join(dir, "parakeet-aaaaaaaaaaaa/m/weights/a.bin")).equals(BODY.a)).toBe(true);

    await again.remove("parakeet");
    await quit();
    writeFileSync(partial, Buffer.alloc(100_000, "x"));
    const damaged = voice();
    await damaged.download("parakeet");
    expect(await state(damaged, "parakeet")).toMatchObject({ state: "failed", reason: "damaged" });
  });

  it("says so when the model does not start, and tries again without a new download", async () => {
    warm = async () => Promise.reject(new Error("no"));
    const v = voice();
    await v.download("tinyasr");
    expect(await state(v, "tinyasr")).toMatchObject({ state: "failed", reason: "start" });
    warm = async () => {};
    await v.download("tinyasr");
    expect(await v.status()).toMatchObject({ active: "tinyasr" });
    expect(requests).toHaveLength(1);
  });

  it("offers the download again when a file went missing or bad", async () => {
    const v = voice();
    await v.download("tinyasr");
    await v.download("parakeet");
    await v.choose("parakeet");
    const file = path.join(dir, "parakeet-aaaaaaaaaaaa", "m/weights/a.bin");
    engine.transcribe = async () => Promise.reject(new Error("no"));
    await expect(v.transcribe(speech)).rejects.toThrow("no");
    expect(await state(v, "parakeet")).toMatchObject({ state: "ready" });
    for (const spoil of [() => rmSync(file), () => writeFileSync(file, Buffer.alloc(BODY.a.length, "x"))]) {
      spoil();
      await expect(v.transcribe(speech)).rejects.toThrow("no");
      expect(await v.status()).toMatchObject({ active: "tinyasr" });
      expect(await state(v, "parakeet")).toMatchObject({ state: "none" });
      await v.download("parakeet");
      expect(readFileSync(file).equals(BODY.a)).toBe(true);
      await v.choose("parakeet");
    }
    engine.transcribe = async () => heard;
  });

  it("downloads again after a start that failed because of a bad file", async () => {
    warm = async () => {
      writeFileSync(path.join(dir, "tinyasr-bbbbbbbbbbbb", "w.bin"), "x");
      throw new Error("no");
    };
    const v = voice();
    await v.download("tinyasr");
    expect(await state(v, "tinyasr")).toMatchObject({ state: "failed", reason: "damaged" });
    warm = async () => {};
    await v.download("tinyasr");
    expect(await v.status()).toMatchObject({ active: "tinyasr" });
    expect(requests).toHaveLength(2);
  });

  it("does not offer Parakeet on macOS 13", async () => {
    const v = voice({ mac: { version: "13.5", arch: "arm64" } });
    await v.download("parakeet");
    expect(await state(v, "parakeet")).toMatchObject({ state: "unavailable", reason: "macos" });
    expect(requests).toEqual([]);
  });

  it("removes the model of an older revision", async () => {
    mkdirSync(path.join(dir, "tinyasr-0123456789ab"), { recursive: true });
    await voice().status();
    expect(existsSync(path.join(dir, "tinyasr-0123456789ab"))).toBe(false);
  });
});

describe("coming from a version with Whisper", () => {
  const old = "whisper-5359861c739e";
  const file = () => path.join(dir, old, "ggml-large-v3-turbo-q5_0.bin");
  const terms = [{ term: "Obsidian", heard: "обсидіан" }];
  beforeEach(() => {
    mkdirSync(path.join(dir, old), { recursive: true });
    writeFileSync(file(), Buffer.alloc(5000));
    writeFileSync(path.join(dir, "settings.json"), JSON.stringify({ active: "whisper", terms }));
  });

  it("says that Whisper is gone, keeps its file and the terms, and downloads nothing", async () => {
    expect(await voice().status()).toMatchObject({ active: null, terms, retired: { bytes: 5000 }, models: [{ state: "none" }, { state: "none" }] });
    expect(existsSync(file())).toBe(true);
    expect(requests).toEqual([]);
  });

  it("turns TinyASR on once it is downloaded, and still leaves the old file to the person", async () => {
    const v = voice();
    await v.download("tinyasr");
    expect(await v.status()).toMatchObject({ active: "tinyasr", terms, retired: { bytes: 5000 } });
    expect(await voice().status()).toMatchObject({ active: "tinyasr", terms, retired: { bytes: 5000 } });
    expect(existsSync(file())).toBe(true);
  });

  it("goes on with Parakeet when it was downloaded too", async () => {
    await voice().download("parakeet");
    writeFileSync(path.join(dir, "settings.json"), JSON.stringify({ active: "whisper", terms }));
    expect(await voice().status()).toMatchObject({ active: "parakeet", terms, retired: { bytes: 5000 } });
  });

  it("deletes the old files, an unfinished download too, only when asked", async () => {
    mkdirSync(path.join(dir, `${old}.partial`));
    writeFileSync(path.join(dir, `${old}.partial`, "part"), Buffer.alloc(100));
    const caches = path.join(path.dirname(dir), "Caches");
    mkdirSync(path.join(caches, "consilium-whisper"), { recursive: true });
    const v = voice({ caches });
    expect((await v.status()).retired).toEqual({ bytes: 5100 });
    await v.removeRetired();
    expect(await v.status()).toMatchObject({ active: null, terms, retired: null });
    expect(readdirSync(dir)).toEqual(["settings.json"]);
    expect(readdirSync(caches)).toEqual([]);
  });
});

describe("choosing a speech model", () => {
  it("keeps the first one on until the person switches, and remembers the choice", async () => {
    const v = voice();
    await v.download("parakeet");
    await v.download("tinyasr");
    expect((await v.status()).active).toBe("parakeet");
    await v.choose("tinyasr");
    expect((await voice().status()).active).toBe("tinyasr");
  });

  it("falls back to the other one when the active one is deleted, then turns off", async () => {
    const caches = path.join(path.dirname(dir), "Caches");
    mkdirSync(path.join(caches, "p"), { recursive: true });
    mkdirSync(path.join(caches, "other"));
    const v = voice({ caches });
    await v.choose("tinyasr");
    expect((await v.status()).active).toBeNull();
    await v.download("parakeet");
    await v.download("tinyasr");
    await v.remove("parakeet");
    expect(await v.status()).toMatchObject({ active: "tinyasr", models: [{ state: "none" }, { state: "ready" }] });
    expect(readdirSync(caches)).toEqual(["other"]);
    await v.remove("tinyasr");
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
    await v.download("tinyasr");
    const noise = Float32Array.from({ length: 48_000 }, (_, i) => 0.03 * Math.sin(i * i));
    const click = Float32Array.from({ length: 48_000 }, (_, i) => (i > 9000 && i < 9400 ? 0.5 : 0));
    for (const quiet of [new Float32Array(48_000), noise, click, new Float32Array(0)]) expect(await v.transcribe(quiet)).toBe("");
    expect(await v.transcribe(speech)).toBe("Дякую за перегляд!");
  });

  it("refuses a recording longer than five minutes", async () => {
    const v = voice();
    await v.download("tinyasr");
    await expect(v.transcribe(new Float32Array(16_000 * 301))).rejects.toThrow("too long");
  });
});
