import { describe, expect, it } from "vitest";
import { chartTable, parseChart, withChartTables, withoutChartTables } from "../src/report/chart.js";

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
});
