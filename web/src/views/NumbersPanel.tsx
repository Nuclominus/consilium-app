import { useEffect, useRef, useState } from "preact/hooks";
import { byAttention, type CheckedNumber, reportPlaces } from "../../../src/report/numbers";
import { api } from "../api";
import { shortError } from "../errors";
import { t, tn } from "../i18n";
import { seatTitle, type SessionView } from "../model";
import { prettyFormula, stateLabel } from "../numbers";
import type { SessionDetail } from "../types";

/** A number the person came to from the report; `n` tells two visits to the same one apart. */
export interface NumberFocus {
  number: number;
  fix: boolean;
  n: number;
}

export interface Props {
  detail: SessionDetail;
  view: SessionView;
  markdown: string | null | undefined;
  stanceTitles: Record<string, string>;
  focus?: NumberFocus;
  /** The session can be changed and its moderator asked. */
  editable: boolean;
  /** What one turn of the moderator costs. */
  cost: string;
  onChanged: () => void;
  /** Scrolls the report to this number; absent when the report is not on the page. */
  onLocate?: (number: number) => void;
}

const COUNTS = {
  ok: (n: number) => tn(n, "{n} adds up", "{n} add up"),
  mismatch: (n: number) => tn(n, "{n} does not add up", "{n} do not add up"),
  none: (n: number) => t("{n} without a source", { n }),
  named: (n: number) => t("{n} not verified", { n }),
};

export function NumbersPanel({ detail, view, markdown, stanceTitles, focus, editable, cost, onChanged, onLocate }: Props) {
  const list = detail.numbers;
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const run = (action: Promise<unknown>) => {
    setBusy(true);
    setError(null);
    return action.then(onChanged, (e: Error) => setError(e.message)).finally(() => setBusy(false));
  };
  const failure = error ?? detail.numbersError;
  const failed = failure && !detail.listingNumbers && <p class="error num-error" role="alert">{t("Failed: {error}", { error: shortError(failure, t) })}</p>;

  if (!list)
    return (
      <div class="num-empty">
        <p>{t("The moderator did not list the numbers of this report, so there is nothing to check yet.")}</p>
        {editable && (
          <>
            <button type="button" class="btn mint small" disabled={busy || detail.listingNumbers} onClick={() => void run(api.listNumbers(detail.id))}>
              {detail.listingNumbers ? t("The moderator is listing the numbers…") : t("Check the numbers")}
            </button>
            <p class="muted">{t("One turn of the moderator: {cost}. The report does not change.", { cost })}</p>
          </>
        )}
        {failed}
      </div>
    );
  if (!list.length)
    return (
      <div class="num-empty">
        <p>{t("The moderator found no key numbers in this report.")}</p>
      </div>
    );

  const counts = (["ok", "mismatch", "none", "named"] as const).flatMap((s) => {
    const n = list.filter((x) => x.state === s).length;
    return n ? [COUNTS[s](n)] : [];
  });
  return (
    <>
      <div class="num-summary">
        <b>{tn(list.length, "{n} number in the report", "{n} numbers in the report")}</b>
        <span>{counts.join(", ")}</span>
      </div>
      {failed}
      {!!detail.numberFixes?.length && (
        <div class="num-fixes">
          {detail.numberFixes.map((f) => (
            <span key={f.at}>{t("Corrected: {from} → {to}", { from: f.from, to: f.to })}</span>
          ))}
          {editable && (
            <button type="button" class="num-link" disabled={busy} onClick={() => void run(api.restoreNumbers(detail.id))}>
              {t("Put the report back")}
            </button>
          )}
        </div>
      )}
      <ul class="num-list">
        {byAttention(list).map((i) => (
          <NumberCard
            key={`${i}:${list[i]!.text}`}
            n={list[i]!}
            view={view}
            stanceTitles={stanceTitles}
            focus={focus?.number === i ? focus : undefined}
            busy={busy}
            markdown={markdown ?? ""}
            onLocate={onLocate && (() => onLocate(i))}
            onFix={editable && list[i]!.state === "mismatch" ? (places) => run(api.fixNumber(detail.id, { number: i, text: list[i]!.text, to: list[i]!.result!, places })) : undefined}
          />
        ))}
      </ul>
      <p class="num-about">{t("The app checks the arithmetic and whether the number is in the named file. It does not open links or judge the numbers a formula starts from.")}</p>
    </>
  );
}

function reasonOf(n: CheckedNumber): string | null {
  switch (n.reason) {
    case "adds_up":
    case "differs":
      return null;
    case "in_file":
      return t("The number is in this file.");
    case "in_question":
      return t("The number is in your question.");
    case "maybe_question":
      return t("Your question has such a number, but the app cannot tell whether it is the same one.");
    case "not_in_question":
      return t("Your question does not have such a number.");
    case "link_unopened":
      return t("The participants cite this link. The app did not open the page.");
    case "file_unread":
      return t("The file is among the materials, but the app could not confirm the number in it.");
    case "cited":
      return t("The participants name this source, but its text is not at hand.");
    case "not_in_file":
      return t("This file does not have such a number.");
    case "estimate":
      return t("The participant gave this number without a source.");
    case "not_in_answer":
      return t("This participant's answers do not have such a number.");
    case "unknown_source":
      return t("This source is not among the sources of the consilium.");
    case "moderator":
      return t("The moderator did not show a calculation.");
    case "no_source":
      return t("The moderator did not say where the number comes from.");
  }
}

