import { Skel } from "./Skeleton";
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import type { RefObject } from "preact";
import { api } from "../api";
import { host } from "../host";
import { buildView, chatTitle, formatDuration, initials, PROVIDER_NAMES, seatColor, seatTitle, type SessionView } from "../model";
import { type Find, href, navigate } from "../router";
import { spaceColor } from "../spaces";
import { isLive, type Decision, type LoggedEvent, type Meta, type SessionDetail, type SessionSummary, type Space } from "../types";
import { ContextChips, dropHandlers, useContextItems } from "./ContextPicker";
import { PlusMenu } from "./PlusMenu";
import { depthLabel, PreviousChips, roundsLabel, SeatStack, type PreviousSession } from "./sessionOptions";
import { Icon } from "./icons";
import { MapView } from "./MapView";
import { useMenus } from "./menu";
import { ApprovedContext, ContextReviewCard, LibrarianCards } from "./ProjectContext";
import { reportMarkdown } from "../reportHtml";
import { Fold } from "./Fold";
import { ReportDecisions } from "./ReportDecisions";
import { ReportView } from "./ReportView";
import { ProgressRow, StreamView } from "./StreamView";
import { shortError } from "../errors";
import { t, tn } from "../i18n";
import { pt } from "../i18n/presets";

type Tab = "stream" | "report" | "map";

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

