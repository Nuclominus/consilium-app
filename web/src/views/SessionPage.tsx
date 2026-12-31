import { Skel } from "./Skeleton";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import type { RefObject } from "preact";
import { api } from "../api";
import { useKept } from "../kept";
import { launchRequest, useSingleLaunch } from "../launch";
import { keptSeats, lineupOf, type LineupSeat } from "../lineup";
import { seatColors } from "../../../src/session/seat-colors.js";
import { AutoHeight } from "./AutoHeight";
import { Back } from "./Back";
import { Seg } from "./Seg";
import { bare, clearFound, showFound } from "../find";
import { host } from "../host";
import { buildView, chatTitle, formatDuration, PROVIDER_NAMES, seatTitle, type SessionView } from "../model";
import { type Find, href, navigate } from "../router";
import { download, nativeMenus, popup } from "../nativeMenu";
import { layoutFor, PANEL_KEY, readPanel, writePanel, type PanelState } from "../sessionPanel";
import { spaceColor } from "../spaces";
import { useReport } from "../useReport";
import { readSetting, saveSetting } from "../viewSettings";
import { isLive, type Decision, type LoggedEvent, type Meta, type Moderator, type ProviderId, type SessionDetail, type SessionSummary, type Space } from "../types";
import { ContextChips, dropHandlers, useContextItems } from "./ContextPicker";
import { PanelMenu } from "./PanelMenu";
import { PlusMenu } from "./PlusMenu";
import { depthLabel, PreviousChips, roundsLabel, SeatStack, type PreviousSession } from "./sessionOptions";
import { Icon } from "./icons";
import { SeatAvatar } from "./SeatAvatar";
import { MapView } from "./MapView";
import { useMenus } from "./menu";
import { SessionMenu } from "./SessionMenu";
import type { NumberFocus } from "./NumbersPanel";
import { SessionPanel } from "./SessionPanel";
import { ApprovedContext, ContextReviewCard, LibrarianCards } from "./ProjectContext";
import { reportMarkdown } from "../reportHtml";
import { ReportDecisions } from "./ReportDecisions";
import { ReportView } from "./ReportView";
import { ProgressRow, StreamView } from "./StreamView";
import { shortError } from "../errors";
import { t, tn } from "../i18n";
import { pt } from "../i18n/presets";
import { MicButton, useComposerVoice } from "./Dictation";

type Tab = "stream" | "report" | "map";

const NO_STANCES: Record<string, string> = {};

/** The field under a finished consilium: the next question, or a question to one participant. */
interface ComposerState {
  mode: "new" | "ask" | "branch";
  /** Seat id or "moderator"; empty until someone is picked. */
  seat: string;
  /** "What if": the last round the branch keeps; the last one there is until someone picks. */
  afterRound?: number;
  /** Bumped to move the focus into the question field. */
  focus: number;
}

interface PageProps {
  id: string;
  tab: Tab;
  /** Where a search result leads. */
  find?: Find;
  meta: Meta | null;
  spaces: Space[];
  sessions: SessionSummary[];
  decisions: Decision[];
  onDecisionsChanged: () => void;
  onChanged: () => void;
  /** The session was pinned, renamed, moved or deleted (`removed`: its id) from its own menu. */
  onSessionsChanged: (removed?: string) => void;
  /** "New question with this report". */
  onFollowUp: (s: SessionSummary) => void;
}

