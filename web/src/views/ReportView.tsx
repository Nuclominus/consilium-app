import type { ComponentChildren } from "preact";
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { renderMarkdown } from "../markdown";
import { chatTitle, formatDate, formatDuration, MODERATOR_COLOR, PROVIDER_NAMES, providerLine, seatColor, seatTitle, type SessionView } from "../model";
import type { LinksReport, SessionDetail, SessionSummary } from "../types";
import { api } from "../api";
import { locale, t, tn } from "../i18n";
import { pt } from "../i18n/presets";
import { normalizeReport } from "../../../src/report/format";
import { href } from "../router";
import { Icon, iconHtml } from "./icons";
import { sessionHref, statusLabel } from "./Sidebar";
import { DossierFactCard, DossierRailCard, dossierRows } from "./Dossiers";

interface Props {
  detail: SessionDetail;
  view: SessionView;
  /** The "what if" branches that start from this session. */
  branches: SessionSummary[];
  running: boolean;
  scenarioTitle?: string;
  stanceTitles: Record<string, string>;
  /** Link to the position map, for the overview rail. */
  mapHref?: string;
  /** Opens the chat with the question field addressed to this seat (or "moderator"); absent while nobody can be asked. */
  onAsk?: (seat: string) => void;
}

/** The moderator's report in the common layout; reports saved before the server enforced it are fixed here. */
export function reportMarkdown(detail: SessionDetail, view: SessionView): string | null {
  const md = view.report ?? detail.report;
  return md ? normalizeReport(md) : null;
}

const LEAD_HEADING = /коротк|short|відповід|answer|вердикт|verdict|висновок|summary|підсум/i;

