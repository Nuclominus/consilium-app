import { useEffect, useState } from "preact/hooks";
import type { Space } from "./types";
import { t } from "./i18n";

const CURRENT_KEY = "consilium-space";
const CHANGE = "consilium-space-change";

/** Letter avatars take the logo's seat colours, in the order spaces were added. */
const COLORS = ["var(--seat-1)", "var(--seat-2)", "var(--seat-3)", "var(--seat-4)", "var(--seat-5)", "var(--seat-6)"];

export function spaceColor(spaces: Space[], id: string): string {
  const i = spaces.findIndex((s) => s.id === id);
  return COLORS[(i < 0 ? 0 : i) % COLORS.length]!;
}

export const spaceLetter = (name: string) => (name.match(/[\p{L}\p{N}]/u)?.[0] ?? "?").toUpperCase();

export function SpaceBadge({ space, spaces, size = 22 }: { space: Space | null; spaces: Space[]; size?: number }) {
  return (
    <span
      class={`space-badge${space ? "" : " none"}`}
      aria-hidden="true"
      style={`width:${size}px;height:${size}px;font-size:${Math.round(size * 0.5)}px;${space ? `background:${spaceColor(spaces, space.id)}` : ""}`}
    >
      {space ? spaceLetter(space.name) : "·"}
    </span>
  );
}

export const budgetLabel = (kb: number) => (kb >= 1024 ? `${kb / 1024} MB` : `${kb} KB`);

/** Rough token count of a text budget: about 290k tokens per MB of text (more for Cyrillic). */
export const budgetTokens = (kb: number) => t("≈{n}k tokens", { n: Math.round((kb * 290) / 1024 / 5) * 5 });

/** The space the person works in now (this browser), shared by the sidebar and the home screen. */
export function useCurrentSpace(): [string | null, (id: string | null) => void] {
  const read = () => {
    try {
      return localStorage.getItem(CURRENT_KEY);
    } catch {
      return null;
    }
  };
  const [id, setId] = useState<string | null>(read);
  useEffect(() => {
    const on = () => setId(read());
    addEventListener(CHANGE, on);
    return () => removeEventListener(CHANGE, on);
  }, []);
  const set = (next: string | null) => {
    try {
      if (next) localStorage.setItem(CURRENT_KEY, next);
      else localStorage.removeItem(CURRENT_KEY);
    } catch {
      // Private mode: lasts until reload.
    }
    setId(next);
    dispatchEvent(new Event(CHANGE));
  };
  return [id, set];
}
