import { useEffect, useState } from "preact/hooks";
import { api } from "./api";
import { t, tn } from "./i18n";
import { pt } from "./i18n/presets";
import { PROVIDER_NAMES } from "./model";
import type { Meta, MetaPanel, Moderator, PanelDraft, ProviderId, SessionSummary } from "./types";

/** Consiliums run with the panel's own line-up; a branch goes on with one of them, so it is not counted. */
export const runsOf = (sessions: SessionSummary[], panelId: string): number => sessions.filter((s) => s.panelId === panelId && !s.parent).length;

export function draftOf(p: MetaPanel): PanelDraft {
  return {
    name: p.name,
    scenario: p.scenario,
    rounds: p.rounds,
    anonymous_critique: p.anonymousCritique,
    depth: p.depth,
    moderator: p.moderator,
    participants: p.participants.map(({ id, provider, model, role, stance, transport, deep_research, color }) => ({ id, provider, role, ...(model ? { model } : {}), ...(stance ? { stance } : {}), ...(transport ? { transport } : {}), ...(deep_research ? { deep_research } : {}), ...(color !== undefined ? { color } : {}) })),
    spaces: p.spaces,
  };
}

/** Another agent moderates: when it was the fallback, the two change places. */
export function moderatorWith(m: Moderator, provider: ProviderId, model?: string): Moderator {
  const fallback = m.fallback === provider ? m.provider : m.fallback;
  return { provider, ...(model ? { model } : {}), ...(fallback && fallback !== provider ? { fallback } : {}) };
}

/** Why the name cannot be saved, or null. Built-in panels are known by their names in both languages. */
export function nameProblem(name: string, panels: MetaPanel[], own?: string): "empty" | "taken" | null {
  const want = name.trim().toLowerCase();
  if (!want) return "empty";
  return panels.some((p) => p.id !== own && [p.name, pt(p.name)].some((n) => n.trim().toLowerCase() === want)) ? "taken" : null;
}

/** What a panel brings besides what its form shows. */
export function alsoKept(d: PanelDraft, meta: Meta): string {
  const scenario = meta.scenarios.find((s) => s.id === d.scenario)?.title ?? d.scenario;
  const research = d.participants.filter((p) => p.deep_research).length;
  return [pt(scenario), d.rounds.critique ? tn(d.rounds.critique, "{n} critique round", "{n} critique rounds") : t("no critique"), research ? t("Deep Research for {n}", { n: research }) : ""].filter(Boolean).join(" · ");
}

/** Agents that cannot answer now. `login` also asks each one whether it is signed in, which takes a few seconds. */
export function useDisconnected(login = false): Set<ProviderId> {
  const [off, setOff] = useState<Set<ProviderId>>(new Set());
  useEffect(() => {
    let live = true;
    api.setup({ login }).then(
      (s) => live && setOff(new Set(s.agents.filter((a) => (a.mode === "api" ? !a.ready : !a.installed || a.signedIn === false)).map((a) => a.provider))),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [login]);
  return off;
}

/** Names of the panel's agents that are not connected, or null. */
export function missingAgents(d: Pick<PanelDraft, "participants" | "moderator">, off: Set<ProviderId>): string | null {
  const names = [...new Set([...d.participants.map((p) => p.provider), d.moderator.provider])].filter((p) => off.has(p)).map((p) => PROVIDER_NAMES[p]);
  return names.length ? names.join(", ") : null;
}