/** A branch's report opens with what differs from the main one; the short answer comes after it. */
function withoutDifference(md: string): string {
  const heads = [...md.matchAll(/^##\s+(.*)$/gm)];
  return heads[1] && !LEAD_HEADING.test(heads[0]![1]!) ? md.slice(heads[1].index) : md;
}

/** The first paragraph of the short answer, as plain text, for the moderator's message in the chat. */
export function reportLead(md: string, branch = false): string {
  const body = (branch ? withoutDifference(md) : md)
    .split("\n")
    .filter((l) => !/^\s*#{1,6}\s/.test(l))
    .join("\n");
  const blocks = body.split(/\n\s*\n/).map((b) => b.trim()).filter(Boolean);
  const para = blocks.find((b) => !/^(#|\||[-*]\s|\d+\.\s|>)/.test(b)) ?? blocks[0] ?? "";
  const text = para
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/[*_`>#]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return text.length > 360 ? `${text.slice(0, 357).trimEnd()}…` : text;
}

const SOURCES_HEADING = /^\s*(\d+[.)]\s*)?(джерела|sources)(?!\p{L})/iu;

/** Report HTML with the short-answer section framed, as in the mockup, and without the moderator's
 * Sources section when the "Sources and context" card shows the same list. */
interface SeatInfo {
  id: string;
  /** The person can ask this participant a question. */
  ask: boolean;
  title: string;
  /** "A", "B": how the moderator refers to the participant. */
  label: string;
  color: string;
  confidence: number | null;
}

interface TocItem {
  id: string;
  title: string;
}

const POSITIONS_HEADING = /позиці|position/i;

/** The elements between a heading and the next heading of the same or a higher level. */
function sectionOf(head: Element): Element[] {
  const level = Number(head.tagName[1]);
  const out: Element[] = [];
  let next = head.nextElementSibling;
  while (next && !(/^H[1-6]$/.test(next.tagName) && Number(next.tagName[1]) <= level)) {
    out.push(next);
    next = next.nextElementSibling;
  }
  return out;
}

const PARTICIPANT_PATTERN = /^(учасни|participant)/i;
const LETTER_PATTERN = /^(?:Учасни\p{L}*|Participant)\s+([A-Z])(?!\p{L})|\(([A-Z])\)/u;
/** "Participant A (Analyst), confidence 0.7" -> "Participant A (Analyst)": the card shows the confidence itself. */
const CONFIDENCE_PATTERN = /[\s,;:—–-]*(впевненість|confidence)(?![\p{L}]).*$/iu;

/** A participant's block in the positions section: a paragraph or list item that opens with a bold name. */
function boldLead(el: Element): Element | null {
  if (el.tagName !== "P" && el.tagName !== "LI") return null;
  const first = [...el.childNodes].find((n) => !(n.nodeType === 3 && !n.textContent?.trim()));
  return first instanceof Element && (first.tagName === "STRONG" || first.tagName === "B") ? first : null;
}

/** Positions of the participants become one card per participant, side by side on a wide pane.
 * A card starts at a paragraph that opens with a participant's name in bold ("**Analyst (A).** text")
 * and takes everything up to the next one: moderators often add lists and paragraphs under a name.
 * Anything before the first name stays as prose. */
function positionCards(head: Element, seats: SeatInfo[], namesOnly = false): boolean {
  const body = sectionOf(head);
  const list = body.length === 1 && /^(UL|OL)$/.test(body[0]!.tagName) ? [...body[0]!.children] : body;
  // The letter in "Participant A" or "(A)" is exact; otherwise the longest title wins ("Risk analyst" over "Analyst").
  const seatOf = (name: string) => {
    const m = LETTER_PATTERN.exec(name);
    return (
      seats.find((x) => m && x.label === (m[1] ?? m[2])) ??
      seats.filter((x) => x.title && name.toLowerCase().includes(x.title.toLowerCase())).sort((a, b) => b.title.length - a.title.length)[0]
    );
  };
  const nameOf = (el: Element) => (boldLead(el)?.textContent ?? "").trim();
  const named = list.filter((el) => {
    const name = nameOf(el);
    return !!name && (!!seatOf(name) || PARTICIPANT_PATTERN.test(name));
  });
  // Without known names, only a section made entirely of bold-led paragraphs counts.
  const starts = named.length >= 2 ? named : !namesOnly && list.every((el) => boldLead(el)) ? list : [];
  if (starts.length < 2) return false;
  // Items of a whole-section list are all moved into cards, so the list must open with a name.
  if (list !== body && starts[0] !== list[0]) return false;
  const grid = document.createElement("div");
  grid.className = "pos-grid";
  let text: HTMLDivElement | null = null;
  const used: Element[] = [];
  for (const el of list) {
    if (!starts.includes(el)) {
      if (!text) continue;
      text.append(el.cloneNode(true));
      used.push(el);
      continue;
    }
    const strong = boldLead(el)!;
    const name = (strong.textContent ?? "").trim().replace(/[.:\s]+$/, "").replace(CONFIDENCE_PATTERN, "").replace(/[.:,\s]+$/, "");
    const seat = seatOf(name);
    strong.remove();
    const card = document.createElement("div");
    card.className = "pos-card";
    if (seat) card.style.setProperty("--seat", seat.color);
    const top = document.createElement("div");
    top.className = "pos-head";
    const dot = document.createElement("i");
    dot.className = "seat-dot";
    dot.style.background = seat?.color ?? "var(--muted)";
    const title = document.createElement("b");
    title.textContent = name;
    top.append(dot, title);
    if (seat?.confidence != null) {
      const conf = document.createElement("span");
      conf.className = "conf";
      conf.textContent = `${Math.round(seat.confidence * 100)}%`;
      top.append(conf);
    }
    text = document.createElement("div");
    text.className = "pos-text";
    const lead = document.createElement("p");
    lead.innerHTML = el.innerHTML.replace(/^\s*[—–:.,-]?\s*/, "");
    text.append(lead);
    card.append(top, text);
    if (seat?.ask) {
      const ask = document.createElement("button");
      ask.type = "button";
      ask.className = "ask-btn";
      ask.dataset.ask = seat.id;
      ask.setAttribute("aria-label", t("Ask: {name}", { name: seat.title }));
      ask.innerHTML = iconHtml("followUp", 15);
      ask.append(t("Ask"));
      card.append(ask);
    }
    grid.append(card);
    used.push(el);
  }
  const anchor = used[0]!;
  // A whole-section list is replaced as one; otherwise the grid takes the first card's place.
  if (list !== body) {
    body[0]!.replaceWith(grid);
    return true;
  }
  anchor.before(grid);
  used.forEach((el) => el.remove());
  return true;
}

/** "[A, C]" at the end of a list item: the participants who raised that open question. */
const ASKED_BY = /\s*\[\s*([A-Z](?:\s*,\s*[A-Z])*)\s*\]\s*$/;

/**
 * Open questions the moderator merged and tagged with their authors ("... ? [A, C]", see
 * REPORT_FORMAT_RULES): the tag becomes the participants' coloured dots. Returns how many items
 * were tagged; when there are any, the participants' own question list would only repeat them.
 */
function askedByDots(root: DocumentFragment, seats: SeatInfo[]): number {
  let n = 0;
  // Only the last section holds what remains open; a bracketed letter elsewhere is something else.
  const lastHead = [...root.children].filter((el) => el.tagName === "H2").at(-1);
  const items = [...root.querySelectorAll("li")].filter((li) => !lastHead || lastHead.compareDocumentPosition(li) & Node.DOCUMENT_POSITION_FOLLOWING);
  for (const li of items) {
    const last = [...li.childNodes].reverse().find((c) => c.nodeType !== Node.TEXT_NODE || c.textContent?.trim());
    if (!last || last.nodeType !== Node.TEXT_NODE) continue;
    const m = ASKED_BY.exec(last.textContent ?? "");
    if (!m) continue;
    const who = m[1]!.split(",").map((l) => seats.find((s) => s.label === l.trim())).filter((s): s is SeatInfo => !!s);
    if (!who.length) continue;
    last.textContent = (last.textContent ?? "").slice(0, m.index);
    const dots = document.createElement("span");
    dots.className = "seat-dots asked-by";
    dots.title = who.map((s) => s.title).join(", ");
    for (const s of who) {
      const dot = document.createElement("i");
      dot.className = "seat-dot";
      dot.style.background = s.color;
      dots.append(dot);
    }
    li.append(dots);
    n++;
  }
  return n;
}

function reportHtml(md: string, avg: number | null, dropSources: boolean, seats: SeatInfo[], branch: boolean): { html: string; boxed: boolean; toc: TocItem[]; asked: number } {
  const html = renderMarkdown(md, { seats: seats.map((s) => s.title) });
  if (typeof document === "undefined") return { html, boxed: false, toc: [], asked: 0 };
  let boxed = false;
  const tpl = document.createElement("template");
  tpl.innerHTML = html;
  const root = tpl.content;
  const first = [...root.children].find((el) => /^H[1-3]$/.test(el.tagName));
  // A leading H1 that only repeats the question adds nothing under our own title.
  if (first?.tagName === "H1" && !LEAD_HEADING.test(first.textContent ?? "")) first.remove();
  if (dropSources) {
    const src = [...root.children].find((el) => /^H[1-6]$/.test(el.tagName) && SOURCES_HEADING.test(el.textContent ?? ""));
    if (src) {
      const level = Number(src.tagName[1]);
      let next = src.nextElementSibling;
      while (next && !(/^H[1-6]$/.test(next.tagName) && Number(next.tagName[1]) <= level)) {
        const cur = next;
        next = next.nextElementSibling;
        cur.remove();
      }
      src.remove();
    }
  }
  let head = [...root.children].find((el) => /^H[1-3]$/.test(el.tagName));
  if (branch && head && !LEAD_HEADING.test(head.textContent ?? "")) {
    const difference = sectionOf(head);
    for (const el of difference) (el.tagName === "TABLE" ? el : el.querySelector("table"))?.classList.add("diff-table");
    head = [...root.children].slice([...root.children].indexOf(difference.at(-1) ?? head) + 1).find((el) => /^H[1-3]$/.test(el.tagName));
  }
  if (head && LEAD_HEADING.test(head.textContent ?? "")) {
    const box = document.createElement("section");
    box.className = "lead-box";
    const level = Number(head.tagName[1]);
    head.replaceWith(box);
    const label = document.createElement("div");
    label.className = "lead-label";
    label.textContent = head.textContent ?? "";
    box.append(label);
    let next = box.nextElementSibling;
    while (next && !(/^H[1-6]$/.test(next.tagName) && Number(next.tagName[1]) <= level)) {
      const cur = next;
      next = next.nextElementSibling;
      box.append(cur);
    }
    if (avg !== null) {
      // The panel's final confidence sits in the answer box, as in the mockup.
      const bar = document.createElement("div");
      bar.className = "conf-bar";
      const label = document.createElement("span");
      label.textContent = t("Participants' average final confidence");
      const meter = document.createElement("span");
      meter.className = "meter";
      const fill = document.createElement("div");
      fill.style.width = `${avg}%`;
      fill.style.background = "var(--green)";
      meter.append(fill);
      const val = document.createElement("b");
      val.textContent = `${avg}%`;
      bar.append(label, meter, val);
      box.append(bar);
    }
    boxed = true;
  }
  // Top-level sections, for the contents in the overview rail.
  const heads = [...root.children].filter((el) => /^H[1-6]$/.test(el.tagName));
  const top = heads.length ? Math.min(...heads.map((h) => Number(h.tagName[1]))) : 0;
  const leadLevel = boxed && head ? Number(head.tagName[1]) : 0;
  const level = leadLevel && (!top || leadLevel <= top) ? leadLevel : top;
  const toc: TocItem[] = [];
  for (const el of root.children) {
    const isLead = el.classList.contains("lead-box");
    if (!isLead && !(/^H[1-6]$/.test(el.tagName) && Number(el.tagName[1]) === level)) continue;
    const title = (isLead ? el.querySelector(".lead-label")?.textContent : el.textContent)?.trim() ?? "";
    if (!title) continue;
    el.id = `report-sec-${toc.length}`;
    toc.push({ id: el.id, title });
  }
  const pos = heads.find((el) => el.parentNode === root && !LEAD_HEADING.test(el.textContent ?? "") && POSITIONS_HEADING.test(el.textContent ?? ""));
  // The section is found by its name, or else as the first one written as paragraphs led by the
  // participants' names: a scenario or a moderator may call it differently.
  if (!(pos && positionCards(pos, seats))) {
    for (const h of heads) if (h.parentNode === root && h !== pos && positionCards(h, seats, true)) break;
  }
  const asked = askedByDots(root, seats);
  const div = document.createElement("div");
  div.append(root);
  return { html: div.innerHTML, boxed, toc, asked };
}

export function ReportView({ detail, view, branches, running, scenarioTitle, stanceTitles, mapHref, onAsk }: Props) {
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
    <div class="report enter">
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

      <ReportFacts detail={detail} view={view} stanceTitles={stanceTitles} totalMs={totalMs} questions={questions} dossiers={<DossierFactCard id={detail.id} rows={dossiers} />} onAsk={onAsk} />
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
function ReportRail({ detail, view, stanceTitles, toc, avg, totalMs, questions, files, cited, mapHref, dossiers }: RailProps) {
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
}

interface Cite {
  text: string;
  seats: number[];
}

const Dot = ({ color }: { color: string }) => <i class="seat-dot" style={`background:${color}`} />;

const SHOWN_QUESTIONS = 4;
/** Pack files and links shown in "Sources and context" before "More". */
const SHOWN_SOURCES = 5;

/** Every source the participants cited in any round, deduplicated, with the seats (by index) that cited it. */
function citedSources(view: SessionView): Cite[] {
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
function openQuestions(view: SessionView): [string, number[]][] {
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
function contextFiles(detail: SessionDetail, view: SessionView) {
  const cites = citedSources(view);
  const files = detail.materials.map((m) => {
    const path = materialPath(m.name);
    const hits = cites.filter((c) => c.text.includes(path));
    return { name: m.name, path, source: m.source, seats: [...new Set(hits.flatMap((c) => c.seats))].sort((a, b) => a - b), count: hits.length };
  });
  const external = cites.filter((c) => !detail.materials.some((m) => c.text.includes(materialPath(m.name))));
  return { files, external };
}

/** Content that folds open and closed by animating its height and fade; always open in print. */
const BRANCHES_SHOWN = 3;

/** The way from a report to the reports of its branches. */
function BranchList({ branches }: { branches: SessionSummary[] }) {
  const [all, setAll] = useState(false);
  const item = (s: SessionSummary) => (
    <a key={s.id} class="branch-item" href={sessionHref(s)} title={s.parent!.note}>
      <span class="grow one-line">{chatTitle(s)}</span>
      <span class="branch-meta">{[t("after round {n}", { n: s.parent!.afterRound + 1 }), statusLabel(s.status)].filter(Boolean).join(" · ")}</span>
      <Icon name="chevronRight" size={16} />
    </a>
  );
  return (
    <nav class="branch-list enter" aria-label={t("Branches of this chat")}>
      <div class="branch-list-head">
        <Icon name="branch" size={16} stroke={2} />
        <span class="grow">{t("Branches of this chat")}</span>
        <span class="branch-meta">{branches.length}</span>
      </div>
      {branches.slice(0, BRANCHES_SHOWN).map(item)}
      {branches.length > BRANCHES_SHOWN && (
        <>
          <Fold open={all}>{branches.slice(BRANCHES_SHOWN).map(item)}</Fold>
          <button type="button" class="show-all" aria-expanded={all} onClick={() => setAll(!all)}>
            {all ? t("Collapse") : t("Show all · {n}", { n: branches.length })}
          </button>
        </>
      )}
    </nav>
  );
}

export function Fold({ open, children }: { open: boolean; children: ComponentChildren }) {
  return (
    <div class={`fold${open ? " open" : ""}`} aria-hidden={!open} inert={!open}>
      <div class="fold-in">{children}</div>
    </div>
  );
}

function ReportFacts({ detail, view, stanceTitles, totalMs, questions: qList, dossiers, onAsk }: FactsProps) {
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
  const [allQuestions, setAllQuestions] = useState(false);
  const [allSources, setAllSources] = useState(false);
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
                          <Dot key={i} color={seatColor(i)} />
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
                        <Dot key={i} color={seatColor(i)} />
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
            {view.seats.map((s, i) => {
              const answers = view.answersBySeat.get(s.id) ?? [];
              const dropped = detail.dropped.some((d) => d.seat === s.id || d.seat === s.label);
              return (
                <tr key={s.id} class={dropped ? "dropped" : undefined}>
                  <th scope="row">
                    <span class="who">
                      <Dot color={seatColor(i)} />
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
                    <Dot key={i} color={seatColor(i)} />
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

type Tokens = NonNullable<SessionDetail["tokensUsed"]>[number];

/** The usage card's tooltip, also on the usage line under the participants table. */
const usageHint = () => t("Tokens the agents reported over this consilium: fresh input, output, and cache (text the agent had already read, such as its instructions or earlier rounds, which costs much less).");

/** One row per provider that reported tokens, in a stable order. */
function usageRows(detail: SessionDetail): { provider: string; tokens: Tokens }[] {
  const order = ["claude", "gemini", "gpt"];
  const rank = (p: string) => (order.indexOf(p) + 1 || order.length + 1);
  return [...(detail.tokensUsed ?? [])].sort((a, b) => rank(a.provider) - rank(b.provider)).map((tokens) => ({ provider: tokens.provider, tokens }));
}

/** Everything the agent processed: fresh input, cache reads and writes, and output. */
function tokenTotal(x: Tokens): number {
  return x.input + x.output + x.cachedRead + x.cachedWrite;
}

/** The three parts of the token ribbon, in drawing order. */
function tokenParts(x: Tokens): { key: "in" | "out" | "cache"; label: string; n: number }[] {
  return [
    { key: "in", label: t("input"), n: x.input },
    { key: "out", label: t("output"), n: x.output },
    { key: "cache", label: t("cache"), n: x.cachedRead + x.cachedWrite },
  ];
}

/** A bar split into input, output and cache; each part is as wide as its share of the total. */
const TokenBar = ({ tokens, thin }: { tokens: Tokens; thin?: boolean }) => (
  <span class={`token-bar${thin ? " thin" : ""}`} role="img" aria-label={tokenParts(tokens).map((p) => `${p.label} ${compact(p.n)}`).join(", ")}>
    {tokenParts(tokens).map((p) => (p.n > 0 ? <i key={p.key} class={p.key} style={`flex-grow:${p.n}`} title={`${p.label}: ${p.n.toLocaleString(locale())}`} /> : null))}
  </span>
);

/** The rail's usage card: the consilium's total with its split, then a thin bar per agent. */
function UsageCard({ rows }: { rows: { provider: string; tokens: Tokens }[] }) {
  const sum: Tokens = { provider: "", input: 0, output: 0, cachedRead: 0, cachedWrite: 0 };
  for (const { tokens: x } of rows) {
    sum.input += x.input;
    sum.output += x.output;
    sum.cachedRead += x.cachedRead;
    sum.cachedWrite += x.cachedWrite;
  }
  return (
    <section class="rail-card usage-card" title={usageHint()}>
      <div class="rail-label">{t("Usage")}</div>
      <div class="rail-big">
        <b>{compact(tokenTotal(sum))}</b>
        <span>{t("tokens in total")}</span>
      </div>
      <TokenBar tokens={sum} />
      <div class="token-legend">
        {tokenParts(sum).map((p) => (
          <span key={p.key}>
            <i class={p.key} />
            {p.label} <b>{compact(p.n)}</b>
          </span>
        ))}
      </div>
      {rows.length > 1 &&
        rows.map((u) => (
          <div class="usage-row" key={u.provider}>
            <div class="kv">
              <span>{PROVIDER_NAMES[u.provider] ?? u.provider}</span>
              <span>{compact(tokenTotal(u.tokens))}</span>
            </div>
            <TokenBar tokens={u.tokens} thin />
          </div>
        ))}
    </section>
  );
}

/** "412K" in English, the same compact form in the UI language. */
export function compact(n: number): string {
  return n.toLocaleString(locale(), { notation: "compact", maximumFractionDigits: 1 });
}

