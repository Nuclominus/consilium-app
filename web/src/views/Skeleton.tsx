/**
 * Shimmering placeholders: they hold the size of what is still loading, so the layout does not jump
 * when it arrives.
 */
export function Skel({ w = "100%", h = "1em", r, class: cls = "" }: { w?: string | number; h?: string | number; r?: string | number; class?: string }) {
  const size = (v: string | number) => (typeof v === "number" ? `${v}px` : v);
  return <span class={`skel ${cls}`.trim()} aria-hidden="true" style={`width:${size(w)};height:${size(h)}${r !== undefined ? `;border-radius:${size(r)}` : ""}`} />;
}
