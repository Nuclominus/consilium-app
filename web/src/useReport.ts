import { useMemo } from "preact/hooks";
import { t } from "./i18n";
import { seatColor, seatTitle, type SessionView } from "./model";
import { reportHtml, reportMarkdown, type ReportHtml, type SeatInfo, type TocItem } from "./reportHtml";
import type { SessionDetail } from "./types";
import { citedSources, contextFiles, openQuestions } from "./views/ReportFacts";

const EMPTY: ReportHtml = { html: "", boxed: false, toc: [], asked: 0, positions: [] };

/** Everything the report page and the panel beside it both show. */
export function useReport(detail: SessionDetail | null, view: SessionView, stanceTitles: Record<string, string>, askable: boolean, wanted: boolean) {
  const finals = useMemo(
    () =>
      view.seats.map((s) => {
        const byRound = view.positions.get(s.id);
        return byRound ? [...byRound.entries()].sort(([a], [b]) => b - a)[0]?.[1] : undefined;
      }),
    [view],
  );
  const markdown = detail && wanted ? reportMarkdown(detail, view) : undefined;
  const confs = finals.filter((p) => p).map((p) => p!.confidence);
  const avg = confs.length ? Math.round((confs.reduce((a, b) => a + b, 0) / confs.length) * 100) : null;
  const hasSources = useMemo(() => !!detail && wanted && (detail.materials.length > 0 || citedSources(view).length > 0), [detail?.materials, view, wanted]);
  const seats: SeatInfo[] = view.seats.map((s, i) => ({
    id: s.id,
    ask: askable && !!detail?.askable?.includes(s.id),
    title: seatTitle(s, stanceTitles),
    name: seatTitle({ ...s, number: undefined }, stanceTitles),
    hue: s.color,
    label: s.label,
    color: seatColor(s.color),
    confidence: finals[i]?.confidence ?? null,
  }));
  const seatKey = JSON.stringify(seats);
  const numbers = useMemo(() => (detail?.numbers ? { list: detail.numbers, fixes: detail.numberFixes ?? [], fixable: askable } : undefined), [detail?.numbers, detail?.numberFixes, askable]);
  const body = useMemo(() => (markdown ? reportHtml(markdown, avg, hasSources, seats, !!detail?.parent || !!detail?.series, numbers) : EMPTY), [markdown, avg, hasSources, seatKey, numbers]);
  // When the moderator's list already names who asks each question, the participants' list only repeats it.
  const questions = useMemo(() => (body.asked || !wanted ? [] : openQuestions(view)), [body, view, wanted]);
  const ctx = useMemo(() => (detail && wanted ? contextFiles(detail, view) : { files: [], external: [] }), [detail, view, wanted]);
  const facts: TocItem[] = [
    { id: "report-fact-seats", title: t("Participants") },
    ...(questions.length ? [{ id: "report-fact-questions", title: t("Open questions") }] : []),
    ...(ctx.files.length || ctx.external.length ? [{ id: "report-fact-sources", title: t("Sources and context") }] : []),
  ];
  const totalMs = detail?.finishedAt ? new Date(detail.finishedAt).getTime() - new Date(detail.startedAt).getTime() : null;
  return { ...body, markdown, finals, avg, questions, ctx, facts, totalMs };
}

export type ReportData = ReturnType<typeof useReport>;
