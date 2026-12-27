import type { ComponentChildren } from "preact";
import { useLayoutEffect, useRef } from "preact/hooks";

/** Follows its content's height smoothly, whatever replaces that content. */
export function AutoHeight({ children }: { children: ComponentChildren }) {
  const outer = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const fit = () => {
      // A hidden page has no heights; growing from zero on the way back would be a jump.
      if (inner.current!.offsetParent) outer.current!.style.height = `${inner.current!.offsetHeight}px`;
    };
    fit();
    const watch = new ResizeObserver(fit);
    watch.observe(inner.current!);
    return () => watch.disconnect();
  }, []);
  return (
    <div class="auto-height" ref={outer}>
      <div ref={inner}>{children}</div>
    </div>
  );
}