export function SessionPage({ id, tab, find, meta, spaces, sessions, decisions, onDecisionsChanged, onChanged }: { id: string; tab: Tab; /** Where a search result leads. */ find?: Find; meta: Meta | null; spaces: Space[]; sessions: SessionSummary[]; decisions: Decision[]; onDecisionsChanged: () => void; onChanged: () => void }) {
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
  const [composer, setComposer] = useState<ComposerState>({ mode: "new", seat: "", focus: 0 });
  useEffect(() => setComposer({ mode: "new", seat: "", focus: 0 }), [id]);
  // With the report or map open the chat is hidden; this slides it back in as a drawer over the pane.
  const [drawer, setDrawer] = useState(false);
  useEffect(() => setDrawer(false), [id, tab]);
  useEffect(() => {
    if (!drawer) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setDrawer(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [drawer]);

  // "Ask about this" in the search: the chat opens over the found place, addressed to that participant.
  const askSeat = detail?.askable?.find((x) => x === find?.ask);
  useEffect(() => {
    if (!askSeat) return;
    setComposer((c) => ({ ...c, mode: "ask", seat: askSeat, focus: c.focus + 1 }));
    setDrawer(true);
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

  // The map's numbers come from the server: refresh them while the session runs.
  const answeredCount = events.filter((e) => e.event.type === "answered").length;
  useEffect(() => {
    if (tab === "map" && detail?.status === "running") void api.session(id).then((d) => setDetail((prev) => (prev ? { ...prev, analysis: d.analysis } : d)));
  }, [tab, answeredCount]);

  const view = useMemo(() => buildView(events), [events]);
  const scenario = meta?.scenarios.find((s) => s.id === (detail?.scenario ?? detail?.panel.scenario));
  const stanceTitles = scenario?.stances ?? {};

  if (error) return <div class="empty error enter">{t("Session not found: {error}", { error })}</div>;
  // A finished session opens straight on its report (the sidebar links there): the placeholder keeps the
  // chat hidden as well, so it does not flash in and slide away once the session loads.
  if (!detail && tab !== "stream")
    return (
      <div class="session split">
        <section class="chat" inert aria-hidden="true" />
        <section class="pane" aria-busy="true" aria-label={t("Loading the session")}>
          <header class="pane-head">
            <Skel w={72} h={32} r={9} />
            <Skel w="34%" h={20} r={8} />
            <span class="grow" />
            <Skel w={190} h={32} r={10} />
          </header>
          <div class="pane-body">
            <div class="session-skel">
              <Skel w={220} h={12} />
              <Skel w="58%" h={28} r={8} />
              <div class="bubble">
                {[0, 1, 2].map((k) => (
                  <Skel key={k} w={k === 2 ? "64%" : "100%"} h={13} />
                ))}
              </div>
              {[0, 1].map((i) => (
                <div class="bubble" key={i}>
                  <Skel w={160} h={14} />
                  <Skel w="100%" h={12} />
                  <Skel w="72%" h={12} />
                </div>
              ))}
            </div>
          </div>
        </section>
      </div>
    );
  if (!detail)
    return (
      <div class="session">
        <section class="chat" aria-busy="true" aria-label={t("Loading the session")}>
          <header class="session-head">
            <Skel w="52%" h={24} r={8} />
            <Skel w={120} h={26} r={13} />
          </header>
          <div class="session-skel">
            {[3, 2, 3].map((n, i) => (
              <div class="bubble" key={i}>
                <Skel w={140} h={13} />
                {Array.from({ length: n }, (_, k) => (
                  <Skel key={k} w={k === n - 1 ? "62%" : "100%"} h={12} />
                ))}
              </div>
            ))}
          </div>
        </section>
      </div>
    );

  const live = isLive(detail.status) && !view.finished;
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
  const totalMs = detail.finishedAt ? new Date(detail.finishedAt).getTime() - new Date(detail.startedAt).getTime() : null;
  const ready = ctx?.spaces.filter((l) => l.stage === "ready" || l.stage === "failed").length ?? 0;
  const status = phase === "preparing" ? (
    <span class="chip">
      <span class="live" aria-hidden="true" />
      {ctx!.spaces.length > 1 ? t("Librarians are preparing the context · {ready} of {total}", { ready, total: ctx!.spaces.length }) : t("The librarian is preparing the context")}
    </span>
  ) : phase === "review" ? (
    <span class="chip warn">{t("Context ready · approve")}</span>
  ) : running && !detail.elsewhere && view.modelQuestions.size ? (
    <span class="chip warn">{t("Choose another model")}</span>
  ) : running ? (
    <span class="chip">
      <span class="live" aria-hidden="true" />
      {view.stopped ? (view.synthesizing ? t("Stopped · the moderator is writing the summary") : t("Stopping…")) : view.synthesizing ? t("The moderator is writing the summary") : view.currentRound < 0 ? t("Deep Research · before round 1") : `${t("Round {n} of {total}", { n: view.currentRound + 1, total: detail.panel.rounds.critique + 1 })} · ${view.currentRound === 0 ? t("independent positions") : t("critique")}`}
    </span>
  ) : detail.status === "interrupted" || (detail.resumable && !running) ? (
    <span class="chip warn">{t("Interrupted")}</span>
  ) : stoppedNoReport ? (
    <span class="chip">{t("Stopped")}</span>
  ) : failed ? (
    <span class="chip bad">{t("No summary")}</span>
  ) : (
    <span class="chip">{t("Finished")}{totalMs !== null ? ` · ${formatDuration(totalMs)}` : ""}</span>
  );
  const researchChip = detail.panel.participants.some((p) => p.deep_research) && (
    <span class="chip research">
      <Icon name="research" size={15} stroke={2} />
      {t("Deep Research")}
    </span>
  );
  const seriesChip = detail.series && (
    <a class="chip series-chip" href={href({ page: "series", id: detail.series.id })} title={t("Open the series")}>
      <Icon name="repeat" size={15} stroke={2} />
      {t("Series")}
    </a>
  );
  const split = tab !== "stream";
  const canAsk = !live && !!detail.askable?.length && !detail.regenerating;
  const askFrom = (seat: string) => {
    setComposer((c) => ({ ...c, mode: "ask", seat, focus: c.focus + 1 }));
    if (split) setDrawer(true);
  };
  const ask = async (seat: string, question: string) => {
    await api.ask(id, seat, question);
    setGeneration((g) => g + 1);
  };
  const branchRound = composer.afterRound ?? detail.analysis.rounds.at(-1);
  const branchFrom = (afterRound: number) => setComposer((c) => ({ ...c, mode: "branch", afterRound, focus: c.focus + 1 }));
  const title = chatTitle({ ...detail, title: view.title ?? detail.title });
  const tabLink = (t: Tab) => href({ page: "session", id, tab: t });

  return (
    <div class={`session${split ? " split" : ""}${split && drawer ? " drawer-open" : ""}`}>
      <section
        class="chat"
        aria-label={t("Consilium progress")}
        inert={split && !drawer}
        onClick={(e) => {
          // A link inside the drawer (the report card, a follow-up) leads to the pane or away: close the drawer.
          if (drawer && (e.target as HTMLElement).closest("a[href]")) setDrawer(false);
        }}
      >
        <header class="session-head">
          <h1 title={detail.question}>{title}</h1>
          {status}
          {researchChip}
          {seriesChip}
          {split && (
            <button type="button" class="side-icon" onClick={() => setDrawer(false)} aria-label={t("Hide the chat")} title={t("Hide the chat")}>
              <Icon name="sidebar" />
            </button>
          )}
          {!split && (
            <nav class="seg" aria-label={t("Session sections")}>
              <a href={tabLink("stream")} aria-current="page">
                {t("Progress")}
              </a>
              <a href={tabLink("report")}>{t("Report")}</a>
              <a href={tabLink("map")}>{t("Positions map")}</a>
            </nav>
          )}
        </header>
        <StreamView id={id} tab={tab} detail={detail} view={view} running={running} compact={split} stanceTitles={stanceTitles} before={before} waiting={!!phase} onResume={resume} resuming={resuming} resumeError={resumeError} onAskAgain={canAsk && !detail.asking ? (f) => void ask(f.seat, f.question).catch(() => setGeneration((g) => g + 1)) : undefined} onBranch={canAsk ? branchFrom : undefined} branchFrom={canAsk && composer.mode === "branch" ? branchRound : undefined} />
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
              <NoteComposer id={id} view={view} participants={view.seats.length || detail.panel.participants.length} line={`${pt(scenario?.title) ?? detail.panel.scenario} · ${detail.panel.depth && detail.panel.depth !== "standard" && !detail.panel.participants.some((p) => p.deep_research) ? `${depthLabel(detail.panel.depth).toLowerCase()} · ` : ""}${detail.panel.participants.some((p) => p.deep_research) ? `${t("Deep Research")} · ` : ""}${roundsLabel(detail.panel.rounds.critique)}`} />
            ) : (
              <FollowUp detail={detail} meta={meta} compact={split} onStarted={onChanged} view={view} stanceTitles={stanceTitles} state={canAsk ? composer : { ...composer, mode: "new" }} setState={canAsk ? setComposer : undefined} onAsk={ask} />
            )}
          </div>
        </div>
      </section>
      {split && (
        <section class="pane" aria-label={t("Result")} key="pane">
          <div class="pane-scrim" aria-hidden="true" onClick={() => setDrawer(false)} />
          <header class="pane-head">
            <button type="button" class="pane-chat" onClick={() => setDrawer((v) => !v)} aria-expanded={drawer} title={t("Show the chat")}>
              <Icon name="sidebar" size={17} />
              <span class="lbl">{t("Chat")}</span>
            </button>
            <span class="pane-div" aria-hidden="true" />
            <h1 class="pane-title" title={detail.question}>
              {title}
            </h1>
            <span class="pane-status">
              {status}
              {researchChip}
              {seriesChip}
            </span>
            <span class="grow" />
            <nav class="seg" aria-label={t("Result")}>
              <a href={tabLink("report")} aria-current={tab === "report" ? "page" : undefined}>
                {t("Report")}
              </a>
              <a href={tabLink("map")} aria-current={tab === "map" ? "page" : undefined}>
                {t("Positions map")}
              </a>
            </nav>
            {tab === "report" && meta?.devTools && !running && (detail.research?.length || detail.panel.participants.some((p) => p.deep_research)) ? (
              <RegenerateReport id={id} detail={detail} onStarted={() => setDetail((d) => (d ? { ...d, regenerating: true, regenerateError: undefined } : d))} />
            ) : null}
            {tab === "report" && <ReportActions id={id} detail={detail} view={view} running={running} />}
            <a class="side-icon" href={tabLink("stream")} aria-label={t("Close the pane")} title={t("Close the pane")}>
              <Icon name="close" />
            </a>
          </header>
          <div class={`pane-body${detail.regenerating ? " regenerating" : ""}`}>
            {tab === "report" ? <ReportView find={find} detail={detail} view={view} branches={sessions.filter((s) => s.parent?.id === id)} running={running} scenarioTitle={scenario?.title} stanceTitles={stanceTitles} mapHref={tabLink("map")} decisions={!live && view.report ? <ReportDecisions id={id} decisions={decisions} sessions={sessions} meta={meta} onChanged={onDecisionsChanged} /> : null} onAsk={canAsk ? askFrom : undefined} /> : <MapView detail={detail} view={view} stanceTitles={stanceTitles} />}
          </div>
        </section>
      )}
    </div>
  );
}

/**
 * The report's one "Export" button: download the report as .md or save it as a PDF, from a menu.
 * The button's label briefly says how the PDF went ("PDF saved").
 */
/** Dev builds: has the moderator write the report again from the saved discussion and dossiers. */
function RegenerateReport({ id, detail, onStarted }: { id: string; detail: SessionDetail; onStarted: () => void }) {
  const [error, setError] = useState<string | null>(null);
  const busy = !!detail.regenerating;
  const failure = error ?? detail.regenerateError ?? null;
  const label = busy ? t("The moderator is writing the report again…") : failure ? t("Failed: {error}", { error: shortError(failure, t) }) : t("Regenerate the report (dev)");
  return (
    <button
      type="button"
      class={`side-icon regen-btn${busy ? " busy" : ""}${failure && !busy ? " failed" : ""}`}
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
  const label = state === "busy" ? t("Preparing PDF…") : state === "saved" ? t("PDF saved") : state === "failed" ? t("Failed") : t("Export");
  const pick = (fn: () => void) => () => {
    menus.set(null);
    fn();
  };
  return (
    <div class="export-wrap" ref={menus.root as RefObject<HTMLDivElement>}>
      <button type="button" class="btn ghost small" aria-haspopup="menu" aria-expanded={menus.open === "export"} disabled={state === "busy"} onClick={() => menus.toggle("export")}>
        <span class="ico-m">
          <Icon name="download" size={16} />
        </span>
        <span class="lbl">{label}</span>
        <Icon name="chevronDown" size={14} stroke={2} />
      </button>
      {menus.open === "export" && (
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
function NoteComposer({ id, view, participants, line }: { id: string; view: ReturnType<typeof buildView>; participants: number; line: string }) {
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
    <form class="composer compact" onSubmit={(e) => void send(e)}>
      <label for="note" class="sr-only">
        {t("A note for all participants")}
      </label>
      <textarea
        id="note"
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
          <SeatStack count={participants} />
          {tn(participants, "{n} participant", "{n} participants")}
        </span>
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

/** A question to one participant or the moderator: who, the text, and what the turn costs. */
function AskFields({ detail, view, stanceTitles, state, setState, onAsk }: { detail: SessionDetail; view: SessionView; stanceTitles: Record<string, string>; state: ComposerState; setState: (s: ComposerState) => void; onAsk: (seat: string, question: string) => Promise<void> }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (state.focus && state.mode === "ask") field.current?.focus({ preventScroll: true });
  }, [state.focus, state.mode]);
  const people = (detail.askable ?? []).map((id) => {
    const i = view.seats.findIndex((s) => s.id === id);
    const s = view.seats[i];
    return s ? { id, title: seatTitle(s, stanceTitles), avatar: initials(pt(s.role.title)), color: seatColor(i) } : { id, title: t("Moderator"), avatar: t("M"), color: null };
  });
  const who = people.find((p) => p.id === state.seat) ?? people[0];
  const waiting = !!detail.asking;
  const send = async () => {
    if (!who || !text.trim() || busy || waiting) return;
    setBusy(true);
    setError(null);
    try {
      await onAsk(who.id, text.trim());
      setText("");
    } catch (e) {
      setError((e as Error).message);
    }
    setBusy(false);
  };
  if (!who) return null;
  return (
    <div class="ask-fields">
      <div class="ask-who" role="group" aria-label={t("Who to ask")}>
        {people.map((p) => (
          <button key={p.id} type="button" class="ask-pill" aria-pressed={p.id === who.id} onClick={() => setState({ ...state, seat: p.id, focus: state.focus + 1 })}>
            <span class={`avatar xs${p.color ? "" : " mod"}`} aria-hidden="true" style={p.color ? `background:${p.color}` : undefined}>
              {p.avatar}
            </span>
            {p.title}
          </button>
        ))}
      </div>
      <label for="ask" class="sr-only">
        {t("Question to a participant")}
      </label>
      <textarea
        id="ask"
        ref={field}
        rows={1}
        value={text}
        placeholder={t("Ask about their position…")}
        onInput={(e) => (setText((e.target as HTMLTextAreaElement).value), setError(null))}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
            e.preventDefault();
            void send();
          }
        }}
      />
      <div class="composer-bar">
        <span class={`composer-hint grow${error ? " error" : ""}`} role="status">
          {error ? t("Failed: {error}", { error }) : waiting ? t("Wait for the answer to ask the next question") : `${t("One turn: {name}", { name: who.title })} · ${turnCost(detail, view, who.id)}`}
        </span>
        <button type="button" class="send-btn" aria-label={t("Ask: {name}", { name: who.title })} disabled={!text.trim() || busy || waiting} onClick={() => void send()}>
          {busy || waiting ? <span class="dots" style="--c:currentColor"><i /><i /><i /></span> : <Icon name="send" stroke={2.2} />}
        </button>
      </div>
    </div>
  );
}

const BRANCH_ROUNDS = [1, 2, 3];

/** What the branch costs: a turn of every participant in each round, then the moderator's checks and report. */
function branchCost(detail: SessionDetail, view: SessionView, rounds: number): string {
  if (detail.demo) return t("demo, uses no limits");
  const gone = new Set(detail.dropped.map((d) => d.seat));
  const checks = detail.panel.rounds.early_stop ? rounds - 1 : 0;
  const turns = [
    ...view.seats.filter((s) => !gone.has(s.id) && s.transport !== "api").map((s) => ({ seat: s.id, provider: s.provider as string, n: rounds })),
    ...(view.moderator ? [{ seat: "moderator", provider: view.moderator.provider as string, n: 1 + checks }] : []),
  ];
  const known = new Map<string, number>();
  for (const x of turns) {
    const points = detail.turnCosts?.[x.seat];
    if (points === undefined) return t("Uses the participants' subscription limits");
    known.set(x.provider, (known.get(x.provider) ?? 0) + points * x.n);
  }
  const list = [...known].map(([p, points]) => `${PROVIDER_NAMES[p] ?? p} ${points < 1 ? "<1" : Math.round(points)}%`).join(", ");
  return t("About {list} of the 5-hour limit", { list });
}

interface BranchFieldsProps {
  detail: SessionDetail;
  view: SessionView;
  state: ComposerState;
  setState: (s: ComposerState) => void;
  rounds: number;
  menuOpen: boolean;
  onMenu: () => void;
  onStarted: () => void;
}

/** "What if": the round to branch after, the new condition, and what it costs. */
function BranchFields({ detail, view, state, setState, rounds, menuOpen, onMenu, onStarted }: BranchFieldsProps) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const active = state.mode === "branch";
  useEffect(() => {
    if (state.focus && active) field.current?.focus({ preventScroll: true });
  }, [state.focus, active]);
  const available = detail.analysis.rounds;
  const from = state.afterRound ?? available.at(-1);
  if (from === undefined) return null;
  const send = async () => {
    if (!text.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      const { id } = await api.branch(detail.id, { afterRound: from, note: text.trim(), rounds });
      onStarted();
      navigate(href({ page: "session", id, tab: "stream" }));
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };
  return (
    <div class="ask-fields">
      <div class="ask-who branch-rounds" role="group" aria-label={t("Branch after")}>
        <span class="composer-hint" aria-hidden="true">
          {t("Branch after")}
        </span>
        {available.map((r) => (
          <button key={r} type="button" class="ask-pill" aria-pressed={r === from} onClick={() => setState({ ...state, afterRound: r, focus: state.focus + 1 })}>
            {t("Round {n}", { n: r + 1 })}
          </button>
        ))}
      </div>
      <label for="branch-note" class="sr-only">
        {t("What changes")}
      </label>
      <textarea
        id="branch-note"
        ref={field}
        rows={1}
        maxLength={4000}
        value={text}
        placeholder={t("What if… A new condition or fact")}
        onInput={(e) => (setText((e.target as HTMLTextAreaElement).value), setError(null))}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
            e.preventDefault();
            void send();
          }
        }}
      />
      <div class="composer-bar">
        <button type="button" class="ask-btn rounds-btn" aria-haspopup="menu" aria-expanded={menuOpen} onClick={onMenu}>
          {tn(rounds, "{n} more critique round", "{n} more critique rounds")}
          <Icon name="chevronDown" size={12} stroke={2} />
        </button>
        <span class={`composer-hint grow${error ? " error" : ""}`} role="status">
          {error ? t("Failed: {error}", { error }) : branchCost(detail, view, rounds)}
        </span>
        <button type="button" class="send-btn" aria-label={t("Start the branch")} title={t("Start the branch")} disabled={!text.trim() || busy} onClick={() => void send()}>
          {busy ? <span class="dots" style="--c:currentColor"><i /><i /><i /></span> : <Icon name="send" stroke={2.2} />}
        </button>
      </div>
    </div>
  );
}

