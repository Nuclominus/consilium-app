import { useEffect, useRef, useState } from "preact/hooks";
import { t } from "../i18n";
import { readSetting, saveSetting } from "../viewSettings";

const WIDTH_KEY = "consilium-sidebar-width";
export const SIDEBAR_DEFAULT = 248;
const MIN = 200;
const STEP = 16;

/** The sidebar may take at most a quarter of the window. */
const maxWidth = () => Math.max(MIN, Math.floor(window.innerWidth / 4));
const clamp = (w: number) => Math.round(Math.min(maxWidth(), Math.max(MIN, w)));

function stored(): number {
  const v = Number(readSetting(WIDTH_KEY));
  return Number.isFinite(v) && v > 0 ? v : SIDEBAR_DEFAULT;
}

function save(w: number) {
  saveSetting(WIDTH_KEY, w === SIDEBAR_DEFAULT ? null : String(w));
}

/**
 * The draggable right edge of the open sidebar. The width the person chose is kept; what is shown is
 * that width clamped to a quarter of the window, so a narrower window shrinks the sidebar and a wider
 * one gives the chosen width back. Double-click returns to the default width.
 */
export function SidebarResizer() {
  const [wanted, setWanted] = useState(stored);
  const [, setViewport] = useState(0);
  const [dragging, setDragging] = useState(false);
  const start = useRef<{ x: number; w: number; moved: boolean } | null>(null);
  const shown = clamp(wanted);

  useEffect(() => {
    const onResize = () => setViewport(window.innerWidth);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  useEffect(() => {
    document.documentElement.style.setProperty("--side-w", `${shown}px`);
  }, [shown]);

  useEffect(() => {
    document.documentElement.classList.toggle("side-resizing", dragging);
    return () => document.documentElement.classList.remove("side-resizing");
  }, [dragging]);

  const set = (w: number) => {
    const next = clamp(w);
    setWanted(next);
    save(next);
  };

  return (
    <div
      class="side-resizer"
      role="separator"
      aria-orientation="vertical"
      aria-label={t("Sidebar width")}
      aria-valuenow={shown}
      aria-valuemin={MIN}
      aria-valuemax={maxWidth()}
      tabIndex={0}
      title={t("Drag to change the width. Double-click restores the default.")}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
        start.current = { x: e.clientX, w: shown, moved: false };
        setDragging(true);
      }}
      onPointerMove={(e) => {
        if (!start.current || (!start.current.moved && e.clientX === start.current.x)) return;
        start.current.moved = true;
        setWanted(clamp(start.current.w + e.clientX - start.current.x));
      }}
      onPointerUp={(e) => {
        if (!start.current) return;
        // A click without a drag must not replace the chosen width with the narrower one shown now.
        if (start.current.moved || e.clientX !== start.current.x) set(start.current.w + e.clientX - start.current.x);
        start.current = null;
        setDragging(false);
      }}
      onPointerCancel={() => {
        start.current = null;
        setDragging(false);
      }}
      onDblClick={() => set(SIDEBAR_DEFAULT)}
      onKeyDown={(e) => {
        if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
          e.preventDefault();
          set(shown + (e.key === "ArrowRight" ? STEP : -STEP));
        } else if (e.key === "Home") set(MIN);
        else if (e.key === "End") set(maxWidth());
      }}
    />
  );
}
