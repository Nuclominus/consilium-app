import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { htmlToText, prepareMaterials, slug } from "../src/materials/materials.js";
import { createSessionDir } from "../src/session/store.js";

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

  it("fails on a missing file", async () => {
    const work = await mkdtemp(path.join(os.tmpdir(), "consilium-work-"));
    await expect(prepareMaterials(work, { files: ["/nope/missing.md"], urls: [] })).rejects.toThrow(/not found/);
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
