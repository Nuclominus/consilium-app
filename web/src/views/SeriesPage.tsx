import type { RefObject } from "preact";
import { useKept } from "../kept";
import { useCallback, useEffect, useMemo, useState } from "preact/hooks";
import { api } from "../api";
import { serverError } from "../errors";
import { t, tn } from "../i18n";
import { renderMarkdown } from "../markdown";
import { chatTitle } from "../model";
import { withTransition } from "../motion";
import { href } from "../router";
import { clock, dayLabel, defaultSchedule, runLabel, scheduleLabel, whenLabel, type Schedule } from "../schedule";
import { isLive, type ReportPoint, type RunProgress, type SeriesDetail, type SeriesRun } from "../types";
import { Icon, type IconName } from "./icons";
import { Fold } from "./Fold";
import { nativeMenus, popup } from "../nativeMenu";
import { useMenus } from "./menu";
import { ScheduleForm } from "./ScheduleForm";
import { statusLabel } from "./Sidebar";
import { Skel } from "./Skeleton";

const sameDay = (a: string, b: string) => new Date(a).toDateString() === new Date(b).toDateString();

/** One question asked again on a schedule: its runs, and what changed from one to the next. */
export function SeriesPage({ id, stamp, devTools, onChanged }: { id: string; devTools?: boolean; /** Changes when the app's list of sessions does. */ stamp: string; onChanged: () => void }) {
  const [s, setS] = useState<SeriesDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [picked, setPicked] = useKept<string | null>("run", null);

  const load = useCallback(
    () =>
      api.seriesDetail(id).then(
        (d) => (setS(d), setError(null)),
        (e: Error) => setError(e.message),
      ),
    [id],
  );
  useEffect(() => void load(), [load, stamp]);
  // A planned run starts by itself: look for it while the page is open.
  useEffect(() => {
    const timer = setInterval(() => void load(), s?.live ? 5000 : 30_000);
    return () => clearInterval(timer);
  }, [load, s?.live]);

  const act = async (work: () => Promise<unknown>) => {
    setActionError(null);
    try {
      await work();
      await load();
      onChanged();
    } catch (e) {
      setActionError((e as Error).message);
    }
  };

  if (!s && error) return <div class="empty error enter">{t("Could not open the series: {error}", { error })}</div>;
  if (!s)
    return (
      <div class="series" aria-busy="true" aria-label={t("Loading the series")}>
        <div class="series-in">
          <Skel w="55%" h={28} r={8} />
          <Skel w="80%" h={14} />
          <Skel w="100%" h={90} r={14} />
          <Skel w="100%" h={180} r={16} />
        </div>
      </div>
    );

  const withReport = s.history.filter((r) => r.hasReport);
  const run = withReport.find((r) => r.id === picked) ?? withReport.at(-1);
  const starts = s.history.map((r) => r.startedAt);
  const liveRun = s.history.find((r) => isLive(r.status));

  return (
    <div class="series">
      <div class="series-in">
        <header class="series-head">
          <div class="series-title">
            <span class="section-label">
              {t("Series")} · {tn(s.runs, "{n} run", "{n} runs")}
            </span>
            <h1>{chatTitle(s, 120)}</h1>
            {s.title && <p>{s.question}</p>}
          </div>
          <SeriesMenu s={s} last={s.history.at(-1)} act={act} devTools={devTools} />
        </header>
        {actionError && (
          <div class="error enter" role="alert">
            {actionError}
          </div>
        )}
        <nav class="series-runs" aria-label={t("Runs of the series")}>
          {s.history.map((r) => (
            <RunCard key={r.id} r={r} date={runLabel(r.startedAt, starts)} first={r.id === withReport[0]?.id} on={r.id === run?.id} onPick={() => withTransition(() => setPicked(r.id))} />
          ))}
          <NextCard s={s} live={!!liveRun} />
        </nav>
        {s.missed && (
          <div class="series-note warn enter">
            {s.missed.reason === "limit"
              ? t("The run planned {when} was skipped: the 5-hour limit was short.", { when: whenLabel(new Date(s.missed.due)) })
              : t("The run planned {when} could not start: {error}", { when: whenLabel(new Date(s.missed.due)), error: serverError(s.missed.error ?? "", t) })}
          </div>
        )}
        {run ? <RunResult key={run.id} r={run} date={runLabel(run.startedAt, starts)} ended={s.state === "stopped"} /> : <div class="series-note enter">{liveRun ? t("The first report is being prepared.") : t("There is no report in this series yet.")}</div>}
      </div>
    </div>
  );
}

