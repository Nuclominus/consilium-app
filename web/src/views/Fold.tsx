import type { ComponentChildren } from "preact";

/** Content that folds open and closed by animating its height and fade; always open in print. */
export function Fold({ open, children }: { open: boolean; children: ComponentChildren }) {
  return (
    <div class={`fold${open ? " open" : ""}`} aria-hidden={!open} inert={!open}>
      <div class="fold-in">{children}</div>
    </div>
  );
}
