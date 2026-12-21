import { Skel } from "./Skeleton";
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import type { RefObject } from "preact";
import { api } from "../api";
import { host } from "../host";
import { buildView, chatTitle, formatDuration } from "../model";
import { href, navigate } from "../router";
import { spaceColor } from "../spaces";
import { isLive, type LoggedEvent, type Meta, type SessionDetail, type Space } from "../types";
import { ContextChips, dropHandlers, useContextItems } from "./ContextPicker";
import { depthLabel, PlusMenu, PreviousChips, roundsLabel, SeatStack, type PreviousSession } from "./HomePage";
import { Icon } from "./icons";
import { MapView } from "./MapView";
import { useMenus } from "./menu";
import { ApprovedContext, ContextReviewCard, LibrarianCards } from "./ProjectContext";
import { ReportView, reportMarkdown } from "./ReportView";
import { ProgressRow, StreamView } from "./StreamView";
import { t, tn } from "../i18n";
import { pt } from "../i18n/presets";

type Tab = "stream" | "report" | "map";

export function SessionPage({ id, tab, meta, spaces, onChanged }: { id: string; tab: Tab; meta: Meta | null; spaces: Space[]; onChanged: () => void }) {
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
      if (cancelled || !d || !isLive(d.status)) return;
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
  const split = tab !== "stream";
  const title = chatTitle({ question: detail.question, title: view.title ?? detail.title });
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
        <StreamView id={id} tab={tab} detail={detail} view={view} running={running} compact={split} stanceTitles={stanceTitles} before={before} waiting={!!phase} onResume={resume} resuming={resuming} resumeError={resumeError} />
        <div class="chat-foot">
          <div>
            {running && <ProgressRow view={view} startedAt={detail.startedAt} stanceTitles={stanceTitles} />}
            {phase ? (
              <WaitingFoot id={id} phase={phase} />
            ) : running ? (
              <NoteComposer id={id} view={view} participants={view.seats.length || detail.panel.participants.length} line={`${pt(scenario?.title) ?? detail.panel.scenario} · ${detail.panel.depth && detail.panel.depth !== "standard" && !detail.panel.participants.some((p) => p.deep_research) ? `${depthLabel(detail.panel.depth).toLowerCase()} · ` : ""}${detail.panel.participants.some((p) => p.deep_research) ? `${t("Deep Research")} · ` : ""}${roundsLabel(detail.panel.rounds.critique)}`} />
            ) : (
              <FollowUp detail={detail} meta={meta} compact={split} onStarted={onChanged} />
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
            {tab === "report" ? <ReportView detail={detail} view={view} running={running} scenarioTitle={scenario?.title} stanceTitles={stanceTitles} mapHref={tabLink("map")} /> : <MapView detail={detail} view={view} stanceTitles={stanceTitles} />}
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
  const label = busy ? t("The moderator is writing the report again…") : failure ? t("Failed: {error}", { error: failure }) : t("Regenerate the report (dev)");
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
      const saved = await host.exportPdf(chatTitle({ question: detail.question, title: view.title ?? detail.title }, 80));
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

/** After the summary: the next question to the same panel. */
function FollowUp({ detail, meta, compact, onStarted }: { detail: SessionDetail; meta: Meta | null; compact: boolean; onStarted: () => void }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [drag, setDrag] = useState(false);
  const ctx = useContextItems();
  const menus = useMenus<"plus">();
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
        rounds: detail.panel.rounds.critique,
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
      <div class={`composer compact${drag ? " drag" : ""}`} {...dropHandlers(ctx, setDrag)}>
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
      {menus.open === "plus" && <PlusMenu ctx={ctx} up previous={previous} onPrevious={(p) => setPrevious((l) => (l.some((x) => x.id === p.id) ? l.filter((x) => x.id !== p.id) : [...l, p]))} onClose={() => menus.set(null)} />}
      {error && (
        <div class="error form-error enter" role="alert">
          {error}
        </div>
      )}
    </form>
  );
}
