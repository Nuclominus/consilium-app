import { Skel } from "./Skeleton";
import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import { Fragment, type RefObject } from "preact";
import { PROVIDER_NAMES, chatTitle } from "../model";
import { href } from "../router";
import { SpaceBadge } from "../spaces";
import { isLive, type SeriesSummary, type SessionSummary, type Space, type Usage } from "../types";
import { Icon } from "./icons";
import { Logo } from "./Logo";
import { useMenus } from "./menu";
import { SessionMenu, type SessionAction } from "./SessionMenu";
import { api } from "../api";
import { host } from "../host";
import { SidebarResizer } from "./SidebarResize";
import { locale, t, tn } from "../i18n";
import { SidebarSettings, type Limit } from "./SidebarSettings";
import { UpdateCard } from "./UpdateCard";

const PROVIDERS = ["claude", "gemini", "gpt"];

/** Space groups the person folded and lists of branches they opened (those start folded); kept across launches. */
const FOLDED_KEY = "consilium-sidebar-folded";

function loadFolded(): Set<string> {
  try {
    const v = JSON.parse(localStorage.getItem(FOLDED_KEY) ?? "[]") as unknown;
    return new Set(Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
  } catch {
    return new Set();
  }
}

function limitsOf(usage: Usage | null): Limit[] {
  return PROVIDERS.map((p) => {
    const l = usage?.rateLimits.find((r) => r.provider === p);
    const lim = l?.fiveHour ?? l?.sevenDay;
    const row = usage?.providers.find((r) => r.provider === p);
    const resets = lim?.resetsAt ? new Date(lim.resetsAt).toLocaleString(locale(), { weekday: "short", hour: "2-digit", minute: "2-digit" }) : null;
    const parts = [
      lim ? (l?.fiveHour ? t("5-hour limit: {p}%", { p: lim.percent }) : t("weekly limit: {p}%", { p: lim.percent })) : t("remaining limit unknown"),
      l?.fiveHour && l.sevenDay ? t("week {p}%", { p: l.sevenDay.percent }) : "",
      resets ? t("resets {when}", { when: resets }) : "",
      // Claude reports limits only during a consilium, so its figure can be old.
      l && Date.now() - Date.parse(l.at) > 10 * 60_000 ? t("as of {when}", { when: new Date(l.at).toLocaleString(locale(), { weekday: "short", hour: "2-digit", minute: "2-digit" }) }) : "",
      row ? t("this month {s} sess., {t} answers, ~{m} min", { s: row.sessions, t: row.turns, m: row.minutes }) : t("not used this month"),
    ].filter(Boolean);
    return { provider: p, percent: lim ? lim.percent : null, window: l?.fiveHour ? t("5 h") : t("week"), note: `${PROVIDER_NAMES[p]}: ${parts.join(" · ")}` };
  });
}

/** A finished session (or one with a report) opens on its report; a live one on its chat. */
export const sessionHref = (s: SessionSummary) => href({ page: "session", id: s.id, tab: (s.status === "done" || s.status === "stopped" || s.status === "failed") && s.hasReport ? "report" : "stream" });

const SHOWN = 3;

const STATUS_LABEL: Partial<Record<SessionSummary["status"], string>> = {
  preparing: "librarian is picking the context",
  review: "context ready, needs approval",
  running: "running",
  failed: "no summary",
  stopped: "stopped",
  interrupted: "interrupted, can continue",
};

export const statusLabel = (s: SessionSummary["status"]) => {
  const label = STATUS_LABEL[s];
  return label ? t(label) : undefined;
};

interface RowProps {
  s: SessionSummary;
  /** How deep it sits under the session it branched from; 0 on its own. */
  depth: number;
  current: boolean;
  /** Its branches can be folded away; absent when it has none. */
  branches?: { count: number; folded: boolean; running: boolean; onToggle: () => void };
  /** The menu is open for this row. */
  menuOpen: boolean;
  onMenu: (s: SessionSummary, at: { x: number; y: number }) => void;
  renaming: boolean;
  onRenamed: (title: string | null) => void;
}

interface TreeNode {
  s: SessionSummary;
  depth: number;
  branches: TreeNode[];
}

/** Sessions with their branches inside; a branch whose parent is not in the list stands on its own. */
function branchTree(items: SessionSummary[]): TreeNode[] {
  const ids = new Set(items.map((s) => s.id));
  const node = (s: SessionSummary, depth: number): TreeNode => ({ s, depth, branches: items.filter((b) => b.parent?.id === s.id).map((b) => node(b, depth + 1)) });
  return items.filter((s) => !s.parent || !ids.has(s.parent.id)).map((s) => node(s, 0));
}

const descendants = (n: TreeNode): TreeNode[] => n.branches.flatMap((b) => [b, ...descendants(b)]);

function SessionLink({ s, depth, current, branches, menuOpen, onMenu, renaming, onRenamed }: RowProps) {
  const note = s.status === "review" ? t("Context ready · approve") : s.status === "preparing" ? t("Librarian is picking…") : s.parent ? t("Branch from round {n}", { n: s.parent.afterRound + 1 }) : null;
  const more = useRef<HTMLButtonElement>(null);
  if (renaming) return <RenameRow s={s} onDone={onRenamed} />;
  return (
    <div
      class={`session-row${menuOpen ? " menu-open" : ""}${s.parent ? " branch" : ""}${branches ? " has-branches" : ""}`}
      style={depth ? `margin-left:${Math.min(depth, 3) * 14}px` : undefined}
      onContextMenu={(e) => {
        e.preventDefault();
        onMenu(s, { x: e.clientX, y: e.clientY });
      }}
    >
      {branches && (
        <button
          type="button"
          class="side-icon group-fold branches-fold"
          aria-expanded={!branches.folded}
          aria-label={branches.folded ? t("Show branches: “{title}”", { title: chatTitle(s, 40) }) : t("Hide branches: “{title}”", { title: chatTitle(s, 40) })}
          title={branches.folded ? t("Show branches") : t("Hide branches")}
          onClick={branches.onToggle}
        >
          <Icon name="chevronDown" size={14} stroke={2} />
        </button>
      )}
      <a
        class={`session-link${s.status === "review" ? " review" : ""}${note ? " noted" : ""}`}
        href={sessionHref(s)}
        aria-current={current ? "page" : undefined}
        title={s.requestedBy ? `${s.question}\n\n${t("Started by: {who}", { who: t(s.requestedBy) })}` : s.question}
      >
        <span class="session-line">
          {branches && s.status === "done" ? null : s.parent && s.status === "done" ? (
            <span class="branch-mark" aria-hidden="true">
              <Icon name="branch" size={14} stroke={2} />
            </span>
          ) : (
            <span class={`dot ${s.status}`} aria-label={statusLabel(s.status)} />
          )}
          <span class="q">{chatTitle(s)}</span>
          {s.deepResearch && (
            <span class="research-mark" aria-label={t("Deep Research")} title={t("Deep Research")}>
              <Icon name="research" size={15} stroke={2} />
            </span>
          )}
          {s.requestedBy && (
            <span class="agent-mark" aria-label={t("Started by {who}", { who: t(s.requestedBy) })}>
              {t(s.requestedBy)}
            </span>
          )}
          {branches?.folded && (
            <span class={`branch-count${branches.running ? " running" : ""}`} title={tn(branches.count, "{n} branch", "{n} branches")}>
              {branches.count}
            </span>
          )}
        </span>
        {note && <span class="session-note">{note}</span>}
      </a>
      <button
        ref={more}
        type="button"
        class="session-more"
        aria-label={t("Session actions: “{title}”", { title: chatTitle(s, 40) })}
        title={t("Session actions")}
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        onClick={() => {
          const r = more.current!.getBoundingClientRect();
          onMenu(s, { x: r.left, y: r.bottom + 4 });
        }}
      >
        <Icon name="more" size={18} stroke={3} />
      </button>
    </div>
  );
}

/** The title turns into a field in place: Enter or leaving it saves, Escape cancels. */
function RenameRow({ s, onDone }: { s: SessionSummary; onDone: (title: string | null) => void }) {
  const [value, setValue] = useState(chatTitle(s, 120));
  const input = useRef<HTMLInputElement>(null);
  const done = useRef(false);
  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, []);
  const finish = (save: boolean) => {
    if (done.current) return;
    done.current = true;
    const t = value.trim();
    onDone(save && t && t !== chatTitle(s, 120) ? t : null);
  };
  return (
    <div class="session-row renaming">
      <span class={`dot ${s.status}`} />
      <input
        ref={input}
        class="session-rename"
        value={value}
        maxLength={120}
        aria-label={t("New session name")}
        onInput={(e) => setValue((e.target as HTMLInputElement).value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") finish(true);
          if (e.key === "Escape") finish(false);
        }}
        onBlur={() => finish(true)}
      />
    </div>
  );
}

