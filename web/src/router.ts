import { useEffect, useState } from "preact/hooks";
import { host } from "./host";
import { currentEntry, leavePage, restoreScroll, watchScroll } from "./kept";
import { withTransition } from "./motion";
import { firstEntry, insteadOf, nextEntry } from "./trail";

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

/** Sections of the settings window. */
export const SETTINGS_SECTIONS = ["general", "agents", "voice", "sessions", "limits", "access"] as const;
export type SettingsSection = (typeof SETTINGS_SECTIONS)[number];

export type Route =
  | { page: "new" }
  | { page: "welcome" }
  | { page: "panels" }
  | { page: "settings"; section?: SettingsSection }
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
  const settings = /^\/settings(?:\/([a-z]+))?\/?$/.exec(pathname);
  if (settings) {
    const section = SETTINGS_SECTIONS.find((s) => s === settings[1]);
    return { page: "settings", ...(section ? { section } : {}) };
  }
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
  if (r.page === "settings") return r.section ? `/settings/${r.section}` : "/settings";
  if (r.page === "eval") return r.id ? `/eval/${encodeURIComponent(r.id)}` : "/eval";
  if (r.page === "series") return `/series/${encodeURIComponent(r.id)}`;
  if (r.page === "decisions") return "/decisions";
  if (r.page === "search") return withQuery("/search", { q: r.q, in: r.kind, s: r.id });
  if (r.page === "dossier") return `/s/${encodeURIComponent(r.id)}/research/${encodeURIComponent(r.name)}`;
  const base = `/s/${encodeURIComponent(r.id)}`;
  return r.tab === "stream" ? base : withQuery(`${base}/${r.tab}`, r.tab === "report" && r.find ? { q: r.find.q, at: r.find.at, ask: r.find.ask } : {});
}

/** The tabs of one session: only the page's content changes, so nothing around it moves and Back does not stop at them. */
export const sameSession = (a: Route, b: Route): boolean => a.page === "session" && b.page === "session" && a.id === b.id;

const here = (): string => location.pathname + location.search;

export function navigate(to: string, { replace = false } = {}): void {
  if (to === here()) return;
  const target = new URL(to, location.href);
  const from = parse(location.pathname, location.search);
  const next = parse(target.pathname, target.search);
  const inPlace = sameSession(from, next);
  const entry = currentEntry();
  // The main screen is the root: nothing is behind it, and going from session to session does not move away from it.
  if (next.page === "new") history[replace ? "replaceState" : "pushState"](firstEntry(), "", to);
  else if (inPlace || replace) history.replaceState(entry, "", to);
  else if (from.page === "session" && next.page === "session") history.replaceState(insteadOf(entry), "", to);
  else history.pushState(nextEntry(entry, here()), "", to);
  const show = () => dispatchEvent(new PopStateEvent("popstate"));
  if (inPlace) return void show();
  withTransition(() => {
    show();
    window.scrollTo(0, 0);
  }, "page");
}

export const canGoBack = (): boolean => currentEntry().depth > 0;

/** One step back inside the app; `otherwise` when this is where it started. */
export function goBack(otherwise?: string): void {
  if (canGoBack()) history.back();
  else if (otherwise) navigate(otherwise, { replace: true });
}

export function useRoute(): Route {
  const [route, setRoute] = useState(() => parse(location.pathname, location.search));
  useEffect(() => {
    let shown = route;
    const on = (e: PopStateEvent) => {
      leavePage();
      const next = parse(location.pathname, location.search);
      const inPlace = sameSession(shown, next);
      shown = next;
      if (inPlace) setRoute(next);
      else withTransition(() => setRoute(next), "page");
      if (e.isTrusted) restoreScroll();
    };
    const onKey = (e: KeyboardEvent) => {
      if (host.platform !== "darwin" || !e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
      if (e.code !== "BracketLeft" && e.code !== "BracketRight") return;
      e.preventDefault();
      if (e.code === "BracketLeft") goBack();
      else history.forward();
    };
    watchScroll();
    addEventListener("popstate", on);
    addEventListener("keydown", onKey);
    return () => {
      removeEventListener("popstate", on);
      removeEventListener("keydown", onKey);
    };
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
