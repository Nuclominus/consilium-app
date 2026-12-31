import { mkdtemp, mkdir, readdir, readFile, realpath, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { attachmentsFor } from "../src/materials/attachments.js";
import { htmlToText, isProjectDir, isSecretFile, type LeftOut, prepareMaterials, RefusedFilesError, slug } from "../src/materials/materials.js";
import { createSessionDir } from "../src/session/store.js";
import { serverError } from "../web/src/errors.js";

describe("materials", () => {
  it("copies files and folders, skipping junk dirs", async () => {
    const src = await mkdtemp(path.join(os.tmpdir(), "consilium-src-"));
    await writeFile(path.join(src, "a.md"), "A");
    await mkdir(path.join(src, "docs", "node_modules"), { recursive: true });
    await writeFile(path.join(src, "docs", "b.md"), "B");
    await writeFile(path.join(src, "docs", "node_modules", "x.js"), "X");
    const work = await mkdtemp(path.join(os.tmpdir(), "consilium-work-"));
    const m = await prepareMaterials(work, { files: [path.join(src, "a.md"), path.join(src, "docs")], urls: [] });
    expect(m.map((x) => x.path).sort()).toEqual(["materials/a.md", "materials/docs/b.md"]);
  });

  it("downloads URLs as text", async () => {
    const work = await mkdtemp(path.join(os.tmpdir(), "consilium-work-"));
    const fakeFetch = (async () => new Response("<html><script>x</script><h1>Title</h1><p>Body &amp; more</p></html>", { headers: { "content-type": "text/html" } })) as typeof fetch;
    const m = await prepareMaterials(work, { files: [], urls: ["https://example.com/page"] }, fakeFetch);
    expect(m[0]!.path).toMatch(/^materials\/url-1-example-com-page\.md$/);
    const text = await readFile(path.join(work, m[0]!.path), "utf8");
    expect(text).toContain("Title\nBody & more");
    expect(text).not.toContain("script");
  });

  it("saves linked PDFs and images as files, whatever type the server names, and shows them to the agents", async () => {
    const work = await mkdtemp(path.join(os.tmpdir(), "consilium-work-"));
    const files: Record<string, [Buffer, string]> = {
      "https://example.com/spec.pdf": [Buffer.from("%PDF-1.7\n\xff\x00\xfe", "latin1"), "application/octet-stream"],
      "https://example.com/pic": [Buffer.from("\x89PNG\r\n\x1a\n\x00\xff", "latin1"), "image/png"],
    };
    const fakeFetch = (async (url: string) => new Response(new Uint8Array(files[url]![0]), { headers: { "content-type": files[url]![1] } })) as typeof fetch;
    const m = await prepareMaterials(work, { files: [], urls: Object.keys(files) }, fakeFetch);
    expect(m.map((x) => x.path)).toEqual(["materials/url-1-example-com-spec-pdf.pdf", "materials/url-2-example-com-pic.png"]);
    for (const x of m) expect(await readFile(path.join(work, x.path))).toEqual(files[x.source]![0]);
    expect(attachmentsFor(m, work).map((a) => a.mimeType)).toEqual(["application/pdf", "image/png"]);
  });

  it("refuses a link to another binary file and says which one", async () => {
    const work = await mkdtemp(path.join(os.tmpdir(), "consilium-work-"));
    const zip = (async () => new Response(new Uint8Array([80, 75, 3, 4, 0, 0, 255]), { headers: { "content-type": "application/zip" } })) as typeof fetch;
    const failure = await prepareMaterials(work, { files: [], urls: ["https://example.com/a.zip"] }, zip).catch((e: Error) => e.message);
    expect(failure).toMatch(/^unsupported link: https:\/\/example\.com\/a\.zip \(application\/zip\)/);
    const shown = serverError(failure as string, (text, vars) => `${text} ${Object.values(vars ?? {}).join(" ")}`);
    expect(shown).toMatch(/^Consilium cannot read .* https:\/\/example\.com\/a\.zip application\/zip$/);
  });

  it("stops reading a link that is too large", async () => {
    const work = await mkdtemp(path.join(os.tmpdir(), "consilium-work-"));
    let sent = 0;
    const endless = new ReadableStream<Uint8Array>({ pull: (c) => (sent++, c.enqueue(new Uint8Array(1024 * 1024).fill(65))) });
    await expect(prepareMaterials(work, { files: [], urls: ["https://example.com/big"] }, (async () => new Response(endless)) as typeof fetch)).rejects.toThrow("materials exceed 50 MB");
    expect(sent).toBeLessThan(60);
  });

  it("finds a path that starts with ~ in the home folder", async () => {
    const home = await mkdtemp(path.join(os.tmpdir(), "consilium-home-"));
    await writeFile(path.join(home, "note.md"), "N");
    const work = await mkdtemp(path.join(os.tmpdir(), "consilium-work-"));
    vi.stubEnv("HOME", home);
    vi.stubEnv("USERPROFILE", home);
    const m = await prepareMaterials(work, { files: ["~/note.md"], urls: [] }).finally(() => vi.unstubAllEnvs());
    expect(m).toMatchObject([{ path: "materials/note.md", source: path.join(home, "note.md") }]);
  });

  it("fails on a missing file", async () => {
    const work = await mkdtemp(path.join(os.tmpdir(), "consilium-work-"));
    await expect(prepareMaterials(work, { files: ["/nope/missing.md"], urls: [] })).rejects.toThrow(/not found/);
  });

  it("refuses secrets an outside agent names, also behind a link, and says which", async () => {
    const src = await realpath(await mkdtemp(path.join(os.tmpdir(), "consilium-src-")));
    const work = await mkdtemp(path.join(os.tmpdir(), "consilium-work-"));
    await mkdir(path.join(src, ".SSH"));
    for (const f of [".env", "server.key", "ok.md", ".env.example", ".SSH/config"]) await writeFile(path.join(src, f), "x");
    await symlink(path.join(src, ".env"), path.join(src, "notes.md"));
    const at = (f: string) => path.join(src, f);
    const refused = await prepareMaterials(work, { files: [".env", "server.key", "notes.md", ".SSH", ".SSH/config", "ok.md"].map(at), urls: [], noSecrets: true }).catch((e: Error) => e);
    expect(refused).toBeInstanceOf(RefusedFilesError);
    const lines = (refused as Error).message.split("\n").filter((l) => l.startsWith("- "));
    expect(lines).toEqual([`- ${at(".env")}`, `- ${at("server.key")}`, `- ${at("notes.md")} (a link to ${at(".env")})`, `- ${at(".SSH")}`, `- ${at(".SSH/config")}`]);
    expect(await readdir(work)).toEqual([]);
    const fine = await prepareMaterials(work, { files: [at("ok.md"), at(".env.example")], urls: [], noSecrets: true });
    expect(fine.map((m) => m.path)).toEqual(["materials/ok.md", "materials/.env.example"]);
  });

  it("refuses the places in the home folder where programs keep sign-ins, but not the documents there", async () => {
    const home = await realpath(await mkdtemp(path.join(os.tmpdir(), "consilium-home-")));
    const put = async (f: string) => {
      await mkdir(path.dirname(path.join(home, f)), { recursive: true });
      await writeFile(path.join(home, f), "x");
      return path.join(home, f);
    };
    const closed = await Promise.all([".config/consilium/connections.json", ".codex/auth.json", ".claude/.credentials.json", ".claude.json", "Library/Cookies/a.txt", "app/.git/config", "app/.envrc", ".zsh_history", ".azure/token.json", ".claude.json.backup", "moved/auth.json"].map(put));
    const open = await Promise.all([".claude/plans/plan.md", "Library/Mobile Documents/note.md", "app/.config/ok.md", "app/auth.json", ".codex/worktrees/a/app.ts"].map(put));
    vi.stubEnv("HOME", home);
    vi.stubEnv("USERPROFILE", home);
    vi.stubEnv("CODEX_HOME", path.join(home, "moved"));
    const work = await mkdtemp(path.join(os.tmpdir(), "consilium-work-"));
    try {
      for (const f of closed) await expect(prepareMaterials(work, { files: [f], urls: [], noSecrets: true }), f).rejects.toThrow(RefusedFilesError);
      expect(await prepareMaterials(work, { files: open, urls: [], noSecrets: true })).toHaveLength(5);
      // HOME may itself be a link, and macOS has a second name for the same disk.
      const alias = path.join(work, "home");
      await symlink(home, alias);
      vi.stubEnv("HOME", alias);
      vi.stubEnv("USERPROFILE", alias);
      for (const f of [closed[0]!, path.join(alias, ".config/consilium/connections.json"), `/System/Volumes/Data${closed[0]!}`]) expect(isSecretFile(f), f).toBe(true);
      expect([home, path.dirname(home), "/", "/System", "/System/Volumes", "/System/Volumes/Data", path.join(home, ".config"), path.join(home, "app")].map(isProjectDir)).toEqual([false, false, false, false, false, false, false, true]);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("leaves secrets and links out of an outside agent's folders and tells which, but not out of the person's", async () => {
    const src = await mkdtemp(path.join(os.tmpdir(), "consilium-src-"));
    const folder = path.join(src, "app");
    await mkdir(path.join(folder, "credentials"), { recursive: true });
    await mkdir(path.join(folder, ".aws"));
    for (const f of ["README.md", ".env", "credentials/how-to.md", "credentials/tls.pem", ".aws/config", "../outside.md"]) await writeFile(path.join(folder, f), "x");
    await symlink(path.join(src, "outside.md"), path.join(folder, "link.md"));
    await symlink(src, path.join(folder, "up"));
    await symlink(folder, path.join(src, "alias"));
    const work = await mkdtemp(path.join(os.tmpdir(), "consilium-work-"));
    const leftOut: LeftOut[] = [];
    // A linked folder is copied too, so nothing in the session leads back to the original.
    const m = await prepareMaterials(work, { files: [path.join(src, "alias")], urls: [], noSecrets: true, onLeftOut: (l) => leftOut.push(...l) });
    expect(m.map((x) => x.path).sort()).toEqual(["materials/alias/README.md", "materials/alias/credentials/how-to.md"]);
    expect(m[0]!.source.startsWith(path.join(src, "alias"))).toBe(true);
    expect((await readdir(path.join(work, "materials", "alias"))).sort()).toEqual(["README.md", "credentials"]);
    expect(await realpath(path.join(work, "materials", "alias"))).toBe(path.join(await realpath(work), "materials", "alias"));
    const inAlias = (f: string) => path.join(src, "alias", f);
    expect(leftOut.sort((a, b) => a.path.localeCompare(b.path))).toEqual(
      [
        { path: inAlias(".aws"), reason: "secret" },
        { path: inAlias(".env"), reason: "secret" },
        { path: inAlias("credentials/tls.pem"), reason: "secret" },
        { path: inAlias("link.md"), reason: "link" },
        { path: inAlias("up"), reason: "link" },
      ].sort((a, b) => a.path.localeCompare(b.path)),
    );
    const own = await prepareMaterials(await mkdtemp(path.join(os.tmpdir(), "consilium-work-")), { files: [folder], urls: [] });
    expect(own.map((x) => x.path)).toContain("materials/app/.env");
  });

  it("slugifies Cyrillic", () => {
    expect(slug("Чи варто переходити на X?")).toBe("чи-варто-переходити-на-x");
    expect(htmlToText("<p>a</p><p>b</p>")).toBe("a\nb");
  });

  it("creates unique session dirs", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "consilium-sessions-"));
    const now = new Date(2026, 11, 7, 10, 5);
    const a = await createSessionDir(root, "Питання", now);
    const b = await createSessionDir(root, "Питання", now);
    expect(path.basename(a)).toBe("2026-12-07-1005-питання");
    expect(path.basename(b)).toBe("2026-12-07-1005-питання-2");
  });
});
