import { host, type NativeMenuItem } from "./host";

/** The desktop app shows context menus as real macOS menus; a plain browser has the page's own. */
export const nativeMenus = !!host.popupMenu;

/** Opens a macOS menu under a button (or at a point) and gives the picked item's id, or null. */
export function popup(items: NativeMenuItem[], at: Element | { x: number; y: number }): Promise<string | null> {
  if (!host.popupMenu) return Promise.resolve(null);
  const r = at instanceof Element ? at.getBoundingClientRect() : null;
  return host.popupMenu(items, r ? { x: r.left, y: r.bottom + 5 } : (at as { x: number; y: number })).catch(() => null);
}

/** What a click on `<a href download>` does. */
export function download(url: string): void {
  const a = document.createElement("a");
  a.href = url;
  a.download = "";
  document.body.append(a);
  a.click();
  a.remove();
}
