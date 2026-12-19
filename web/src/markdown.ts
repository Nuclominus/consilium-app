import DOMPurify from "dompurify";
import { Marked } from "marked";
import { parseChart, type ChartSpec } from "../../src/report/chart";
import { ChartColors, chartHtml } from "./chart";

// Charts found while parsing one text; read back after sanitizing (renderMarkdown is synchronous).
let charts: ChartSpec[] = [];
// Changes on every parse, so raw HTML in agent text cannot forge a placeholder.
let nonce = "";

const marked = new Marked({
  gfm: true,
  breaks: false,
  renderer: {
    code({ text, lang }) {
      if ((lang ?? "").trim().toLowerCase() !== "chart") return false;
      const spec = parseChart(text);
      if (!spec) return false;
      // A placeholder that survives sanitizing; the SVG goes in after it.
      return `<div data-chart="${nonce}-${charts.push(spec) - 1}"></div>\n`;
    },
  },
});

// Agent text is untrusted: sanitize, and open links outside the app without a referrer.
DOMPurify.addHook("afterSanitizeAttributes", (node) => {
  if (node.tagName === "A") {
    const href = node.getAttribute("href") ?? "";
    if (/^https?:/i.test(href)) {
      node.setAttribute("target", "_blank");
      node.setAttribute("rel", "noopener noreferrer");
    } else if (!href.startsWith("#")) {
      // Relative links (e.g. materials/README.md) point into the session folder, not the app.
      node.removeAttribute("href");
    }
  }
});

export function renderMarkdown(md: string): string {
  charts = [];
  nonce = Math.random().toString(36).slice(2, 10);
  const html = marked.parse(md, { async: false });
  const found = charts;
  charts = [];
  const clean = DOMPurify.sanitize(html, { USE_PROFILES: { html: true }, FORBID_TAGS: ["style", "img", "form", "input", "button"], FORBID_ATTR: ["style"] });
  const colors = new ChartColors();
  return (
    clean
      // Wide tables scroll inside their frame instead of stretching the pane.
      .replace(/<table>/g, '<div class="table-wrap"><table>')
      .replace(/<\/table>/g, "</table></div>")
      .replace(/<div data-chart="([a-z0-9]+)-(\d+)"><\/div>/g, (m, n: string, i: string) => {
        const spec = n === nonce ? found[Number(i)] : undefined;
        return spec ? chartHtml(spec, colors) : m;
      })
  );
}