export function Sidebar({
  sessions,
  series,
  currentSeries,
  usage,
  version,
  devTools,
  currentId,
  collapsed,
  onCollapse,
  spaces,
  space,
  onSpace,
  onSettings,
  onSessionsChanged,
  onSessionAction,
  loading = { sessions: false, space: false, usage: false },
}: {
  sessions: SessionSummary[];
  series: SeriesSummary[];
  currentSeries: string | null;
  usage: Usage | null;
  /** The app's version, once known. */
  version?: string;
  devTools?: boolean;
  /** What has not loaded yet: those parts show placeholders of their own size. */
  loading?: { sessions: boolean; space: boolean; usage: boolean };
  currentId: string | null;
  collapsed: boolean;
  onCollapse: (collapsed: boolean) => void;
  spaces: Space[];
  space: Space | null;
  onSpace: (id: string | null) => void;
  onSettings: (s: Space | "new") => void;
  /** A session was pinned, renamed, moved or deleted (`removed`: its id). */
  onSessionsChanged: (removed?: string) => void;
  /** "New question with this report". */
  onSessionAction: (s: SessionSummary, a: "followUp") => void;
}) {
  const [query, setQuery] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const menus = useMenus<string>();
  const [folded, setFolded] = useState<Set<string>>(loadFolded);
  const toggleFold = (key: string) =>
    setFolded((cur) => {
      const next = new Set(cur);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      try {
        localStorage.setItem(FOLDED_KEY, JSON.stringify([...next]));
      } catch {
        // Private mode: the choice lasts until reload.
      }
      return next;
    });
  const searchRef = useRef<HTMLInputElement>(null);
  const limits = limitsOf(usage);
  const [menu, setMenu] = useState<{ s: SessionSummary; at: { x: number; y: number } } | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  /** A new title shows at once, before the list comes back. */
  const [titles, setTitles] = useState<Record<string, string>>({});
  const closeMenu = useCallback(() => setMenu(null), []);
  const onMenu = (s: SessionSummary, at: { x: number; y: number }) => setMenu((cur) => (cur?.s.id === s.id ? null : { s, at }));
  const onAction = (s: SessionSummary, a: SessionAction) => {
    if (a === "rename") setRenaming(s.id);
    else onSessionAction(s, a);
  };
  const onRenamed = (s: SessionSummary, title: string | null) => {
    setRenaming(null);
    if (!title) return;
    setTitles((t) => ({ ...t, [s.id]: title }));
    api.updateSession(s.id, { title }).then(
      () => onSessionsChanged(),
      () =>
        setTitles((t) => {
          const next = { ...t };
          delete next[s.id];
          return next;
        }),
    );
  };
  const row = (s0: SessionSummary, depth = 0, branches?: RowProps["branches"]) => {
    const s = titles[s0.id] ? { ...s0, title: titles[s0.id] } : s0;
    return <SessionLink key={s.id} s={s} depth={depth} branches={branches} current={s.id === currentId} menuOpen={menu?.s.id === s.id} onMenu={onMenu} renaming={renaming === s.id} onRenamed={(t) => onRenamed(s, t)} />;
  };
  const tree = (n: TreeNode) => {
    if (!n.branches.length) return row(n.s, n.depth);
    const key = `branches-open:${n.s.id}`;
    const inside = descendants(n);
    const isFolded = !folded.has(key);
    // Folded branches still show the one that is open, so the highlight never disappears.
    const kept = isFolded ? inside.find((x) => x.s.id === currentId) : undefined;
    return (
      <Fragment key={n.s.id}>
        {row(n.s, n.depth, { count: inside.length, folded: isFolded, running: inside.some((x) => isLive(x.s.status)), onToggle: () => toggleFold(key) })}
        <div class="group-list" data-open={!isFolded} aria-hidden={isFolded} inert={isFolded}>
          <div class="group-list-in">{n.branches.filter((x) => x !== kept).map(tree)}</div>
        </div>
        {kept && row(kept.s, kept.depth)}
      </Fragment>
    );
  };
  useEffect(() => {
    if (query === "") searchRef.current?.focus();
  }, [query === ""]);

  if (collapsed)
    return (
      <nav class="sidebar rail" aria-label={t("Consilium")} style="view-transition-name:sidebar">
        <button type="button" class="rail-logo" aria-label={t("Expand sidebar")} title={t("Expand sidebar")} onClick={() => onCollapse(false)}>
          <Logo size={28} />
        </button>
        <a class="rail-btn new" href="/" aria-label={t("New question")} title={t("New question")}>
          <Icon name="plus" stroke={2} />
        </a>
        <button
          type="button"
          class="rail-btn"
          aria-label={t("Search sessions")}
          title={t("Search sessions")}
          onClick={() => {
            onCollapse(false);
            setQuery("");
          }}
        >
          <Icon name="search" />
        </button>
        <button
          type="button"
          class="rail-btn"
          aria-label={t("Space: {name}", { name: space?.name ?? t("no space") })}
          title={t("Space: {name}", { name: space?.name ?? t("no space") })}
          onClick={() => onCollapse(false)}
        >
          {space ? <SpaceBadge space={space} spaces={spaces} size={24} /> : <Icon name="folder" />}
        </button>
        <div class="rail-spacer" />
        <UpdateCard rail />
        <SidebarSettings version={version} devTools={devTools} limits={limits} loading={!usage && loading.usage} rail onExpand={() => onCollapse(false)} />
      </nav>
    );

  const q = query?.trim().toLowerCase() ?? "";
  const found = q ? sessions.filter((s) => s.question.toLowerCase().includes(q) || !!s.title?.toLowerCase().includes(q)) : [];
  const known = new Set(spaces.map((x) => x.id));
  // Pinned chats first, whatever their space; then "Recent" holds chats without a space
  // (or of a space that was removed), then one group per space.
  // A branch stays under its pinned parent.
  const byId = new Map(sessions.map((x) => [x.id, x]));
  const isPinned = (x: SessionSummary): boolean => !!x.pinned || (!!x.parent && byId.has(x.parent.id) && isPinned(byId.get(x.parent.id)!));
  // The runs of a series live on its page: here the series is one row.
  const repeated = new Set(series.map((x) => x.id));
  const single = sessions.filter((x) => !x.series || !repeated.has(x.series.id));
  const pinned = single.filter(isPinned);
  const rest = single.filter((x) => !isPinned(x));
  const openSeries = currentSeries ?? byId.get(currentId ?? "")?.series?.id;
  const groups: { key: string; space: Space | null; items: SessionSummary[] }[] = [
    { key: "", space: null, items: rest.filter((x) => !x.space || !known.has(x.space)) },
    ...spaces.map((sp) => ({ key: sp.id, space: sp, items: rest.filter((x) => x.space === sp.id) })),
  ];
  const toggleAll = (key: string) =>
    setExpanded((cur) => {
      const next = new Set(cur);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  const spacesLabel = (
    <div class="side-label spaces-head" key="spaces-head">
      <span class="grow">{t("Spaces")}</span>
      <button type="button" class="side-icon small" aria-label={t("Add space…")} title={t("Add space…")} onClick={() => onSettings("new")}>
        <Icon name="plus" size={16} stroke={2} />
      </button>
    </div>
  );

  const renderGroup = (g: (typeof groups)[number]) => {
    if (!g.space && g.items.length === 0 && spaces.length > 0) return null;
    const all = expanded.has(g.key);
    const isFolded = !!g.space && folded.has(g.key);
    const roots = branchTree(g.items);
    let items = all ? roots : roots.slice(0, SHOWN);
    const open = g.items.find((x) => x.id === currentId);
    const openRoot = open && roots.find((n) => n.s === open || descendants(n).some((x) => x.s === open));
    if (!all && openRoot && !items.includes(openRoot)) items = [...items, openRoot];
    // A folded group still shows the chat that is open, so the highlight never disappears.
    const kept = isFolded && open ? open : null;
    const here = (g.space?.id ?? null) === (space?.id ?? null);
    const sp = g.space;
    const menuName = `space:${g.key}`;
    return (
      <div class="side-group" key={g.key || "recent"}>
        <div class={`group-head-row${here && spaces.length > 0 ? " here" : ""}`}>
          {sp && g.items.length > 0 ? (
            <button
              type="button"
              class="side-icon group-fold"
              aria-expanded={!isFolded}
              aria-label={isFolded ? t("Expand {name}", { name: sp.name }) : t("Collapse {name}", { name: sp.name })}
              onClick={() => toggleFold(g.key)}
            >
              <Icon name="chevronDown" size={14} stroke={2} />
            </button>
          ) : sp ? (
            // An empty space has nothing to fold: keep the slot so its badge lines up with the rest.
            <span class="group-fold-slot" aria-hidden="true" />
          ) : null}
          <button
            type="button"
            class="side-label group-head"
            onClick={() => onSpace(sp?.id ?? null)}
            aria-current={here && spaces.length > 0 ? "true" : undefined}
            title={sp ? sp.path : undefined}
            aria-label={sp ? t("Go to space {name}", { name: sp.name }) : t("No space")}
          >
            {sp && <SpaceBadge space={sp} spaces={spaces} size={16} />}
            <span class="grow">{sp ? sp.name : t("Recent")}</span>
          </button>
          {sp && (isFolded || g.items.length === 0) && <span class="group-count">{g.items.length}</span>}
          {sp && (
            // Only the open menu's own wrap counts as inside: a click anywhere else closes it.
            <div class="group-more-wrap" ref={menus.open === menuName ? (menus.root as RefObject<HTMLDivElement>) : undefined}>
              <button
                type="button"
                class="side-icon small group-more"
                aria-label={t("Space actions: {name}", { name: sp.name })}
                title={t("Space actions")}
                aria-haspopup="menu"
                aria-expanded={menus.open === menuName}
                onClick={() => menus.toggle(menuName)}
              >
                <Icon name="more" size={16} stroke={3} />
              </button>
              {menus.open === menuName && (
                <div class="menu group-menu" role="menu" aria-label={sp.name}>
                  <button type="button" class="menu-item" role="menuitem" onClick={() => (menus.set(null), onSpace(sp.id))}>
                    <Icon name="plus" size={16} stroke={2} />
                    <span class="grow one-line">{t("New question in {name}", { name: sp.name })}</span>
                  </button>
                  {roots.length > SHOWN && (
                    <button
                      type="button"
                      class="menu-item"
                      role="menuitem"
                      onClick={() => {
                        menus.set(null);
                        if (isFolded) toggleFold(g.key);
                        if (!all) toggleAll(g.key);
                      }}
                    >
                      <Icon name="history" size={16} />
                      <span class="grow">{t("Show all chats · {n}", { n: roots.length })}</span>
                    </button>
                  )}
                  <button type="button" class="menu-item" role="menuitem" onClick={() => (menus.set(null), onSettings(sp))}>
                    <Icon name="settings" size={16} />
                    <span class="grow">{t("Space settings")}</span>
                  </button>
                  {host.revealSpace && (
                    <button type="button" class="menu-item" role="menuitem" onClick={() => (menus.set(null), void host.revealSpace!(sp.id))}>
                      <Icon name="folder" size={16} />
                      <span class="grow">{t("Show in Finder")}</span>
                    </button>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
        {!sp && g.items.length === 0 && <div class="muted side-empty">{t("No sessions yet")}</div>}
        {sp ? (
          // Folding animates height and opacity together; the list stays mounted while closed.
          <div class="group-list" data-open={!isFolded} aria-hidden={isFolded} inert={isFolded}>
            <div class="group-list-in">
              {items.filter((x) => x.s !== kept).map(tree)}
              {roots.length > SHOWN && (
                <button type="button" class="show-all" aria-expanded={all} onClick={() => toggleAll(g.key)}>
                  {all ? t("Collapse") : t("Show all · {n}", { n: roots.length })}
                </button>
              )}
            </div>
          </div>
        ) : (
          <>
            {items.map(tree)}
            {roots.length > SHOWN && (
              <button type="button" class="show-all" aria-expanded={all} onClick={() => toggleAll(g.key)}>
                {all ? t("Collapse") : t("Show all · {n}", { n: roots.length })}
              </button>
            )}
          </>
        )}
        {kept && row(kept)}
      </div>
    );
  };

  return (
    <nav class="sidebar" aria-label={t("Consilium")} style="view-transition-name:sidebar">
      <div class="side-head">
        <a class="brand" href="/">
          <Logo size={26} />
          <span>{t("Consilium")}</span>
        </a>
        <button type="button" class="side-icon" aria-label={t("Collapse sidebar")} title={t("Collapse sidebar")} onClick={() => onCollapse(true)}>
          <Icon name="sidebar" />
        </button>
      </div>
      <div class="side-actions">
        {query === null ? (
          <>
            <a class="side-link new" href="/" aria-current={currentId === null && currentSeries === null ? "page" : undefined}>
              <Icon name="plus" />
              <span class="grow one-line">{space ? t("New question in space") : t("New question")}</span>
            </a>
            <button type="button" class="side-icon boxed" aria-label={t("Search sessions")} title={t("Search sessions")} onClick={() => setQuery("")}>
              <Icon name="search" />
            </button>
          </>
        ) : (
          <>
            <label class="side-search">
              <Icon name="search" size={16} />
              <span class="sr-only">{t("Search sessions")}</span>
              <input
                ref={searchRef}
                value={query}
                placeholder={t("Search sessions")}
                onInput={(e) => setQuery((e.target as HTMLInputElement).value)}
                onKeyDown={(e) => e.key === "Escape" && setQuery(null)}
                onBlur={() => !query.trim() && setQuery(null)}
              />
            </label>
            <button type="button" class="side-icon boxed" aria-label={t("Close search")} title={t("Close search")} onMouseDown={(e) => e.preventDefault()} onClick={() => setQuery(null)}>
              <Icon name="close" />
            </button>
          </>
        )}
      </div>
      <div class="sessions" onScroll={() => menus.open && menus.set(null)}>
        {q ? (
          <>
            <div class="side-label">{t("Found")}</div>
            {found.length === 0 && (
              <div class="muted" style="padding:0 10px;font-size:14px">
                {t("Nothing found")}
              </div>
            )}
            {found.map((s) => row(s))}
          </>
        ) : loading.sessions ? (
          <div class="side-skel" aria-busy="true" aria-label={t("Loading sessions")}>
            <Skel w="40%" h={10} />
            {[78, 64, 86, 58].map((w, i) => (
              <Skel key={i} w={`${w}%`} />
            ))}
          </div>
        ) : (
          <>
            {pinned.length > 0 && (
              <div class="side-group" key="pinned">
                <div class="side-label group-head pinned-head">
                  <Icon name="pin" size={14} />
                  <span class="grow">{t("Pinned")}</span>
                </div>
                {branchTree(pinned).map(tree)}
              </div>
            )}
            {series.length > 0 && (
              <div class="side-group enter" key="series">
                <div class="side-label group-head">
                  <span class="grow">{t("Recurring")}</span>
                </div>
                {series.map((x) => (
                  <a key={x.id} class={`session-link series-link${x.state === "active" ? "" : " off"}`} href={href({ page: "series", id: x.id })} aria-current={x.id === openSeries ? "page" : undefined} title={x.question}>
                    <span class="session-line">
                      <Icon name={x.state === "paused" ? "pause" : "repeat"} size={15} stroke={2} />
                      <span class="q">{chatTitle(x)}</span>
                      {x.live && <span class="dot running" aria-label={t("running")} />}
                      <span class="group-count" title={tn(x.runs, "{n} run", "{n} runs")}>
                        {x.runs}
                      </span>
                    </span>
                  </a>
                ))}
              </div>
            )}
            {groups.map((g) =>
              g.space ? (
                <Fragment key={g.key}>
                  {g === groups[1] && spacesLabel}
                  {renderGroup(g)}
                </Fragment>
              ) : (
                renderGroup(g)
              ),
            )}
            {spaces.length === 0 && spacesLabel}
          </>
        )}
      </div>
      {menu && (
        <SessionMenu
          session={sessions.find((x) => x.id === menu.s.id) ?? menu.s}
          at={menu.at}
          spaces={spaces}
          devTools={devTools}
          onClose={closeMenu}
          onChanged={onSessionsChanged}
          onAction={(a) => onAction(menu.s, a)}
        />
      )}
      <div class="side-foot">
        <UpdateCard rail={false} />
        <SidebarSettings version={version} devTools={devTools} limits={limits} loading={!usage && loading.usage} rail={false} />
      </div>
      <SidebarResizer />
    </nav>
  );
}
