import { useCallback, useRef, useState } from "preact/hooks";
import { entryOf, firstEntry, Kept, type EntryState } from "./trail";

export const kept = new Kept();

/** The current history entry; the first one gets its state here. */
export function currentEntry(): EntryState {
  const known = entryOf(history.state);
  if (known) return known;
  const first = firstEntry();
  history.replaceState(first, "");
  return first;
}

/** Like useState, but going back to this page finds the value as it was left. */
export function useKept<T>(name: string, initial: T | (() => T)): [T, (next: T | ((prev: T) => T)) => void] {
  const key = useRef("");
  key.current ||= currentEntry().key;
  const [value, setValue] = useState<T>(() => (kept.has(key.current, name) ? kept.get<T>(key.current, name)! : typeof initial === "function" ? (initial as () => T)() : initial));
  const set = useCallback((next: T | ((prev: T) => T)) => {
    setValue((prev) => {
      const v = typeof next === "function" ? (next as (prev: T) => T)(prev) : next;
      kept.set(key.current, name, v);
      return v;
    });
  }, []);
  return [value, set];
}

interface Anchor {
  top: number;
  /** In a chat the heights off the screen are guesses, so the message at the top is what counts. */
  child?: number;
  dy?: number;
}

const RESTORE_MS = 3000;
/** The two message lists and the report's and the map's scrollers differ in what is around them. */
const nameOf = (el: Element): string => (el.matches(".chat-scroll") ? (el.closest(".rounds") ? ".rounds .chat-scroll" : ".chat .chat-scroll") : `.${el.classList[el.matches(".pane-body") ? 1 : 0]}`);

function anchorOf(el: Element): Anchor {
  const col = el.matches(".chat-scroll") ? el.firstElementChild : null;
  if (!col) return { top: el.scrollTop };
  const edge = el.getBoundingClientRect().top;
  const child = [...col.children].findIndex((c) => c.getBoundingClientRect().bottom > edge);
  return child < 0 ? { top: el.scrollTop } : { top: el.scrollTop, child, dy: col.children[child]!.getBoundingClientRect().top - edge };
}

const names = new Set<string>();
const moved = new Set<Element>();
/** The entry whose page is on the screen; history already names the next one when the old page is saved. */
let shown = "";

/** Notes what gets scrolled. Where to is read once, on leaving: reading it on every event costs frames. */
export function watchScroll(): void {
  shown = currentEntry().key;
  document.addEventListener("scroll", (e) => e.target instanceof Element && moved.add(e.target), { capture: true, passive: true });
}

/** The address changed and the old page is still there: remembers where it was scrolled. */
export function leavePage(): void {
  const { key } = currentEntry();
  if (key === shown) return;
  for (const el of moved) {
    if (!el.isConnected || !el.classList.length || !el.closest(".main, .ob")) continue;
    const atEnd = el.matches(".chat-scroll") && el.scrollHeight - el.scrollTop - el.clientHeight < 160;
    names.add(nameOf(el));
    kept.set(shown, nameOf(el), atEnd ? undefined : anchorOf(el));
  }
  moved.clear();
  shown = key;
}

/** After going back: scrolls once the page has loaded enough to reach the place, unless the reader moves first. */
export function restoreScroll(): void {
  const { key } = currentEntry();
  const wanted = new Map([...names].flatMap((n) => (kept.get<Anchor>(key, n) ? [[n, { ...kept.get<Anchor>(key, n)! }] as const] : [])));
  if (!wanted.size) return;
  const until = performance.now() + RESTORE_MS;
  const steady = new Map<string, number>();
  let stopped = false;
  const stop = () => (stopped = true);
  const inputs = ["wheel", "pointerdown", "keydown", "touchstart"] as const;
  for (const type of inputs) addEventListener(type, stop, { capture: true, passive: true });
  const step = () => {
    if (stopped || !wanted.size || performance.now() > until || currentEntry().key !== key) {
      for (const type of inputs) removeEventListener(type, stop, { capture: true });
      return;
    }
    for (const [name, a] of wanted) {
      const el = document.querySelector(`.main ${name}, .ob ${name}`);
      if (!el) continue;
      const child = a.child === undefined ? undefined : el.firstElementChild?.children[a.child];
      if (a.child !== undefined && !child) continue;
      const off = child ? child.getBoundingClientRect().top - el.getBoundingClientRect().top - a.dy! : a.top - el.scrollTop;
      if (Math.abs(off) >= 1) {
        if (!child && el.scrollHeight - el.clientHeight < a.top) continue;
        el.scrollTop += off;
        steady.set(name, 0);
      } else if ((steady.get(name) ?? 0) > 5) wanted.delete(name);
      else steady.set(name, (steady.get(name) ?? 0) + 1);
    }
    requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}