export function SessionPage({ id, tab, find, meta, spaces, sessions, decisions, onDecisionsChanged, onChanged, onSessionsChanged, onFollowUp }: PageProps) {
  const [detail, setDetail] = useState<SessionDetail | null>(null);
  const [events, setEvents] = useState<LoggedEvent[]>([]);
  const [error, setError] = useState<string | null>(null);
  const lastSeq = useRef(0);
  // Bumped when an interrupted session is resumed, to load it again and follow its live events.
  const [generation, setGeneration] = useState(0);
  const [resuming, setResuming] = useState(false);
  const [resumeError, setResumeError] = useState<string | null>(null);
  const resume = () => {
    setResuming(true);
    setResumeError(null);
    api.resume(id).then(
      () => {
        setResuming(false);
        setGeneration((g) => g + 1);
        onChanged();
      },
      (e: Error) => {
        setResuming(false);
        setResumeError(e.message);
      },
    );
  };
  const [menuAt, setMenuAt] = useState<{ x: number; y: number } | null>(null);
  const [menuError, setMenuError] = useState<string | null>(null);
  const [renaming, setRenaming] = useState(false);
  const closeMenu = useCallback(() => setMenuAt(null), []);
  const [composer, setComposer] = useState<ComposerState>({ mode: "new", seat: "", focus: 0 });
  useEffect(() => setComposer({ mode: "new", seat: "", focus: 0 }), [id]);
  /** The course of the rounds, beside the report or the map. */
  const [drawer, setDrawer] = useKept("rounds", false);
  // Its messages are drawn only while it is open, or still sliding away.
  const drawerFull = usePresence(drawer);
  const [panel, setPanel] = useState(() => readPanel(readSetting(PANEL_KEY)));
  const [peek, setPeek] = useState(false);
  const [numberFocus, setNumberFocus] = useState<NumberFocus>();
  useEffect(() => setNumberFocus(undefined), [id]);
  const page = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = page.current;
    if (!el) return;
    setWidth(el.clientWidth);
    const watch = new ResizeObserver(() => setWidth(el.clientWidth));
    watch.observe(el);
    return () => watch.disconnect();
  }, [!detail]);
  const savePanel = (next: PanelState) => {
    setPanel(next);
    saveSetting(PANEL_KEY, writePanel(next));
  };
  // A tab is drawn when it is first opened and stays as it was left while another one is open.
  const opened = useRef(new Set<Tab>());
  opened.current.add(tab);
  const lastTab = useRef(tab);
  const cameFrom = TAB_ORDER.indexOf(tab) === TAB_ORDER.indexOf(lastTab.current) ? undefined : TAB_ORDER.indexOf(tab) > TAB_ORDER.indexOf(lastTab.current) ? "right" : "left";
  useLayoutEffect(() => {
    if (lastTab.current === tab) return;
    lastTab.current = tab;
    // The whole view moves in: its cards do not also arrive one by one the first time it is drawn.
    for (const el of page.current?.querySelectorAll<HTMLElement>('.view[data-off="false"] .enter') ?? []) el.style.animation = "none";
  }, [tab]);
  /** Where a view waits, or comes from: the side its tab lies on. */
  const viewProps = (x: Tab) => ({ inert: tab !== x, "data-off": tab !== x, "data-side": tab === x ? cameFrom : TAB_ORDER.indexOf(x) < TAB_ORDER.indexOf(tab) ? "left" : "right" });
  // The panel slides only once the page is there, not as part of opening it.
  useEffect(() => {
    if (!detail) return;
    const timer = setTimeout(() => page.current?.toggleAttribute("data-settled", true), 300);
    return () => clearTimeout(timer);
  }, [!detail]);
  const goTab = (next: Tab) => navigate(href({ page: "session", id, tab: next }));
  useEffect(() => {
    setPeek(false);
    // Over the page it would cover the tab just opened.
    if (width && layoutFor(width, { chat: true, panel: false, peek: false }).chat === "over") setDrawer(false);
  }, [tab]);
  useEffect(() => {
    if (!drawer && !peek) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setDrawer(false);
      setPeek(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [drawer, peek]);

  // "Ask about this" in the search: the chat opens, addressed to that participant.
  const askSeat = detail?.askable?.find((x) => x === find?.ask);
  useEffect(() => {
    if (!askSeat) return;
    setComposer((c) => ({ ...c, mode: "ask", seat: askSeat, focus: c.focus + 1 }));
    goTab("stream");
  }, [askSeat, find]);

  const load = () =>
    api.session(id).then(
      (d) => {
        setDetail(d);
        setEvents(d.events);
        lastSeq.current = d.events.at(-1)?.seq ?? 0;
        return d;
      },
      (e: Error) => {
        setError(e.message);
        return null;
      },
    );

  useEffect(() => {
    let stop: (() => void) | undefined;
    let cancelled = false;
    void load().then((d) => {
      if (cancelled || !d || d.elsewhere || !(isLive(d.status) || d.asking)) return;
      stop = api.stream(
        id,
        lastSeq.current,
        (e) => {
          // EventSource may reconnect and replay: keep each event once.
          if (e.seq <= lastSeq.current) return;
          lastSeq.current = e.seq;
          setEvents((prev) => [...prev, e]);
          // The sidebar shows "context ready", the start of the consilium and the chat's short title.
          if (e.event.type === "context_review" || e.event.type === "context_approved" || e.event.type === "context_skipped" || e.event.type === "title") onChanged();
        },
        () => {
          onChanged();
          void load();
        },
      );
    });
    return () => {
      cancelled = true;
      stop?.();
    };
  }, [id, generation]);

  // Another process runs it, so no events come from here: read what it has saved.
  useEffect(() => {
    if (!detail?.elsewhere) return;
    const timer = setInterval(() => void load(), 5000);
    return () => clearInterval(timer);
  }, [detail?.elsewhere]);

  // Dev builds: while the moderator writes the report again, check for it every few seconds.
  useEffect(() => {
    if (!detail?.regenerating) return;
    const timer = setInterval(() => void load(), 4000);
    return () => clearInterval(timer);
  }, [detail?.regenerating]);

  useEffect(() => {
    if (!detail?.listingNumbers) return;
    const timer = setInterval(() => void load(), 1500);
    return () => clearInterval(timer);
  }, [detail?.listingNumbers]);

  // The map's numbers come from the server: refresh them while the session runs.
  const answeredCount = events.filter((e) => e.event.type === "answered").length;
  useEffect(() => {
    if (tab === "map" && detail?.status === "running") void api.session(id).then((d) => setDetail((prev) => (prev ? { ...prev, analysis: d.analysis } : d)));
  }, [tab, answeredCount]);

  const view = useMemo(() => buildView(events), [events]);
  const scenario = meta?.scenarios.find((s) => s.id === (detail?.scenario ?? detail?.panel.scenario));
  const stanceTitles = scenario?.stances ?? NO_STANCES;
  const live = !!detail && isLive(detail.status) && !view.finished;
  const canAsk = !live && !!detail?.askable?.length && !detail.regenerating && !detail.listingNumbers;
  const split = tab !== "stream";
  const layout = layoutFor(width, { chat: split && drawer, panel: panel.open, peek });
  const infoShown = usePresence(layout.panel !== "none");
  /** Stays set in the chat too, so that the page beside the rounds does not widen while it leaves. */
  const rounds = layoutFor(width, { chat: drawer, panel: false, peek: false }).chat;
  const report = useReport(detail, view, stanceTitles, canAsk, opened.current.has("report") || infoShown || !!find);
  // The found place is in a position, and the panel holds those.
  const foundInPanel = !!find?.at && report.positions.some((p) => bare(p.html.replace(/<[^>]*>/g, "")).includes(bare(find.at)));
  useEffect(() => {
    if (!foundInPanel) return;
    setPanel({ open: true, tab: "positions" });
    setPeek(true);
  }, [foundInPanel, find]);
  const positionsShown = foundInPanel && layout.panel !== "none" && panel.tab === "positions";
  useEffect(() => {
    if (!find || !report.html || !page.current) return;
    showFound(page.current, find);
    return clearFound;
  }, [find, report.html, positionsShown]);

  if (error)
    return (
      <>
        <div class="page-back">
          <Back sessions={sessions} named />
        </div>
        <div class="empty error enter">{t("Session not found: {error}", { error })}</div>
      </>
    );
  // A finished session opens straight on its report (the sidebar links there): the placeholder has the
  // shape of what comes, so nothing flashes in and slides away once the session loads.
  if (!detail)
    return (
      <div class="session" aria-busy="true" aria-label={t("Loading the session")}>
        <header class="session-bar">
          <div class="bar-start">
            <Back sessions={sessions} />
            <Skel w="60%" h={16} r={6} />
          </div>
          <Skel w={238} h={38} r={20} />
          <span class="bar-end">
            <Skel w={tab === "stream" ? 80 : 190} h={38} r={20} />
          </span>
        </header>
        <div class="session-main">
          <div class="session-skel">
            {tab !== "stream" && (
              <>
                <Skel w={220} h={12} />
                <Skel w="58%" h={28} r={8} />
              </>
            )}
            {[3, 2, 3].map((n, i) => (
              <div class="bubble" key={i}>
                <Skel w={140} h={13} />
                {Array.from({ length: n }, (_, k) => (
                  <Skel key={k} w={k === n - 1 ? "62%" : "100%"} h={12} />
                ))}
              </div>
            ))}
          </div>
        </div>
      </div>
    );

  const phase = live && view.context && (view.context.phase === "preparing" || view.context.phase === "review") ? view.context.phase : null;
  const running = live && !phase;
  const colorOf = (space: string) => spaceColor(spaces, space);
  const ctx = view.context;
  const before = ctx ? (
    <>
      {phase && <LibrarianCards context={ctx} colorOf={colorOf} />}
      {phase === "review" && <ContextReviewCard id={id} context={ctx} participants={detail.panel.participants.length} colorOf={colorOf} onDone={onChanged} />}
      {(ctx.phase === "approved" || ctx.phase === "skipped") && <ApprovedContext context={ctx} />}
    </>
  ) : null;
  const failed = !!view.failed || detail.status === "failed";
  const stoppedNoReport = detail.status === "stopped" && !view.report;
  const ready = ctx?.spaces.filter((l) => l.stage === "ready" || l.stage === "failed").length ?? 0;
  const [tone, status] = ((): ["live" | "warn" | "bad" | "", string] => {
    if (phase === "preparing") return ["live", ctx!.spaces.length > 1 ? t("Librarians are preparing the context · {ready} of {total}", { ready, total: ctx!.spaces.length }) : t("The librarian is preparing the context")];
    if (phase === "review") return ["warn", t("Context ready · approve")];
    if (running && !detail.elsewhere && view.modelQuestions.size) return ["warn", t("Choose another model")];
    if (running) {
      if (view.stopped) return ["live", view.synthesizing ? t("Stopped · the moderator is writing the summary") : t("Stopping…")];
      if (view.synthesizing) return ["live", t("The moderator is writing the summary")];
      if (view.currentRound < 0) return ["live", t("Deep Research · before round 1")];
      return ["live", `${t("Round {n} of {total}", { n: view.currentRound + 1, total: detail.panel.rounds.critique + 1 })} · ${view.currentRound === 0 ? t("independent positions") : t("critique")}`];
    }
    if (detail.status === "interrupted" || detail.resumable) return ["warn", t("Interrupted")];
    if (stoppedNoReport) return ["", t("Stopped")];
    if (failed) return ["bad", t("No summary")];
    return ["", `${t("Finished")}${report.totalMs !== null ? ` · ${formatDuration(report.totalMs)}` : ""}`];
  })();
  const askFrom = (seat: string) => {
    setComposer((c) => ({ ...c, mode: "ask", seat, focus: c.focus + 1 }));
    goTab("stream");
    setPeek(false);
  };
  const ask = async (seat: string, question: string) => {
    await api.ask(id, seat, question);
    setGeneration((g) => g + 1);
  };
  const branchRound = composer.afterRound ?? detail.analysis.rounds.at(-1);
  const branchFrom = (afterRound: number) => setComposer((c) => ({ ...c, mode: "branch", afterRound, focus: c.focus + 1 }));
  const openNumber = (number: number, fix: boolean) => {
    setNumberFocus((f) => ({ number, fix, n: (f?.n ?? 0) + 1 }));
    setPanel({ open: true, tab: "numbers" });
    setPeek(true);
  };
  const locateNumber = (number: number) => {
    const show = (css: string) => {
      const el = [...(page.current?.querySelectorAll<HTMLElement>(`${css} [data-number="${number}"]`) ?? [])].find((x) => !x.closest(".print-only"));
      el?.scrollIntoView({ block: "center", behavior: "smooth" });
      el?.focus({ preventScroll: true });
      return !!el;
    };
    if (show(".report-prose")) {
      if (layout.panel === "over") setPeek(false);
      return;
    }
    // The participants' positions of the report stand in the panel.
    setPanel({ open: true, tab: "positions" });
    setTimeout(() => show(".pos-list"), 60);
  };
  const summary = sessions.find((s) => s.id === id);
  const title = chatTitle({ ...detail, title: summary?.title ?? view.title ?? detail.title });
  const tabLink = (t: Tab) => href({ page: "session", id, tab: t });

  const togglePanel = () => {
    if (layout.panel === "over") setPeek(false);
    else if (layout.panel === "column") savePanel({ ...panel, open: false });
    else {
      const fits = layoutFor(width, { chat: split && drawer, panel: true, peek: false }).panel === "column";
      if (fits) savePanel({ ...panel, open: true });
      else setPeek(true);
    }
  };

  return (
    <div class={`session${split ? " split" : ""}`} data-rounds={rounds} data-panel={layout.panel} ref={page}>
      <header class="session-bar">
        <div class="bar-start">
        <Back sessions={sessions} />
        <div class="bar-title">
          {renaming ? (
            <TitleField
              title={title}
              onDone={(next) => {
                setRenaming(false);
                if (next) void api.updateSession(id, { title: next }).then(() => (onChanged(), load()), (e: Error) => setMenuError(e.message));
              }}
            />
          ) : (
            // The open report has its own h1 with the same title.
            <div class="bar-name" title={detail.question} {...(tab === "report" ? {} : { role: "heading", "aria-level": 1 })}>
              {title}
            </div>
          )}
          <div class="bar-status">
            <span class={`bar-state ${tone}`} role="status" title={status}>
              <i aria-hidden="true" />
              {menuError ?? status}
            </span>
            {detail.panel.participants.some((p) => p.deep_research) && (
              <span class="bar-mark research" title={t("Deep Research")}>
                <Icon name="research" size={14} stroke={2} />
                <span class="lbl">{t("Deep Research")}</span>
              </span>
            )}
            {detail.series && (
              <a class="bar-mark" href={href({ page: "series", id: detail.series.id })} title={t("Open the series")}>
                <Icon name="repeat" size={14} stroke={2} />
                <span class="lbl">{t("Series")}</span>
              </a>
            )}
          </div>
        </div>
        </div>
        <Seg as="nav" capsule class="bar-tabs" aria-label={t("Session sections")}>
          {TABS.map((x) => (
            <a key={x.id} href={tabLink(x.id)} aria-current={tab === x.id ? "page" : undefined}>
              {x.label()}
            </a>
          ))}
        </Seg>
        <div class="bar-end">
          <div class="bar-tools">
            {tab === "report" && meta?.devTools && !running && (detail.research?.length || detail.panel.participants.some((p) => p.deep_research)) ? (
              <RegenerateReport id={id} detail={detail} onStarted={() => setDetail((d) => (d ? { ...d, regenerating: true, regenerateError: undefined } : d))} />
            ) : null}
            {split && (
              <button type="button" class="bar-btn" onClick={() => setDrawer((v) => !v)} aria-expanded={drawer} aria-controls="session-rounds" aria-label={t("Progress")} title={drawer ? t("Hide the progress") : t("Show the progress")}>
                <Icon name="rounds" size={17} />
                <span class="lbl">{t("Progress")}</span>
              </button>
            )}
            {tab === "report" && <ReportActions id={id} detail={detail} view={view} running={running} />}
            <button type="button" class="bar-btn" onClick={togglePanel} aria-expanded={layout.panel !== "none"} aria-controls="session-panel" aria-label={t("Session panel")} title={layout.panel === "none" ? t("Show the panel") : t("Hide the panel")}>
              <Icon name="panelRight" size={17} />
            </button>
            <button
              type="button"
              class="bar-btn"
              aria-haspopup="menu"
              aria-expanded={!!menuAt}
              aria-label={t("Session actions")}
              title={t("Session actions")}
              disabled={!summary}
              onClick={(e) => {
                const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
                setMenuError(null);
                setMenuAt((at) => (at ? null : { x: r.left, y: r.bottom + 6 }));
              }}
            >
              <Icon name="more" size={18} stroke={3} />
            </button>
          </div>
        </div>
        {menuAt && summary && (
          <SessionMenu
            session={summary}
            at={menuAt}
            spaces={spaces}
            devTools={meta?.devTools}
            onClose={closeMenu}
            onChanged={onSessionsChanged}
            onAction={(a) => (a === "rename" ? setRenaming(true) : onFollowUp(summary))}
          />
        )}
      </header>
      <div class="session-main">
      <div class="stage">
      <section class="chat view" aria-label={t("Chat")} {...viewProps("stream")}>
        {opened.current.has("stream") && <StreamView id={id} tab={tab} detail={detail} view={view} running={running} compact={false} stanceTitles={stanceTitles} before={before} waiting={!!phase} onResume={resume} resuming={resuming} resumeError={resumeError} onAskAgain={canAsk && !detail.asking ? (f) => void ask(f.seat, f.question).catch(() => setGeneration((g) => g + 1)) : undefined} onBranch={canAsk ? branchFrom : undefined} branchFrom={canAsk && composer.mode === "branch" ? branchRound : undefined} />}
        <div class="chat-foot">
          <div>
            {running && !detail.elsewhere && <ProgressRow view={view} startedAt={detail.startedAt} stanceTitles={stanceTitles} />}
            {phase ? (
              <WaitingFoot id={id} phase={phase} />
            ) : running && detail.elsewhere ? (
              <div class="composer compact waiting-foot">
                <span class="composer-hint" role="status">
                  {t("Another Consilium process runs this consilium. New answers appear here after each round; it can be stopped only there.")}
                </span>
              </div>
            ) : running ? (
              <NoteComposer id={id} view={view} seats={view.seats.length ? view.seats : detail.panel.participants} line={`${pt(scenario?.title) ?? detail.panel.scenario} · ${detail.panel.depth && detail.panel.depth !== "standard" && !detail.panel.participants.some((p) => p.deep_research) ? `${depthLabel(detail.panel.depth).toLowerCase()} · ` : ""}${detail.panel.participants.some((p) => p.deep_research) ? `${t("Deep Research")} · ` : ""}${roundsLabel(detail.panel.rounds.critique)}`} />
            ) : (
              <FollowUp detail={detail} meta={meta} spaces={spaces} onStarted={onChanged} view={view} stanceTitles={stanceTitles} state={canAsk ? composer : { ...composer, mode: "new" }} setState={canAsk ? setComposer : undefined} onAsk={ask} />
            )}
          </div>
        </div>
      </section>
      <section
        class="rounds"
        id="session-rounds"
        aria-label={t("Consilium progress")}
        inert={!split || !drawer}
        onClick={(e) => layout.chat === "over" && (e.target as HTMLElement).closest("a[href]") && setDrawer(false)}
      >
        <header class="chat-head">
          <h2>{t("Progress")}</h2>
          <button type="button" class="side-icon" onClick={() => setDrawer(false)} aria-label={t("Hide the progress")} title={t("Hide the progress")}>
            <Icon name="close" />
          </button>
        </header>
        {drawerFull && <StreamView id={id} tab={tab} detail={detail} view={view} running={running} compact stanceTitles={stanceTitles} waiting={!!phase} />}
      </section>
      {PANES.filter((x) => opened.current.has(x)).map((x) => (
        <section class="pane view" key={x} aria-label={x === "report" ? t("Report") : t("Positions map")} {...viewProps(x)}>
          <div class={`pane-body ${x}-body${detail.regenerating ? " regenerating" : ""}`}>
            {x === "report" ? <ReportView detail={detail} report={report} sourcesOpen={!!find} view={view} branches={sessions.filter((s) => s.parent?.id === id)} running={running} scenarioTitle={scenario?.title} stanceTitles={stanceTitles} decisions={!live && view.report ? <ReportDecisions id={id} decisions={decisions} sessions={sessions} meta={meta} onChanged={onDecisionsChanged} /> : null} onAsk={canAsk ? askFrom : undefined} onNumber={openNumber} /> : <MapView detail={detail} view={view} stanceTitles={stanceTitles} />}
          </div>
        </section>
      ))}
      {split && layout.chat === "over" && <div class="pane-scrim" aria-hidden="true" onClick={() => setDrawer(false)} />}
      </div>
      {infoShown && (
        <aside class="info" inert={layout.panel === "none"} id="session-panel" aria-label={t("Session panel")}>
          <SessionPanel detail={detail} view={view} report={report} stanceTitles={stanceTitles} running={live} tab={panel.tab} onTab={(next) => savePanel({ ...panel, tab: next })} contents={tab === "report"} find={find} mapHref={tab === "map" ? undefined : tabLink("map")} onAsk={canAsk ? askFrom : undefined} onNumber={openNumber} numbers={!live && report.markdown ? { focus: numberFocus, editable: canAsk || !!detail.listingNumbers, cost: turnCost(detail, view, "moderator"), onChanged: () => void load(), ...(tab === "report" ? { onLocate: locateNumber } : {}) } : undefined} />
        </aside>
      )}
      </div>
    </div>
  );
}

/** How long the views and the side panels move: --slide in base.css, and a frame or two more. */
const SLIDE_MS = 260;

/** True while something is open, and until it has slid away. */
function usePresence(open: boolean): boolean {
  const [here, setHere] = useState(open);
  if (open && !here) setHere(true);
  useEffect(() => {
    if (open) return;
    const timer = setTimeout(() => setHere(false), SLIDE_MS);
    return () => clearTimeout(timer);
  }, [open]);
  return open || here;
}

const TAB_ORDER: Tab[] = ["stream", "report", "map"];
const PANES = ["report", "map"] as const;
const TABS: { id: Tab; label: () => string }[] = [
  { id: "stream", label: () => t("Chat") },
  { id: "report", label: () => t("Report") },
  { id: "map", label: () => t("Positions map") },
];

/** The title turns into a field in place: Enter or leaving it saves, Escape cancels. */
function TitleField({ title, onDone }: { title: string; onDone: (title: string | null) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const done = useRef(false);
  useEffect(() => input.current?.select(), []);
  const finish = (save: boolean) => {
    if (done.current) return;
    done.current = true;
    const next = input.current?.value.trim() ?? "";
    onDone(save && next && next !== title ? next : null);
  };
  return (
    <input
      ref={input}
      class="bar-rename"
      autofocus
      defaultValue={title}
      maxLength={120}
      aria-label={t("New session name")}
      onKeyDown={(e) => {
        if (e.key === "Enter" && !e.isComposing) finish(true);
        if (e.key === "Escape") finish(false);
      }}
      onBlur={() => finish(true)}
    />
  );
}

/** Dev builds: has the moderator write the report again from the saved discussion and dossiers. */
function RegenerateReport({ id, detail, onStarted }: { id: string; detail: SessionDetail; onStarted: () => void }) {
  const [error, setError] = useState<string | null>(null);
  const busy = !!detail.regenerating;
  const failure = error ?? detail.regenerateError ?? null;
  const label = busy ? t("The moderator is writing the report again…") : failure ? t("Failed: {error}", { error: shortError(failure, t) }) : t("Regenerate the report (dev)");
  return (
    <button
      type="button"
      class={`bar-btn regen-btn${busy ? " busy" : ""}${failure && !busy ? " failed" : ""}`}
      aria-label={label}
      title={label}
      disabled={busy}
      onClick={() => {
        setError(null);
        api.regenerateReport(id).then(onStarted, (e: Error) => setError(e.message));
      }}
    >
      <Icon name="regenerate" />
    </button>
  );
}

/**
 * The report's one "Export" button: download the report as .md or save it as a PDF, from a menu.
 * Beside the icon it briefly says how the PDF went ("PDF saved").
 */
function ReportActions({ id, detail, view, running }: { id: string; detail: SessionDetail; view: ReturnType<typeof buildView>; running: boolean }) {
  const menus = useMenus<"export">();
  const [state, setState] = useState<"idle" | "busy" | "saved" | "failed">("idle");
  const md = reportMarkdown(detail, view);
  // While it runs there is nothing to export yet.
  if (!md || running) return null;
  const flash = (next: typeof state) => {
    setState(next);
    setTimeout(() => setState((s) => (s === "busy" ? s : "idle")), 1800);
  };
  const pdf = async () => {
    if (!host.exportPdf) {
      window.print();
      return;
    }
    setState("busy");
    try {
      const saved = await host.exportPdf(chatTitle({ ...detail, title: view.title ?? detail.title }, 80));
      flash(saved ? "saved" : "idle");
    } catch {
      flash("failed");
    }
  };
  const label = state === "busy" ? t("Preparing PDF…") : state === "saved" ? t("PDF saved") : state === "failed" ? t("Failed") : null;
  const pick = (fn: () => void) => () => {
    menus.set(null);
    fn();
  };
  const open = async (button: HTMLElement) => {
    if (!nativeMenus) return menus.toggle("export");
    menus.set("export");
    const picked = await popup(
      [...(detail.reportMd ? [{ id: "md", label: t("Export .md") }] : []), { id: "pdf", label: t("Export PDF"), hint: t("Save the report as PDF") }, { id: "zip", label: t("Export .zip"), hint: t("The whole consilium folder: transcripts, materials, research") }],
      button,
    );
    menus.set(null);
    if (picked === "md") download(api.reportUrl(id));
    if (picked === "pdf") void pdf();
    if (picked === "zip") download(api.archiveUrl(id));
  };
  return (
    <div class="export-wrap" ref={menus.root as RefObject<HTMLDivElement>}>
      <button type="button" class="bar-btn" aria-haspopup="menu" aria-expanded={menus.open === "export"} aria-label={t("Export")} title={t("Export")} disabled={state === "busy"} onClick={(e) => void open(e.currentTarget as HTMLElement)}>
        <Icon name="share" size={17} />
        <span role="status">{label}</span>
      </button>
      {menus.open === "export" && !nativeMenus && (
        <div class="menu export-menu" role="menu" aria-label={t("Export")}>
          {detail.reportMd && !running && (
            <a class="menu-item" role="menuitem" href={api.reportUrl(id)} download onClick={() => menus.set(null)}>
              <Icon name="download" size={16} />
              <span class="grow">{t("Export .md")}</span>
            </a>
          )}
          {!running && (
            <button type="button" class="menu-item" role="menuitem" title={t("Save the report as PDF")} onClick={pick(() => void pdf())}>
              <Icon name="report" size={16} />
              <span class="grow">{t("Export PDF")}</span>
            </button>
          )}
          {!running && (
            <a class="menu-item" role="menuitem" href={api.archiveUrl(id)} download title={t("The whole consilium folder: transcripts, materials, research")} onClick={() => menus.set(null)}>
              <Icon name="folder" size={16} />
              <span class="grow">{t("Export .zip")}</span>
            </a>
          )}
        </div>
      )}
    </div>
  );
}

/** Before the consilium begins: what it waits for, and a way to cancel. */
function WaitingFoot({ id, phase }: { id: string; phase: "preparing" | "review" }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <div class="composer compact waiting-foot">
      <span class="composer-hint grow" role="status">
        {error ? t("Failed: {error}", { error }) : phase === "preparing" ? t("The consilium starts after you approve the context.") : t("Check the files above: the consilium starts after “Approve and start”.")}
      </span>
      <button
        type="button"
        class="btn ghost small"
        disabled={busy}
        onClick={() => {
          setBusy(true);
          api.stop(id, "cancel").catch((e: Error) => (setError(e.message), setBusy(false)));
        }}
      >
        {t("Cancel")}
      </button>
    </div>
  );
}

/** While the consilium runs: a note for everyone, sent before the next critique round. */
function NoteComposer({ id, view, seats, line }: { id: string; view: ReturnType<typeof buildView>; seats: { color?: number }[]; line: string }) {
  const [text, setText] = useState("");
  const [state, setState] = useState<"idle" | "sending" | "queued" | string>("idle");
  const [stopping, setStopping] = useState<"summarize" | "cancel" | null>(null);
  const stopped = view.stopped ?? stopping;
  // First press: end the discussion and let the moderator sum up. During that summary: cancel it too.
  const stopMode: "summarize" | "cancel" | null = !stopped ? "summarize" : stopped === "summarize" ? "cancel" : null;
  const stopLabel = stopMode === "summarize" ? t("Stop the consilium: the moderator will summarize the answers so far") : t("Cancel the summary too");
  const stop = async () => {
    if (!stopMode) return;
    const mode = stopMode;
    setStopping(mode);
    try {
      await api.stop(id, mode);
    } catch (err) {
      setStopping(null);
      setState((err as Error).message);
    }
  };
  const send = async (e?: Event) => {
    e?.preventDefault();
    if (!text.trim() || state === "sending") return;
    setState("sending");
    try {
      await api.note(id, text.trim());
      setText("");
      setState("queued");
    } catch (err) {
      setState((err as Error).message);
    }
  };
  return (
    <form class="composer compact" data-voice-box onSubmit={(e) => void send(e)}>
      <label for="note" class="sr-only">
        {t("A note for all participants")}
      </label>
      <textarea
        id="note"
        data-voice="text"
        rows={1}
        value={text}
        placeholder={stopped ? t("The consilium is stopped") : t("Add a note; it will be taken into account in the next round…")}
        disabled={!!stopped}
        onInput={(e) => (setText((e.target as HTMLTextAreaElement).value), state !== "sending" && setState("idle"))}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
            e.preventDefault();
            void send();
          }
        }}
      />
      <div class="composer-bar">
        <span class="panel-pill static">
          <SeatStack seats={seats} />
          {tn(seats.length, "{n} participant", "{n} participants")}
        </span>
        <MicButton disabled={!!stopped} />
        <span class="grow" />
        <span class="composer-hint" role="status">
          {stopped === "summarize"
            ? t("The moderator is summarizing. ■ cancels the summary too")
            : stopped === "cancel"
              ? t("Stopping…")
              : state === "queued"
                ? t("The note goes in before the next critique round")
                : state !== "idle" && state !== "sending"
                  ? t("Failed: {error}", { error: state })
                  : line}
        </span>
        {text.trim() && !stopped ? (
          <button type="submit" class="send-btn" aria-label={t("Send the note")} disabled={state === "sending"}>
            <Icon name="send" stroke={2.2} />
          </button>
        ) : (
          <button type="button" class="send-btn" aria-label={stopLabel} title={stopLabel} disabled={!stopMode} onClick={() => void stop()}>
            <span class="stop" />
          </button>
        )}
      </div>
    </form>
  );
}

