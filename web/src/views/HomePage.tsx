import { Skel } from "./Skeleton";
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import type { ComponentChildren, RefObject } from "preact";
import { api } from "../api";
import { host } from "../host";
import { withTransition } from "../motion";
import { chatTitle, initials, PROVIDER_NAMES, providerLine, seatColor } from "../model";
import { href, navigate } from "../router";
import { UnreadableConnections } from "./Onboarding";
import { budgetLabel, SpaceBadge, spaceColor } from "../spaces";
import type { Depth, Meta, MetaPanel, MetaRole, SessionSummary, Space, Usage } from "../types";
import { hotLimits, type HotLimit } from "../limits";
import { defaultSchedule, scheduleLabel, type Schedule } from "../schedule";
import { ScheduleForm } from "./ScheduleForm";
import { ContextChips, dropHandlers, useContextItems } from "./ContextPicker";
import { AppLinks } from "./AppLinks";
import { Icon } from "./icons";
import { Logo } from "./Logo";
import { useMenus } from "./menu";
import { MentionInput, type MentionInputHandle } from "./MentionInput";
import { ModelSelect } from "./ModelSelect";
import { lineupOf, MAX_SEATS, newSeat, RoleEditor, RoleSelect, sameLineup, SeatModelSelect, uniqueId, type LineupSeat } from "./PanelEditor";
import { locale, t, tn } from "../i18n";
import { pt } from "../i18n/presets";

const DEFAULT_PANEL = "expert";

type MenuName = "plus" | "panel" | "scenario" | "repeat";

/** Quick starts under the input line: a ready panel. */
const STARTERS: { label: string; panel: string }[] = [
  { label: "Debate for and against", panel: "debate" },
  { label: "Find the risks", panel: "devils-advocate" },
  { label: "Expert panel", panel: "expert-panel" },
];


/** What the librarians will do, under the input line: one per space, each with its own limit. */
function librarianHint(spaces: Space[]): string {
  if (spaces.length === 1) {
    const s = spaces[0]!;
    const what = s.selection === "librarian" ? t("The librarian will pick files from {name} for the question", { name: s.name }) : t("Keyword search will pick files from {name} for the question", { name: s.name });
    return `${what} · ${t("up to {size}", { size: budgetLabel(s.budgetKb) })}${s.assets ? ` · ${t("images and PDFs separately")}` : ""}`;
  }
  return t("Librarians will pick files from {list}, each with its own limit", { list: spaces.map((s) => `${s.name} (${t("up to {size}", { size: budgetLabel(s.budgetKb) })})`).join(t(" and ")) });
}

export const DEPTHS: { id: Depth; label: string }[] = [
  { id: "fast", label: "Fast" },
  { id: "standard", label: "Standard" },
  { id: "deep", label: "Deep" },
];

/** What a depth changes, under its control: how thorough every turn of every participant is. */
const DEPTH_HINTS: Record<Depth, string> = {
  fast: "every turn: up to ~200 words, at most two searches",
  standard: "every turn: up to ~400 words, key facts checked",
  deep: "every turn: up to ~700 words, several sources per claim",
};

export interface PreviousSession {
  id: string;
  question: string;
  title?: string;
}

/** Chips for earlier sessions whose reports go along as context. */
export function PreviousChips({ items, current, onRemove }: { items: PreviousSession[]; current?: string; onRemove: (id: string) => void }) {
  return (
    <>
      {items.map((p) => (
        <span key={p.id} class="ctx-chip enter" title={p.question}>
          <span class="kind">{t("Session")}</span>
          <span class="label">{p.id === current ? t("this session's report") : chatTitle(p)}</span>
          <button type="button" aria-label={t("Remove session {title}", { title: chatTitle(p) })} onClick={() => onRemove(p.id)}>
            ×
          </button>
        </span>
      ))}
    </>
  );
}

export const roundsLabel = (n: number) => (n === 0 ? t("no critique") : tn(n, "{n} critique round", "{n} critique rounds"));

/** A depth's label in the interface language. */
export const depthLabel = (d: Depth | undefined) => t(DEPTHS.find((x) => x.id === d)?.label ?? "Standard");

/** Three seat dots, like the logo: the panel at a glance. */
export function SeatStack({ count }: { count: number }) {
  return (
    <span class="stack" aria-hidden="true">
      {Array.from({ length: Math.min(count, 4) }, (_, i) => (
        <span key={i} style={`background:${seatColor(i)}`} />
      ))}
    </span>
  );
}

