import { useState } from "preact/hooks";
import { t } from "../i18n";
import { chatTitle } from "../model";
import type { SessionSummary } from "../types";
import { Fold } from "./Fold";
import { sessionHref, statusLabel } from "./Sidebar";
import { Icon } from "./icons";

const BRANCHES_SHOWN = 3;

/** The way from a report to the reports of its branches. */
export function BranchList({ branches }: { branches: SessionSummary[] }) {
  const [all, setAll] = useState(false);
  const item = (s: SessionSummary) => (
    <a key={s.id} class="branch-item" href={sessionHref(s)} title={s.parent!.note}>
      <span class="grow one-line">{chatTitle(s)}</span>
      <span class="branch-meta">{[t("after round {n}", { n: s.parent!.afterRound + 1 }), statusLabel(s.status)].filter(Boolean).join(" · ")}</span>
      <Icon name="chevronRight" size={16} />
    </a>
  );
  return (
    <nav class="branch-list enter" aria-label={t("Branches of this chat")}>
      <div class="branch-list-head">
        <Icon name="branch" size={16} stroke={2} />
        <span class="grow">{t("Branches of this chat")}</span>
        <span class="branch-meta">{branches.length}</span>
      </div>
      {branches.slice(0, BRANCHES_SHOWN).map(item)}
      {branches.length > BRANCHES_SHOWN && (
        <>
          <Fold open={all}>{branches.slice(BRANCHES_SHOWN).map(item)}</Fold>
          <button type="button" class="show-all" aria-expanded={all} onClick={() => setAll(!all)}>
            {all ? t("Collapse") : t("Show all · {n}", { n: branches.length })}
          </button>
        </>
      )}
    </nav>
  );
}
