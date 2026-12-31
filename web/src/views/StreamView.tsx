import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { Fragment, type ComponentChildren } from "preact";
import { renderMarkdown } from "../markdown";
import { formatDuration, lineupLine, MODERATOR_COLOR, providerLine, seatColor, seatTitle, type Answer, type DossierItem, type FollowUpItem, type SessionView } from "../model";
import { type SessionSeat } from "../seats";
import { href } from "../router";
import type { SessionDetail } from "../types";
import { Icon } from "./icons";
import { ModelChoice } from "./ModelChoice";
import { SeatAvatar } from "./SeatAvatar";
import { shortError } from "../errors";
import { reportLead, reportMarkdown } from "../reportHtml";
import { t, tn } from "../i18n";

interface Props {
  id: string;
  tab: "stream" | "report" | "map";
  detail: SessionDetail;
  view: SessionView;
  running: boolean;
  /** Narrow chat beside the report pane: long answers fold. */
  compact: boolean;
  stanceTitles: Record<string, string>;
  /** The context phase (librarians, review), shown under the question. */
  before?: ComponentChildren;
  /** The consilium has not begun: it waits for the librarians or the person. */
  waiting?: boolean;
  /** Continue an interrupted consilium; absent where it cannot. */
  onResume?: () => void;
  resuming?: boolean;
  resumeError?: string | null;
  /** Sends a question that got no answer again. */
  onAskAgain?: (f: FollowUpItem) => void;
  /** Opens the field for a "what if" branch after this round; absent while there is nothing to branch from. */
  onBranch?: (afterRound: number) => void;
  /** The round picked in that field, while it is open. */
  branchFrom?: number;
}

export const roundTitle = (round: number) => (round === 0 ? t("Round 1 · independent positions") : t("Round {n} · critique", { n: round + 1 }));

