/** What went wrong, in a few words. Agents' errors may carry raw JSON; the full text stays in transcript.json. */
export function shortError(raw: string, t: (text: string) => string): string {
  const kind = /^(rate_limit|auth|timeout|spawn|protocol|cancelled|unknown): /.exec(raw)?.[1];
  if (/requires? (usage|extra) credits|credits_required/i.test(raw)) return t("the model needs paid usage credits");
  if (/overloaded/i.test(raw)) return t("the model is overloaded");
  if (kind === "rate_limit") return t("the model's limit has run out");
  if (kind === "auth") return t("the agent is not signed in or has no access");
  if (kind === "timeout") return t("no answer in time");
  if (kind === "spawn" || raw.startsWith("failed to start")) return t("the agent did not start");
  const text = (kind ? raw.slice(kind.length + 2) : raw).split("\n")[0]!.replace(/:?\s*[{[]\s*["{[].*$/, "").replace(/https?:\/\/\S+/g, "").replace(/\s+/g, " ").trim();
  if (!text || text === "undefined") return t("agent error");
  return text.length > 120 ? `${text.slice(0, 119).trimEnd()}…` : text;
}
