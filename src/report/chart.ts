/**
 * Charts in agent text: a fenced block with the language `chart` that holds one JSON object.
 * The app draws it as SVG (web/src/chart.ts); report.md and dossier files get the same numbers as a
 * Markdown table under the block, so any Markdown viewer still shows the data.
 *
 * Pure string code: used by the prompts, the server and the web UI.
 */

export const CHART_TYPES = ["bar", "hbar", "stacked", "line"] as const;
export type ChartType = (typeof CHART_TYPES)[number];

export interface ChartSeries {
  name: string;
  /** One value per x label; null where the source gives no number. */
  data: (number | null)[];
}

export interface ChartSpec {
  type: ChartType;
  title: string;
  unit?: string;
  x: string[];
  series: ChartSeries[];
  source?: string;
}

export const CHART_LIMITS = { labels: 24, series: 6, text: 120 } as const;

/** Guidance for every prompt that may produce tables and charts. */
export const TABLES_AND_CHARTS_RULES = `Tables and charts:
- When you compare 3 or more options on 2 or more criteria, or give more than 4 related numbers, put them in a Markdown table with a header row. Align numeric columns to the right ("---:").
- When numbers show a comparison or a trend that is easier to see than to read, you may add a chart: a fenced code block with the language "chart" holding one JSON object, for example
\`\`\`chart
{"type":"bar","title":"Median latency at 5k RPS","unit":"ms","x":["p50","p95","p99"],"series":[{"name":"Go","data":[4.1,11,23]},{"name":"Rust","data":[2.6,6.4,9.8]}],"source":"TechEmpower Round 23"}
\`\`\`
- "type" is one of: "bar" (grouped columns), "hbar" (horizontal bars, for long labels or rankings), "stacked" (parts of a whole), "line" (a trend over time or another ordered axis).
- "x" holds 1 to ${CHART_LIMITS.labels} labels; "series" holds 1 to ${CHART_LIMITS.series} series, each with exactly one number per label (null where there is no data). Numbers are plain JSON numbers: no units, no thousands separators, no ranges. Put the unit in "unit".
- Chart only numbers that the sources or the discussion give, and name them in "source". Never invent, estimate or round up numbers to fill a chart; if the data is incomplete, use null or write a table instead.
- Do not repeat a chart's numbers in a separate table: the app and the saved files already show a chart's data as a table under it.
- At most 3 charts. No ASCII art, Mermaid or images.`;

const isText = (v: unknown, max: number = CHART_LIMITS.text): v is string => typeof v === "string" && v.trim().length > 0 && v.length <= max;

