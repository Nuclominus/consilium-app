import { t } from "../i18n";
import { currentEntry } from "../kept";
import { chatTitle } from "../model";
import { canGoBack, goBack, parse } from "../router";
import type { SessionSummary } from "../types";
import { Icon } from "./icons";

/** What the page behind this one is called. */
function placeName(address: string | undefined, sessions: SessionSummary[]): string {
  const [path = "/", search = ""] = (address ?? "/").split("?");
  const route = parse(path, search);
  if (route.page === "session" || route.page === "dossier") {
    const s = sessions.find((x) => x.id === route.id);
    return s ? chatTitle(s, 40) : t("Session");
  }
  if (route.page === "new") return t("New question");
  if (route.page === "panels") return t("Participant panels");
  if (route.page === "eval") return t("Evaluation");
  if (route.page === "series") return t("Series");
  if (route.page === "decisions") return t("Decisions");
  if (route.page === "search") return t("Search reports");
  return route.page === "welcome" ? t("Agent settings") : t("Settings");
}

/** One step back to the page this one was opened from; nothing where the app started. */
export function Back({ sessions, named }: { sessions: SessionSummary[]; named?: boolean }) {
  if (!canGoBack()) return null;
  const name = placeName(currentEntry().from, sessions);
  const label = t("Back: {name}", { name });
  return (
    <button type="button" class={`back-btn${named ? " named" : ""}`} aria-label={label} title={label} onClick={() => goBack()}>
      <Icon name="chevronLeft" size={16} stroke={2.2} />
      {named && <span class="one-line">{name}</span>}
    </button>
  );
}
