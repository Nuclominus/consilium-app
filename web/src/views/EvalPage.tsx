import type { ComponentChildren } from "preact";
import { useKept } from "../kept";
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { api } from "../api";
import { lang, t, tn } from "../i18n";
import { pt } from "../i18n/presets";
import { formatDate, formatDuration, PROVIDER_NAMES } from "../model";
import { withTransition } from "../motion";
import { navigate } from "../router";
import type { EvalCell, EvalChoice, EvalForecast, EvalInfo, EvalQuestion, EvalRun, EvalScore, Meta, ProviderId } from "../types";
import { Dropdown } from "./Dropdown";
import { Icon } from "./icons";
import { compact } from "./TokenUsage";
import { LIMIT_COLORS } from "../limitRows";
import { Skel } from "./Skeleton";

const AGENTS: ProviderId[] = ["claude", "gemini", "gpt"];
const DEFAULT_COLUMNS = ["panel:expert", "panel:economy", "agent:claude", "agent:gemini", "agent:gpt"];
const POLL_MS = 1500;

const choiceOf = (id: string): EvalChoice => (id.startsWith("panel:") ? { panel: id.slice(6) } : { agent: id.slice(6) as ProviderId });

/** "1 h 40 min" for a whole run. */
function longTime(ms: number): string {
  const min = Math.max(1, Math.round(ms / 60_000));
  return min < 60 ? t("{m} min", { m: min }) : t("{h} h {m} min", { h: Math.floor(min / 60), m: min % 60 });
}

function checkName(q: EvalQuestion): string {
  return q.check === "number" ? t("number") : q.check === "exact" ? t("exact match") : t("judge");
}

/** `id`: a run in progress, paused or finished; without it, the setup of a new one. */
export function EvalPage({ id, meta }: { id?: string; meta: Meta | null }) {
  return id ? <RunView id={id} /> : <SetupView meta={meta} />;
}

function Page({ subtitle, actions, children }: { subtitle: ComponentChildren; actions?: ComponentChildren; children: ComponentChildren }) {
  return (
    <div class="eval">
      <div class="eval-in">
        <header class="eval-head">
          <div>
            <span class="section-label">{t("Settings")}</span>
            <h1>{t("Evaluation")}</h1>
            <p>{subtitle}</p>
          </div>
          {actions && <div class="eval-actions">{actions}</div>}
        </header>
        {children}
      </div>
    </div>
  );
}

function Dots({ providers }: { providers: string[] }) {
  return (
    <span class="eval-dots" aria-hidden="true">
      {providers.map((p, i) => (
        <span key={i} style={`background:${LIMIT_COLORS[p]}`} />
      ))}
    </span>
  );
}

function QuestionText({ q }: { q: EvalQuestion }) {
  return (
    <>
      <span class="eval-q">{q.question}</span>
      <span class="eval-ref">
        <span title={q.answer}>{q.answer}</span> · {checkName(q)}
      </span>
    </>
  );
}

