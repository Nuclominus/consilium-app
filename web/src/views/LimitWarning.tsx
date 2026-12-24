import { locale, t } from "../i18n";
import type { HotLimit } from "../limits";
import { PROVIDER_NAMES } from "../model";

/** Asks before Deep Research when a 5-hour subscription limit is already more than half spent. */
export function LimitWarning({ hot, onStart, onWithout, onCancel }: { hot: HotLimit[]; onStart: () => void; onWithout: () => void; onCancel: () => void }) {
  const when = (iso?: string) => (iso ? new Date(iso).toLocaleTimeString(locale(), { hour: "2-digit", minute: "2-digit" }) : null);
  return (
    <div class="limit-warn" role="alertdialog" aria-label={t("Deep Research and limits")}>
      <div class="limit-warn-text">
        <strong>{t("Deep Research will use the limits fast")}</strong>
        <span>{t("More than half of the 5-hour limit is already spent:")}</span>
        <ul>
          {hot.map((h) => (
            <li key={h.provider}>
              {PROVIDER_NAMES[h.provider] ?? h.provider}: {h.percent}%{when(h.resetsAt) ? ` · ${t("resets at {time}", { time: when(h.resetsAt)! })}` : ""}
            </li>
          ))}
        </ul>
        <span class="hint">{t("A long research can run out of the limit, and the participant will drop out of the consilium.")}</span>
      </div>
      <div class="limit-warn-actions">
        <button type="button" class="btn ghost small" onClick={onCancel}>
          {t("Cancel")}
        </button>
        <button type="button" class="btn ghost small" onClick={onWithout}>
          {t("Start without research")}
        </button>
        <button type="button" class="btn small" onClick={onStart}>
          {t("Start the research")}
        </button>
      </div>
    </div>
  );
}
