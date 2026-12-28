import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { matcher } from "../../../src/session/match";
import { api } from "../api";
import { placeOf } from "../find";
import { locale, t, tn } from "../i18n";
import { pt } from "../i18n/presets";
import { chatTitle, PROVIDER_NAMES } from "../model";
import { href, type Route, type SearchKind } from "../router";
import type { FoundSession, SearchHit, SearchResult } from "../types";
import { Icon } from "./icons";
import { SeatAvatar } from "./SeatAvatar";
import { sessionHref } from "./Sidebar";
import { Skel } from "./Skeleton";
import { MicButton } from "./Dictation";

/** Typing pauses this long before the search starts. */
const PAUSE_MS = 180;
/** Matches of one kind in the preview; the rest are in the report. */
const SHOWN = 5;

/** In the order the preview and the cards prefer them. */
const KINDS: SearchKind[] = ["conclusion", "position", "dispute", "source", "question"];

const sectionLabel = (k: SearchKind): string =>
  ({ conclusion: t("Conclusions"), position: t("Positions"), dispute: t("Disputes"), source: t("Sources"), question: t("Question") })[k];

const hitLabel = (h: SearchHit): string =>
  h.kind === "position" && h.seat ? t("Position: {name}", { name: PROVIDER_NAMES[h.seat.provider] ?? h.seat.provider }) : h.kind === "dispute" ? t("Dispute") : sectionLabel(h.kind);

const day = (iso: string): string => {
  const d = new Date(iso);
  return d.toLocaleDateString(locale(), { day: "numeric", month: "long", ...(d.getFullYear() === new Date().getFullYear() ? {} : { year: "numeric" }) });
};

function Marked({ text, q }: { text: string; q: string }) {
  const parts = [];
  let from = 0;
  for (const [a, b] of matcher(q)?.ranges(text) ?? []) {
    parts.push(text.slice(from, a), <mark key={a}>{text.slice(a, b)}</mark>);
    from = b;
  }
  return (
    <>
      {parts}
      {text.slice(from)}
    </>
  );
}

const byKind = (hits: SearchHit[], kind?: SearchKind): SearchHit[] => (kind ? [kind] : KINDS).flatMap((k) => hits.filter((h) => h.kind === k));

/** Leads to the very place in the report; a session without one opens as usual. */
const placeHref = (f: FoundSession, hit: SearchHit, q: string, ask?: string): string =>
  f.session.hasReport ? href({ page: "session", id: f.session.id, tab: "report", find: { q, at: placeOf(hit.text, q), ...(ask ? { ask } : {}) } }) : sessionHref(f.session);

