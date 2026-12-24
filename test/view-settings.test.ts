import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
// @ts-expect-error -- a plain script without types
import { createViewSettings } from "../desktop/view-settings.mjs";

let dir: string;
let file: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), "consilium-view-"));
  file = path.join(dir, "view-settings.json");
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe("the desktop app's view settings file", () => {
  it("gives the saved values back after a restart", () => {
    const before = createViewSettings(file);
    before.set("consilium-theme", "dark");
    before.set("consilium-sidebar-width", "320");
    before.set("consilium-theme", null);
    expect(createViewSettings(file).all()).toEqual({ "consilium-sidebar-width": "320" });
  });

  it("starts empty without a file or with a damaged one, and can save again", () => {
    expect(createViewSettings(file).all()).toEqual({});
    for (const broken of ["{oops", "null", "[1]", '{"consilium-lang":5,"other":"x"}']) {
      writeFileSync(file, broken);
      expect(createViewSettings(file).all()).toEqual({});
    }
    createViewSettings(file).set("consilium-lang", "en");
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ "consilium-lang": "en" });
  });

  it("starts from the given values until the person chooses", () => {
    expect(createViewSettings(file, { "consilium-lang": "en" }).all()).toEqual({ "consilium-lang": "en" });
    createViewSettings(file).set("consilium-lang", "uk");
    expect(createViewSettings(file, { "consilium-lang": "en" }).all()).toEqual({ "consilium-lang": "uk" });
  });

  it("takes only the page's own settings, as text of a sane size", () => {
    const settings = createViewSettings(file);
    settings.set("other", "x");
    settings.set("__proto__", "x");
    settings.set("consilium-theme", 5);
    settings.set("consilium-theme", "x".repeat(200_000));
    expect(settings.all()).toEqual({});
  });
});

describe("the page's view settings", () => {
  const storage = () => {
    const map = new Map<string, string>();
    return {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => void map.set(k, v),
      removeItem: (k: string) => void map.delete(k),
    };
  };
  const page = () => import("../web/src/viewSettings.js");

  it("reads and writes through the desktop app, not the page's storage", async () => {
    const saveViewSetting = vi.fn();
    const local = storage();
    vi.stubGlobal("localStorage", local);
    vi.stubGlobal("window", { consiliumHost: { viewSettings: { "consilium-theme": "dark" }, saveViewSetting } });
    const { readSetting, saveSetting } = await page();
    expect(readSetting("consilium-theme")).toBe("dark");
    saveSetting("consilium-theme", null);
    saveSetting("consilium-lang", "en");
    expect(readSetting("consilium-theme")).toBeNull();
    expect(readSetting("consilium-lang")).toBe("en");
    expect(saveViewSetting.mock.calls).toEqual([["consilium-theme", null], ["consilium-lang", "en"]]);
    expect(local.getItem("consilium-lang")).toBeNull();
  });

  it("follows a choice made in another window", async () => {
    let tell: (key: string, value: string | null) => void = () => {};
    const saveViewSetting = vi.fn();
    vi.stubGlobal("window", { consiliumHost: { viewSettings: {}, saveViewSetting, onViewSetting: (f: typeof tell) => (tell = f) } });
    const { readSetting } = await page();
    tell("consilium-theme", "dark");
    expect(readSetting("consilium-theme")).toBe("dark");
    tell("consilium-theme", null);
    expect(readSetting("consilium-theme")).toBeNull();
    expect(saveViewSetting).not.toHaveBeenCalled();
  });

  it("keeps using the browser's storage without the desktop app", async () => {
    const local = storage();
    vi.stubGlobal("localStorage", local);
    vi.stubGlobal("window", {});
    const { readSetting, saveSetting } = await page();
    saveSetting("consilium-lang", "en");
    expect(local.getItem("consilium-lang")).toBe("en");
    expect(readSetting("consilium-lang")).toBe("en");
    saveSetting("consilium-lang", null);
    expect(readSetting("consilium-lang")).toBeNull();
  });
});
