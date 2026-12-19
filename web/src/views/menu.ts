import { useEffect, useRef, useState } from "preact/hooks";

/**
 * One open menu at a time inside `root`: a click outside it or Escape closes it.
 * Returns the open menu's name and a toggle.
 */
export function useMenus<T extends string>() {
  const [open, setOpen] = useState<T | null>(null);
  const root = useRef<HTMLElement>(null);
  // A menu that opens downward stops at the window's bottom edge and scrolls inside.
  useEffect(() => {
    if (!open || !root.current) return;
    for (const el of root.current.querySelectorAll<HTMLElement>(".menu:not(.up)")) {
      el.style.maxHeight = `${Math.max(220, innerHeight - el.getBoundingClientRect().top - 12)}px`;
    }
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      // A dropdown's list lives in document.body but belongs to the menu that opened it.
      const n = e.target as Element;
      if (root.current && !root.current.contains(n) && !n.closest?.(".dropdown-list")) setOpen(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(null);
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);
  return {
    open,
    root,
    set: setOpen,
    toggle: (name: T) => setOpen((cur) => (cur === name ? null : name)),
  };
}