function SetupView({ meta }: { meta: Meta | null }) {
  const [info, setInfo] = useState<EvalInfo | null>(null);
  const [setId, setSetId] = useKept<string | null>("set", null);
  const [columns, setColumns] = useKept<string[] | null>("columns", null);
  const [forecast, setForecast] = useState<EvalForecast | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api.evals().then(setInfo, (e: Error) => setError(e.message));
  }, []);

  const known = useMemo(() => {
    const m = new Map<string, { name: string; providers: string[] }>();
    for (const p of meta?.panels ?? []) m.set(`panel:${p.id}`, { name: pt(p.name), providers: p.participants.map((x) => x.provider) });
    for (const a of AGENTS) m.set(`agent:${a}`, { name: PROVIDER_NAMES[a]!, providers: [a] });
    return m;
  }, [meta]);
  const cols = meta ? (columns ?? DEFAULT_COLUMNS).filter((c) => known.has(c)) : [];
  const set = info?.sets.find((s) => s.id === setId) ?? info?.sets.find((s) => s.id === `basic-${lang()}`) ?? info?.sets[0];

  const colKey = cols.join(" ");
  useEffect(() => {
    if (!set || !cols.length) return setForecast(null);
    let stale = false;
    api.evalForecast(set.id, cols.map(choiceOf)).then(
      (f) => !stale && (setForecast(f), setError(null)),
      (e: Error) => !stale && setError(e.message),
    );
    return () => {
      stale = true;
    };
  }, [set?.id, colKey]);

  const change = (next: string[]) => withTransition(() => setColumns(next));
  const start = async () => {
    if (!set) return;
    setBusy(true);
    try {
      navigate(`/eval/${(await api.startEval(set.id, cols.map(choiceOf))).id}`);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };

  const free = [...known].filter(([id]) => !cols.includes(id));
  const option = ([id, k]: [string, { name: string }]) => ({ value: id, label: k.name });
  const active = info?.active ? info.runs.find((r) => r.id === info.active) : undefined;

  return (
    <Page
      subtitle={t("Every column answers all the questions. The cells fill in as the run goes.")}
      actions={
        info && meta ? (
          <>
            <span class="eval-pick">
              <Dropdown
                label={t("Question set")}
                value={set?.id ?? ""}
                display={set ? `${set.name} · ${tn(set.questions.length, "{n} question", "{n} questions")}` : t("No question sets")}
                groups={[{ options: info.sets.map((s) => ({ value: s.id, label: s.name })) }]}
                onChange={(v) => withTransition(() => setSetId(v))}
              />
            </span>
            {free.length > 0 && (
              <span class="eval-pick round">
                <Dropdown
                  label={t("Add a column")}
                  value=""
                  display={t("Add a column")}
                  groups={[
                    { label: t("Panels"), options: free.filter(([id]) => id.startsWith("panel:")).map(option) },
                    { label: t("Without a consilium"), options: free.filter(([id]) => id.startsWith("agent:")).map(option) },
                  ].filter((g) => g.options.length)}
                  onChange={(v) => change([...cols, v])}
                />
              </span>
            )}
          </>
        ) : undefined
      }
    >
      {error && <div class="error enter">{error}</div>}
      {active && (
        <a class="card eval-active enter" href={`/eval/${active.id}`}>
          <b>{t("An evaluation is running")}</b>
          <span class="muted">{t("{done} of {total} done", { done: active.done, total: active.total })}</span>
          <Icon name="chevronRight" size={16} stroke={2} />
        </a>
      )}
      {!set || !meta ? (
        !error && <Skel h={420} r={16} />
      ) : (
        <>
          <div class="eval-table-wrap">
            <table class="eval-table">
              <thead>
                <tr>
                  <th scope="col">{t("Question and reference")}</th>
                  {cols.map((c) => {
                    const k = known.get(c)!;
                    const ms = forecast?.columns.find((x) => x.id === c)?.ms;
                    return (
                      <th scope="col" key={c}>
                        <button type="button" class="eval-remove" aria-label={t("Remove column: {name}", { name: k.name })} title={t("Remove")} onClick={() => change(cols.filter((x) => x !== c))}>
                          <Icon name="close" size={12} stroke={2.4} />
                        </button>
                        <Dots providers={k.providers} />
                        <b>{k.name}</b>
                        <small>{tn(set.questions.length, "{n} run", "{n} runs")}</small>
                        <small>{ms === undefined ? "…" : `≈${longTime(ms * set.questions.length)}`}</small>
                      </th>
                    );
                  })}
                </tr>
              </thead>
              <tbody>
                {set.questions.map((q) => (
                  <tr key={q.id}>
                    <th scope="row">
                      <QuestionText q={q} />
                    </th>
                    {cols.map((c) => (
                      <td key={c}>
                        <span class="eval-mark" />
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <section class="card eval-foot">
            {cols.length === 0 ? (
              <p class="muted grow">{t("Add at least one panel or agent.")}</p>
            ) : (
              <>
                <div class="eval-cost">
                  <b>{forecast ? t("{runs}, about {time}", { runs: tn(forecast.runs, "{n} run", "{n} runs"), time: longTime(forecast.ms) }) : <Skel w={220} />}</b>
                  <span class="muted">{!forecast || forecast.basedOn > 0 ? t("Forecast from your past consiliums") : t("Rough estimate: there are no past consiliums yet")}</span>
                </div>
                <div class="eval-limits">
                  <span class="muted">{t("Share of the 5-hour limit")}</span>
                  {forecast?.limits.map((l) => (
                    <div class="limit-row" key={l.provider}>
                      <span class="name">{PROVIDER_NAMES[l.provider]}</span>
                      <div class={`meter${l.percent === null ? " unknown" : ""}`}>{l.percent !== null && <div style={`width:${Math.min(100, l.percent)}%;background:${LIMIT_COLORS[l.provider]}`} />}</div>
                      <span class="val">{l.percent === null ? "?" : `≈${l.percent}%`}</span>
                    </div>
                  ))}
                </div>
              </>
            )}
            <button type="button" class="btn" disabled={busy || !cols.length || !!info?.active} onClick={() => void start()}>
              {t("Start evaluation")}
            </button>
          </section>
          {forecast?.limits.some((l) => (l.percent ?? 0) > 100) && <p class="muted enter">{t("One 5-hour window will not be enough: the run will pause when the limit runs out, and you continue it later.")}</p>}
        </>
      )}
      {!!info?.runs.length && (
        <section class="eval-past">
          <span class="section-label">{t("Past runs")}</span>
          {info.runs.map((r) => (
            <a key={r.id} class="eval-past-row" href={`/eval/${r.id}`}>
              <span>{formatDate(r.startedAt)}</span>
              <span class="grow muted">
                {r.name} · {r.columns.map(pt).join(", ")}
              </span>
              <span class="muted">{r.status === "done" ? (r.best === null ? "" : t("best {p}%", { p: r.best })) : t("{done} of {total} done", { done: r.done, total: r.total })}</span>
              <Icon name="chevronRight" size={14} stroke={2} />
            </a>
          ))}
        </section>
      )}
    </Page>
  );
}

function RunView({ id }: { id: string }) {
  const [run, setRun] = useState<EvalRun | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useKept<string | null>("question", null);
  const [busy, setBusy] = useState(false);
  const live = run?.status === "running" || run?.status === "pausing";
  /** An answer to a request sent before a button press must not undo what the press showed. */
  const version = useRef(0);

  useEffect(() => {
    let stopped = false;
    const load = () => {
      const v = version.current;
      api.evalRun(id).then(
        (r) => !stopped && v === version.current && (setRun(r), setError(null)),
        (e: Error) => !stopped && setError(e.message),
      );
    };
    load();
    if (run && !live) return;
    const timer = setInterval(load, POLL_MS);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [id, live]);

  const act = async (fn: (id: string) => Promise<EvalRun>) => {
    setBusy(true);
    version.current++;
    try {
      const r = await fn(id);
      withTransition(() => setRun(r));
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
    version.current++;
    setBusy(false);
  };

  if (!run) return <Page subtitle={<Skel w={320} />}>{error ? <div class="error">{error}</div> : <Skel h={480} r={16} />}</Page>;

  const cellOf = (question: string, column: string) => run.cells.find((c) => c.question === question && c.column === column)!;
  const best = Math.max(...run.scores.map((s) => s.accuracy ?? -1));
  const firstMiss = run.status === "done" ? (run.questions.find((q) => run.cells.some((c) => c.question === q.id && c.status !== "correct")) ?? run.questions[0]) : undefined;
  const open = run.questions.find((q) => q.id === selected) ?? firstMiss;
  const failed = run.cells.filter((c) => c.status === "failed").length;
  const runs = tn(run.cells.length, "{n} run", "{n} runs");

  return (
    <Page
      subtitle={[formatDate(run.startedAt), run.set.name, run.status === "done" ? t("{runs} in {time}", { runs, time: longTime(run.activeMs) }) : runs].join(" · ")}
      actions={
        <>
          <a class="btn ghost" href={api.evalReportUrl(run.id)} download>
            <Icon name="download" size={16} />
            {t("Export")}
          </a>
          {!live && (
            <a class="btn enter" href="/eval">
              {t("New run")}
            </a>
          )}
        </>
      }
    >
      {error && <div class="error enter">{error}</div>}
      <div class="fold-box" data-open={run.status !== "done"} inert={run.status === "done"}>
        <div>
          <Progress run={run} busy={busy} onPause={() => void act(api.pauseEval)} onResume={() => void act(api.resumeEval)} />
        </div>
      </div>
      {run.status === "done" && failed > 0 && (
        <div class="card eval-active enter">
          <span class="grow">{tn(failed, "{n} answer could not be got or checked. It is not counted in the accuracy.", "{n} answers could not be got or checked. They are not counted in the accuracy.")}</span>
          <button type="button" class="btn ghost small" disabled={busy} onClick={() => void act(api.resumeEval)}>
            {t("Run them again")}
          </button>
        </div>
      )}
      <div class={`eval-body${open ? " split" : ""}`}>
        <div class="eval-table-wrap">
          <table class="eval-table pick">
            <thead>
              <tr>
                <th scope="col">{t("Question and reference")}</th>
                {run.columns.map((c) => (
                  <th scope="col" key={c.id}>
                    <Dots providers={c.providers} />
                    <b>{pt(c.name)}</b>
                    <Score s={run.scores.find((s) => s.column === c.id)!} best={best} />
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {run.questions.map((q) => (
                <tr key={q.id} class={open?.id === q.id ? "on" : undefined} onClick={() => setSelected(q.id)}>
                  <th scope="row">
                    <button type="button" class="eval-row-btn" aria-pressed={open?.id === q.id}>
                      <QuestionText q={q} />
                    </button>
                  </th>
                  {run.columns.map((c) => (
                    <td key={c.id}>
                      <Mark cell={cellOf(q.id, c.id)} />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {open && <Details key={open.id} run={run} q={open} cellOf={(c) => cellOf(open.id, c)} />}
      </div>
    </Page>
  );
}

function Score({ s, best }: { s: EvalScore; best: number }) {
  return (
    <>
      <span class={`eval-acc${s.accuracy !== null && s.accuracy === best ? " best" : ""}`}>{s.accuracy === null ? "–" : `${s.accuracy}%`}</span>
      <small>{s.avgMs === null ? "–" : formatDuration(s.avgMs)}</small>
      <small title={s.tokens ? t("{n} tokens", { n: compact(s.tokens) }) : undefined}>{s.tokens ? compact(s.tokens) : "–"}</small>
      {s.limits.length > 0 && (
        <small class="eval-spent" title={`${t("Share of the 5-hour limit")}: ${s.limits.map((l) => `${PROVIDER_NAMES[l.provider]} ${l.points}%`).join(", ")}`}>
          {s.limits.map((l) => (
            <span key={l.provider}>
              <i class="seat-dot" style={`background:${LIMIT_COLORS[l.provider]}`} />
              {l.points}%
            </span>
          ))}
        </small>
      )}
      {s.dropped > 0 && <small class="bad">{t("dropped out: {n}", { n: s.dropped })}</small>}
    </>
  );
}

function Mark({ cell }: { cell: EvalCell }) {
  const label = { pending: t("not run yet"), running: t("answering"), correct: t("correct"), wrong: t("wrong"), failed: t("no result") }[cell.status];
  return (
    <span key={cell.status} class={`eval-mark ${cell.status}`} role="img" aria-label={label} title={label}>
      {cell.status === "correct" && <Icon name="check" size={14} stroke={2.6} />}
      {cell.status === "wrong" && <Icon name="close" size={13} stroke={2.6} />}
      {cell.status === "failed" && "!"}
    </span>
  );
}

function Progress({ run, busy, onPause, onResume }: { run: EvalRun; busy: boolean; onPause: () => void; onResume: () => void }) {
  const done = run.cells.filter((c) => c.status !== "pending" && c.status !== "running").length;
  const now = run.cells.find((c) => c.status === "running");
  const column = now && run.columns.find((c) => c.id === now.column);
  const question = now && run.questions.find((q) => q.id === now.question);
  const why = {
    person: t("The run is paused. Nothing is spent until you continue."),
    limit: t("A subscription limit ran out. Continue when it resets: the finished answers are kept."),
    errors: t("Several answers in a row failed, so the run paused. Check the agents in the settings, then continue."),
    interrupted: t("The app was closed during the run. The finished answers are kept."),
  }[run.pauseReason ?? "person"];
  const paused = run.status === "paused" || run.status === "done";
  return (
    <section class="card eval-progress" aria-live="polite">
      <div class="eval-progress-text">
        <div class="eval-progress-top">
          <b>{t("{done} of {total} runs done", { done, total: run.cells.length })}</b>
          <span class="muted">{t("about {time} left", { time: longTime(run.remainingMs) })}</span>
        </div>
        <div class="meter" role="progressbar" aria-valuemin={0} aria-valuemax={run.cells.length} aria-valuenow={done}>
          <div style={`width:${(done / run.cells.length) * 100}%;background:var(--green)`} />
        </div>
        <span key={run.status + (now ? now.column + now.question : "")} class="eval-now">
          {paused ? why : run.status === "pausing" ? t("Finishing the current answer, then the run pauses.") : column && question ? t("{who} is answering now: “{question}”", { who: pt(column.name), question: question.question }) : t("Starting…")}
        </span>
        {!paused && <span class="muted">{t("If a limit runs out, the run pauses and waits for you.")}</span>}
      </div>
      {run.status === "running" ? (
        <button type="button" class="btn ghost" disabled={busy} onClick={onPause}>
          {t("Pause")}
        </button>
      ) : (
        <button type="button" class={`btn${run.status === "pausing" ? " ghost" : ""}`} disabled={busy} onClick={onResume}>
          {run.status === "pausing" ? t("Do not pause") : t("Continue")}
        </button>
      )}
    </section>
  );
}

function Details({ run, q, cellOf }: { run: EvalRun; q: EvalQuestion; cellOf: (column: string) => EvalCell }) {
  const how =
    q.check === "number"
      ? q.tolerance
        ? t("Check: a number, give or take {n}.", { n: q.tolerance })
        : t("Check: a number, exactly.")
      : q.check === "exact"
        ? t("Check: the same words as the reference.")
        : t("Check: another agent compares the meaning.");
  return (
    <aside class="card eval-side enter">
      <span class="section-label">{t("Question {n} of {total}", { n: run.questions.indexOf(q) + 1, total: run.questions.length })}</span>
      <h2>{q.question}</h2>
      <div class="eval-answer-ref">
        <span class="section-label">{t("Reference")}</span>
        <p>{q.answer}</p>
      </div>
      <ul>
        {run.columns.map((c) => {
          const x = cellOf(c.id);
          return (
            <li key={c.id}>
              <Mark cell={x} />
              <div>
                <b title={x.model}>{pt(c.name)}</b>
                {x.answer && (
                  <p class="eval-given" title={x.answer}>
                    {x.answer}
                  </p>
                )}
                {x.reason && (
                  <p class="muted">
                    {x.judge ? `${t("Judge {name}", { name: PROVIDER_NAMES[x.judge] ?? x.judge })}: ` : ""}
                    {x.reason}
                  </p>
                )}
                {x.error && <p class="bad">{x.error}</p>}
                {!!x.dropped && <p class="muted">{t("dropped out: {n}", { n: x.dropped })}</p>}
                {x.sessionId && (
                  <a href={x.status === "correct" || x.status === "wrong" ? `/s/${encodeURIComponent(x.sessionId)}/report` : `/s/${encodeURIComponent(x.sessionId)}`}>
                    {t("Open the consilium")}
                  </a>
                )}
                {x.text && (
                  <details>
                    <summary>{t("Whole answer")}</summary>
                    <p class="eval-full">{x.text}</p>
                  </details>
                )}
              </div>
            </li>
          );
        })}
      </ul>
      <p class="muted">{how}</p>
    </aside>
  );
}
