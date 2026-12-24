import { cp, rm } from "node:fs/promises";
import path from "node:path";
import type { Scenario } from "../config/schema.js";
import { notesByRound, type ConsiliumResult } from "../orchestrator/orchestrator.js";
import type { PreparedSession } from "./run.js";
import { createSessionDir, type SessionRecord } from "./store.js";

export interface BranchRequest {
  /** The last round to keep; 0 is the opening round. */
  afterRound: number;
  /** The new condition. */
  note: string;
  /** Critique rounds to run after it. */
  rounds: number;
}

/** The parent's discussion up to `afterRound`, as if it had been interrupted there. */
export function resultUpTo(r: ConsiliumResult, afterRound: number, now = new Date().toISOString()): ConsiliumResult {
  const rounds = r.rounds.filter((x) => x.round <= afterRound);
  const present = rounds.at(-1)?.positions ?? {};
  const kept = (t: ConsiliumResult["turns"][number]) => t.round <= afterRound && t.kind !== "title" && t.kind !== "synthesis" && !(t.kind === "moderator_check" && t.round === afterRound);
  const turns = r.turns.filter(kept);
  return {
    seats: r.seats,
    moderator: r.moderator,
    rounds,
    ...(r.dossiers ? { dossiers: r.dossiers } : {}),
    turns,
    dropped: r.dropped.filter((d) => !present[d.seat]),
    ...(r.replacements ? { replacements: r.replacements.map((x) => ({ ...x, turn: r.turns.slice(0, x.turn).filter(kept).length })) } : {}),
    stoppedEarly: null,
    userNotes: [...notesByRound(r)].filter(([round]) => round <= afterRound).map(([, text]) => text),
    ...(r.moderatorNotes ? { moderatorNotes: r.moderatorNotes } : {}),
    // No ACP session ids: resuming one would bring back an agent that has seen the later rounds.
    ...(r.researchApart ? { researchApart: r.researchApart } : {}),
    report: null,
    startedAt: now,
    finishedAt: now,
  };
}

/** Creates the branch's own folder with the parent's materials; the parent stays as it is. */
export async function prepareBranch(parentDir: string, parent: SessionRecord, req: BranchRequest, scenario?: Scenario): Promise<{ prepared: PreparedSession; result: ConsiliumResult }> {
  const { afterRound, note } = req;
  const rec = structuredClone(parent);
  const result = resultUpTo(rec.result, afterRound);
  const dir = await createSessionDir(path.dirname(parentDir), note);
  try {
    await cp(path.join(parentDir, "materials"), path.join(dir, "materials"), { recursive: true }).catch((e: NodeJS.ErrnoException) => {
      if (e.code !== "ENOENT") throw e;
    });
  } catch (e) {
    await rm(dir, { recursive: true, force: true });
    throw e;
  }
  const prepared: PreparedSession = {
    id: path.basename(dir),
    dir,
    question: rec.question,
    panel: { ...rec.panel, rounds: { ...rec.panel.rounds, critique: afterRound + req.rounds } },
    roles: new Map(result.seats.map((s) => [s.role.id, s.role])),
    ...(scenario ? { scenario } : {}),
    materials: rec.materials,
    packs: rec.packs ?? (rec.pack ? [rec.pack] : []),
    ...(rec.space ? { space: rec.space } : {}),
    ...(rec.demo ? { demo: true } : {}),
    parent: { id: path.basename(parentDir), afterRound, note, turns: result.turns.length, main: { positions: Object.values(rec.result.rounds.at(-1)!.positions), report: rec.result.report } },
  };
  return { prepared, result };
}
