import type { ComponentChildren } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { Glide, type GlidePhase } from "../glide";

/**
 * Like FoldBox, for content that exists only while open and changes its height: the content stays
 * until the box has closed. `waitMs` delays the closing.
 */
export function GlideBox({ open, waitMs = 0, children }: { open: boolean; waitMs?: number; children: ComponentChildren }) {
  const body = useRef<HTMLDivElement>(null);
  const last = useRef<ComponentChildren>(null);
  const [phase, setPhase] = useState<GlidePhase>(open ? "open" : "gone");
  const glide = useRef<Glide | null>(null);
  glide.current ??= new Glide(open, setPhase);
  // Undefined: open from the start, nothing to animate.
  const [height, setHeight] = useState<number | undefined>(open ? undefined : 0);
  // The same vnode while closing, so the content is not computed again.
  if (open) last.current = children;
  useEffect(() => glide.current!.set(open, waitMs), [open, waitMs]);
  useEffect(() => {
    const el = body.current!;
    const watch = new ResizeObserver(() => setHeight(el.offsetHeight));
    watch.observe(el);
    return () => {
      watch.disconnect();
      glide.current!.stop();
    };
  }, []);
  const shown = phase === "open" || phase === "waiting";
  return (
    <div class="glide-box" data-open={shown} style={{ height: shown ? height : 0 }} aria-hidden={!open} inert={!open}>
      <div ref={body}>{open || phase !== "gone" ? last.current : null}</div>
    </div>
  );
}