export function HomePage({
  meta,
  metaError,
  onStarted,
  onMetaChanged,
  spaces,
  space,
  spacePending = false,
  onSettings,
  followUp = null,
  onFollowUpTaken,
  usage = null,
}: {
  meta: Meta | null;
  metaError: string | null;
  onStarted: () => void;
  onMetaChanged: () => Promise<unknown>;
  spaces: Space[];
  space: Space | null;
  /** A space was chosen before, but the list of spaces has not loaded yet. */
  spacePending?: boolean;
  onSettings: (s: Space) => void;
  /** A session from the sidebar menu whose report goes along with the next question. */
  followUp?: PreviousSession | null;
  onFollowUpTaken?: () => void;
  /** Last known subscription limits, checked again right before a Deep Research launch. */
  usage?: Usage | null;
}) {
  const [question, setQuestion] = useState("");
  /** Spaces tagged in the question, by the tags themselves, not by matching the text. */
  const [tagged, setTagged] = useState<string[]>([]);
  const ctx = useContextItems();
  const [panelId, setPanelId] = useState<string>(DEFAULT_PANEL);
  const [scenarioId, setScenarioId] = useState<string | null>(null);
  const [rounds, setRounds] = useState<number | null>(null);
  const [depth, setDepth] = useState<Depth | null>(null);
  const [anonymous, setAnonymous] = useState<boolean | null>(null);
  const [earlyStop, setEarlyStop] = useState<boolean | null>(null);
  /** Seat ids with Deep Research on; null = as the panel says. */
  const [research, setResearch] = useState<string[] | null>(null);
  /** The seats as the person arranged them; null = the panel's own. */
  const [lineup, setLineup] = useState<LineupSeat[] | null>(null);
  const [previous, setPrevious] = useState<PreviousSession[]>([]);
  useEffect(() => {
    if (!followUp) return;
    const p = { id: followUp.id, question: followUp.question, ...(followUp.title ? { title: followUp.title } : {}) };
    setPrevious((l) => (l.some((x) => x.id === p.id) ? l : [...l, p]));
    onFollowUpTaken?.();
    input.current?.focus();
  }, [followUp]);
  /** Ask the same question again on this schedule; null = an ordinary question. */
  const [repeat, setRepeat] = useState<Schedule | null>(null);
  const [rolesOpen, setRolesOpen] = useState(false);
  /** Chosen models: participant id, or "@moderator"; missing = as the panel says. */
  const [models, setModels] = useState<Record<string, string>>({});
  const [mention, setMention] = useState<{ query: string; active: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** Limits that ask for a confirmation before Deep Research starts. */
  const [limitWarn, setLimitWarn] = useState<HotLimit[] | null>(null);
  /** Kept after the warning closes, so it can fade out with its content. */
  const shownWarn = useRef<HotLimit[] | null>(null);
  if (limitWarn) shownWarn.current = limitWarn;
  const [drag, setDrag] = useState(false);
  const menus = useMenus<MenuName>();
  const input = useRef<MentionInputHandle | null>(null);

  const panel = useMemo(() => meta?.panels.find((p) => p.id === panelId) ?? meta?.panels[0], [meta, panelId]);
  useEffect(() => {
    if (meta && !meta.panels.some((p) => p.id === panelId) && meta.panels[0]) setPanelId(meta.panels[0].id);
  }, [meta, panelId]);
  // A panel brings its own scenario and round count until the person changes them.
  useEffect(() => {
    setScenarioId(null);
    setRounds(null);
    setDepth(null);
    setAnonymous(null);
    setEarlyStop(null);
    setResearch(null);
    setLineup(null);
    setModels({});
  }, [panelId]);
  useEffect(() => input.current?.focus(), [space?.id]);


  if (metaError) return <div class="home"><div class="error">{t("Could not load the panels: {error}", { error: metaError })}</div></div>;
  if (!meta || !panel) return <HomeSkeleton hint={spacePending || !!space} />;

  const scenario = scenarioId ?? panel.scenario;
  const scenarioMeta = meta.scenarios.find((s) => s.id === scenario);
  const critique = rounds ?? panel.rounds.critique;
  const depthNow = depth ?? panel.depth ?? "standard";
  const anonymousNow = anonymous ?? panel.anonymousCritique ?? true;
  /** A scenario that forces early stop wins over the switch. */
  const earlyStopForced = scenarioMeta?.earlyStop;
  const earlyStopNow = earlyStopForced ?? earlyStop ?? panel.rounds.early_stop;
  const seats = lineup ?? lineupOf(panel);
  const customLineup = !sameLineup(seats, lineupOf(panel));
  const panelResearch = panel.participants.filter((p) => p.deep_research).map((p) => p.id);
  /** Only seats still in the line-up count. */
  const researchNow = (research ?? panelResearch).filter((id) => seats.some((s) => s.id === id));
  const researchChanged = researchNow.length !== panelResearch.length || researchNow.some((id) => !panelResearch.includes(id)) || (customLineup && researchNow.length > 0);
  /** Other spaces @-mentioned in the question: their librarians add context too. */
  const mentioned = tagged.map((id) => spaces.find((x) => x.id === id)).filter((x): x is Space => !!x && x.id !== space?.id);
  const contextSpaces = [...(space ? [space] : []), ...mentioned];
  const withProject = contextSpaces.length > 0;
  const candidates = mention ? spaces.filter((x) => x.id !== space?.id && !mentioned.includes(x) && x.name.toLowerCase().includes(mention.query)) : [];
  const pickMention = (sp: Space) => {
    input.current?.insert(sp);
    setMention(null);
  };
  /** With the person's own line-up, seat models travel with the seats; only the moderator's stays here. */
  const modelsForRequest = () => {
    const m = customLineup ? Object.fromEntries(Object.entries(models).filter(([k]) => k === "@moderator")) : models;
    return Object.keys(m).length ? m : undefined;
  };
  const pickModel = (key: string, v: string) =>
    setModels((m) => {
      const next = { ...m };
      if (v) next[key] = v;
      else delete next[key];
      return next;
    });

  const launch = async (withoutResearch = false) => {
    setLimitWarn(null);
    setBusy(true);
    setError(null);
    try {
      const { id } = await api.start({
        question: question.trim(),
        panel: panel.id,
        ...(scenario !== panel.scenario ? { scenario } : {}),
        ...(critique !== panel.rounds.critique ? { rounds: critique } : {}),
        ...(depthNow !== panel.depth ? { depth: depthNow } : {}),
        ...(anonymousNow !== panel.anonymousCritique ? { anonymous: anonymousNow } : {}),
        ...(earlyStopForced === undefined && earlyStopNow !== panel.rounds.early_stop ? { earlyStop: earlyStopNow } : {}),
        ...(withoutResearch ? { research: [] } : researchChanged ? { research: researchNow } : {}),
        ...(customLineup ? { participants: seats } : {}),
        ...(modelsForRequest() ? { models: modelsForRequest() } : {}),
        ...(previous.length ? { previous: previous.map((p) => p.id) } : {}),
        ...(repeat ? { repeat } : {}),
        ...ctx.request(),
        ...(space ? { space: space.id } : {}),
        ...(contextSpaces.length ? { spaces: contextSpaces.map((x) => x.id) } : {}),
      });
      onStarted();
      navigate(href({ page: "session", id, tab: "stream" }));
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };

  const start = async (e?: Event) => {
    e?.preventDefault();
    menus.set(null);
    if (!question.trim()) return setError(t("Write a question."));
    if (ctx.busy) return setError(t("Wait, the context is still loading."));
    if (researchNow.length) {
      const providers = seats.filter((s) => researchNow.includes(s.id)).map((s) => s.provider);
      setBusy(true);
      // Fresh limits when they come quickly; the last known ones otherwise.
      const fresh = await Promise.race([api.usage().catch(() => null), new Promise<null>((r) => setTimeout(() => r(null), 4000))]);
      setBusy(false);
      const hot = hotLimits(fresh ?? usage, providers);
      if (hot.length) return setLimitWarn(hot);
    }
    return launch();
  };

  const sendLabel = busy ? t("Starting…") : ctx.busy ? t("Loading context…") : withProject ? t("Prepare the context and convene the consilium") : t("Convene the consilium");
  const hasChips = ctx.items.length > 0 || previous.length > 0 || repeat !== null;
  const cancelRepeat = () => {
    setRepeat(null);
    if (menus.open === "repeat") menus.set(null);
  };
  const togglePrevious = (p: PreviousSession) => setPrevious((l) => (l.some((x) => x.id === p.id) ? l.filter((x) => x.id !== p.id) : [...l, p]));

  return (
    <div class="home">
      <AppLinks version={meta.version} />
      {spacePending ? (
        <HeroSkeleton />
      ) : (
      <div class="home-hero" key={space?.id ?? "general"}>
        {space ? <SpaceBadge space={space} spaces={spaces} size={40} /> : <Logo size={36} />}
        <h1>{space ? t("What are we exploring in {name}?", { name: space.name }) : t("What are we exploring today?")}</h1>
        <p>{space ? <span class="mono">{space.path}</span> : t("Claude, Gemini and GPT will look at the question from different roles, and a moderator will draw the conclusion.")}</p>
      </div>
      )}
      {meta.unreadableConnections && <UnreadableConnections file={meta.unreadableConnections} link />}

      <form class="composer-wrap" ref={menus.root as RefObject<HTMLFormElement>} onSubmit={(e) => void start(e)}>
        <div class="composer-anchor">
        <div class={`composer${drag ? " drag" : ""}`} {...dropHandlers(ctx, setDrag)}>
          {hasChips && (
            <div class="ctx-chips">
              {repeat && (
                <span class="ctx-chip repeat enter">
                  <button type="button" class="repeat-open" aria-expanded={menus.open === "repeat"} title={t("Change the schedule…")} onClick={() => menus.toggle("repeat")}>
                    <Icon name="repeat" size={16} />
                    {scheduleLabel(repeat)}
                  </button>
                  <button type="button" aria-label={t("Do not repeat")} title={t("Do not repeat")} onClick={cancelRepeat}>
                    ×
                  </button>
                </span>
              )}
              <PreviousChips items={previous} onRemove={(id) => setPrevious((l) => l.filter((p) => p.id !== id))} />
              <ContextChips ctx={ctx} />
            </div>
          )}
          <MentionInput
            handle={input}
            placeholder={
              drag
                ? t("Drop to add the files to the context")
                : space
                  ? `${t("A question about {name}…", { name: space.name })}${spaces.length > 1 ? ` ${t("(@ adds another space)")}` : ""}`
                  : `${t("Ask the consilium a question…")}${spaces.length ? ` ${t("(@ adds a space)")}` : ""}`
            }
            colorOf={(x) => spaceColor(spaces, x.id)}
            onChange={(t, ids) => {
              setQuestion(t);
              setTagged(ids);
              if (error) setError(null);
            }}
            onMention={(q) => setMention(q === null || !spaces.length ? null : (m) => ({ query: q, active: m?.query === q ? m.active : 0 }))}
            onKeyDown={(e) => {
              if (!mention || !candidates.length) return false;
              if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                e.preventDefault();
                const d = e.key === "ArrowDown" ? 1 : -1;
                setMention({ ...mention, active: (mention.active + d + candidates.length) % candidates.length });
                return true;
              }
              if ((e.key === "Enter" || e.key === "Tab") && !e.isComposing) {
                e.preventDefault();
                pickMention(candidates[Math.min(mention.active, candidates.length - 1)]!);
                return true;
              }
              if (e.key === "Escape") {
                e.preventDefault();
                setMention(null);
                return true;
              }
              return false;
            }}
            onChipClick={(id) => {
              const sp = spaces.find((x) => x.id === id);
              if (sp) onSettings(sp);
            }}
            onSubmit={() => void start()}
          />
          <div class="composer-bar">
            <button type="button" class="icon-btn" aria-label={t("Add context")} title={t("Files, links, a previous session")} aria-expanded={menus.open === "plus"} onClick={() => menus.toggle("plus")}>
              <Icon name="plus" stroke={2} />
            </button>
            <button type="button" class="panel-pill" aria-expanded={menus.open === "panel"} onClick={() => menus.toggle("panel")} title={customLineup ? t("{name}, custom lineup", { name: pt(panel.name) }) : pt(panel.name)}>
              <SeatStack count={seats.length} />
              {tn(seats.length, "{n} participant", "{n} participants")}
              <Icon name="chevronDown" size={14} stroke={2} />
            </button>
            <span class="grow" />
            <button type="button" class="scenario-pill" aria-expanded={menus.open === "scenario"} onClick={() => menus.toggle("scenario")} title={`${pt(scenarioMeta?.title) ?? scenario} · ${researchNow.length ? t("no word limit") : depthLabel(depthNow).toLowerCase()} · ${roundsLabel(critique)}${researchNow.length ? ` · ${t("Deep Research")} ${researchNow.length}/${seats.length}` : ""}`}>
              <b>{pt(scenarioMeta?.title) ?? scenario}</b>
              <span>· {researchNow.length ? t("no word limit") : depthLabel(depthNow).toLowerCase()}</span>
              {researchNow.length > 0 && (
                <span class="dr-mark" aria-label={t("Deep Research for {n}", { n: researchNow.length })}>
                  <Icon name="search" size={13} stroke={2.2} />
                  {researchNow.length}
                </span>
              )}
              <Icon name="chevronDown" size={14} stroke={2} />
            </button>
            <button type="submit" class="send-btn" aria-label={sendLabel} title={sendLabel} disabled={busy || ctx.busy || !question.trim()}>
              {busy ? <span class="dots" style="--c:currentColor"><i /><i /><i /></span> : <Icon name="send" stroke={2.2} />}
            </button>
          </div>
        </div>
        {mention && candidates.length > 0 && (
          <div class="menu mention-menu" id="mention-list" role="listbox" aria-label={t("Spaces")}>
            <div class="menu-label">{t("Add context from a space")}</div>
            {candidates.map((sp, i) => (
              <button
                type="button"
                key={sp.id}
                role="option"
                aria-selected={i === mention.active}
                class={`menu-item${i === mention.active ? " on" : ""}`}
                onPointerDown={(e) => e.preventDefault()}
                onClick={() => pickMention(sp)}
              >
                <SpaceBadge space={sp} spaces={spaces} size={26} />
                <span class="grow col-text">
                  <span class="one-line">{sp.name}</span>
                  <span class="hint one-line">
                    {sp.selection === "librarian" ? t("librarian") : t("keyword search")} · {t("up to {size}", { size: budgetLabel(sp.budgetKb) })}
                    {sp.assets ? ` · ${t("images and PDFs")}` : ""}
                  </span>
                </span>
                {i === mention.active && <span class="hint">↵</span>}
              </button>
            ))}
            <div class="menu-note">{t("You can mention only a space already added to Consilium. Add a new one with “+” next to “Spaces” in the sidebar.")}</div>
          </div>
        )}
        {menus.open === "plus" && <PlusMenu ctx={ctx} previous={previous} onPrevious={togglePrevious} onRepeat={() => (setRepeat((r) => r ?? defaultSchedule()), menus.set("repeat"))} onClose={() => menus.set(null)} />}
        {menus.open === "repeat" && repeat && (
          <div class="menu schedule-menu" style="top:calc(100% + 6px);left:0" role="dialog" aria-label={t("Schedule")}>
            <ScheduleForm value={repeat} onChange={setRepeat} note="send" devTools={meta?.devTools}>
              <button type="button" class="btn ghost small" onClick={cancelRepeat}>
                {t("Do not repeat")}
              </button>
              <button type="button" class="btn small" onClick={() => menus.set(null)}>
                {t("Done")}
              </button>
            </ScheduleForm>
          </div>
        )}
        {menus.open === "panel" && (
          <PanelMenu
            meta={meta}
            panel={panel}
            scenario={scenario}
            seats={seats}
            custom={customLineup}
            models={models}
            onPick={(id) => (id !== panel.id ? withTransition(() => setPanelId(id)) : setLineup(null))}
            onSeats={(s) => setLineup(s)}
            onModel={pickModel}
            onEditRoles={() => (menus.set(null), setRolesOpen(true))}
          />
        )}
        {menus.open === "scenario" && (
          <ScenarioMenu
            meta={meta}
            panel={panel}
            seats={seats}
            scenario={scenario}
            critique={critique}
            depth={depthNow}
            anonymous={anonymousNow}
            earlyStop={earlyStopNow}
            earlyStopForced={earlyStopForced !== undefined}
            onEarlyStop={setEarlyStop}
            research={researchNow}
            roles={meta.roles}
            onResearch={setResearch}
            onScenario={(id) => setScenarioId(id)}
            onRounds={(n) => setRounds(n)}
            onDepth={setDepth}
            onAnonymous={setAnonymous}
          />
        )}
        </div>

        {/* The row always keeps its place, so adding or removing a space does not move the composer. */}
        <div class={`librarian-hint${contextSpaces.length > 0 || busy ? " on" : ""}`} aria-hidden={!(contextSpaces.length > 0 || busy)}>
          {(contextSpaces.length > 0 || busy) && (
            <>
              <Icon name="book" size={15} />
              <span class="grow" title={busy ? sendLabel : librarianHint(contextSpaces)}>
                {busy ? sendLabel : librarianHint(contextSpaces)}
              </span>
              {space && !busy && (
                <button type="button" class="link-btn" onClick={() => onSettings(space)}>
                  {t("Configure")}
                </button>
              )}
            </>
          )}
        </div>

        <Fold open={!!limitWarn}>
          {shownWarn.current && <LimitWarning hot={shownWarn.current} onStart={() => void launch()} onWithout={() => void launch(true)} onCancel={() => setLimitWarn(null)} />}
        </Fold>
        {error && (
          <div class="error form-error enter" role="alert">
            {error}
          </div>
        )}
        <div class="starters">
          {STARTERS.filter((s) => meta.panels.some((p) => p.id === s.panel)).map((s) => (
            <button
              type="button"
              key={s.label}
              onClick={() => {
                withTransition(() => setPanelId(s.panel));
                menus.set("panel");
                input.current?.focus();
              }}
            >
              {t(s.label)}
            </button>
          ))}
        </div>
      </form>
      {rolesOpen && <RoleEditor meta={meta} onClose={() => setRolesOpen(false)} onSaved={onMetaChanged} />}
    </div>
  );
}

/** "+": files, folders, links, an earlier session. Projects are spaces (sidebar) and @-mentions. */
export function PlusMenu({
  ctx,
  previous,
  onPrevious,
  onRepeat,
  onClose,
  up,
}: {
  ctx: ReturnType<typeof useContextItems>;
  previous?: PreviousSession[];
  onPrevious?: (p: PreviousSession) => void;
  onRepeat?: () => void;
  onClose: () => void;
  up?: boolean;
}) {
  const [linkOpen, setLinkOpen] = useState(false);
  const [sessionsOpen, setSessionsOpen] = useState(false);
  const [finished, setFinished] = useState<SessionSummary[] | null>(null);
  useEffect(() => {
    if (!sessionsOpen || finished) return;
    void api.sessions().then(
      (l) => setFinished(l.filter((s) => s.hasReport && s.status !== "running").slice(0, 8)),
      () => setFinished([]),
    );
  }, [sessionsOpen]);
  const [text, setText] = useState("");
  const [hint, setHint] = useState<string | null>(null);
  const filesInput = useRef<HTMLInputElement>(null);
  const folderInput = useRef<HTMLInputElement>(null);

  const fromInput = (e: Event) => {
    const el = e.target as HTMLInputElement;
    ctx.addFiles([...(el.files ?? [])].map((file) => ({ rel: file.webkitRelativePath || file.name, file })));
    el.value = "";
    onClose();
  };
  const pick = async (folders: boolean) => {
    if (!host.pickPaths) return (folders ? folderInput : filesInput).current?.click();
    const paths = await host.pickPaths({ files: !folders, folders });
    if (paths.length) ctx.addPaths(paths);
    onClose();
  };
  const submit = () => {
    const err = ctx.addText(text);
    setHint(err);
    if (!err) {
      setText("");
      onClose();
    }
  };

  return (
    <div class={`menu${up ? " up" : ""}`} style={up ? "bottom:calc(100% + 8px);left:0;width:300px" : "top:calc(100% + 6px);left:0;width:300px"} role="menu">
      <button type="button" class="menu-item" role="menuitem" onClick={() => void pick(false)}>
        <Icon name="file" />
        <span class="grow">{t("Files")}</span>
        <span class="hint">{t("PDFs, documents, code")}</span>
      </button>
      <button type="button" class="menu-item" role="menuitem" onClick={() => void pick(true)}>
        <Icon name="folder" />
        <span class="grow">{t("Folder")}</span>
      </button>
      <button type="button" class="menu-item" role="menuitem" aria-expanded={linkOpen} onClick={() => setLinkOpen(!linkOpen)}>
        <Icon name="link" />
        <span class="grow">{t("Link or path")}</span>
      </button>
      {linkOpen && (
        <>
          <div class="menu-input enter">
            <label class="sr-only" for="ctx-link">
              {t("Link or path")}
            </label>
            <input
              id="ctx-link"
              autoFocus
              value={text}
              placeholder={t("https://… or /path/to/file")}
              onInput={(e) => (setText((e.target as HTMLInputElement).value), setHint(null))}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  submit();
                }
              }}
            />
            <button type="button" class="btn small" onClick={submit} disabled={!text.trim()}>
              {t("Add")}
            </button>
          </div>
          {hint && <div class="menu-note bad">{hint}</div>}
        </>
      )}
      {onPrevious && (
        <>
          <button type="button" class="menu-item" role="menuitem" aria-expanded={sessionsOpen} onClick={() => setSessionsOpen(!sessionsOpen)}>
            <Icon name="history" />
            <span class="grow">{t("A previous session as context")}</span>
            <Icon name={sessionsOpen ? "chevronDown" : "chevronRight"} size={14} stroke={2} />
          </button>
          {sessionsOpen && (
            <div class="menu-sub enter">
              {finished === null &&
                [70, 54].map((w, i) => (
                  <div class="menu-item col" key={i} aria-hidden="true">
                    <Skel w={`${w}%`} h={13} />
                    <Skel w="40%" h={10} />
                  </div>
                ))}
              {finished?.length === 0 && <div class="menu-note">{t("No finished sessions with a report yet.")}</div>}
              {finished?.map((s) => {
                const on = previous?.some((p) => p.id === s.id) ?? false;
                return (
                  <button type="button" key={s.id} class={`menu-item col${on ? " on" : ""}`} role="menuitemcheckbox" aria-checked={on} onClick={() => onPrevious({ id: s.id, question: s.question, ...(s.title ? { title: s.title } : {}) })} title={s.question}>
                    <span class="one-line">{chatTitle(s)}</span>
                    <span class="hint">{new Date(s.startedAt).toLocaleDateString(locale(), { day: "numeric", month: "long" })} · {t("the report goes to the participants")}</span>
                  </button>
                );
              })}
            </div>
          )}
        </>
      )}
      {onRepeat && (
        <>
          <div class="menu-sep" />
          <button type="button" class="menu-item" role="menuitem" onClick={onRepeat}>
            <Icon name="repeat" />
            <span class="grow">{t("Repeat on a schedule…")}</span>
          </button>
          <div class="menu-sep" />
        </>
      )}
      <div class="menu-note">{t("You can simply drag files onto the input field.")}</div>
      <input ref={filesInput} type="file" multiple hidden onChange={fromInput} />
      <input ref={folderInput} type="file" hidden onChange={fromInput} {...{ webkitdirectory: true }} />
    </div>
  );
}

