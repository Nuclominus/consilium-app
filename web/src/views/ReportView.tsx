import type { ComponentChildren } from "preact";
import { locale, t } from "../i18n";
import { pt } from "../i18n/presets";
import { renderMarkdown } from "../markdown";
import { openNumber } from "../numbers";
import { chatTitle, lineupLine, MODERATOR_COLOR, seatColor, seatTitle, type SessionView } from "../model";
import type { ReportData } from "../useReport";
import { href } from "../router";
import type { SessionDetail, SessionSummary } from "../types";
import { BranchList } from "./BranchList";
import { DossierFactCard, dossierRows } from "./Dossiers";
import { ReportFacts } from "./ReportFacts";
import { Icon } from "./icons";

interface Props {
  detail: SessionDetail;
  report: ReportData;
  /** A search result may lead into a folded list of sources. */
  sourcesOpen: boolean;
  view: SessionView;
  /** The "what if" branches that start from this session. */
  branches: SessionSummary[];
  running: boolean;
  scenarioTitle?: string;
  stanceTitles: Record<string, string>;
  /** What was decided after this report, under its text. */
  decisions?: ComponentChildren;
  /** Opens the chat with the question field addressed to this seat (or "moderator"); absent while nobody can be asked. */
  onAsk?: (seat: string) => void;
  /** Opens a checked number in the panel; `fix` also opens its correction. */
  onNumber: (number: number, fix: boolean) => void;
}

export function ReportView({ detail, report: r, sourcesOpen, view, branches, running, scenarioTitle, stanceTitles, decisions, onAsk, onNumber }: Props) {
  const { markdown: report, html, boxed, toc, facts, avg, questions } = r;
  const dossiers = dossierRows(detail.research, view, stanceTitles);
  const researched = detail.panel.participants.some((p) => p.deep_research);
  const kicker = [t("Moderator's summary"), pt(scenarioTitle)].filter(Boolean).join(" · ");
  const date = new Date(detail.startedAt).toLocaleDateString(locale(), { day: "numeric", month: "long" });

  const answered = view.followUps.filter((f) => f.state === "answered");

  return (
    <div class="report-wrap">
    <div class="report enter">
      {detail.parent && (
        <div class="branch-banner">
          <Icon name="branch" stroke={2} />
          <span>
            {detail.parent.note ? t("Branch from round {n}. New condition: “{note}”", { n: detail.parent.afterRound + 1, note: detail.parent.note }) : t("Branch from round {n}", { n: detail.parent.afterRound + 1 })}
            {detail.parent.lineup && <span class="branch-lineup">{lineupLine(detail.parent.lineup, view)}</span>}
          </span>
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
              openNumber(e, onNumber);
            }}
            onKeyDown={(e) => openNumber(e, onNumber)}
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
        <p class="muted">{t("The summary appears when the moderator finishes. Meanwhile, follow the discussion on the Chat tab.")}</p>
      ) : (
        <p class="error">{t("The moderator did not write a summary. The participants' positions are kept in the consilium's progress.")}</p>
      )}

      {decisions}
      <ReportFacts allSourcesOpen={sourcesOpen} detail={detail} view={view} stanceTitles={stanceTitles} totalMs={r.totalMs} questions={questions} dossiers={<DossierFactCard id={detail.id} rows={dossiers} />} onAsk={onAsk} />
      {answered.length > 0 && (
        // Only in print and PDF: on screen the clarifications live in the chat, and the report stays as it was.
        <section class="print-followups" id="report-followups" aria-hidden="true">
          <h2>{t("Clarifications")}</h2>
          {answered.map((f) => {
            const i = view.seats.findIndex((s) => s.id === f.seat);
            return (
              <div class="print-followup" key={f.id} style={`--seat:${i < 0 ? MODERATOR_COLOR : seatColor(view.seats[i]!.color)}`}>
                <b>{i < 0 ? t("Moderator") : seatTitle(view.seats[i]!, stanceTitles)}</b>
                <p class="q-ask">{f.question}</p>
                <div class="prose" dangerouslySetInnerHTML={{ __html: renderMarkdown(f.text ?? "") }} />
              </div>
            );
          })}
        </section>
      )}
    </div>
    </div>
  );
}