const STAGES: Record<RunProgress["stage"], (p: RunProgress) => string> = {
  start: () => t("Participants are getting ready"),
  research: () => t("Deep Research"),
  answers: () => t("First answers"),
  critique: (p) => t("Critique {n} of {total}", { n: p.round ?? 1, total: p.rounds ?? 1 }),
  report: () => t("The moderator writes the report"),
};

function RunStage({ p }: { p: RunProgress }) {
  const stage = STAGES[p.stage](p);
  const n = { n: p.done ?? 0, total: p.of ?? 0 };
  const count = !p.of ? "" : p.stage === "research" ? t("{n} of {total} finished", n) : t("{n} of {total} answered", n);
  return (
    <>
      <span class="run-conf run-progress" role="progressbar" aria-label={t("Consilium progress")} aria-valuenow={p.percent} aria-valuemin={0} aria-valuemax={100} aria-valuetext={[stage, count].filter(Boolean).join(", ")}>
        <span class="meter">
          <div style={`width:${p.percent}%`} />
        </span>
        {p.percent}%
      </span>
      <span class="muted run-stage">
        <span key={stage} class="enter">
          {stage}
        </span>
        {count && <span>{count}</span>}
      </span>
    </>
  );
}

function RunCard({ r, date, first, on, onPick }: { r: SeriesRun; date: string; first: boolean; on: boolean; onPick: () => void }) {
  const changes = r.diff ? r.diff.added.length + r.diff.gone.length : null;
  const note = !r.hasReport ? (r.status === "running" ? t("running now") : (statusLabel(r.status) ?? t("no summary"))) : first ? t("First report") : changes === null ? "" : changes ? tn(changes, "{n} change", "{n} changes") : t("no changes");
  const body = (
    <>
      <b>{date}</b>
      {r.progress && !r.hasReport ? (
        <RunStage p={r.progress} />
      ) : r.confidence !== null ? (
        <span class="run-conf" title={t("Participants' average final confidence")}>
          <span class="meter">
            <div style={`width:${r.confidence}%;background:var(--green)`} />
          </span>
          {r.confidence}%
        </span>
      ) : (
        isLive(r.status) && <span class="live" aria-hidden="true" />
      )}
      {!(r.progress && !r.hasReport) && <span class="muted">{note}</span>}
    </>
  );
  return r.hasReport ? (
    <button type="button" class="run-card enter" aria-current={on ? "true" : undefined} onClick={onPick}>
      {body}
    </button>
  ) : (
    <a class="run-card enter" href={href({ page: "session", id: r.id, tab: "stream" })}>
      {body}
    </a>
  );
}

function NextCard({ s, live }: { s: SeriesDetail; live: boolean }) {
  if (live) return null;
  const at = s.nextRunAt ? new Date(s.nextRunAt) : null;
  return (
    <div class="run-card next">
      <b>{at ? dayLabel(at) : s.state === "paused" ? t("Paused") : t("Repeats ended")}</b>
      <span class="muted">
        {!at
          ? s.state === "paused"
            ? t("no runs until you resume")
            : t("the reports stay here")
          : s.waiting?.reason === "limit"
            ? t("Waiting for the limit until {time}", { time: clock(at) })
            : s.waiting
              ? t("Could not start, next try at {time}", { time: clock(at) })
              : t("Next run at {time}", { time: clock(at) })}
      </span>
    </div>
  );
}