/** What one more turn of this seat costs, as far as the session can tell. */
function turnCost(detail: SessionDetail, view: SessionView, seat: string): string {
  if (detail.demo) return t("demo, uses no limits");
  const provider = view.seats.find((s) => s.id === seat)?.provider ?? view.moderator?.provider ?? "";
  const name = PROVIDER_NAMES[provider] ?? provider;
  if (view.seats.some((s) => s.provider === provider && s.transport === "api")) return t("paid through the {name} API key", { name });
  const points = detail.turnCosts?.[seat];
  if (points === undefined) return t("uses the {name} limit", { name });
  return points < 1 ? t("less than 1% of the {name} 5-hour limit", { name }) : t("about {p}% of the {name} 5-hour limit", { p: Math.round(points), name });
}

const BRANCH_ROUNDS = [1, 2, 3];

/** Who can sit in a branch after this round, as the menu shows them; `answered`: they have an answer to go on with. */
function branchSeats(detail: SessionDetail, view: SessionView, round: number): (LineupSeat & { answered: boolean })[] {
  const gone = new Set(detail.dropped.map((d) => d.seat));
  return view.seats.flatMap((s) => {
    const rounds = (view.answersBySeat.get(s.id) ?? []).map((a) => a.round);
    const there = rounds.includes(round);
    if (gone.has(s.id) && !there) return [];
    return [{ id: s.id, provider: s.provider, role: s.role.id, ...(s.model ? { model: s.model } : {}), ...(s.stance ? { stance: s.stance } : {}), color: s.color, answered: there || rounds.some((r) => r <= round) }];
  });
}

