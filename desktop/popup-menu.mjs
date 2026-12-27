// Context menus the page asks for: what it sends is checked and turned into an Electron menu template.

const MAX_ITEMS = 200;
const text = (v, max) => (typeof v === "string" && v ? v.slice(0, max) : undefined);

/**
 * @param {unknown} items
 * @param {(id: string) => void} pick
 * @returns {Electron.MenuItemConstructorOptions[]}
 */
export function menuTemplate(items, pick, depth = 0) {
  if (!Array.isArray(items) || depth > 2) return [];
  /** @type {Electron.MenuItemConstructorOptions[]} */
  const out = [];
  for (const item of items.slice(0, MAX_ITEMS)) {
    if (!item || typeof item !== "object") continue;
    if (item.type === "separator") {
      out.push({ type: "separator" });
      continue;
    }
    const label = text(item.label, 200);
    if (!label) continue;
    const enabled = item.enabled !== false;
    const toolTip = text(item.hint, 300);
    if (Array.isArray(item.submenu)) out.push({ label, enabled, toolTip, submenu: menuTemplate(item.submenu, pick, depth + 1) });
    else if (typeof item.id === "string") out.push({ label, enabled, toolTip, ...(typeof item.checked === "boolean" ? { type: "radio", checked: item.checked } : {}), click: () => pick(item.id) });
  }
  return out;
}

/** A point of the page in the window's own points, or null. */
export function menuPoint(at, zoom = 1) {
  const { x, y } = at && typeof at === "object" ? at : {};
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  return { x: Math.max(0, Math.round(x * zoom)), y: Math.max(0, Math.round(y * zoom)) };
}
