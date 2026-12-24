import { dayStart, needsYear, type Day } from "./decisions";
import { locale, t } from "./i18n";
import { pt } from "./i18n/presets";
import type { Objection, Verdict } from "./types";
import type { IconName } from "./views/icons";

export const VERDICTS: Record<Verdict, { label: () => string; icon: IconName; chip: string }> = {
  true: { label: () => t("Came true"), icon: "check", chip: "" },
  partly: { label: () => t("Partly"), icon: "minus", chip: " warn" },
  false: { label: () => t("Did not come true"), icon: "close", chip: " bad" },
};

/** "September 23", with the year when the day alone would leave a doubt. */
export const dayText = (day: Day): string => dayStart(day).toLocaleDateString(locale(), { day: "numeric", month: "long", ...(needsYear(day) ? { year: "numeric" } : {}) });

export const objectorName = (o: Objection): string => (o.stance ? `${pt(o.role)} (${pt(o.stance)})` : pt(o.role));
