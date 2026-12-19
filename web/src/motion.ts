/**
 * Smooth state changes. Where the browser supports the View Transitions API (Chrome/Edge 111+,
 * Safari 18+, Firefox 144+, Electron), the change morphs between the old and the new layout;
 * elsewhere it applies at once and the CSS enter animations still soften it.
 */
type ViewTransitionDoc = Document & { startViewTransition?: (cb: () => Promise<void> | void) => { finished: Promise<void> } };

export const reducedMotion = (): boolean => matchMedia("(prefers-reduced-motion: reduce)").matches;

let running: Promise<void> | null = null;

/** `page` slides the whole view; `local` (default) keeps the page still and morphs the named parts;
 * `space` also names the home screen's parts, only for the switch (see styles.css). */
export function withTransition(update: () => void, kind: "page" | "local" | "space" = "local"): void {
  const doc = document as ViewTransitionDoc;
  // A second click during a transition just applies: queuing them would feel laggy.
  if (!doc.startViewTransition || reducedMotion() || running || document.visibilityState !== "visible") {
    update();
    return;
  }
  const root = document.documentElement;
  root.dataset.vt = kind;
  running = doc
    .startViewTransition(async () => {
      update();
      // Preact renders in a microtask; a macrotask later the new DOM is in place.
      await new Promise((r) => setTimeout(r, 0));
    })
    .finished.catch(() => {})
    .finally(() => {
      running = null;
      delete root.dataset.vt;
    });
}
