import type { MetaPanel, Moderator, PanelParticipant, Space } from "./types.js";

export const DEFAULT_PANEL = "expert";

export const isOwn = (p: MetaPanel): boolean => p.source !== "builtin";

const offeredIn = (p: MetaPanel, space: Space | null): boolean => !!space && p.spaces.includes(space.id);

/** The panels in the order menus show them: offered in this space, the person's own, built-in. */
export function panelOrder(panels: MetaPanel[], space: Space | null): MetaPanel[] {
  const rank = (p: MetaPanel) => (offeredIn(p, space) ? 0 : isOwn(p) ? 1 : 2);
  return [...panels].sort((a, b) => rank(a) - rank(b));
}

/** The same order split for a list with headings; a group with no panels is left out. */
export function panelGroups(panels: MetaPanel[], space: Space | null): { own: boolean; panels: MetaPanel[] }[] {
  const ordered = panelOrder(panels, space);
  return [true, false].map((own) => ({ own, panels: ordered.filter((p) => isOwn(p) === own) })).filter((g) => g.panels.length > 0);
}

export const offeredPanels = (panels: MetaPanel[], space: Space | null): MetaPanel[] => panels.filter((p) => offeredIn(p, space));

/** One seat of the line-up the person is building in the panel menu. */
export type LineupSeat = Required<Pick<PanelParticipant, "id" | "provider" | "role">> & Pick<PanelParticipant, "model" | "stance">;

export function lineupOf(panel: MetaPanel): LineupSeat[] {
  return panel.participants.map(({ id, provider, role, model, stance }) => ({ id, provider, role, ...(model ? { model } : {}), ...(stance ? { stance } : {}) }));
}

/** True when the line-up is the panel's own, so the request can leave it out. */
export function sameLineup(a: LineupSeat[], b: LineupSeat[]): boolean {
  const key = (s: LineupSeat) => [s.id, s.provider, s.role, s.model ?? "", s.stance ?? ""].join("|");
  return a.length === b.length && a.every((s, i) => key(s) === key(b[i]!));
}

/** True when someone at the table, the moderator included, is not as the panel says. */
export const lineupChanged = (panel: MetaPanel, now: { seats: LineupSeat[]; moderator: Moderator | null; models: Record<string, string> }): boolean =>
  !!now.moderator || Object.keys(now.models).length > 0 || !sameLineup(now.seats, lineupOf(panel));