/** The spec from a chart block's body, or null when it is not a chart the app can draw. */
export function parseChart(body: string): ChartSpec | null {
  let raw: unknown;
  try {
    raw = JSON.parse(body.trim());
  } catch {
    return null;
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  const type = CHART_TYPES.find((t) => t === o.type);
  if (!type || !isText(o.title)) return null;
  if (!Array.isArray(o.x) || !o.x.length || o.x.length > CHART_LIMITS.labels) return null;
  const x = o.x.map((l) => (typeof l === "number" ? String(l) : l));
  if (!x.every((l) => isText(l, 60))) return null;
  if (!Array.isArray(o.series) || !o.series.length || o.series.length > CHART_LIMITS.series) return null;
  const series: ChartSeries[] = [];
  for (const s of o.series as unknown[]) {
    if (!s || typeof s !== "object") return null;
    const { name, data } = s as Record<string, unknown>;
    if (!isText(name, 60) || !Array.isArray(data) || data.length !== x.length) return null;
    if (!data.every((v) => v === null || (typeof v === "number" && Number.isFinite(v)))) return null;
    series.push({ name: name.trim(), data: data as (number | null)[] });
  }
  if (!series.some((s) => s.data.some((v) => v !== null))) return null;
  if (type === "stacked" && series.some((s) => s.data.some((v) => v !== null && v < 0))) return null;
  const spec: ChartSpec = { type, title: o.title.trim(), x: (x as string[]).map((l) => l.trim()), series };
  if (isText(o.unit, 20)) spec.unit = o.unit.trim();
  if (isText(o.source, 300)) spec.source = o.source.trim();
  return spec;
}

/** A number as an agent would write it in a table: plain, without float noise. */
export function plainNumber(v: number | null): string {
  if (v === null) return "–";
  return String(Number(v.toPrecision(12)));
}

const cell = (s: string) => s.replace(/\|/g, "\\|").replace(/\s+/g, " ");

/** The chart's numbers as a Markdown table: labels down the side, one column per series. */
export function chartTable(spec: ChartSpec): string {
  const head = `| ${cell(spec.unit ? `${spec.title}, ${spec.unit}` : spec.title)} | ${spec.series.map((s) => cell(s.name)).join(" | ")} |`;
  const rule = `|---|${spec.series.map(() => "---:").join("|")}|`;
  const rows = spec.x.map((label, i) => `| ${cell(label)} | ${spec.series.map((s) => plainNumber(s.data[i] ?? null)).join(" | ")} |`);
  return [head, rule, ...rows, ...(spec.source ? ["", `*${cell(spec.source)}*`] : [])].join("\n");
}

/** A table cell that holds only a number ("0.77", "0,77", "77%", "−3", "1 200"), or null. */
export function cellNumber(text: string): number | null {
  const m = /^\s*([-−–]?)\s*(\d{1,3}(?:[ \u00a0\u202f]\d{3})+|\d+)(?:[.,](\d+))?\s*(%?)\s*$/.exec(text.replace(/\*\*|__/g, ""));
  if (!m) return null;
  const v = Number(`${m[1] ? "-" : ""}${m[2]!.replace(/\D/g, "")}${m[3] ? `.${m[3]}` : ""}`);
  return Number.isFinite(v) ? v : null;
}

/**
 * Whether a table holds the same numbers as a chart (in any orientation, or as percents of
 * fractions), so showing both would only repeat them. Cells that are not plain numbers are ignored.
 */
export function tableRepeatsChart(cells: string[], spec: ChartSpec): boolean {
  const chart = spec.series.flatMap((s) => s.data.filter((v): v is number => v !== null));
  const table = cells.map(cellNumber).filter((v): v is number => v !== null);
  if (chart.length < 2 || table.length !== chart.length) return false;
  const key = (vs: number[], k: number) => vs.map((v) => Math.round(v * k * 1e4) / 1e4).sort((a, b) => a - b).join(",");
  const want = key(chart, 1);
  return [1, 0.01, 100].some((k) => key(table, k) === want);
}

/** Body cells (no header row) of the Markdown table in these lines, or null when they are not one table. */
function tableCells(lines: string[]): string[] | null {
  if (lines.length < 3 || !lines.every((l) => /^\s*\|.*\|\s*$/.test(l))) return null;
  if (!/^\s*\|(\s*:?-{3,}:?\s*\|)+\s*$/.test(lines[1]!)) return null;
  return lines.slice(2).flatMap((l) => l.trim().slice(1, -1).split(/(?<!\\)\|/));
}

/** Calls back for every chart block that parses, with the index of its closing fence line. Blocks inside other fences are skipped. */
function eachChart(lines: string[], found: (closeLine: number, spec: ChartSpec, openLine: number) => void): void {
  let fence: string | null = null;
  let chart: string[] | null = null;
  let open = 0;
  lines.forEach((line, i) => {
    const f = /^ {0,3}(`{3,}|~{3,})[ \t]*([^\s`]*)/.exec(line);
    if (!f) {
      chart?.push(line);
      return;
    }
    if (!fence) {
      fence = f[1]!;
      open = i;
      chart = f[2]!.toLowerCase() === "chart" ? [] : null;
    } else if (!f[2] && f[1]![0] === fence[0] && f[1]!.length >= fence.length) {
      const spec = chart ? parseChart(chart.join("\n")) : null;
      if (spec) found(i, spec, open);
      fence = null;
      chart = null;
    } else {
      chart?.push(line);
    }
  });
}

/** The Markdown table right before line `open` or right after line `close` (blank lines between are fine), as line ranges. */
function adjacentTables(lines: string[], open: number, close: number): [number, number][] {
  const out: [number, number][] = [];
  let end = open - 1;
  while (end >= 0 && !lines[end]!.trim()) end--;
  let start = end;
  while (start > 0 && /^\s*\|/.test(lines[start - 1]!)) start--;
  if (end >= 0 && /^\s*\|/.test(lines[end]!)) out.push([start, end]);
  start = close + 1;
  while (start < lines.length && !lines[start]!.trim()) start++;
  end = start;
  while (end + 1 < lines.length && /^\s*\|/.test(lines[end + 1]!)) end++;
  if (start < lines.length && /^\s*\|/.test(lines[start]!)) out.push([start, end]);
  return out;
}

/** Whether a chart block already has a table with its numbers next to it in the text. */
function hasOwnTable(lines: string[], open: number, close: number, spec: ChartSpec): boolean {
  return adjacentTables(lines, open, close).some(([a, b]) => {
    const cells = tableCells(lines.slice(a, b + 1));
    return !!cells && tableRepeatsChart(cells, spec);
  });
}

/** For Markdown files: puts the data table under every chart block, so the numbers are readable where nothing draws the chart. */
export function withChartTables(md: string): string {
  const lines = md.split("\n");
  const after = new Map<number, string>();
  eachChart(lines, (i, spec, open) => {
    // The author already gave the same numbers as a table next to the chart: one table is enough.
    if (!hasOwnTable(lines, open, i, spec)) after.set(i, chartTable(spec));
  });
  return lines.flatMap((line, i) => (after.has(i) ? [line, "", after.get(i)!] : [line])).join("\n");
}

/** The reverse of withChartTables, for showing a Markdown file in the app, which draws the chart itself. */
export function withoutChartTables(md: string): string {
  const lines = md.split("\n");
  const drop = new Set<number>();
  eachChart(lines, (i, spec) => {
    const table = ["", ...chartTable(spec).split("\n")];
    if (table.every((l, k) => lines[i + 1 + k] === l)) table.forEach((_, k) => drop.add(i + 1 + k));
  });
  return lines.filter((_, i) => !drop.has(i)).join("\n");
}