/** Search in the questions and reports of all sessions. */
export function SearchPage({ route }: { route: Extract<Route, { page: "search" }> }) {
  const [q, setQ] = useState(route.q);
  const [kind, setKind] = useState(route.kind);
  const [picked, setPicked] = useState(route.id);
  const [found, setFound] = useState<{ q: string; result: SearchResult } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const field = useRef<HTMLInputElement>(null);
  const results = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setQ(route.q);
    setKind(route.kind);
    setPicked(route.id);
    field.current?.focus({ preventScroll: true });
  }, [route]);

  // The address keeps the search, so going back from a report returns to it.
  useEffect(() => {
    history.replaceState(history.state, "", href({ page: "search", q: q.trim(), kind, id: picked }));
  }, [q, kind, picked]);

  const query = q.trim();
  const valid = matcher(query) !== null;
  useEffect(() => {
    if (!valid) {
      setFound(null);
      setError(null);
      return;
    }
    let stale = false;
    const timer = setTimeout(
      () =>
        void api.search(query).then(
          (result) => {
            if (stale) return;
            setFound({ q: query, result });
            setError(null);
          },
          (e: Error) => !stale && setError(e.message),
        ),
      PAUSE_MS,
    );
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [query, valid]);

  const sessions = found?.result.sessions ?? [];
  const counts = useMemo(() => {
    const out: Partial<Record<SearchKind, number>> = {};
    for (const f of sessions) for (const h of f.hits) out[h.kind] = (out[h.kind] ?? 0) + 1;
    return out;
  }, [found]);
  const all = Object.values(counts).reduce((a, b) => a + b, 0);
  // A new query may have nothing of the kind picked for the last one.
  const only = kind && counts[kind] ? kind : undefined;
  const rows = sessions.map((f) => ({ f, hits: byKind(f.hits, only) })).filter((r) => r.hits.length > 0);
  const current = rows.find((r) => r.f.session.id === picked) ?? rows[0];
  const total = found?.result.total ?? 0;

  const pick = (id: string) => {
    setPicked(id);
    requestAnimationFrame(() => {
      const [list, preview] = results.current?.children ?? [];
      // In a narrow window the preview is under the whole list.
      if (list && preview && preview.getBoundingClientRect().top >= list.getBoundingClientRect().bottom) preview.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  };

  return (
    <div class="search">
      <div class="search-in">
        <h1>{t("Search reports")}</h1>
        <label class="search-field" data-voice-box>
          <Icon name="search" size={20} />
          <input ref={field} type="search" data-voice="search" aria-label={t("Search")} value={q} placeholder={t("A word or a phrase from a question or a report")} autocomplete="off" spellcheck={false} onInput={(e) => setQ((e.target as HTMLInputElement).value)} />
          <MicButton side />
        </label>
        {error && <div class="error" role="alert">{t("Could not search: {error}", { error })}</div>}
        {!valid ? (
          <p class="muted search-hint">{t("Searches the questions, conclusions, positions, disputes and sources of all your reports. Type at least two characters.")}</p>
        ) : !found ? (
          !error && (
            <div class="search-list loading" aria-busy="true" aria-label={t("Searching")}>
              {[0, 1, 2].map((i) => (
                <Skel key={i} w="100%" h={104} r={14} />
              ))}
            </div>
          )
        ) : rows.length === 0 ? (
          <p class="muted search-hint" role="status">{t("Nothing found")}</p>
        ) : (
          <>
            <div class="search-kinds">
              <div class="search-pills" role="group" aria-label={t("Where to search")}>
                <button type="button" class="pill" aria-pressed={!only} onClick={() => setKind(undefined)}>
                  {t("All")} {all}
                </button>
                {KINDS.filter((k) => k !== "question" || counts.question).map((k) => (
                  <button key={k} type="button" class="pill" aria-pressed={only === k} disabled={!counts[k]} onClick={() => setKind(k)}>
                    {sectionLabel(k)} {counts[k] ?? 0}
                  </button>
                ))}
              </div>
              <span class="muted search-total" role="status">
                {total > sessions.length ? t("The {shown} newest of {total} sessions", { shown: sessions.length, total }) : tn(rows.length, "{n} session, all time", "{n} sessions, all time")}
              </span>
            </div>
            <div class="search-results" ref={results}>
              <div class="search-list">
                {rows.map(({ f, hits }) => (
                  <button key={f.session.id} type="button" class="found-card" aria-pressed={f === current?.f} onClick={() => pick(f.session.id)}>
                    <span class="found-meta">
                      <span>{hitLabel(hits[0]!)}</span>
                      <span>{day(f.session.startedAt)}</span>
                    </span>
                    <span class="found-title">
                      <Marked text={chatTitle(f.session, 120)} q={found.q} />
                    </span>
                    <span class="found-text">
                      <Marked text={hits[0]!.text} q={found.q} />
                    </span>
                    {hits.length > 1 && <span class="found-more">{tn(hits.length - 1, "{n} more match in this session", "{n} more matches in this session")}</span>}
                  </button>
                ))}
              </div>
              {current && <Preview key={current.f.session.id} f={current.f} hits={current.hits} q={found.q} />}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

function Preview({ f, hits, q }: { f: FoundSession; hits: SearchHit[]; q: string }) {
  const main = hits[0]!;
  const seat = main.seat && f.askable.includes(main.seat.id) ? main.seat.id : f.askable.includes("moderator") ? "moderator" : f.askable[0];
  return (
    <section class="found-preview enter" aria-label={t("Matches in the session")}>
      <div class="found-date">{f.session.hasReport ? t("Report, {date}", { date: day(f.session.startedAt) }) : t("Session without a report, {date}", { date: day(f.session.startedAt) })}</div>
      <h2>{chatTitle(f.session, 160)}</h2>
      {f.answer && (
        <div class="found-answer">
          <b>{t("Short answer")}</b>
          <p>
            <Marked text={f.answer} q={q} />
          </p>
        </div>
      )}
      {KINDS.map((k) => {
        // What the short answer above already shows is not repeated under it.
        const mine = hits.filter((h) => h.kind === k && !(k === "conclusion" && f.answer?.includes(h.text)));
        if (!mine.length) return null;
        return (
          <div key={k} class="found-group">
            <b>{sectionLabel(k)}</b>
            {mine.slice(0, SHOWN).map((h, i) => (
              <a key={i} class="found-place" href={placeHref(f, h, q)} title={f.session.hasReport ? t("Open at this place") : t("Open the session")}>
                {h.seat && (
                  <span title={pt(h.seat.title)}>
                    <SeatAvatar role={{ id: h.seat.role, title: h.seat.title, icon: h.seat.icon }} color={h.seat.color} size={28} />
                  </span>
                )}
                <span>
                  <Marked text={h.text} q={q} />
                </span>
              </a>
            ))}
            {mine.length > SHOWN && <span class="found-more">{tn(mine.length - SHOWN, "{n} more in the report", "{n} more in the report")}</span>}
          </div>
        );
      })}
      <div class="found-actions">
        <a class="btn" href={placeHref(f, main, q)}>
          {f.session.hasReport ? t("Open at this place") : t("Open the session")}
        </a>
        {f.session.hasReport && seat && (
          <a class="btn ghost" href={placeHref(f, main, q, seat)}>
            {t("Ask about this")}
          </a>
        )}
      </div>
    </section>
  );
}
