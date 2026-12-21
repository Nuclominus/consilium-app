import type { ComponentChildren } from "preact";
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { api } from "../api";
import { host } from "../host";
import { t, tn, useLang } from "../i18n";
import { renderMarkdown } from "../markdown";
import { buildView, chatTitle, formatDate, providerLine, seatColor, seatTitle } from "../model";
import { href } from "../router";
import type { ResearchDossier, SessionDetail } from "../types";
import { shortDuration } from "./Dossiers";

const SHOWN_SOURCES = 7;

interface TocItem {
  id: string;
  title: string;
}

/** The dossier's HTML with ids on its top-level headings, and those headings as contents. */
function dossierHtml(md: string): { html: string; toc: TocItem[] } {
  const html = renderMarkdown(md);
  const tpl = document.createElement("template");
  tpl.innerHTML = html;
  const root = tpl.content;
  const heads = [...root.children].filter((el) => /^H[1-6]$/.test(el.tagName));
  const top = heads.length ? Math.min(...heads.map((h) => Number(h.tagName[1]))) : 0;
  const toc: TocItem[] = [];
  for (const el of heads) {
    if (Number(el.tagName[1]) !== top) continue;
    const title = el.textContent?.trim() ?? "";
    if (!title) continue;
    el.id = `dossier-sec-${toc.length}`;
    toc.push({ id: el.id, title });
  }
  const div = document.createElement("div");
  div.append(root);
  return { html: div.innerHTML, toc };
}

/** Shows or hides its content with a fade and a height change, so nothing below jumps. */
function Fold({ open, children }: { open: boolean; children: ComponentChildren }) {
  return (
    <div class="fold-box" data-open={open} aria-hidden={!open} inert={!open}>
      <div>{children}</div>
    </div>
  );
}

/** A source line as the dossier gives it: a link when it holds an address. */
function Source({ text }: { text: string }) {
  const url = /https?:\/\/[^\s)]+/.exec(text)?.[0];
  if (!url) return <span class="dossier-src-text">{text}</span>;
  const shown = url.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "");
  return (
    <a href={url} target="_blank" rel="noopener noreferrer" title={text}>
      {shown}
    </a>
  );
}

/** How the participant researched: the helpers it split the work into, then one line of counts. */
function ResearchCard({ research }: { research: ResearchDossier["research"] }) {
  const { helpers, counts } = research;
  const parts = [
    counts.search ? tn(counts.search, "{n} web search", "{n} web searches") : "",
    counts.pages ? tn(counts.pages, "{n} page opened", "{n} pages opened") : "",
    counts.files ? tn(counts.files, "{n} file read", "{n} files read") : "",
    counts.other ? tn(counts.other, "{n} other step", "{n} other steps") : "",
  ].filter(Boolean);
  return (
    <section class="rail-card">
      <div class="rail-label">
        {t("Research steps")}
        {helpers.length > 0 && <> · {tn(helpers.length, "{n} researcher", "{n} researchers")}</>}
      </div>
      {helpers.length > 0 && (
        <ul class="research-helpers">
          {helpers.map((h, i) => {
            const meta = [h.ok ? "" : t("failed"), h.steps ? tn(h.steps, "{n} step", "{n} steps") : "", h.ms ? shortDuration(h.ms) : ""].filter(Boolean).join(" · ");
            return (
              <li key={i}>
                <span class={`mark${h.ok ? "" : " failed"}`} aria-label={h.ok ? t("done") : t("failed")}>
                  {h.ok ? "✓" : "✕"}
                </span>
                <span>
                  {h.title}
                  {meta && <small>{meta}</small>}
                </span>
              </li>
            );
          })}
        </ul>
      )}
      {parts.length > 0 && <div class={`research-counts${helpers.length ? " split" : ""}`}>{helpers.length ? t("In all: {list}", { list: parts.join(", ") }) : parts.join(", ")}</div>}
    </section>
  );
}

/**
 * One participant's Deep Research dossier in its own window (desktop) or tab (browser):
 * the text read from research/<name>.md, with contents, sources and the research steps beside it.
 */