function PanelMenu({
  meta,
  panel,
  scenario,
  seats,
  custom,
  models,
  onPick,
  onSeats,
  onModel,
  onEditRoles,
}: {
  meta: Meta;
  panel: MetaPanel;
  scenario: string;
  seats: LineupSeat[];
  custom: boolean;
  models: Record<string, string>;
  onPick: (id: string) => void;
  onSeats: (s: LineupSeat[]) => void;
  onModel: (key: string, v: string) => void;
  onEditRoles: () => void;
}) {
  const stanceTitles = meta.scenarios.find((s) => s.id === scenario)?.stances ?? {};
  const roleOf = (id: string) => meta.roles.find((r) => r.id === id);
  // Until the person edits seats, a chosen model lives in `models`; show it on the seat.
  const modelOf = (s: LineupSeat) => (custom ? s.model : (models[s.id] ?? s.model));
  const edit = (i: number, change: Partial<LineupSeat>) => {
    const base = custom ? seats : seats.map((s) => ({ ...s, model: modelOf(s) }));
    const next = base.map((s, j) => (j === i ? { ...s, ...change } : s));
    if (change.role) next[i] = { ...next[i]!, id: next[i]!.stance ? next[i]!.id : uniqueId(change.role, next, next[i]!.id) };
    onSeats(next);
  };
  return (
    <div class="menu" style="top:calc(100% + 6px);left:44px;width:min(460px, calc(100% - 44px))" role="dialog" aria-label={t("Participants")}>
      <div class="menu-label">{t("Ready panels")}</div>
      <div class="presets" role="group" aria-label={t("Ready panels")}>
        {meta.panels.map((p) => (
          <button type="button" key={p.id} class="pill" aria-pressed={p.id === panel.id && !custom} onClick={() => onPick(p.id)}>
            {pt(p.name)}
          </button>
        ))}
        {custom && (
          <button type="button" class="pill" aria-pressed="true" title={t("Restore the panel lineup")} onClick={() => onPick(panel.id)}>
            {t("Custom lineup ×")}
          </button>
        )}
      </div>
      <div class="menu-sep" />
      {seats.map((s, i) => {
        const role = roleOf(s.role);
        return (
          <div class="seat-line enter" key={`${panel.id}:${i}`} style={`--i:${i}`}>
            <span class="avatar" aria-hidden="true" style={`background:${seatColor(i)}`}>
              {initials(pt(role?.title) ?? s.role)}
            </span>
            <div class="who">
              <RoleSelect value={s.role} roles={meta.roles} label={t("Participant {n} role", { n: i + 1 })} onChange={(r) => edit(i, { role: r })} />
              <span>{s.stance ? t("side: {side}", { side: pt(stanceTitles[s.stance] ?? s.stance) }) : (pt(role?.summary) ?? "")}</span>
            </div>
            <SeatModelSelect provider={s.provider} model={modelOf(s)} label={t("Model: {role}", { role: pt(role?.title) ?? s.role })} onChange={(provider, model) => edit(i, { provider, model })} />
            <button
              type="button"
              class="seat-remove"
              aria-label={t("Remove {role}", { role: pt(role?.title) ?? s.role })}
              title={seats.length <= 2 ? t("At least two participants are needed") : t("Remove participant")}
              disabled={seats.length <= 2}
              onClick={() => onSeats((custom ? seats : seats.map((x) => ({ ...x, model: modelOf(x) }))).filter((_, j) => j !== i))}
            >
              <Icon name="close" size={14} />
            </button>
          </div>
        );
      })}
      <div class="seat-line">
        <span class="avatar mod" aria-hidden="true">
          {t("M")}
        </span>
        <div class="who">
          <b>{t("Moderator")}</b>
          <span title={panel.moderator.fallback ? t("Fallback: {who}", { who: providerLine(panel.moderator.fallback) }) : undefined}>{t("does not vote, writes the report")}</span>
        </div>
        <ModelSelect provider={panel.moderator.provider} preset={panel.moderator.model} value={models["@moderator"] ?? ""} onChange={(v) => onModel("@moderator", v)} label={t("Moderator model")} />
        <span class="seat-remove" aria-hidden="true" />
      </div>
      <div class="menu-sep" />
      <div class="menu-actions">
        <button
          type="button"
          class="menu-item accent"
          disabled={seats.length >= MAX_SEATS}
          title={seats.length >= MAX_SEATS ? t("No more than {n} participants", { n: MAX_SEATS }) : undefined}
          onClick={() => onSeats([...(custom ? seats : seats.map((x) => ({ ...x, model: modelOf(x) }))), newSeat(seats, meta.roles)])}
        >
          <Icon name="plus" size={16} stroke={2} />
          {t("Add participant")}
        </button>
        <button type="button" class="menu-item" onClick={onEditRoles}>
          {t("Edit roles…")}
        </button>
      </div>
    </div>
  );
}

