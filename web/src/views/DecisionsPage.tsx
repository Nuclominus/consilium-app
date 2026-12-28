import { useState } from "preact/hooks";
import { useKept } from "../kept";
import { api } from "../api";
import { dayText, objectorName, VERDICTS } from "../decisionLabels";
import { countDecisions, dueFirst, listOrder, type DecisionFilter } from "../decisions";
import { t } from "../i18n";
import { chatTitle } from "../model";
import { withTransition } from "../motion";
import { href } from "../router";
import type { Decision, Meta, SessionSummary, Verdict } from "../types";
import { Avatar, DecisionForm } from "./DecisionForm";
import { Fold } from "./Fold";
import { Icon } from "./icons";
import { Skel } from "./Skeleton";
import { VoiceField } from "./Dictation";

interface Props {
  /** null until they load. */
  decisions: Decision[] | null;
  error: string | null;
  sessions: SessionSummary[];
  meta: Meta | null;
  onChanged: () => Promise<void>;
}

/** The decision journal: what to check today, then every decision with how it turned out. */
export function DecisionsPage({ decisions, error, sessions, meta, onChanged }: Props) {
  const [form, setForm] = useState<Decision | "new" | null>(null);
  const [filter, setFilter] = useKept<DecisionFilter>("filter", "all");
  const all = decisions ?? [];
  const n = countDecisions(all);
  const shown = listOrder(all, filter);
  const filters: { id: DecisionFilter; label: string }[] = [
    { id: "all", label: t("All {n}", { n: n.all }) },
    { id: "waiting", label: t("Waiting {n}", { n: n.waiting }) },
    { id: "checked", label: t("Checked {n}", { n: n.checked }) },
  ];
  return (
    <div class="series">
      <div class="series-in">
        <header class="series-head">
          <div class="series-title">
            <h1>{t("Decisions")}</h1>
            <p>{t("What you decided after the reports, and whether it came true.")}</p>
          </div>
          <button type="button" class="btn ghost" onClick={() => setForm("new")}>
            <Icon name="plus" stroke={2} />
            {t("Write down a decision")}
          </button>
        </header>
        {error && (
          <div class="error enter" role="alert">
            {t("Could not load the decisions: {error}", { error })}
          </div>
        )}
        {!decisions && !error && (
          <div class="decision-skel" aria-busy="true" aria-label={t("Loading the decisions")}>
            <Skel w="100%" h={180} r={16} />
            <Skel w="100%" h={120} r={16} />
          </div>
        )}
        {dueFirst(all).map((d) => (
          <DueCard key={d.id} d={d} onChanged={onChanged} />
        ))}
        {decisions && all.length === 0 && (
          <div class="card decision-empty enter">
            <Icon name="decision" size={28} />
            <h2>{t("No decisions yet")}</h2>
            <p>{t("After a report, write down what you decided and what you expect. On the day you choose, Consilium asks whether it came true.")}</p>
          </div>
        )}
        {all.length > 0 && (
          <section class="card decision-list" aria-label={t("All decisions")}>
            <div class="change-filters" role="group" aria-label={t("Which decisions to show")}>
              {filters.map((f) => (
                <button key={f.id} type="button" class="pill" aria-pressed={f.id === filter} disabled={!n[f.id]} onClick={() => withTransition(() => setFilter(f.id))}>
                  {f.label}
                </button>
              ))}
            </div>
            {shown.length > 0 ? (
              <ul>
                {shown.map((d) => (
                  <Row key={d.id} d={d} onEdit={() => setForm(d)} onChanged={onChanged} />
                ))}
              </ul>
            ) : (
              <p class="muted">{t("Nothing here now.")}</p>
            )}
          </section>
        )}
      </div>
      {form && <DecisionForm {...(form === "new" ? {} : { decision: form })} sessions={sessions} meta={meta} onClose={() => setForm(null)} onSaved={() => void onChanged()} />}
    </div>
  );
}

export function VerdictChip({ d }: { d: Decision }) {
  if (!d.verdict) return <span class="chip neutral">{t("Waiting")}</span>;
  const v = VERDICTS[d.verdict];
  return (
    <span class={`chip${v.chip}`}>
      <Icon name={v.icon} size={14} stroke={2.4} />
      {v.label()}
    </span>
  );
}

/** "Decided September 23 after the report “…”"; the name opens the report while it exists. */
function Source({ d }: { d: Decision }) {
  const date = dayText(d.decidedOn);
  if (!d.report) return <span>{t("Decided {date}", { date })}</span>;
  const name = t("“{title}”", { title: chatTitle(d.report) });
  return (
    <span>
      {t("Decided {date} after the report", { date })} {d.report.gone ? `${name} ${t("(deleted)")}` : <a href={href({ page: "session", id: d.report.id, tab: "report" })}>{name}</a>}
    </span>
  );
}

