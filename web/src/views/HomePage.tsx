import type { RefObject } from "preact";
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { api, type LaunchBody } from "../api";
import { type LaunchChoice, launchTime, providerName, useRunTimes } from "../forecast";
import { t, tn } from "../i18n";
import { pt } from "../i18n/presets";
import { launchRequest, useSingleLaunch } from "../launch";
import { type HotLimit, hotLimits } from "../limits";
import { withTransition } from "../motion";
import { href, navigate } from "../router";
import { defaultSchedule, scheduleLabel } from "../schedule";
import { budgetLabel, SpaceBadge, spaceColor } from "../spaces";
import { clearDraft, type HomeDraft, useDraft } from "../draft";
import { DEFAULT_PANEL, lineupChanged, lineupOf, type LineupSeat, offeredPanels, sameLineup } from "../lineup";
import { draftOf } from "../panels";
import { PROVIDER_NAMES, seatTitle } from "../model";
import { numbered } from "../seats";
import { roleIcon } from "../roleIcons";
import { seatColors } from "../../../src/session/seat-colors.js";
import type { Meta, PanelDraft, Space, Usage } from "../types";
import { AppLinks } from "./AppLinks";
import { ContextChips, dropHandlers, type useContextItems } from "./ContextPicker";
import { FoldBox } from "./FoldBox";
import { GlideBox } from "./GlideBox";
import { HeroSkeleton, HomeSkeleton } from "./HomeSkeleton";
import { ForecastPanel, PlannedLaunches } from "./LaunchForecast";
import { LimitWarning } from "./LimitWarning";
import { MentionInput, type MentionInputHandle } from "./MentionInput";
import { UnreadableConnections } from "./Onboarding";
import { RoleEditor } from "./PanelEditor";
import { RoundTable, type TableSeat } from "./RoundTable";
import { SavePanelDialog } from "./PanelForm";
import { PanelMenu } from "./PanelMenu";
import { PlusMenu } from "./PlusMenu";
import { ScenarioMenu } from "./ScenarioMenu";
import { ScheduleForm } from "./ScheduleForm";
import { Icon } from "./icons";
import { useMenus } from "./menu";
import { depthLabel, PreviousChips, type PreviousSession, roundsLabel, SeatStack } from "./sessionOptions";
import { MicButton, useComposerVoice } from "./Dictation";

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
  draft,
  ctx,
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
  /** Kept by the app, so the question and the line-up survive a visit to another page. */
  draft: HomeDraft;
  ctx: ReturnType<typeof useContextItems>;
  /** Last known subscription limits, checked again right before a Deep Research launch. */
  usage?: Usage | null;
}) {
  const [question, setQuestion] = useDraft(draft, "question");
  const [tagged, setTagged] = useDraft(draft, "tagged");
  const [panelId, setPanelId] = useDraft(draft, "panelId");
  const [scenarioId, setScenarioId] = useDraft(draft, "scenarioId");
  const [rounds, setRounds] = useDraft(draft, "rounds");
  const [depth, setDepth] = useDraft(draft, "depth");
  const [anonymous, setAnonymous] = useDraft(draft, "anonymous");
  const [earlyStop, setEarlyStop] = useDraft(draft, "earlyStop");
  const [research, setResearch] = useDraft(draft, "research");
  const [lineup, setLineup] = useDraft(draft, "lineup");
  const [moderator, setModerator] = useDraft(draft, "moderator");
  const [models, setModels] = useDraft(draft, "models");
  const [hotSeat, setHotSeat] = useState<string | null>(null);
  const [saving, setSaving] = useState<PanelDraft | null>(null);
  const [previous, setPrevious] = useDraft(draft, "previous");
  useEffect(() => {
    if (!followUp) return;
    const p = { id: followUp.id, question: followUp.question, ...(followUp.title ? { title: followUp.title } : {}) };
    setPrevious((l) => (l.some((x) => x.id === p.id) ? l : [...l, p]));
    onFollowUpTaken?.();
    input.current?.focus();
  }, [followUp]);
  const [repeat, setRepeat] = useDraft(draft, "repeat");
  const [rolesOpen, setRolesOpen] = useState(false);
  const [mention, setMention] = useState<{ query: string; active: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const single = useSingleLaunch();
  const [error, setError] = useState<string | null>(null);
  /** Limits that ask for a confirmation before Deep Research starts. */
  const [limitWarn, setLimitWarn] = useState<HotLimit[] | null>(null);
  /** Kept after the warning closes, so it can fade out with its content. */
  const shownWarn = useRef<HotLimit[] | null>(null);
  if (limitWarn) shownWarn.current = limitWarn;
  const [drag, setDrag] = useState(false);
  const menus = useMenus<MenuName>();
  const input = useRef<MentionInputHandle | null>(null);
  const runTimes = useRunTimes(!!meta?.devTools && !!question.trim());
  /** Set by the forecast button; until then, as saved. */
  const [forecastPick, setForecastPick] = useState<boolean | null>(null);
  const forecastButton = useRef<HTMLButtonElement>(null);
  /** What "Replace" in the forecast changed, and the line-up to go back to. */
  const [swap, setSwap] = useState<{ before: LineupSeat[] | null; after: LineupSeat[]; text: string } | null>(null);
  /** Grows with every planned launch: a new input field starts empty. */
  const [planned, setPlanned] = useState(0);

  const panel = useMemo(() => {
    const found = meta?.panels.find((p) => p.id === panelId) ?? meta?.panels.find((p) => p.id === DEFAULT_PANEL) ?? meta?.panels[0];
    return found && moderator ? { ...found, moderator } : found;
  }, [meta, panelId, moderator]);
  useEffect(() => {
    if (panel && panel.id !== panelId) setPanelId(panel.id);
  }, [panel, panelId]);
  // A panel brings its own scenario and round count until the person changes them.
  const settled = useRef(panelId);
  useEffect(() => {
    if (settled.current === panelId) return;
    settled.current = panelId;
    setScenarioId(null);
    setRounds(null);
    setDepth(null);
    setAnonymous(null);
    setEarlyStop(null);
    setResearch(null);
    setLineup(null);
    setModerator(null);
    setModels({});
  }, [panelId]);
  useEffect(() => input.current?.focus(), [space?.id, planned]);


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
  const colors = seatColors(seats);
  const numbers = numbered(seats, (s) => `${s.role}|${s.stance ?? ""}`);
  const tableSeats: TableSeat[] = seats.map((s, i) => {
    const role = meta.roles.find((r) => r.id === s.role) ?? { id: s.role, title: s.role };
    // A new role or model on the same place is the same bubble; a removed one takes its colour away.
    return { id: `${panel.id}/${colors[i]}${colors.indexOf(colors[i]!) === i ? "" : `-${i}`}`, color: colors[i]!, icon: roleIcon(role), label: `${seatTitle({ role, number: numbers[i], stance: s.stance }, scenarioMeta?.stances)} · ${PROVIDER_NAMES[s.provider]}` };
  });
  const customLineup = !sameLineup(seats, lineupOf(panel));
  const changed = lineupChanged(panel, { seats, moderator, models });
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

  /** Everything chosen for this question, as a panel that would bring it back. */
  const currentDraft = (): PanelDraft => {
    const base = draftOf(panel);
    const sides = scenarioMeta?.stances ?? {};
    return {
      ...base,
      name: "",
      scenario,
      rounds: { critique, early_stop: earlyStopNow },
      anonymous_critique: anonymousNow,
      depth: depthNow,
      moderator: { ...panel.moderator, ...(models["@moderator"] ? { model: models["@moderator"] } : {}) },
      participants: seats.map(({ stance, ...s }) => {
        const model = customLineup ? s.model : (models[s.id] ?? s.model);
        const transport = base.participants.find((p) => p.id === s.id)?.transport;
        return { ...s, ...(model ? { model } : {}), ...(stance && sides[stance] ? { stance } : {}), ...(transport ? { transport } : {}), ...(researchNow.includes(s.id) ? { deep_research: true } : {}) };
      }),
      spaces: [],
    };
  };
  const useOnce = (d: PanelDraft) => {
    setLineup(lineupOf(d));
    setResearch(d.participants.filter((p) => p.deep_research).map((p) => p.id));
    setDepth(d.depth);
    setModels({});
    setModerator(JSON.stringify(d.moderator) === JSON.stringify(panel.moderator) ? moderator : d.moderator);
    setSaving(null);
  };

  const launchBody = (withoutResearch: boolean): LaunchBody => launchRequest({
    question,
    panel: panel.id,
    moderator,
    space: space?.id ?? null,
    previous,
    ...(scenario !== panel.scenario ? { scenario } : {}),
    ...(critique !== panel.rounds.critique ? { rounds: critique } : {}),
    ...(depthNow !== panel.depth ? { depth: depthNow } : {}),
    ...(anonymousNow !== panel.anonymousCritique ? { anonymous: anonymousNow } : {}),
    ...(earlyStopForced === undefined && earlyStopNow !== panel.rounds.early_stop ? { earlyStop: earlyStopNow } : {}),
    ...(withoutResearch ? { research: [] } : researchChanged ? { research: researchNow } : {}),
    ...(customLineup ? { participants: seats } : {}),
    ...(modelsForRequest() ? { models: modelsForRequest() } : {}),
    ...(repeat ? { repeat } : {}),
    ...ctx.request(),
    ...(contextSpaces.length ? { spaces: contextSpaces.map((x) => x.id) } : {}),
  });

  const launch = async (withoutResearch = false): Promise<boolean> => {
    setLimitWarn(null);
    setBusy(true);
    setError(null);
    try {
      const { id } = await api.start(launchBody(withoutResearch));
      clearDraft(draft);
      ctx.forget();
      onStarted();
      navigate(href({ page: "session", id, tab: "stream" }));
      return true;
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
      return false;
    }
  };

  const choice: LaunchChoice = { depth: depthNow, rounds: critique, earlyStop: earlyStopNow, seats, research: researchNow, moderator: panel.moderator.provider };
  const time = question.trim() ? launchTime(runTimes, choice) : null;
  const forecastOn = !!meta.devTools && (forecastPick ?? meta.forecast ?? false);
  const showForecast = (on: boolean) => {
    setForecastPick(on);
    api.saveSetup({ forecast: on }).then(onMetaChanged, () => {});
  };
  const replace = (from: string, to: string) => {
    const name = (s: LineupSeat) => pt(meta.roles.find((r) => r.id === s.role)?.title) ?? s.role;
    const after = seats.map((s): LineupSeat => {
      if (s.provider === from) return { ...s, provider: to as LineupSeat["provider"], model: undefined };
      return customLineup ? s : { ...s, model: models[s.id] ?? s.model };
    });
    const text = seats.filter((s) => s.provider === from).map((s) => t("{role}: {to} instead of {from}", { role: name(s), to: providerName(to), from: providerName(from) }));
    setSwap({ before: lineup, after, text: text.join("; ") });
    setLineup(after);
  };
  /** The launch waits on the server, and the input is free for another question. */
  const plan = async (at: string): Promise<boolean> => {
    setBusy(true);
    setError(null);
    try {
      await api.plan(at, launchBody(false));
      setQuestion("");
      setTagged([]);
      draft.content = [];
      setPrevious([]);
      setRepeat(null);
      for (const i of ctx.items) ctx.remove(i.key);
      setPlanned((n) => n + 1);
    } catch (err) {
      setError((err as Error).message);
    }
    setBusy(false);
    return false;
  };
  const startAt = async (at: string) => {
    if (ctx.busy) return setError(t("Wait, the context is still loading."));
    return single(() => plan(at));
  };

  const voice = useComposerVoice(menus.root as RefObject<HTMLElement>, !busy && !question.trim());
  const start = async (e?: Event) => {
    e?.preventDefault();
    if (voice.mustWait()) return;
    menus.set(null);
    if (!question.trim()) return setError(t("Write a question."));
    if (ctx.busy) return setError(t("Wait, the context is still loading."));
    return single(checkAndLaunch);
  };
  const checkAndLaunch = async (): Promise<boolean> => {
    if (researchNow.length) {
      const providers = seats.filter((s) => researchNow.includes(s.id)).map((s) => s.provider);
      setBusy(true);
      // Fresh limits when they come quickly; the last known ones otherwise.
      const fresh = await Promise.race([api.usage().catch(() => null), new Promise<null>((r) => setTimeout(() => r(null), 4000))]);
      setBusy(false);
      const hot = hotLimits(fresh ?? usage, providers);
      if (hot.length) {
        setLimitWarn(hot);
        return false;
      }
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
        <div class="home-table">
          <svg class="orbits" viewBox="-520 -520 1040 1040" aria-hidden="true">
            {[118, 190, 280, 390, 520].map((r) => (
              <circle key={r} r={r - 1} />
            ))}
          </svg>
          <RoundTable
            panel={panel.id}
            seats={tableSeats}
            hot={hotSeat}
            onHot={setHotSeat}
            onSeat={(id) => {
              menus.set("panel");
              requestAnimationFrame(() => {
                const row = document.querySelector<HTMLElement>(`[data-seat="${tableSeats.findIndex((s) => s.id === id)}"]`);
                row?.scrollIntoView({ block: "nearest" });
                row?.querySelector("button")?.focus({ preventScroll: true });
              });
            }}
          />
          {space && <SpaceBadge space={space} spaces={spaces} size={34} />}
        </div>
        <h1>{space ? t("What are we exploring in {name}?", { name: space.name }) : t("What are we exploring today?")}</h1>
        <p>{space ? <span class="mono">{space.path}</span> : t("Claude, Gemini and GPT will look at the question from different roles, and a moderator will draw the conclusion.")}</p>
      </div>
      )}
      {meta.unreadableConnections && <UnreadableConnections file={meta.unreadableConnections} link />}

      <form class="composer-wrap" ref={menus.root as RefObject<HTMLFormElement>} onSubmit={(e) => void start(e)}>
        <div class="composer-anchor">
        <div class={`composer${drag ? " drag" : ""}`} data-voice-box {...dropHandlers(ctx, setDrag)}>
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
            key={planned}
            handle={input}
            initial={draft.content as Node[]}
            placeholder={
              drag
                ? t("Drop to add the files to the context")
                : space
                  ? `${t("A question about {name}…", { name: space.name })}${spaces.length > 1 ? ` ${t("(@ adds another space)")}` : ""}`
                  : `${t("Ask the consilium a question…")}${spaces.length ? ` ${t("(@ adds a space)")}` : ""}`
            }
            colorOf={(x) => spaceColor(spaces, x.id)}
            onChange={(t, ids, content) => {
              draft.content = content;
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
            <button type="button" class="panel-pill" aria-expanded={menus.open === "panel"} onClick={() => menus.toggle("panel")} title={changed ? t("{name}, custom lineup", { name: pt(panel.name) }) : pt(panel.name)}>
              <SeatStack seats={seats} />
              {tn(seats.length, "{n} participant", "{n} participants")}
              <Icon name="chevronDown" size={14} stroke={2} />
            </button>
            {voice.aside && <MicButton />}
            <span class="grow" />
            <button type="button" class="scenario-pill" aria-expanded={menus.open === "scenario"} onClick={() => menus.toggle("scenario")} title={`${pt(scenarioMeta?.title) ?? scenario} · ${researchNow.length ? t("no word limit") : depthLabel(depthNow).toLowerCase()} · ${roundsLabel(critique)}${researchNow.length ? ` · ${t("Deep Research")} ${researchNow.length}/${seats.length}` : ""}${time ? ` · ${time.range} (${time.basis})` : ""}`}>
              <b>{pt(scenarioMeta?.title) ?? scenario}</b>
              <span>· {researchNow.length ? t("no word limit") : depthLabel(depthNow).toLowerCase()}</span>
              {researchNow.length > 0 && (
                <span class="dr-mark" aria-label={t("Deep Research for {n}", { n: researchNow.length })}>
                  <Icon name="search" size={13} stroke={2.2} />
                  {researchNow.length}
                </span>
              )}
              {time && <span class="type-time">· {time.range}</span>}
              <Icon name="chevronDown" size={14} stroke={2} />
            </button>
            {meta.devTools && (
              <button type="button" class="icon-btn forecast-btn" ref={forecastButton} aria-pressed={forecastOn} aria-label={t("Launch forecast")} title={t("Launch forecast")} onClick={() => showForecast(!forecastOn)}>
                <Icon name="gauge" stroke={2} />
              </button>
            )}
            {voice.round ? (
              <MicButton key="mic" round />
            ) : (
              <button key="send" type="submit" class="send-btn" aria-label={sendLabel} title={sendLabel} disabled={voice.dictating || busy || ctx.busy || !question.trim()}>
                {busy ? <span class="dots" style="--c:currentColor"><i /><i /><i /></span> : <Icon name="send" stroke={2.2} />}
              </button>
            )}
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
            moderator={panel.moderator}
            scenario={scenario}
            seats={seats}
            hot={hotSeat === null ? null : tableSeats.findIndex((s) => s.id === hotSeat)}
            onHot={(i) => setHotSeat(i === null ? null : (tableSeats[i]?.id ?? null))}
            changed={changed}
            space={space}
            onSave={() => (menus.set(null), setSaving(currentDraft()))}
            models={models}
            onPick={(id) => withTransition(() => setPanelId(id))}
            onReset={() => (setLineup(null), setModerator(null), setModels({}))}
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

        {meta.devTools && (
          <div class="forecast-fold">
            <GlideBox open={forecastOn && !!question.trim()} waitMs={forecastOn ? 180 : 0}>
              {forecastOn && question.trim() && (
                <ForecastPanel
                  choice={choice}
                  usage={usage}
                  depth={depthNow}
                  onDepth={setDepth}
                  onReplace={replace}
                  onStartAt={(at) => void startAt(at)}
                  swapped={swap && lineup === swap.after ? swap.text : null}
                  onUndo={() => setLineup(swap!.before)}
                  onLineup={() => menus.set("panel")}
                  onClose={() => (showForecast(false), forecastButton.current?.focus())}
                  busy={busy}
                />
              )}
            </GlideBox>
            <PlannedLaunches stamp={planned} onStarted={onStarted} onRemoved={() => input.current?.focus()} />
          </div>
        )}
        <FoldBox open={!!limitWarn}>
          {shownWarn.current && <LimitWarning hot={shownWarn.current} onStart={() => void single(() => launch())} onWithout={() => void single(() => launch(true))} onCancel={() => setLimitWarn(null)} />}
        </FoldBox>
        {error && (
          <div class="error form-error enter" role="alert">
            {error}
          </div>
        )}
        <div class="starters">
          {offeredPanels(meta.panels, space).map((p) => (
            <button
              type="button"
              key={p.id}
              class="offered"
              onClick={() => {
                withTransition(() => setPanelId(p.id));
                menus.set("panel");
                input.current?.focus();
              }}
            >
              {pt(p.name)}
            </button>
          ))}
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
      {saving && (
        <SavePanelDialog
          meta={meta}
          initial={saving}
          space={space}
          onClose={() => setSaving(null)}
          onOnce={useOnce}
          onSave={async (d) => {
            const { id } = await api.createPanel({ ...d, from: panel.id });
            await onMetaChanged();
            setPanelId(id);
            setSaving(null);
          }}
        />
      )}
      {rolesOpen && <RoleEditor meta={meta} onClose={() => setRolesOpen(false)} onSaved={onMetaChanged} />}
    </div>
  );
}
