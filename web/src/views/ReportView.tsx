import type { ComponentChildren } from "preact";
import { useEffect, useMemo, useRef } from "preact/hooks";
import { clearFound, showFound } from "../find";
import { locale, t } from "../i18n";
import { pt } from "../i18n/presets";
import { renderMarkdown } from "../markdown";
import { chatTitle, MODERATOR_COLOR, seatColor, seatTitle, type SessionView } from "../model";
import { reportHtml, reportMarkdown, type SeatInfo, type TocItem } from "../reportHtml";
import { type Find, href } from "../router";
import type { SessionDetail, SessionSummary } from "../types";
import { BranchList } from "./BranchList";
import { DossierFactCard, DossierRailCard, dossierRows } from "./Dossiers";
import { citedSources, contextFiles, openQuestions, ReportFacts } from "./ReportFacts";
import { ReportRail } from "./ReportRail";
import { Icon } from "./icons";

interface Props {
  detail: SessionDetail;
  /** What to mark and scroll to, when the person came from the search. */
  find?: Find;
  view: SessionView;
  /** The "what if" branches that start from this session. */
  branches: SessionSummary[];
  running: boolean;
  scenarioTitle?: string;
  stanceTitles: Record<string, string>;
  /** Link to the position map, for the overview rail. */
  mapHref?: string;
  /** What was decided after this report, under its text. */
  decisions?: ComponentChildren;
  /** Opens the chat with the question field addressed to this seat (or "moderator"); absent while nobody can be asked. */
  onAsk?: (seat: string) => void;
}

