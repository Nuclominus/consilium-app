import { describe, expect, it } from "vitest";
// @ts-expect-error -- a plain script without types
import { createViewSettings } from "../desktop/view-settings.mjs";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { layoutFor, PANEL_KEY, readPanel, writePanel } from "../web/src/sessionPanel.js";

describe("the session's right panel", () => {
  it("is open on the positions until something else is saved", () => {
    expect(readPanel(null)).toEqual({ open: true, tab: "positions" });
    expect(readPanel("nonsense")).toEqual({ open: true, tab: "positions" });
  });

  it("remembers that it is hidden, and its tab", () => {
    for (const open of [true, false]) for (const tab of ["positions", "about"] as const) expect(readPanel(writePanel({ open, tab }))).toEqual({ open, tab });
  });

  it("is remembered by the desktop app between starts", () => {
    const dir = mkdtempSync(join(tmpdir(), "consilium-panel-"));
    try {
      const file = join(dir, "view.json");
      createViewSettings(file).set(PANEL_KEY, writePanel({ open: false, tab: "about" }));
      expect(readPanel(createViewSettings(file).all()[PANEL_KEY] ?? null)).toEqual({ open: false, tab: "about" });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("stands beside the page only where both fit", () => {
    const want = { chat: false, panel: true, peek: false };
    expect(layoutFor(1100, want).panel).toBe("column");
    expect(layoutFor(640, want).panel).toBe("none");
    expect(layoutFor(640, { ...want, peek: true }).panel).toBe("over");
    expect(layoutFor(1100, { ...want, panel: false }).panel).toBe("none");
  });

  it("gives its place to the chat when all three do not fit", () => {
    expect(layoutFor(1100, { chat: true, panel: true, peek: false })).toEqual({ chat: "column", panel: "none" });
    expect(layoutFor(1300, { chat: true, panel: true, peek: false })).toEqual({ chat: "column", panel: "column" });
    expect(layoutFor(640, { chat: true, panel: true, peek: false })).toEqual({ chat: "over", panel: "none" });
  });
});