/** What the branch costs: a turn of every participant in each round, one more for those who start from scratch, then the moderator's checks and report. */
function branchCost(detail: SessionDetail, view: SessionView, rounds: number, seats: { provider: ProviderId; from?: string; keeps: boolean }[]): string {
  if (detail.demo) return t("demo, uses no limits");
  const checks = detail.panel.rounds.early_stop ? rounds - 1 : 0;
  const viaApi = (x: { provider: ProviderId; from?: string }) => view.seats.some((s) => s.transport === "api" && (x.from ? s.id === x.from : s.provider === x.provider));
  /** Someone new costs what the others of the same provider do on average. */
  const usual = (provider: ProviderId) => {
    const all = view.seats.flatMap((s) => (s.provider === provider ? (detail.turnCosts?.[s.id] ?? []) : []));
    return all.length ? all.reduce((a, b) => a + b, 0) / all.length : undefined;
  };
  const turns = [
    ...seats.filter((s) => !viaApi(s)).map((s) => ({ provider: s.provider as string, points: s.from ? detail.turnCosts?.[s.from] : usual(s.provider), n: rounds + (s.keeps ? 0 : 1) })),
    ...(view.moderator ? [{ provider: view.moderator.provider as string, points: detail.turnCosts?.["moderator"], n: 1 + checks }] : []),
  ];
  const known = new Map<string, number>();
  for (const x of turns) {
    const points = x.points;
    if (points === undefined) return t("Uses the participants' subscription limits");
    known.set(x.provider, (known.get(x.provider) ?? 0) + points * x.n);
  }
  const list = [...known].map(([p, points]) => `${PROVIDER_NAMES[p] ?? p} ${points < 1 ? "<1" : Math.round(points)}%`).join(", ");
  return t("About {list} of the 5-hour limit", { list });
}

