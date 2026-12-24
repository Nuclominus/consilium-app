import type { ComponentChildren } from "preact";

/** Shows or hides its content with a fade and a height change, so the rows below glide instead of jumping. */
export function FoldBox({ open, children }: { open: boolean; children: ComponentChildren }) {
  return (
    <span class="fold-box" data-open={open} aria-hidden={!open} inert={!open}>
      <span>{children}</span>
    </span>
  );
}
