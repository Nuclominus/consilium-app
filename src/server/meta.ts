import { listPresets, loadPanel, loadRole, loadScenario, presetSource, type ConfigDirs } from "../config/load.js";

export interface MetaPanel {
  id: string;
  name: string;
  /** builtin panels are read-only; override: the person's file with a shipped panel's name. */
  source: "builtin" | "user" | "override";
  /** Spaces where the app offers it first. */
  spaces: string[];
  scenario: string;
  language: string;
  rounds: { critique: number; early_stop: boolean };
  transport: string;
  moderator: { provider: string; model?: string; fallback?: string };
  anonymousCritique: boolean;
  depth: string;
  participants: { id: string; provider: string; model?: string; role: string; roleTitle: string; roleSummary: string; stance?: string; transport?: string; deep_research?: boolean; color?: number }[];
}

/** Presets for the setup screen: panels (with their participants), scenarios and roles. */
export async function meta(dirs?: ConfigDirs) {
  const panelIds = await listPresets("panels", dirs);
  const panels: MetaPanel[] = [];
  for (const id of panelIds) {
    try {
      const { panel, roles } = await loadPanel(id, dirs);
      panels.push({
        id,
        name: panel.name,
        source: presetSource("panels", id, dirs),
        spaces: panel.spaces ?? [],
        scenario: panel.scenario,
        language: panel.language,
        rounds: panel.rounds,
        transport: panel.transport,
        moderator: panel.moderator,
        anonymousCritique: panel.anonymous_critique,
        depth: panel.depth,
        participants: panel.participants.map((p) => ({ ...p, roleTitle: roles.get(p.role)?.title ?? p.role, roleSummary: roles.get(p.role)?.summary ?? "" })),
      });
    } catch {
      // A broken user preset should not hide the others.
    }
  }
  const scenarios = [];
  for (const id of await listPresets("scenarios", dirs)) {
    try {
      const s = await loadScenario(id, dirs);
      scenarios.push({
        id: s.id,
        title: s.title,
        description: s.description,
        requiresStances: s.requires_stances ?? [],
        ...(s.early_stop !== undefined ? { earlyStop: s.early_stop } : {}),
        stances: Object.fromEntries(Object.entries(s.stances).map(([k, v]) => [k, v.title])),
      });
    } catch {
      // skip broken
    }
  }
  const roles = [];
  for (const id of await listPresets("roles", dirs)) {
    try {
      const r = await loadRole(id, dirs);
      roles.push({ id, title: r.title, summary: r.summary ?? "", prompt: r.prompt, ...(r.icon ? { icon: r.icon } : {}), source: presetSource("roles", id, dirs) });
    } catch {
      // skip broken
    }
  }
  return { panels, scenarios, roles };
}
