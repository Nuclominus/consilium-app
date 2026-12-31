/** The right panel of a session: what is remembered about it, and where it fits. */

export const PANEL_KEY = "consilium-session-panel";
export type PanelTab = "positions" | "numbers" | "about";

export interface PanelState {
  open: boolean;
  tab: PanelTab;
}

/** Open on the positions until the person hides it. Written as "about" or "closed:about". */
export function readPanel(saved: string | null): PanelState {
  const [first, second] = (saved ?? "").split(":");
  const saw = first === "closed" ? second : first;
  const tab = saw === "about" || saw === "numbers" ? saw : "positions";
  return { open: first !== "closed", tab };
}

export const writePanel = (s: PanelState): string => (s.open ? s.tab : `closed:${s.tab}`);

export const CHAT_WIDTH = 430;
export const PANEL_WIDTH = 292;
/** The report beside the chat, and the page beside the panel, stay at least this wide. */
const PAGE_MIN = 470;

export interface Layout {
  /** Beside the page, or over it when there is no room. */
  chat: "none" | "column" | "over";
  panel: "none" | "column" | "over";
}

/**
 * `peek`: the person asked for the panel where it does not fit, so it opens over the page.
 * That is not remembered: a wide window should not find it closed, or a narrow one covered.
 */
export function layoutFor(width: number, want: { chat: boolean; panel: boolean; peek: boolean }): Layout {
  const chat = !want.chat ? "none" : width >= CHAT_WIDTH + PAGE_MIN ? "column" : "over";
  const room = width - (chat === "column" ? CHAT_WIDTH : 0);
  const panel = want.panel && room >= PANEL_WIDTH + PAGE_MIN ? "column" : want.peek ? "over" : "none";
  return { chat, panel };
}