function ScenarioMenu({
  meta,
  panel,
  seats,
  scenario,
  critique,
  depth,
  anonymous,
  earlyStop,
  earlyStopForced,
  onEarlyStop,
  research,
  roles,
  onResearch,
  onScenario,
  onRounds,
  onDepth,
  onAnonymous,
}: {
  meta: Meta;
  panel: MetaPanel;
  seats: LineupSeat[];
  scenario: string;
  critique: number;
  depth: Depth;
  anonymous: boolean;
  earlyStop: boolean;
  earlyStopForced: boolean;
  onEarlyStop: (v: boolean) => void;
  research: string[];
  roles: MetaRole[];
  onResearch: (ids: string[]) => void;
  onScenario: (id: string) => void;
  onRounds: (n: number) => void;
  onDepth: (d: Depth) => void;
  onAnonymous: (v: boolean) => void;
}) {
  const stances = new Set(seats.map((p) => p.stance).filter(Boolean));
  const sharedProvider = new Set(seats.map((s) => s.provider)).size < seats.length;
  return (
    <div class="menu" style="top:calc(100% + 6px);right:0;width:min(380px, 100%)" role="dialog" aria-label={t("Scenario")}>
      {[...meta.scenarios].sort((a, b) => Number(a.requiresStances.some((x) => !stances.has(x))) - Number(b.requiresStances.some((x) => !stances.has(x)))).map((s) => {
        const missing = s.requiresStances.filter((x) => !stances.has(x));
        return (
          <button
            type="button"
            key={s.id}
            class="scen-item"
            aria-pressed={s.id === scenario}
            disabled={missing.length > 0}
            onClick={() => onScenario(s.id)}
            title={missing.length ? t("Needs participants with sides: {sides}", { sides: missing.join(", ") }) : undefined}
          >
            <span class="grow">
              <b>{pt(s.title)}</b>
              <span>{missing.length ? t("Needs a panel with sides: {sides}", { sides: missing.map((m) => pt(s.stances[m] ?? m)).join(", ") }) : pt(s.description)}</span>
            </span>
            <span class="mark">{s.id === scenario ? "✓" : ""}</span>
          </button>
        );
      })}
      <div class="menu-sep" />
      <div class="menu-row wrap">
        <span>{t("Depth")}</span>
        <span class="seg" role="group" aria-label={t("Depth")} aria-disabled={research.length > 0}>
          {DEPTHS.map((d) => (
            <button type="button" key={d.id} aria-pressed={!research.length && d.id === depth} disabled={research.length > 0} onClick={() => onDepth(d.id)}>
              {t(d.label)}
            </button>
          ))}
        </span>
        <span class="row-hint">
          <Fold open={research.length > 0}>
            <span class="warn">{t("off with Deep Research: answers are not cut, every participant reads and discusses the dossiers in full")}</span>
          </Fold>
          <Fold open={!research.length}>{t(DEPTH_HINTS[depth])}</Fold>
        </span>
      </div>
      <div class="menu-row wrap">
        <span>{t("Deep Research")}</span>
        <span class="dr-seats" role="group" aria-label={t("Deep Research")}>
          {seats.map((s, i) => {
            const on = research.includes(s.id);
            const role = pt(roles.find((r) => r.id === s.role)?.title) ?? s.role;
            const provider = PROVIDER_NAMES[s.provider] ?? s.provider;
            return (
              <button
                type="button"
                key={s.id}
                class="dr-seat"
                aria-pressed={on}
                title={`${role} · ${provider}`}
                onClick={() => onResearch(on ? research.filter((id) => id !== s.id) : [...research, s.id])}
              >
                <span class="dot" style={`background:${seatColor(i)}`} aria-hidden="true" />
                {sharedProvider ? `${provider} · ${initials(role)}` : provider}
              </button>
            );
          })}
        </span>
        <span class="row-hint">
          <Fold open={research.length > 0}>{t("once before round 1: a long research with sources, +10–25 min")}</Fold>
          <Fold open={!research.length}>{t("once before round 1: chosen participants research at length")}</Fold>
        </span>
      </div>
      <div class="menu-row">
        <span>{t("Critique rounds")}</span>
        <span class="seg" role="group" aria-label={t("Critique rounds")}>
          {[0, 1, 2, 3].map((n) => (
            <button type="button" key={n} aria-pressed={n === critique} onClick={() => onRounds(n)}>
              {n}
            </button>
          ))}
        </span>
      </div>
      <label class="menu-row">
        <span>
          {t("Anonymous critique")}
          <br />
          <span class="hint muted" style="font-size:12px">
            {anonymous ? t("participants do not know which model wrote what") : t("participants see who is Claude, Gemini or GPT")}
          </span>
        </span>
        <input type="checkbox" role="switch" class="switch" checked={anonymous} onChange={(e) => onAnonymous((e.target as HTMLInputElement).checked)} />
      </label>
      <label class="menu-row">
        <span>
          {t("Early stop")}
          <br />
          <span class="hint muted" style="font-size:12px">
            {earlyStopForced ? t("set by this scenario") : earlyStop ? t("the moderator ends the discussion once positions converge") : t("all critique rounds run to the end")}
          </span>
        </span>
        <input type="checkbox" role="switch" class="switch" checked={earlyStop} disabled={earlyStopForced} onChange={(e) => onEarlyStop((e.target as HTMLInputElement).checked)} />
      </label>
      <div class="menu-note">
        {t("Participants: {n} · about {turns} turns", { n: seats.length, turns: seats.length * (critique + 1) + critique + 1 + research.length })} · {panel.transport === "acp" ? "ACP" : "headless"}
      </div>
    </div>
  );
}