interface FollowUpProps {
  detail: SessionDetail;
  meta: Meta | null;
  compact: boolean;
  onStarted: () => void;
  view: SessionView;
  stanceTitles: Record<string, string>;
  state: ComposerState;
  /** Absent when nobody can be asked: the field only takes the next question. */
  setState?: (s: ComposerState) => void;
  onAsk: (seat: string, question: string) => Promise<void>;
}

/** After the summary: the next question to the same panel, a question to one of its participants, or a "what if" branch. */
function FollowUp({ detail, meta, compact, onStarted, view, stanceTitles, state, setState, onAsk }: FollowUpProps) {
  const { mode } = state;
  const [rounds, setRounds] = useState(1);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [drag, setDrag] = useState(false);
  const ctx = useContextItems();
  const menus = useMenus<"plus" | "rounds">();
  useEffect(() => menus.set(null), [mode]);
  const panel = meta?.panels.find((p) => p.name === detail.panelName || p.id === detail.panelName);
  // The answer to this question is the natural context for the next one.
  const [previous, setPrevious] = useState<PreviousSession[]>([]);
  const offered = useRef(false);
  useEffect(() => {
    if (offered.current || !detail.reportMd) return;
    offered.current = true;
    setPrevious((l) => (l.some((p) => p.id === detail.id) ? l : [{ id: detail.id, question: detail.question, ...(detail.title ? { title: detail.title } : {}) }, ...l]));
  }, [detail.reportMd]);

  const send = async (e?: Event) => {
    e?.preventDefault();
    if (!text.trim() || busy || ctx.busy) return;
    if (!panel) return setError(t("This panel is no longer among the presets. Ask the question from the home screen."));
    setBusy(true);
    setError(null);
    try {
      // Same seats (with their models), scenario, rounds, depth and anonymity as this session.
      const { id } = await api.start({
        question: text.trim(),
        panel: panel.id,
        participants: detail.panel.participants.map(({ id, provider, role, model, stance, deep_research }) => ({ id, provider, role, ...(model ? { model } : {}), ...(stance ? { stance } : {}), ...(deep_research ? { deep_research } : {}) })),
        ...(detail.panel.scenario !== panel.scenario ? { scenario: detail.panel.scenario } : {}),
        // A branch may have run more critique rounds than a new consilium allows.
        rounds: Math.min(5, detail.panel.rounds.critique),
        earlyStop: detail.panel.rounds.early_stop,
        ...(detail.panel.depth ? { depth: detail.panel.depth } : {}),
        ...(detail.panel.anonymous_critique !== undefined ? { anonymous: detail.panel.anonymous_critique } : {}),
        ...(detail.panel.moderator.model ? { models: { "@moderator": detail.panel.moderator.model } } : {}),
        ...(previous.length ? { previous: previous.map((p) => p.id) } : {}),
        ...ctx.request(),
      });
      onStarted();
      navigate(href({ page: "session", id, tab: "stream" }));
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };

  return (
    <form class="composer-wrap" style="width:100%" ref={menus.root as RefObject<HTMLFormElement>} onSubmit={(e) => void send(e)}>
      <div class={`composer compact${setState ? " modes" : ""}${drag ? " drag" : ""}`} {...(mode !== "new" ? {} : dropHandlers(ctx, setDrag))}>
        {setState && (
          <div class="composer-modes">
            <span class="seg" role="group" aria-label={t("What to ask")}>
              <button type="button" aria-pressed={mode === "new"} onClick={() => setState({ ...state, mode: "new" })}>
                {t("New consilium")}
              </button>
              <button type="button" aria-pressed={mode === "ask"} onClick={() => setState({ ...state, mode: "ask", focus: state.focus + 1 })}>
                {t("Ask a participant")}
              </button>
              <button type="button" aria-pressed={mode === "branch"} onClick={() => setState({ ...state, mode: "branch", focus: state.focus + 1 })}>
                {t("What if")}
              </button>
            </span>
            <span class={`composer-hint mode-note${mode !== "new" ? " on" : ""}`} aria-hidden={mode === "new"}>
              {mode === "branch" ? t("This chat stays as is") : t("The report stays as is")}
            </span>
          </div>
        )}
        <Fold open={mode === "new"}>
        <div class="composer-body">
        {(ctx.items.length > 0 || previous.length > 0) && (
          <div class="ctx-chips">
            <PreviousChips items={previous} current={detail.id} onRemove={(pid) => setPrevious((l) => l.filter((p) => p.id !== pid))} />
            <ContextChips ctx={ctx} />
          </div>
        )}
        <label for="fq" class="sr-only">
          {t("Next question")}
        </label>
        <textarea
          id="fq"
          rows={1}
          value={text}
          placeholder={compact ? t("Next question with the same lineup…") : t("Ask the next question with the same lineup…")}
          onInput={(e) => (setText((e.target as HTMLTextAreaElement).value), setError(null))}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
              e.preventDefault();
              void send();
            }
          }}
        />
        <div class="composer-bar">
          <button type="button" class="icon-btn" aria-label={t("Add context")} aria-expanded={menus.open === "plus"} onClick={() => menus.toggle("plus")}>
            <Icon name="plus" stroke={2} />
          </button>
          <span class="grow" />
          <span class="panel-pill static" title={pt(detail.panelName)}>
            <SeatStack count={detail.panel.participants.length} />
            {t("Same lineup")}
          </span>
          <button type="submit" class="send-btn" aria-label={t("Convene the consilium")} disabled={!text.trim() || busy || ctx.busy}>
            {busy ? <span class="dots" style="--c:currentColor"><i /><i /><i /></span> : <Icon name="send" stroke={2.2} />}
          </button>
        </div>
        </div>
        </Fold>
        {setState && (
          <Fold open={mode === "ask"}>
            <AskFields detail={detail} view={view} stanceTitles={stanceTitles} state={state} setState={setState} onAsk={onAsk} />
          </Fold>
        )}
        {setState && (
          <Fold open={mode === "branch"}>
            <BranchFields detail={detail} view={view} state={state} setState={setState} rounds={rounds} menuOpen={menus.open === "rounds"} onMenu={() => menus.toggle("rounds")} onStarted={onStarted} />
          </Fold>
        )}
      </div>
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