function RunResult({ r, date, ended }: { r: SeriesRun; date: string; ended: boolean }) {
  const answer = useMemo(() => renderMarkdown(r.answer ?? "", { seats: [] }), [r.answer]);
  return (
    <>
      {r.late && r.due && (
        <div class="series-note enter">
          {r.late === "closed"
            ? t("This run was planned {when}. It started later because Consilium was closed or the computer slept.", { when: whenLabel(new Date(r.due)) })
            : t("This run was planned {when}. It waited for the limit to reset.", { when: whenLabel(new Date(r.due)) })}
        </div>
      )}
      <div class="report-prose enter">
        <section class="lead-box">
          <div class="lead-label">{t("Short answer")}</div>
          <div dangerouslySetInnerHTML={{ __html: answer }} />
          {r.confidence !== null && (
            <div class="conf-bar">
              <span>{t("Participants' average final confidence")}</span>
              <span class="meter">
                <div style={`width:${r.confidence}%;background:var(--green)`} />
              </span>
              <b>{r.confidence}%</b>
            </div>
          )}
        </section>
      </div>
      {r.diff && r.previousAt ? (
        <section class="card series-changes enter">
          <h2>{t("What changed since {date}", { date: sameDay(r.previousAt, r.startedAt) ? clock(new Date(r.previousAt)) : dayLabel(new Date(r.previousAt)) })}</h2>
          {r.change && <div class="series-change" dangerouslySetInnerHTML={{ __html: renderMarkdown(r.change, { seats: [] }) }} />}
          <Changes diff={r.diff} />
        </section>
      ) : (
        !ended && <div class="series-note enter">{t("This is the first report. After the next run you will see here what changed.")}</div>
      )}
      <div class="series-links">
        <a class="btn ghost" href={href({ page: "session", id: r.id, tab: "report" })}>
          <Icon name="report" />
          {t("Full report of {date}", { date })}
        </a>
        <a class="btn ghost" href={href({ page: "session", id: r.id, tab: "map" })}>
          <Icon name="map" />
          {t("Positions map")}
        </a>
      </div>
    </>
  );
}

type Kind = "added" | "gone" | "kept";
type Filter = "all" | Kind;

const KINDS: Record<Kind, { mark: IconName; label: () => string }> = {
  added: { mark: "plus", label: () => t("New") },
  gone: { mark: "minus", label: () => t("Gone") },
  kept: { mark: "equals", label: () => t("Still there") },
};

const GROUPS: { id: ReportPoint["group"]; label: () => string }[] = [
  { id: "conclusion", label: () => t("Conclusions") },
  { id: "dispute", label: () => t("Disputes") },
  { id: "question", label: () => t("Open questions") },
];

/** Every point that is new, gone or still there, one line each; its text opens on a click. */
function Changes({ diff }: { diff: NonNullable<SeriesRun["diff"]> }) {
  const changed = diff.added.length + diff.gone.length;
  const [filter, setFilter] = useKept<Filter>("changes", changed ? "all" : "kept");
  const filters: { id: Filter; label: string; n: number }[] = [
    { id: "all", label: t("All changes"), n: changed },
    ...(["added", "gone", "kept"] as const).map((id) => ({ id, label: KINDS[id].label(), n: diff[id].length })),
  ];
  const kinds: Kind[] = filter === "all" ? ["added", "gone"] : [filter];
  return (
    <>
      <div class="change-filters" role="group" aria-label={t("Which points to show")}>
        {filters.map((f) => (
          <button key={f.id} type="button" class="pill" aria-pressed={f.id === filter} disabled={!f.n} onClick={() => withTransition(() => setFilter(f.id))}>
            {f.label} · {f.n}
          </button>
        ))}
      </div>
      {GROUPS.map((g) => {
        const points = kinds.flatMap((kind) => diff[kind].filter((p) => p.group === g.id).map((p) => ({ kind, p })));
        return (
          points.length > 0 && (
            <section key={g.id} class="change-group">
              <h3 class="section-label">{g.label()}</h3>
              <ul>
                {points.map(({ kind, p }) => (
                  <Change key={`${kind} ${p.title}`} kind={kind} p={p} />
                ))}
              </ul>
            </section>
          )
        );
      })}
    </>
  );
}

function Change({ kind, p }: { kind: Kind; p: ReportPoint }) {
  const [open, setOpen] = useState(false);
  const body = useMemo(() => (p.body ? renderMarkdown(p.body, { seats: [] }) : ""), [p.body]);
  const line = (
    <>
      <span class={`change-mark ${kind}`} role="img" aria-label={KINDS[kind].label()} title={KINDS[kind].label()}>
        <Icon name={KINDS[kind].mark} size={14} stroke={2.6} />
      </span>
      <span class="change-title">{p.title}</span>
    </>
  );
  if (!body) return <li class="change-line">{line}</li>;
  return (
    <li>
      <button type="button" class="change-line" aria-expanded={open} onClick={() => setOpen(!open)}>
        {line}
        <Icon name="chevronDown" size={16} />
      </button>
      <Fold open={open}>
        <div class="change-body" dangerouslySetInnerHTML={{ __html: body }} />
      </Fold>
    </li>
  );
}

