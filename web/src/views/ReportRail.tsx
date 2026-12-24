import type { ComponentChildren } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { t, tn } from "../i18n";
import { formatDuration, seatColor, seatTitle, type SessionView } from "../model";
import type { TocItem } from "../reportHtml";
import type { SessionDetail } from "../types";
import { Dot } from "./ReportFacts";
import { UsageCard, usageRows } from "./TokenUsage";

const pct = (c: number) => `${Math.round(c * 100)}%`;

/** Keeps the dots inside the rounded track, as on the map. */
const at = (c: number) => `${4 + c * 92}%`;

interface RailProps {
  detail: SessionDetail;
  view: SessionView;
  stanceTitles: Record<string, string>;
  toc: TocItem[];
  avg: number | null;
  totalMs: number | null;
  questions: number;
  files: number;
  cited: number;
  mapHref?: string;
  /** Deep Research dossiers, under the session facts. */
  dossiers: ComponentChildren;
}

/** The overview beside the report on a wide pane: contents, final confidence, how each participant moved,
 * session facts. Hidden by a container query when the pane is narrow. */
export function ReportRail({ detail, view, stanceTitles, toc, avg, totalMs, questions, files, cited, mapHref, dossiers }: RailProps) {
  const ref = useRef<HTMLElement>(null);
  const [active, setActive] = useState<string | null>(null);
  const tocKey = toc.map((t) => t.id).join(" ");

  useEffect(() => {
    const scroller = ref.current?.closest(".pane-body");
    if (!scroller) return;
    let frame = 0;
    const update = () => {
      frame = 0;
      const top = scroller.getBoundingClientRect().top + 90;
      let current: string | null = toc[0]?.id ?? null;
      for (const t of toc) {
        const el = document.getElementById(t.id);
        if (el && el.getBoundingClientRect().top <= top) current = t.id;
      }
      // At the very bottom the last short sections can never reach the top: mark the last one.
      if (scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 4 && toc.length) current = toc.at(-1)!.id;
      setActive(current);
    };
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    update();
    scroller.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      scroller.removeEventListener("scroll", onScroll);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [tocKey]);

  const go = (id: string) => (e: Event) => {
    e.preventDefault();
    document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  const a = detail.analysis;
  const trails = view.seats
    .map((s, i) => {
      const points = (a.confidence[s.id] ?? []).filter((c): c is number => c !== null && c !== undefined);
      return { seat: s, color: seatColor(i), first: points[0], last: points.at(-1), many: points.length > 1 };
    })
    .filter((t) => t.first !== undefined);
  const critiques = Math.max(0, a.rounds.filter((r) => r > 0).length);

  return (
    <aside class="report-rail" ref={ref} aria-label={t("Report overview")}>
      {toc.length > 1 && (
        <nav class="rail-card" aria-label={t("Report contents")}>
          <div class="rail-label">{t("Contents")}</div>
          <ol class="rail-toc">
            {toc.map((t) => (
              <li key={t.id}>
                <a href={`#${t.id}`} onClick={go(t.id)} aria-current={active === t.id ? "location" : undefined}>
                  {t.title}
                </a>
              </li>
            ))}
          </ol>
        </nav>
      )}
      {avg !== null && (
        <section class="rail-card">
          <div class="rail-label">{t("Final confidence")}</div>
          <div class="rail-big">
            <b>{avg}%</b>
            <span>
              {tn(view.seats.length, "average of {n} participant", "average of {n} participants")}
            </span>
          </div>
          <span class="meter" aria-hidden="true">
            <div style={`width:${avg}%;background:var(--green)`} />
          </span>
        </section>
      )}
      {trails.length > 0 && (
        <section class="rail-card">
          <div class="rail-label">{t("How confidence changed")}</div>
          <div class="rail-trails">
            {trails.map((t) => {
              const lo = Math.min(t.first!, t.last!);
              const hi = Math.max(t.first!, t.last!);
              const title = seatTitle(t.seat, stanceTitles);
              return (
                <div class="rail-trail" key={t.seat.id}>
                  <div class="rail-trail-head">
                    <Dot color={t.color} />
                    <span class="name">{title}</span>
                    <span class="val">{t.many ? `${pct(t.first!)} → ${pct(t.last!)}` : pct(t.first!)}</span>
                  </div>
                  <span class="trail" role="img" aria-label={`${title}: ${t.many ? `${pct(t.first!)} → ${pct(t.last!)}` : pct(t.first!)}`}>
                    <span class="line" style={`left:${at(lo)};width:${(hi - lo) * 92}%;background:${t.color}`} />
                    <span class={`pt first`} style={`left:${at(t.first!)};border-color:${t.color}`} />
                    {t.many && <span class="pt last" style={`left:${at(t.last!)};background:${t.color}`} />}
                  </span>
                </div>
              );
            })}
          </div>
          {mapHref && (
            <a class="rail-link" href={mapHref}>
              {t("Open the positions map →")}
            </a>
          )}
        </section>
      )}
      <section class="rail-card">
        <div class="rail-label">{t("Session")}</div>
        {totalMs !== null && (
          <div class="kv">
            <span>{t("Duration")}</span>
            <span>{formatDuration(totalMs)}</span>
          </div>
        )}
        <div class="kv">
          <span>{t("Rounds")}</span>
          <span>{critiques ? `${t("opening")} + ${tn(critiques, "{n} critique", "{n} critiques")}` : t("opening")}</span>
        </div>
        {files > 0 && (
          <div class="kv">
            <span>{t("Context")}</span>
            <span>
              {tn(files, "{n} file", "{n} files")} · {t("{n} cited", { n: cited })}
            </span>
          </div>
        )}
        <div class="kv">
          <span>{t("Open questions")}</span>
          <span>{questions}</span>
        </div>
      </section>
      {usageRows(detail).length > 0 && <UsageCard rows={usageRows(detail)} />}
      {dossiers}
    </aside>
  );
}
