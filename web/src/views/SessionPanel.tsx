import type { ComponentChildren } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { bare } from "../find";
import { t, tn } from "../i18n";
import { formatDuration, providerLine, seatColor, seatTitle, type SessionView } from "../model";
import type { TocItem } from "../reportHtml";
import type { Find } from "../router";
import type { SessionSeat } from "../seats";
import type { PanelTab } from "../sessionPanel";
import type { SessionDetail } from "../types";
import type { ReportData } from "../useReport";
import { DossierRailCard, dossierRows } from "./Dossiers";
import { openNumber } from "../numbers";
import { Icon } from "./icons";
import { NumbersPanel, type Props as NumbersProps } from "./NumbersPanel";
import { Dot } from "./ReportFacts";
import { SeatAvatar } from "./SeatAvatar";
import { Trail } from "./Trail";
import { UsageCard, usageRows } from "./TokenUsage";
import { Seg } from "./Seg";

const pct = (c: number) => `${Math.round(c * 100)}%`;

interface Props {
  detail: SessionDetail;
  view: SessionView;
  report: ReportData;
  stanceTitles: Record<string, string>;
  running: boolean;
  tab: PanelTab;
  onTab: (t: PanelTab) => void;
  /** The report is on the page, so its contents lead somewhere. */
  contents: boolean;
  find?: Find;
  mapHref?: string;
  onAsk?: (seat: string) => void;
  /** The "Numbers" tab: absent while there is no report to check. */
  numbers?: Pick<NumbersProps, "focus" | "editable" | "cost" | "onChanged" | "onLocate">;
  onNumber: (number: number, fix: boolean) => void;
}

/** Beside the session: where each participant stands, and facts about the report. */
export function SessionPanel({ detail, view, report, stanceTitles, running, tab: wanted, onTab, contents, find, mapHref, onAsk, numbers, onNumber }: Props) {
  const tabs = useRef<HTMLElement>(null);
  const names: [PanelTab, string][] = [
    ["positions", t("Positions")],
    ...(numbers ? [["numbers", t("Numbers")] as [PanelTab, string]] : []),
    ["about", running || !report.markdown ? t("About the session") : t("About")],
  ];
  const tab = names.some(([id]) => id === wanted) ? wanted : "positions";
  return (
    <>
      <Seg
        capsule
        class="info-tabs"
        role="tablist"
        aria-label={t("Session panel")}
        root={tabs}
        onKeyDown={(e) => {
          if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
          const at = names.findIndex(([id]) => id === tab) + (e.key === "ArrowRight" ? 1 : -1);
          onTab(names[(at + names.length) % names.length]![0]);
          requestAnimationFrame(() => tabs.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.focus());
        }}
      >
        {names.map(([id, label]) => (
          <button key={id} type="button" role="tab" id={`info-tab-${id}`} aria-selected={tab === id} aria-controls="info-body" tabIndex={tab === id ? 0 : -1} onClick={() => onTab(id)}>
            {label}
          </button>
        ))}
      </Seg>
      <div class="info-body" id="info-body" role="tabpanel" aria-labelledby={`info-tab-${tab}`} tabIndex={0} key={tab}>
        {tab === "positions" ? (
          view.seats.length === 0 ? (
            <p class="muted info-empty">{t("The participants appear here when the consilium starts.")}</p>
          ) : (
            <div class="pos-list" onClick={(e) => openNumber(e, onNumber)} onKeyDown={(e) => openNumber(e, onNumber)}>
              {view.seats.map((s, i) => (
                <PositionCard key={s.id} seat={s} title={seatTitle(s, stanceTitles)} view={view} dropped={detail.dropped.some((d) => d.seat === s.id || d.seat === s.label)} thesis={report.finals[i]?.thesis} confidence={report.finals[i]?.confidence} html={report.positions.find((p) => p.seat === s.id)?.html} find={find} onAsk={onAsk && detail.askable?.includes(s.id) ? () => onAsk(s.id) : undefined} />
              ))}
            </div>
          )
        ) : tab === "numbers" ? (
          <NumbersPanel detail={detail} view={view} markdown={report.markdown} stanceTitles={stanceTitles} {...numbers!} />
        ) : (
          <About detail={detail} view={view} report={report} stanceTitles={stanceTitles} toc={contents ? [...report.toc.filter((x) => !x.printOnly), ...report.facts] : []} mapHref={mapHref} />
        )}
      </div>
    </>
  );
}