/** The hero's shape while the space it names is loading: same height, so nothing below moves. */
function HeroSkeleton() {
  return (
    <div class="home-hero" aria-busy="true">
      <Skel w={40} h={40} r={10} />
      <Skel w={420} h={30} r={8} class="hero-title-skel" />
      <Skel w={220} h={14} class="hero-sub-skel" />
    </div>
  );
}

/** The whole home screen while panels load: hero, an empty composer and the starters row. */
function HomeSkeleton({ hint }: { hint: boolean }) {
  return (
    <div class="home home-skel" aria-busy="true" aria-label={t("Loading")}>
      <HeroSkeleton />
      <div class="composer-wrap">
        <div class="composer">
          <span class="q-input-skel">
            <Skel w="46%" h={16} />
          </span>
          <div class="skel-row">
            <Skel w={34} h={34} r={17} />
            <Skel w={150} h={34} r={17} />
            <span style="flex:1" />
            <Skel w={220} h={34} r={17} />
            <Skel w={36} h={36} r={18} />
          </div>
        </div>
        {hint && (
          <div class="librarian-hint">
            <Skel w={15} h={17} r={4} />
            <Skel w="52%" h={12} />
          </div>
        )}
      </div>
      <div class="starters">
        {[120, 118, 122].map((w, i) => (
          <Skel key={i} w={w} h={34} r={17} />
        ))}
      </div>
    </div>
  );
}