export function StreamView({ id, tab, detail, view, running, compact, stanceTitles, before, waiting, onResume, resuming, resumeError, onAskAgain, onBranch, branchFrom }: Props) {
  const lastRound = detail.analysis.rounds.at(-1) ?? -1;
  const seatById = new Map(view.seats.map((s) => [s.id, s]));
  const scroller = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);
  const settling = useRef(false);
  const born = useRef(performance.now());
  // Messages that came while another tab was open.
  useLayoutEffect(() => {
    if (tab === "stream" && atBottom.current) scroller.current!.scrollTop = scroller.current!.scrollHeight;
  }, [tab]);
  const toEnd = () => {
    const el = scroller.current;
    if (!el) return;
    const left = el.scrollHeight - el.scrollTop - el.clientHeight;
    if (left < 2) return;
    // Just opened: it starts at the end instead of travelling there.
    if (performance.now() - born.current < 1000) return void (el.scrollTop = el.scrollHeight);
    settling.current = true;
    if (left > 3 * el.clientHeight) el.scrollTop = el.scrollHeight - 2 * el.clientHeight;
    el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
  };
  const letGo = () => (settling.current = false);
  const name = (seatId: string) => {
    const s = seatById.get(seatId);
    return s ? seatTitle(s, stanceTitles) : seatId === "moderator" ? t("Moderator") : seatId;
  };

  // Start at the latest message; then follow new ones only while the reader is at the bottom.
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
    // The column's width animates here, and its messages take their real height along the way.
    const watch = new ResizeObserver(() => atBottom.current && el.scrollTo({ top: el.scrollHeight }));
    watch.observe(el.firstElementChild!);
    const timer = setTimeout(() => watch.disconnect(), 1000);
    return () => {
      clearTimeout(timer);
      watch.disconnect();
    };
  }, [compact]);
  useEffect(() => {
    if (atBottom.current) toEnd();
  }, [view.timeline.length, view.modelQuestions.size, view.thinking.size, view.synthesizing, running, view.context?.phase, view.context?.spaces.map((l) => l.stage).join()]);

  // The field below grows and shrinks with its mode; whoever was at the end stays there.
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const watch = new ResizeObserver(() => atBottom.current && el.scrollTo({ top: el.scrollHeight }));
    watch.observe(el);
    return () => watch.disconnect();
  }, []);

  // A new question always comes into view; its answer only while the reader is at the bottom.
  const asked = view.followUps.length;
  const lastAsk = view.followUps.at(-1)?.state;
  useEffect(() => {
    if (asked) toEnd();
  }, [asked]);
  useEffect(() => {
    if (atBottom.current) toEnd();
  }, [lastAsk]);

  const report = reportMarkdown(detail, view);
  const sections = report ? (report.match(/^##\s/gm) ?? []).length : 0;
  const finals = view.seats.map((s) => [...(view.positions.get(s.id)?.entries() ?? [])].sort(([a], [b]) => b - a)[0]?.[1]).filter((p) => p);
  const avg = finals.length ? Math.round((finals.reduce((t, p) => t + p!.confidence, 0) / finals.length) * 100) : null;
  const changes = view.timeline.filter((i) => i.kind === "answer" && i.round > 0 && i.position?.changes && i.position.changes !== "none").length;
  const roundsDone = new Set(view.timeline.filter((i) => i.kind === "round").map((i) => i.round)).size;
  const branchButton = (afterRound: number) =>
    onBranch && detail.analysis.rounds.includes(afterRound) ? (
      <button type="button" class="ask-btn branch-btn" aria-pressed={branchFrom === afterRound} onClick={() => onBranch(afterRound)}>
        <Icon name="branch" size={14} stroke={2} />
        {t("Branch after round {n}", { n: afterRound + 1 })}
      </button>
    ) : null;
  const materials = detail.materials.map((m) => m.name.replace(/^materials\//, ""));

  return (
    <div
      class="chat-scroll"
      ref={scroller}
      onScroll={(e) => {
        const el = e.currentTarget as HTMLDivElement;
        const left = el.scrollHeight - el.scrollTop - el.clientHeight;
        if (left < 2) letGo();
        atBottom.current = settling.current || left < 160;
      }}
      // Messages get their real height only near the screen, so the end can move away during the scroll.
      onScrollEnd={(e) => settling.current && (e.currentTarget as HTMLDivElement).scrollTo({ top: e.currentTarget.scrollHeight })}
      onWheel={letGo}
      onTouchStart={letGo}
      onPointerDown={letGo}
      onKeyDown={(e) => (settling.current = e.key === "End" || (e.metaKey && e.key === "ArrowDown"))}
    >
      <div class="chat-col" aria-live="polite" aria-busy={running}>
        <div class="user-msg enter">
          <div class="bubble-user">{detail.question}</div>
          {materials.length > 0 && (
            <div class="att">
              {materials.slice(0, 6).map((m) => (
                <span key={m} class={m.startsWith("project") ? "project" : undefined} title={m}>
                  {m}
                </span>
              ))}
              {materials.length > 6 && <span>{t("{n} more", { n: materials.length - 6 })}</span>}
            </div>
          )}
        </div>

        {before}

        {view.timeline.length === 0 && running && (
          <div class="typing enter">
            <span class="dots">
              <i />
              <i />
              <i />
            </span>
            {t("Agents are starting…")}
          </div>
        )}

        {view.timeline.map((item) => {
          switch (item.kind) {
            case "research":
              return (
                <Fragment key={item.seq}>
                    <RoundMark seats={view.seats}>{t("Deep Research · before round 1")}</RoundMark>
                    {running && view.currentRound < 0 && view.research && <ResearchCards view={view} name={name} limitMin={Math.round((detail.panel.research_timeout ?? 1500) / 60)} />}
                </Fragment>
              );
            case "dossier": {
              if (!item.ok)
                return (
                  <div class="system-note bad enter" key={item.seq}>
                    {t("{name} has no dossier: {reason}. It goes on without one.", { name: name(item.seat), reason: shortError(item.error ?? "", t) })}
                  </div>
                );
              return <DossierMsg key={item.seq} d={item} seat={seatById.get(item.seat)} title={name(item.seat)} compact={compact} />;
            }
            case "round":
              return (
                <RoundMark key={item.seq} seats={view.seats} waiting={running && item.round === view.currentRound ? (s) => !view.answersBySeat.get(s.id)?.some((a) => a.round === item.round) : undefined} extra={item.round > 0 ? branchButton(item.round - 1) : null}>
                  {roundTitle(item.round)}
                </RoundMark>
              );
            case "answer": {
              const prev = (view.answersBySeat.get(item.seat) ?? []).filter((a) => a.round < item.round).at(-1);
              return <AnswerMsg key={item.seq} a={item} prev={prev} seat={seatById.get(item.seat)} title={name(item.seat)} compact={compact} />;
            }
            case "note":
              return (
                <div class="user-msg enter" key={item.seq}>
                  <span class="note-kicker">{item.toModerator ? t("Your note for the moderator") : detail.parent?.note && item.round === detail.parent.afterRound + 1 ? t("New condition of this branch") : t("Your note before round {n}", { n: item.round + 1 })}</span>
                  <div class="bubble-user">{item.text}</div>
                </div>
              );
            case "check":
              return (
                <div class="system-note enter" key={item.seq}>
                  {item.cont ? t("Moderator after round {n}: we continue.", { n: item.round + 1 }) : t("Moderator after round {n}: we stop the discussion.", { n: item.round + 1 })} {item.reason}
                </div>
              );
            case "dropped":
              return (
                <div class="system-note bad enter" key={item.seq}>
                  {t("{name} drops out: {reason}", { name: name(item.seat), reason: shortError(item.reason, t) })}
                </div>
              );
            case "retry":
              return (
                <div class="system-note enter" key={item.seq}>
                  {t("{name}: retry {n} ({reason})", { name: name(item.seat), n: item.attempt, reason: shortError(item.reason, t) })}
                </div>
              );
            case "replaced":
              return (
                <div class="system-note enter" key={item.seq}>
                  {t("{name} goes on with another model: {model}", { name: name(item.seat), model: providerLine(item.to.provider, item.to.model) })}
                </div>
              );
            case "kept":
              return running ? (
                <div class="system-note enter" key={item.seq}>
                  {t("{name}: no other model was chosen", { name: name(item.seat) })}
                </div>
              ) : null;
            case "stopped":
              return (
                <div class="system-note enter" key={item.seq}>
                  {item.summarize ? t("You stopped the consilium. The moderator will summarize the answers that came in.") : t("You stopped the consilium.")}
                </div>
              );
            case "resumed":
              return (
                <RoundMark key={item.seq} seats={view.seats}>
                  {t("Continued after the interruption")}
                </RoundMark>
              );
            case "branched":
              return (
                <Fragment key={item.seq}>
                <div class="round-sep branched enter">
                  <span class="round-pill">
                    <Icon name="branch" size={14} stroke={2} />
                    {t("Branch from round {n}", { n: item.afterRound + 1 })}
                  </span>
                  {detail.parent && <a href={href({ page: "session", id: detail.parent.id, tab: "stream" })}>{t("Main branch")}</a>}
                </div>
                {detail.parent?.lineup && <div class="system-note enter">{lineupLine(detail.parent.lineup, view)}</div>}
                </Fragment>
              );
            case "synthesis":
              return running ? (
                <RoundMark key={item.seq} seats={view.seats}>
                  {t("Summary")}
                </RoundMark>
              ) : null;
          }
        })}

        {[...view.thinking].filter(([, th]) => th.round >= 0).map(([seatId, th]) => {
          const seat = seatById.get(seatId);
          return (
            <TypingCard key={`t-${seatId}`} avatar={<SeatAvatar role={seat?.role ?? {}} color={seat?.color} size={38} busy />} color={seatColor(seat?.color ?? 0)} title={name(seatId)} model={seat && providerLine(seat.provider, seat.usedModel ?? seat.model)} tool={th.tool}>
              {th.round < 0 ? t("researching") : t("thinking")}
            </TypingCard>
          );
        })}
        {running && [...view.modelQuestions.values()].map((q) => <ModelChoice key={q.seq} id={id} question={q} title={name(q.seat)} moderator={q.seat === "moderator"} />)}
        {view.synthesizing && !view.modelQuestions.has("moderator") && (
          <TypingCard avatar={<SeatAvatar role="moderator" size={38} busy />} color={MODERATOR_COLOR} title={t("Moderator")} model={view.moderator && providerLine(view.moderator.provider, view.moderator.usedModel ?? view.moderator.model)}>
            {t("writing the summary")}
          </TypingCard>
        )}
        {detail.resumable && !running && (
          <div class="system-note resume-note enter">
            <span>
              {lastRound < 0
                ? t("The consilium was interrupted before the first answers.")
                : lastRound === 0
                  ? t("The consilium was interrupted after the opening round.")
                  : t("The consilium was interrupted after critique round {n}.", { n: lastRound })}{" "}
              {t("It can continue from there: each participant picks up its own session, or gets its latest position back in a new one.")}
            </span>
            {onResume && (
              <button type="button" class="btn primary small" onClick={onResume} disabled={resuming}>
                {resuming ? t("Continuing…") : t("Continue")}
              </button>
            )}
            {resumeError && <span class="error">{t("Could not continue: {error}", { error: resumeError })}</span>}
          </div>
        )}
        {view.failed && <div class="system-note bad enter">{t("The session ended with an error: {error}", { error: shortError(t(view.failed), t) })}</div>}

        {!running && report && (
          <RoundMark seats={view.seats} extra={branchButton(lastRound)}>
            {t("Summary")}
          </RoundMark>
        )}
        {!running && report && (
          <div class="msg enter" style="--seat:var(--green)">
            <SeatAvatar role="moderator" size={38} />
            <div class="msg-body" style="gap:8px">
              <div class="msg-meta">
                <b>{t("Moderator")}</b>
                {view.moderator && <span>{providerLine(view.moderator.provider, view.moderator.usedModel ?? view.moderator.model)}</span>}
              </div>
              <div class="msg-text">{reportLead(report, !!detail.parent || !!detail.series)}</div>
            </div>
          </div>
        )}
        {!running && report && (
          <div class="result-cards enter">
              <a class="result-card" href={href({ page: "session", id, tab: "report" })} aria-current={tab === "report" ? "page" : undefined}>
                <span class="ico">
                  <Icon name="report" />
                </span>
                <span class="grow">
                  <b>{t("Consilium report")}</b>
                  <span>{[sections ? tn(sections, "{n} section", "{n} sections") : t("moderator's summary"), avg !== null ? t("confidence {p}%", { p: avg }) : ""].filter(Boolean).join(" · ")}</span>
                </span>
                <Icon name="chevronRight" size={14} stroke={2} />
              </a>
              <a class="result-card" href={href({ page: "session", id, tab: "map" })} aria-current={tab === "map" ? "page" : undefined}>
                <span class="ico">
                  <Icon name="map" />
                </span>
                <span class="grow">
                  <b>{t("Positions map")}</b>
                  <span>{`${tn(roundsDone, "{n} round", "{n} rounds")} · ${tn(changes, "{n} position change", "{n} position changes")}`}</span>
                </span>
                <Icon name="chevronRight" size={14} stroke={2} />
              </a>
          </div>
        )}
        {!running && !waiting && !report && !view.failed && !detail.resumable && detail.status !== "running" && detail.status !== "stopped" && <div class="system-note bad enter">{t("The moderator did not write a summary. The participants' positions are kept above.")}</div>}
        {!running && !waiting && !report && !view.failed && detail.status === "stopped" && <div class="system-note enter">{t("The consilium was stopped without a summary. The answers that came in are kept above.")}</div>}

        {asked > 0 && <RoundMark seats={view.seats}>{t("Clarifications")}</RoundMark>}
        {view.followUps.map((f) => (
          <FollowUpMsg key={f.id} f={f} view={view} title={f.seat === "moderator" ? t("Moderator") : name(f.seat)} compact={compact} onAgain={view.followUps.at(-1) === f ? onAskAgain : undefined} />
        ))}
      </div>
    </div>
  );
}

/** A round's name on the line between messages, with the table's colours: hollow for who has not answered yet. */
function RoundMark({ seats, waiting, extra, children }: { seats: SessionSeat[]; waiting?: (s: SessionSeat) => boolean; extra?: ComponentChildren; children: ComponentChildren }) {
  return (
    <div class="round-sep enter">
      <span class="round-pill">
        <span class="round-dots" aria-hidden="true">
          {seats.map((s) => (
            <i key={s.id} class={waiting?.(s) ? "hollow" : undefined} style={`--seat:${seatColor(s.color)}`} />
          ))}
        </span>
        {children}
      </span>
      {extra}
    </div>
  );
}

/** Whoever is thinking now, as the message to come. */
function TypingCard({ avatar, color, title, model, tool, children }: { avatar: ComponentChildren; color: string; title: string; model?: string; tool?: string; children: ComponentChildren }) {
  return (
    <div class="typing-card enter" style={`--seat:${color}`}>
      {avatar}
      <div class="col-text grow">
        <span class="msg-meta">
          <b>{title}</b>
          {model && <span>{model}</span>}
        </span>
        <span class="typing-now">
          {tool && <Icon name="search" size={14} stroke={2} />}
          <span class="one-line">{tool ?? children}</span>
          <span class="dots" style={`--c:${color}`} aria-hidden="true">
            <i />
            <i />
            <i />
          </span>
        </span>
      </div>
    </div>
  );
}

/** A question asked after the report and its answer. */
function FollowUpMsg({ f, view, title, compact, onAgain }: { f: FollowUpItem; view: SessionView; title: string; compact: boolean; onAgain?: (f: FollowUpItem) => void }) {
  const seat = view.seats.find((s) => s.id === f.seat);
  const color = seat ? seatColor(seat.color) : MODERATOR_COLOR;
  const who = seat ?? view.moderator;
  const avatar = <SeatAvatar role={seat?.role ?? "moderator"} color={seat?.color} size={38} busy={f.state === "answering"} />;
  return (
    <>
      <div class="user-msg enter">
        <span class="note-kicker ask-kicker">
          <i class="seat-dot" style={`background:${color}`} />
          {t("Your question · {name}", { name: title })}
        </span>
        <div class="bubble-user">{f.question}</div>
      </div>
      {f.state === "answering" && (
        <TypingCard avatar={avatar} color={color} title={title} model={who && providerLine(who.provider, who.usedModel ?? who.model)} tool={f.tool}>
          {t("thinking")}
        </TypingCard>
      )}
      {f.state === "answered" && (
        <div class="msg enter" style={`--seat:${color}`}>
          {avatar}
          <div class="msg-body">
            <div class="msg-meta">
              <b>{title}</b>
              {who && !compact && <span>{providerLine(who.provider, who.usedModel ?? who.model)}</span>}
              <span>
                {t("clarification")} · {formatDuration(f.durationMs ?? 0)}
              </span>
            </div>
            <div class="msg-text">
              <div class="prose" dangerouslySetInnerHTML={{ __html: renderMarkdown(f.text ?? "") }} />
            </div>
          </div>
        </div>
      )}
      {f.state === "failed" && (
        <div class="system-note bad resume-note enter">
          <span>{t("{name} did not answer: {error}", { name: title, error: shortError(t(f.error ?? ""), t) })}</span>
          {onAgain && (
            <button type="button" class="btn ghost small" onClick={() => onAgain(f)}>
              {t("Ask again")}
            </button>
          )}
        </div>
      )}
    </>
  );
}

function AnswerMsg({ a, prev, seat, title, compact }: { a: Answer; prev?: Answer; seat?: SessionSeat; title: string; compact: boolean }) {
  const [open, setOpen] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const p = a.position;
  const before = prev?.position?.confidence;
  const conf = p ? Math.round(p.confidence * 100) : null;
  const delta = before !== undefined && p ? Math.round(p.confidence * 100) - Math.round(before * 100) : 0;
  const hasDetails = !!p && (p.arguments.length > 0 || p.sources.length > 0 || (!!p.changes && p.changes !== "none"));
  const folded = compact && !expanded;
  return (
    <div class={`msg enter${folded ? " collapsed" : ""}`} style={`--seat:${seatColor(seat?.color ?? 0)}`}>
      <SeatAvatar role={seat?.role ?? { title }} color={seat?.color} size={38} ring confidence={p?.confidence} />
      <div class="msg-body">
        <div class="msg-meta">
          <b>{title}</b>
          {seat && <span>{compact ? t("round {n}", { n: a.round + 1 }) : a.by ? providerLine(a.by.provider, a.by.model) : providerLine(seat.provider, seat.usedModel ?? seat.model)}</span>}
          {conf !== null && (
            <span class={`conf${delta <= -5 ? " down" : delta >= 5 ? " up" : ""}`}>
              {t("confidence")} {before !== undefined && Math.abs(delta) >= 1 ? `${Math.round(before * 100)}% → ` : ""}
              {conf}%
            </span>
          )}
          {!compact && <span>{formatDuration(a.durationMs)}</span>}
        </div>
        <div class="msg-text">
          {p && <div class="thesis">{p.thesis}</div>}
          {a.text && <div class="prose" dangerouslySetInnerHTML={{ __html: renderMarkdown(a.text) }} />}
        </div>
        {compact && (
          <button type="button" class="msg-more" onClick={() => setExpanded(!expanded)}>
            {expanded ? t("Collapse") : t("Show in full")}
          </button>
        )}
        {hasDetails && !folded && (
          <>
            <button type="button" class="msg-more" aria-expanded={open} onClick={() => setOpen(!open)}>
              {open ? t("Hide") : `${t("Arguments")}${p!.sources.length ? `, ${t("sources ({n})", { n: p!.sources.length })}` : ""}${p!.changes && p!.changes !== "none" ? `, ${t("what changed")}` : ""}`}
              <span style={`display:flex;transition:transform var(--fast);${open ? "transform:rotate(90deg)" : ""}`}>
                <Icon name="chevronRight" size={12} stroke={2} />
              </span>
            </button>
            {open && (
              <div class="msg-details enter">
                {p!.changes && p!.changes !== "none" && <p>{t("What changed:")} {p!.changes}</p>}
                {p!.arguments.length > 0 && (
                  <ul>
                    {p!.arguments.map((x, i) => (
                      <li key={i}>{x}</li>
                    ))}
                  </ul>
                )}
                {p!.sources.length > 0 && <div class="prose sources" dangerouslySetInnerHTML={{ __html: renderMarkdown(p!.sources.map((s) => `- ${s}`).join("\n")) }} />}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}

const RESEARCH_STEPS = ["Splits the question into sub-questions", "Searches and reads the sources", "Writes the dossier"];

/** While the Deep Research phase runs: one card per researching seat, like the librarians' cards. */
function ResearchCards({ view, name, limitMin }: { view: SessionView; name: (id: string) => string; limitMin: number }) {
  const r = view.research!;
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);
  const seatOf = (id: string) => view.seats.find((s) => s.id === id);
  const waiting = view.seats.filter((s) => !r.seats.includes(s.id));
  return (
    <div class="libs enter">
      {r.seats.map((id) => {
        const p = r.progress.get(id) ?? { team: false, tools: 0 };
        const d = r.done.get(id);
        const seat = seatOf(id);
        const step = d ? 3 : p.tools > 0 ? 1 : 0;
        const status = d ? (d.ok ? `${t("dossier ready")} · ${tn(d.sources.length, "{n} source", "{n} sources")}` : t("no dossier")) : t("step {n} of {total}", { n: step + 1, total: 3 });
        return (
          <section class={`lib-card${d?.ok ? " ready" : ""}${d && !d.ok ? " failed" : ""}`} key={id} aria-label={t("Deep Research: {name}", { name: name(id) })}>
            <header>
              <SeatAvatar role={seat?.role ?? {}} color={seat?.color} size={34} busy={!d} />
              <span class="grow col-text">
                <b>{t("Deep Research: {name}", { name: name(id) })}</b>
                <span class="muted">
                  {seat ? providerLine(seat.provider, seat.usedModel ?? seat.model) : ""}
                  {p.team ? ` · ${t("with a team of researchers")}` : ""}
                </span>
              </span>
              <span class={`lib-status${d?.ok ? " ok" : ""}`}>{status}</span>
            </header>
            <div class="lib-bar" aria-hidden="true">
              <div style={`width:${d ? 100 : step === 0 ? 10 : Math.min(85, 30 + p.tools * 3)}%`} class={d && !d.ok ? "bad" : d ? "ok" : ""} />
            </div>
            {d && !d.ok ? (
              <div class="lib-step bad">{shortError(d.error ?? "", t)}</div>
            ) : (
              RESEARCH_STEPS.map((title, n) => {
                const state = n < step ? "done" : n === step ? "now" : "todo";
                const note = n === 1 && p.tools > 0 ? tn(p.tools, "{n} search or read", "{n} searches and reads") : n === 2 && d ? formatDuration(d.durationMs) : "";
                return (
                  <div class={`lib-step ${state}`} key={title}>
                    <span class="mark" aria-hidden="true">
                      {state === "done" ? "✓" : state === "now" ? <span class="live" /> : "○"}
                    </span>
                    <span class="grow one-line" title={n === 1 && state === "now" ? p.lastTool : undefined}>
                      {t(title)}
                      {n === 1 && state === "now" && p.lastTool ? <span class="muted"> · {p.lastTool}</span> : null}
                    </span>
                    <span class="muted">{note}</span>
                  </div>
                );
              })
            )}
          </section>
        );
      })}
      <p class="lib-note">
        {t("They research in parallel, up to {min} min. Then everyone takes a position.", { min: limitMin })} {formatDuration(Math.max(0, now - new Date(r.startedAt).getTime()))}
        {waiting.length > 0 ? ` · ${t("Waiting: {names}", { names: waiting.map((s) => name(s.id)).join(", ") })}` : ""}
      </p>
    </div>
  );
}

/** A Deep Research dossier: the summary first, the full text and sources on demand. */
function DossierMsg({ d, seat, title, compact }: { d: DossierItem; seat?: SessionSeat; title: string; compact: boolean }) {
  const [open, setOpen] = useState(false);
  const [sources, setSources] = useState(false);
  return (
    <div class="msg dossier enter" style={`--seat:${seatColor(seat?.color ?? 0)}`}>
      <SeatAvatar role={seat?.role ?? { title }} color={seat?.color} size={38} />
      <div class="msg-body">
        <div class="msg-meta">
          <b>{title}</b>
          <span class="dossier-tag">{t("Deep Research dossier")}</span>
          {seat && !compact && <span>{providerLine(seat.provider, seat.model)}</span>}
          {!compact && <span>{formatDuration(d.durationMs)}</span>}
        </div>
        <div class="msg-text">
          {d.summary && <div class="thesis">{d.summary}</div>}
          {(open || !d.summary) && <div class="prose" dangerouslySetInnerHTML={{ __html: renderMarkdown(d.text) }} />}
        </div>
        <div class="msg-actions">
        {d.summary && (
          <button type="button" class="msg-more" aria-expanded={open} onClick={() => setOpen(!open)}>
            {open ? t("Hide the dossier") : t("The whole dossier")}
            <span style={`display:flex;transition:transform var(--fast);${open ? "transform:rotate(90deg)" : ""}`}>
              <Icon name="chevronRight" size={12} stroke={2} />
            </span>
          </button>
        )}
        {d.sources.length > 0 && (
          <>
            <button type="button" class="msg-more" aria-expanded={sources} onClick={() => setSources(!sources)}>
              {sources ? t("Hide the sources") : t("sources ({n})", { n: d.sources.length })}
              <span style={`display:flex;transition:transform var(--fast);${sources ? "transform:rotate(90deg)" : ""}`}>
                <Icon name="chevronRight" size={12} stroke={2} />
              </span>
            </button>
          </>
        )}
        </div>
        {sources && (
          <div class="msg-details enter">
            <div class="prose sources" dangerouslySetInnerHTML={{ __html: renderMarkdown(d.sources.map((s) => `- ${s}`).join("\n")) }} />
          </div>
        )}
      </div>
    </div>
  );
}

/** Above the note box while the consilium runs: who answered this round, who writes, who waits. */
export function ProgressRow({ view, startedAt, stanceTitles }: { view: SessionView; startedAt: string; stanceTitles: Record<string, string> }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const dropped = new Set(view.timeline.filter((i) => i.kind === "dropped").map((i) => (i as { seat: string }).seat));
  const round = view.currentRound;
  return (
    <div class="progress-row" aria-label={t("Participants' state")}>
      {view.modelQuestions.has("moderator") && <span class="wait">{t("{name} waits for another model", { name: t("Moderator") })}</span>}
      {view.synthesizing ? (
        !view.modelQuestions.has("moderator") && <span class="busy">{t("The moderator is writing the summary")}</span>
      ) : (
        view.seats.map((s) => {
          const who = seatTitle(s, stanceTitles);
          if (view.modelQuestions.has(s.id)) return <span key={s.id} class="wait">{t("{name} waits for another model", { name: who })}</span>;
          if (dropped.has(s.id)) return <span key={s.id} class="gone">{t("{name} dropped out", { name: who })}</span>;
          if (round < 0 && view.research) {
            if (!view.research.seats.includes(s.id)) return <span key={s.id} class="wait">{t("{name} waits for the research", { name: who })}</span>;
            if (view.research.done.has(s.id)) return <span key={s.id}>✓ {who}</span>;
            return <span key={s.id} class="busy">{t("{name} is researching…", { name: who })}</span>;
          }
          if (view.thinking.has(s.id)) return <span key={s.id} class="busy">{t("{name} is writing…", { name: who })}</span>;
          if ((view.answersBySeat.get(s.id) ?? []).some((a) => a.round === round)) return <span key={s.id}>✓ {who}</span>;
          return (
            <span key={s.id} class="wait">
              {t("{name} is queued", { name: who })}
            </span>
          );
        })
      )}
      <span class="timer">{formatDuration(Math.max(0, now - new Date(startedAt).getTime()))}</span>
    </div>
  );
}