function SeriesMenu({ s, last, act, devTools }: { s: SeriesDetail; devTools?: boolean; last?: SeriesRun; act: (work: () => Promise<unknown>) => Promise<void> }) {
  const menus = useMenus<"main" | "schedule">();
  const [draft, setDraft] = useState<Schedule>(s.schedule);
  const close = () => menus.set(null);
  const run = (work: () => Promise<unknown>) => {
    close();
    void act(work);
  };
  const edit = () => {
    setDraft({ ...defaultSchedule(), ...s.schedule });
    menus.set("schedule");
  };
  const active = s.state === "active";
  const setState = (state: "active" | "paused" | "stopped") => run(() => api.updateSeries(s.id, { state }));
  const open = async (button: HTMLElement) => {
    if (!nativeMenus || menus.open) return menus.set(menus.open ? null : "main");
    menus.set("main");
    const picked = await popup(
      [
        { id: "edit", label: s.state === "stopped" ? t("Repeat again…") : t("Change the schedule…") },
        { id: "run", label: t("Run now"), enabled: !s.live },
        ...(s.state === "paused" ? [{ id: "active", label: t("Resume") }] : []),
        ...(active ? [{ id: "paused", label: t("Pause"), hint: t("until you turn it on again") }] : []),
        ...(s.state !== "stopped" ? [{ type: "separator" as const }, { id: "stopped", label: t("End the repeats"), hint: t("all reports stay") }] : []),
      ],
      button,
    );
    if (picked === "edit") return edit();
    close();
    if (picked === "run") run(() => api.runSeries(s.id));
    if (picked === "active" || picked === "paused" || picked === "stopped") setState(picked);
  };
  return (
    <div class="series-menu" ref={menus.root as RefObject<HTMLDivElement>}>
      <button type="button" class={`btn series-btn${active ? "" : " off"}`} aria-haspopup="menu" aria-expanded={menus.open !== null} onClick={(e) => void open(e.currentTarget as HTMLElement)}>
        <Icon name={s.state === "paused" ? "pause" : "repeat"} />
        {active ? scheduleLabel(s.schedule) : s.state === "paused" ? t("Paused") : t("Repeats ended")}
        <Icon name="chevronDown" size={14} stroke={2} />
      </button>
      {menus.open === "main" && !nativeMenus && (
        <div class="menu" role="menu" aria-label={t("Schedule of the series")}>
          <button type="button" class="menu-item" role="menuitem" onClick={edit}>
            <Icon name="edit" size={17} />
            <span class="grow">{s.state === "stopped" ? t("Repeat again…") : t("Change the schedule…")}</span>
          </button>
          <button type="button" class="menu-item" role="menuitem" disabled={s.live} onClick={() => run(() => api.runSeries(s.id))}>
            <Icon name="send" size={17} />
            <span class="grow">{t("Run now")}</span>
          </button>
          {s.state === "paused" && (
            <button type="button" class="menu-item" role="menuitem" onClick={() => setState("active")}>
              <Icon name="repeat" size={17} />
              <span class="grow">{t("Resume")}</span>
            </button>
          )}
          {active && (
            <button type="button" class="menu-item" role="menuitem" onClick={() => setState("paused")}>
              <Icon name="pause" size={17} />
              <span class="grow col-text">
                <span>{t("Pause")}</span>
                <span class="hint">{t("until you turn it on again")}</span>
              </span>
            </button>
          )}
          {s.state !== "stopped" && (
            <>
              <div class="menu-sep" />
              <button type="button" class="menu-item danger" role="menuitem" onClick={() => setState("stopped")}>
                <Icon name="close" size={17} />
                <span class="grow col-text">
                  <span>{t("End the repeats")}</span>
                  <span class="hint">{t("all reports stay")}</span>
                </span>
              </button>
            </>
          )}
        </div>
      )}
      {menus.open === "schedule" && (
        <div class="menu schedule-menu" role="dialog" aria-label={t("Schedule")}>
          <ScheduleForm value={draft} onChange={setDraft} note="change" devTools={devTools} {...(last ? { last: new Date(last.startedAt) } : {})}>
            <button type="button" class="btn ghost small" onClick={close}>
              {t("Cancel")}
            </button>
            <button type="button" class="btn small" onClick={() => run(() => api.updateSeries(s.id, { schedule: draft, ...(s.state === "stopped" ? { state: "active" as const } : {}) }))}>
              {t("Save")}
            </button>
          </ScheduleForm>
        </div>
      )}
    </div>
  );
}