function Origin({ n, view, stanceTitles }: { n: CheckedNumber; view: SessionView; stanceTitles: Record<string, string> }) {
  const o = n.origin;
  if (!o) return n.reason === "adds_up" || n.reason === "differs" ? <span>{t("Calculated by the moderator")}</span> : null;
  if (o.kind === "seat") {
    const seat = view.seats.find((s) => s.id === o.ref);
    const name = seat ? seatTitle(seat, stanceTitles) : o.ref;
    return <span>{n.reason === "estimate" ? t("{name}, own estimate", { name }) : name}</span>;
  }
  if (o.kind === "question") return <span>{t("Your question")}</span>;
  if (o.kind === "link" && /^https?:\/\//i.test(o.ref))
    return (
      <a href={o.ref} target="_blank" rel="noopener noreferrer">
        {o.ref.replace(/^https?:\/\/(www\.)?/i, "").replace(/\/$/, "")}
      </a>
    );
  return <span>{o.ref}</span>;
}

function NumberCard({ n, view, stanceTitles, focus, busy, markdown, onLocate, onFix }: { n: CheckedNumber; view: SessionView; stanceTitles: Record<string, string>; focus?: NumberFocus; busy: boolean; markdown: string; onLocate?: () => void; onFix?: (places: number[]) => Promise<void> }) {
  const card = useRef<HTMLLIElement>(null);
  const [fixing, setFixing] = useState(false);
  useEffect(() => {
    if (!focus) return;
    if (focus.fix && onFix) setFixing(true);
    card.current?.scrollIntoView({ block: "center" });
    card.current?.focus({ preventScroll: true });
  }, [focus]);
  const reason = reasonOf(n);
  return (
    <li class={`num-card ${n.state}${focus ? " current" : ""}`} ref={card} tabIndex={-1} aria-label={`${n.text}: ${stateLabel(n.state)}`}>
      <div class="num-head">
        {onLocate ? (
          <button type="button" class="num-value" title={t("Show in the report")} onClick={onLocate}>
            {n.text}
          </button>
        ) : (
          <b class="num-value">{n.text}</b>
        )}
        <span class={`num-pill ${n.state}`}>{stateLabel(n.state)}</span>
      </div>
      {n.meaning && <p>{n.meaning}</p>}
      {n.result && n.formula && (
        <p class="num-formula">
          {prettyFormula(n.formula)} = {n.result.replace(/ /g, "\u00a0")}
        </p>
      )}
      <div class="num-origin">
        <Origin n={n} view={view} stanceTitles={stanceTitles} />
      </div>
      {reason && <p class="num-reason">{reason}</p>}
      {onFix && !fixing && (
        <button type="button" class="btn ghost small" onClick={() => setFixing(true)}>
          {t("Correct in the report")}
        </button>
      )}
      {onFix && fixing && <FixForm n={n} markdown={markdown} busy={busy} onCancel={() => setFixing(false)} onFix={onFix} />}
    </li>
  );
}

function FixForm({ n, markdown, busy, onCancel, onFix }: { n: CheckedNumber; markdown: string; busy: boolean; onCancel: () => void; onFix: (places: number[]) => Promise<void> }) {
  const places = reportPlaces(markdown, n.text);
  const [chosen, setChosen] = useState<number[]>([0]);
  if (!places.length)
    return (
      <div class="num-fix">
        <p class="num-reason">{t("The report writes this number differently, so the app cannot replace it.")}</p>
        <button type="button" class="btn ghost small" onClick={onCancel}>
          {t("Close")}
        </button>
      </div>
    );
  return (
    <div class="num-fix" role="group" aria-label={t("Correct in the report")}>
      <p>
        <del>{n.text}</del> → <ins>{n.result}</ins>
      </p>
      <p class="num-reason">{t("Make sure that the mistake is in the number, not in the calculation.")}</p>
      {places.length > 1 && (
        <fieldset>
          <legend>{tn(places.length, "The report has this number in {n} place. Where to replace it?", "The report has this number in {n} places. Where to replace it?")}</legend>
          {places.map((p, i) => (
            <label key={p.from}>
              <input type="checkbox" checked={chosen.includes(i)} onChange={() => setChosen(chosen.includes(i) ? chosen.filter((x) => x !== i) : [...chosen, i])} />
              <span>
                <b>{p.section}</b> …{p.before.replace(/^\S*\s/, "")}
                <mark>{n.text}</mark>
                {/[.!?]\s*$/.test(p.after) ? p.after : `${p.after.replace(/\s\S*$/, "")}…`}
              </span>
            </label>
          ))}
        </fieldset>
      )}
      <div class="num-actions">
        <button type="button" class="btn mint small" disabled={busy || !chosen.length} onClick={() => void onFix(chosen)}>
          {t("Replace")}
        </button>
        <button type="button" class="btn ghost small" disabled={busy} onClick={onCancel}>
          {t("Cancel")}
        </button>
      </div>
    </div>
  );
}
