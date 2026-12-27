import { plainNumber, type ChartSpec } from "../../src/report/chart";
import { locale, t } from "./i18n";

/**
 * Draws a parsed ```chart block as inline SVG. Agent text is untrusted, so the markup is built only
 * from numbers and escaped text, and inserted after sanitizing (see markdown.ts).
 */

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/**
 * Series colours, as a class suffix: the same name keeps its colour across every chart of one text,
 * and a series named after a participant ("Analyst (A)") takes that participant's seat colour, so the
 * chart matches the dots and trails elsewhere in the report.
 */
export interface ChartSeat {
  title: string;
  /** 0 to 7. */
  color: number;
}

export class ChartColors {
  private readonly names = new Map<string, string>();
  private next = 0;
  private readonly seats: ChartSeat[];
  constructor(seats: ChartSeat[] = []) {
    // Without a stance in brackets, so "Analyst" still matches a seat titled "Analyst (for)".
    this.seats = seats.map((s) => ({ ...s, title: s.title.replace(/\s*\([^)]*\)\s*$/, "").trim().toLowerCase() }));
  }
  of(name: string): string {
    const key = name.trim().toLowerCase();
    if (!this.names.has(key)) {
      // The longest matching name wins, so "Analyst" does not take "Business analyst"'s colour.
      const seat = this.seats.reduce<ChartSeat | null>((best, s) => (s.title && key.includes(s.title) && s.title.length > (best?.title.length ?? 0) ? s : best), null);
      this.names.set(key, seat ? `p${seat.color + 1}` : String((this.next++ % 6) + 1));
    }
    return this.names.get(key)!;
  }
}

/** Round tick values from lo to hi, about four steps. */
function ticks(lo: number, hi: number): number[] {
  const span = hi - lo || Math.abs(hi) || 1;
  const raw = span / 4;
  const p = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * p).find((s) => s >= raw)!;
  const out: number[] = [];
  for (let v = Math.floor(lo / step) * step; v < hi + step * 0.999; v += step) out.push(Number(v.toPrecision(12)));
  return out;
}

function fmt(v: number): string {
  const abs = Math.abs(v);
  if (abs >= 1e9) return `${Number((v / 1e9).toPrecision(3))}B`;
  if (abs >= 1e6) return `${Number((v / 1e6).toPrecision(3))}M`;
  if (abs >= 1e4) return `${Number((v / 1e3).toPrecision(3))}k`;
  return v.toLocaleString(locale(), { maximumFractionDigits: 2 });
}

const W = 720;

