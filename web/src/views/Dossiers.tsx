import { host } from "../host";
import { t, tn } from "../i18n";
import { formatDuration, providerLine, seatColor, seatTitle, type SessionView } from "../model";
import { href } from "../router";
import type { ResearchEntry } from "../types";

/** Opens a dossier in its own window: an app window on the desktop, a new tab in a browser. */
export function openDossier(id: string, name: string): void {
  if (host.openDossier) void host.openDossier(id, name);
  else window.open(href({ page: "dossier", id, name }), "_blank", "noopener");
}

/** Minutes for anything over a minute: a research turn takes many, and seconds add nothing. */
export function shortDuration(ms: number): string {
  return ms < 60_000 ? formatDuration(ms) : t("{m} min", { m: Math.round(ms / 60_000) });
}

interface Row {
  entry: ResearchEntry;
  title: string;
  color: string;
  meta: string;
}

/** The dossiers in seat order, with the colour, title and model of their participant. */
export function dossierRows(research: ResearchEntry[] | undefined, view: SessionView, stanceTitles: Record<string, string>): Row[] {
  const rows: (Row & { order: number })[] = [];
  for (const entry of research ?? []) {
    const i = view.seats.findIndex((s) => s.id === entry.seat);
    const seat = view.seats[i];
    const model = seat ? providerLine(seat.provider, seat.usedModel ?? seat.model) : "";
    rows.push({
      entry,
      order: i < 0 ? Number.MAX_SAFE_INTEGER : i,
      title: seat ? seatTitle(seat, stanceTitles) : entry.seat,
      color: i < 0 ? "var(--line-2)" : seatColor(view.seats[i]!.color),
      meta: [model, shortDuration(entry.durationMs), tn(entry.sources, "{n} source", "{n} sources")].filter(Boolean).join(" · "),
    });
  }
  return rows.sort((a, b) => a.order - b.order);
}

const OpenIcon = () => (
  <svg class="dr-open" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path d="M14 4h6v6" />
    <path d="M20 4l-9 9" />
    <path d="M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" />
  </svg>
);

/** Variant A: the card in the overview rail beside a wide report. */
export function DossierRailCard({ id, rows }: { id: string; rows: Row[] }) {
  if (!rows.length) return null;
  return (
    <section class="rail-card" aria-label={t("Deep Research")}>
      <div class="dr-head">
        <div class="rail-label">{t("Deep Research")}</div>
        <span>{tn(rows.length, "{n} dossier", "{n} dossiers")}</span>
      </div>
      <div class="dr-list">
        {rows.map((r) => (
          <button type="button" class="dr-row" key={r.entry.name} onClick={() => openDossier(id, r.entry.name)} title={t("Open in a separate window")}>
            <i class="seat-dot" style={`background:${r.color}`} />
            <span class="dr-name">{r.title}</span>
            <OpenIcon />
            <span class="dr-meta">{r.meta}</span>
          </button>
        ))}
      </div>
      <div class="dr-note">{t("Opens in a separate window")}</div>
    </section>
  );
}

/** Variant B: the same dossiers as a fact card under the report, when the pane is too narrow for the rail. */
export function DossierFactCard({ id, rows }: { id: string; rows: Row[] }) {
  if (!rows.length) return null;
  return (
    <section class="fact dossier-fact" id="report-fact-research">
      <div class="fact-head">
        <h2>{t("Deep Research")}</h2>
        <span class="fact-meta">
          {tn(rows.length, "{n} dossier", "{n} dossiers")} · {t("open in a separate window")}
        </span>
      </div>
      <div class="dr-tiles">
        {rows.map((r) => (
          <button type="button" class="dr-tile" key={r.entry.name} onClick={() => openDossier(id, r.entry.name)}>
            <span class="dr-tile-head">
              <i class="seat-dot" style={`background:${r.color}`} />
              <span class="dr-name">{r.title}</span>
              <OpenIcon />
            </span>
            <span class="dr-meta">{r.meta}</span>
            {r.entry.summary && <span class="dr-summary">{r.entry.summary}</span>}
          </button>
        ))}
      </div>
    </section>
  );
}
