import type { ComponentChildren } from "preact";
import { useKept } from "../kept";
import { useEffect, useState } from "preact/hooks";
import { api } from "../api";
import { t, tn } from "../i18n";
import { formatDate, formatDuration, MODERATOR_COLOR, PROVIDER_NAMES, providerLine, seatColor, seatTitle, type SessionView } from "../model";
import type { LinksReport, SessionDetail } from "../types";
import { Fold } from "./Fold";
import { compact, tokenTotal, usageHint, usageRows } from "./TokenUsage";
import { Icon } from "./icons";

interface FactsProps {
  detail: SessionDetail;
  /** The participants' open questions for the card; empty when the report lists them itself. */
  questions: [string, number[]][];
  view: SessionView;
  stanceTitles: Record<string, string>;
  totalMs: number | null;
  /** Deep Research dossiers, first among the facts; hidden while the rail shows them. */
  dossiers: ComponentChildren;
  onAsk?: (seat: string) => void;
  /** Starts with the whole list of sources: a found one may be anywhere in it. */
  allSourcesOpen: boolean;
}

interface Cite {
  text: string;
  seats: number[];
}

export const Dot = ({ color }: { color: string }) => <i class="seat-dot" style={`background:${color}`} />;

const SHOWN_QUESTIONS = 4;

/** Pack files and links shown in "Sources and context" before "More". */
const SHOWN_SOURCES = 5;

/** Every source the participants cited in any round, deduplicated, with the seats (by index) that cited it. */
export function citedSources(view: SessionView): Cite[] {
  const out = new Map<string, Set<number>>();
  view.seats.forEach((s, i) => {
    for (const p of view.positions.get(s.id)?.values() ?? []) {
      for (const raw of p.sources) {
        const text = raw.trim();
        if (!text) continue;
        const seats = out.get(text) ?? new Set<number>();
        seats.add(i);
        out.set(text, seats);
      }
    }
  });
  return [...out].map(([text, seats]) => ({ text, seats: [...seats].sort((a, b) => a - b) }));
}

