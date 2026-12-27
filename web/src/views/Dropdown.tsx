import type { ComponentChildren } from "preact";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "preact/hooks";
import { createPortal } from "preact/compat";
import { Icon } from "./icons";

export interface DropdownOption {
  value: string;
  label: string;
  title?: string;
  icon?: ComponentChildren;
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
  action,
}: {
  value: string;
  groups: DropdownGroup[];
  onChange: (v: string) => void;
  label: string;
  display?: string;
  /** "wide" fills its container, and its list is as wide as the button. */
  variant?: "field" | "quiet" | "wide";
  /** A command after the options, behind a divider. */
  action?: { label: string; run: () => void };
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [pos, setPos] = useState<{
    left: number;
    top?: number;
    bottom?: number;
    minWidth: number;
    maxWidth?: number;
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
  const choose = (i: number) => {
    if (flat[i]) return pick(flat[i].value);
    if (!action || i !== flat.length) return;
    close();
    action.run();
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
      ...(variant === "wide" ? { maxWidth: r.width } : {}),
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
    const last = action ? flat.length : flat.length - 1;
    const keys: Record<string, () => void> = {
      ArrowDown: () => setActive((i) => Math.min(last, i + 1)),
      ArrowUp: () => setActive((i) => Math.max(0, i - 1)),
      Home: () => setActive(0),
      End: () => setActive(last),
      Enter: () => choose(active),
      " ": () => choose(active),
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
        role="combobox"
        aria-haspopup="listbox"
        aria-controls={open ? id : undefined}
        aria-activedescendant={open && active >= 0 ? `${id}-${active}` : undefined}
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
            id={id}
            class={`dropdown-list${variant === "wide" ? " wide" : ""}`}
            role="listbox"
            aria-label={label}
            style={{
              left: `${pos.left}px`,
              ...(pos.top !== undefined
                ? { top: `${pos.top}px` }
                : { bottom: `${pos.bottom}px` }),
              minWidth: `${pos.minWidth}px`,
              ...(pos.maxWidth ? { maxWidth: `${pos.maxWidth}px` } : {}),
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
                      id={`${id}-${idx}`}
                      data-i={idx}
                      role="option"
                      aria-selected={o.value === value}
                      class={`dropdown-option${idx === active ? " active" : ""}`}
                      title={o.title}
                      onPointerEnter={() => setActive(idx)}
                      onClick={() => pick(o.value)}
                    >
                      {o.icon && <span class="dropdown-icon">{o.icon}</span>}
                      {o.label}
                    </div>
                  );
                })}
              </div>
            ))}
            {action && (
              <div
                id={`${id}-${flat.length}`}
                data-i={flat.length}
                role="option"
                aria-selected={false}
                class={`dropdown-option action${flat.length === active ? " active" : ""}`}
                onPointerEnter={() => setActive(flat.length)}
                onClick={() => choose(flat.length)}
              >
                {action.label}
              </div>
            )}
          </div>,
          document.body,
        )}
    </span>
  );
}
