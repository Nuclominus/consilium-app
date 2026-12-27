import { t } from "../i18n";
import { pt } from "../i18n/presets";
import { seatColors } from "../../../src/session/seat-colors.js";
import { PROVIDER_NAMES, seatBg, seatTitle } from "../model";
import { numbered } from "../seats";
import type { Depth, Meta, MetaPanel, MetaRole } from "../types";
import { FoldBox } from "./FoldBox";
import type { LineupSeat } from "../lineup";
import { DEPTH_HINTS, DEPTHS } from "./sessionOptions";
import { Seg } from "./Seg";

export function ScenarioMenu({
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
  const colors = seatColors(seats);
  const numbers = numbered(seats, (s) => `${s.role}|${s.stance ?? ""}`);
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
        <Seg as="span" role="group" aria-label={t("Depth")} aria-disabled={research.length > 0}>
          {DEPTHS.map((d) => (
            <button type="button" key={d.id} aria-pressed={!research.length && d.id === depth} disabled={research.length > 0} onClick={() => onDepth(d.id)}>
              {t(d.label)}
            </button>
          ))}
        </Seg>
        <span class="row-hint">
          <FoldBox open={research.length > 0}>
            <span class="warn">{t("off with Deep Research: answers are not cut, every participant reads and discusses the dossiers in full")}</span>
          </FoldBox>
          <FoldBox open={!research.length}>{t(DEPTH_HINTS[depth])}</FoldBox>
        </span>
      </div>
      <div class="menu-row wrap">
        <span>{t("Deep Research")}</span>
        <span class="dr-seats" role="group" aria-label={t("Deep Research")}>
          {seats.map((s, i) => {
            const on = research.includes(s.id);
            const role = seatTitle({ role: { title: roles.find((r) => r.id === s.role)?.title ?? s.role }, number: numbers[i] });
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
                <span class="dot" style={`background:${seatBg(colors[i]!)}`} aria-hidden="true" />
                {sharedProvider ? `${provider} · ${role}` : provider}
              </button>
            );
          })}
        </span>
        <span class="row-hint">
          <FoldBox open={research.length > 0}>{t("once before round 1: a long research with sources, +10–25 min")}</FoldBox>
          <FoldBox open={!research.length}>{t("once before round 1: chosen participants research at length")}</FoldBox>
        </span>
      </div>
      <div class="menu-row">
        <span>{t("Critique rounds")}</span>
        <Seg as="span" role="group" aria-label={t("Critique rounds")}>
          {[0, 1, 2, 3].map((n) => (
            <button type="button" key={n} aria-pressed={n === critique} onClick={() => onRounds(n)}>
              {n}
            </button>
          ))}
        </Seg>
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
