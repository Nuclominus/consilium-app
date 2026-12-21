import { describe, expect, it } from "vitest";
import { cellNumber, chartTable, parseChart, tableRepeatsChart, withChartTables, withoutChartTables } from "../src/report/chart.js";

const spec = { type: "bar", title: "Latency", unit: "ms", x: ["p50", "p99"], series: [{ name: "Go", data: [4.1, 23] }, { name: "Rust", data: [2.6, null] }], source: "Bench" };

describe("chart blocks", () => {
  it("parses a valid spec", () => {
    expect(parseChart(JSON.stringify(spec))).toEqual(spec);
  });
  it("accepts numeric labels such as years", () => {
    expect(parseChart(JSON.stringify({ ...spec, type: "line", x: [2025, 2026] }))?.x).toEqual(["2025", "2026"]);
  });
  it("rejects what it cannot draw", () => {
    expect(parseChart("not json")).toBeNull();
    expect(parseChart(JSON.stringify({ ...spec, type: "pie" }))).toBeNull();
    expect(parseChart(JSON.stringify({ ...spec, series: [{ name: "Go", data: [1] }] }))).toBeNull();
    expect(parseChart(JSON.stringify({ ...spec, series: [{ name: "Go", data: ["1", 2] }] }))).toBeNull();
    expect(parseChart(JSON.stringify({ ...spec, series: [{ name: "Go", data: [null, null] }] }))).toBeNull();
    expect(parseChart(JSON.stringify({ ...spec, type: "stacked", series: [{ name: "Go", data: [-1, 2] }] }))).toBeNull();
    expect(parseChart(JSON.stringify({ ...spec, x: Array.from({ length: 25 }, (_, i) => `x${i}`) }))).toBeNull();
  });
  it("writes the numbers as a Markdown table", () => {
    expect(chartTable(parseChart(JSON.stringify(spec))!)).toBe("| Latency, ms | Go | Rust |\n|---|---:|---:|\n| p50 | 4.1 | 2.6 |\n| p99 | 23 | – |\n\n*Bench*");
  });
  it("adds the table under chart blocks in Markdown files only", () => {
    const md = `Text\n\n\`\`\`chart\n${JSON.stringify(spec)}\n\`\`\`\n\nAfter\n\n\`\`\`chart\nbroken\n\`\`\`\n\n\`\`\`\`markdown\n\`\`\`chart\n${JSON.stringify(spec)}\n\`\`\`\n\`\`\`\``;
    const out = withChartTables(md);
    expect(out.match(/\| Latency, ms \|/g)).toHaveLength(1);
    expect(out).toContain("```\n\n| Latency, ms | Go | Rust |");
    expect(out).toContain("```chart\nbroken\n```\n\n````markdown");
  });
  it("takes the added tables out again for the app", () => {
    const md = `Text\n\n\`\`\`chart\n${JSON.stringify(spec)}\n\`\`\`\n\nAfter`;
    expect(withoutChartTables(withChartTables(md))).toBe(md);
    expect(withoutChartTables(md)).toBe(md);
  });
  it("reads plain numbers from table cells", () => {
    expect(cellNumber("0.77")).toBe(0.77);
    expect(cellNumber(" 0,77 ")).toBe(0.77);
    expect(cellNumber("**77%**")).toBe(77);
    expect(cellNumber("−3")).toBe(-3);
    expect(cellNumber("1 200")).toBe(1200);
    expect(cellNumber("Round 1")).toBeNull();
    expect(cellNumber("4–5")).toBeNull();
  });
  const conf = { type: "line", title: "Confidence", x: ["Opening", "Round 1"], series: [{ name: "Analyst (A)", data: [0.77, 0.79] }, { name: "Skeptic (B)", data: [0.78, 0.78] }] };
  it("tells when a table repeats a chart's numbers", () => {
    const c = parseChart(JSON.stringify(conf))!;
    // Transposed, with the labels as text cells.
    expect(tableRepeatsChart(["Analyst (A)", "0.77", "0.79", "Skeptic (B)", "0.78", "0.78"], c)).toBe(true);
    expect(tableRepeatsChart(["Opening", "77%", "78%", "Round 1", "79%", "78%"], c)).toBe(true);
    expect(tableRepeatsChart(["Analyst (A)", "0.77", "0.80", "Skeptic (B)", "0.78", "0.78"], c)).toBe(false);
    expect(tableRepeatsChart(["Analyst (A)", "0.77", "0.79"], c)).toBe(false);
  });
  it("adds no second table when the text already has one with the chart's numbers", () => {
    const own = "| Participant | Opening | Round 1 |\n|---|---:|---:|\n| Analyst (A) | 0.77 | 0.79 |\n| Skeptic (B) | 0.78 | 0.78 |";
    const md = `${own}\n\n\`\`\`chart\n${JSON.stringify(conf)}\n\`\`\`\n\nAfter`;
    expect(withChartTables(md)).toBe(md);
    const other = own.replace("0.79", "0.9");
    expect(withChartTables(`${other}\n\n\`\`\`chart\n${JSON.stringify(conf)}\n\`\`\``)).toContain("| Confidence | Analyst (A) | Skeptic (B) |");
  });
});