function PositionCard({ seat: s, title, view, dropped, thesis, confidence, html, find, onAsk }: { seat: SessionSeat; title: string; view: SessionView; dropped: boolean; thesis?: string; confidence?: number; html?: string; find?: Find; onAsk?: () => void }) {
  const thinking = view.thinking.get(s.id);
  const plain = html ? bare(new DOMParser().parseFromString(html, "text/html").body.textContent ?? "") : "";
  const found = !!find?.at && plain.includes(bare(find.at));
  const long = plain.length > 170;
  const [open, setOpen] = useState(found);
  useEffect(() => {
    if (found) setOpen(true);
  }, [found]);
  return (
    <section class={`pos-item${dropped ? " dropped" : ""}`} style={`--seat:${seatColor(s.color)}`} aria-label={title}>
      <div class="pos-item-head">
        <SeatAvatar role={s.role} color={s.color} size={34} ring confidence={confidence ?? 0} busy={!!thinking} />
        <div class="col-text grow">
          <b>{title}</b>
          <span class="one-line">{providerLine(s.provider, s.usedModel ?? s.model)}</span>
        </div>
        {confidence !== undefined && (
          <span class="pos-item-conf" title={t("confidence")}>
            <span class="sr-only">{t("confidence")} </span>
            {pct(confidence)}
          </span>
        )}
      </div>
      {thinking ? (
        <p class="pos-item-now one-line" title={thinking.tool}>
          {thinking.tool ?? (thinking.round < 0 ? t("researching") : t("thinking"))}…
        </p>
      ) : view.modelQuestions.has(s.id) ? (
        <p class="pos-item-now">{t("Choose another model")}</p>
      ) : null}
      {html ? (
        <>
          <div class={`pos-item-text prose${long && !open ? " clamped" : ""}`} dangerouslySetInnerHTML={{ __html: html }} />
          {long && (
            <button type="button" class="msg-more" aria-expanded={open} onClick={() => setOpen(!open)}>
              {open ? t("Collapse") : t("Show in full")}
            </button>
          )}
        </>
      ) : thesis ? (
        <p class="pos-item-text">{thesis}</p>
      ) : (
        !thinking && !dropped && <p class="pos-item-now">{t("No answer yet")}</p>
      )}
      {dropped && <span class="tag-bad">{t("dropped out")}</span>}
      {onAsk && (
        <button type="button" class="ask-btn" aria-label={t("Ask: {name}", { name: title })} onClick={onAsk}>
          <Icon name="followUp" size={15} stroke={2} />
          {t("Ask")}
        </button>
      )}
    </section>
  );
}

function Card({ title, children }: { title: string; children: ComponentChildren }) {
  return (
    <section class="rail-card">
      <h2 class="rail-label">{title}</h2>
      {children}
    </section>
  );
}

function About({ detail, view, report, stanceTitles, toc, mapHref }: { detail: SessionDetail; view: SessionView; report: ReportData; stanceTitles: Record<string, string>; toc: TocItem[]; mapHref?: string }) {
  const { avg, totalMs, questions, asked, ctx } = report;
  const a = detail.analysis;
  const trails = view.seats
    .map((s) => ({ seat: s, points: (a.confidence[s.id] ?? []).filter((c): c is number => c !== null && c !== undefined) }))
    .filter((x) => x.points.length > 0);
  const critiques = a.rounds.filter((r) => r > 0).length;
  const cited = ctx.files.filter((f) => f.count > 0).length;
  const usage = usageRows(detail);
  return (
    <>
      {toc.length > 1 && <Contents toc={toc} />}
      {trails.length > 0 && (
        <Card title={t("How confidence changed")}>
          <div class="rail-trails">
            {trails.map(({ seat, points }) => {
              const title = seatTitle(seat, stanceTitles);
              const first = points[0]!;
              const last = points.at(-1)!;
              const range = points.length > 1 ? `${pct(first)} → ${pct(last)}` : pct(first);
              return (
                <div class="rail-trail" key={seat.id}>
                  <div class="rail-trail-head">
                    <Dot color={seatColor(seat.color)} />
                    <span class="name">{title}</span>
                    <span class="val">{range}</span>
                  </div>
                  <Trail color={seatColor(seat.color)} points={points.length > 1 ? [first, last] : [first]} label={`${title}: ${range}`} />
                </div>
              );
            })}
          </div>
          {mapHref && (
            <a class="rail-link" href={mapHref}>
              {t("Open the positions map →")}
            </a>
          )}
        </Card>
      )}
      <Card title={t("Session")}>
        <dl class="facts-list">
          {totalMs !== null && <Fact name={t("Duration")}>{formatDuration(totalMs)}</Fact>}
          <Fact name={t("Rounds")}>{critiques ? `${t("opening")} + ${tn(critiques, "{n} critique", "{n} critiques")}` : t("opening")}</Fact>
          {avg !== null && <Fact name={t("Final confidence")}>{avg}%</Fact>}
          {ctx.files.length > 0 && (
            <Fact name={t("Context")}>
              {tn(ctx.files.length, "{n} file", "{n} files")} · {t("{n} cited", { n: cited })}
            </Fact>
          )}
          {report.markdown && <Fact name={t("Open questions")}>{asked || questions.length}</Fact>}
        </dl>
      </Card>
      {usage.length > 0 && <UsageCard rows={usage} />}
      <DossierRailCard id={detail.id} rows={dossierRows(detail.research, view, stanceTitles)} />
    </>
  );
}

function Fact({ name, children }: { name: string; children: ComponentChildren }) {
  return (
    <div class="kv">
      <dt>{name}</dt>
      <dd>{children}</dd>
    </div>
  );
}

/** The report's sections; the one on screen is marked. */
function Contents({ toc }: { toc: TocItem[] }) {
  const [active, setActive] = useState<string | null>(null);
  const key = toc.map((x) => x.id).join(" ");
  useEffect(() => {
    const scroller = document.querySelector<HTMLElement>(".pane-body");
    if (!scroller) return;
    let frame = 0;
    const update = () => {
      frame = 0;
      const top = scroller.getBoundingClientRect().top + 90;
      let current: string | null = toc[0]?.id ?? null;
      for (const x of toc) {
        const el = document.getElementById(x.id);
        if (el && el.getBoundingClientRect().top <= top) current = x.id;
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
  }, [key]);
  return (
    <nav class="rail-card" aria-label={t("Report contents")}>
      <h2 class="rail-label">{t("Contents")}</h2>
      <ol class="rail-toc">
        {toc.map((x) => (
          <li key={x.id}>
            <a
              href={`#${x.id}`}
              aria-current={active === x.id ? "location" : undefined}
              onClick={(e) => {
                e.preventDefault();
                document.getElementById(x.id)?.scrollIntoView({ behavior: "smooth", block: "start" });
              }}
            >
              {x.title}
            </a>
          </li>
        ))}
      </ol>
    </nav>
  );
}
