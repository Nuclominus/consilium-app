import { describe, expect, it } from "vitest";
import { checkLink, checkLinks, extractUrls, isPrivateHost } from "../src/report/links.js";

/** A fetch that answers from a table: url → [status, location?]; anything else throws ENOTFOUND. */
function fakeFetch(table: Record<string, [number, string?]>, calls: string[] = []): typeof fetch {
  return (async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push(`${init?.method} ${url}`);
    const hit = table[url];
    if (!hit) throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ENOTFOUND" } });
    const [status, location] = hit;
    return new Response(null, { status, headers: location ? { location } : {} });
  }) as typeof fetch;
}

describe("cited links", () => {
  it("pulls unique URLs out of source lines, without trailing punctuation", () => {
    expect(extractUrls(["Docs: https://a.example/x.", "(https://a.example/x)", "see https://b.example/y?q=1, and more", "no link"])).toEqual([
      "https://a.example/x",
      "https://b.example/y?q=1",
    ]);
  });

  it("tells open, dead and closed links apart", async () => {
    const f = fakeFetch({
      "https://ok.example/": [200],
      "https://gone.example/": [404],
      "https://wall.example/": [403],
      "https://head.example/": [405],
    });
    expect(await checkLink("https://ok.example/", { fetch: f })).toEqual({ url: "https://ok.example/", state: "ok", code: 200 });
    expect((await checkLink("https://gone.example/", { fetch: f })).state).toBe("broken");
    expect((await checkLink("https://wall.example/", { fetch: f })).state).toBe("blocked");
    expect((await checkLink("https://nowhere.example/", { fetch: f })).state).toBe("broken");
  });

  it("retries with GET when HEAD is not allowed", async () => {
    const calls: string[] = [];
    const f = (async (input: string | URL, init?: RequestInit) => {
      calls.push(`${init?.method}`);
      return new Response(null, { status: init?.method === "HEAD" ? 405 : 200 });
    }) as typeof fetch;
    expect((await checkLink("https://x.example/", { fetch: f })).state).toBe("ok");
    expect(calls).toEqual(["HEAD", "GET"]);
  });

  it("follows redirects but never to a private host", async () => {
    const f = fakeFetch({
      "https://short.example/a": [301, "https://long.example/article"],
      "https://long.example/article": [200],
      "https://evil.example/": [302, "http://127.0.0.1:4317/api/sessions"],
    });
    expect(await checkLink("https://short.example/a", { fetch: f })).toEqual({ url: "https://short.example/a", state: "ok", code: 200, finalUrl: "https://long.example/article" });
    expect((await checkLink("https://evil.example/", { fetch: f })).state).toBe("skipped");
  });

  it("does not call local or private addresses at all", async () => {
    const calls: string[] = [];
    const f = fakeFetch({}, calls);
    for (const u of ["http://localhost:4317/", "http://192.168.1.1/", "http://[::1]/", "http://printer.local/", "file:///etc/passwd"]) {
      expect((await checkLink(u, { fetch: f })).state).toBe("skipped");
    }
    expect(calls).toEqual([]);
    expect(isPrivateHost("example.com")).toBe(false);
    expect(isPrivateHost("172.20.0.1")).toBe(true);
  });

  it("checks a list a few at a time, keeping its order", async () => {
    const f = fakeFetch({ "https://a.example/": [200], "https://b.example/": [404] });
    const r = await checkLinks(["https://a.example/", "https://b.example/"], { fetch: f, concurrency: 2 });
    expect(r.links.map((l) => l.state)).toEqual(["ok", "broken"]);
  });
});

describe("SessionManager.checkLinks", () => {
  it("checks a saved session's cited links and returns the result with the session", async () => {
    const { mkdtemp } = await import("node:fs/promises");
    const os = await import("node:os");
    const path = await import("node:path");
    const { SessionManager } = await import("../src/server/sessions.js");
    const { BUILTIN_DIR } = await import("../src/config/load.js");
    const { fakeFactory } = await import("./fakes/fake-agent.js");
    const root = await mkdtemp(path.join(os.tmpdir(), "consilium-links-"));
    const sessions = new SessionManager({ sessionsDir: path.join(root, "s"), createAgent: fakeFactory().factory, ledger: null, configDirs: { builtin: BUILTIN_DIR, user: path.join(root, "u") } });
    const id = await sessions.start({ question: "q?", panel: "smoke" });
    for (let i = 0; i < 200 && (await sessions.get(id))?.status !== "done"; i++) await new Promise((r) => setTimeout(r, 25));

    const calls: string[] = [];
    const r = await sessions.checkLinks(id, { fetch: fakeFetch({ "https://example.com": [200] }, calls) });
    expect(r?.links).toEqual([{ url: "https://example.com", state: "ok", code: 200 }]);
    expect(calls).toEqual(["HEAD https://example.com"]);
    expect((await sessions.get(id))?.links?.links[0]?.state).toBe("ok");
    expect(await sessions.checkLinks("no-such-session")).toBeNull();
  });
});
