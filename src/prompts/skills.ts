import type { ProviderId } from "../agents/providers.js";
import type { Role, Skill } from "../config/schema.js";
import type { TurnDepth } from "./builder.js";

export interface SkillSet {
  skills: Skill[];
  /** Original texts of the built-in roles, by role id. */
  rolePrompts: Map<string, string>;
}

export interface TurnSkill {
  id: string;
  text: string;
}

const MAX_PER_TURN = 2;

/** The methods one participant gets in one turn: the common ones first, then the ones for its role. */
export function skillsFor(set: SkillSet, turn: { phase: Skill["phases"][number]; provider: ProviderId; role: Role; depth: TurnDepth; researched?: boolean }): TurnSkill[] {
  // A role the person rewrote keeps the built-in id, but the method may no longer fit it.
  const original = set.rolePrompts.get(turn.role.id) === turn.role.prompt.trim();
  const fits = set.skills.filter((s) => s.phases.includes(turn.phase) && (!s.providers || s.providers.includes(turn.provider)) && !(turn.researched && s.skip_after_research) && (!s.roles || (original && s.roles.includes(turn.role.id))));
  return [...fits.filter((s) => !s.roles), ...fits.filter((s) => s.roles)].slice(0, MAX_PER_TURN).map((s) => ({ id: s.id, text: turn.depth === "fast" ? s.short : s.text }));
}
