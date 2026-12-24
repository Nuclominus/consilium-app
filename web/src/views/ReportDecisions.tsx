import { useState } from "preact/hooks";
import { t } from "../i18n";
import type { Decision, Meta, SessionSummary } from "../types";
import { DecisionForm } from "./DecisionForm";
import { VerdictChip } from "./DecisionsPage";
import { Icon } from "./icons";

/** Under a finished report: the decisions made after it, and the way to write one down. */
export function ReportDecisions({ id, decisions, sessions, meta, onChanged }: { id: string; decisions: Decision[]; sessions: SessionSummary[]; meta: Meta | null; onChanged: () => void }) {
  const [adding, setAdding] = useState(false);
  const mine = decisions.filter((d) => d.report?.id === id);
  return (
    <section class="report-decisions" aria-label={t("Decisions")}>
      <div class="report-decisions-head">
        <Icon name="decision" />
        <span class="grow">{mine.length ? t("Decided after this report") : t("What did you decide after this report?")}</span>
        <button type="button" class="btn ghost small" onClick={() => setAdding(true)}>
          {t("Write down a decision")}
        </button>
      </div>
      {mine.map((d) => (
        <a key={d.id} class="branch-item enter" href="/decisions">
          <span class="grow">{d.title}</span>
          <VerdictChip d={d} />
        </a>
      ))}
      {adding && <DecisionForm session={id} sessions={sessions} meta={meta} onClose={() => setAdding(false)} onSaved={onChanged} />}
    </section>
  );
}
