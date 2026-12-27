import type { ComponentChildren } from "preact";
import { t } from "../i18n";
import { nextAfterRun, weekdays, whenLabel, type Schedule } from "../schedule";
import { Seg } from "./Seg";

/** How often, when and what to do when the limit is short. Every change applies at once. */
export function ScheduleForm({ value, onChange, last, note, devTools, children }: { value: Schedule; onChange: (s: Schedule) => void; /** Start of the run before the next one; now when absent. */ last?: Date; note: "send" | "report" | "change"; /** Dev builds also offer a run every 10 minutes. */ devTools?: boolean; children: ComponentChildren }) {
  const set = (patch: Partial<Schedule>) => onChange({ ...value, ...patch });
  const next = whenLabel(nextAfterRun(value, last ?? new Date(), new Date()));
  return (
    <div class="schedule-form">
      <Seg class="wide" role="group" aria-label={t("How often")}>
        {devTools && (
          <button type="button" aria-pressed={value.every === "10min"} onClick={() => set({ every: "10min" })}>
            {t("10 min")}
          </button>
        )}
        <button type="button" aria-pressed={value.every === "day"} onClick={() => set({ every: "day" })}>
          {t("Daily")}
        </button>
        <button type="button" aria-pressed={value.every === "week"} onClick={() => set({ every: "week", weekday: value.weekday ?? 1 })}>
          {t("Weekly")}
        </button>
        <button type="button" aria-pressed={value.every === "month"} onClick={() => set({ every: "month", monthday: value.monthday ?? 1 })}>
          {t("Monthly")}
        </button>
      </Seg>
      <div class="schedule-when">
        {value.every === "week" && (
          <div class="schedule-days enter" role="group" aria-label={t("Day of the week")}>
            {weekdays().map((d, i) => (
              <button key={i} type="button" aria-label={d.full} aria-pressed={value.weekday === i + 1} onClick={() => set({ weekday: i + 1 })}>
                {d.short}
              </button>
            ))}
          </div>
        )}
        {value.every === "month" && (
          <label class="schedule-monthday enter">
            {t("Day of the month")}
            <input
              type="number"
              min={1}
              max={31}
              value={value.monthday ?? 1}
              onChange={(e) => {
                const el = e.target as HTMLInputElement;
                const n = Math.min(31, Math.max(1, Math.round(Number(el.value)) || 1));
                el.value = String(n);
                set({ monthday: n });
              }}
            />
          </label>
        )}
        {value.every === "10min" ? (
          <span class="muted enter">{t("Only in the dev build. Each run uses the limits as usual.")}</span>
        ) : (
          <label class="schedule-time">
            <span>{t("at")}</span>
            <input type="time" required aria-label={t("Start time")} value={value.time} onInput={(e) => (e.target as HTMLInputElement).value && set({ time: (e.target as HTMLInputElement).value.slice(0, 5) })} />
          </label>
        )}
      </div>
      <label class="schedule-defer">
        <input type="checkbox" checked={value.deferOnLimit} onChange={(e) => set({ deferOnLimit: (e.target as HTMLInputElement).checked })} />
        <span class="col-text">
          <span>{t("If the limit is short, put the run off until it resets")}</span>
          <span class="hint">{value.deferOnLimit ? t("the run waits when over 50% of the 5-hour limit is used") : t("otherwise that run is skipped, and the next one comes on schedule")}</span>
        </span>
      </label>
      <p class="schedule-note">
        {note === "send" ? t("The first run starts right after you send the question, the next one {when}.", { when: next }) : note === "report" ? t("This report is the first in the series, the next run is {when}.", { when: next }) : t("The next run is {when}.", { when: next })}{" "}
        {t("If Consilium is closed then, the run starts when you open it.")}
      </p>
      <div class="schedule-actions">{children}</div>
    </div>
  );
}
