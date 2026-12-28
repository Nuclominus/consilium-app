import { createPortal } from "preact/compat";
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { SEAT_COLOR_COUNT } from "../../../src/session/seat-colors";
import { api } from "../api";
import { objectorName, VERDICTS } from "../decisionLabels";
import { addMonths, dayOf, isDay } from "../decisions";
import { t } from "../i18n";
import { buildView, chatTitle } from "../model";
import type { Decision, Meta, Objection, SessionSummary, Verdict } from "../types";
import { DateField } from "./DateField";
import { Dropdown } from "./Dropdown";
import { Icon } from "./icons";
import { SeatAvatar } from "./SeatAvatar";
import { Seg } from "./Seg";
import { VoiceField } from "./Dictation";

interface Props {
  /** The decision to change; absent for a new one. */
  decision?: Decision;
  /** The report a new decision follows. */
  session?: string;
  sessions: SessionSummary[];
  meta: Meta | null;
  onClose: () => void;
  onSaved: () => void;
}

/** A participant with the thesis it ended the discussion with. */
type Person = Objection & { seat: string };

const NO_REPORT = "";

export function DecisionForm({ decision: d, session, sessions, meta, onClose, onSaved }: Props) {
  const today = dayOf(new Date());
  const [title, setTitle] = useState(d?.title ?? "");
  const [report, setReport] = useState(d?.report?.id ?? session ?? NO_REPORT);
  const [decidedOn, setDecidedOn] = useState(d?.decidedOn ?? today);
  const [reviewOn, setReviewOn] = useState(d?.reviewOn ?? addMonths(today, 1));
  const [expectation, setExpectation] = useState(d?.expectation ?? "");
  const [who, setWho] = useState<Objection | null>(d?.objection ?? null);
  const [text, setText] = useState(d?.objection?.text ?? "");
  const [verdict, setVerdict] = useState<Verdict | null>(d?.verdict ?? null);
  const [outcome, setOutcome] = useState(d?.outcome ?? "");
  const [people, setPeople] = useState<Person[]>([]);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const first = useRef<HTMLInputElement>(null);
  /** The thesis put into the objection field, so that only the person's own words are kept when another participant is picked. */
  const filled = useRef<string | null>(null);

  useEffect(() => first.current?.focus(), []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !dirty) onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [dirty, onClose]);

  const gone = !!d?.report?.gone && report === d.report.id;
  useEffect(() => {
    setPeople([]);
    if (!report || gone) return;
    let current = true;
    api.session(report).then(
      (s) => {
        if (!current) return;
        const stances = meta?.scenarios.find((x) => x.id === (s.scenario ?? s.panel.scenario))?.stances ?? {};
        const view = buildView(s.events);
        setPeople(
          view.seats.map((seat) => {
            const last = [...(view.positions.get(seat.id) ?? [])].sort(([a], [b]) => b - a)[0]?.[1];
            return { seat: seat.id, role: seat.role.title, ...(seat.stance ? { stance: stances[seat.stance] ?? seat.stance } : {}), index: seat.color, text: last?.thesis ?? "" };
          }),
        );
      },
      // Without the participants the name can still be typed.
      () => {},
    );
    return () => {
      current = false;
    };
  }, [report, gone, meta]);

  const reports = useMemo(() => {
    const list = sessions.filter((s) => s.hasReport || s.id === report).map((s) => ({ value: s.id, label: chatTitle(s), title: s.question }));
    if (d?.report && !list.some((o) => o.value === d.report!.id)) list.unshift({ value: d.report.id, label: chatTitle(d.report), title: d.report.question });
    return [{ options: [{ value: NO_REPORT, label: t("No report") }] }, { options: list }];
  }, [sessions, d, report]);

  const edit = <T,>(set: (v: T) => void) => (v: T) => {
    set(v);
    setDirty(true);
    setError(null);
  };
  const field = (set: (v: string) => void) => (e: Event) => edit(set)((e.target as HTMLInputElement | HTMLTextAreaElement).value);

  const pickReport = (id: string) => {
    edit(setReport)(id);
    if (who?.seat) {
      setWho(null);
      if (text === filled.current) setText("");
    }
  };
  const pickPerson = (p: Person | null) => {
    edit(setWho)(p);
    if (text.trim() && text !== filled.current) return;
    filled.current = p?.text ?? null;
    setText(p?.text ?? "");
  };

  const latest = d && d.decidedOn > today ? d.decidedOn : today;
  const early = isDay(decidedOn) && decidedOn > latest;
  const late = isDay(decidedOn) && isDay(reviewOn) && reviewOn < decidedOn;
  const ready = !!title.trim() && !!expectation.trim() && isDay(decidedOn) && isDay(reviewOn) && !early && !late;
  const save = async (e: Event) => {
    e.preventDefault();
    if (!ready || busy) return;
    setBusy(true);
    setError(null);
    const objection: Objection | null = who?.role.trim()
      ? { ...(who.seat ? { seat: who.seat } : {}), role: who.role.trim(), ...(who.stance ? { stance: who.stance } : {}), ...(who.index !== undefined ? { index: who.index } : {}), text: text.trim() }
      : null;
    const body = { title: title.trim(), session: report || null, decidedOn, expectation: expectation.trim(), objection, reviewOn };
    try {
      if (d) await api.updateDecision(d.id, { ...body, outcome: outcome.trim(), ...(verdict !== (d.verdict ?? null) ? { verdict } : {}) });
      else await api.addDecision(body);
      onSaved();
      onClose();
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };

  const verdicts: { id: Verdict | null; label: string }[] = [{ id: null, label: t("Waiting") }, ...(["true", "partly", "false"] as const).map((id) => ({ id, label: VERDICTS[id].label() }))];

  // In the body: the report pane is a size container, which would hold a fixed layer inside it.
  return createPortal(
    <div class="modal-back enter" onPointerDown={(e) => e.target === e.currentTarget && !dirty && onClose()}>
      <div class="modal space-modal decision-form" role="dialog" aria-modal="true" aria-label={d ? t("Change the decision") : t("New decision")}>
      <form onSubmit={(e) => void save(e)}>
        <header class="modal-head">
          <h2>{d ? t("Change the decision") : t("New decision")}</h2>
          <button type="button" class="side-icon" aria-label={t("Close")} onClick={onClose}>
            <Icon name="close" />
          </button>
        </header>
        <div class="space-body">
          <label class="field">
            <span class="field-label">{t("What you decided")}</span>
            <VoiceField>
              <input data-voice="text" aria-label={t("What you decided")} ref={first} value={title} maxLength={300} onInput={field(setTitle)} />
            </VoiceField>
          </label>
          <div class="field">
            <span class="field-label">{t("After which report")}</span>
            <Dropdown value={report} groups={reports} onChange={pickReport} label={t("After which report")} />
            {gone && <span class="hint muted">{t("The report was deleted. The decision keeps its question.")}</span>}
          </div>
          <div class="decision-days">
            <div class="field">
              <span class="field-label">{t("Decided")}</span>
              <DateField label={t("Decided")} value={decidedOn} max={latest} invalid={early} onChange={edit(setDecidedOn)} />
            </div>
            <div class="field">
              <span class="field-label">{t("Check")}</span>
              <DateField label={t("Check")} value={reviewOn} {...(isDay(decidedOn) ? { min: decidedOn } : {})} invalid={late} onChange={edit(setReviewOn)} />
            </div>
          </div>
          {early && <span class="hint warn">{t("The decision cannot be in the future.")}</span>}
          {late && <span class="hint warn">{t("The check cannot be before the decision.")}</span>}
          <label class="field">
            <span class="field-label">{t("What you expect")}</span>
            <VoiceField>
              <textarea data-voice="text" aria-label={t("What you expect")} rows={3} value={expectation} maxLength={4000} placeholder={t("What should happen by the check, so that you can tell")} onInput={field(setExpectation)} />
            </VoiceField>
          </label>
          <div class="field">
            <span class="field-label">{t("Who objected")}</span>
            {people.length > 0 ? (
              <div class="ask-who" role="group" aria-label={t("Who objected")}>
                <button type="button" class="ask-pill plain" aria-pressed={!who} onClick={() => pickPerson(null)}>
                  {t("Nobody")}
                </button>
                {people.map((p) => (
                  <button key={p.seat} type="button" class="ask-pill" aria-pressed={who?.seat === p.seat} onClick={() => pickPerson(p)}>
                    <Avatar o={p} size="xs" />
                    {objectorName(p)}
                  </button>
                ))}
              </div>
            ) : (
              <VoiceField>
                <input
                  data-voice="text"
                  value={who ? objectorName(who) : ""}
                  maxLength={200}
                  aria-label={t("Who objected")}
                  placeholder={t("Name or role; leave empty if nobody did")}
                  onInput={(e) => {
                    const role = (e.target as HTMLInputElement).value;
                    edit(setWho)(role ? { role, text: "" } : null);
                  }}
                />
              </VoiceField>
            )}
            {who && (
              <VoiceField>
                <textarea data-voice="text" rows={3} value={text} maxLength={4000} aria-label={t("The objection")} placeholder={t("What the objection was")} onInput={field(setText)} />
              </VoiceField>
            )}
            {who && !!text && text === filled.current && <span class="hint muted">{t("This is the participant's final position. Change it if the objection was different.")}</span>}
          </div>
          {d && (
            <div class="field">
              <span class="field-label">{t("How it turned out")}</span>
              <Seg class="wide" role="radiogroup" aria-label={t("How it turned out")}>
                {verdicts.map((v) => (
                  <button key={v.id} type="button" role="radio" aria-checked={verdict === v.id} onClick={() => edit(setVerdict)(v.id)}>
                    {v.label}
                  </button>
                ))}
              </Seg>
              <VoiceField>
                <textarea data-voice="text" rows={2} value={outcome} maxLength={4000} aria-label={t("What actually happened?")} placeholder={t("What actually happened?")} onInput={field(setOutcome)} />
              </VoiceField>
            </div>
          )}
          {error && (
            <div class="error" role="alert">
              {t("Failed: {error}", { error })}
            </div>
          )}
        </div>
        <footer class="decision-foot">
          <button type="button" class="btn ghost small" onClick={onClose}>
            {t("Cancel")}
          </button>
          <button type="submit" class="btn small" disabled={!ready || busy}>
            {t("Save")}
          </button>
        </footer>
      </form>
      </div>
    </div>,
    document.body,
  );
}

export function Avatar({ o, size = "sm" }: { o: Objection; size?: "sm" | "xs" }) {
  return <SeatAvatar role={o.index === undefined ? "moderator" : { title: o.role }} color={(o.index ?? 0) % SEAT_COLOR_COUNT} size={size === "xs" ? 22 : 28} />;
}
