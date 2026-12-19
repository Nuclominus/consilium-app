import { useEffect, useRef, useState } from "preact/hooks";
import { t } from "../i18n";

const WIDTH_KEY = "consilium-sidebar-width";
export const SIDEBAR_DEFAULT = 248;
const MIN = 200;
const STEP = 16;

/** The sidebar may take at most a quarter of the window. */
const maxWidth = () => Math.max(MIN, Math.floor(window.innerWidth / 4));
const clamp = (w: number) => Math.round(Math.min(maxWidth(), Math.max(MIN, w)));

function stored(): number {
  try {
    const v = Number(localStorage.getItem(WIDTH_KEY));
    return Number.isFinite(v) && v > 0 ? v : SIDEBAR_DEFAULT;
  } catch {
    return SIDEBAR_DEFAULT;
  }
}

function save(w: number) {
  try {
    if (w === SIDEBAR_DEFAULT) localStorage.removeItem(WIDTH_KEY);
    else localStorage.setItem(WIDTH_KEY, String(w));
  } catch {
    // Private mode: lasts until reload.
  }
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
  const start = useRef<{ x: number; w: number } | null>(null);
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
        start.current = { x: e.clientX, w: shown };
        setDragging(true);
      }}
      onPointerMove={(e) => {
        if (!start.current) return;
        setWanted(clamp(start.current.w + e.clientX - start.current.x));
      }}
      onPointerUp={(e) => {
        if (!start.current) return;
        set(start.current.w + e.clientX - start.current.x);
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
