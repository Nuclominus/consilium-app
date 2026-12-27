import DOMPurify from "dompurify";
import { Marked, type Token, type Tokens } from "marked";
import { parseChart, tableRepeatsChart, type ChartSpec } from "../../src/report/chart";
import { ChartColors, chartHtml, type ChartSeat } from "./chart";
import { lang } from "./i18n";
import { TextCache } from "./textCache";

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

/**
 * Drops a table that sits right next to a chart and holds the same numbers: the chart already shows
 * them as a table under it, so the reader would see the data twice (and in two layouts).
 */
function dropRepeatedTables(tokens: Token[]): Token[] {
  const drop = new Set<Token>();
  const near = (i: number, step: number) => {
    for (let k = i + step; k >= 0 && k < tokens.length; k += step) if (tokens[k]!.type !== "space") return tokens[k];
    return undefined;
  };
  tokens.forEach((tok, i) => {
    if (tok.type !== "code" || (tok as Tokens.Code).lang?.trim().toLowerCase() !== "chart") return;
    const spec = parseChart((tok as Tokens.Code).text);
    if (!spec) return;
    for (const other of [near(i, -1), near(i, 1)]) {
      if (other?.type !== "table") continue;
      const cells = (other as Tokens.Table).rows.flatMap((r) => r.map((c) => c.text));
      if (tableRepeatsChart(cells, spec)) drop.add(other);
    }
  });
  return drop.size ? tokens.filter((t) => !drop.has(t)) : tokens;
}

export interface RenderOptions {
  /** Participants' names in seat order: chart series named after one take that seat's colour. */
  seats?: ChartSeat[];
}

// The chat draws every answer again on each live event.
const rendered = new TextCache(400, 8_000_000);

export function renderMarkdown(md: string, opts: RenderOptions = {}): string {
  // A chart's own words and numbers follow the interface language.
  return rendered.get(JSON.stringify([lang(), opts.seats ?? [], md]), () => render(md, opts));
}

function render(md: string, opts: RenderOptions): string {
  charts = [];
  nonce = Math.random().toString(36).slice(2, 10);
  const tokens = marked.lexer(md);
  const html = marked.parser(Object.assign(dropRepeatedTables(tokens), { links: tokens.links }));
  const found = charts;
  charts = [];
  const clean = DOMPurify.sanitize(html, { USE_PROFILES: { html: true }, FORBID_TAGS: ["style", "img", "form", "input", "button"], FORBID_ATTR: ["style"] });
  const colors = new ChartColors(opts.seats);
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