const plainSeat = ({ id, provider, role, model, stance, color }: LineupSeat): LineupSeat => ({ id, provider, role, ...(model ? { model } : {}), ...(stance ? { stance } : {}), ...(color !== undefined ? { color } : {}) });

interface FollowUpProps {
  detail: SessionDetail;
  meta: Meta | null;
  spaces: Space[];
  onStarted: () => void;
  view: SessionView;
  stanceTitles: Record<string, string>;
  state: ComposerState;
  /** Absent when nobody can be asked: the field only takes the next question. */
  setState?: (s: ComposerState) => void;
  onAsk: (seat: string, question: string) => Promise<void>;
}

/** After the summary: the next question to the same panel, a question to one of its participants, or a "what if" branch. */
function FollowUp({ detail, meta, spaces, onStarted, view, stanceTitles, state, setState, onAsk }: FollowUpProps) {
  const { mode } = state;
  const [rounds, setRounds] = useState(1);
  const [text, setText] = useKept("question", "");
  const [busy, setBusy] = useState(false);
  const single = useSingleLaunch();
  const [error, setError] = useState<string | null>(null);
  const [drag, setDrag] = useState(false);
  const ctx = useContextItems();
  const menus = useMenus<"plus" | "rounds" | "lineup">();
  /** The line-up of the branch; null: as in this chat. */
  const [lineup, setLineup] = useState<LineupSeat[] | null>(null);
  const [moderatorModel, setModeratorModel] = useState("");
  useEffect(() => {
    menus.set(null);
    setError(null);
  }, [mode]);
  const field = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (state.focus) field.current?.focus({ preventScroll: true });
  }, [state.focus, mode]);
  const people = (detail.askable ?? []).map((id) => {
    const s = view.seats.find((x) => x.id === id);
    return { id, title: s ? seatTitle(s, stanceTitles) : t("Moderator"), role: s?.role ?? ("moderator" as const), color: s?.color };
  });
  const who = people.find((p) => p.id === state.seat) ?? people[0];
  const available = detail.analysis.rounds;
  const from = state.afterRound ?? available.at(-1);
  const waiting = mode === "ask" && !!detail.asking;
  const before = branchSeats(detail, view, from ?? 0);
  const seats = lineup ?? before;
  const kept = keptSeats(seats, before);
  const keeps = kept.map((i) => !!before[i]?.answered);
  const lineupNew = seats.length !== before.length || kept.includes(-1);
  const replacedModerator = view.timeline.findLast((i) => i.kind === "replaced" && i.seat === "moderator");
  const moderator: Moderator = { ...detail.panel.moderator, ...(replacedModerator?.kind === "replaced" ? { provider: replacedModerator.to.provider, model: replacedModerator.to.model } : {}) };
  const castChanged = lineupNew || !!moderatorModel;
  const fresh = keeps.filter((k) => !k).length;
  const nobodyStays = lineupNew && !keeps.includes(true);
  const canBeEmpty = mode === "branch" && castChanged;
  const blocked = (!text.trim() && !canBeEmpty) || busy || (mode === "new" ? ctx.busy : mode === "ask" ? !who || waiting : from === undefined || nobodyStays);
  const voice = useComposerVoice(menus.root as RefObject<HTMLElement>, !busy && !text.trim() && !canBeEmpty);
  const panel = meta?.panels.find((p) => p.name === detail.panelName || p.id === detail.panelName);
  // The answer to this question is the natural context for the next one.
  const [previous, setPrevious] = useState<PreviousSession[]>([]);
  const offered = useRef(false);
  useEffect(() => {
    if (offered.current || !detail.reportMd) return;
    offered.current = true;
    setPrevious((l) => (l.some((p) => p.id === detail.id) ? l : [{ id: detail.id, question: detail.question, ...(detail.title ? { title: detail.title } : {}) }, ...l]));
  }, [detail.reportMd]);

  const askWho = async (): Promise<boolean> => {
    setBusy(true);
    setError(null);
    try {
      await onAsk(who!.id, text.trim());
      setText("");
    } catch (e) {
      setError((e as Error).message);
    }
    setBusy(false);
    return false;
  };
  const startBranch = async (): Promise<boolean> => {
    setBusy(true);
    setError(null);
    try {
      const { id } = await api.branch(detail.id, {
        afterRound: from!,
        note: text.trim(),
        rounds,
        ...(lineupNew ? { participants: seatColors(seats).map((color, i) => (kept[i] === -1 ? { ...plainSeat(seats[i]!), color } : { keep: before[kept[i]!]!.id, color })) } : {}),
        ...(moderatorModel ? { moderator: { provider: moderator.provider, model: moderatorModel } } : {}),
      });
      setText("");
      onStarted();
      navigate(href({ page: "session", id, tab: "stream" }));
      return true;
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
      return false;
    }
  };
  const send = async (e?: Event) => {
    e?.preventDefault();
    if (blocked || voice.mustWait()) return;
    if (mode === "ask") return single(askWho);
    if (mode === "branch") return single(startBranch);
    if (!panel) return setError(t("This panel is no longer among the presets. Ask the question from the home screen."));
    return single(() => startNext(panel.id, panel.scenario));
  };
  const startNext = async (panelId: string, scenario: string): Promise<boolean> => {
    setBusy(true);
    setError(null);
    try {
      // Same seats (with their models), moderator, space, scenario, rounds, depth and anonymity as this session.
      const { id } = await api.start(launchRequest({
        question: text,
        panel: panelId,
        moderator: detail.panel.moderator,
        space: spaces.find((x) => x.id === detail.space)?.id ?? null,
        previous,
        participants: detail.panel.participants.map(({ id, provider, role, model, stance, deep_research, color }) => ({ id, provider, role, ...(color !== undefined ? { color } : {}), ...(model ? { model } : {}), ...(stance ? { stance } : {}), ...(deep_research ? { deep_research } : {}) })),
        ...(detail.panel.scenario !== scenario ? { scenario: detail.panel.scenario } : {}),
        // A branch may have run more critique rounds than a new consilium allows.
        rounds: Math.min(5, detail.panel.rounds.critique),
        earlyStop: detail.panel.rounds.early_stop,
        ...(detail.panel.depth ? { depth: detail.panel.depth } : {}),
        ...(detail.panel.anonymous_critique !== undefined ? { anonymous: detail.panel.anonymous_critique } : {}),
        ...ctx.request(),
      }));
      setText("");
      onStarted();
      navigate(href({ page: "session", id, tab: "stream" }));
      return true;
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
      return false;
    }
  };

  const MODES: { id: ComposerState["mode"]; label: string }[] = [
    { id: "new", label: t("New consilium") },
    { id: "ask", label: t("Ask a participant") },
    { id: "branch", label: t("What if") },
  ];
  const words = {
    new: { label: t("Next question"), placeholder: t("Ask the next question with the same lineup…"), send: t("Convene the consilium") },
    ask: { label: t("Question to a participant"), placeholder: t("Ask about their position…"), send: t("Ask: {name}", { name: who?.title ?? "" }) },
    branch: { label: t("What changes"), placeholder: castChanged ? t("What changes: a new condition or fact (optional)") : t("What if… A new condition or fact"), send: t("Start the branch") },
  }[mode];
  const hint = mode === "ask" ? (waiting ? t("Wait for the answer to ask the next question") : who ? `${t("One turn: {name}", { name: who.title })} · ${turnCost(detail, view, who.id)}` : "") : mode === "branch" ? branchCost(detail, view, rounds, seats.map((s, i) => ({ provider: s.provider, from: before[kept[i]!]?.id, keeps: keeps[i]! }))) : "";

  return (
    <form class="composer-wrap" style="width:100%" ref={menus.root as RefObject<HTMLFormElement>} onSubmit={(e) => void send(e)}>
      <div class={`composer compact${setState ? " modes" : ""}${drag ? " drag" : ""}`} data-voice-box {...(mode !== "new" ? {} : dropHandlers(ctx, setDrag))}>
        {setState && (
          <div class="composer-modes">
            <Seg as="span" role="group" aria-label={t("What to ask")}>
              {MODES.map((m) => (
                <button key={m.id} type="button" aria-pressed={mode === m.id} onClick={() => setState({ ...state, mode: m.id, focus: state.focus + 1 })}>
                  {m.label}
                </button>
              ))}
            </Seg>
            <span class={`composer-hint mode-note${mode !== "new" ? " on" : ""}`} aria-hidden={mode === "new"}>
              {mode === "branch" ? t("This chat stays as is") : t("The report stays as is")}
            </span>
          </div>
        )}
        <AutoHeight>
          {mode === "new" && (ctx.items.length > 0 || previous.length > 0) && (
            <div class="ctx-chips composer-extra" key="new">
              <PreviousChips items={previous} current={detail.id} onRemove={(pid) => setPrevious((l) => l.filter((p) => p.id !== pid))} />
              <ContextChips ctx={ctx} />
            </div>
          )}
          {mode === "ask" && (
            <div class="ask-who composer-extra" key="ask" role="group" aria-label={t("Who to ask")}>
              {people.map((p) => (
                <button key={p.id} type="button" class="ask-pill" aria-pressed={p.id === who?.id} onClick={() => setState?.({ ...state, seat: p.id, focus: state.focus + 1 })}>
                  <SeatAvatar role={p.role} color={p.color} size={22} />
                  {p.title}
                </button>
              ))}
            </div>
          )}
          {mode === "branch" && (
            <div class="ask-who branch-rounds composer-extra" key="branch" role="group" aria-label={t("Branch after")}>
              <span class="composer-hint" aria-hidden="true">
                {t("Branch after")}
              </span>
              {available.map((r) => (
                <button key={r} type="button" class="ask-pill" aria-pressed={r === from} onClick={() => setState?.({ ...state, afterRound: r, focus: state.focus + 1 })}>
                  {t("Round {n}", { n: r + 1 })}
                </button>
              ))}
              {meta && (
                <button type="button" class={`panel-pill lineup-btn${castChanged ? " changed" : ""}`} aria-haspopup="dialog" aria-expanded={menus.open === "lineup"} onClick={() => menus.toggle("lineup")} title={t("Line-up of the branch")}>
                  <SeatStack seats={seats} />
                  {[tn(seats.length, "{n} participant", "{n} participants"), lineupNew && fresh ? tn(fresh, "{n} new", "{n} new") : ""].filter(Boolean).join(" · ")}
                  <Icon name="chevronDown" size={14} stroke={2} />
                </button>
              )}
            </div>
          )}
        </AutoHeight>
        <label for="fq" class="sr-only">
          {words.label}
        </label>
        <textarea
          id="fq"
          data-voice="text"
          ref={field}
          rows={1}
          {...(mode === "new" ? {} : { maxLength: 4000 })}
          value={text}
          placeholder={words.placeholder}
          onInput={(e) => (setText((e.target as HTMLTextAreaElement).value), setError(null))}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
              e.preventDefault();
              void send();
            }
          }}
        />
        <div class="composer-bar">
          {mode === "new" && (
            <button key="plus" type="button" class="icon-btn" aria-label={t("Add context")} aria-expanded={menus.open === "plus"} onClick={() => menus.toggle("plus")}>
              <Icon name="plus" stroke={2} />
            </button>
          )}
          {mode === "branch" && (
            <button key="rounds" type="button" class="ask-btn rounds-btn" aria-haspopup="menu" aria-expanded={menus.open === "rounds"} onClick={() => menus.toggle("rounds")}>
              {tn(rounds, "{n} more critique round", "{n} more critique rounds")}
              <Icon name="chevronDown" size={12} stroke={2} />
            </button>
          )}
          {voice.aside && <MicButton key="mic" />}
          <span key="hint" class={`composer-hint grow${error && mode !== "new" ? " error" : ""}`} role="status">
            {error && mode !== "new" ? t("Failed: {error}", { error }) : hint}
          </span>
          {mode === "new" && (
            <span key="lineup" class="panel-pill static" title={pt(detail.panelName)}>
              <SeatStack seats={detail.panel.participants} />
              {t("Same lineup")}
            </span>
          )}
          {voice.round ? (
            <MicButton key="round-mic" round />
          ) : (
            <button key="send" type="submit" class="send-btn" aria-label={words.send} title={words.send} disabled={blocked || voice.dictating}>
              {busy || waiting ? <span class="dots" style="--c:currentColor"><i /><i /><i /></span> : <Icon name="send" stroke={2.2} />}
            </button>
          )}
        </div>
      </div>
      {menus.open === "lineup" && mode === "branch" && meta && (
        <PanelMenu
          meta={meta}
          panel={null}
          moderator={moderator}
          scenario={detail.scenario ?? detail.panel.scenario}
          seats={seats}
          branch={{ keeps, ...(nobodyStays ? { problem: t("Keep at least one participant of this chat") } : {}) }}
          changed={castChanged}
          space={spaces.find((x) => x.id === detail.space) ?? null}
          models={{ "@moderator": moderatorModel }}
          onPick={(id) => setLineup(lineupOf(meta.panels.find((p) => p.id === id)!).map(({ stance, ...s }) => ({ ...s, ...(stance && stanceTitles[stance] ? { stance } : {}) })))}
          onReset={() => (setLineup(null), setModeratorModel(""))}
          onSeats={(s) => setLineup(s.map(plainSeat))}
          onModel={(_, v) => setModeratorModel(v)}
        />
      )}
      {menus.open === "rounds" && (
        <div class="menu up rounds-menu" role="menu" aria-label={t("Critique rounds")}>
          {BRANCH_ROUNDS.map((n) => (
            <button key={n} type="button" class={`menu-item${n === rounds ? " on" : ""}`} role="menuitemradio" aria-checked={n === rounds} onClick={() => (setRounds(n), menus.set(null))}>
              <span class="grow">{tn(n, "{n} more critique round", "{n} more critique rounds")}</span>
              {n === rounds && <Icon name="check" size={16} stroke={2} />}
            </button>
          ))}
        </div>
      )}
      {menus.open === "plus" && mode === "new" && <PlusMenu ctx={ctx} up previous={previous} onPrevious={(p) => setPrevious((l) => (l.some((x) => x.id === p.id) ? l.filter((x) => x.id !== p.id) : [...l, p]))} onClose={() => menus.set(null)} />}
      {error && mode === "new" && (
        <div class="error form-error enter" role="alert">
          {error}
        </div>
      )}
    </form>
  );
}