export function DossierPage({ id, name: first }: { id: string; name: string }) {
  useLang();
  const [name, setName] = useState(first);
  const [detail, setDetail] = useState<SessionDetail | null>(null);
  const [dossier, setDossier] = useState<ResearchDossier | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [allSources, setAllSources] = useState(false);
  const [active, setActive] = useState<string | null>(null);
  const body = useRef<HTMLDivElement>(null);

  useEffect(() => {
    api.session(id).then(setDetail, (e: Error) => setError(e.message));
  }, [id]);

  useEffect(() => {
    setError(null);
    setAllSources(false);
    api.dossier(id, name).then(
      (d) => {
        setDossier(d);
        body.current?.scrollTo(0, 0);
      },
      (e: Error) => setError(e.message),
    );
  }, [id, name]);

  const view = useMemo(() => (detail ? buildView(detail.events) : null), [detail]);
  const seatIndex = view && dossier ? view.seats.findIndex((s) => s.id === dossier.seat) : -1;
  const seat = view && seatIndex >= 0 ? view.seats[seatIndex] : undefined;
  const title = seat ? seatTitle(seat) : (dossier?.seat ?? "");
  const { html, toc } = useMemo(() => (dossier ? dossierHtml(dossier.markdown) : { html: "", toc: [] }), [dossier]);
  // Other dossiers of the same session, for the switch in the header, in seat order.
  const others = useMemo(() => {
    if (!detail?.research || !view) return [];
    const order = (seatId: string) => {
      const i = view.seats.findIndex((s) => s.id === seatId);
      return i < 0 ? Number.MAX_SAFE_INTEGER : i;
    };
    return [...detail.research].sort((a, b) => order(a.seat) - order(b.seat)).map((r) => {
      const s = view.seats.find((x) => x.id === r.seat);
      return { name: r.name, title: s ? seatTitle(s) : r.seat };
    });
  }, [detail, view]);

  useEffect(() => {
    if (!dossier) return;
    document.title = `${t("Dossier")} · ${title} · ${detail ? chatTitle(detail, 60) : t("Consilium")}`;
  }, [dossier, title, detail]);

  // Contents follow the reading position, as in the report's rail.
  useEffect(() => {
    const scroller = body.current;
    if (!scroller || !toc.length) return;
    let frame = 0;
    const update = () => {
      frame = 0;
      const top = scroller.getBoundingClientRect().top + 90;
      let current: string | null = toc[0]?.id ?? null;
      for (const item of toc) {
        const el = document.getElementById(item.id);
        if (el && el.getBoundingClientRect().top <= top) current = item.id;
      }
      if (scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 4) current = toc.at(-1)!.id;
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
  }, [toc]);

  const pick = (next: string) => {
    if (next === name) return;
    history.replaceState(null, "", href({ page: "dossier", id, name: next }));
    setName(next);
  };
  const go = (target: string) => (e: Event) => {
    e.preventDefault();
    document.getElementById(target)?.scrollIntoView({ behavior: "smooth", block: "start" });
  };
  const exportPdf = () => {
    const file = `${t("Dossier")} · ${title}`;
    if (host.exportPdf) void host.exportPdf(file);
    else window.print();
  };

  const model = seat ? providerLine(seat.provider, seat.usedModel ?? seat.model) : "";
  const meta = dossier
    ? [
        model,
        shortDuration(dossier.durationMs),
        tn(dossier.sources, "{n} source", "{n} sources"),
        dossier.research.total ? tn(dossier.research.total, "{n} step", "{n} steps") : "",
        detail ? formatDate(detail.startedAt) : "",
      ]
        .filter(Boolean)
        .join(" · ")
    : "";
  const sourceItem = (s: string, i: number) => (
    <li key={i}>
      <span class="n">{i + 1}</span>
      <Source text={s} />
    </li>
  );

  return (
    <div class="dossier-page">
      <div class="dossier-titlebar">{detail ? chatTitle(detail, 90) : ""}</div>
      <div class="dossier-pane">
        {error && !dossier ? (
          <p class="error dossier-error">{t("The dossier could not be opened: {error}", { error })}</p>
        ) : !dossier ? (
          <div class="dossier-loading" aria-busy="true">
            <span class="skel" style="height:26px;width:40%" />
            <span class="skel" style="height:15px;width:60%" />
          </div>
        ) : (
          <>
            <header class="dossier-head">
              <i class="seat-dot dossier-dot" style={`background:${seatIndex >= 0 ? seatColor(seatIndex) : "var(--line-2)"}`} />
              <div class="dossier-title">
                <h1>{t("{name} · Deep Research dossier", { name: title })}</h1>
                <div class="dossier-meta">{meta}</div>
              </div>
              {others.length > 1 && (
                <div class="seg" role="group" aria-label={t("Dossiers")}>
                  {others.map((o) => (
                    <button type="button" key={o.name} aria-pressed={o.name === name} onClick={() => pick(o.name)}>
                      {o.title}
                    </button>
                  ))}
                </div>
              )}
              {host.revealSession && (
                <button type="button" class="pill" onClick={() => void host.revealSession!(id, `research/${name}`)}>
                  {t("Show in Finder")}
                </button>
              )}
              <button type="button" class="pill" onClick={exportPdf}>
                {t("Export PDF")}
              </button>
            </header>
            <div class="dossier-body" ref={body}>
              <div class="dossier-wrap">
                <article class="dossier-article">
                  <div class="dossier-question">
                    <b>{t("Question:")}</b> {dossier.question}
                  </div>
                  <div class="prose report-prose" dangerouslySetInnerHTML={{ __html: html }} />
                </article>
                <aside class="dossier-rail">
                  {toc.length > 1 && (
                    <nav class="rail-card" aria-label={t("Contents")}>
                      <div class="rail-label">{t("Contents")}</div>
                      <ol class="rail-toc">
                        {toc.map((item) => (
                          <li key={item.id}>
                            <a href={`#${item.id}`} onClick={go(item.id)} aria-current={active === item.id ? "location" : undefined}>
                              {item.title}
                            </a>
                          </li>
                        ))}
                      </ol>
                    </nav>
                  )}
                  {dossier.sourceList.length > 0 && (
                    <section class="rail-card">
                      <div class="rail-label">
                        {t("Sources")} · {dossier.sourceList.length}
                      </div>
                      <ol class="dossier-sources">{dossier.sourceList.slice(0, SHOWN_SOURCES).map(sourceItem)}</ol>
                      {dossier.sourceList.length > SHOWN_SOURCES && (
                        <Fold open={allSources}>
                          <ol class="dossier-sources">{dossier.sourceList.slice(SHOWN_SOURCES).map((s, i) => sourceItem(s, i + SHOWN_SOURCES))}</ol>
                        </Fold>
                      )}
                      {dossier.sourceList.length > SHOWN_SOURCES && (
                        <button type="button" class="rail-link link-btn" onClick={() => setAllSources(!allSources)}>
                          {allSources ? t("Show fewer") : t("{n} more →", { n: dossier.sourceList.length - SHOWN_SOURCES })}
                        </button>
                      )}
                    </section>
                  )}
                  {dossier.research.total > 0 && <ResearchCard research={dossier.research} />}
                </aside>
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
