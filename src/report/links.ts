import { isIP } from "node:net";

/** What a check found at one cited link. */
export type LinkState = "ok" | "broken" | "blocked" | "error" | "skipped";

export interface LinkCheck {
  url: string;
  state: LinkState;
  /** HTTP status of the last response, when there was one. */
  code?: number;
  /** Where redirects ended, when that differs from `url`. */
  finalUrl?: string;
}

export interface LinksReport {
  checkedAt: string;
  links: LinkCheck[];
}

const URL_RE = /https?:\/\/[^\s)<>"'\]]+/g;

/** Unique http(s) URLs in the texts, without trailing punctuation, in order of first mention. */
export function extractUrls(texts: string[]): string[] {
  const seen = new Set<string>();
  for (const text of texts) {
    for (const m of text.matchAll(URL_RE)) {
      const url = m[0].replace(/[.,;:!?]+$/, "");
      // Kept as written, so the report can match its own links against the results.
      if (URL.canParse(url)) seen.add(url);
    }
  }
  return [...seen];
}

/**
 * Hosts on this machine or the local network are not checked: a cited link must not make the app
 * call its own server or the person's router.
 */
export function isPrivateHost(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) return true;
  if (isIP(host) === 4) {
    const [a, b] = host.split(".").map(Number) as [number, number];
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
  }
  if (isIP(host) === 6) return host === "::1" || host === "::" || host.startsWith("fc") || host.startsWith("fd") || host.startsWith("fe80") || host.startsWith("::ffff:");
  return false;
}

const BLOCKED = new Set([401, 402, 403, 429, 451, 999]);
const BROKEN = new Set([404, 410]);

function stateOf(code: number): LinkState {
  if (code >= 200 && code < 400) return "ok";
  if (BROKEN.has(code)) return "broken";
  if (BLOCKED.has(code)) return "blocked";
  return "error";
}

/** Opens one link: HEAD first, GET when the server does not answer HEAD properly. */
export async function checkLink(url: string, opts: { timeoutMs?: number; fetch?: typeof fetch } = {}): Promise<LinkCheck> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { url, state: "broken" };
  }
  if (!/^https?:$/.test(parsed.protocol) || isPrivateHost(parsed.hostname)) return { url, state: "skipped" };
  const doFetch = opts.fetch ?? fetch;
  const signal = AbortSignal.timeout(opts.timeoutMs ?? 10_000);
  /** Follows redirects by hand, so that none of them leads to a private host. */
  const request = async (method: "HEAD" | "GET"): Promise<{ status: number; at: string } | "private"> => {
    let at = url;
    for (let hop = 0; hop < 6; hop++) {
      const res = await doFetch(at, {
        method,
        redirect: "manual",
        signal,
        headers: { "user-agent": "Mozilla/5.0 (Macintosh) Consilium link check", accept: "text/html,application/pdf,*/*;q=0.8" },
      });
      // Only the status matters: do not download the page.
      await res.body?.cancel().catch(() => {});
      const location = res.status >= 300 && res.status < 400 ? res.headers.get("location") : null;
      if (!location) return { status: res.status, at };
      const nextUrl = new URL(location, at);
      if (!/^https?:$/.test(nextUrl.protocol) || isPrivateHost(nextUrl.hostname)) return "private";
      at = nextUrl.toString();
    }
    // Too many redirects.
    return { status: 0, at };
  };
  try {
    let res = await request("HEAD");
    if (res !== "private" && (res.status === 405 || res.status === 501 || res.status === 403 || res.status >= 500)) res = await request("GET");
    if (res === "private") return { url, state: "skipped" };
    return { url, state: stateOf(res.status), ...(res.status ? { code: res.status } : {}), ...(res.at !== url ? { finalUrl: res.at } : {}) };
  } catch (err) {
    const code = (err as { cause?: { code?: string } }).cause?.code;
    // A name that does not resolve is a dead link; a timeout or reset says nothing about the page.
    return { url, state: code === "ENOTFOUND" ? "broken" : "error" };
  }
}

/** Checks the links a few at a time; at most `limit` of them. */
export async function checkLinks(urls: string[], opts: { timeoutMs?: number; fetch?: typeof fetch; concurrency?: number; limit?: number } = {}): Promise<LinksReport> {
  const list = urls.slice(0, opts.limit ?? 80);
  const out: LinkCheck[] = new Array(list.length);
  let next = 0;
  const worker = async () => {
    while (next < list.length) {
      const i = next++;
      out[i] = await checkLink(list[i]!, opts);
    }
  };
  await Promise.all(Array.from({ length: Math.min(opts.concurrency ?? 6, list.length) }, worker));
  return { checkedAt: new Date().toISOString(), links: out };
}