export function ReportView({ detail, find, view, branches, running, scenarioTitle, stanceTitles, mapHref, decisions, onAsk }: Props) {
  const report = reportMarkdown(detail, view);
  const finals = view.seats.map((s) => {
    const byRound = view.positions.get(s.id);
    return byRound ? [...byRound.entries()].sort(([a], [b]) => b - a)[0]?.[1] : undefined;
  });
  const confs = finals.filter((p) => p).map((p) => p!.confidence);
  const avg = confs.length ? Math.round((confs.reduce((a, b) => a + b, 0) / confs.length) * 100) : null;
  const hasSourcesCard = detail.materials.length > 0 || citedSources(view).length > 0;
  const seatInfo: SeatInfo[] = view.seats.map((s, i) => ({ id: s.id, ask: !!onAsk && !!detail.askable?.includes(s.id), title: seatTitle(s, stanceTitles), label: s.label, color: seatColor(i), confidence: finals[i]?.confidence ?? null }));
  const seatKey = JSON.stringify(seatInfo);
  const { html, boxed, toc, asked } = useMemo(
    () => (report ? reportHtml(report, avg, hasSourcesCard, seatInfo, !!detail.parent || !!detail.series) : { html: "", boxed: false, toc: [] as TocItem[], asked: 0 }),
    [report, avg, hasSourcesCard, seatKey],
  );
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!find || !html || !root.current) return;
    showFound(root.current, find);
    return clearFound;
  }, [find, html]);
  const dossiers = dossierRows(detail.research, view, stanceTitles);
  const totalMs = detail.finishedAt ? new Date(detail.finishedAt).getTime() - new Date(detail.startedAt).getTime() : null;
  const researched = detail.panel.participants.some((p) => p.deep_research);
  const kicker = [t("Moderator's summary"), pt(scenarioTitle)].filter(Boolean).join(" · ");
  const date = new Date(detail.startedAt).toLocaleDateString(locale(), { day: "numeric", month: "long" });

  // When the moderator's list already names who asks each question, the participants' list only repeats it.
  const questions = asked ? [] : openQuestions(view);
  const answered = view.followUps.filter((f) => f.state === "answered");
  const ctx = contextFiles(detail, view);
  const facts: TocItem[] = [
    { id: "report-fact-seats", title: t("Participants") },
    ...(questions.length ? [{ id: "report-fact-questions", title: t("Open questions") }] : []),
    ...(ctx.files.length || ctx.external.length ? [{ id: "report-fact-sources", title: t("Sources and context") }] : []),
  ];

  return (
    <div class="report-wrap">
    <div class="report enter" ref={root}>
      {detail.parent && (
        <div class="branch-banner">
          <Icon name="branch" stroke={2} />
          <span>{t("Branch from round {n}. New condition: “{note}”", { n: detail.parent.afterRound + 1, note: detail.parent.note })}</span>
          <a href={href({ page: "session", id: detail.parent.id, tab: "report" })}>{t("Main branch")}</a>
        </div>
      )}
      {branches.length > 0 && <BranchList branches={branches} />}
      <div>
        <div class="kicker">
          {kicker}
          {researched && (
            <>
              {" · "}
              <span class="research">{t("Deep Research")}</span>
            </>
          )}
          {` · ${date}`}
        </div>
        <h1 class="q">{chatTitle({ ...detail, title: view.title ?? detail.title })}</h1>
        {(view.title ?? detail.title) && <p class="q-full">{detail.question}</p>}
      </div>
      {report && toc.length + facts.length > 2 && (
        // Only in print and PDF: the sections up front, as a document's contents (the overview rail is not printed).
        <nav class="print-toc" aria-hidden="true">
          <div class="print-toc-label">{t("Contents")}</div>
          <ol>
            {[...toc, ...facts, ...(answered.length ? [{ id: "report-followups", title: t("Clarifications") }] : [])].map((t) => (
              // The list numbers the sections; drop the moderator's own "1." / "4.2." so they are not doubled.
              <li key={t.id}>{t.title.replace(/^\s*\d+(\.\d+)*[.)]?\s+/, "")}</li>
            ))}
          </ol>
        </nav>
      )}
      {report ? (
        <>
          <div
            class="prose report-prose"
            dangerouslySetInnerHTML={{ __html: html }}
            onClick={(e) => {
              const seat = (e.target as HTMLElement).closest<HTMLElement>("[data-ask]")?.dataset.ask;
              if (seat) onAsk?.(seat);
            }}
          />
          {avg !== null && !boxed && (
            <div class="conf-bar">
              <span>{t("Participants' average final confidence")}</span>
              <span class="meter" aria-hidden="true">
                <div style={`width:${avg}%;background:var(--green)`} />
              </span>
              <b>{avg}%</b>
            </div>
          )}
        </>
      ) : running ? (
        <p class="muted">{t("The summary appears when the moderator finishes. Meanwhile, follow the progress on the left.")}</p>
      ) : (
        <p class="error">{t("The moderator did not write a summary. The participants' positions are kept in the consilium's progress.")}</p>
      )}

      {decisions}
      <ReportFacts allSourcesOpen={!!find} detail={detail} view={view} stanceTitles={stanceTitles} totalMs={totalMs} questions={questions} dossiers={<DossierFactCard id={detail.id} rows={dossiers} />} onAsk={onAsk} />
      {answered.length > 0 && (
        // Only in print and PDF: on screen the clarifications live in the chat, and the report stays as it was.
        <section class="print-followups" id="report-followups" aria-hidden="true">
          <h2>{t("Clarifications")}</h2>
          {answered.map((f) => {
            const i = view.seats.findIndex((s) => s.id === f.seat);
            return (
              <div class="print-followup" key={f.id} style={`--seat:${i < 0 ? MODERATOR_COLOR : seatColor(i)}`}>
                <b>{i < 0 ? t("Moderator") : seatTitle(view.seats[i]!, stanceTitles)}</b>
                <p class="q-ask">{f.question}</p>
                <div class="prose" dangerouslySetInnerHTML={{ __html: renderMarkdown(f.text ?? "") }} />
              </div>
            );
          })}
        </section>
      )}
    </div>
      <ReportRail
        detail={detail}
        view={view}
        stanceTitles={stanceTitles}
        toc={[...toc, ...facts]}
        avg={avg}
        totalMs={totalMs}
        questions={asked || questions.length}
        files={ctx.files.length}
        cited={ctx.files.filter((f) => f.count > 0).length}
        mapHref={mapHref}
        dossiers={<DossierRailCard id={detail.id} rows={dossiers} />}
      />
    </div>
  );
}