const materialPath = (name: string): string => name.replace(/^materials\//, "");

/** Final open questions, each with the seats (by index) that still ask it. */
export function openQuestions(view: SessionView): [string, number[]][] {
  const questions = new Map<string, number[]>();
  view.seats.forEach((s, i) => {
    const byRound = view.positions.get(s.id);
    const last = byRound ? [...byRound.entries()].sort(([a], [b]) => b - a)[0]?.[1] : undefined;
    for (const q of last?.open_questions ?? []) {
      const key = q.trim();
      if (key) questions.set(key, [...(questions.get(key) ?? []), i]);
    }
  });
  return [...questions];
}

/** Context-pack files and the participants' sources in one list: a source that names a pack file
 * counts as a citation of that file; the rest (URLs, other references) are listed below it. */
export function contextFiles(detail: SessionDetail, view: SessionView) {
  const cites = citedSources(view);
  const files = detail.materials.map((m) => {
    const path = materialPath(m.name);
    const hits = cites.filter((c) => c.text.includes(path));
    return { name: m.name, path, source: m.source, seats: [...new Set(hits.flatMap((c) => c.seats))].sort((a, b) => a - b), count: hits.length };
  });
  const external = cites.filter((c) => !detail.materials.some((m) => c.text.includes(materialPath(m.name))));
  return { files, external };
}

export function ReportFacts({ detail, view, stanceTitles, totalMs, questions: qList, dossiers, onAsk, allSourcesOpen }: FactsProps) {
  const askCell = (seat: string, name: string) =>
    onAsk && (
      <td class="ask-col">
        {detail.askable?.includes(seat) && (
          <button type="button" class="ask-btn" aria-label={t("Ask: {name}", { name })} onClick={() => onAsk(seat)}>
            <Icon name="followUp" size={15} />
            {t("Ask")}
          </button>
        )}
      </td>
    );
  const [allQuestions, setAllQuestions] = useKept("questions", false);
  const [allSources, setAllSources] = useKept("sources", allSourcesOpen);
  const [links, setLinks] = useState<LinksReport | undefined>(detail.links);
  const [checking, setChecking] = useState(false);
  const [checkError, setCheckError] = useState<string | null>(null);
  useEffect(() => setLinks(detail.links), [detail.id, detail.links?.checkedAt]);
  const checkLinks = () => {
    setChecking(true);
    setCheckError(null);
    api.checkLinks(detail.id).then(
      (r) => {
        setLinks(r);
        setChecking(false);
      },
      (e: Error) => {
        setCheckError(e.message);
        setChecking(false);
      },
    );
  };
  const linkState = new Map((links?.links ?? []).map((l) => [l.url, l]));
  const { files, external } = contextFiles(detail, view);
  const spaceName = /^project\/([^/]+)\//.exec(files[0]?.path ?? "")?.[1];
  // The first files and links stay in view; the rest fold away (print and PDF list them all).
  const shownFiles = files.slice(0, SHOWN_SOURCES);
  const moreFiles = files.slice(SHOWN_SOURCES);
  const shownExternal = external.slice(0, Math.max(0, SHOWN_SOURCES - shownFiles.length));
  const moreExternal = external.slice(shownExternal.length);
  const hiddenSources = moreFiles.length + moreExternal.length;
  const fileRow = (f: (typeof files)[number]) => (
    <div key={f.name} class={`src-file${f.count ? " cited" : ""}`} title={f.source}>
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z" />
                    <path d="M14 3v6h6" />
                  </svg>
                  <span class="src-path">{f.path}</span>
                  {f.count > 0 ? (
                    <>
                      <span class="seat-dots">
                        {f.seats.map((i) => (
                          <Dot key={i} color={seatColor(view.seats[i]!.color)} />
                        ))}
                      </span>
                      <span class="src-badge">{t("cited · {n}", { n: f.count })}</span>
                    </>
                  ) : (
                    <span class="fact-meta">{t("not cited")}</span>
                  )}
                </div>
  );
  const linkRow = (c: (typeof external)[number]) => {
                const url = /https?:\/\/[^\s)<>"]+/.exec(c.text)?.[0];
                const check = url ? linkState.get(url.replace(/[.,;:!?]+$/, "")) : undefined;
                return (
                  <li key={c.text}>
                    <span class="seat-dots">
                      {c.seats.map((i) => (
                        <Dot key={i} color={seatColor(view.seats[i]!.color)} />
                      ))}
                    </span>
                    {url ? (
                      <a href={url} target="_blank" rel="noreferrer">
                        {c.text}
                      </a>
                    ) : (
                      <span>{c.text}</span>
                    )}
                    {check && check.state !== "skipped" && (
                      <span class={`link-mark ${check.state}`} title={check.code ? `HTTP ${check.code}${check.finalUrl ? ` → ${check.finalUrl}` : ""}` : undefined}>
                        {LINK_LABEL[check.state]()}
                      </span>
                    )}
                  </li>
                );
  };

  return (
    <div class="report-facts">
      {dossiers}
      <section class="fact" id="report-fact-seats">
        <div class="fact-head">
          <h2>{t("Participants")}</h2>
          <span class="fact-meta">
            {formatDate(detail.startedAt)}
            {totalMs !== null && ` · ${t("duration {d}", { d: formatDuration(totalMs) })}`}
          </span>
        </div>
        <div class="seat-wrap">
        <table class="seat-table">
          <thead>
            <tr>
              <th scope="col">{t("Role")}</th>
              <th scope="col">{t("Model")}</th>
              <th scope="col" class="num">{t("Answers")}</th>
              <th scope="col" class="num">{t("Time")}</th>
              {onAsk && <th scope="col" class="ask-col">{t("Clarifications")}</th>}
            </tr>
          </thead>
          <tbody>
            {view.seats.map((s) => {
              const answers = view.answersBySeat.get(s.id) ?? [];
              const dropped = detail.dropped.some((d) => d.seat === s.id || d.seat === s.label);
              return (
                <tr key={s.id} class={dropped ? "dropped" : undefined}>
                  <th scope="row">
                    <span class="who">
                      <Dot color={seatColor(s.color)} />
                      {seatTitle(s, stanceTitles)}
                      {dropped && <span class="tag-bad">{t("dropped out")}</span>}
                    </span>
                  </th>
                  <td class="muted">{providerLine(s.provider, s.usedModel ?? s.model)}</td>
                  <td class="num">{answers.length}</td>
                  <td class="num">{formatDuration(answers.reduce((t, a) => t + a.durationMs, 0))}</td>
                  {askCell(s.id, seatTitle(s, stanceTitles))}
                </tr>
              );
            })}
            {view.moderator && (
              <tr>
                <th scope="row">
                  <span class="who">
                    <Dot color={MODERATOR_COLOR} />
                    {t("Moderator")}
                  </span>
                </th>
                <td class="muted">{providerLine(view.moderator.provider, view.moderator.usedModel ?? view.moderator.model)}</td>
                <td class="num muted">{t("summary")}</td>
                <td class="num muted">—</td>
                {askCell("moderator", t("Moderator"))}
              </tr>
            )}
          </tbody>
        </table>
        </div>
        {usageRows(detail).length > 0 && (
          <div class="muted fact-note" title={usageHint()}>
            {t("Usage:")} {usageRows(detail)
              .map((u) => `${PROVIDER_NAMES[u.provider] ?? u.provider} ${t("{n} tokens", { n: compact(tokenTotal(u.tokens)) })}`)
              .join(" · ")}
          </div>
        )}
        {detail.dropped.length > 0 && <div class="error fact-note">{t("Dropped out: {names}", { names: detail.dropped.map((d) => d.seat).join(", ") })}</div>}
      </section>

      {qList.length > 0 && (
        <section class="fact" id="report-fact-questions">
          <div class="fact-head">
            <h2>
              {t("Participants' open questions")} <span class="fact-count">· {qList.length}</span>
            </h2>
            <span class="fact-meta">{t("the dot shows who asks")}</span>
          </div>
          <ul class="q-grid">
            {/* All of them are rendered, so a printed or PDF report lists every question; the extra ones are hidden on screen until "More". */}
            {qList.map(([q, seats], i) => (
              <li key={q} class={i >= SHOWN_QUESTIONS ? "q-extra" : undefined} hidden={i >= SHOWN_QUESTIONS && !allQuestions}>
                <span class="seat-dots" title={seats.map((i) => seatTitle(view.seats[i]!, stanceTitles)).join(", ")}>
                  {seats.map((i) => (
                    <Dot key={i} color={seatColor(view.seats[i]!.color)} />
                  ))}
                </span>
                <span>{q}</span>
              </li>
            ))}
          </ul>
          {qList.length > SHOWN_QUESTIONS && (
            <button type="button" class="more-btn" onClick={() => setAllQuestions(!allQuestions)}>
              {allQuestions ? t("Collapse") : tn(qList.length - SHOWN_QUESTIONS, "{n} more question", "{n} more questions")}
            </button>
          )}
        </section>
      )}

      {(files.length > 0 || external.length > 0) && (
        <section class="fact" id="report-fact-sources">
          <div class="fact-head">
            <h2>{t("Sources and context")}</h2>
            {external.length > 0 && links && <span class="fact-meta">{linksSummary(links)}</span>}
            {external.length > 0 && (
              <button type="button" class="more-btn link-check" onClick={checkLinks} disabled={checking} title={t("Opens every cited link once from this computer and marks the ones that do not open.")}>
                {checking ? t("Checking links…") : links ? t("Check again") : t("Check links")}
              </button>
            )}
            {files.length > 0 && (
              <span class="fact-meta">
                {spaceName ? `${t("space {name}", { name: spaceName.replace(/-[0-9a-f]{6}$/, "") })} · ` : ""}
                {tn(files.length, "{n} pack file", "{n} pack files")}
              </span>
            )}
          </div>
          {files.length > 0 && (
            <div class="src-files">
              {shownFiles.map(fileRow)}
              {moreFiles.length > 0 && (
                <Fold open={allSources}>
                  <div class="src-files">{moreFiles.map(fileRow)}</div>
                </Fold>
              )}
            </div>
          )}
          {checkError && <div class="error fact-note">{t("Could not check the links: {error}", { error: checkError })}</div>}
          {external.length > 0 ? (
            <div class={`src-ext-wrap${files.length ? " split" : ""}`}>
              <ul class="src-ext">{shownExternal.map(linkRow)}</ul>
              {moreExternal.length > 0 && (
                <Fold open={allSources}>
                  <ul class="src-ext src-more">{moreExternal.map(linkRow)}</ul>
                </Fold>
              )}
            </div>
          ) : (
            <div class="fact-meta src-ext split">{t("The participants cited no external links.")}</div>
          )}
          {hiddenSources > 0 && (
            <button type="button" class="more-btn" aria-expanded={allSources} onClick={() => setAllSources(!allSources)}>
              {allSources ? t("Collapse") : tn(hiddenSources, "{n} more source", "{n} more sources")}
            </button>
          )}
        </section>
      )}
    </div>
  );
}

const LINK_LABEL: Record<LinksReport["links"][number]["state"], () => string> = {
  ok: () => t("opens"),
  broken: () => t("does not open"),
  blocked: () => t("site refused the check"),
  error: () => t("could not check"),
  skipped: () => "",
};

/** "12 of 14 open · 1 does not" */
function linksSummary(r: LinksReport): string {
  const counted = r.links.filter((l) => l.state !== "skipped");
  const ok = counted.filter((l) => l.state === "ok").length;
  const broken = counted.filter((l) => l.state === "broken").length;
  return [t("{ok} of {n} open", { ok, n: counted.length }), broken ? tn(broken, "{n} does not", "{n} do not") : ""].filter(Boolean).join(" · ");
}