export function chartHtml(spec: ChartSpec, colors: ChartColors): string {
  const color = spec.series.map((s) => colors.of(s.name));
  const values = spec.series.flatMap((s) => s.data.filter((v): v is number => v !== null));
  let hi = Math.max(0, ...values);
  let lo = Math.min(0, ...values);
  if (spec.type === "stacked") hi = Math.max(0, ...spec.x.map((_, i) => spec.series.reduce((a, s) => a + (s.data[i] ?? 0), 0)));
  if (spec.type === "line" && lo === 0 && values.length) {
    // A line keeps zero in view unless the values sit far from it (then the trend would be a flat line).
    const min = Math.min(...values);
    if (min > (hi - min) * 2) lo = min - (hi - min) * 0.2;
  }
  const scale = ticks(lo, hi);
  lo = scale[0]!;
  hi = scale[scale.length - 1]!;
  const span = hi - lo || 1;
  const unit = spec.unit ? esc(spec.unit) : "";
  const tip = (s: number, i: number) => `<title>${esc(spec.series[s]!.name)} · ${esc(spec.x[i]!)}: ${esc(plainNumber(spec.series[s]!.data[i] ?? null))}${unit ? ` ${unit}` : ""}</title>`;
  let g = "";
  let H: number;

  if (spec.type === "hbar") {
    const n = spec.series.length;
    const longest = Math.max(...spec.x.map((l) => l.length));
    const L = Math.min(220, 24 + longest * 7.2);
    const R = 56;
    const row = n === 1 ? 34 : 14 + n * 14;
    const T = 6;
    H = T + spec.x.length * row + 26;
    const iw = W - L - R;
    const xOf = (v: number) => L + ((v - lo) / span) * iw;
    for (const v of scale) g += `<line class="grid" x1="${xOf(v)}" x2="${xOf(v)}" y1="${T}" y2="${H - 22}"/><text class="tick" x="${xOf(v)}" y="${H - 6}" text-anchor="middle">${fmt(v)}</text>`;
    spec.x.forEach((label, i) => {
      const y0 = T + i * row;
      g += `<text class="cat" x="${L - 10}" y="${y0 + row / 2 + 4}" text-anchor="end">${esc(label)}</text>`;
      const bh = n === 1 ? row * 0.6 : 11;
      spec.series.forEach((s, k) => {
        const v = s.data[i];
        if (v === null || v === undefined) return;
        const y = n === 1 ? y0 + row * 0.2 : y0 + 7 + k * 14;
        const x = Math.min(xOf(0), xOf(v));
        g += `<rect class="c${color[k]}" x="${x}" y="${y}" width="${Math.max(1, Math.abs(xOf(v) - xOf(0)))}" height="${bh}" rx="3">${tip(k, i)}</rect>`;
        if (n === 1) g += `<text class="val" x="${Math.max(xOf(v), xOf(0)) + 6}" y="${y + bh / 2 + 4}">${fmt(v)}</text>`;
      });
    });
    g += `<line class="axis" x1="${xOf(0)}" x2="${xOf(0)}" y1="${T}" y2="${H - 22}"/>`;
  } else {
    H = 250;
    const L = 12 + Math.max(...scale.map((v) => fmt(v).length)) * 7.5;
    const R = 12;
    const T = 10;
    const B = 30;
    const iw = W - L - R;
    const ih = H - T - B;
    const yOf = (v: number) => T + ih - ((v - lo) / span) * ih;
    const band = iw / spec.x.length;
    const every = Math.ceil(spec.x.length / Math.max(1, Math.floor(iw / 64)));
    for (const v of scale) g += `<line class="grid" x1="${L}" x2="${W - R}" y1="${yOf(v)}" y2="${yOf(v)}"/><text class="tick" x="${L - 8}" y="${yOf(v) + 4}" text-anchor="end">${fmt(v)}</text>`;
    spec.x.forEach((label, i) => {
      if (i % every === 0) g += `<text class="cat" x="${L + band * (i + 0.5)}" y="${H - 8}" text-anchor="middle">${esc(label)}</text>`;
    });
    if (spec.type === "bar") {
      const n = spec.series.length;
      const bw = Math.min(30, (band * 0.72) / n);
      spec.series.forEach((s, k) =>
        s.data.forEach((v, i) => {
          if (v === null) return;
          const x = L + band * (i + 0.5) - (n * bw) / 2 + k * bw;
          g += `<rect class="c${color[k]}" x="${x + 1}" y="${Math.min(yOf(v), yOf(0))}" width="${bw - 2}" height="${Math.max(1, Math.abs(yOf(v) - yOf(0)))}" rx="3">${tip(k, i)}</rect>`;
        }),
      );
    } else if (spec.type === "stacked") {
      const bw = Math.min(44, band * 0.6);
      spec.x.forEach((_, i) => {
        let acc = 0;
        spec.series.forEach((s, k) => {
          const v = s.data[i];
          if (!v) return;
          const x = L + band * (i + 0.5) - bw / 2;
          g += `<rect class="c${color[k]} seg" x="${x}" y="${yOf(acc + v)}" width="${bw}" height="${yOf(acc) - yOf(acc + v)}">${tip(k, i)}</rect>`;
          acc += v;
        });
      });
    } else {
      spec.series.forEach((s, k) => {
        // Gaps (null) break the line instead of drawing through missing data.
        let path = "";
        let pen = false;
        s.data.forEach((v, i) => {
          if (v === null) {
            pen = false;
            return;
          }
          path += `${pen ? "L" : "M"}${L + band * (i + 0.5)} ${yOf(v)}`;
          pen = true;
        });
        g += `<path class="line s${color[k]}" d="${path}"/>`;
        s.data.forEach((v, i) => {
          if (v !== null) g += `<circle class="dot s${color[k]}" cx="${L + band * (i + 0.5)}" cy="${yOf(v)}" r="3.5">${tip(k, i)}</circle>`;
        });
      });
    }
    g += `<line class="axis" x1="${L}" x2="${W - R}" y1="${yOf(0) > T + ih ? T + ih : yOf(Math.max(lo, 0))}" y2="${yOf(0) > T + ih ? T + ih : yOf(Math.max(lo, 0))}"/>`;
  }

  const legend = spec.series.length > 1 ? `<div class="chart-legend">${spec.series.map((s, k) => `<span><i class="c${color[k]}"></i>${esc(s.name)}</span>`).join("")}</div>` : "";
  const head = `<th></th>${spec.series.map((s) => `<th align="right">${esc(s.name)}</th>`).join("")}`;
  const rows = spec.x.map((label, i) => `<tr><td>${esc(label)}</td>${spec.series.map((s) => `<td align="right">${s.data[i] === null ? "–" : esc((s.data[i] as number).toLocaleString(locale(), { maximumFractionDigits: 6 }))}</td>`).join("")}</tr>`).join("");
  const table = `<details class="chart-data"><summary>${esc(t("Data as a table"))}</summary><div class="table-wrap"><table><thead><tr>${head}</tr></thead><tbody>${rows}</tbody></table></div></details>`;
  const source = spec.source ? `<div class="chart-source">${esc(t("Source: {source}", { source: spec.source }))}</div>` : "";
  return `<figure class="chart"><figcaption class="chart-title">${esc(spec.title)}${unit ? `<span>, ${unit}</span>` : ""}</figcaption>${legend}<svg viewBox="0 0 ${W} ${Math.round(H)}" role="img" aria-label="${esc(spec.title)}">${g}</svg><div class="chart-foot">${source}${table}</div></figure>`;
}
