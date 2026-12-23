import { useEffect, useState } from "preact/hooks";
import { withTransition } from "./motion";

export type Route =
  | { page: "new" }
  | { page: "welcome" }
  | { page: "eval"; id?: string }
  | { page: "series"; id: string }
  | { page: "session"; id: string; tab: "stream" | "report" | "map" }
  | { page: "dossier"; id: string; name: string };

export function parse(pathname: string): Route {
  if (/^\/welcome\/?$/.test(pathname)) return { page: "welcome" };
  const e = /^\/eval(?:\/([^/]+))?\/?$/.exec(pathname);
  if (e) return { page: "eval", ...(e[1] ? { id: decodeURIComponent(e[1]) } : {}) };
  const series = /^\/series\/([^/]+)\/?$/.exec(pathname);
  if (series) return { page: "series", id: decodeURIComponent(series[1]!) };
  const d = /^\/s\/([^/]+)\/research\/([^/]+)\/?$/.exec(pathname);
  if (d) return { page: "dossier", id: decodeURIComponent(d[1]!), name: decodeURIComponent(d[2]!) };
  const m = /^\/s\/([^/]+)(?:\/(report|map))?\/?$/.exec(pathname);
  if (m) return { page: "session", id: decodeURIComponent(m[1]!), tab: (m[2] as "report" | "map" | undefined) ?? "stream" };
  return { page: "new" };
}

export function href(r: Route): string {
  if (r.page === "new") return "/";
  if (r.page === "welcome") return "/welcome";
  if (r.page === "eval") return r.id ? `/eval/${encodeURIComponent(r.id)}` : "/eval";
  if (r.page === "series") return `/series/${encodeURIComponent(r.id)}`;
  if (r.page === "dossier") return `/s/${encodeURIComponent(r.id)}/research/${encodeURIComponent(r.name)}`;
  const base = `/s/${encodeURIComponent(r.id)}`;
  return r.tab === "stream" ? base : `${base}/${r.tab}`;
}

export function navigate(to: string): void {
  if (to === location.pathname) return;
  history.pushState(null, "", to);
  withTransition(() => {
    dispatchEvent(new PopStateEvent("popstate"));
    window.scrollTo(0, 0);
  }, "page");
}

export function useRoute(): Route {
  const [route, setRoute] = useState(() => parse(location.pathname));
  useEffect(() => {
    const on = () => withTransition(() => setRoute(parse(location.pathname)), "page");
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
  navigate(url.pathname);
}
