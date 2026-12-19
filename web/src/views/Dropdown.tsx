import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { createPortal } from "preact/compat";
import { Icon } from "./icons";

export interface DropdownOption {
  value: string;
  label: string;
  title?: string;
}

export interface DropdownGroup {
  label?: string;
  options: DropdownOption[];
}

/**
 * A select drawn by the page instead of the system. Native selects inside the app's menus open
 * their list away from the field in Electron and close the menu with Escape. This one puts its
 * list in document.body next to the button (a menu's animation and scrolling would clip it), marks
 * it .dropdown-list so menus do not count a click there as outside, and keeps keyboard use:
 * arrows, Home/End, Enter or Space to pick, Escape to close only itself.
 */
export function Dropdown({
  value,
  groups,
  onChange,
  label,
  display,
  variant,
}: {
  value: string;
  groups: DropdownGroup[];
  onChange: (v: string) => void;
  label: string;
  display?: string;
  variant?: "field" | "quiet";
}) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [pos, setPos] = useState<{
    left: number;
    top?: number;
    bottom?: number;
    minWidth: number;
    maxHeight: number;
  } | null>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const flat = groups.flatMap((g) => g.options);
  const current = flat.find((o) => o.value === value);

  const close = (focus = true) => {
    setOpen(false);
    if (focus) btn.current?.focus();
  };
  const pick = (v: string) => {
    if (v !== value) onChange(v);
    close();
  };

  useLayoutEffect(() => {
    if (!open || !btn.current) return;
    const r = btn.current.getBoundingClientRect();
    const below = innerHeight - r.bottom - 12;
    const above = r.top - 12;
    const up = below < 220 && above > below;
    setPos({
      left: Math.min(r.left, innerWidth - 260),
      minWidth: r.width,
      maxHeight: Math.min(360, Math.max(140, up ? above : below)),
      ...(up ? { bottom: innerHeight - r.top + 4 } : { top: r.bottom + 4 }),
    });
    setActive(
      Math.max(
        0,
        flat.findIndex((o) => o.value === value),
      ),
    );
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      const n = e.target as Node;
      if (!list.current?.contains(n) && !btn.current?.contains(n)) close(false);
    };
    // The list is fixed to where the button was: any scroll or resize outside it closes it.
    const onMove = (e: Event) => {
      if (!list.current?.contains(e.target as Node)) close(false);
    };
    document.addEventListener("pointerdown", onDown, true);
    addEventListener("scroll", onMove, true);
    addEventListener("resize", onMove);
    return () => {
      document.removeEventListener("pointerdown", onDown, true);
      removeEventListener("scroll", onMove, true);
      removeEventListener("resize", onMove);
    };
  }, [open]);

  useEffect(() => {
    // Scroll only the list: scrollIntoView would also scroll the menu around it and close the list.
    const box = list.current;
    const el =
      open && active >= 0
        ? box?.querySelector<HTMLElement>(`[data-i="${active}"]`)
        : null;
    if (!box || !el) return;
    if (el.offsetTop < box.scrollTop) box.scrollTop = el.offsetTop - 4;
    else if (el.offsetTop + el.offsetHeight > box.scrollTop + box.clientHeight)
      box.scrollTop = el.offsetTop + el.offsetHeight - box.clientHeight + 4;
  }, [open, active, pos]);

  const onKey = (e: KeyboardEvent) => {
    if (!open) {
      if (["ArrowDown", "ArrowUp", "Enter", " "].includes(e.key)) {
        e.preventDefault();
        setOpen(true);
      }
      return;
    }
    const last = flat.length - 1;
    const keys: Record<string, () => void> = {
      ArrowDown: () => setActive((i) => Math.min(last, i + 1)),
      ArrowUp: () => setActive((i) => Math.max(0, i - 1)),
      Home: () => setActive(0),
      End: () => setActive(last),
      Enter: () => flat[active] && pick(flat[active]!.value),
      " ": () => flat[active] && pick(flat[active]!.value),
      Escape: () => close(),
      Tab: () => close(false),
    };
    const run = keys[e.key];
    if (!run) return;
    if (e.key !== "Tab") e.preventDefault();
    // Escape closes this list only, not the menu around it.
    e.stopPropagation();
    run();
  };

  let i = -1;
  return (
    <span class={`dropdown ${variant ?? "field"}`} onKeyDown={onKey}>
      <button
        ref={btn}
        type="button"
        class="dropdown-btn"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={label}
        title={current?.title ?? display ?? current?.label}
        onClick={() => setOpen(!open)}
      >
        <span class="dropdown-text">{display ?? current?.label ?? value}</span>
        <Icon name="chevronDown" size={13} stroke={2.2} />
      </button>
      {open &&
        pos &&
        createPortal(
          <div
            ref={list}
            class="dropdown-list"
            role="listbox"
            aria-label={label}
            style={{
              left: `${pos.left}px`,
              ...(pos.top !== undefined
                ? { top: `${pos.top}px` }
                : { bottom: `${pos.bottom}px` }),
              minWidth: `${pos.minWidth}px`,
              maxHeight: `${pos.maxHeight}px`,
            }}
          >
            {groups.map((g, gi) => (
              <div key={gi} role="group" aria-label={g.label}>
                {g.label && <div class="dropdown-group">{g.label}</div>}
                {g.options.map((o) => {
                  i++;
                  const idx = i;
                  return (
                    <div
                      key={o.value}
                      data-i={idx}
                      role="option"
                      aria-selected={o.value === value}
                      class={`dropdown-option${idx === active ? " active" : ""}`}
                      title={o.title}
                      onPointerEnter={() => setActive(idx)}
                      onClick={() => pick(o.value)}
                    >
                      {o.label}
                    </div>
                  );
                })}
              </div>
            ))}
          </div>,
          document.body,
        )}
    </span>
  );
}