/** Asks before Deep Research when a 5-hour subscription limit is already more than half spent. */
function LimitWarning({ hot, onStart, onWithout, onCancel }: { hot: HotLimit[]; onStart: () => void; onWithout: () => void; onCancel: () => void }) {
  const when = (iso?: string) => (iso ? new Date(iso).toLocaleTimeString(locale(), { hour: "2-digit", minute: "2-digit" }) : null);
  return (
    <div class="limit-warn" role="alertdialog" aria-label={t("Deep Research and limits")}>
      <div class="limit-warn-text">
        <strong>{t("Deep Research will use the limits fast")}</strong>
        <span>{t("More than half of the 5-hour limit is already spent:")}</span>
        <ul>
          {hot.map((h) => (
            <li key={h.provider}>
              {PROVIDER_NAMES[h.provider] ?? h.provider}: {h.percent}%{when(h.resetsAt) ? ` · ${t("resets at {time}", { time: when(h.resetsAt)! })}` : ""}
            </li>
          ))}
        </ul>
        <span class="hint">{t("A long research can run out of the limit, and the participant will drop out of the consilium.")}</span>
      </div>
      <div class="limit-warn-actions">
        <button type="button" class="btn ghost small" onClick={onCancel}>
          {t("Cancel")}
        </button>
        <button type="button" class="btn ghost small" onClick={onWithout}>
          {t("Start without research")}
        </button>
        <button type="button" class="btn small" onClick={onStart}>
          {t("Start the research")}
        </button>
      </div>
    </div>
  );
}

/** Shows or hides its content with a fade and a height change, so the rows below glide instead of jumping. */
function Fold({ open, children }: { open: boolean; children: ComponentChildren }) {
  return (
    <span class="fold-box" data-open={open} aria-hidden={!open} inert={!open}>
      <span>{children}</span>
    </span>
  );
}
