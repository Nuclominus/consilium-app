/** Keeps the dots inside the rounded track. */
const at = (c: number) => `${4 + c * 92}%`;

/** Confidence from round to round on one track: hollow for the opening, filled for the final. */
export function Trail({ color, points, label, titles }: { color: string; points: number[]; label: string; titles?: string[] }) {
  const lo = Math.min(...points);
  const hi = Math.max(...points);
  const last = points.length - 1;
  return (
    <span class="trail" role="img" aria-label={label} style={`--seat:${color}`}>
      <span class="line" style={`left:${at(lo)};width:${(hi - lo) * 92}%`} />
      {points.map((c, k) => (
        <span key={k} class={`pt${k === 0 ? " first" : ""}${k === last && last > 0 ? " last" : ""}`} style={`left:${at(c)}`} title={titles?.[k]} />
      ))}
    </span>
  );
}
