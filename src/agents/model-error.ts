import type { AgentErrorKind } from "./acp-agent.js";

const REFUSED =
  /credits_required|requires? (usage|extra) credits|switch to another model|model_not_found|(unknown|invalid|unsupported) model|model\b.{0,80}\b(not found|does not exist|(is )?not (available|supported)|unavailable|no longer available|deprecated)|(no|not have) access to (the |this )?model/i;
const PASSING = /overloaded|try again|temporar/i;

/** The account or the provider refuses this model, so asking the same one again cannot help. */
export function modelRefused(error?: { kind: AgentErrorKind; message: string }): boolean {
  return !!error && error.kind !== "cancelled" && error.kind !== "timeout" && REFUSED.test(error.message) && !PASSING.test(error.message);
}
