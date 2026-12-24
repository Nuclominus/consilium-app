import { locale, t } from "../i18n";
import { PROVIDER_NAMES } from "../model";
import type { SessionDetail } from "../types";

type Tokens = NonNullable<SessionDetail["tokensUsed"]>[number];

/** The usage card's tooltip, also on the usage line under the participants table. */
export const usageHint = () => t("Tokens the agents reported over this consilium: fresh input, output, and cache (text the agent had already read, such as its instructions or earlier rounds, which costs much less).");

/** One row per provider that reported tokens, in a stable order. */
export function usageRows(detail: SessionDetail): { provider: string; tokens: Tokens }[] {
  const order = ["claude", "gemini", "gpt"];
  const rank = (p: string) => (order.indexOf(p) + 1 || order.length + 1);
  return [...(detail.tokensUsed ?? [])].sort((a, b) => rank(a.provider) - rank(b.provider)).map((tokens) => ({ provider: tokens.provider, tokens }));
}

/** Everything the agent processed: fresh input, cache reads and writes, and output. */
export function tokenTotal(x: Tokens): number {
  return x.input + x.output + x.cachedRead + x.cachedWrite;
}

/** The three parts of the token ribbon, in drawing order. */
function tokenParts(x: Tokens): { key: "in" | "out" | "cache"; label: string; n: number }[] {
  return [
    { key: "in", label: t("input"), n: x.input },
    { key: "out", label: t("output"), n: x.output },
    { key: "cache", label: t("cache"), n: x.cachedRead + x.cachedWrite },
  ];
}

/** A bar split into input, output and cache; each part is as wide as its share of the total. */
const TokenBar = ({ tokens, thin }: { tokens: Tokens; thin?: boolean }) => (
  <span class={`token-bar${thin ? " thin" : ""}`} role="img" aria-label={tokenParts(tokens).map((p) => `${p.label} ${compact(p.n)}`).join(", ")}>
    {tokenParts(tokens).map((p) => (p.n > 0 ? <i key={p.key} class={p.key} style={`flex-grow:${p.n}`} title={`${p.label}: ${p.n.toLocaleString(locale())}`} /> : null))}
  </span>
);

/** The rail's usage card: the consilium's total with its split, then a thin bar per agent. */
export function UsageCard({ rows }: { rows: { provider: string; tokens: Tokens }[] }) {
  const sum: Tokens = { provider: "", input: 0, output: 0, cachedRead: 0, cachedWrite: 0 };
  for (const { tokens: x } of rows) {
    sum.input += x.input;
    sum.output += x.output;
    sum.cachedRead += x.cachedRead;
    sum.cachedWrite += x.cachedWrite;
  }
  return (
    <section class="rail-card usage-card" title={usageHint()}>
      <div class="rail-label">{t("Usage")}</div>
      <div class="rail-big">
        <b>{compact(tokenTotal(sum))}</b>
        <span>{t("tokens in total")}</span>
      </div>
      <TokenBar tokens={sum} />
      <div class="token-legend">
        {tokenParts(sum).map((p) => (
          <span key={p.key}>
            <i class={p.key} />
            {p.label} <b>{compact(p.n)}</b>
          </span>
        ))}
      </div>
      {rows.length > 1 &&
        rows.map((u) => (
          <div class="usage-row" key={u.provider}>
            <div class="kv">
              <span>{PROVIDER_NAMES[u.provider] ?? u.provider}</span>
              <span>{compact(tokenTotal(u.tokens))}</span>
            </div>
            <TokenBar tokens={u.tokens} thin />
          </div>
        ))}
    </section>
  );
}

/** "412K" in English, the same compact form in the UI language. */
export function compact(n: number): string {
  return n.toLocaleString(locale(), { notation: "compact", maximumFractionDigits: 1 });
}
