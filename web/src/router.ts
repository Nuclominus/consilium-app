import { useEffect, useState } from "preact/hooks";
import { withTransition } from "./motion";

/** The place in a report that a search result leads to. */
export interface Find {
  /** What was searched for: every match in the report is marked. */
  q: string;
  /** Text of the place to scroll to, as it stands in the report. */
  at: string;
  /** Opens the question field addressed to this seat (or "moderator"). */
  ask?: string;
}

/** Search hits of one kind; absent for all of them. */
export type SearchKind = "conclusion" | "position" | "dispute" | "source" | "question";
const SEARCH_KINDS: readonly string[] = ["conclusion", "position", "dispute", "source", "question"] satisfies SearchKind[];

export type Route =
  | { page: "new" }
  | { page: "welcome" }
  | { page: "panels" }
  | { page: "eval"; id?: string }
  | { page: "series"; id: string }
  | { page: "decisions" }
  | { page: "search"; q: string; kind?: SearchKind; id?: string }
  | { page: "session"; id: string; tab: "stream" | "report" | "map"; find?: Find }
  | { page: "dossier"; id: string; name: string };

const withQuery = (path: string, params: Record<string, string | undefined>): string => {
  const query = new URLSearchParams(Object.entries(params).filter((x): x is [string, string] => !!x[1])).toString();
  return query ? `${path}?${query}` : path;
};

export function parse(pathname: string, search = ""): Route {
  const params = new URLSearchParams(search);
  if (/^\/search\/?$/.test(pathname)) {
    const kind = params.get("in");
    const id = params.get("s");
    return { page: "search", q: params.get("q") ?? "", ...(kind && SEARCH_KINDS.includes(kind) ? { kind: kind as SearchKind } : {}), ...(id ? { id } : {}) };
  }
  if (/^\/welcome\/?$/.test(pathname)) return { page: "welcome" };
  if (/^\/panels\/?$/.test(pathname)) return { page: "panels" };
  const e = /^\/eval(?:\/([^/]+))?\/?$/.exec(pathname);
  if (e) return { page: "eval", ...(e[1] ? { id: decodeURIComponent(e[1]) } : {}) };
  const series = /^\/series\/([^/]+)\/?$/.exec(pathname);
  if (series) return { page: "series", id: decodeURIComponent(series[1]!) };
  if (/^\/decisions\/?$/.test(pathname)) return { page: "decisions" };
  const d = /^\/s\/([^/]+)\/research\/([^/]+)\/?$/.exec(pathname);
  if (d) return { page: "dossier", id: decodeURIComponent(d[1]!), name: decodeURIComponent(d[2]!) };
  const m = /^\/s\/([^/]+)(?:\/(report|map))?\/?$/.exec(pathname);
  if (m) {
    const q = params.get("q");
    const ask = params.get("ask");
    const find = q && m[2] === "report" ? { find: { q, at: params.get("at") ?? "", ...(ask ? { ask } : {}) } } : {};
    return { page: "session", id: decodeURIComponent(m[1]!), tab: (m[2] as "report" | "map" | undefined) ?? "stream", ...find };
  }
  return { page: "new" };
}

export function href(r: Route): string {
  if (r.page === "new") return "/";
  if (r.page === "welcome") return "/welcome";
  if (r.page === "panels") return "/panels";
  if (r.page === "eval") return r.id ? `/eval/${encodeURIComponent(r.id)}` : "/eval";
  if (r.page === "series") return `/series/${encodeURIComponent(r.id)}`;
  if (r.page === "decisions") return "/decisions";
  if (r.page === "search") return withQuery("/search", { q: r.q, in: r.kind, s: r.id });
  if (r.page === "dossier") return `/s/${encodeURIComponent(r.id)}/research/${encodeURIComponent(r.name)}`;
  const base = `/s/${encodeURIComponent(r.id)}`;
  return r.tab === "stream" ? base : withQuery(`${base}/${r.tab}`, r.tab === "report" && r.find ? { q: r.find.q, at: r.find.at, ask: r.find.ask } : {});
}

export function navigate(to: string): void {
  if (to === location.pathname + location.search) return;
  history.pushState(null, "", to);
  withTransition(() => {
    dispatchEvent(new PopStateEvent("popstate"));
    window.scrollTo(0, 0);
  }, "page");
}

export function useRoute(): Route {
  const [route, setRoute] = useState(() => parse(location.pathname, location.search));
  useEffect(() => {
    const on = () => withTransition(() => setRoute(parse(location.pathname, location.search)), "page");
    addEventListener("popstate", on);
    return () => removeEventListener("popstate", on);
  }, []);
  return route;
}

/** Same-app links without a page reload. */
export function onLinkClick(e: MouseEvent): void {
  const a = (e.target as HTMLElement).closest("a");
  if (!a || a.target || e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
  const url = new URL(a.href, location.href);
  if (url.origin !== location.origin || url.pathname.startsWith("/api/")) return;
  e.preventDefault();
  navigate(url.pathname + url.search);
}