function Notes({ d, outcome }: { d: Decision; outcome?: boolean }) {
  return (
    <div class="decision-notes">
      <div class="decision-note">
        <span class="section-label">{t("What was expected")}</span>
        <p>{d.expectation}</p>
      </div>
      {d.objection && (
        <div class="decision-note">
          <span class="section-label">{t("Who objected")}</span>
          <div class="decision-objection">
            <Avatar o={d.objection} />
            <p>
              <b>{objectorName(d.objection)}</b>
              {d.objection.text && <span>{d.objection.text}</span>}
            </p>
          </div>
        </div>
      )}
      {outcome && d.outcome && (
        <div class="decision-note wide">
          <span class="section-label">{t("What actually happened")}</span>
          <p>{d.outcome}</p>
        </div>
      )}
    </div>
  );
}

function DueCard({ d, onChanged }: { d: Decision; onChanged: () => Promise<void> }) {
  const [outcome, setOutcome] = useState(d.outcome ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const act = async (work: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await work();
      await onChanged();
    } catch (e) {
      setError((e as Error).message);
    }
    setBusy(false);
  };
  const check = (verdict: Verdict) => void act(() => api.updateDecision(d.id, { verdict, outcome: outcome.trim() }));
  return (
    <article class="card decision-due enter" aria-label={d.title}>
      <div class="decision-top">
        <Source d={d} />
        <span class="chip">
          <Icon name="clock" size={15} stroke={2} />
          {t("Time to check")}
        </span>
      </div>
      <h2>{d.title}</h2>
      <Notes d={d} />
      <label class="decision-outcome">
        <span>{t("What actually happened?")}</span>
        <VoiceField above>
          <textarea data-voice="text" aria-label={t("What actually happened?")} rows={2} value={outcome} maxLength={4000} onInput={(e) => setOutcome((e.target as HTMLTextAreaElement).value)} />
        </VoiceField>
      </label>
      <div class="decision-actions">
        <button type="button" class="btn small" disabled={busy} onClick={() => check("true")}>
          {VERDICTS.true.label()}
        </button>
        <button type="button" class="btn ghost small" disabled={busy} onClick={() => check("partly")}>
          {VERDICTS.partly.label()}
        </button>
        <button type="button" class="btn ghost small" disabled={busy} onClick={() => check("false")}>
          {VERDICTS.false.label()}
        </button>
        <span class="grow" />
        <button type="button" class="btn ghost small" disabled={busy} onClick={() => void act(() => api.postponeDecision(d.id, outcome.trim()))}>
          {t("Remind me in a month")}
        </button>
      </div>
      {error && (
        <div class="error" role="alert">
          {t("Failed: {error}", { error })}
        </div>
      )}
    </article>
  );
}

function Row({ d, onEdit, onChanged }: { d: Decision; onEdit: () => void; onChanged: () => Promise<void> }) {
  const [open, setOpen] = useKept(`open:${d.id}`, false);
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const remove = () => api.deleteDecision(d.id).then(onChanged, (e: Error) => setError(e.message));
  return (
    <li>
      <button type="button" class="decision-row" aria-expanded={open} onClick={() => (setOpen(!open), setConfirm(false))}>
        <span class="decision-name">
          <b>{d.title}</b>
          {d.report && <span class="muted">{d.report.question}</span>}
        </span>
        <span class="muted decision-when">{d.verdict ? t("checked {date}", { date: dayText(d.reviewedOn ?? d.reviewOn) }) : t("check {date}", { date: dayText(d.reviewOn) })}</span>
        <VerdictChip d={d} />
        <Icon name="chevronDown" size={16} />
      </button>
      <Fold open={open}>
        <div class="decision-detail">
          <span class="muted">
            <Source d={d} />
          </span>
          <Notes d={d} outcome />
          <div class="decision-actions">
            {confirm ? (
              <>
                <span class="muted grow">{t("Delete the decision? It cannot be brought back.")}</span>
                <button type="button" class="btn ghost small" onClick={() => setConfirm(false)}>
                  {t("Cancel")}
                </button>
                <button type="button" class="btn small danger" onClick={() => void remove()}>
                  {t("Delete")}
                </button>
              </>
            ) : (
              <>
                <button type="button" class="btn ghost small" onClick={onEdit}>
                  <Icon name="edit" size={15} />
                  {t("Change")}
                </button>
                <button type="button" class="btn ghost small" onClick={() => setConfirm(true)}>
                  <Icon name="trash" size={15} />
                  {t("Delete")}
                </button>
              </>
            )}
          </div>
          {error && (
            <div class="error" role="alert">
              {t("Failed: {error}", { error })}
            </div>
          )}
        </div>
      </Fold>
    </li>
  );
}
