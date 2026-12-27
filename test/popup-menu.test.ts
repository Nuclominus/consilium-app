import { describe, expect, it } from "vitest";
// @ts-expect-error -- a plain script without types
import { menuPoint, menuTemplate } from "../desktop/popup-menu.mjs";

describe("native menus asked for by the page", () => {
  it("reports the picked item, submenus included", () => {
    const picked: string[] = [];
    const t = menuTemplate([{ id: "a", label: "A" }, { type: "separator" }, { label: "More", submenu: [{ id: "b", label: "B", checked: true }] }], (id: string) => picked.push(id));
    t[0].click();
    t[2].submenu[0].click();
    expect(picked).toEqual(["a", "b"]);
    expect(t[1]).toEqual({ type: "separator" });
    expect(t[2].submenu[0]).toMatchObject({ type: "radio", checked: true });
  });

  it("drops what is not a menu item, and passes on no other options", () => {
    const t = menuTemplate([null, 5, { id: "x" }, { label: "no id" }, { id: "q", label: "Q", role: "quit", accelerator: "Cmd+Q", enabled: false }], () => {});
    expect(t).toHaveLength(1);
    expect(t[0]).toMatchObject({ label: "Q", enabled: false });
    expect(t[0]).not.toHaveProperty("role");
    expect(t[0]).not.toHaveProperty("accelerator");
    expect(menuTemplate("nonsense", () => {})).toEqual([]);
  });

  it("places the menu in window points, whatever the page zoom", () => {
    expect(menuPoint({ x: 100, y: 50.4 }, 1.2)).toEqual({ x: 120, y: 60 });
    expect(menuPoint({ x: "1", y: 2 })).toBeNull();
    expect(menuPoint(null)).toBeNull();
  });
});
