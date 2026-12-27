import type { ComponentChildren, HTMLAttributes, RefObject } from "preact";
import { useLayoutEffect, useRef } from "preact/hooks";

const CHOSEN = ':scope > :is([aria-current="page"], [aria-pressed="true"], [aria-checked="true"], [aria-selected="true"])';

type Props = Omit<HTMLAttributes<HTMLElement>, "class" | "ref"> & {
  as?: "div" | "span" | "nav";
  class?: string;
  /** The raised round capsule of a page's main tabs. */
  capsule?: boolean;
  root?: RefObject<HTMLElement | null>;
  children: ComponentChildren;
};

/** A segmented switch: one pill slides to whichever option is chosen. */
export function Seg({ as: Tag = "div", class: extra, capsule, root, children, ...rest }: Props) {
  const own = useRef<HTMLElement>(null);
  const box = root ?? own;
  const pill = useRef<HTMLElement>(null);
  const place = () => {
    const el = pill.current;
    if (!el || !box.current) return;
    const on = box.current.querySelector<HTMLElement>(CHOSEN);
    box.current.toggleAttribute("data-pill", !!on?.offsetWidth);
    if (!on?.offsetWidth) return void el.classList.remove("placed");
    el.style.width = `${on.offsetWidth}px`;
    el.style.height = `${on.offsetHeight}px`;
    el.style.transform = `translate(${on.offsetLeft}px, ${on.offsetTop}px)`;
    // The first time it only appears: there is nowhere to slide from.
    if (!el.classList.contains("placed")) {
      void el.offsetWidth;
      el.classList.add("placed");
    }
  };
  useLayoutEffect(place);
  useLayoutEffect(() => {
    const watch = new ResizeObserver(place);
    watch.observe(box.current!);
    return () => watch.disconnect();
  }, []);
  return (
    // @ts-expect-error -- the ref fits each of the three tags
    <Tag ref={box} class={`seg${capsule ? " capsule" : ""}${extra ? ` ${extra}` : ""}`} {...rest}>
      <i class="seg-pill" aria-hidden="true" ref={pill} />
      {children}
    </Tag>
  );
}
